'use strict';
/**
 * 主进程。
 *
 * 三个窗口：桌宠、小组件面板、设置。
 * 桌宠和面板由 WhaleWindow 管，设置是独立窗口。
 */

const {
  app,
  ipcMain,
  Tray,
  Menu,
  globalShortcut,
  nativeImage,
  screen,
  shell,
  dialog,
  BrowserWindow,
} = require('electron');
const { join } = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const store = require('./store');
const llm = require('./llm');
const { WhaleWindow, PET_SIZE } = require('./whale-window');
const log = require('./log');
const pc = require('./tools/pc');
const asr = require('./asr');
const context = require('./context');
// 命名为 historyStore，避免和 chat:send 里的局部变量 history 冲突
const historyStore = require('./history');

log.info('main.js 开始执行');

/*
 * 单实例锁。
 *
 * 踩过的坑：
 *   1. 原来拿不到锁直接 app.quit()，用户看到「双击没反应」
 *   2. 加了 dialog 提示但顺序错了：先 app.quit() 再 whenReady().then(dialog)，
 *      进程在弹窗前就退出了，等于没提示
 *
 * 正确顺序：先等 ready → 弹提示 → 再 quit。
 */
const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  log.warn('已有 ClassWhale 实例在运行（单实例锁被占用）');

  app.whenReady().then(async () => {
    try {
      const { dialog } = require('electron');
      await dialog.showMessageBox({
        type: 'info',
        title: 'ClassWhale 已在运行',
        message: 'ClassWhale 已经在运行了',
        detail:
          '请查看屏幕右下角的系统托盘，点击鲸鱼图标打开面板。\n\n' +
          '如果找不到图标，可能是被折叠了，点托盘的小箭头展开。',
        buttons: ['知道了'],
        noLink: true,
      });
    } catch {
      /* 弹窗失败也必须退出 */
    }
    app.quit();
  });
} else {
  app.on('second-instance', () => {
    // 用户再次双击时，把已有窗口显示出来
    whale?.show();
    refreshTray();
  });
}

let config = null;
let whale = null;
let tray = null;

const conversations = new Map();
const abortControllers = new Map();

const SYSTEM_PROMPT = `你是 ClassWhale智能体，一位耐心、可靠的课堂 AI 助手。

服务对象：
- 老师：备课、整理资料、准备课堂材料
- 同学：答疑、讲解知识点、帮忙理解作业题

说话风格：
- 先给结论，再补必要解释。默认两三句话说完。
- 屏幕是余光扫的，不是盯着读，别写长段落。
- 不确定就说不知道，不要编。
- 用中文回答，除非对方用别的语言提问。
- 对同学讲得更易懂，可以多举例子；对老师可以更简洁专业。

知识范围：
- 有人可能会把文档拖进来让你看，文件内容会附在提问里，直接基于它回答。
- 你**不能**操作电脑：不能打开文件、启动程序、搜索磁盘。
  如果有人让你做这类事，直接说明你只能读拖进来的文件。`;

/* ---------------- 窗口 ---------------- */

function createWindows() {
  whale = new WhaleWindow({
    config,
    onPersist: (next) => {
      config.window = next.window;
      store.save(config);
    },
  });
  whale.create();
}

/**
 * 托盘。
 *
 * 托盘不是核心功能，但它很容易成为启动失败点：
 * 图标解不出来、系统托盘不可用、或者上一次的实例还占着位置。
 * 所以这里整段兜住——托盘起不来也不能影响主窗口。
 *
 * 图标清晰度：
 *   不要用一张大图 resize 到 16px（降采样必然糊）。
 *   按 16/24/32/48 四种尺寸分别绘制，用 addRepresentation 组合成多分辨率图，
 *   Windows 会按当前 DPI 自动挑最合适的那张。
 */
