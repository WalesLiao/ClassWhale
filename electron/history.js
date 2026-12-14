'use strict';
/**
 * 对话历史持久化。
 *
 * 设计要点：
 *   1. **用户看不到** —— 存单独目录，界面上没有入口
 *   2. **清空 UI 不删历史** —— 面板的「清空」只清内存和界面，磁盘照旧
 *   3. **退出不删** —— 只追加，不清理
 *
 * 存储格式：按天分文件，一行一条 JSON（JSONL）
 *   %APPDATA%\ClassWhale\history\chat-2026-12-13.jsonl
 *
 * 为什么用 JSONL 而不是一个大 JSON：
 *   - 追加写入，不需要读整个文件再写回
 *   - 单行损坏不影响其它行
 *   - 可以直接用记事本/命令行 grep
 *
 * 为什么不和 log 混在一起：
 *   log 是诊断信息（启动步骤、错误），history 是业务内容（对话），
 *   混在一起会让日志难读，也让历史难以单独导出。
 */

const fs = require('node:fs');
const path = require('node:path');

const APP_NAME = 'ClassWhale';

/** 只在内存里缓存当前文件路径，避免每行都算一遍。 */
let cachedDay = null;
let cachedFile = null;

function baseDir() {
  return path.join(process.env.APPDATA || process.env.LOCALAPPDATA || process.cwd(), APP_NAME);
}

function historyDir() {
  return path.join(baseDir(), 'history');
}

/** 当天的文件路径。 */
function todayFile(now = new Date()) {
  // 用本地日期，方便按"今天/昨天"找
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const day = `${y}-${m}-${d}`;

  if (cachedDay === day && cachedFile) return cachedFile;

  const dir = historyDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }

  cachedDay = day;
  cachedFile = path.join(dir, `chat-${day}.jsonl`);
  return cachedFile;
}

/**
 * 追加一条记录。
 *
 * @param {object} record
 * @param {'user'|'assistant'|'system'} record.role
 * @param {string} record.text
 * @param {object} [record.meta] 额外信息（provider、model、耗时等）
 */
function append(record) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    ...record,
  });

  try {
    fs.appendFileSync(todayFile(), line + '\n', 'utf8');
    return true;
  } catch {
    // 写不进去不能影响对话
    return false;
  }
}

/**
 * 一次对话回合（用户问 + 模型答）的便捷写法。
 *
 * 把整个回合合成一条记录，便于事后按回合阅读。
 */
function appendTurn({ conversationId, provider, model, user, assistant, ms, imageNote }) {
  return append({
    role: 'turn',
    conversationId,
    provider,
    model,
    user,
    assistant,
    ms,
    imageNote: imageNote || undefined,
  });
}

/** 列出所有历史文件（按日期倒序）。 */
function listFiles() {
  const dir = historyDir();
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('chat-') && f.endsWith('.jsonl'))
      .sort()
      .reverse()
      .map((f) => ({ name: f, path: path.join(dir, f) }));
  } catch {
    return [];
  }
}

/** 读某天的记录（默认今天）。 */
function readDay(day) {
  const file = day ? path.join(historyDir(), `chat-${day}.jsonl`) : todayFile();
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** 统计信息（给设置页或调试用）。 */
function stats() {
  const files = listFiles();
  let turns = 0;
  let bytes = 0;

  for (const f of files) {
    try {
      const st = fs.statSync(f.path);
      bytes += st.size;
      // 只用行数粗估，不解析内容
      const content = fs.readFileSync(f.path, 'utf8');
      turns += content.split('\n').filter((l) => l.trim() !== '').length;
    } catch {
      /* ignore */
    }
  }

  return { files: files.length, turns, bytes, dir: historyDir() };
}

module.exports = {
  append,
  appendTurn,
  listFiles,
  readDay,
  stats,
  historyDir,
  todayFile,
};
