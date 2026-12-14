/**
 * 检查桌宠窗口收缩后的状态。
 *
 * 不动真实鼠标，纯读状态。
 */

const http = require('node:http');
const { execFileSync } = require('node:child_process');

const PORT = Number(process.argv[2] || 9444);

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
          reject(new Error('timeout'));
        }
      }, 15000);
    });
  }
}

function winRects() {
  const ps = `
Add-Type @'
using System;using System.Text;using System.Runtime.InteropServices;
public class HH{
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb,IntPtr l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
 public struct RECT{public int L,T,R,B;}
 public delegate bool EnumProc(IntPtr h,IntPtr l);
 public static string Dump(){
  var sb=new StringBuilder();
  EnumWindows((h,l)=>{
   var b=new StringBuilder(256); GetWindowTextW(h,b,256);
   if(b.ToString().Contains("ClassWhale")){ RECT r; GetWindowRect(h,out r);
     sb.AppendLine(((r.R-r.L))+"x"+((r.B-r.T))+" @"+r.L+","+r.T); }
   return true;},IntPtr.Zero);
  return sb.ToString();}}
'@
[HH]::Dump()
`;
  return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
}

async function main() {
  console.log('=== 窗口 ===');
  console.log(winRects());

  const list = JSON.parse(await get('/json'));
  const page = list.find((t) => t.type === 'page' && t.url.includes('pet.html'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');

  const state = await cdp.send('Runtime.evaluate', {
    expression: 'JSON.stringify(window.__petState())',
    returnByValue: true,
  });
  console.log('\n=== 渲染端状态 ===');
  console.log(state.result.value);

  const size = await cdp.send('Runtime.evaluate', {
    expression: 'JSON.stringify({ w: window.innerWidth, h: window.innerHeight })',
    returnByValue: true,
  });
  console.log('\n=== 内容区尺寸 ===');
  console.log(size.result.value);

  const video = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      style: document.getElementById('anim').getAttribute('style'),
      rect: document.getElementById('anim').getBoundingClientRect()
    })`,
    returnByValue: true,
  });
  console.log('\n=== 视频 ===');
  console.log(video.result.value);

  process.exit(0);
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
