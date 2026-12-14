"""
生成高清 ClassWhale 图标 PNG。

规格：
  512×512 像素，RGBA 透明背景
  蓝色圆形底 + 白色鲸鱼剪影

画法：
  只用椭圆和圆弧（Pillow 的 polygon 是硬边多边形，画不出圆润轮廓）。
  鲸鱼 = 大椭圆身体 + 小椭圆头部 + 两个三角尾鳍（尾鳍用硬边没问题）。

用法：
  python tools/gen-icon-hd.py
"""

import os
from PIL import Image, ImageDraw

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets')

N = 512
S = N / 64.0

BLUE = (45, 108, 223, 255)
BLUE_DARK = (26, 78, 175, 255)
WHITE = (255, 255, 255, 255)
CYAN = (150, 218, 255, 255)
PALE = (225, 242, 255, 255)

img = Image.new('RGBA', (N, N), (0, 0, 0, 0))
d = ImageDraw.Draw(img)


def sc(*coords):
    return [int(round(c * S)) for c in coords]


# ---------- 圆形底 ----------
d.ellipse(sc(2, 2, 62, 62), fill=BLUE_DARK)
d.ellipse(sc(4, 4, 60, 60), fill=BLUE)

# ---------- 鲸鱼身体：三个椭圆叠出圆润的流线形 ----------
# 主身体：横向大椭圆
d.ellipse(sc(14, 24, 50, 48), fill=WHITE)
# 头部：左侧更大的圆，让头比身体大（鲸鱼特征）
d.ellipse(sc(10, 26, 32, 46), fill=WHITE)
# 背部隆起：让背上线条更流畅
d.ellipse(sc(20, 22, 44, 38), fill=WHITE)

# 腹部浅色弧线（微笑线）
d.arc(sc(18, 34, 44, 52), start=195, end=345, fill=PALE, width=int(2.5 * S))

# ---------- 尾鳍：V 形，硬边反而像鲸鱼尾 ----------
d.polygon([sc(47, 34), sc(61, 25), sc(59, 35), sc(51, 37)], fill=WHITE)
d.polygon([sc(47, 36), sc(60, 48), sc(58, 37), sc(51, 35)], fill=WHITE)

# ---------- 眼睛 ----------
d.ellipse(sc(19, 31, 24, 36), fill=BLUE_DARK)
d.ellipse(sc(20, 31, 22, 33), fill=WHITE)

# ---------- 喷水 ----------
# 弧形水柱 + 水滴
d.arc(sc(24, 8, 36, 24), start=250, end=290, fill=CYAN, width=int(2.2 * S))
d.ellipse(sc(28, 8, 31, 11), fill=CYAN)
d.ellipse(sc(33, 11, 35, 13), fill=CYAN)

out = os.path.join(OUT_DIR, 'icon-hd-512.png')
img.save(out, 'PNG', optimize=True)
print(f'已生成: {out}')
print(f'尺寸: {img.size[0]}x{img.size[1]}, RGBA, {os.path.getsize(out)} bytes')
