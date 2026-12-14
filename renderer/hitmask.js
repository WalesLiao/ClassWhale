'use strict';
/**
 * 命中盒：判断鼠标是否落在 ClassWhale「身上」。
 *
 * 为什么不能直接用视频矩形：
 *   视频是 640×360，ClassWhale 本体只占中间一块，
 *   四周大片空白。用整块矩形当点击区，
 *   会在离角色很远的地方就响应，手感很差。
 *
 * 做法：把当前帧画到离屏 canvas，读像素 alpha。
 *   - 采样降分辨率（比如 32×18 网格），避免每帧读全图
 *   - alpha 超过阈值才算「身上」
 *   - 缓存结果，视频换帧时重算
 *
 * 成本：32×18 = 576 个采样点，每次 mousemove 只查一个格子，几乎零开销。
 */

/** 采样网格：越细越贴合，但重算越慢。32×18 对本项目足够。 */
const GRID_W = 32;
const GRID_H = 18;

/** alpha 超过这个值算实体。 */
const ALPHA_THRESHOLD = 24;

class HitMask {
  constructor(video) {
    this.video = video;
    this.canvas = document.createElement('canvas');
    this.canvas.width = GRID_W;
    this.canvas.height = GRID_H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    /** 当前帧的命中网格，null 表示还没算。 */
    this.grid = null;
    this.lastTime = -1;
    /** 用来标记「已失效」，视频换帧后重算。 */
    this.lastFrameKey = '';

    // 视频换帧后网格作废
    video.addEventListener('loadeddata', () => {
      this.grid = null;
    });
    video.addEventListener('seeked', () => {
      this.grid = null;
    });
  }

  /** 重新采样当前帧。 */
  rebuild() {
    const v = this.video;
    if (!v.videoWidth || !v.videoHeight) {
      this.grid = null;
      return;
    }
    try {
      this.ctx.clearRect(0, 0, GRID_W, GRID_H);
      this.ctx.drawImage(v, 0, 0, GRID_W, GRID_H);
      const data = this.ctx.getImageData(0, 0, GRID_W, GRID_H).data;
      const grid = new Uint8Array(GRID_W * GRID_H);
      let solid = 0;
      for (let i = 0; i < GRID_W * GRID_H; i++) {
        const a = data[i * 4 + 3];
        if (a > ALPHA_THRESHOLD) {
          grid[i] = 1;
          solid++;
        }
      }
      // 全透明说明这一帧没内容（或还没画出来），别当成命中去吞点击
      this.grid = solid > 0 ? grid : null;
      this.lastFrameKey = `${v.currentTime.toFixed(2)}`;
    } catch (error) {
      // 跨域或解码失败：退回矩形判定
      this.grid = null;
    }
  }

  /**
   * 把屏幕坐标换算成网格坐标，判断是否命中。
   * @param {number} cx 相对窗口的 x
   * @param {number} cy 相对窗口的 y
   */
  hitTest(cx, cy) {
    const v = this.video;
    const w = window.innerWidth;
    const h = window.innerHeight;

    // 视频是 object-fit: contain，先算出画面实际占的矩形
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    let drawW;
    let drawH;
    if (!vw || !vh) {
      // 还没加载出来：保守用中间 60%
      drawW = w * 0.6;
      drawH = h * 0.6;
    } else {
      const scale = Math.min(w / vw, h / vh);
      drawW = vw * scale;
      drawH = vh * scale;
    }
    const ox = (w - drawW) / 2;
    const oy = (h - drawH) / 2;

    // 在画面矩形内才算可能命中
    if (cx < ox || cx > ox + drawW || cy < oy || cy > oy + drawH) return false;

    // 网格还没建（或失效）就现场建
    if (!this.grid) this.rebuild();
    if (!this.grid) {
      // 建不出来就退回矩形判定
      return true;
    }

    // 换算到网格
    const gx = Math.floor(((cx - ox) / drawW) * GRID_W);
    const gy = Math.floor(((cy - oy) / drawH) * GRID_H);
    if (gx < 0 || gx >= GRID_W || gy < 0 || gy >= GRID_H) return false;
    return this.grid[gy * GRID_W + gx] === 1;
  }

  /** 视频换帧时调用，让网格失效。 */
  invalidate() {
    this.grid = null;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { HitMask, GRID_W, GRID_H, ALPHA_THRESHOLD };
}