function createTray() {
  try {
    const assetsDir = join(__dirname, '..', 'assets');

    /*
     * 托盘图标加载。
     *
     * 踩过的坑：
     *   原来用 addRepresentation({ scaleFactor: size / 16 }) 注册多尺寸，
     *   本意是让 Electron 按 DPI 自动选。
     *
     *   但这在 Windows 上是不对的：
     *     scaleFactor 表示的是「相对逻辑尺寸的倍数」，
     *     而 Windows 托盘要的是**物理像素**。
     *     100% DPI 下系统只取逻辑 16px 那档，
     *     结果无论屏幕多高清，永远显示 16px 的简化版。
     *
     * 正确做法：
     *   直接按系统 DPI 算出需要的物理像素，选最接近的那张单图。
     *   不用多 representation，避免 Electron 自己挑错。
     */
    const { screen } = require('electron');
    const scale = screen.getPrimaryDisplay().scaleFactor || 1;

    // 托盘图标的物理尺寸：16 逻辑像素 × DPI 缩放
    const targetPx = Math.round(16 * scale);
    // 往上取最近的可用尺寸，宁可大一点被缩，也别用小图放大会糊
    const candidates = [16, 24, 32, 48, 64].filter((s) => s >= targetPx);
    const picked = candidates.length > 0 ? candidates[0] : 64;

    let trayImage = null;
    const file = join(assetsDir, `tray-${picked}.png`);
    if (existsSync(file)) {
      const img = nativeImage.createFromPath(file);
      if (!img.isEmpty()) {
        trayImage = img;
        log.info(`托盘图标：${picked}px（DPI ${scale}x，需要 ${targetPx}px）`);
      }
    }

    // 兜底
    if (!trayImage) {
      const fallback = join(assetsDir, 'tray.png');
      if (existsSync(fallback)) {
        const img = nativeImage.createFromPath(fallback);
        if (!img.isEmpty()) {
          trayImage = img;
          log.warn('托盘图标使用 tray.png 兜底');
        }
      }
    }

    if (!trayImage) {
      log.warn('没有可用的托盘图标，跳过托盘');
      return;
    }

    tray = new Tray(trayImage);

    // tooltip 写清楚用途，避免用户不知道这个图标是干嘛的
    tray.setToolTip('ClassWhale — 点一下打开面板');
    refreshTray();
    /*
   * 点击托盘图标：切换显示/隐藏。
   *
   * 注意：Windows 上左键点击会同时触发 'click' 和菜单。
   * 为了让「点一下就能恢复」更顺手，这里用 toggleVisible，
   * 而不是弹菜单。
   */
  tray.on('click', () => {
    // 兜底：whale 还没建好就直接忽略，别抛错
    if (!whale) return;
    whale.toggleVisible();
    refreshTray();
  });

  // 右键弹菜单（Electron 在 Windows 上默认就是右键弹 setContextMenu）
  tray.on('right-click', () => {
    tray.popUpContextMenu();
  });
    log.info('托盘已创建');
  } catch (error) {
    log.warn('托盘创建失败（不影响主功能）', error);
    tray = null;
  }
}

function refreshTray() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: whale?.visible === false ? '显示 ClassWhale' : '隐藏 ClassWhale',
      click: () => {
        whale?.toggleVisible();
        refreshTray();
      },
    },
    { type: 'separator' },
    { label: '模型', enabled: false },
    ...llm.listProviders().map((p) => ({
      label: p.label,
      type: 'radio',
      checked: config.provider === p.id,
      click: () => switchProvider(p.id),
    })),
    { type: 'separator' },
    {
      label: '总在最前',
      type: 'checkbox',
      checked: config.ui?.alwaysOnTop !== false,
      click: (item) => {
        config.ui = { ...(config.ui || {}), alwaysOnTop: item.checked };
        store.save(config);
        for (const w of [whale?.pet, whale?.panel]) {
          if (w && !w.isDestroyed()) w.setAlwaysOnTop(item.checked, 'screen-saver');
        }
      },
    },
    { label: '设置…', click: () => whale?.openSettings() },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function switchProvider(id) {
  const p = llm.PROVIDERS[id];
  if (!p) return;
  config.provider = id;
  config.model = config[id]?.model || p.defaultModel;
  store.save(config);
  refreshTray();
  whale?.broadcast('config:changed', publicConfig());
}

function recenterPet() {
  whale?.recenter();
}


/* ---------------- 权限 ---------------- */

/**
 * 放行麦克风等敏感权限。
 *
 * 为什么必须显式处理：
 *   Electron 默认**拒绝**所有 permission request，
 *   包括 getUserMedia 的麦克风。渲染端只会收到
 *   NotAllowedError，用户看到的就是「麦克风打不开」。
 *
 * 这是本机个人工具，只允许语音输入和媒体播放这两类，
 * 不给摄像头、地理位置、通知之类无关的权限。
 */
