/**
 * 打包为可分发的 Windows 目录。
 *
 * 思路：
 *   本机没有 npm/pnpm，装不了 electron-builder。
 *   但 Electron 运行时已经在 %USERPROFILE%\.dsh\electron\，
 *   直接复用它 + 把应用代码打包成 app.asar，就能得到完全可用的分发目录。
 *
 * 产物结构（和 electron-builder 的 dir 目标等价）：
 *   dist/ClassWhale-win32-x64/
 *     ClassWhale.exe              ← 启动器
 *     resources/
 *       app.asar                  ← 应用代码
 *       sherpa-onnx-win-x64/      ← 原生模块（必须在 asar 外）
 *       models/                   ← ASR 模型（可选）
 *
 * 用法：
 *   node tools/pack.js
 *   node tools/pack.js --with-model
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const STAGING = path.join(DIST, 'staging');
const OUT_NAME = 'ClassWhale-win32-x64';
const OUT = path.join(DIST, OUT_NAME);

/* ---------------- 工具 ---------------- */

function rmrf(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

function copyDir(src, dest, filter = () => true) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (!filter(s, entry)) continue;
    if (entry.isDirectory()) copyDir(s, d, filter);
    else fs.copyFileSync(s, d);
  }
}

function dirSize(p) {
  let total = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else total += fs.statSync(f).size;
    }
  };
  try {
    walk(p);
  } catch {
    /* ignore */
  }
  return total;
}

/* ---------------- 找 Electron 运行时 ---------------- */

function findPythonForIcon() {
  const candidates = [
    process.env.CLASSWHALE_PYTHON,
    path.join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (c.includes(path.sep) && fs.existsSync(c)) return c;
  }
  return null;
}

function findElectronDir() {
  const candidates = [
    path.join(os.homedir(), '.dsh', 'electron'),
    path.join(ROOT, 'node_modules', 'electron', 'dist'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(path.join(p, 'electron.exe'))) return p;
  }
  return null;
}

/* ---------------- 写 asar ---------------- */

/**
 * 写一个最简 asar 包。
 *
 * asar 文件结构（Chromium pickle 格式，实测确认）：
 *
 *   [0..4)    uint32 = 4 + jsonLen + padding   ← header pickle 内容总长
 *   [4..8)    uint32 = jsonLen                 ← JSON 字符串长度
 *   [8..)     JSON（目录表）
 *   补零到 4 字节对齐
 *   [之后]    所有文件数据，按 header 里的 offset 顺序拼接
 *
 * header JSON 结构：
 *   { "files": { "electron/main.js": { "size": n, "offset": "0" } } }
 *
 * 踩过的坑：
 *   第一次实现多写了一层 pickle 长度，Electron 报
 *   "Failed to parse header size from ...".
 *   正确的做法是：第 1 个 uint32 就是整个 header 内容的长度
 *   （不含它自己那 4 字节），第 2 个 uint32 是 JSON 长度。
 */
function buildAsar(sourceDir, outFile) {
  // 收集要打包的文件（相对路径 + 绝对路径）
  const files = [];
  const walk = (dir, rel = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, r);
      else files.push({ rel: r, abs });
    }
  };
  walk(sourceDir);

  // 按路径排序，保证输出稳定
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  let offset = 0;
  const fileEntries = {};
  const chunks = [];

  for (const f of files) {
    const data = fs.readFileSync(f.abs);
    fileEntries[f.rel] = { size: data.length, offset: String(offset) };
    chunks.push(data);
    offset += data.length;
  }

  const headerJson = JSON.stringify({ files: fileEntries });
  const jsonBuf = Buffer.from(headerJson, 'utf8');

  // JSON 长度 + 4 字节长度字段，再补齐到 4 的倍数
  const jsonLen = jsonBuf.length;
  const headerContentLen = 4 + jsonLen; // 长度字段 + JSON
  const pad = (4 - (headerContentLen % 4)) % 4;

  const header = Buffer.alloc(8 + jsonLen + pad);
  // 第 1 个 uint32：header 内容总长（从它自己之后算起）
  header.writeUInt32LE(headerContentLen + pad, 0);
  // 第 2 个 uint32：JSON 字符串长度
  header.writeUInt32LE(jsonLen, 4);
  // JSON
  jsonBuf.copy(header, 8);
  // 剩余是 pad，已是 0

  fs.writeFileSync(outFile, Buffer.concat([header, ...chunks]));
  return { files: files.length, bytes: fs.statSync(outFile).size };
}

/* ---------------- 主流程 ---------------- */

