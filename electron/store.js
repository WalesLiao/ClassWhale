'use strict';
/**
 * 配置持久化。
 * 放在用户目录，不跟项目走，重装软件不丢设置。
 *
 * ⚠️ 不调用任何 Electron API：app.getPath('userData') 在 whenReady 之前
 * 会直接让进程崩溃（原生 fail-fast，try/catch 接不住）。
 * 这里只用 APPDATA 环境变量，并显式指定应用名，避免依赖 package.json 的 name。
 */

const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const APP_NAME = 'ClassWhale';

const DEFAULTS = {
  version: 1,
  provider: 'deepseek',
  model: 'deepseek-chat',
  deepseek: {
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
  },
  workbuddy: {
    model: 'deepseek-v4-flash',
  },
  'workbuddy-ai': {
    model: 'deepseek-v4.1-flash',
  },
  window: {
    x: null,
    y: null,
    edge: 'right',
    docked: true,
    collapsed: true,
  },
  ui: {
    alwaysOnTop: true,
    scale: 1,
    theme: 'default',
    /*
     * 启动后是否隐藏到托盘。
     *
     * true（默认）：桌宠类应用的常规做法，不打扰用户。
     * false       ：启动直接显示面板。
     *
     * 在设置里可以切换。
     */
    startHidden: true,
  },
};

let cachedPath = null;

function configPath() {
  if (cachedPath) return cachedPath;
  const base = join(process.env.APPDATA || process.env.LOCALAPPDATA || '.', APP_NAME);
  cachedPath = join(base, 'config.json');
  return cachedPath;
}

function deepMerge(base, patch) {
  if (patch === null || patch === undefined) return base;
  if (typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = { ...base };
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    out[key] =
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? deepMerge(base?.[key] ?? {}, value)
        : value;
  }
  return out;
}

function load() {
  const path = configPath();
  if (!existsSync(path)) return structuredClone(DEFAULTS);
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return deepMerge(structuredClone(DEFAULTS), raw);
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function save(config) {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return config;
}

module.exports = { load, save, configPath, DEFAULTS };

