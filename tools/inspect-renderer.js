/**
 * 用 CDP 检查 Electron 渲染进程的真实状态。
 *
 * 目标：回答「为什么看不到桌宠」「为什么发消息没反应」
 * 直接读页面里的 DOM 和运行时错误。
 */

const http = require('node:http');

const PORT = Number(process.argv[2] || 9444);
const which = process.argv[3] || 'pet';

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
        this.errors.push(`${d.text} ${d.exception?.description || ''}`.slice(0, 300));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.errors.push('console.error: ' + msg.params.args.map((a) => a.value || a.description || '').join(' ').slice(0, 300));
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
      }, 15000);
    });
  }
}

async function main() {
  const list = JSON.parse(await get('/json'));
  const page = list.find((t) => t.type === 'page' && t.url.includes(`${which}.html`));
  if (!page) {
    console.log(`找不到 ${which}.html，现有目标：`);
    for (const t of list) console.log('  ' + t.url);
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

  // 重新加载以捕获启动期错误
  await cdp.send('Page.reload');
  await new Promise((r) => setTimeout(r, 2500));

  const probe = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      hasWhale: typeof window.whale,
      whaleKeys: window.whale ? Object.keys(window.whale).length : 0,
      bodyState: document.body.dataset.state,
      bodyEdge: document.body.dataset.edge,
      video: (() => {
        const v = document.getElementById('anim');
        if (!v) return null;
        return { src: v.currentSrc || v.src, readyState: v.readyState, vw: v.videoWidth, vh: v.videoHeight, err: v.error ? v.error.code : null, paused: v.paused };
      })(),
      fallbackHidden: document.getElementById('fallback') ? document.getElementById('fallback').hidden : null,
      bubbleHidden: document.getElementById('bubble') ? document.getElementById('bubble').hidden : null,
      bubbleText: document.getElementById('bubble') ? document.getElementById('bubble').textContent : null,
      panelHidden: document.getElementById('panel') ? document.getElementById('panel').hidden : null,
      docTitle: document.title
    })`,
    returnByValue: true,
  });

  console.log('=== 页面状态 ===');
  console.log(probe.result.value);

  console.log('\n=== 运行时错误 ===');
  if (cdp.errors.length === 0) console.log('(无)');
  else for (const e of cdp.errors) console.log('  ' + e);

  process.exit(0);
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