function main() {
  console.log('=== ClassWhale 打包 ===\n');

  const electronDir = findElectronDir();
  if (!electronDir) {
    console.error('❌ 找不到 Electron 运行时');
    console.error('   期望位置: %USERPROFILE%\\.dsh\\electron\\electron.exe');
    console.error('   先运行: node tools\\fetch-electron.js');
    process.exit(1);
  }
  console.log(`Electron 运行时: ${electronDir}`);

  // 1. 清空产物目录
  rmrf(STAGING);
  rmrf(OUT);

  // 2. 准备外部资源（原生模块 / 模型）
  console.log('\n--- 准备外部资源 ---');
  const prepArgs = [path.join(__dirname, 'prepare-dist.js')];
  if (process.argv.includes('--no-model')) prepArgs.push('--no-model');
  execFileSync(process.execPath, prepArgs, { stdio: 'inherit' });

  // 3. 组装 Electron 运行时
  console.log('\n--- 组装运行时 ---');
  fs.mkdirSync(STAGING, { recursive: true });

  /*
   * 复制 Electron 运行时，但排除默认的 app 相关文件。
   * 我们用自己的 app.asar 替代。
   */
  const skip = new Set(['resources', 'locales', 'default_app.asar']);
  let copied = 0;

  for (const entry of fs.readdirSync(electronDir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    // 只复制必要的运行时文件，跳过 pdb 之类的调试文件
    if (/\.(pdb|lib|exp|ilk)$/i.test(entry.name)) continue;

    const s = path.join(electronDir, entry.name);
    const d = path.join(STAGING, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
    copied++;
  }
  console.log(`✓ 复制 ${copied} 个运行时文件`);

  // locales 只保留中文和英文，减少体积
  const localesSrc = path.join(electronDir, 'locales');
  if (fs.existsSync(localesSrc)) {
    const localesDest = path.join(STAGING, 'locales');
    fs.mkdirSync(localesDest, { recursive: true });
    for (const f of fs.readdirSync(localesSrc)) {
      if (/^(zh-CN|en-US)\.pak$/.test(f)) {
        fs.copyFileSync(path.join(localesSrc, f), path.join(localesDest, f));
      }
    }
    console.log('✓ 语言包：只保留 zh-CN / en-US');
  }

  // 4. 把 electron.exe 改名为 ClassWhale.exe
  const exeSrc = path.join(STAGING, 'electron.exe');
  const exeDest = path.join(STAGING, 'ClassWhale.exe');
  if (fs.existsSync(exeSrc)) {
    fs.renameSync(exeSrc, exeDest);

    // 注入应用图标（用 Python + Win32 资源 API）
    const icoPath = path.join(ROOT, 'assets', 'app.ico');
    if (fs.existsSync(icoPath)) {
      const py = findPythonForIcon();
      if (py) {
        try {
          const r = execFileSync(py, [path.join(__dirname, 'set-exe-icon.py'), exeDest, icoPath], {
            encoding: 'utf8',
          });
          console.log('✓ 注入应用图标：' + r.trim());
        } catch (e) {
          console.log('⚠ 图标注入失败（exe 仍可用）:', (e.stderr || e.message).trim().slice(0, 120));
        }
      } else {
        console.log('⚠ 找不到 Python，跳过图标注入');
      }
    }

    console.log('✓ electron.exe → ClassWhale.exe');
  }

  /*
   * 6. 应用代码直接放进 resources/app/ 目录。
   *
   * 为什么不用 asar：
   *   手写 asar 头部需要精确匹配 Chromium 的 pickle 格式，
   *   实测两次都被 Electron 拒绝：
   *     "Failed to parse header size from ... app.asar"
   *   而 electron-builder 用的是官方 asar 库，本机没有 npm 装不了。
   *
   *   Electron 完全支持 resources/app/ 这种目录形式
   *   （事实上比 asar 更适合开发调试，加载更快）。
   *   代价只是文件数多一些、体积略大，对分发没有影响。
   */
  const appDest = path.join(STAGING, 'resources', 'app');
  fs.mkdirSync(appDest, { recursive: true });

  const APP_FILES = ['electron', 'renderer', 'assets', 'package.json', 'LICENSE'];

  for (const item of APP_FILES) {
    const s = path.join(ROOT, item);
    if (!fs.existsSync(s)) {
      console.log(`  · 跳过不存在的 ${item}`);
      continue;
    }
    const d = path.join(appDest, item);
    if (fs.statSync(s).isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }

  const appSize = dirSize(appDest);
  console.log(`✓ resources/app/：${(appSize / 1048576).toFixed(1)} MB`);

  // 6. 复制外部资源到 resources
  const prepared = path.join(DIST, 'prepared-resources', 'resources');
  if (fs.existsSync(prepared)) {
    copyDir(prepared, path.join(STAGING, 'resources'));
    console.log('✓ 外部资源已放入 resources/');
  } else {
    console.log('⚠ 没有准备好的外部资源（语音可能不可用）');
  }

  // 7. 生成分发用的说明和启动脚本
  const bat = [
    '@echo off',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    'set ELECTRON_RUN_AS_NODE=',
    'echo 正在启动 ClassWhale ...',
    'start "" "ClassWhale.exe" --no-sandbox',
  ].join('\r\n');
  fs.writeFileSync(path.join(STAGING, '启动 ClassWhale.bat'), bat + '\r\n', 'utf8');

  const readme = `ClassWhale v1.0.0 使用说明
=============================

作者：WalesLiao
许可：MIT


启动
----
双击「启动 ClassWhale.bat」或直接双击 ClassWhale.exe。

启动后默认隐藏在系统托盘 —— 点屏幕右下角的鲸鱼图标即可显示面板。


首次配置
--------
1. 点面板右上角 ⚙ 打开设置
2. 在「用哪个模型」里选择供应商：

   [API Key 模式]      填任意 OpenAI 兼容接口的 Key
                       （DeepSeek、通义、豆包、本地 Ollama 都行）
   [WorkBuddy 国内版]  复用 WorkBuddy 桌面 App 的登录态
   [WorkBuddy 国际版]  复用 WorkBuddy AI 桌面 App 的登录态
   [离线演示]          不联网，只验证界面

3. 选 API Key 模式时，填入 Key 和接口地址即可


语音输入
--------
默认是语音模式，按住「说话」按钮说话，松开自动识别。

语音模型已随程序附带，开箱即用，无需任何额外配置。


拖入文档
--------
把文件从资源管理器拖进面板，松手即开始读取。
支持 txt / md / docx / xlsx / pptx / 图片。
可一次拖入多个文件。


数据位置
--------
配置：  %APPDATA%\\ClassWhale\\config.json
日志：  %APPDATA%\\ClassWhale\\logs\\
对话历史：%APPDATA%\\ClassWhale\\history\\

「清空对话」按钮只清界面，历史留档仍会保留。


常见问题
--------
Q: 双击后没看到窗口？
A: 默认启动即隐藏在托盘。看屏幕右下角，点鲸鱼图标即可显示。
   如果想把启动改成直接显示，在设置 → 外观里取消「启动时隐藏到托盘」。

Q: 提示"已经在运行"？
A: 同上，点托盘图标即可，不需要重复启动。

Q: 麦克风打不开？
A: 检查 Windows 设置 → 隐私 → 麦克风，允许桌面应用访问。

Q: 杀毒软件报警？
A: 这是未签名的 Electron 程序，属于误报。可加入信任列表。

Q: 想改用离线演示模式？
A: 设置里选「离线演示」，不联网也能验证界面。


许可证
------
本项目采用 MIT 许可证，详见 LICENSE 文件。
Copyright (c) 2026 WalesLiao
`;

  fs.writeFileSync(path.join(STAGING, '使用说明.txt'), readme, 'utf8');
  console.log('✓ 生成启动脚本和使用说明');

  // 8. 输出
  fs.renameSync(STAGING, OUT);

  const total = dirSize(OUT);
  console.log(`\n=== 打包完成 ===`);
  console.log(`目录: ${OUT}`);
  console.log(`大小: ${(total / 1048576).toFixed(1)} MB`);

  // 9. 打 zip 方便分发
  const zipPath = path.join(DIST, `ClassWhale-${getVersion()}-win32-x64.zip`);
  try {
    rmrf(zipPath);
    console.log('\n--- 压缩为 zip ---');
    // 用 PowerShell 的 Compress-Archive，参数最省事
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${OUT}\\*' -DestinationPath '${zipPath}' -CompressionLevel Optimal -Force`,
      ],
      { stdio: 'inherit' },
    );
    const zipSize = fs.statSync(zipPath).size;
    console.log(`✓ ${path.basename(zipPath)}  ${(zipSize / 1048576).toFixed(1)} MB`);
  } catch (error) {
    console.log('⚠ 压缩失败（不影响目录产物）:', error.message);
  }

  console.log(`\n分发方式：`);
  console.log(`  1. 整个文件夹打包发送：${OUT}`);
  console.log(`  2. 或发送 zip：${zipPath}`);
  console.log(`\n用户解压后双击「启动 ClassWhale.bat」即可。`);
  console.log(`启动后默认隐藏在托盘，点鲸鱼图标显示。`);
}

function getVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

main();
