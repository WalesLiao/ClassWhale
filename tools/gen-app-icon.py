"""
从用户提供的鲸鱼图生成应用图标（ICO + PNG）。

输出的 ICO 会作为 exe 的图标资源，需要多尺寸：
  16, 24, 32, 48, 64, 128, 256

用法：
  python tools/gen-app-icon.py <源图路径>

输出：
  assets/app.ico           ← exe 图标（多尺寸）
  assets/app-256.png       ← 应用内使用
"""

import os
import sys
from PIL import Image

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets')

if len(sys.argv) < 2:
    print('用法: python tools/gen-app-icon.py <源图路径>')
    sys.exit(1)

src_path = sys.argv[1]
if not os.path.exists(src_path):
    print(f'文件不存在: {src_path}')
    sys.exit(1)

img = Image.open(src_path).convert('RGBA')
print(f'源图: {src_path}  {img.size}')

# 裁掉透明留白，让图形撑满
bbox = img.getbbox()
if bbox:
    img = img.crop(bbox)
    # 补成正方形
    w, h = img.size
    side = max(w, h)
    square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    square.paste(img, ((side - w) // 2, (side - h) // 2))
    img = square
    print(f'裁剪后: {img.size}')

# 生成 ICO 的所有尺寸
sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)]

ico_path = os.path.join(OUT_DIR, 'app.ico')
img.save(ico_path, format='ICO', sizes=sizes)
print(f'✓ {ico_path}  {os.path.getsize(ico_path)} bytes  ({len(sizes)} 个尺寸)')

# 应用内用的 256px PNG
png_path = os.path.join(OUT_DIR, 'app-256.png')
img.resize((256, 256), Image.LANCZOS).save(png_path, 'PNG', optimize=True)
print(f'✓ {png_path}')
