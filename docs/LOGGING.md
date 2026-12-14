# 日志与历史留档

两套独立的记录系统，都**只写不读**，用户界面上看不到。

## 保存位置

全部在 `%APPDATA%\ClassWhale\` 下，完整路径：

```
C:\Users\<用户名>\AppData\Roaming\ClassWhale\
├─ config.json              配置
├─ logs\                    诊断日志
│  ├─ app-2026-12-13T13-01-33.log      运行日志（每启动一次一个文件）
│  └─ startup-2026-12-13T13-01-33.log  启动守卫日志
└─ history\                 对话留档
   └─ chat-2026-12-13.jsonl            每行一条 JSON
```

快速打开这两个目录：

```bat
:: 日志
explorer %APPDATA%\ClassWhale\logs

:: 历史
explorer %APPDATA%\ClassWhale\history
```

设置页底部也显示配置文件路径，可以照着找。

### 为什么用 %APPDATA% 而不是程序目录

程序可能装在 `C:\Program Files\`（需要管理员权限才能写）。
`%APPDATA%` 是当前用户的目录，永远可写，卸载时也方便清理。

---

| | 日志（log） | 历史（history） |
|---|---|---|
| 内容 | 启动步骤、错误、诊断信息 | 每一轮对话的完整内容 |
| 格式 | `app-<时间>.log` 纯文本 | `chat-<日期>.jsonl` 每行一条 JSON |
| 用途 | 排查问题 | 留存对话记录 |

---

## 历史留档

### 为什么和日志分开

log 是诊断信息（启动步骤、错误），history 是业务内容（对话）。
混在一起会让日志难读，也无法单独导出对话。

### 存储格式

按天分文件，一行一条 JSON：

```
%APPDATA%\ClassWhale\history\chat-2026-12-13.jsonl
```

每行长这样：

```json
{"ts":"2026-12-13T03:45:05.149Z","role":"turn","conversationId":"test-1",
 "provider":"mock","model":"mock","user":"什么是惯性",
 "assistant":"物体保持运动状态不变的性质","ms":123}
```

**为什么用 JSONL 而不是一个大 JSON**：

- 追加写入，不需要读整个文件再写回
- 单行损坏不影响其它行
- 可以直接用记事本打开或用命令行 grep

### 记录哪些情况

| 类型 | 何时写 |
|---|---|
| `turn` | 正常问答结束（用户问 + 模型答 + 耗时） |
| `aborted` | 用户主动点停止 |
| `error` | 请求失败（含错误信息） |

### 界面上的「清空」

面板顶栏的垃圾桶图标（**点击即清空，不弹确认框**）：

```js
el.btnClear.addEventListener("click", async () => {
  await window.whale.reset(state.conversationId);
  el.log.innerHTML = `...欢迎态...`;
  state.pending = [];
});
```

**只做三件事**：清内存上下文、清界面消息、回到欢迎态。

**不做的事**：不碰磁盘上的 JSONL。

### 退出不删除

历史文件只追加，应用退出时不清理。
实测：

```
退出前: 3 条
退出后: 文件存在，3 条   ✓
重启后: 仍是 3 条        ✓
```

### 用户怎么查看

界面上没有查看入口（按要求「用户看不到」）。
但设置页有统计和「打开历史目录」按钮：

```js
ipcMain.handle('history:stats', () => historyStore.stats());
ipcMain.handle('history:open-dir', () => shell.openPath(historyStore.historyDir()));
```

`stats()` 返回：

```json
{"files":1,"turns":3,"bytes":515,"dir":"C:\\Users\\seewo\\AppData\\Roaming\\ClassWhale\\history"}
```

---

## 实测汇总

```
对话前历史:   1 条
发一条对话:   1 → 2 条              ✓ 已写入
界面渲染:     用户消息 + 助手回复     ✓ 正常
点清空:       界面 0 条，回到欢迎态   ✓
清空后留档:   2 → 2 条              ✓ 未删除
退出应用:     文件仍在，条数不变      ✓
重启后:       仍为 3 条，可继续追加   ✓
```

---

## 图标的清晰度问题

原图标 256×256，细节很丰富（渐变、水花、波浪、高光）。

**直接缩小会糊**——16×16 只有 256 个像素，装不下这些细节。

`tools/gen-tray-from-ico.py` 分尺寸用不同策略：

| 尺寸 | 策略 |
|---|---|
| 48 / 64 | 原图 LANCZOS 缩放，细节保留得下 |
| 32 | 原图 + UnsharpMask 锐化 + 提对比 |
| 16 / 24 | **不用原图**，用几何形状重画简化剪影 |

小尺寸的简化版：蓝色圆底 + 白色鲸鱼大椭圆身体 + 白色尾鳍三角 + 眼睛点。
只用大块色块，保证 16px 下能看出「一个蓝色的圆，里面有白色图案」。

另外所有尺寸都先**裁掉透明留白**（`img.getbbox()`），
让图形撑满画布——这是小图标清晰度最关键的一步。

```bat
python tools\gen-tray-from-ico.py <ico路径>
```

### 为什么之前一直显示旧图标

托盘加载代码原来这么写：

```js
// ❌ 错误：scaleFactor 表示「相对逻辑尺寸的倍数」
image.addRepresentation({ scaleFactor: size / 16, buffer: one.toPNG() });
```

这在 Windows 上不对。`scaleFactor` 是相对逻辑尺寸的倍数，
而 Windows 托盘要的是**物理像素**。

实测发现本机 DPI 是 **3x（300%）**，需要 48px。
但旧代码的算法让系统永远取到 16px 那档（最简化的版本），
所以看起来「还是原来那个」。

**正确做法**：直接按 DPI 算出需要的物理像素，选最接近的单图。

```js
const scale = screen.getPrimaryDisplay().scaleFactor || 1;
const targetPx = Math.round(16 * scale);          // 16 逻辑像素 × DPI

// 往上取最近的可用尺寸，宁可大一点被缩，也别用小图放大会糊
const candidates = [16, 24, 32, 48, 64].filter((s) => s >= targetPx);
const picked = candidates.length > 0 ? candidates[0] : 64;

tray = new Tray(nativeImage.createFromPath(`tray-${picked}.png`));
```

实测日志：

```
[INFO] 托盘图标：48px（DPI 3x，需要 48px）
```

