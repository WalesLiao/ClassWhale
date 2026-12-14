'use strict';
/**
 * preload：三个窗口共用一套通道，只暴露具名方法。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** 订阅辅助：返回取消订阅函数。 */
function on(channel, handler) {
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('whale', {
  /* 应用与配置 */
  info: () => ipcRenderer.invoke('app:info'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  probeProvider: (id) => ipcRenderer.invoke('provider:probe', id),
  listModels: (id) => ipcRenderer.invoke('provider:models', id),

  /* 对话 */
  send: (conversationId, text) => ipcRenderer.invoke('chat:send', { conversationId, text }),
  sendMessage: (payload) => ipcRenderer.invoke('chat:send', payload),
  cancel: (conversationId) => ipcRenderer.invoke('chat:cancel', { conversationId }),
  reset: (conversationId) => ipcRenderer.invoke('chat:reset', { conversationId }),

  /* 历史留档（只读统计，内容不在界面展示） */
  historyStats: () => ipcRenderer.invoke('history:stats'),
  openHistoryDir: () => ipcRenderer.invoke('history:open-dir'),

  /* 窗口：显隐（桌宠和面板一起） */

  /** 切换显示/隐藏。 */
  toggleVisible: () => ipcRenderer.invoke('pet:toggle-visible'),
  /** 显示（从托盘恢复）。 */
  showWhale: () => ipcRenderer.invoke('pet:show'),
  /** 隐藏（收进托盘）。 */
  hideWhale: () => ipcRenderer.invoke('pet:hide'),
  /** 当前是否可见。 */
  isVisible: () => ipcRenderer.invoke('pet:is-visible'),

  /* 窗口：桌宠 */

  setPetMood: (mood) => ipcRenderer.invoke('pet:mood', mood),
  /** 上报收缩后的角色尺寸。 */
  reportFitted: (width, height) => ipcRenderer.invoke('pet:fitted', { width, height }),

  /* 窗口：设置 */
  openSettings: () => ipcRenderer.invoke('settings:open'),
  closeSettings: () => ipcRenderer.invoke('settings:close'),

  /* 语音识别 */
  asrProbe: () => ipcRenderer.invoke('asr:probe'),
  transcribe: (pcmBase64) => ipcRenderer.invoke('asr:transcribe', { pcmBase64 }),

  /* 电脑操作 */
  readDocument: (filePath) => ipcRenderer.invoke('pc:read-doc', filePath),
  listApps: () => ipcRenderer.invoke('pc:app-list'),
  getPathForFile: (file) => {
    try {
      const { webUtils } = require('electron');
      return webUtils.getPathForFile(file);
    } catch {
      return file.path || '';
    }
  },

  /* 主进程 → 渲染进程 */
  onDelta: (h) => on('chat:delta', h),
  onPanelState: (h) => on('panel:state', h),
  onPanelFocus: (h) => on('panel:focus', h),
  onPetMood: (h) => on('pet:mood', h),
  onPetBubble: (h) => on('pet:bubble', h),
  onConfigChanged: (h) => on('config:changed', h),
});
