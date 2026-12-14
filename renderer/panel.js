'use strict';
/**
 * 小组件面板渲染端。
 *
 * 职责：输入、渲染消息、流式追加、拖拽文件、语音。
 * 模型调用、历史、工具执行都在主进程。
 *
 * ⚠️ 不要写 `const whale = window.whale`：
 *   preload 通过 contextBridge 暴露的是不可重新声明的全局绑定，
 *   再声明同名 const 会抛 SyntaxError，整个脚本不执行。
 */

const state = {
  conversationId: `c-${Date.now()}`,
  streaming: false,
  text: '',
  bubble: null,
  config: null,
  /** 待发送的附件（拖进来的文档 / 截的图）。 */
  /** 待发送的附件数组（可多个文件/图片）。 */
  pending: [],
};

const el = {
  who: document.getElementById('who'),
  log: document.getElementById('log'),
  input: document.getElementById('input'),
  send: document.getElementById('btnSend'),
  think: document.getElementById('think'),
  btnClose: document.getElementById('btnClose'),
  btnClear: document.getElementById('btnClear'),
  btnSettings: document.getElementById('btnSettings'),
  dropHint: document.getElementById('dropHint'),
};

/* ---------------- 渲染 ---------------- */

function providerLabel() {
  const p = state.config?.providers?.find((x) => x.id === state.config.provider);
  const model = state.config?.model ? ` · ${state.config.model}` : '';
  return `${p?.label ?? ''}${model}`;
}

function clearEmpty() {
  const empty = el.log.querySelector('.empty');
  if (empty) empty.remove();
}

function add(role, text) {
  clearEmpty();
  const node = document.createElement('div');
  node.className = `msg ${role}`;
  node.textContent = text;
  el.log.appendChild(node);
  scroll();
  return node;
}

function scroll() {
  el.log.scrollTop = el.log.scrollHeight;
}

/* ---------------- 附件 ---------------- */

/**
 * 把文件设成待发送附件。
 *
 * 图片：存路径，发送时转 base64 给模型看
 * 文档：读取文本，附在提问里
 */
async function attachFile(filePath) {
  const ext = (filePath.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext);
  const name = filePath.split(/[\\/]/).pop();

  /*
   * 附件用数组存，支持一次拖多个。
   *
   * 原来用单个 state.pending，第二个文件会覆盖第一个，
   * 表现为「发两个只读一个」。
   */
  if (!Array.isArray(state.pending)) state.pending = [];

  // 去重：同一个文件拖两次只留一份
  if (state.pending.some((a) => a.path === filePath)) {
    add('system', `${name} 已经加过了`);
    return;
  }

  if (isImage) {
    state.pending.push({ kind: 'image', path: filePath, name });
    add('system', `已附加图片：${name}（共 ${state.pending.length} 个附件）`);
    el.input.focus();
    return;
  }

  // 文档：读文本
  add('system', `正在读取 ${name} …`);
  const r = await window.whale.readDocument(filePath);
  if (!r.ok) {
    add('error', `读取失败：${r.error}`);
    return;
  }

  const len = (r.text || '').length;
  if (len === 0) {
    add('system', r.note || '这个文件没有可读文本');
    return;
  }

  state.pending.push({
    kind: 'doc',
    path: filePath,
    name,
    text: r.text,
    chars: len,
  });
  add('system', `已附加文档：${name}（${len} 字${r.truncated ? '，已截断' : ''}，共 ${state.pending.length} 个附件）`);
  el.input.focus();
}

/* ---------------- 发送 ---------------- */

