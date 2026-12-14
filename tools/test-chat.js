/**
 * 在面板里真实发一条消息，验证整条对话链路。
 *
 * 调用真实的 UI 操作路径（输入框赋值 → 点发送），
 * 然后读回聊天记录，确认模型回答真的渲染出来了。
 */

const http = require('node:http');

const PORT = Number(process.argv[2] || 9444);
const TEXT = process.argv[3] || '用一句话说明什么是惯性';
const OUT = process.argv[4] || '';

function get(path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 1;
    this.pending = new Map();
    this.errors = [];
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        this.errors.push(`${d.text} ${d.exception?.description || ''}`.slice(0, 400));
      }
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('timeout ' + method));
        }
      }, 60000);
    });
  }
}

async function main() {
  const list = JSON.parse(await get('/json'));
  const page = list.find((t) => t.type === 'page' && t.url.includes('panel.html'));
  if (!page) {
    console.log('找不到 panel.html');
    process.exit(1);
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });

  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  // 强制刷新，清掉旧的报错状态
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((r) => setTimeout(r, 2500));

  const ready = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      hasWhale: typeof window.whale,
      providerLabel: document.getElementById('who') ? document.getElementById('who').textContent : null,
      hasInput: !!document.getElementById('input'),
      hasSend: !!document.getElementById('btnSend')
    })`,
    returnByValue: true,
  });
  console.log('=== 加载后 ===');
  console.log(ready.result.value);

  // 真实操作：输内容 → 点发送
  console.log(`\n=== 发送「${TEXT}」===`);
  await cdp.send('Runtime.evaluate', {
    expression: `
      const input = document.getElementById('input');
      input.value = ${JSON.stringify(TEXT)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnSend').click();
      'clicked'
    `,
    returnByValue: true,
  });

  // 等回答
  let last = '';
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 800));
    const s = await cdp.send('Runtime.evaluate', {
      expression: `document.getElementById('log').innerText`,
      returnByValue: true,
    });
    last = s.result.value || '';
    if (last.includes('assistant') || last.split('\n').length > 3) {
      // 粗略判断：出现两段以上文字就算有回复
      const lines = last.split('\n').filter((l) => l.trim());
      if (lines.length >= 2) break;
    }
  }

  console.log('聊天记录：');
  console.log(last);

  if (cdp.errors.length) {
    console.log('\n=== 运行时错误 ===');
    for (const e of cdp.errors) console.log('  ' + e);
  } else {
    console.log('\n=== 运行时错误 ===');
    console.log('(无)');
  }

  if (OUT) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    require('node:fs').writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    console.log('截图：' + OUT);
  }

  process.exit(0);
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