function setupPermissions() {
  const ALLOWED = new Set([
    'media',              // 麦克风 / 摄像头
    'audioCapture',       // 部分版本用这个名字
    'mediaKeySystem',
    'fullscreen',
    'clipboard-sanitized-write',
  ]);

  const session = require('electron').session;
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const ok = ALLOWED.has(permission);
    log.info(`权限请求：${permission} → ${ok ? '允许' : '拒绝'}`);
    callback(ok);
  });

  ses.setPermissionCheckHandler((_wc, permission) => {
    return ALLOWED.has(permission);
  });
}

/* ---------------- 配置 ---------------- */

function publicConfig() {
  return {
    provider: config.provider,
    model: config.model,
    providers: llm.listProviders(),
    deepseek: {
      hasKey: Boolean(config.deepseek?.apiKey),
      baseUrl: config.deepseek?.baseUrl || 'https://api.deepseek.com',
    },
    ui: config.ui,
    window: config.window,
  };
}


/* ---------------- IPC ---------------- */

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    configPath: store.configPath(),
    config: publicConfig(),
  }));

  ipcMain.handle('config:get', () => publicConfig());

  ipcMain.handle('config:set', (_event, patch) => {
    if (patch?.provider) config.provider = patch.provider;
    if (patch?.model) config.model = patch.model;
    if (patch?.deepseek) config.deepseek = { ...config.deepseek, ...patch.deepseek };
    if (patch?.ui) {
      config.ui = { ...config.ui, ...patch.ui };
      if (typeof patch.ui.alwaysOnTop === 'boolean') {
        for (const w of [whale?.pet, whale?.panel]) {
          if (w && !w.isDestroyed()) w.setAlwaysOnTop(patch.ui.alwaysOnTop, 'screen-saver');
        }
      }
    }
    store.save(config);
    refreshTray();
    const snap = publicConfig();
    whale?.broadcast('config:changed', snap);
    return snap;
  });

  ipcMain.handle('provider:probe', (_e, id) => llm.probe(id, config));

  ipcMain.handle('provider:models', async (_e, id) => {
    try {
      return { ok: true, models: await llm.listModels({ provider: id, config }) };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  });

  /**
   * 对话。支持多张图片 + 多个文档。
   *
   * payload:
   *   { conversationId, text, imagePaths?: string[], imagePath?: string }
   *
   * 兼容旧字段 imagePath（单个），新代码用 imagePaths（数组）。
   *
   * 图片走多模态消息格式（content 数组），
   * 不是所有供应商都支持，不支持时降级为纯文本并告知用户。
   */
  ipcMain.handle('chat:send', async (event, payload) => {
    const { conversationId, text } = payload || {};

    /*
     * 统一成数组。
     * 前端可能传 imagePaths（新）或 imagePath（旧），两个都接受。
     */
    let imagePaths = payload?.imagePaths;
    if (!Array.isArray(imagePaths)) {
      imagePaths = payload?.imagePath ? [payload.imagePath] : [];
    }
    imagePaths = imagePaths.filter((p) => p && existsSync(p));

    const history = conversations.get(conversationId) || [];

    // 构造用户消息：有图就发多模态格式
    let userContent = text;
    let imageNote = '';

    if (imagePaths.length > 0) {
      const parts = [{ type: 'text', text }];
      let totalKb = 0;

      for (const imgPath of imagePaths) {
        try {
          const buf = readFileSync(imgPath);
          const b64 = buf.toString('base64');
          const ext = (imgPath.match(/\.(\w+)$/) || [, 'png'])[1].toLowerCase();
          const mime = ext === 'jpg' ? 'jpeg' : ext;

          parts.push({
            type: 'image_url',
            image_url: { url: `data:image/${mime};base64,${b64}` },
          });
          totalKb += Math.round(buf.length / 1024);
        } catch (error) {
          log.warn('读取图片失败，跳过', imgPath, error.message);
        }
      }

      // 至少要有一张图成功，才用多模态格式
      if (parts.length > 1) {
        userContent = parts;
        imageNote = `（附图 ${imagePaths.length} 张，共 ${totalKb} KB）`;
        log.info('对话带图', `${imagePaths.length} 张`, `${totalKb} KB`);
      } else {
        userContent = `${text}\n\n（图片读取失败）`;
      }
    }

    history.push({ role: 'user', content: userContent });

    /*
     * 上下文压缩。
     *
     * 文档直接拼在用户消息里，连续拖几个大文档会撑爆上下文。
     * 这里把早期消息压成摘要，最近 12 条原样保留。
     */
    const prepared = context.prepare(history);
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...prepared.messages,
    ];
    if (prepared.compressed) {
      log.info(
        `上下文压缩：${prepared.before} → ${prepared.after} 字（历史 ${history.length} 条）`,
      );
    }

    const controller = new AbortController();
    abortControllers.set(conversationId, controller);

    whale?.broadcast('pet:mood', 'think');

    const turnStart = Date.now();

    try {
      const full = await llm.streamChat({
        provider: config.provider,
        model: config.model,
        messages,
        config,
        signal: controller.signal,
        onDelta: (delta) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('chat:delta', { conversationId, delta });
          }
        },
      });

      // 历史里存纯文本，避免 base64 撑爆上下文
      history[history.length - 1] = {
        role: 'user',
        content: text + (imageNote ? `\n${imageNote}` : ''),
      };
      history.push({ role: 'assistant', content: full });
      conversations.set(conversationId, history.slice(-40));

      /*
       * 持久化到磁盘（用户看不到）。
       *
       * 注意：这里和「清空历史」是分开的——
       *   chat:reset 只清内存和界面，不碰磁盘。
       *   所以用户的清空操作不会删掉留档记录。
       */
      historyStore.appendTurn({
        conversationId,
        provider: config.provider,
        model: config.model,
        user: text,
        assistant: full,
        ms: Date.now() - turnStart,
        imageNote: imageNote || undefined,
      });

      whale?.broadcast('pet:mood', 'talk');
      whale?.broadcast('pet:bubble', firstLine(full));

      return { ok: true, text: full };
    } catch (error) {
      if (error.name === 'AbortError') {
        // 用户主动停止也记一笔，方便事后看完整对话
        historyStore.append({
          role: 'aborted',
          conversationId,
          user: text,
        });
        return { ok: false, aborted: true };
      }
      history.pop();
      conversations.set(conversationId, history);
      whale?.broadcast('pet:mood', 'idle');

      historyStore.append({
        role: 'error',
        conversationId,
        user: text,
        error: error.message,
      });

      return { ok: false, message: error.message };
    } finally {
      abortControllers.delete(conversationId);
    }
  });

  ipcMain.handle('chat:cancel', (_e, { conversationId }) => {
    abortControllers.get(conversationId)?.abort();
    return true;
  });

  /**
   * 清空对话历史。
   *
   * **只清内存和界面，不删磁盘留档。**
   *
   * 用户点「清空历史」的意思是「我不想在界面上看到这些了」，
   * 不是「帮我删掉所有留档」。磁盘上的 JSONL 只追加、从不清理，
   * 退出应用也不会删。
   */
  ipcMain.handle('chat:reset', (_e, { conversationId }) => {
    conversations.delete(conversationId);
    log.info('清空对话（内存），磁盘留档保留');
    return true;
  });

  /** 历史留档统计（设置页显示用，用户能知道有多少，但看不到内容）。 */
  ipcMain.handle('history:stats', () => historyStore.stats());

  /** 打开历史目录（给用户一个自己查看的入口）。 */
  ipcMain.handle('history:open-dir', () => {
    try {
      require('electron').shell.openPath(historyStore.historyDir());
      return true;
    } catch {
      return false;
    }
  });

  /* 面板 */
    /* 显示 / 隐藏（桌宠和面板一起） */

  ipcMain.handle('pet:toggle-visible', () => {
    whale?.toggleVisible();
    refreshTray();
    return whale?.visible ?? false;
  });

  ipcMain.handle('pet:show', () => {
    whale?.show();
    refreshTray();
    return true;
  });

  ipcMain.handle('pet:hide', () => {
    whale?.hide();
    refreshTray();
    return true;
  });

  ipcMain.handle('pet:is-visible', () => whale?.visible ?? false);

  ipcMain.handle('pet:mood', (_e, mood) => {
    whale?.setPetMood(mood);
    return true;
  });

  // 渲染端算出角色尺寸后上报
  ipcMain.handle('pet:fitted', (_e, { width, height }) => {
    whale?.setFittedSize(width, height);
    return true;
  });

  /* 设置 */
  ipcMain.handle('settings:open', () => {
    whale?.openSettings();
    return true;
  });
  ipcMain.handle('settings:close', () => {
    whale?.closeSettings();
    return true;
  });

  /* ---------- 电脑操作 ---------- */

  /* ---------- 语音识别 ---------- */

  ipcMain.handle('asr:probe', () => asr.probe());

  /**
   * 识别一段音频。
   * 渲染端传来 16kHz 单声道 Float32 的 base64，
   * 这里解码后交给 ASR 引擎。
   */
  ipcMain.handle('asr:transcribe', async (_e, { pcmBase64 }) => {
    try {
      const buf = Buffer.from(pcmBase64, 'base64');
      // Float32 数组
      const samples = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));

      const result = await asr.transcribe(samples);
      log.info('语音识别', result.ok ? `${result.engine} ${result.ms}ms ${result.text.slice(0, 30)}` : result.error);
      return result;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('pc:read-doc', async (_e, filePath) => {
    const result = await pc.readDocument(filePath);
    log.info('读文档', filePath, result.ok ? `${result.kind} ${(result.text || '').length} 字` : result.error);
    return result;
  });

}