async function send() {
  const typed = el.input.value.trim();
  const attachments = Array.isArray(state.pending) ? state.pending : [];
  if ((typed === '' && attachments.length === 0) || state.streaming) return;

  // 组装要发的内容：所有文档文本依次拼接
  let text = typed;

  const docs = attachments.filter((a) => a.kind === 'doc');
  const images = attachments.filter((a) => a.kind === 'image');

  if (docs.length > 0) {
    if (text === '') text = '帮我看看这些文档';

    for (const doc of docs) {
      text += `\n\n--- 文档：${doc.name} ---\n${doc.text.slice(0, 8000)}`;
    }
  }

  if (images.length > 0 && typed === '' && docs.length === 0) {
    text = images.length > 1 ? '看看这些图片，告诉我上面是什么' : '看看这张图，告诉我上面是什么';
  }

  /*
   * 图片路径数组。
   * 主进程逐个转 base64 塞进多模态 content。
   */
  const imagePaths = images.map((a) => a.path);

  el.input.value = '';
  grow();
  state.pending = [];

  // 界面上显示附件名
  const attachLabel = attachments.map((a) => a.name).join('、');
  add('user', typed || (attachments.length ? `（${attachLabel}）` : ''));

  state.text = '';
  state.bubble = add('assistant', '');
  state.bubble.classList.add('caret');
  setBusy(true);

  try {
    const payload = {
      conversationId: state.conversationId,
      text,
      // 多图用数组传
      imagePaths,
    };

    const result = await window.whale.sendMessage(payload);

    state.bubble?.classList.remove('caret');

    if (!result.ok) {
      if (result.aborted) add('system', '已停止');
      else {
        state.bubble?.remove();
        add('error', result.message || '请求失败');
      }
    } else if (state.text.trim() === '') {
      state.bubble?.remove();
    }

  } catch (error) {
    state.bubble?.remove();
    add('error', error.message);
  } finally {
    state.bubble?.classList.remove('caret');
    state.bubble = null;
    setBusy(false);
    el.input.focus();
  }
}

function setBusy(busy) {
  state.streaming = busy;
  el.send.disabled = busy;
  el.think.hidden = !busy;
  window.whale.setPetMood(busy ? 'think' : 'idle');
}

function grow() {
  el.input.style.height = 'auto';
  el.input.style.height = `${Math.min(el.input.scrollHeight, 64)}px`;
}

/* ---------------- 拖拽文件 ---------------- */

/**
 * 拖拽支持。
 *
 * Electron 里拖进来的文件通过 File.path 拿绝对路径。
 * 注意：新版 Electron 可能不给 path，需要 webUtils.getPathForFile，
 * 但那需要 preload 暴露，这里先按 path 处理，拿不到就提示。
 */
let dragDepth = 0;

function hasFiles(event) {
  return event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
}

document.addEventListener('dragenter', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth++;
  el.dropHint.hidden = false;
});

document.addEventListener('dragover', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});

document.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el.dropHint.hidden = true;
});

document.addEventListener('drop', async (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  el.dropHint.hidden = true;

  const files = Array.from(event.dataTransfer.files || []);
  if (files.length === 0) {
    add('error', '没拿到文件');
    return;
  }

  for (const file of files) {
    // Electron 会给 File.path；拿不到就用 preload 的兜底
    let p = file.path;
    if (!p && window.whale.getPathForFile) {
      p = await window.whale.getPathForFile(file);
    }
    if (!p) {
      add('error', `拿不到「${file.name}」的路径`);
      continue;
    }
    await attachFile(p);
  }
});

/* ---------------- 事件 ---------------- */

el.send.addEventListener('click', send);
/*
   * × 按钮：整个收进托盘（桌宠和面板一起消失）。
   *
   * 不是只关面板——用户点 × 的语义就是「不要了，收起来」。
   * 托盘图标点一下会重新出现。
   */
  el.btnClose.addEventListener('click', () => window.whale.hideWhale());

  /*
   * 清空对话。
   *
   * 只清界面和内存上下文——磁盘留档（history/*.jsonl）不动。
   * 不弹确认框：点击即清空，操作可预期。
   */
  el.btnClear?.addEventListener('click', async () => {
    await window.whale.reset(state.conversationId);

    // 清掉界面里的所有消息，回到欢迎态
    el.log.innerHTML = `
      <div class="empty">
        <b>ClassWhale 在这儿</b>
        问点什么，或者把文档拖进来
      </div>
    `;
    state.pending = [];
  });

el.btnSettings.addEventListener('click', () => window.whale.openSettings());

el.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
  }
});

el.input.addEventListener('input', grow);

/* ---------------- 主进程通道 ---------------- */

window.whale.onDelta(({ conversationId, delta }) => {
  if (conversationId !== state.conversationId) return;
  state.text += delta;
  if (state.bubble) {
    state.bubble.textContent = state.text;
    scroll();
  }
});

