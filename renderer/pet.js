'use strict';
/**
 * 桌宠渲染端（最终简化版）。
 *
 * 只做三件事：
 *   1. 播动画（待机轮换）
 *   2. 点击 → 打开面板
 *   3. 首次加载后把窗口收缩到角色包围盒
 *
 * 没有拖动、没有尾巴形态、没有闲置隐藏。
 * 显隐完全由主进程（托盘）控制。
 *
 * ⚠️ 不要写 `const whale = window.whale`：
 *   preload 通过 contextBridge 暴露的是不可重新声明的全局绑定，
 *   再声明同名 const 会抛 SyntaxError，整个脚本不执行。
 */

/* ---------------- 素材表 ---------------- */

const CLIPS = {
  idle: ['待机呼吸休闲', '超大伸懒腰', '悠闲哼歌', '东张西望'],
  click: ['点击回应-害羞惊讶', '点击回应-元气挥手', '点击回应-傲娇生气', '点击回应-挠痒咯咯笑'],
  think: ['工作状态-思考冒泡', '深度思考碎碎念'],
  talk: ['工作状态-雀跃庆祝'],
};

/* ---------------- 状态 ---------------- */

/**
 * 气泡预留空间（像素）。
 *
 * 窗口 = [气泡区 bubbleSpace][角色区 boxW]
 * 角色贴窗口右侧，气泡占左侧这块。
 * 只有让窗口包含气泡，overflow:hidden 才不会把它裁掉。
 */
const BUBBLE_SPACE = 172;

const state = {
  mood: 'idle',
  fitted: false,
  playing: false,
  lastClip: null,
  idleTimer: null,
  clickCooldown: 0,
};

const el = {
  body: document.body,
  video: document.getElementById('anim'),
  bubble: document.getElementById('bubble'),
};

let hitMask = null;

/* ---------------- 素材 ---------------- */

function clipUrl(name) {
  return `../assets/webm/${encodeURIComponent(name)}.webm`;
}

function pickClip(pool) {
  if (!pool || pool.length === 0) return null;
  if (pool.length === 1) return pool[0];
  let name = pool[Math.floor(Math.random() * pool.length)];
  let guard = 0;
  while (name === state.lastClip && guard++ < 6) {
    name = pool[Math.floor(Math.random() * pool.length)];
  }
  return name;
}

function play(name, loop = false) {
  if (!name) return;
  if (state.lastClip === name && state.playing) return;

  state.lastClip = name;
  state.playing = true;

  el.video.loop = loop;
  el.video.src = clipUrl(name);
  el.video.play().catch(() => {
    state.playing = false;
  });

  hitMask?.invalidate();
}

function playMood(mood) {
  const pool = CLIPS[mood] || CLIPS.idle;
  play(pickClip(pool), mood === 'idle');
}

function scheduleIdle() {
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (state.mood !== 'idle') return;
    playMood('idle');
  }, 2800 + Math.random() * 4000);
}

function setMood(mood) {
  state.mood = mood;
  el.body.dataset.mood = mood;
  playMood(mood);
  if (mood === 'idle') scheduleIdle();
}

/* ---------------- 点击 ---------------- */

/**
 * 点击角色。
 *
 * 面板现在和桌宠一起常显，点击只需要播个回应动画。
 * 如果整体是隐藏状态（用户点了 × 收进托盘），
 * 那窗口根本不可见，也不会收到点击。
 */
function onPetClick() {
  const now = Date.now();
  if (now - state.clickCooldown < 400) return;
  state.clickCooldown = now;

  play(pickClip(CLIPS.click));

  // 打个招呼气泡
  const lines = ['我在呢～', '有什么问题？', '嗯嗯', '听你说'];
  showBubble(lines[Math.floor(Math.random() * lines.length)], 1800);
}

/* ---------------- 气泡 ---------------- */

let bubbleTimer = null;

