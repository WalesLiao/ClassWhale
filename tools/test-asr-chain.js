/**
 * 验证语音识别的完整链路（渲染端 → 主进程 → ASR 引擎）。
 *
 * 不动麦克风（无法自动录音），只验证：
 *   1. asrProbe 能拿到引擎信息
 *   2. 用一段预先准备好的 PCM 数据跑通 transcribe
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PORT = 9444;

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
        if (m.error) reject(new Error(m.error.message || JSON.stringify(m.error)));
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
      }, 60000);
    });
  }
}

async function ev(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    return { __err: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
  }
  return r.result.value;
}

/** 读 WAV 转成 Float32 base64（模拟渲染端传来的数据）。 */
function wavToBase64Pcm(wavPath) {
  const buf = fs.readFileSync(wavPath);

  let offset = 12;
  let fmt = null;
  let dataStart = -1;
  let dataLen = 0;

  while (offset < buf.length - 8) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = {
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
      };
    } else if (id === 'data') {
      dataStart = offset + 8;
      dataLen = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }

  const sampleCount = Math.floor(dataLen / (2 * fmt.channels));
  const floats = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < fmt.channels; ch++) {
      sum += buf.readInt16LE(dataStart + (i * fmt.channels + ch) * 2);
    }
    floats[i] = sum / fmt.channels / 32768;
  }

  return { base64: Buffer.from(floats.buffer).toString('base64'), seconds: sampleCount / fmt.sampleRate };
}

async function main() {
  const list = JSON.parse(await get('/json'));
  const page = list.find((t) => t.type === 'page' && t.url.includes('panel.html'));
  if (!page) {
    console.error('panel.html 没找到');
    process.exit(1);
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');

  console.log('=== 1. 引擎探测 ===');
  const probe = await ev(cdp, 'window.whale.asrProbe().then(r => JSON.stringify(r))');
  console.log(probe);

  console.log('\n=== 2. 用测试音频跑完整链路 ===');
  const wavPath = path.join(os.tmpdir(), 'cw-asr-test.wav');
  if (!fs.existsSync(wavPath)) {
    console.error('测试音频不存在:', wavPath);
    process.exit(1);
  }

  const { base64, seconds } = wavToBase64Pcm(wavPath);
  console.log(`音频时长: ${seconds.toFixed(2)} 秒，base64 长度: ${base64.length}`);

  const t0 = Date.now();
  const result = await ev(cdp, `window.whale.transcribe(${JSON.stringify(base64)}).then(r => JSON.stringify(r))`);
  const total = Date.now() - t0;

  console.log('\n识别结果:');
  try {
    const parsed = JSON.parse(result);
    console.log('  ok:', parsed.ok);
    console.log('  text:', parsed.text);
    console.log('  engine:', parsed.engine);
    console.log('  ms:', parsed.ms);
    if (parsed.error) console.log('  error:', parsed.error);
  } catch {
    console.log('  raw:', result);
  }
  console.log('  端到端耗时:', total, 'ms');

  console.log('\n=== 3. 再跑一次（模型已加载，看速度）===');
  const t1 = Date.now();
  const result2 = await ev(cdp, `window.whale.transcribe(${JSON.stringify(base64)}).then(r => JSON.stringify(r))`);
  const total2 = Date.now() - t1;
  const parsed2 = JSON.parse(result2);
  console.log('  识别:', parsed2.text);
  console.log('  耗时:', total2, 'ms  (音频 ' + seconds.toFixed(2) + ' 秒)');
  console.log('  实时率:', (seconds * 1000 / total2).toFixed(1) + 'x');

  process.exit(0);
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