window.whale.onPanelFocus?.(() => el.input.focus());

window.whale.onConfigChanged?.((config) => {
  state.config = config;
  el.who.textContent = providerLabel();
});

/* ============================================================
 * 语音输入：按住说话，松开识别
 * ============================================================ */

/** 录音状态。 */
const voice = {
  recording: false,
  stream: null,
  context: null,
  processor: null,
  source: null,
  chunks: [],
  sampleRate: 44100,
  timer: null,
};

/** 把 Float32 采样降采样到 16kHz。 */
function downsample(buffer, fromRate, toRate) {
  if (fromRate === toRate) return buffer;

  const ratio = fromRate / toRate;
  const newLength = Math.floor(buffer.length / ratio);
  const result = new Float32Array(newLength);

  let offset = 0;
  for (let i = 0; i < newLength; i++) {
    const nextOffset = Math.round((i + 1) * ratio);
    let sum = 0;
    let count = 0;
    for (let j = offset; j < nextOffset && j < buffer.length; j++) {
      sum += buffer[j];
      count++;
    }
    result[i] = count > 0 ? sum / count : 0;
    offset = nextOffset;
  }

  return result;
}

/** 开始录音。 */
async function startRecording() {
  if (voice.recording) return;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);

    voice.stream = stream;
    voice.context = context;
    voice.source = source;
    voice.processor = processor;
    voice.sampleRate = context.sampleRate;
    voice.chunks = [];
    voice.recording = true;

    processor.onaudioprocess = (event) => {
      if (!voice.recording) return;
      const data = event.inputBuffer.getChannelData(0);
      // 必须复制，inputBuffer 会被复用
      voice.chunks.push(new Float32Array(data));
    };

    source.connect(processor);
    processor.connect(context.destination);

    /*
     * 注意元素 id 是 btnVoice，不是 toolVoice。
     *
     * 之前写错成 toolVoice（那个按钮已经被删了），
     * getElementById 返回 null，.classList 抛 TypeError，
     * 被外层 catch 捕获后显示成「麦克风打不开」——
     * 实际录音是成功的，只是改样式时崩了。
     */
    const btn = document.getElementById('btnVoice');
    if (btn) btn.classList.add('recording');

    add('system', '正在听…（松开结束）');

    // 最长 30 秒自动结束，防止忘记松手
    voice.timer = setTimeout(() => {
      if (voice.recording) stopRecording();
    }, 30000);
  } catch (error) {
    /*
     * 区分「麦克风真的打不开」和「后面的代码出错」。
     *
     * getUserMedia 失败会抛 NotAllowedError / NotFoundError 等，
     * 其它错误（比如元素找不到）不应该显示成麦克风问题。
     */
    const name = error?.name || '';
    const isMicError =
      name === 'NotAllowedError' ||
      name === 'NotFoundError' ||
      name === 'NotReadableError' ||
      name === 'SecurityError' ||
      name === 'AbortError';

    if (isMicError) {
      add('error', `麦克风打不开（${name}）：${error.message}`);
    } else {
      add('error', `录音初始化失败：${error.message}`);
      console.error('[voice] 录音初始化异常', error);
    }

    voice.recording = false;
  }
}

/** 停止录音并识别。 */
async function stopRecording() {
  if (!voice.recording) return;
  voice.recording = false;

  clearTimeout(voice.timer);
  voice.timer = null;

  const btn = document.getElementById('btnVoice');
  if (btn) btn.classList.remove('recording');

  try {
    voice.processor?.disconnect();
    voice.source?.disconnect();
    voice.stream?.getTracks().forEach((t) => t.stop());
    await voice.context?.close();
  } catch {
    /* ignore */
  }

  const totalLength = voice.chunks.reduce((sum, c) => sum + c.length, 0);
  if (totalLength === 0) {
    add('system', '没有录到声音');
    return;
  }

  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of voice.chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const seconds = merged.length / voice.sampleRate;
  if (seconds < 0.4) {
    add('system', '说话时间太短');
    return;
  }

  const samples16k = downsample(merged, voice.sampleRate, 16000);

  add('system', '识别中…（' + seconds.toFixed(1) + ' 秒）');

  // 转 base64 传给主进程
  const bytes = new Uint8Array(samples16k.buffer);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);

  const result = await window.whale.transcribe(base64);

  if (!result.ok) {
    add('error', '识别失败：' + (result.error || '未知原因'));
    return;
  }

  if (!result.text || result.text.trim() === '') {
    add('system', '没听清，再说一次？');
    return;
  }

  /*
   * 识别成功后把文字填进输入框，并**自动切到键盘模式**。
   *
   * 为什么切模式：
   *   语音模式下输入框是隐藏的（只显示「按住 说话」）。
   *   如果只填进去不切模式，用户什么都看不到，
   *   会以为识别失败。
   *
   *   切成键盘模式后能看到识别结果，可以改错字，
   *   然后点发送或按 Enter。
   */
  const input = el.input;
  input.value = (input.value ? input.value + ' ' : '') + result.text;

  setInputMode('keyboard');
  grow();
  setTimeout(() => {
    // 光标放到末尾，方便直接补字
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, 0);

  add('system', `✓ ${result.text}（${result.engine}，${result.ms}ms）`);
}

