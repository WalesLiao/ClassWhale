/**
 * 准备打包所需的资源。
 *
 * 把不能进 asar 的东西复制到 dist/staging/resources：
 *   - sherpa-onnx 原生模块（.node + .dll，Node 需要真实文件路径）
 * 图标、asar 内容由 pack.js 处理。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
/*
 * 写到独立的 prepared-resources 目录，
 * 不和 pack.js 的 staging 冲突（staging 会被运行时文件覆盖）。
 */
const STAGING = path.join(ROOT, 'dist', 'prepared-resources');
const RES = path.join(STAGING, 'resources');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function findSherpaDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(ROOT, 'node_modules', 'sherpa-onnx-win-x64'),
    path.join(
      localAppData,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'app.asar.unpacked',
      'dsh',
      'node_modules',
      'sherpa-onnx-win-x64',
    ),
  ];
  for (const p of candidates) {
    if (fs.existsSync(path.join(p, 'sherpa-onnx.node'))) return p;
  }
  return null;
}

function main() {
  console.log('准备打包资源...\n');

  fs.mkdirSync(RES, { recursive: true });

  // ---- sherpa-onnx 原生模块 ----
  const sherpaSrc = findSherpaDir();
  if (sherpaSrc) {
    const dest = path.join(RES, 'sherpa-onnx-win-x64');
    copyDir(sherpaSrc, dest);
    const files = fs.readdirSync(dest);
    const size = files.reduce((s, f) => s + fs.statSync(path.join(dest, f)).size, 0);
    console.log(`✓ sherpa-onnx 原生模块 → resources/sherpa-onnx-win-x64`);
    console.log(`  ${files.length} 个文件，${(size / 1048576).toFixed(1)} MB`);
  } else {
    console.log('⚠ 找不到 sherpa-onnx，语音将只能用 Windows 系统识别');
  }

  // ---- 模型（默认打包，可用 --no-model 排除）----
  const modelCandidates = [
    path.join(process.env.APPDATA || '', 'ClassWhale', 'models'),
    path.join(os.homedir(), '.classwhale', 'models'),
  ];

  // 默认带模型：分发版开箱即用，不依赖用户下载
  const skipModel = process.argv.includes('--no-model');

  if (skipModel) {
    console.log('· 按要求跳过 ASR 模型（--no-model）');
  } else {
    const modelSrc = modelCandidates.find((p) => fs.existsSync(path.join(p, 'meta.json')));
    if (modelSrc) {
      const dest = path.join(RES, 'models');
      fs.mkdirSync(dest, { recursive: true });
      for (const f of ['meta.json', 'model.int8.onnx', 'tokens.txt']) {
        const s = path.join(modelSrc, f);
        if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dest, f));
      }
      const size = fs.readdirSync(dest).reduce((s, f) => s + fs.statSync(path.join(dest, f)).size, 0);
      console.log(`✓ ASR 模型 → resources/models（${(size / 1048576).toFixed(0)} MB）`);
    } else {
      console.log('⚠ 本地没有 ASR 模型，打包后语音不可用');
      console.log('  先运行：node tools\\fetch-asr-model.js');
    }
  }

  console.log('\n资源准备完成:', RES);
}

main();
