'use strict';
/**
 * 语音识别（sherpa-onnx 离线引擎）。
 *
 * 设计决定：**只用 sherpa-onnx，不再降级到 Windows 系统识别。**
 *
 * 为什么去掉 Windows 引擎：
 *   1. 准确率太低（约 85%，会把「物体」听成「固体」）
 *   2. 依赖系统已安装的中文语音包，不是每台机器都有
 *   3. 两条引擎路径让排查问题变复杂
 *
 *   现在模型随应用分发，装机就能用，不需要用户做任何配置。
 *
 * 模型位置（按优先级）：
 *   1. resources/models/          ← 打包自带（推荐）
 *   2. %APPDATA%/ClassWhale/models/ ← 用户手动放置
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * 程序所在目录。
 *
 * 开发时是项目根目录；打包后是 resources 的上层。
 */
const APP_ROOT = path.join(__dirname, '..');

/** 打包后的资源目录（asar 外面那层）。 */
function resourcesDir() {
  return process.resourcesPath || path.join(APP_ROOT, '..');
}

/** 用户数据目录。 */
const USER_DATA = path.join(
  process.env.APPDATA || process.env.LOCALAPPDATA || os.homedir(),
  'ClassWhale',
);

/**
 * 找模型目录。
 *
 * 按优先级探测，覆盖打包版 / 源码版 / 旧版布局：
 *   1. 打包版：resources/models/
 *   2. 用户目录：%APPDATA%/ClassWhale/models/
 *   3. 旧版目录：~/.classwhale/models/
 */
function modelDir() {
  const candidates = [
    // 打包版
    path.join(resourcesDir(), 'models'),
    // 用户目录（手动放置）
    path.join(USER_DATA, 'models'),
    // 旧版兼容
    path.join(os.homedir(), '.classwhale', 'models'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'meta.json'))) return dir;
  }

  // 都没有：返回用户目录，作为「应该放这里」的提示
  return path.join(USER_DATA, 'models');
}

const MODEL_DIR = modelDir();

/* ============================================================
 * sherpa-onnx
 * ============================================================ */

let sherpaModule = null;
let sherpaRecognizer = null;
let sherpaMeta = null;

/**
 * 找 sherpa-onnx 原生模块。
 *
 * 覆盖三种运行环境：
 *   1. 打包版：resources/sherpa-onnx-win-x64/（extraResources 复制来的）
 *   2. 源码版：项目 vendor/sherpa-onnx-win-x64/
 *   3. 兼容旧的 node_modules 布局
 *
 * 踩过的坑：
 *   源码运行时 process.resourcesPath 指向 electron 自己的 resources
 *   （~/.dsh/electron/resources），那里没有我们的模块。
 *   所以不能只靠 resourcesPath，必须有项目目录的候选路径。
 */
function findSherpa() {
  const candidates = [
    // 打包版：程序资源目录
    path.join(resourcesDir(), 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),
    // 源码版：项目 vendor 目录
    path.join(APP_ROOT, 'vendor', 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),
    // 兼容 node_modules 布局
    path.join(APP_ROOT, 'node_modules', 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),
    path.join(APP_ROOT, '..', 'node_modules', 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),
  ];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** 读模型元数据。 */
function loadModelMeta() {
  if (sherpaMeta) return sherpaMeta;

  const metaPath = path.join(MODEL_DIR, 'meta.json');
  if (!fs.existsSync(metaPath)) return null;

  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

    // 校验文件真的在，且模型没有被截断
    if (!fs.existsSync(meta.entry) || !fs.existsSync(meta.tokens)) return null;
    if (fs.statSync(meta.entry).size < 1024 * 1024) return null;

    sherpaMeta = meta;
    return meta;
  } catch {
    return null;
  }
}

/** 初始化识别器（懒加载，只做一次）。 */
function getSherpaRecognizer() {
  if (sherpaRecognizer) return sherpaRecognizer;

  const sherpaPath = findSherpa();
  if (!sherpaPath) return null;

  const meta = loadModelMeta();
  if (!meta) return null;

  if (!sherpaModule) {
    sherpaModule = require(sherpaPath);
  }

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
    return null;
  }

  sherpaRecognizer = sherpaModule.createOfflineRecognizer(config);
  return sherpaRecognizer;
}

