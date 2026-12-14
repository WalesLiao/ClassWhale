/**
 * 测试文档读取（当前唯一保留的电脑操作能力）。
 */

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = Number(process.argv[2] || 9444);
const pc = require('../electron/tools/pc');

function get(p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve(b));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

async function main() {
  console.log('=== 1. 读 UTF-8 txt ===');
  const txt = path.join(os.tmpdir(), 'cw-doc-utf8.txt');
  fs.writeFileSync(
    txt,
    '第一章 力学基础\n\n1.1 惯性\n物体保持原有运动状态不变的性质叫惯性。\n',
    'utf8',
  );
  let r = await pc.readDocument(txt);
  console.log({ ok: r.ok, kind: r.kind, chars: (r.text || '').length });
  console.log('内容:', JSON.stringify((r.text || '').slice(0, 60)));

  console.log('\n=== 2. 读 GBK txt（中文 Windows 常见编码）===');
  const gbk = path.join(os.tmpdir(), 'cw-doc-gbk.txt');
  try {
    fs.writeFileSync(gbk, '惯性是物体保持运动状态的性质', 'gbk');
    r = await pc.readDocument(gbk);
    console.log({ ok: r.ok, kind: r.kind, chars: (r.text || '').length });
    console.log('内容:', JSON.stringify(r.text));
  } catch (e) {
    console.log('GBK 测试跳过:', e.message);
  }

  console.log('\n=== 3. 读 docx（需要 Python）===');
  const docx = 'C:\\Users\\seewo\\Documents\\文学社投稿\\模板\\AI提示词增强版.txt';
  if (fs.existsSync(docx)) {
    r = await pc.readDocument(docx);
    console.log({ ok: r.ok, kind: r.kind, chars: (r.text || '').length });
  } else {
    console.log('测试文件不存在，跳过');
  }

  console.log('\n=== 4. 不存在的文件 ===');
  r = await pc.readDocument(path.join(os.tmpdir(), 'cw-not-exist-xyz.txt'));
  console.log({ ok: r.ok, error: r.error });

  console.log('\n=== 5. 渲染端 API ===');
  try {
    const list = JSON.parse(await get('/json'));
    const page = list.find((t) => t.type === 'page' && t.url.includes('panel.html'));
    if (page) {
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
      });
      console.log('调试端口可用，渲染端已连接');
      ws.close();
    }
  } catch (e) {
    console.log('调试端口不可用（正常，如果没带 --remote-debugging-port）');
  }
}

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
