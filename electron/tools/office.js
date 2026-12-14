'use strict';
/**
 * 纯 Node 的 Office 文档解析（docx / xlsx / pptx）。
 *
 * 为什么不用 Python：
 *   打包分发时不能要求用户装 Python + 三个库。
 *   而 docx/xlsx/pptx 本质就是 ZIP 包里的 XML，Node 内置 zlib 就够了。
 *
 * 实现的 ZIP 读取只做**解压**，不涉及创建，所以很简单：
 *   1. 从文件尾找 End of Central Directory
 *   2. 读 Central Directory，拿到每个条目的名称、偏移、压缩方式
 *   3. 按需 inflateRaw 解压单个文件
 *
 * 支持 Deflate（8）和 Store（0）两种压缩方式，
 * Office 文档几乎都是 Deflate。
 */

const fs = require('node:fs');
const zlib = require('node:zlib');

/* ============================================================
 * 最小 ZIP 读取器
 * ============================================================ */

/** 找 End of Central Directory 记录（从文件尾往前搜）。 */
function findEocd(buf) {
  // EOCD 签名 0x06054b50，最小 22 字节，注释最长 65535
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return {
        offset: i,
        entries: buf.readUInt16LE(i + 10),
        cdSize: buf.readUInt32LE(i + 12),
        cdOffset: buf.readUInt32LE(i + 16),
      };
    }
  }
  return null;
}

/** 读 Central Directory，返回条目表。 */
function readCentralDirectory(buf, eocd) {
  const entries = new Map();
  let p = eocd.cdOffset;

  for (let i = 0; i < eocd.entries; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;

    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);

    entries.set(name, { method, compSize, uncompSize, localOffset });

    p += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

/** 解压单个条目，返回 Buffer 或 null。 */
function readEntry(buf, entry) {
  const p = entry.localOffset;
  if (buf.readUInt32LE(p) !== 0x04034b50) return null;

  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const dataStart = p + 30 + nameLen + extraLen;
  const data = buf.subarray(dataStart, dataStart + entry.compSize);

  try {
    if (entry.method === 0) return Buffer.from(data); // Store
    if (entry.method === 8) return zlib.inflateRawSync(data); // Deflate
  } catch {
    return null;
  }
  return null;
}

/** 打开一个 Office 文档，返回可读取条目的对象。 */
function openZip(filePath) {
  const buf = fs.readFileSync(filePath);
  const eocd = findEocd(buf);
  if (!eocd) throw new Error('不是有效的 ZIP 文件（可能是加密或损坏）');

  const entries = readCentralDirectory(buf, eocd);

  return {
    has: (name) => entries.has(name),
    names: () => [...entries.keys()],
    text(name) {
      const e = entries.get(name);
      if (!e) return null;
      const b = readEntry(buf, e);
      return b ? b.toString('utf8') : null;
    },
  };
}

/* ============================================================
 * XML 文本提取
 * ============================================================ */

/** 解码 XML 实体。 */
function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

/**
 * 从 WordprocessingML 片段里抽段落文本。
 *
 * <w:p> 是段落，<w:t> 是文本节点，<w:br/> 是换行。
 */
function extractDocxText(xml) {
  const out = [];

  // 按段落切分
  const paras = xml.split(/<w:p[ >]/);
  for (const para of paras) {
    const texts = [];
    const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
    let m;
    while ((m = re.exec(para)) !== null) {
      texts.push(decodeXml(m[1]));
    }
    if (texts.length > 0) {
      const line = texts.join('');
      if (line.trim() !== '') out.push(line);
    }
  }

  return out.join('\n');
}

/**
 * 从 SpreadsheetML 里抽单元格。
 *
 * xlsx 的文本在 <si>（shared strings）或 <is><t>（inline）里。
 * 数字单元格直接在 <v> 里。
 */
function extractXlsxSharedStrings(xml) {
  const out = [];
  const re = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const texts = [];
    const tre = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tre.exec(m[1])) !== null) {
      texts.push(decodeXml(t[1]));
    }
    out.push(texts.join(''));
  }
  return out;
}

/** 解析一个 sheet 的 XML。 */
function extractSheetText(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  let rm;

  while ((rm = rowRe.exec(xml)) !== null) {
    const cells = [];
    const cellRe = /<c([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;

    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = cm[1];
      const inner = cm[2];
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const type = typeMatch ? typeMatch[1] : 'n';

      // 取 <v> 值
      const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
      const raw = vMatch ? decodeXml(vMatch[1]) : '';

      if (raw === '') {
        // 可能是 inline string
        const isMatch = inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/);
        if (isMatch) cells.push(decodeXml(isMatch[1]));
        continue;
      }

      if (type === 's') {
        // 共享字符串索引
        const idx = Number(raw);
        cells.push(sharedStrings[idx] ?? '');
      } else {
        cells.push(raw);
      }
    }

    if (cells.some((c) => c !== '')) rows.push(cells.join('\t'));
  }

  return rows.join('\n');
}

/**
 * 从 PresentationML 抽幻灯片文本。
 *
 * <a:t> 是文本节点，幻灯片按文件名排序（slide1, slide2...）。
 */
function extractPptxText(xml) {
  const texts = [];
  const re = /<a:t>([\s\S]*?)<\/a:t>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const t = decodeXml(m[1]);
    if (t.trim() !== '') texts.push(t);
  }
  return texts.join('\n');
}

/* ============================================================
 * 对外接口
 * ============================================================ */

/** 读 docx。 */
function readDocx(filePath) {
  const zip = openZip(filePath);
  const xml = zip.text('word/document.xml');
  if (!xml) return { kind: 'docx', text: '', note: 'docx 里没有找到正文' };
  return { kind: 'docx', text: extractDocxText(xml) };
}

/** 读 xlsx。 */
function readXlsx(filePath) {
  const zip = openZip(filePath);

  // 共享字符串
  const ssXml = zip.text('xl/sharedStrings.xml');
  const shared = ssXml ? extractXlsxSharedStrings(ssXml) : [];

  // 工作表：按 sheet1.xml, sheet2.xml... 排序
  const sheets = zip
    .names()
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)\.xml$/)[1]);
      const nb = Number(b.match(/(\d+)\.xml$/)[1]);
      return na - nb;
    });

  const parts = [];
  for (let i = 0; i < sheets.length; i++) {
    const xml = zip.text(sheets[i]);
    if (!xml) continue;
    const body = extractSheetText(xml, shared);
    if (body.trim() !== '') {
      parts.push(`=== 工作表 ${i + 1} ===`);
      parts.push(body);
    }
  }

  return { kind: 'xlsx', text: parts.join('\n') };
}

/** 读 pptx。 */
function readPptx(filePath) {
  const zip = openZip(filePath);

  const slides = zip
    .names()
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/)[1]);
      const nb = Number(b.match(/slide(\d+)\.xml$/)[1]);
      return na - nb;
    });

  const parts = [];
  for (let i = 0; i < slides.length; i++) {
    const xml = zip.text(slides[i]);
    if (!xml) continue;
    const body = extractPptxText(xml);
    parts.push(`=== 幻灯片 ${i + 1} ===`);
    if (body.trim() !== '') parts.push(body);
  }

  return { kind: 'pptx', text: parts.join('\n') };
}

module.exports = { readDocx, readXlsx, readPptx, openZip, extractDocxText };