function showBubble(text, ms = 3400) {
  if (!text) {
    el.bubble.hidden = true;
    return;
  }
  el.bubble.textContent = text;
  el.bubble.hidden = false;
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => {
    el.bubble.hidden = true;
  }, ms);
}

/* ---------------- 窗口收缩 ---------------- */

/**
 * 把窗口收缩到角色包围盒。
 *
 * 窗口原本 320×180，角色只占中间一块。
 * 收缩后「窗口矩形 == 可点击区」，点哪都能响应。
 *
 * 只做一次，且尺寸由主进程统一管理。
 */
async function fitWindowToBody() {
  if (state.fitted || !hitMask) return;

  hitMask.rebuild();
  if (!hitMask.grid) {
    return;
  }

  let minX = GRID_W;
  let maxX = -1;
  let minY = GRID_H;
  let maxY = -1;

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      if (hitMask.grid[y * GRID_W + x] === 1) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < 0 || maxY < 0) {
    return;
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  const cellW = w / GRID_W;
  const cellH = h / GRID_H;

  const padX = Math.ceil(cellW);
  const padY = Math.ceil(cellH);

  const boxX = Math.max(0, Math.floor(minX * cellW) - padX);
  const boxY = Math.max(0, Math.floor(minY * cellH) - padY);
  const boxW = Math.min(w - boxX, Math.ceil((maxX + 1) * cellW) + padX - boxX);
  const boxH = Math.min(h - boxY, Math.ceil((maxY + 1) * cellH) + padY - boxY);

  if (boxW < 20 || boxH < 20) {
    return;
  }

  /*
   * 左侧额外留出气泡空间。
   *
   * 气泡定位在角色左边（`right: 100%+8px`），
   * 如果窗口只有角色那么宽，气泡会被 overflow:hidden 裁掉。
   *
   * 这里把窗口向左扩展 BUBBLE_SPACE，并让视频整体右移相应距离，
   * 保持角色在窗口右侧、气泡在左侧空白区。
   */
  const bubbleSpace = BUBBLE_SPACE;
  const totalW = boxW + bubbleSpace;

  // 视频要连同气泡留白一起偏移
  const shiftX = boxX - bubbleSpace;

  state.fitted = true;
  hitMask = null;

  el.video.style.transform = `translate(${-shiftX}px, ${-boxY}px)`;
  el.video.style.width = `${w}px`;
  el.video.style.height = `${h}px`;
  el.video.style.left = '0';
  el.video.style.top = '0';
  el.video.style.position = 'absolute';

  window.whale.reportFitted(totalW, boxH);
}

/* ---------------- 事件绑定 ---------------- */

function bind() {
  el.video.addEventListener('loadeddata', () => {
    state.playing = true;
    hitMask?.invalidate();
    if (!state.fitted) setTimeout(fitWindowToBody, 300);
  });

  el.video.addEventListener('error', () => {
    state.playing = false;
  });

  el.video.addEventListener('ended', () => {
    if (state.mood === 'idle') scheduleIdle();
    else setMood('idle');
  });

  // 点击角色 → 打开面板
  el.body.addEventListener('click', (event) => {
    if (event.button !== 0) return;
    onPetClick();
  });

  // 主进程推送
  window.whale.onPetMood?.((mood) => setMood(mood));
  window.whale.onPetBubble?.((text) => showBubble(text));
  window.whale.onPanelState?.((open) => {
    if (open) setMood('talk');
    else setMood('idle');
  });
}

/* ---------------- 启动 ---------------- */

async function boot() {
  bind();

  hitMask = new HitMask(el.video);

  window.__petState = () => ({ ...state });
  window.__hitTest = (x, y) => (hitMask ? hitMask.hitTest(x, y) : true);

  play(pickClip(CLIPS.idle), true);
  scheduleIdle();

  setTimeout(() => showBubble('点我一下试试～'), 1200);
}

boot();
