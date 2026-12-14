"""
从 ICO 生成托盘图标（小尺寸专用简化版）。

问题本质：
  16×16 只有 256 个像素。原图的渐变、水花、高光、波浪
  在这个密度下会互相糊成一团，无论怎么缩放都会糊。

解法：
  小尺寸（16/24）不用原图，而是**画一个简化剪影**：
    1. 从原图取主要颜色
    2. 用几何形状画：蓝色圆底 + 白色鲸鱼轮廓 + 简单尾鳍
    3. 保证在 16px 下能看出「一个蓝色的圆，里面有白色图案」

  中等尺寸（32）用原图锐化，可辨识度已经够。
  大尺寸（48/64）用原图，细节保留得下。
"""

import os
import sys
from PIL import Image, ImageFilter, ImageDraw, ImageEnhance

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets')

if len(sys.argv) < 2:
    print('用法: python tools/gen-tray-from-ico.py <ico路径>')
    sys.exit(1)

ico_path = sys.argv[1]
if not os.path.exists(ico_path):
    print(f'文件不存在: {ico_path}')
    sys.exit(1)


def trim_alpha(img, threshold=8):
    bbox = img.getbbox()
    if not bbox:
        return img
    cropped = img.crop(bbox)
    w, h = cropped.size
    side = max(w, h)
    square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    square.paste(cropped, ((side - w) // 2, (side - h) // 2))
    return square


def dominant_blue(img):
    """取原图里最主要的蓝色，用于简化版图标。"""
    small = img.resize((32, 32), Image.LANCZOS)
    pixels = small.load()
    best = None
    best_score = -1
    for y in range(32):
        for x in range(32):
            r, g, b, a = pixels[x, y]
            if a < 200:
                continue
            # 偏蓝：b 明显大于 r，且不太暗
            score = b - r + (g * 0.2) - abs(b - 200) * 0.3
            if score > best_score:
                best_score = score
                best = (r, g, b, 255)
    return best or (45, 108, 223, 255)


def draw_simplified(size, blue, dark):
    """
    画简化版鲸鱼图标（小尺寸专用）。

    只用大块色块，避免任何细节：
      - 蓝色圆底
      - 白色鲸鱼身体（大椭圆）
      - 白色尾鳍（一个三角）
      - 一个蓝色眼睛点（仅在 ≥24px）
    """
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    S = size / 64.0

    def sc(*c):
        return [int(round(v * S)) for v in c]

    # 圆底（深色描边 + 主色）
    d.ellipse(sc(1, 1, 63, 63), fill=dark)
    d.ellipse(sc(3, 3, 61, 61), fill=blue)

    # 鲸鱼身体：一个横向大椭圆，占满中间
    d.ellipse(sc(11, 24, 50, 48), fill=(255, 255, 255, 255))

    # 头部：左侧叠一个稍大的圆，让头比身体宽（鲸鱼特征）
    d.ellipse(sc(8, 27, 30, 45), fill=(255, 255, 255, 255))

    # 尾鳍：右侧一个上扬的三角
    d.polygon([sc(48, 35), sc(61, 23), sc(59, 37)], fill=(255, 255, 255, 255))

    # 眼睛：24px 以上才画，小尺寸是噪点
    if size >= 24:
        d.ellipse(sc(17, 31, 22, 36), fill=dark)

    return img


src_master = Image.open(ico_path).convert('RGBA')
print(f'源文件: {ico_path}  {src_master.size}')

master = trim_alpha(src_master)
print(f'裁剪留白后: {master.size}')

blue = dominant_blue(master)
# 深色版用于描边
dark = (max(0, blue[0] - 25), max(0, blue[1] - 30), max(0, blue[2] - 40), 255)
print(f'主色: {blue[:3]}  描边: {dark[:3]}')

for size in (16, 24, 32, 48, 64):
    if size <= 24:
        # 小尺寸：用简化剪影，保证可辨识
        img = draw_simplified(size, blue, dark)
        tag = '简化'
    else:
        # 中大尺寸：用原图，锐化后细节够
        img = master.resize((size, size), Image.LANCZOS)
        if size == 32:
            img = img.filter(ImageFilter.UnsharpMask(radius=0.5, percent=150, threshold=1))
            img = ImageEnhance.Contrast(img).enhance(1.1)
        tag = '原图'

    out = os.path.join(OUT_DIR, f'tray-{size}.png')
    img.save(out, 'PNG', optimize=True)
    print(f'  tray-{size}.png  {tag}  {os.path.getsize(out)} bytes')

import shutil
shutil.copy(os.path.join(OUT_DIR, 'tray-32.png'), os.path.join(OUT_DIR, 'tray.png'))

preview = master.resize((256, 256), Image.LANCZOS)
preview.save(os.path.join(OUT_DIR, 'tray-preview-256.png'), 'PNG', optimize=True)
print('已生成预览: tray-preview-256.png')
