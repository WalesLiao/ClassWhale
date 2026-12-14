'use strict';
/**
 * ClassWhale 桌面窗口。
 *
 * **最终简化版：桌宠和面板同时显示/隐藏，关闭即收进托盘。**
 *
 * 设计：
 *   - 窗口固定右下角，不可拖动
 *   - 桌宠（角色）和面板是一体的：show 时两个都显示，hide 时都消失
 *   - 点 × 或托盘「隐藏」→ 全部收进托盘
 *   - 点托盘图标 → 全部重新出现
 *
 * 没有尾巴形态，没有闲置自动隐藏，没有拖动。
 */

const { BrowserWindow, screen, shell } = require('electron');
const { join } = require('node:path');
const log = require('./log');

/** 角色窗口初始尺寸（渲染端会收缩到角色包围盒）。 */
const PET_SIZE = { width: 320, height: 180 };

/** 小组件面板。 */
const PANEL = { width: 300, height: 320 };

/** 面板与角色的间距。 */
const GAP = 8;

/** 屏幕边距。 */
const MARGIN = 6;

class WhaleWindow {
  constructor({ config, onPersist, onVisibilityChange }) {
    this.config = config;
    this.onPersist = onPersist;
    this.onVisibilityChange = onVisibilityChange;
    this.pet = null;
    this.panel = null;
    this.settings = null;
    /** 启动是否完成（create() 里 show() 之后置真）。 */
    this.ready = false;
    /** 整体是否可见（收起托盘时为 false）。 */
    this.visible = true;
    /** 收缩后的角色尺寸。 */
    this.fittedSize = null;
  }

  /* ---------------- 建窗 ---------------- */

  create() {
    this.pet = this.createPetWindow();
    this.panel = this.createPanelWindow();

    /*
     * 启动后的显隐。
     *
     * 配置项：config.ui.startHidden
     *   true（默认）→ 藏在托盘，只留托盘图标
     *   false       → 直接显示面板
     *
     * 为什么默认隐藏：
     *   这是桌宠类应用的常规做法——不打扰用户，
     *   需要时点托盘图标叫出来。
     *
     * 怎么避免「双击没反应」的误解：
     *   1. 托盘图标一定创建（失败会记日志）
     *   2. 托盘 tooltip 写明「点这里打开」
     *   3. 启动后弹一次气泡提示（不是对话框，不打断）
     *
     * 等 did-finish-load 再操作，避免窗口还没 ready 就被收掉。
     */
    const ready = Promise.all([
      this.waitLoaded(this.pet),
      this.waitLoaded(this.panel),
    ]);

    const startHidden = this.config?.ui?.startHidden !== false;

    ready.then(() => {
      if (startHidden) {
        this.visible = false;
        this.ready = true;
        if (this.pet && !this.pet.isDestroyed()) this.pet.hide();
        if (this.panel && !this.panel.isDestroyed()) this.panel.hide();
        log.info('启动完成：已收进托盘，点托盘图标显示');
      } else {
        this.show();
      }
    });

    return this;
  }

  /** 等窗口加载完成（已加载则立刻返回）。 */
  waitLoaded(win) {
    return new Promise((resolve) => {
      if (!win || win.isDestroyed()) return resolve();
      if (!win.webContents.isLoading()) return resolve();
      win.webContents.once('did-finish-load', () => resolve());
      // 兜底：2 秒后无论如何都继续
      setTimeout(resolve, 2000);
    });
  }

