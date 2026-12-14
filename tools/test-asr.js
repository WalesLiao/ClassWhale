/**
 * 命令行 ASR 验证。
 *
 * 先不做 UI，只验证：
 *   1. sherpa-onnx 能不能加载模型
 *   2. 识别一段音频要多久
 *   3. 中文识别效果如何
 *
 * 用法：
 *   node tools/test-asr.js <音频文件.wav>
 *   node tools/test-asr.js --record 5      （录 5 秒麦克风再识别）
 *   node tools/test-asr.js --self           （生成一段测试音，测链路）
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

/* ---------------- 定位 sherpa-onnx ---------------- */

/**
 * 找 sherpa-onnx 原生模块。
 *
 * 优先用 DSH 自带的那份（已验证可用，含 ONNX Runtime），
 * 找不到再退回项目 node_modules。
 */
function findSherpa() {
  const candidates = [
    // DSH 自带（Windows）
    path.join(
      process.env.LOCALAPPDATA || '',
      'Programs',
      'DeepSeek Harness',
      'resources',
      'app.asar.unpacked',
      'dsh',
      'node_modules',
      'sherpa-onnx-win-x64',
      'sherpa-onnx.node',
    ),
    // 项目自己的
    path.join(__dirname, '..', 'node_modules', 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),
  ];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/* ---------------- 模型 ---------------- */

const MODEL_DIR = path.join(os.homedir(), '.classwhale', 'models');

function loadMeta() {
  const metaPath = path.join(MODEL_DIR, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    console.error('模型还没下载。先运行：');
    console.error('  node tools\\fetch-asr-model.js');
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
}

/* ---------------- 音频 ---------------- */

/**
 * 读 WAV 文件，返回 16kHz 单声道 Float32Array。
 *
 * sherpa-onnx 要的是 [-1, 1] 的 Float32 采样。
 * 只支持 PCM16 单声道；其它格式报错，让用户先转。
 */
function readWav(filePath) {
  const buf = fs.readFileSync(filePath);

  // RIFF 头
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是 WAV 文件');
  }

  let offset = 12;
  let fmt = null;
  let dataStart = -1;
  let dataLen = 0;

  while (offset < buf.length - 8) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);

    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(offset + 8),
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        bitsPerSample: buf.readUInt16LE(offset + 22),
      };
    } else if (id === 'data') {
      dataStart = offset + 8;
      dataLen = size;
      break;
    }

    offset += 8 + size + (size % 2);
  }

  if (!fmt || dataStart < 0) throw new Error('WAV 缺少 fmt 或 data 块');
  if (fmt.audioFormat !== 1) throw new Error(`不支持的编码（format=${fmt.audioFormat}），需要 PCM`);
  if (fmt.bitsPerSample !== 16) throw new Error(`需要 16 位采样，当前 ${fmt.bitsPerSample} 位`);

  // PCM16 → Float32，多声道取平均
  const sampleCount = Math.floor(dataLen / (2 * fmt.channels));
  const samples = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < fmt.channels; ch++) {
      sum += buf.readInt16LE(dataStart + (i * fmt.channels + ch) * 2);
    }
    samples[i] = sum / fmt.channels / 32768;
  }

  return { samples, sampleRate: fmt.sampleRate, channels: fmt.channels };
}

/** 线性重采样到 16kHz（够用，不必追求高音质）。 */
function resample(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples;

  const ratio = toRate / fromRate;
  const outLen = Math.floor(samples.length * ratio);
  const out = new Float32Array(outLen);

  for (let i = 0; i < outLen; i++) {
    const srcPos = i / ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const frac = srcPos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }

  return out;
}

/* ---------------- 录音（可选） ---------------- */

/**
 * 用 PowerShell 录一段麦克风。
 *
 * 这是最省事的做法：不引入原生音频库，
 * 系统自带 .NET 的 WaveIn 就能录。
 */
