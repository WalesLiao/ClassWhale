# 窗口与交互

**最终形态：桌宠和面板同时显示/隐藏，关闭即收进托盘。**

---

## 设计

```
启动
  ↓
┌─────────────────────────┐
│  面板（300×320）         │  ← 角色上方
│  ┌───────────────────┐  │
│  │ 对话区             │  │
│  │ [麦克风] 按住 说话  │  │
│  └───────────────────┘  │
└─────────────────────────┘
        ↕ 8px 间隙
   🐋 角色（130×160）
        屏幕右下角
```

**两个窗口是一体的：**

- 启动 → **默认隐藏在托盘**（可在设置里改成直接显示）
- 点 × → 两个都收进托盘
- **点托盘图标 → 两个都回来**
- 右键托盘 → 菜单
- `Ctrl+Alt+Space` → 切换显示/隐藏

---

## 启动显隐

配置项 `config.ui.startHidden`：

| 值 | 行为 |
|---|---|
| `true`（默认） | 启动藏在托盘，只留托盘图标 |
| `false` | 启动直接显示面板 |

在**设置 → 外观 → 启动时隐藏到托盘**里切换。

### 为什么默认隐藏

桌宠类应用的常规做法——不打扰用户，需要时点托盘图标叫出来。

### 怎么避免「双击没反应」的误解

之前踩过坑：默认隐藏，但用户不知道去托盘找，以为程序坏了。

现在做了三件事：

1. **托盘图标一定创建**（失败会记日志）
2. **tooltip 写明用途**：`ClassWhale — 点一下打开面板`
3. **设置里可以关掉隐藏**，不喜欢的话自己改

启动日志也会明确记录：

```
[INFO] 启动完成：已收进托盘，点托盘图标显示
```

没有尾巴形态、没有闲置自动隐藏、没有拖动。

---

## 气泡在角色左侧

角色在屏幕右下角，气泡如果居中或放上方会挡住脸。

所以窗口布局是 **[气泡区 172px][角色区]**：

```
┌──────────────┬────────────┐
│              │            │
│  点我一下试试  │   🐋       │
│              │            │
└──────────────┴────────────┘
  气泡区 172px    角色区 130px
```

`pet.js` 里：

```js
const BUBBLE_SPACE = 172;

// 窗口宽度 = 角色宽 + 气泡区
const totalW = boxW + BUBBLE_SPACE;

// 视频向右偏移，让角色落在窗口右半部分
const shiftX = boxX - BUBBLE_SPACE;
el.video.style.transform = `translate(${-shiftX}px, ${-boxY}px)`;

window.whale.reportFitted(totalW, boxH);
```

实测日志：`角色尺寸: 302x160`（130 角色 + 172 气泡区）。

**为什么不能让气泡溢出窗口**：`body` 有 `overflow: hidden`，
溢出部分会被裁掉。所以只能把窗口本身加宽。

---

## 动画素材

20 个 VP9-alpha WebM，在 `assets/webm/`。

按用途分组（`pet.js` 的 `CLIPS`）：

| 组 | 用途 | 数量 |
|---|---|---|
| `idle` | 待机轮换 | 4 |
| `click` | 点击回应 | 4 |
| `think` | 思考 | 2 |
| `talk` | 说话 | 1 |

已删除（用户要求）：
- `工作状态-忙碌点按`（敲击键盘）
- `点击回应-开心跃动`（开心跳跃）

---

## 图标

用内联 SVG，不用 emoji。

**原因**：emoji 在不同系统/字体下渲染差异很大，
课堂设备上经常显示成方块或彩色卡通图，不符合"经典录音图标"的观感。