/** 从长回答里取一句放气泡。 */
function firstLine(text) {
  const line = String(text || '').split('\n').find((l) => l.trim() !== '') || '';
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}


/* ---------------- 启动 ---------------- */

/**
 * 每一步都记日志并单独 try/catch。
 * 任何一步失败都不该让整个应用静默消失——
 * 至少要弹个框告诉用户哪里错了。
 */
function step(name, fn) {
  try {
    log.info(`启动步骤：${name}`);
    const result = fn();
    log.info(`完成：${name}`);
    return result;
  } catch (error) {
    log.error(`失败：${name}`, error);
    try {
      dialog.showErrorBox(`ClassWhale 启动失败（${name}）`, String(error?.stack || error).slice(0, 1500));
    } catch {
      /* dialog 也挂了就算了 */
    }
    throw error;
  }
}

app.whenReady().then(() => {
  log.info('app ready');

  // 必须在创建窗口之前装好权限处理器，
  // 否则渲染端第一次请求麦克风会直接被拒
  setupPermissions();

  step('读取配置', () => {
    config = store.load();
    if (!config.model) config.model = llm.PROVIDERS[config.provider]?.defaultModel || 'mock';
    log.info(`当前供应商：${config.provider} / ${config.model}`);
  });

  step('注册 IPC', () => registerIpc());

  step('创建窗口', () => createWindows());

  step('创建托盘', () => createTray());

  step('注册快捷键', () => {
    const ok = globalShortcut.register('Control+Alt+Space', () => {
      whale?.toggleVisible();
      refreshTray();
    });
    if (!ok) log.warn('全局快捷键 Ctrl+Alt+Space 被占用');
  });

  step('监听显示器变化', () => {
    for (const evt of ['display-metrics-changed', 'display-added', 'display-removed']) {
      screen.on(evt, () => whale?.handleDisplayChange());
    }
  });

  log.info('启动完成');

  /*
   * 后台预热语音模型。
   *
   * 为什么延后 3 秒：
   *   首次识别要 3.5 秒（模型加载 + ONNX Runtime 初始化），
   *   预热后只要 280ms。
   *
   * 为什么用 setTime0ut 而不是立刻：
   *   模型加载是**同步阻塞**的，会占满主线程约 3-6 秒。
   *   太早执行会让窗口显示、动画都卡住。
   *
   *   实测：1.5 秒时预热，窗口显示被推迟了 6 秒。
   *   改到 3 秒后，先让界面完全就绪再预热。
   */
  setTimeout(() => {
    try {
      log.info('开始预热语音模型...');
      const result = asr.warmup();
      if (result.ok) {
        log.info(`语音模型预热完成（${result.engine}，${result.ms}ms）`);
      } else {
        log.warn(`语音模型预热跳过：${result.reason}`);
      }
    } catch (error) {
      log.warn('语音模型预热异常', error);
    }
  }, 3000);
}).catch((error) => {
  log.error('启动流程中断', error);
});

app.on('will-quit', () => {
  log.info('应用退出');
  globalShortcut.unregisterAll();
  log.flush();
});
app.on('window-all-closed', () => {
  /*
   * 什么都不做。
   *
   * 为什么不在这里 hide：
   *   这个事件的触发时机不可靠 —— 页面加载、预览进程回收
   *   都可能触发它。实测启动 4 秒后就误触发了一次，
   *   导致窗口莫名其妙收进托盘。
   *
   *   显隐完全由用户操作（托盘 / × 按钮）控制。
   *   这里只有空实现，是为了阻止 Electron 默认的退出行为。
   */
});

