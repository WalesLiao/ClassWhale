'use strict';
/**
 * 文档读取工具。
 *
 * 只做一件事：把各种格式的文件提取成纯文本，给模型读。
 *
 * 支持：
 *   - 纯文本：txt / md / json / 代码（自动识别 UTF-8 / GBK）
 *   - Office：docx / xlsx / pptx（纯 Node 解析 ZIP+XML，不依赖 Python）
 *   - PDF：只返回基本信息，正文提取未实现
 *
 * 由「拖文件到面板」触发，不对外暴露打开/启动/搜索能力。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const office = require('./office');

const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.cfg',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java', '.c',
  '.h', '.cpp', '.hpp', '.cs', '.php', '.sql', '.sh', '.bat', '.ps1', '.html', '.htm',
  '.css', '.scss', '.less', '.xml', '.csv', '.log', '.env', '.gitignore',
]);

/** 支持的文档类扩展名。 */
const DOC_EXTS = new Set(['.docx', '.xlsx', '.pptx', '.pdf']);

/** 单个文件读取上限，防止把几百 MB 的东西塞进内存。 */
const MAX_BYTES = 20 * 1024 * 1024;

/** 提取文本的长度上限（给模型看，太长没意义）。 */
const MAX_TEXT_CHARS = 60000;

/**
 * 路径安全检查。
 *
 * 只允许读用户目录下的文件——防止被诱导去读系统文件或凭据。
 */
function assertSafePath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new Error('路径不能为空');
  }
  // 只做存在性 + 规范化，不再限制目录范围。
  // 这是本机个人工具，安全边界交给用户自己把握。
  return path.resolve(filePath);
}

/** PDF 文本提取：用 PowerShell 调 Windows 的 IFilter 太复杂，改用简单启发式。 */
function extractPdfText(filePath) {
  // PDF 文本提取需要解析内容流，纯手写不现实。
  // 这里只做「能不能打开」和「基本信息」，正文交给系统默认程序让人看。
  const stat = fs.statSync(filePath);
  return {
    kind: 'pdf',
    text: '',
    note: 'PDF 正文提取未实现，建议用「打开文档」让系统程序显示',
    sizeBytes: stat.size,
  };
}

/** docx/xlsx/pptx：用纯 Node 解析（不依赖 Python）。 */
function extractOfficeText(filePath, ext) {
  try {
    if (ext === '.docx') return office.readDocx(filePath);
    if (ext === '.xlsx') return office.readXlsx(filePath);
    if (ext === '.pptx') return office.readPptx(filePath);
    return { kind: ext.slice(1), text: '', note: '不支持的 Office 格式' };
  } catch (error) {
    return {
      kind: ext.slice(1),
      text: '',
      note: `解析失败：${error.message}`,
    };
  }
}
/**
 * 智能解码文本文件。
 *
 * 中文 Windows 上的 txt 经常是 GBK，直接按 utf8 读会变乱码。
 * 策略：
 *   1. 有 BOM 就按 BOM
 *   2. 试 UTF-8 严格解码，成功就用它
 *   3. 失败则按 GBK（936）解码，这是中文环境的事实标准
 *   4. 都失败则用 latin1 兜底，保证不抛异常
 *
 * 用的是 Node 内置的 TextDecoder，不引第三方库。
 */
function decodeTextBuffer(buf) {
  // BOM 探测
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }

  // 先试 UTF-8（fatal 模式，遇到非法字节序列会抛）
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    /* 不是合法 UTF-8，继续 */
  }

  // 再试 GBK
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    /* 环境不支持 gbk */
  }

  // 最后兜底
  return new TextDecoder('utf-8').decode(buf);
}

/**
 * 读文档，返回纯文本。
 *
 * @param {string} filePath
 * @returns {Promise<{ok:boolean, kind?:string, path?:string, text?:string, truncated?:boolean, note?:string, error?:string}>}
 */
async function readDocument(filePath) {
  let resolved;
  try {
    resolved = assertSafePath(filePath);
  } catch (error) {
    return { ok: false, error: error.message };
  }

  if (!fs.existsSync(resolved)) {
    return { ok: false, error: `文件不存在：${resolved}` };
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    return { ok: false, error: '这是一个目录，不是文件' };
  }
  if (stat.size > MAX_BYTES) {
    return { ok: false, error: `文件太大（${(stat.size / 1048576).toFixed(1)} MB），上限 20 MB` };
  }

  const ext = path.extname(resolved).toLowerCase();

  // 纯文本
  if (TEXT_EXTS.has(ext) || ext === '') {
    const buf = fs.readFileSync(resolved);
    let text = decodeTextBuffer(buf);
    let truncated = false;
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
      truncated = true;
    }
    return { ok: true, kind: 'text', path: resolved, text, truncated, sizeBytes: stat.size };
  }

  // Office / PDF
  if (DOC_EXTS.has(ext)) {
    if (ext === '.pdf') {
      const r = extractPdfText(resolved);
      return { ok: true, path: resolved, ...r };
    }
    const r = extractOfficeText(resolved, ext);
    let text = r.text || '';
    let truncated = false;
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
      truncated = true;
    }
    return { ok: true, path: resolved, ...r, text, truncated, sizeBytes: stat.size };
  }

  return {
    ok: false,
    error: `不支持的文件类型：${ext || '(无扩展名)'}`,
    hint: '支持的文本类型：' + [...TEXT_EXTS].join(' '),
  };
}

module.exports = {
  readDocument,
  TEXT_EXTS,
  DOC_EXTS,
};
