"""
矢量风格托盘图标生成器。

思路：
  参考 DeepSeek 图标的做法 —— 纯色圆底 + 简洁的白色图形剪影。
  不用从角色照片裁切缩放（那样 16px 会糊成一团）。

实现：
  用 Pillow 的 ImageDraw 在**每个尺寸下独立绘制**，
  所有坐标按比例计算，不靠缩放位图。
  这样 16px 和 64px 都是清晰的矢量式渲染。

图形：蓝色圆底 + 白色鲸鱼（圆润身体 + 尾鳍 + 喷水）
"""

import os
import math
from PIL import Image, ImageDraw

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets')

# 品牌蓝（和面板主题一致的深蓝，托盘里更醒目）
BLUE = (47, 112, 225, 255)
BLUE_DARK = (28, 84, 190, 255)
WHITE = (255, 255, 255, 255)
CYAN = (168, 224, 255, 255)


def draw_whale(size):
    """在 size×size 画布上直接绘制鲸鱼图标。"""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    S = size / 64.0  # 以 64px 为设计基准，所有坐标按比例缩放
    tiny = size <= 16  # 16px 要用简化图形

    def sc(*coords):
        return [int(round(c * S)) for c in coords]

    # ---- 圆底 ----
    d.ellipse(sc(2, 2, 62, 62), fill=BLUE_DARK)
    d.ellipse(sc(3, 3, 61, 61), fill=BLUE)

    if tiny:
        # 16px 专用：极简鲸鱼剪影
        # 身体：偏大的圆润椭圆，占满中间
        d.ellipse(sc(10, 22, 46, 46), fill=WHITE)
        # 尾鳍：一个清晰的大三角，向右上翘
        d.polygon([sc(44, 34), sc(59, 21), sc(56, 38)], fill=WHITE)
        # 不要眼睛、不要喷水 —— 16px 下都是噪点
        return img

    # ---- 以下为 24px 及以上 ----

    # 身体：一个横向的椭圆
    d.ellipse(sc(14, 26, 50, 50), fill=WHITE)

    # 吻部：左侧叠一个小椭圆
    d.ellipse(sc(12, 32, 28, 44), fill=WHITE)

    # 尾鳍：上下两叶
    d.polygon([sc(50, 36), sc(61, 24), sc(58, 38)], fill=WHITE)
    d.polygon([sc(50, 38), sc(60, 50), sc(56, 40)], fill=WHITE)

    # 眼睛
    d.ellipse(sc(22, 33, 27, 38), fill=BLUE_DARK)

    # 喷水
    if size >= 24:
        for x1, y1, x2, y2 in [(30, 24, 30, 16), (35, 23, 37, 15), (40, 24, 43, 18)]:
            d.line([sc(x1, y1), sc(x2, y2)], fill=CYAN, width=max(1, int(2 * S)))

    return img


for size in (16, 24, 32, 48, 64):
    icon = draw_whale(size)
    path = os.path.join(OUT_DIR, f'tray-{size}.png')
    icon.save(path, 'PNG', optimize=True)
    print(f'{path}  {size}x{size}')

# 兼容旧路径
import shutil
shutil.copy(os.path.join(OUT_DIR, 'tray-32.png'), os.path.join(OUT_DIR, 'tray.png'))
print('tray.png = tray-32.png')