来源：**[Lucide](https://lucide.dev/)（ISC 许可）**，可自由使用。

| 模式 | 图标 |
|---|---|
| 语音 | 麦克风（话筒 + 弧形底架 + 支柱） |
| 键盘 | 键盘（圆角矩形 + 按键点 + 空格条） |

### SVG 在 Chromium 里的坑

**问题**：两个 SVG 常驻 DOM，切到键盘模式时显示的仍是麦克风。

试过但**无效**的做法：

| 做法 | 结果 |
|---|---|
| `svg.hidden = true` | 不生效 |
| CSS `svg[hidden] { display: none }` | 不生效 |
| 两者都加 | 仍然不生效 |

**原因**：按钮是 `display: grid` + `place-items: center`，
两个 SVG 各占一个网格单元，`hidden` 属性的 `display:none`
被 grid 布局覆盖掉了。

**有效的做法**：

```css
.mode-btn {
  position: relative;
}

/* 绝对定位叠放，互不干扰 */
.mode-btn svg {
  position: absolute;
  inset: 0;
  margin: auto;
  display: block;
}

/* 用 class 控制显隐，不用 hidden 属性 */
.mode-btn svg.is-hidden {
  display: none !important;
}
```

```js
micIcon.classList.toggle('is-hidden', !isVoice);
kbIcon.classList.toggle('is-hidden', isVoice);
```

**教训**：`hidden` 属性只有 `display:none !important` 级别的优先级才可靠；
组件类里写了 `display: grid/flex` 的地方，`hidden` 必然失效。

---

## 另一个 hidden 失效的例子

`.send` 按钮写了 `hidden` 属性却仍然显示：

```css
.send {
  display: grid;   /* ← 覆盖了 hidden 的 display:none */
}
```

**修复**：加一条全局兜底。

```css
[hidden] {
  display: none !important;
}
```

这条规则放在 panel.css 末尾，对所有组件生效。

---

## 踩过的坑

### 1. 托盘点击没反应

`tray.on('click', () => whale?.togglePanel())` ——
`togglePanel` 在重构时被删掉了，`?.` 让错误静默吞掉，点托盘完全没反应。

**修复**：

```js
tray.on('click', () => {
  if (!whale) return;
  whale.toggleVisible();
  refreshTray();
});
```

**教训**：`?.` 会在方法不存在时静默失败，重构后要检查所有调用点。

### 2. 预热阻塞启动 6 秒

`asr.warmup()` 是**同步阻塞**的，会占满主线程加载 216MB 模型。

实测在 1.5 秒时预热，导致窗口显示被推迟：

```
[启动完成]
[开始预热]        ← 1.5 秒
[预热完成]        ← 6 秒后
[显示桌宠和面板]  ← 被推迟到这里
```

**修复**：延后到 3 秒，先让界面完全就绪。

```js
setTimeout(() => asr.warmup(), 3000);
```

### 3. 启动后自己收起

`window-all-closed` 触发时机不可靠，
页面加载、预览进程回收都可能触发它。实测启动 4 秒后自己收进了托盘。

**修复**：这个 handler 留空，只用来阻止 Electron 默认退出。

### 4. 窗口没加载完就 show

```js
this.pet = this.createPetWindow();
this.panel = this.createPanelWindow();
this.show();   // ❌ 页面还没 ready
```

表现是「启动后一闪就没了」。

**修复**：等两个 `did-finish-load`。

```js
const ready = Promise.all([
  this.waitLoaded(this.pet),
  this.waitLoaded(this.panel),
]);
ready.then(() => this.show());
```

`waitLoaded` 带 2 秒兜底，防止某个窗口加载失败导致永远不显示。

---

## 为什么砍掉了拖动

试了 5 轮都没能让用户真正拖动起来：

| 尝试 | 结果 |
|---|---|
| 绝对坐标 `dragPet({screenX, screenY})` | 窗口位置来回跳（坐标被窗口自己位移污染） |
| 位移增量 `dragPetBy(dx, dy)` | 用户仍然拖不动 |
| 主进程读光标 + 定时器跟随 | 我自己的测试能过，用户实际不行 |
| `movable: true` + `-webkit-app-region: drag` | 无边框窗口上不生效 |
| 面板显式 IPC 拖动 | 同上 |

**根本原因始终没找到**（可能是 Electron 版本/系统 DPI/窗口样式的组合问题）。

既然位置固定在右下角对用户完全够用，就不在这上面继续耗——
**删掉拖动，窗口位置由主进程固定管理。**

这是刻意取舍：功能简单可靠 > 功能多但坏。

---

## 显隐控制

### 托盘菜单

```js
{
  label: visible ? '隐藏 ClassWhale' : '显示 ClassWhale',
  click: () => { whale?.toggleVisible(); refreshTray(); }
}
```

菜单文案跟着状态变，用户一眼知道点了会怎样。

### 面板的 × 按钮

```js
el.btnClose.addEventListener('click', () => window.whale.hideWhale());
```

点 × 的语义是「收起来」，不是「关掉面板」——
所以整个收进托盘，桌宠也一起消失。

### 全局快捷键

`Ctrl+Alt+Space` 切换显示/隐藏。

---

## 曾经尝试过的方案（已废弃）

这些代码都在历史提交里，说明为什么不行：

| 方案 | 问题 |
|---|---|
| **穿透死锁** | `setIgnoreMouseEvents(true)` 后收不到 mousemove，永远切不回来 → 灰色矩形 |
| **窗口收缩到包围盒** | 逻辑对，但 `resizable: false` 时 Windows 忽略 `setBounds` 的尺寸部分 |
| **尾巴形态** | 需要改窗口高度，卡在同一个 `resizable` 限制上 |
| **闲置自动隐藏** | 依赖面板状态判断，容易和用户操作打架 |

**结论**：无边框 + 透明 + `resizable: false` 的 Electron 窗口，
在 Windows 上改尺寸很不可靠。避开这个坑，不改尺寸。

---

## 诊断工具

```bat
:: 看窗口尺寸和渲染端状态
node tools\check-pet.js 9444

:: 可视化命中区形状
node tools\test-hitmask.js 9444
```

`check-pet.js` 会输出：

```
=== 窗口 ===
140x160 @1050,520

=== 渲染端状态 ===
{"mood":"idle","fitted":true,"playing":true}
```


