"""
给 exe 注入图标。

Windows 的 exe 图标存在资源段的 ICON 组里。
改这个需要 PE 编辑，Python 没有现成库，所以用两种办法：

方法 1（首选）：rcedit —— 需要一个 exe，没有。
方法 2：用 PowerShell + Win32 API 修改资源。
方法 3（实际采用）：**复制 electron.exe 后，用 Windows 的
        VersionInfo / Icon 重写会破坏签名，所以改用更稳的做法——
        在打包时直接把图标写进 exe 的资源段。**

这里实现方法 3 的最小版本：用 pefile 之类的库不可用，
所以改用 Windows API：BeginUpdateResource / UpdateResource / EndUpdateResource。

用法：
  python tools/set-exe-icon.py <exe> <ico>
"""

import ctypes
import ctypes.wintypes as wt
import os
import sys


def set_icon(exe_path, ico_path):
    """用 Win32 资源 API 替换 exe 的图标组。"""
    if not os.path.exists(exe_path):
        raise FileNotFoundError(exe_path)
    if not os.path.exists(ico_path):
        raise FileNotFoundError(ico_path)

    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

    # 声明 API
    kernel32.BeginUpdateResourceW.argtypes = [wt.LPCWSTR, wt.BOOL]
    kernel32.BeginUpdateResourceW.restype = wt.HANDLE

    kernel32.UpdateResourceW.argtypes = [
        wt.HANDLE, wt.LPVOID, wt.LPVOID, wt.WORD, wt.LPVOID, wt.DWORD
    ]
    kernel32.UpdateResourceW.restype = wt.BOOL

    kernel32.EndUpdateResourceW.argtypes = [wt.HANDLE, wt.BOOL]
    kernel32.EndUpdateResourceW.restype = wt.BOOL

    # 读 ICO 文件
    with open(ico_path, 'rb') as f:
        ico_data = f.read()

    # 解析 ICO 头
    if len(ico_data) < 6:
        raise ValueError('ICO 文件太小')

    reserved, itype, count = (
        int.from_bytes(ico_data[0:2], 'little'),
        int.from_bytes(ico_data[2:4], 'little'),
        int.from_bytes(ico_data[4:6], 'little'),
    )
    if reserved != 0 or itype != 1:
        raise ValueError('不是有效的 ICO 文件')

    if count == 0:
        raise ValueError('ICO 里没有图标')

    # 收集每个图标的原始数据
    entries = []
    offset = 6
    for i in range(count):
        if offset + 16 > len(ico_data):
            break
        entry = ico_data[offset:offset + 16]
        w = entry[0] or 256
        h = entry[1] or 256
        size = int.from_bytes(entry[8:12], 'little')
        img_offset = int.from_bytes(entry[12:16], 'little')
        entries.append({'w': w, 'h': h, 'size': size, 'offset': img_offset})
        offset += 16

    if not entries:
        raise ValueError('ICO 里没有可用的图标数据')

    # 开始更新资源
    handle = kernel32.BeginUpdateResourceW(exe_path, False)
    if not handle:
        err = ctypes.get_last_error()
        raise OSError(f'BeginUpdateResource 失败，错误码 {err}')

    RT_ICON = 3
    RT_GROUP_ICON = 14

    try:
        # 1. 写入每个 RT_ICON（ID 从 1 开始）
        for idx, e in enumerate(entries, start=1):
            data = ico_data[e['offset']:e['offset'] + e['size']]
            ok = kernel32.UpdateResourceW(
                handle,
                ctypes.c_void_p(RT_ICON),
                ctypes.c_void_p(idx),
                0x0409,  # en-US
                data,
                len(data),
            )
            if not ok:
                err = ctypes.get_last_error()
                raise OSError(f'写入 RT_ICON #{idx} 失败，错误码 {err}')

        # 2. 构造 RT_GROUP_ICON（图标组）
        # 结构：ICONDIR(6) + ICONDIRENTRY*count(14 each)
        hdr = bytearray()
        hdr += (0).to_bytes(2, 'little')       # reserved
        hdr += (1).to_bytes(2, 'little')       # type = icon
        hdr += len(entries).to_bytes(2, 'little')  # count

        for idx, e in enumerate(entries, start=1):
            hdr += bytes([0 if e['w'] == 256 else e['w']])
            hdr += bytes([0 if e['h'] == 256 else e['h']])
            hdr += bytes([0, 0])               # color count, reserved
            hdr += (1).to_bytes(2, 'little')   # planes
            hdr += (32).to_bytes(2, 'little')  # bit count
            hdr += e['size'].to_bytes(4, 'little')
            hdr += idx.to_bytes(2, 'little')   # 资源 ID

        ok = kernel32.UpdateResourceW(
            handle,
            ctypes.c_void_p(RT_GROUP_ICON),
            ctypes.c_void_p(1),
            0x0409,
            bytes(hdr),
            len(hdr),
        )
        if not ok:
            err = ctypes.get_last_error()
            raise OSError(f'写入 RT_GROUP_ICON 失败，错误码 {err}')

        # 提交
        ok = kernel32.EndUpdateResourceW(handle, False)
        if not ok:
            err = ctypes.get_last_error()
            raise OSError(f'EndUpdateResource 失败，错误码 {err}')

        return len(entries)

    except Exception:
        # 回滚
        try:
            kernel32.EndUpdateResourceW(handle, True)
        except Exception:
            pass
        raise


if __name__ == '__main__':
    if len(sys.argv) < 3:
        print('usage: set-exe-icon.py <exe> <ico>')
        sys.exit(1)

    exe, ico = sys.argv[1], sys.argv[2]
    try:
        n = set_icon(exe, ico)
        # 用 ASCII 输出，避免控制台编码问题
        print(f'OK: injected {n} icon sizes into exe')
    except Exception as e:
        print(f'FAIL: {e}')
        sys.exit(1)
