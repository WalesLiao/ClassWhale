# ClassWhale

> 作者：WalesLiao ｜ 版本：1.0.0 ｜ 许可：[MIT](LICENSE)

坐在老师电脑边上的课堂 AI 助手。右下角常驻 ClassWhale，点一下弹出小组件面板。

**动画素材与技术路线来自 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT）**。

---

## 快速开始

### 开发者

```bat
:: 1. 装依赖（只需 electron）
npm install

:: 2. 拉取语音识别运行时（22MB，不在仓库里）
node tools\fetch-sherpa.js

:: 3. 下载语音模型（217MB，不在仓库里）
node tools\fetch-asr-model.js

:: 4. 运行
start.bat
```

### 直接使用

到 [Releases](https://github.com/WalesLiao/ClassWhale/releases) 下载
`ClassWhale-1.0.0-win32-x64.zip`，解压后双击「启动 ClassWhale.bat」。

语音模型和运行时都已打包在 zip 里，无需任何额外操作。

### 打包

```bat
node tools\pack.js
```

产物在 `dist/ClassWhale-1.0.0-win32-x64.zip`。

---

## 功能

| 功能 | 怎么用 |
|---|---|
| **语音对话**（默认） | 面板默认语音模式，按住「说话」→ 松开识别 |
| **键盘对话** | 点面板左侧切换按钮 → 输入 → Enter |
| **拖入文档** | 把文件拖进面板，自动读取（当前唯一的电脑操作） |
| **收进托盘** | 点面板 × → 桌宠和面板一起隐藏；点托盘图标恢复 |
| **清空对话** | 面板垃圾桶图标 → 只清界面，留档不动 |
| **全局快捷键** | `Ctrl+Alt+Space` 切换显示/隐藏 |

**已删除**：截屏、启动程序、打开文件、搜索文件、模型操作标记。

---

## 模型

四个供应商，在设置或托盘菜单里切换：

| 供应商 | 说明 |
|---|---|
| API Key 模式 | 填任意 OpenAI 兼容接口的 Key（默认） |
| WorkBuddy 国内版 | 复用桌面 App 登录态 |
| WorkBuddy 国际版 | 复用桌面 App 登录态 |
| 离线演示 | mock，验证 UI 用 |

**注意**：配置文件在 `%APPDATA%\ClassWhale\config.json`。
首次运行默认是「API Key 模式」，需要填 Key 才能对话。
只想验证界面的话，在设置里选「离线演示」。

---

## 图标

托盘和 exe 图标都来自同一张鲸鱼图，生成为多尺寸：

```
tools/gen-tray-from-ico.py    ← 托盘图标（16/24/32/48/64）
tools/gen-app-icon.py         ← exe 图标（含 256px）
```

16px 单独简化处理（去掉眼睛/喷水等细节），避免小尺寸糊成一团。
exe 图标通过 Win32 资源 API 注入（`tools/set-exe-icon.py`）。

---

## 实测数据

| 项目 | 结果 |
|---|---|
| 语音识别 | 5.17 秒音频一字不差，预热后 382ms，实时率 13x ✓ |
| 启动预热 | 后台加载模型 3.8 秒，首次识别不再卡 ✓ |
| PPT 读取 | 5866 字，内容正确 ✓ |
| 显隐切换 | 桌宠+面板一起显示/隐藏 ✓ |
| 多轮对话 | 「我教八年级」→「我教几年级？」→「八年级」 ✓ |

---

## ⚠️ 环境事实

### 必须清掉 `ELECTRON_RUN_AS_NODE`

```
正常：electron.exe --version → v45.5.0
被污染：→ v24.22.3（Node 版本），窗口永远不出现
```

`start.bat` 已处理。

### 必须加 `--no-sandbox`

不加会在 Chromium 初始化时崩溃（`0xC0000005`）。`start.bat` 已处理。

---

## 文档

| 文档 | 内容 |
|---|---|
| [WINDOW.md](docs/WINDOW.md) | 窗口形态、显隐、图标、踩过的坑 |
| [PC-TOOLS.md](docs/PC-TOOLS.md) | 文档读取（当前唯一操作能力） |
| [SPEECH.md](docs/SPEECH.md) | 语音识别、模型下载、sherpa API 坑 |
| [CONTEXT.md](docs/CONTEXT.md) | 初始提示词、上下文管理、自动压缩 |
| [LOGGING.md](docs/LOGGING.md) | 日志、历史留档、图标清晰化 |
| [ELECTRON-CRASH.md](docs/ELECTRON-CRASH.md) | Electron 启动问题完整排查 |
| [PACKAGING.md](docs/PACKAGING.md) | 打包分发、跨设备问题修复 |

---

## 目录

```
ClassWhale/
├─ electron/
│  ├─ main.js              主进程 + IPC
│  ├─ asr.js               语音识别（sherpa / Windows 双引擎）
│  ├─ tools/pc.js          文档、程序操作
│  ├─ llm/                 DeepSeek / WorkBuddy 国内国际
│  └─ whale-window.js      窗口、拖动、贴边
├─ renderer/
│  ├─ pet.*                桌宠
│  ├─ panel.*              面板 + 语音/键盘输入
│  ├─ hitmask.js           像素级命中盒
│  └─ settings.*           设置
├─ tools/                  下载器 + 测试工具
└─ start.bat
```

---

## 踩过的关键坑

1. **`ELECTRON_RUN_AS_NODE` 污染** — 导致 Electron 退化成 Node，无窗口无报错
2. **`const whale = window.whale` 重复声明** — 整个脚本 SyntaxError 不执行
3. **麦克风打不开** — Electron 默认拒绝权限；另有元素 id 写错被 catch 吞掉
4. **启动后自己收起** — `window-all-closed` 触发时机不可靠，改成空实现
5. **预热阻塞启动** — 模型加载同步阻塞主线程，延后到 3 秒
6. **中文路径乱码** — PowerShell 输出强制 UTF-8 + buffer 解码
7. **PPT 读取要 Python** — 自动探测 DSH 自带的 Python，无需手动设环境变量
8. **sherpa API 签名** — `acceptWaveformOffline(stream, { samples, sampleRate })`
9. **HF-Mirror 相对重定向** — 用 `new URL(location, 当前url)` 解析

---

## 已知限制

- 语音按住说话，无 VAD 免提、无流式
- PDF 正文提取未实现
- WorkBuddy 走桌面 App 私有接口，App 升级可能失效

---

## 致谢

本项目使用了以下开源项目，完整许可声明见 [LICENSE](LICENSE)。

| 项目 | 用途 | 许可 |
|---|---|---|
| [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) | 角色动画素材、桌面窗口技术方案 | MIT |
| [dsh-workbuddy-bridge](https://github.com/dsh-plugin-lab/dsh-workbuddy-bridge) | WorkBuddy 协议参考 | MIT |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | 本地语音识别运行时 | Apache 2.0 |
| [Paraformer](https://www.modelscope.cn/models/damo/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-pytorch) | 中文语音识别模型 | Apache 2.0 |
| [Lucide](https://lucide.dev) | 界面图标 | ISC |
| [Electron](https://www.electronjs.org) | 应用运行时 | MIT |

感谢以上项目的作者和贡献者。











