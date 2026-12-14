/**
 * 下载 sherpa-onnx 语音识别运行时。
 *
 * 为什么不放进仓库：
 *   这是 22.4MB 的预编译二进制（含 ONNX Runtime DLL），
 *   放仓库会让 clone 变慢，而且它是第三方产物，更新频率和本项目无关。
 *
 * 用法：
 *   node tools/fetch-sherpa.js
 *
 * 输出：
 *   vendor/sherpa-onnx-win-x64/
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');

const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'vendor', 'sherpa-onnx-win-x64');

/**
 * sherpa-onnx 的 Windows 预编译包。
 *
 * 优先用 npm 包（有版本号、校验和稳定），
 * 退回 GitHub Release（无 npm 时用）。
 */
const SOURCES = [
  {
    name: 'npm registry',
    async fetch(dest) {
      const meta = await json('https://registry.npmmirror.com/sherpa-onnx-win-x64/latest');
      const tarball = meta?.dist?.tarball;
      if (!tarball) throw new Error('npm 元数据里没有 tarball 地址');

      console.log(`  npm 版本: ${meta.version}`);
      console.log(`  下载: ${tarball}`);

      const tgz = path.join(os.tmpdir(), `sherpa-${Date.now()}.tgz`);
      await download(tarball, tgz);

      // 解 tar.gz：用系统的 tar（Win10+ 自带）
      const { execFileSync } = require('node:child_process');
      const extractDir = path.join(os.tmpdir(), `sherpa-extract-${Date.now()}`);
      fs.mkdirSync(extractDir, { recursive: true });
      execFileSync('tar', ['-xzf', tgz, '-C', extractDir], { stdio: 'inherit' });

      // 包里的内容在 package/ 下
      const src = path.join(extractDir, 'package');
      if (!fs.existsSync(src)) throw new Error('解压后找不到 package 目录');

      copyDir(src, dest);
      fs.rmSync(tgz, { force: true });
      fs.rmSync(extractDir, { recursive: true, force: true });
    },
  },
  {
    name: '本机 DSH（开发环境兜底）',
    async fetch(dest) {
      const local = path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
        'Programs',
        'DeepSeek Harness',
        'resources',
        'app.asar.unpacked',
        'dsh',
        'node_modules',
        'sherpa-onnx-win-x64',
      );
      if (!fs.existsSync(path.join(local, 'sherpa-onnx.node'))) {
        throw new Error('本机没有 DSH 的 sherpa-onnx');
      }
      console.log(`  从本机复制: ${local}`);
      copyDir(local, dest);
    },
  },
];

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function json(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { timeout: 20000, headers: { 'User-Agent': 'ClassWhale setup' } }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(b));
          } catch (e) {
            reject(new Error('响应不是 JSON'));
          }
        });
      })
      .on('error', reject)
      .on('timeout', function () {
        this.destroy();
        reject(new Error('超时'));
      });
  });
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const go = (u, redirects = 0) => {
      if (redirects > 8) return reject(new Error('重定向过多'));

      https
        .get(u, { timeout: 120000, headers: { 'User-Agent': 'ClassWhale setup' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return go(new URL(res.headers.location, u).href, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`HTTP ${res.statusCode}`));
          }

          const total = Number(res.headers['content-length'] || 0);
          let got = 0;
          const out = fs.createWriteStream(dest);

          res.on('data', (c) => {
            got += c.length;
            if (total > 0) {
              const pct = Math.floor((got / total) * 100);
              if (pct % 10 === 0) {
                process.stdout.write(`\r  下载中 ${pct}%  ${(got / 1048576).toFixed(1)}MB   `);
              }
            }
          });
          res.pipe(out);
          out.on('finish', () => out.close(() => resolve(got)));
          out.on('error', reject);
          res.on('error', reject);
        })
        .on('error', reject)
        .on('timeout', function () {
          this.destroy();
          reject(new Error('超时'));
        });
    };
    go(url);
  });
}

async function main() {
  console.log('准备下载 sherpa-onnx 运行时\n');

  if (fs.existsSync(path.join(DEST, 'sherpa-onnx.node'))) {
    console.log('已存在，跳过：', DEST);
    return;
  }

  let lastError = null;
  for (const src of SOURCES) {
    try {
      console.log(`尝试来源：${src.name}`);
      await src.fetch(DEST);
      console.log(`  ✓ 完成\n`);
      break;
    } catch (error) {
      lastError = error;
      console.log(`  ✗ 失败：${error.message}\n`);
    }
  }

  if (!fs.existsSync(path.join(DEST, 'sherpa-onnx.node'))) {
    console.error('所有来源都失败：', lastError?.message);
    console.error('\n手动方案：');
    console.error('  从 https://github.com/k2-fsa/sherpa-onnx/releases 下载');
    console.error('  把 sherpa-onnx-win-x64 里的文件放到：');
    console.error('  ' + DEST);
    process.exit(1);
  }

  const files = fs.readdirSync(DEST);
  const size = files.reduce((s, f) => s + fs.statSync(path.join(DEST, f)).size, 0);
  console.log(`完成：${DEST}`);
  console.log(`  ${files.length} 个文件，${(size / 1048576).toFixed(1)} MB`);
}

main().catch((error) => {
  console.error('失败：', error.message);
  process.exit(1);
});