  createPetWindow() {
    const workArea = this.currentWorkArea();
    const pos = this.bottomRight(workArea, PET_SIZE);

    const win = new BrowserWindow({
      ...PET_SIZE,
      x: pos.x,
      y: pos.y,
      show: false,
      useContentSize: true,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      hasShadow: false,
      focusable: true,
      webPreferences: {
        preload: join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.on('context-menu', (e) => e.preventDefault());
    win.loadFile(join(__dirname, '..', 'renderer', 'pet.html'));

    win.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });

    return win;
  }

  createPanelWindow() {
    const bounds = this.panelBounds();

    const win = new BrowserWindow({
      ...PANEL,
      x: bounds.x,
      y: bounds.y,
      show: false,
      useContentSize: true,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      hasShadow: false,
      focusable: true,
      webPreferences: {
        preload: join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.on('context-menu', (e) => e.preventDefault());
    win.loadFile(join(__dirname, '..', 'renderer', 'panel.html'));

    win.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });

    return win;
  }

  /* ---------------- 几何 ---------------- */

  currentWorkArea() {
    return screen.getPrimaryDisplay().workArea;
  }

  bottomRight(workArea, size) {
    return {
      x: workArea.x + workArea.width - size.width - MARGIN,
      y: workArea.y + workArea.height - size.height - MARGIN,
    };
  }

  panelBounds() {
    const workArea = this.currentWorkArea();
    const size = this.fittedSize || PET_SIZE;
    const pos = this.bottomRight(workArea, size);

    let x = pos.x + Math.round((size.width - PANEL.width) / 2);
    let y = pos.y - PANEL.height - GAP;

    if (y < workArea.y) {
      y = workArea.y + workArea.height - PANEL.height;
    }

    const maxX = workArea.x + workArea.width - PANEL.width;
    x = Math.min(Math.max(x, workArea.x), Math.max(workArea.x, maxX));
    y = Math.min(Math.max(y, workArea.y), Math.max(workArea.y, workArea.height - PANEL.height));

    return { x, y, width: PANEL.width, height: PANEL.height };
  }

  /* ---------------- 显示 / 隐藏 ---------------- */

  /**
   * 显示桌宠和面板。
   *
   * 两个窗口一起出现——它们是一体的。
   */
  show() {
    if (!this.pet || this.pet.isDestroyed()) return;

    this.visible = true;
    this.ready = true;

    // 角色贴右下角
    const workArea = this.currentWorkArea();
    const size = this.fittedSize || PET_SIZE;
    const pos = this.bottomRight(workArea, size);
    this.pet.setPosition(pos.x, pos.y, false);
    this.pet.showInactive();

    // 面板在角色上方
    if (this.panel && !this.panel.isDestroyed()) {
      const b = this.panelBounds();
      this.panel.setBounds(b, false);
      this.panel.showInactive();
    }

    this.pet.webContents.send('panel:state', true);
    log.info('显示桌宠和面板');

    this.onVisibilityChange?.(true);
  }

  /**
   * 隐藏桌宠和面板（收进托盘）。
   */
  hide() {
    if (!this.pet || this.pet.isDestroyed()) return;

    /*
     * 如果还在启动阶段（create() 里 show() 尚未执行），
     * 直接忽略这次 hide。
     *
     * 为什么会需要这个保护：
     *   窗口在 ready 之前会有各种临时状态，
     *   某些内部事件可能触发一次隐藏，导致
     *   「刚启动就收进托盘」。
     *   启动完成后这个标志会置为 true。
     */
    if (!this.ready) {
      log.info('忽略启动阶段的 hide()');
      return;
    }

    this.visible = false;

    this.pet.hide();
    if (this.panel && !this.panel.isDestroyed()) {
      this.panel.hide();
    }

    this.pet.webContents.send('panel:state', false);
    log.info('收进托盘');

    this.onVisibilityChange?.(false);
  }

  /** 切换显示/隐藏（托盘点击用）。 */
  toggleVisible() {
    this.visible ? this.hide() : this.show();
  }

  /* ---------------- 渲染端回调 ---------------- */

  /**
   * 渲染端算出角色包围盒后调用。
   * 记录尺寸并重新贴右下角。
   */
  setFittedSize(width, height) {
    this.fittedSize = { width, height };
    log.info(`角色尺寸: ${width}x${height}`);

    if (!this.pet || this.pet.isDestroyed() || !this.visible) return;

    const workArea = this.currentWorkArea();
    const pos = this.bottomRight(workArea, this.fittedSize);
    this.pet.setPosition(pos.x, pos.y, false);

    if (this.panel && !this.panel.isDestroyed()) {
      this.panel.setBounds(this.panelBounds(), false);
    }
  }

  setPetMood(mood) {
    this.pet?.webContents.send('pet:mood', mood);
  }

  /** 旧的穿透开关，已废弃。 */
  setPetInteractive(_interactive) {
    /* 故意留空 */
  }

  /* ---------------- 设置 ---------------- */

  openSettings() {
    if (this.settings && !this.settings.isDestroyed()) {
      this.settings.show();
      this.settings.focus();
      return;
    }

    this.settings = new BrowserWindow({
      width: 480,
      height: 640,
      show: false,
      frame: false,
      resizable: false,
      transparent: true,
      alwaysOnTop: true,
      hasShadow: true,
      title: 'ClassWhale 设置',
      webPreferences: {
        preload: join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    this.settings.loadFile(join(__dirname, '..', 'renderer', 'settings.html'));
    this.settings.once('ready-to-show', () => {
      this.settings.show();
      this.settings.focus();
    });
    this.settings.on('closed', () => {
      this.settings = null;
    });
  }

  closeSettings() {
    if (this.settings && !this.settings.isDestroyed()) this.settings.close();
  }

  /* ---------------- 其它 ---------------- */

  persistPosition() {
    /* 位置固定，不持久化 */
  }

  handleDisplayChange() {
    if (!this.visible) return;
    this.show();
  }

  recenter() {
    this.show();
  }

  broadcast(channel, payload) {
    for (const win of [this.pet, this.panel, this.settings]) {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    }
  }

  destroy() {
    for (const win of [this.pet, this.panel, this.settings]) {
      if (win && !win.isDestroyed()) win.destroy();
    }
    this.pet = this.panel = this.settings = null;
  }
}

module.exports = { WhaleWindow, PET_SIZE, PANEL };
