'use strict';
/**
 * 启动守卫。
 *
 * 这个文件是 package.json 的 main —— 它不做任何可能失败的事，
 * 只负责把后续加载包在 try/catch 里，并把过程写进文件日志。
 *
 * 为什么需要它：Electron 是 GUI 子系统程序，进程初始化阶段崩溃时
 * cmd 窗口一个字都不会显示，用户看到的就是「双击没反应」。
 *
 * 日志策略（都是踩过的坑）：
 *   1. 同步 appendFileSync，进程猝死时内容已落盘
 *   2. 绝不删除/截断日志文件 —— 上一次崩溃的进程可能还开着句柄，
 *      截断会 EPERM 直接让启动失败。改成每次写不同文件名。
 *   3. 写日志失败绝不抛异常，否则为了记日志把应用弄死
 */

const path = require('node:path');
const fs = require('node:fs');

const logDir = path.join(process.env.APPDATA || process.cwd(), 'ClassWhale', 'logs');

/** 这次启动专属的日志文件，避免和残留进程抢同一个文件。 */
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const logFile = path.join(logDir, `startup-${stamp}.log`);

/** 同步写，确保进程猝死前内容已经落盘。 */
function rawLog(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(logFile, line, 'utf8');
  } catch {
    /* 日志写不了也不能让主流程挂 */
  }
  try {
    process.stdout.write(line);
  } catch {
    /* ignore */
  }
}

/** 原生错误框，让用户至少知道出事了。 */
function showFatal(title, detail) {
  try {
    const { dialog, app } = require('electron');
    const show = () => dialog.showErrorBox(title, String(detail).slice(0, 1500));
    // 只读 app.isReady()，不调用任何会初始化路径/窗口的 API
    if (app?.isReady?.()) show();
    else app?.whenReady?.().then(show);
  } catch {
    /* dialog 不可用就算了，日志已经写了 */
  }
}

rawLog('=== ClassWhale bootstrap ===');
rawLog(`execPath: ${process.execPath}`);
rawLog(`logFile: ${logFile}`);
rawLog(`cwd: ${process.cwd()}`);
rawLog(`versions: node=${process.versions.node} electron=${process.versions.electron || '(none)'}`);

/**
 * 最常见的坑：环境里残留 ELECTRON_RUN_AS_NODE 时，
 * require('electron') 返回的是路径字符串，app 就是 undefined。
 */
if (process.env.ELECTRON_RUN_AS_NODE) {
  rawLog('WARN: ELECTRON_RUN_AS_NODE was set, clearing it');
  delete process.env.ELECTRON_RUN_AS_NODE;
}

/**
 * 沙箱开关。
 *
 * 这台机器上不加 --no-sandbox，Electron 33 会在 Chromium 初始化阶段
 * 直接 STATUS_BREAKPOINT 退出（0x80000003），连 JS 都跑不到。
 * 实测同一份 exe：不加 --version 崩，加了正常返回 v33.4.11。
 *
 * start.bat 已经显式传这个参数；这里再兜一层，
 * 覆盖「用户直接双击 electron.exe」或从别处启动的情况。
 */
if (!process.argv.some((a) => a.startsWith('--no-sandbox'))) {
  rawLog('WARN: --no-sandbox 未传入，可能导致 Chromium 初始化失败');
  process.argv.push('--no-sandbox');
}

/*
 * userData 目录说明（重要）：
 *
 *   Electron 用 package.json 的 name 字段作为默认 userData 目录名。
 *   我们把 name 保持为 classwhale，但通过 productName 让显示名是 ClassWhale。
 *
 *   不要在这里调 app.setPath('userData', ...)！
 *   实测在 whenReady 之前改 userData 会导致：
 *     1. Chromium 的单实例锁路径错乱 → "Lock file can not be created"
 *     2. 缓存目录权限异常 → 大量 0x5 拒绝访问
 *     3. 进程以退出码 0 静默退出，连日志都写不出来
 *
 *   统一目录的正确做法是在 main.js 里、app ready 之后处理，
 *   或者干脆让 Electron 用它自己的默认值。
 */

process.on('uncaughtException', (error) => {
  rawLog(`UNCAUGHT: ${error?.stack || error}`);
  showFatal('ClassWhale 启动失败', error?.stack || error);
});
process.on('unhandledRejection', (reason) => {
  rawLog(`UNHANDLED REJECTION: ${reason?.stack || reason}`);
});

try {
  rawLog('loading electron/main.js ...');
  require('./main.js');
  rawLog('electron/main.js loaded OK');
} catch (error) {
  rawLog(`LOAD FAILED: ${error?.stack || error}`);
  showFatal('ClassWhale 无法启动', `${error?.message || error}\n\n详细日志：\n${logFile}`);
}
