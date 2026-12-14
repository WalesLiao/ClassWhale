# Electron 启动失败排查记录

> 最后更新：2026-12-11
> **结论：问题已解决。根因是 `ELECTRON_RUN_AS_NODE=1` 环境变量残留。**

---

## TL;DR

```bat
set "ELECTRON_RUN_AS_NODE="
"%USERPROFILE%\.dsh\electron\electron.exe" . --no-sandbox
```

两条缺一不可：

1. **必须清掉 `ELECTRON_RUN_AS_NODE`**（否则 electron.exe 以纯 Node 模式运行）
2. **必须加 `--no-sandbox`**（否则 Chromium 初始化崩溃）

---

## 症状

双击 `start.bat`，什么都没发生：没有窗口、cmd 没报错、没有日志文件。

第一次报错是：

```
Error: EPERM: operation not permitted, open
'C:\Users\seewo\AppData\Roaming\classwhale\logs\startup.log'
```

---

## 根因

### 主因：`ELECTRON_RUN_AS_NODE=1` 残留在环境里

这是我在更早的时候，为了从 WorkBuddy 桌面 App 读取加密凭据时设置的
（`dsh-workbuddy-bridge` 就是这么干的 —— 它需要 `ELECTRON_RUN_AS_NODE=1`
来运行 WorkBuddy 自己的二进制读取 at-rest 密钥）。

这个变量一旦留在 shell 环境里，之后所有 `electron.exe` 调用都会**退化**：

| | 正常 | 被污染 |
|---|---|---|
| `electron.exe --version` | `v45.5.0` | `v24.22.3`（Node 版本） |
| `process.type` | `'browser'` | `undefined` |
| `require('electron')` | 拿到 Electron 模块 | `Cannot find module 'electron'` |
| 窗口 | 正常创建 | 永远不出现 |

**「没报错」是因为它压根没崩** —— 它作为普通 Node 脚本跑完了，只是什么都没做。

### 次因：`--no-sandbox` 必需

这台机器上不加这个参数，Chromium 初始化会以 `0x80000003` / `0xC0000005` 崩溃。

### 次次因：日志写入 EPERM

上一次崩溃的进程还占着 `startup.log` 的句柄，用 `writeFileSync` 截断会失败。
改成每次启动独立文件名（带时间戳）+ `appendFileSync`。

---

## 排查过程中走过的弯路

这些都**不是**原因，但当时看起来都很像：

| 假设 | 为什么看起来像 | 实际情况 |
|---|---|---|
| 火绒 HIPS 拦截 | 日志里有 `HipsDaemon` 在跑 | 有关但非主因，见下 |
| 文件损坏 | SHA-256 校验 | 校验通过 |
| 缺 DLL | — | 六个关键 DLL 全在 |
| Electron 版本不兼容 | 33/38/45.7 全崩 | 45.5.0 就能跑 |
| 显卡驱动 | 所有 GPU 开关都崩 | 无关 |
| 启动方式 | cmd/Start-Process/explorer 全崩 | 无关 |
| 中文路径 | — | `C:\Users\seewo` 全 ASCII |
| `app.getPath()` 在 ready 前调用 | 确实会崩 | **真问题，已修** |

关于火绒：它确实在保护系统，但**不是**拦住了 Electron。
真正的拦截效果来自 `ELECTRON_RUN_AS_NODE` 让进程压根没进入 Chromium。

---

## 排查方法论（下次可以照做）

### 1. 让错误可见

Electron 是 GUI 子系统程序，`console.log` 不出现在 cmd 里。
必须：

- 写文件日志（同步 `appendFileSync`，进程猝死时内容已落盘）
- `dialog.showErrorBox` 弹原生错误框
- 回收退出码（不要用 `start ""`，它会把失败藏起来）

### 2. 分阶段验证

用最小应用逐级试探，每级单独写盘：

```js
w('STEP1 js started');       // 脚本被调用了？
const { app } = require('electron');
w('STEP2 app=' + typeof app); // 拿到 app 对象了？
app.on('ready', () => {
  w('STEP3 ready');           // 消息循环活了？
  new BrowserWindow(...);
  w('STEP4 window ok');       // 窗口能建？
});
```

哪一级断了，问题就在那一级。

### 3. 对照实验

同一个脚本，换不同二进制跑。差异出现的位置就是线索。

### 4. 先查环境变量

**这次浪费了最多时间的地方。** 任何「Electron 行为异常」的排查，
第一步应该是：

```powershell
Get-ChildItem env: | Where-Object { $_.Name -match 'ELECTRON|NODE_OPTIONS' }
```

---

## 最终可用的配置

### 二进制

按 dsh-pet 的方式独立下载，不放 `node_modules`：

```bat
node tools\fetch-electron.js 45.5.0
```

装到 `%USERPROFILE%\.dsh\electron\electron.exe`，从 npmmirror 下载并校验 SHA-256。

### 启动

```bat
set "ELECTRON_RUN_AS_NODE="
"%USERPROFILE%\.dsh\electron\electron.exe" . --no-sandbox
```

### 验证结果

```
[INFO] app ready
[INFO] 启动步骤：读取配置
[INFO] 当前供应商：mock / mock
[INFO] 完成：读取配置
[INFO] 启动步骤：注册 IPC
[INFO] 完成：注册 IPC
[INFO] 启动步骤：创建窗口
[INFO] 完成：创建窗口
[INFO] 启动步骤：创建托盘
[INFO] 托盘已创建
[INFO] 启动步骤：注册快捷键
[INFO] 完成：注册快捷键
[INFO] 启动步骤：监听显示器变化
[INFO] 完成：监听显示器变化
[INFO] 启动完成
```

窗口用 Win32 API 确认：

```
ClassWhale 面板  vis=True  300x300 @ (954,178)
ClassWhale 桌宠  vis=True  320x180 @ (944,484)
```

---

## 顺带修掉的真 bug

**`app.getPath()` 在 `whenReady` 之前调用会让进程直接崩**
（`0xFFFF7003`，原生 fail-fast，`try/catch` 接不住）。

原先 `log.js` 和 `store.js` 都是这么取路径的，所以启动必崩。
现在两者都改成只用 `process.env.APPDATA`，不碰任何 Electron API。

**规则：`app` / `screen` / `BrowserWindow` 的调用必须在 `whenReady` 之后。**

---

## 托盘图标的坑

`nativeImage.createFromDataURL()` 对内联 PNG 有时解出空图，
`new Tray(emptyImage)` 会抛异常。改用真实 PNG 文件：

```js
let image = nativeImage.createFromPath(join(__dirname, '..', 'assets', 'tray.png'));
if (image.isEmpty()) image = nativeImage.createFromDataURL(FALLBACK_ICON);
```

图标用 `tools/gen-tray-icon.js` 生成（24×24 RGBA，342 字节）。