/**
 * 输入模式：默认语音，点左侧按钮切到键盘。
 *
 * 微信式交互：
 *   麦克风图标 → 输入区是「按住 说话」
 *   点按钮切换 → 输入区变文本框，图标变键盘
 *
 * 图标用内联 SVG（Lucide），靠切换 hidden 显示哪一个，
 * 不用改 textContent —— emoji 在不同系统上渲染差异太大。
 */
let inputMode = 'voice';

function setInputMode(mode) {
  inputMode = mode;
  const modeBtn = document.getElementById('btnMode');
  const voiceBtn = document.getElementById('btnVoice');
  const input = el.input;
  const send = el.send;

  const isVoice = mode === 'voice';

  /*
   * 图标语义：显示的是「点一下会切换到什么」
   *
   *   语音模式 → 显示键盘图标（点它去键盘）
   *   键盘模式 → 显示麦克风图标（点它回语音）
   *
   * 和微信一致。只用 class 切换，不碰 hidden 属性 ——
   * SVG 上的 hidden 被 display:grid 覆盖，不生效。
   */
  const micIcon = modeBtn.querySelector('.ico-mic');
  const kbIcon = modeBtn.querySelector('.ico-keyboard');

  // 语音模式：藏麦克风，显键盘
  if (micIcon) micIcon.classList.toggle('is-hidden', isVoice);
  if (kbIcon) kbIcon.classList.toggle('is-hidden', !isVoice);

  modeBtn.title = isVoice ? '切换到键盘输入' : '切换到语音输入';
  modeBtn.dataset.mode = mode;

  voiceBtn.hidden = !isVoice;

  /*
   * 键盘模式才显示输入框；语音模式藏起来。
   *
   * 但发送键**两种模式都显示** ——
   * 语音识别会把文字填进输入框，用户得能直接发出去。
   */
  input.hidden = isVoice;
  send.hidden = false;

  if (!isVoice) {
    // 切到键盘时聚焦输入框
    setTimeout(() => input.focus(), 0);
  }
}

/** 绑定语音按钮事件。 */
function bindVoice() {
  const btn = document.getElementById('btnVoice');
  const modeBtn = document.getElementById('btnMode');

  if (modeBtn) {
    modeBtn.addEventListener('click', () => {
      setInputMode(inputMode === 'voice' ? 'keyboard' : 'voice');
    });
  }

  // 默认语音模式
  setInputMode('voice');

  if (!btn) return;

  /*
   * 用 pointer 事件而不是 mouse 事件：
   *   pointerdown/pointerup 配合 setPointerCapture，
   *   即使松手时鼠标已经移出按钮，也能收到 up —— 避免"录音停不下来"。
   */
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    btn.setPointerCapture?.(e.pointerId);
    startRecording();
  });

  btn.addEventListener('pointerup', (e) => {
    e.preventDefault();
    btn.releasePointerCapture?.(e.pointerId);
    stopRecording();
  });

  btn.addEventListener('pointercancel', () => {
    if (voice.recording) stopRecording();
  });
}


/* ---------------- 启动 ---------------- */

async function boot() {
  const info = await window.whale.info();
  state.config = info.config;
  el.who.textContent = providerLabel();
  grow();
  bindVoice();
}

boot();