/** 用 sherpa 识别。 */
function recognizeWithSherpa(samples) {
  const recognizer = getSherpaRecognizer();
  if (!recognizer) return null;

  const stream = sherpaModule.createOfflineStream(recognizer);

  /*
   * acceptWaveformOffline 的参数形式（实测确认）：
   *   第二个参数是对象 { samples, sampleRate }
   */
  sherpaModule.acceptWaveformOffline(stream, { samples, sampleRate: 16000 });
  sherpaModule.decodeOfflineStream(recognizer, stream);

  const json = sherpaModule.getOfflineStreamResultAsJson(stream);

  try {
    const parsed = JSON.parse(json);
    return { text: (parsed.text || '').trim(), engine: 'sherpa-onnx' };
  } catch {
    return { text: String(json).trim(), engine: 'sherpa-onnx' };
  }
}

/* ============================================================
 * WAV 工具
 * ============================================================ */

/** 把 Float32 采样写成 16 位 PCM WAV。 */
function writeWav(filePath, samples, sampleRate) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }

  fs.writeFileSync(filePath, buf);
  return buf.length;
}

/** 读 WAV，返回 16kHz 单声道 Float32。 */
function readWav(filePath) {
  const buf = fs.readFileSync(filePath);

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

  if (!fmt || dataStart < 0) throw new Error('WAV 结构不完整');
  if (fmt.bitsPerSample !== 16) throw new Error(`只支持 16 位 PCM，当前 ${fmt.bitsPerSample} 位`);

  const sampleCount = Math.floor(dataLen / (2 * fmt.channels));
  const samples = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < fmt.channels; ch++) {
      sum += buf.readInt16LE(dataStart + (i * fmt.channels + ch) * 2);
    }
    samples[i] = sum / fmt.channels / 32768;
  }

  if (fmt.sampleRate !== 16000) {
    return { samples: resample(samples, fmt.sampleRate, 16000), sampleRate: 16000 };
  }
  return { samples, sampleRate: 16000 };
}

/** 线性重采样。 */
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

/* ============================================================
 * 对外接口
 * ============================================================ */

/** 探测可用性。 */
function probe() {
  const sherpa = findSherpa();
  const meta = loadModelMeta();

  return {
    sherpaRuntime: Boolean(sherpa),
    sherpaModel: Boolean(meta),
    sherpaModelKind: meta?.recognizer ?? null,
    engine: sherpa && meta ? 'sherpa-onnx' : 'none',
    ready: Boolean(sherpa && meta),
    modelDir: MODEL_DIR,

    /** 如果不可用，给出人话说明。 */
    error: !sherpa
      ? '缺少语音识别运行时（sherpa-onnx），请重新安装 ClassWhale'
      : !meta
        ? `缺少语音模型，请把模型文件放到：${MODEL_DIR}`
        : null,
  };
}

/**
 * 识别一段音频。
 *
 * @param {Float32Array} samples 16kHz 单声道采样
 */
async function transcribe(samples) {
  const start = Date.now();
  const info = probe();

  if (!info.ready) {
    return { ok: false, error: info.error, ms: Date.now() - start };
  }

  try {
    const r = recognizeWithSherpa(samples);
    if (!r) {
      return { ok: false, error: '语音识别初始化失败', ms: Date.now() - start };
    }
    return { ok: true, text: r.text, engine: r.engine, ms: Date.now() - start };
  } catch (error) {
    return { ok: false, error: error.message, ms: Date.now() - start };
  }
}

/** 识别一个 WAV 文件。 */
async function transcribeFile(filePath) {
  const { samples } = readWav(filePath);
  return transcribe(samples);
}

/**
 * 预热模型。
 *
 * 首次识别要 3+ 秒（加载 217MB 模型 + 初始化 ONNX Runtime），
 * 预热后只要 ~300ms。启动后后台加载一次，用户第一次说话就不卡。
 */
function warmup() {
  const info = probe();
  if (!info.ready) {
    return { ok: false, reason: info.error || '模型不可用' };
  }

  const start = Date.now();
  try {
    const recognizer = getSherpaRecognizer();
    if (!recognizer) return { ok: false, reason: '识别器创建失败' };

    // 跑一次 1 秒静音，把计算图预热
    const silence = new Float32Array(16000);
    const stream = sherpaModule.createOfflineStream(recognizer);
    sherpaModule.acceptWaveformOffline(stream, { samples: silence, sampleRate: 16000 });
    sherpaModule.decodeOfflineStream(recognizer, stream);
    sherpaModule.getOfflineStreamResultAsJson(stream);

    return { ok: true, ms: Date.now() - start, engine: info.sherpaModelKind };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

module.exports = {
  probe,
  transcribe,
  transcribeFile,
  warmup,
  readWav,
  writeWav,
  resample,
  MODEL_DIR,
};
