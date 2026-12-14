# 打包与分发

## 一键打包

```bat
node tools\pack.js
```

产物：

```
dist/
├─ ClassWhale-win32-x64/          ← 556 MB（已含语音模型）
└─ ClassWhale-1.0.0-win32-x64.zip ← 354 MB，发给别人用这个
```

打包不需要 npm / electron-builder——直接复用本机的 Electron 运行时组装。

---

## 产物结构

```
ClassWhale-win32-x64/
├─ ClassWhale.exe              启动器（已注入应用图标）
├─ 启动 ClassWhale.bat          双击这个最省事
├─ 使用说明.txt                 给最终用户的说明
├─ LICENSE                     MIT 许可证
├─ *.dll / *.pak / *.bin       Chromium 运行时
├─ locales/                    只保留 zh-CN / en-US
└─ resources/
   ├─ app/                     应用代码
   ├─ models/                  语音模型 217 MB（开箱即用）
   └─ sherpa-onnx-win-x64/     语音识别原生模块 22.4 MB
```

---

## exe 图标注入

`tools/set-exe-icon.py` 用 Win32 资源 API 把 ICO 写进 exe：

```python
BeginUpdateResourceW  → 开始编辑资源段
UpdateResourceW(RT_ICON, ...)        → 写入每个尺寸的图标
UpdateResourceW(RT_GROUP_ICON, ...)  → 写入图标组
EndUpdateResourceW    → 提交
```

需要构造 `RT_GROUP_ICON` 结构（ICONDIR + ICONDIRENTRY 数组），
每项 14 字节：宽、高、颜色数、保留、planes、位深、数据大小、资源 ID。

实测：

```
OK: injected 6 icon sizes into exe
文件从 250417152 → 250424832 字节
ExtractAssociatedIcon 能正确取到 32×32 图标
```

打包流程会自动调用，失败也不影响 exe 可用性（只是图标是默认的）。

---

## 跨设备问题（都已修复）

### 0. 源码版找不到 sherpa（v1.0.0 修）

**症状**：源码运行时语音报「缺少语音识别运行时（sherpa-onnx）」。

**根因**：源码版的 `process.resourcesPath` 指向 Electron 自己的
`~/.dsh/electron/resources`，那里没有我们的模块。
而重写 asr.js 时只保留了打包路径，没有项目内路径。

**修复**：把 sherpa 复制进项目 `vendor/`，并补上候选路径。

```
ClassWhale/vendor/sherpa-onnx-win-x64/   ← 22.4 MB，源码版用
```

```js
const candidates = [
  path.join(resourcesDir(), 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),  // 打包版
  path.join(APP_ROOT, 'vendor', 'sherpa-onnx-win-x64', ...),             // 源码版
  path.join(APP_ROOT, 'node_modules', ...),                              // 兼容
];
```

模型查找同理，按 `resources/models` → `%APPDATA%/models` → `~/.classwhale/models` 依次探测。

实测：

```
源码版: ready=true,  modelDir=C:\Users\seewo\.classwhale\models
打包版: ready=true,  modelDir=<安装目录>\resources\models
```

### 1. sherpa-onnx 硬编码 DSH 路径 ✅

原来只从 `%LOCALAPPDATA%\Programs\DeepSeek Harness\...` 加载。
现在优先用 `resources/sherpa-onnx-win-x64/`（打包自带）。

### 2. Office 文档依赖 Python ✅

改用纯 Node 解析（`electron/tools/office.js`），
docx/xlsx/pptx 是 ZIP+XML，用内置 `zlib` 就够，还更快（3-10ms）。

### 3. 语音模型随包分发 ✅

**已改为默认打包模型**（217 MB），用户开箱即用。

同时**移除了 Windows 系统语音识别降级**——准确率只有 85%，
而且依赖系统语音包。现在只有 sherpa 一条路径，行为可预期。

如需去掉模型（减小体积）：

```bat
node tools\pack.js --no-model
```

### 4. userData 目录名不一致 ✅

`package.json` 的 `name` 统一为 `ClassWhale`（与代码里的硬编码一致）。

⚠️ **不要在 bootstrap 里调 `app.setPath('userData', ...)`**，
会导致 Chromium 单实例锁路径错乱，进程静默退出。

### 5. 启动即显示（不是藏在托盘）✅

**这是「打包版无反应」的真正原因。**

之前设计成启动隐藏、点托盘才显示，但用户根本不知道去托盘找，
表现就是「双击没反应」。现在启动直接显示面板。

### 6. 单实例锁失败时给出提示 ✅

原来拿不到锁直接 `app.quit()`，且 `dialog` 在 `quit()` 之后才调用，
进程在弹窗前就退出了。

正确顺序：

```js
if (!gotLock) {
  app.whenReady().then(async () => {
    await dialog.showMessageBox({...});  // 先提示
    app.quit();                          // 再退出
  });
}
```

---

## 验证方式

**打包目录必须在普通目录下测试**，不要在 workspace 里测。

workspace 的 ACL 带了 AppContainer SID（`S-1-4-675627561-806760322`），
Chromium 子进程会被拒，报 `Lock file can not be created: 拒绝访问 (0x5)`，
进程秒退。

复制到桌面就正常。

### 实测结果（v1.0.0）

```
产物检查：LICENSE ✓  使用说明 ✓  模型 ✓
启动测试：
  ✓ 进程存活
  ✓ 窗口 vis=True（启动即显示）
  ✓ 供应商：deepseek / deepseek-chat
  ✓ 托盘图标 48px
  ✓ 语音模型预热 3074ms
```

---

## 给最终用户

把 zip 发过去，解压后双击 **「启动 ClassWhale.bat」**。

启动后面板直接出现在屏幕右下角上方。
点 × 收进托盘，点托盘鲸鱼图标重新显示。

### 常见问题

| 现象 | 原因 |
|---|---|
| 双击没反应 | 已有实例在运行，点托盘图标 |
| 提示"已经在运行" | 同上 |
| 麦克风打不开 | Windows 设置 → 隐私 → 麦克风 |
| 杀软报警 | 未签名 Electron 程序，属误报 |

---

## 体积明细

| 部分 | 大小 |
|---|---|
| Electron 运行时 | ~280 MB |
| 应用代码 | 7.6 MB |
| sherpa-onnx 原生模块 | 22.4 MB |
| 语音模型 | 217 MB |
| **总计（目录）** | **556.5 MB** |
| **zip** | **354 MB** |

不带模型（`--no-model`）时约 339 MB / zip 155 MB。

---

## 版本信息

| | |
|---|---|
| 版本 | 1.0.0 |
| 作者 | WalesLiao |
| 许可 | MIT |

---

## 上游限流（HTTP 429）

WorkBuddy 免费额度用完时会返回 429 / code 6004：

```json
{"code":6004,"msg":"usage exceeds frequency limit",
 "resetAt":1797234688}
```

原来直接把这段 JSON 丢给用户看，没什么用。

**现在解析 `resetAt` 并格式化**：

```
WorkBuddy 免费额度用完了（HTTP 429）。
额度会在 2026-12-14 15:51 恢复。

现在可以：
  1. 在设置里换个模型（点「拉取可用模型」看还有哪些能用）
  2. 或切到「API Key 模式」，用自己 DeepSeek / 通义的 Key
```

`resetAt` 是秒级时间戳，`new Date(resetAt * 1000)` 转本地时间。


---
