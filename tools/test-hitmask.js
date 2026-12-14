/**
 * 验证命中盒：在窗口内多点采样，看哪些点判为「命中角色」。
 *
 * 输出一张 ASCII 图，直观看出命中区形状对不对。
 */

const http = require('node:http');

const PORT = Number(process.argv[2] || 9444);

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
    ws.addEventListener('message', (event) => {
      const m = JSON.parse(event.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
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
      }, 20000);
    });
  }
}

async function main() {
  const list = JSON.parse(await get('/json'));
  const page = list.find((t) => t.type === 'page' && t.url.includes('pet.html'));
  if (!page) {
    console.log('找不到 pet.html');
    process.exit(1);
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });

  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');

  // 在窗口内按网格采样，问渲染端每个点是否命中
  const result = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const w = window.innerWidth, h = window.innerHeight;
      const cols = 30, rows = 16;
      let out = '';
      let hits = 0, total = 0;
      for (let r = 0; r < rows; r++) {
        let line = '';
        for (let c = 0; c < cols; c++) {
          const x = (c + 0.5) * w / cols;
          const y = (r + 0.5) * h / rows;
          // hitMask 是模块级变量，通过 window 拿不到，改用 DOM 事件模拟
          const hit = window.__hitTest ? window.__hitTest(x, y) : null;
          total++;
          if (hit === true) { line += '#'; hits++; }
          else if (hit === false) line += '.';
          else line += '?';
        }
        out += line + '\\n';
      }
      return JSON.stringify({ w, h, cols, rows, hits, total, map: out });
    })()`,
    returnByValue: true,
  });

  const data = JSON.parse(result.result.value);
  console.log(`窗口 ${data.w}x${data.h}，采样 ${data.cols}x${data.rows}`);
  console.log(`命中 ${data.hits}/${data.total} 个采样点`);
  console.log('');
  console.log(data.map);

  process.exit(0);
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
