/**
 * 按 dsh-pet 的方式获取 Electron。
 *
 * 为什么不用 pnpm：pnpm 会拦截 electron 的 install 脚本，
 * 而且装进 node_modules 的版本和我们想测的版本绑死。
 * 这里独立下载到 ~/.dsh/electron，跟 dsh-pet 完全一致。
 *
 * 用法：
 *   node tools/fetch-electron.js            下载默认版本
 *   node tools/fetch-electron.js 45.5.0     指定版本
 */

const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const https = require('node:https');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const VERSION = process.argv[2] || '45.5.0';
const MIRROR = 'https://npmmirror.com/mirrors/electron/';
const PLAT = process.platform;
const ARCH = process.arch;

const HOME = process.env.DSH_HOME || join(os.homedir(), '.dsh');
const TARGET_DIR = join(HOME, 'electron');

const EXE_REL =
  PLAT === 'win32' ? 'electron.exe' : PLAT === 'darwin' ? join('Electron.app', 'Contents', 'MacOS', 'Electron') : 'electron';
const EXE = join(TARGET_DIR, EXE_REL);

function log(message) {
  console.log(`[fetch-electron] ${message}`);
}

/** 拿到官方 SHA256，用于校验。 */
function fetchChecksums() {
  const url = `https://registry.npmmirror.com/-/binary/electron/${VERSION}/SHASUMS256.txt`;
  return new Promise((resolve, reject) => {
    https
      .get(url, { timeout: 20000 }, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`SHASUMS 下载失败 HTTP ${res.statusCode}`));
          res.resume();
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body));
      })
      .on('error', reject)
      .on('timeout', function () {
        this.destroy(new Error('SHASUMS 超时'));
      });
  });
}

/** 流式下载到文件，带进度。 */
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const go = (u, redirects = 0) => {
      if (redirects > 5) return reject(new Error('重定向过多'));
      https
        .get(u, { timeout: 60000 }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return go(res.headers.location, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`下载失败 HTTP ${res.statusCode}`));
          }
          const total = Number(res.headers['content-length'] || 0);
          let got = 0;
          let lastPrint = 0;
          const out = require('node:fs').createWriteStream(dest);
          res.on('data', (chunk) => {
            got += chunk.length;
            const now = Date.now();
            if (now - lastPrint > 1500 && total > 0) {
              lastPrint = now;
              const pct = ((got / total) * 100).toFixed(0);
              log(`  ${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB (${pct}%)`);
            }
          });
          res.pipe(out);
          out.on('finish', () => out.close(() => resolve()));
          out.on('error', reject);
        })
        .on('error', reject)
        .on('timeout', function () {
          this.destroy(new Error('下载超时'));
        });
    };
    go(url);
  });
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function main() {
  log(`目标版本 v${VERSION}  平台 ${PLAT}-${ARCH}`);
  log(`安装目录 ${TARGET_DIR}`);

  if (existsSync(EXE)) {
    log('已存在，直接复用：' + EXE);
    console.log(EXE);
    return;
  }

  mkdirSync(TARGET_DIR, { recursive: true });

  const zipName = `electron-v${VERSION}-${PLAT}-${ARCH}.zip`;
  const zipUrl = `${MIRROR}v${VERSION}/${zipName}`;
  const zipPath = join(TARGET_DIR, zipName);

  log('获取校验和...');
  let expected = null;
  try {
    const sums = await fetchChecksums();
    const line = sums.split('\n').find((l) => l.trim().endsWith(zipName));
    if (line) expected = line.trim().split(/\s+/)[0];
    log(expected ? `期望 SHA256: ${expected.slice(0, 16)}…` : '（校验和里没找到这个文件）');
  } catch (error) {
    log(`跳过校验和：${error.message}`);
  }

  log(`下载 ${zipUrl}`);
  await download(zipUrl, zipPath);

  if (expected) {
    const actual = sha256(zipPath);
    if (actual !== expected) {
      rmSync(zipPath, { force: true });
      throw new Error(`SHA256 不匹配\n期望 ${expected}\n实际 ${actual}`);
    }
    log('SHA256 校验通过');
  }

  log('解压...');
  // Windows 用 PowerShell 的 Expand-Archive，避免引第三方依赖
  if (PLAT === 'win32') {
    execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${TARGET_DIR}' -Force`],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', TARGET_DIR], { stdio: 'inherit' });
  }

  rmSync(zipPath, { force: true });

  if (!existsSync(EXE)) {
    throw new Error(`解压完成但找不到可执行文件：${EXE}`);
  }

  log('完成');
  console.log(EXE);
}

main().catch((error) => {
  console.error(`[fetch-electron] ${error.message}`);
  process.exit(1);
});