function recordWav(seconds, outPath) {
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
Add-Type -AssemblyName System.Speech
$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
`;

  // System.Speech 录音不方便，改用 waveIn 的 P/Invoke 太长。
  // 这里用 ffmpeg 如果存在，否则提示用户。
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) {
    console.error('录音需要 ffmpeg。请：');
    console.error('  1. 手动录一段 wav 然后传路径，或');
    console.error('  2. 安装 ffmpeg 后重试');
    process.exit(1);
  }

  console.log(`录音 ${seconds} 秒...（说话）`);
  execFileSync(
    ffmpeg,
    ['-y', '-f', 'dshow', '-i', 'audio=麦克风', '-t', String(seconds), '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', outPath],
    { stdio: 'inherit', timeout: (seconds + 10) * 1000 },
  );
}

function findFfmpeg() {
  const candidates = [
    path.join(os.homedir(), 'AppData', 'Local', 'Temp', 'dsh-pet-clone', 'ffmpeg.exe'),
    'ffmpeg',
  ];
  for (const c of candidates) {
    if (c === 'ffmpeg') continue;
    if (fs.existsSync(c)) return c;
  }
  // 项目 tools 里下的那个
  const local = path.join(__dirname, '..', 'tools', 'node_modules');
  try {
    const dirs = fs.readdirSync(local);
    for (const d of dirs) {
      if (d.includes('ffmpeg-installer')) {
        const found = findFileRecursive(path.join(local, d), 'ffmpeg.exe');
        if (found) return found;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

function findFileRecursive(dir, name, depth = 0) {
  if (depth > 6) return null;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === name) return p;
      if (entry.isDirectory()) {
        const r = findFileRecursive(p, name, depth + 1);
        if (r) return r;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const sherpaPath = findSherpa();
  if (!sherpaPath) {
    console.error('找不到 sherpa-onnx 原生模块。');
    console.error('需要 DSH 或 npm 安装 sherpa-onnx-win-x64。');
    process.exit(1);
  }
  console.log(`sherpa-onnx: ${sherpaPath}`);

  const sherpa = require(sherpaPath);
  const meta = loadMeta();
  console.log(`模型: ${meta.model} (${meta.recognizer})`);

  const args = process.argv.slice(2);
  let wavPath = args.find((a) => !a.startsWith('--'));

  if (args.includes('--record')) {
    const idx = args.indexOf('--record');
    const seconds = Number(args[idx + 1] || 5);
    wavPath = path.join(os.tmpdir(), `cw-rec-${Date.now()}.wav`);
    recordWav(seconds, wavPath);
  }

  if (!wavPath || !fs.existsSync(wavPath)) {
    console.error('用法: node tools\\test-asr.js <音频.wav>');
    console.error('      node tools\\test-asr.js --record 5');
    process.exit(1);
  }

  console.log(`音频: ${wavPath}`);

  // 读音频
  const t0 = Date.now();
  const { samples, sampleRate, channels } = readWav(wavPath);
  const resampled = resample(samples, sampleRate, 16000);
  const durationSec = resampled.length / 16000;
  console.log(`时长: ${durationSec.toFixed(2)} 秒（原始 ${sampleRate}Hz ${channels}ch）`);

  // 建识别器
  console.log('\n加载模型（首次较慢）...');
  console.log(`  ${meta.entry}`);
  console.log(`  ${meta.tokens}`);

  const config = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      tokens: meta.tokens,
      numThreads: 2,
      debug: 0,
      provider: 'cpu',
    },
  };

  if (meta.recognizer === 'sensevoice') {
    config.modelConfig.senseVoice = {
      model: meta.entry,
      useInverseTextNormalization: 1,
      language: 'auto',
    };
  } else if (meta.recognizer === 'paraformer') {
    config.modelConfig.paraformer = { model: meta.entry };
  } else {
    console.error(`不认识的识别器：${meta.recognizer}`);
    process.exit(1);
  }

  const loadStart = Date.now();
  const recognizer = sherpa.createOfflineRecognizer(config);
  console.log(`模型加载耗时: ${Date.now() - loadStart} ms`);

  // 识别
  console.log('\n识别中...');
  const recogStart = Date.now();
  const stream = sherpa.createOfflineStream(recognizer);
  sherpa.acceptWaveformOffline(stream, 16000, resampled);
  sherpa.decodeOfflineStream(recognizer, stream);
  const result = sherpa.getOfflineStreamResultAsJson(stream);
  const recogMs = Date.now() - recogStart;

  console.log('\n=== 结果 ===');
  let parsed;
  try {
    parsed = JSON.parse(result);
  } catch {
    parsed = { text: result };
  }
  console.log('文字:', parsed.text || '(空)');

  console.log('\n=== 性能 ===');
  console.log(`音频时长: ${durationSec.toFixed(2)} 秒`);
  console.log(`识别耗时: ${recogMs} ms`);
  console.log(`实时率:   ${(durationSec * 1000 / recogMs).toFixed(2)}x（越大越快）`);
  console.log(`总耗时:   ${Date.now() - t0} ms`);
}

main().catch((error) => {
  console.error('\n失败:', error.message);
  if (error.stack) console.error(error.stack.split('\n').slice(0, 5).join('\n'));
  process.exit(1);
});
