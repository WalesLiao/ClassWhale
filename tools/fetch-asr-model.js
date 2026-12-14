/**
 * 下载 ASR 模型。
 *
 * 只下需要的文件（不是整个 1GB 的包）：
 *   model.int8.onnx   量化模型，约 217MB
 *   tokens.txt        词表，几百 KB
 *
 * 打包分发时，模型不随安装包提供（体积太大），
 * 用户在首次使用语音时按提示下载到这里：
 *   %APPDATA%\ClassWhale\models\
 *
 * 多源重试：
 *   HF-Mirror（国内快）
 *   官方 HF
 *
 * 用法：
 *   node tools/fetch-asr-model.js                 （默认 paraformer）
 *   node tools/fetch-asr-model.js --model sensevoice
 */

const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * 模型目录：和 asr.js 保持一致（%APPDATA%\ClassWhale\models）。
 *
 * 注意不要用 ~/.classwhale —— 打包后约定用 %APPDATA%。
 */
const OUT_DIR = path.join(
  process.env.APPDATA || process.env.LOCALAPPDATA || os.homedir(),
  'ClassWhale',
  'models',
);

/** 可选模型配置。 */
const MODELS = {
  sensevoice: {
    name: 'SenseVoice Small（中英日韩粤）',
    files: {
      'model.int8.onnx': [
        'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
        'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
      ],
      'tokens.txt': [
        'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
        'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
      ],
    },
    recognizer: 'sensevoice',
  },
  paraformer: {
    name: 'Paraformer 中文（更小）',
    files: {
      'model.int8.onnx': [
        'https://hf-mirror.com/csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09/resolve/main/model.int8.onnx',
        'https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09/resolve/main/model.int8.onnx',
      ],
      'tokens.txt': [
        'https://hf-mirror.com/csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09/resolve/main/tokens.txt',
        'https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09/resolve/main/tokens.txt',
      ],
    },
    recognizer: 'paraformer',
  },
};

const which = process.argv.includes('--model')
  ? process.argv[process.argv.indexOf('--model') + 1]
  : 'paraformer';

const model = MODELS[which];
if (!model) {
  console.error(`未知模型：${which}`);
  console.error(`可用：${Object.keys(MODELS).join(', ')}`);
  process.exit(1);
}

/**
 * 下载单个 URL 到文件，支持重定向和进度显示。
 */
function download(url, dest, label) {
  return new Promise((resolve, reject) => {
    const go = (u, redirects = 0) => {
      if (redirects > 8) return reject(new Error('重定向过多'));

      const req = https.get(
        u,
        {
          timeout: 180000,
          headers: { 'User-Agent': 'Mozilla/5.0 (ClassWhale model fetcher)' },
        },
        (res) => {
          // 处理重定向。HF-Mirror 会给相对路径，必须用 new URL 解析
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            let next;
            try {
              next = new URL(res.headers.location, u).href;
            } catch {
              return reject(new Error(`重定向地址无法解析`));
            }
            return go(next, redirects + 1);
          }

          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`HTTP ${res.statusCode}`));
          }

          const total = Number(res.headers['content-length'] || 0);
          let got = 0;
          let lastPct = -1;

          const out = fs.createWriteStream(dest);

          res.on('data', (chunk) => {
            got += chunk.length;
            if (total > 0) {
              const pct = Math.floor((got / total) * 100);
              if (pct !== lastPct && pct % 2 === 0) {
                lastPct = pct;
                process.stdout.write(
                  `\r  ${label}  ${pct}%  ${(got / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB   `,
                );
              }
            }
          });

          res.pipe(out);

          out.on('finish', () => {
            out.close(() => {
              process.stdout.write(`\r  ${label}  完成 ${(got / 1048576).toFixed(1)} MB          \n`);
              resolve(got);
            });
          });

          out.on('error', reject);
          res.on('error', reject);
        },
      );

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('超时'));
      });
    };

    go(url);
  });
}

/** 依次尝试多个源。 */
async function downloadWithFallback(urls, dest, label) {
  const errors = [];
  for (const url of urls) {
    const host = new URL(url).host;
    try {
      await download(url, dest, `${label} @${host}`);
      return true;
    } catch (error) {
      errors.push(`${host}: ${error.message}`);
      process.stdout.write(`\r  ${label} @${host} 失败（${error.message}），换源...          \n`);
      try {
        fs.unlinkSync(dest);
      } catch {
        /* ignore */
      }
    }
  }
  return { failed: true, errors };
}

async function main() {
  console.log(`\n准备下载：${model.name}`);
  console.log(`目标目录：${OUT_DIR}\n`);

  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const [filename, urls] of Object.entries(model.files)) {
    const dest = path.join(OUT_DIR, filename);

    // 已存在就跳过
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) {
      const mb = (fs.statSync(dest).size / 1048576).toFixed(1);
      console.log(`  ${filename}  已存在（${mb} MB），跳过`);
      continue;
    }

    const result = await downloadWithFallback(urls, dest, filename);

    if (result && result.failed) {
      console.error(`\n  ✗ ${filename} 所有源都失败：`);
      for (const e of result.errors) console.error(`      ${e}`);
      process.exit(1);
    }
  }

  // 写元数据
  const meta = {
    model: which,
    recognizer: model.recognizer,
    entry: path.join(OUT_DIR, 'model.int8.onnx'),
    tokens: path.join(OUT_DIR, 'tokens.txt'),
    downloadedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

  console.log(`\n完成。模型位置：`);
  console.log(`  ${meta.entry}`);
  console.log(`  ${meta.tokens}`);
}

main().catch((error) => {
  console.error('\n失败：', error.message);
  process.exit(1);
});
