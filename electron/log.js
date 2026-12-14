'use strict';
/**
 * 文件日志（主进程用）。
 *
 * ⚠️ 关键约束：绝不能在这个模块里调用任何 Electron API。
 *
 * 实测结论（本机 Electron 33）：
 *   const { app } = require('electron');
 *   app.getPath('userData')   ← 在 whenReady 之前调用会直接崩溃
 *   退出码 0xFFFF7003，属于原生层 fail-fast，连 try/catch 都接不住。
 *
 * 所以这里只用 process.env.APPDATA 拼路径，不碰 app、不碰 dialog。
 * 路径与 Electron 默认 userData 保持一致（%APPDATA%\<name>）。
 *
 * 其它踩过的坑：
 *   - 用 createWriteStream + 'w' 截断，上一次崩溃的进程还占着句柄时
 *     会 EPERM 让启动失败 → 改成同步 append + 每次启动独立文件名
 *   - 流式写的内容在进程猝死时会丢 → 同步写
 */

const fs = require('node:fs');
const path = require('node:path');

const APP_NAME = 'ClassWhale';

let logFile = null;

/** 只用环境变量定位，不依赖 Electron。 */
function baseDir() {
  return path.join(process.env.APPDATA || process.env.LOCALAPPDATA || process.cwd(), APP_NAME);
}

function ensurePath() {
  if (logFile) return logFile;
  const dir = path.join(baseDir(), 'logs');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  logFile = path.join(dir, `app-${stamp}.log`);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return logFile;
}

function safeStringify(value) {
  try {
    if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack || ''}`;
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function write(level, ...parts) {
  const line = `[${new Date().toISOString()}] [${level}] ${parts
    .map((p) => (typeof p === 'string' ? p : safeStringify(p)))
    .join(' ')}\n`;
  try {
    fs.appendFileSync(ensurePath(), line, 'utf8');
  } catch {
    /* 写不进去不能影响主流程 */
  }
  if (level === 'ERROR') {
    try {
      console.error(...parts);
    } catch {
      /* ignore */
    }
  }
}

module.exports = {
  info: (...a) => write('INFO', ...a),
  warn: (...a) => write('WARN', ...a),
  error: (...a) => write('ERROR', ...a),
  getLogPath: () => ensurePath(),
  baseDir,
  flush: () => {
    /* 同步写，无需 flush */
  },
};
