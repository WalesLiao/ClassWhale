# 语音识别

**sherpa-onnx + Paraformer 本地离线识别**，自动降级到 Windows 系统识别。

---

## 实测数据

```
原句：物体保持原有运动状态不变的性质叫做惯性
识别：物体保持原有运动状态不变的性质叫做惯性    ← 一字不差

预热前首次识别：3590 ms
预热后首次识别：382 ms      ← 快 9 倍
后续识别：      279-396 ms
实时率：        13-18x（5.17 秒音频）
```

对比 Windows 自带识别（降级方案）错两处："固体"、"兴趣"，准确率约 85%。

---

## 首次延迟的根因与修复

**你观察到的现象**："启动后第一次延迟特别高、识别也不准，后面就好了"

**根因**：首次识别要把 216MB 模型读入内存 + 初始化 ONNX Runtime，
这部分开销约 3.2 秒，被算进了第一次识别里。

**修复**：启动后 3 秒在后台预热（不能更早——预热是同步阻塞的，会拖慢窗口显示）。

```js
// main.js 启动流程末尾
setTimeout(() => {
  const result = asr.warmup();
  // 预热结果写日志
}, 1500);
```

`asr.warmup()` 做的事：

```js
// 1. 加载识别器（最耗时）
const recognizer = getSherpaRecognizer();

// 2. 跑一次 1 秒静音推理，把计算图预热
const silence = new Float32Array(16000);
const stream = sherpaModule.createOfflineStream(recognizer);
sherpaModule.acceptWaveformOffline(stream, { samples: silence, sampleRate: 16000 });
sherpaModule.decodeOfflineStream(recognizer, stream);
```

实测日志：

```
[INFO] 开始预热语音模型...
[INFO] 语音模型预热完成（paraformer，3804ms）
```

用户第一次说话时模型已经是热状态。

---

## UI：微信式切换

```
默认（语音模式）—— 图标显示「点一下会切换到什么」：
┌─────────────────────────────────────┐
│ [键盘] │   按住 说话        │  ↑    │
└─────────────────────────────────────┘

点左侧按钮后（键盘模式）：
┌─────────────────────────────────────┐
│ [麦克风] │ 问点什么…       │  ↑    │
└─────────────────────────────────────┘
```

**图标语义**：显示的是「点一下会变成什么」，和微信一致。

- 语音模式 → 显示**键盘**图标
- 键盘模式 → 显示**麦克风**图标

**发送键两种模式都显示**：语音识别完会把文字填进输入框，
用户需要能直接发出去。

**识别后自动切到键盘模式**：语音模式下输入框是隐藏的，
不切模式用户看不到识别结果，会以为失败。

---

## 麦克风打不开：两个独立的原因

### 原因 1：Electron 默认拒绝权限

Electron 默认**拒绝所有 permission request**，包括 `getUserMedia` 的麦克风。
渲染端只会收到一个含糊的 `NotAllowedError`。

必须在 `app.whenReady` 里**创建窗口之前**装好处理器：

```js
function setupPermissions() {
  const ALLOWED = new Set([
    'media',        // 麦克风 / 摄像头
    'audioCapture', // 部分版本用这个名字
    'mediaKeySystem',
    'fullscreen',
  ]);

  const ses = require('electron').session.defaultSession;

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const ok = ALLOWED.has(permission);
    log.info(`权限请求：${permission} → ${ok ? '允许' : '拒绝'}`);
    callback(ok);
  });

  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED.has(permission));
}
```

### 原因 2：元素 id 写错，被 catch 吞掉（真正的原因）

权限修好后**依然报「麦克风打不开」**。真正的原因是：

```js
// ❌ toolVoice 这个按钮早就被删了
document.getElementById('toolVoice').classList.add('recording');
```

`getElementById` 返回 `null` → `.classList` 抛 `TypeError`
→ 被外层 `catch` 捕获 → 显示成「麦克风打不开」。

**录音其实是成功的**，只是改按钮样式时崩了，错误信息完全误导。

修复分两部分：

```js
// 1. 用正确的 id，并做空值检查
const btn = document.getElementById('btnVoice');
if (btn) btn.classList.add('recording');

// 2. 区分错误类型，别把所有异常都说成麦克风问题
const name = error?.name || '';
const isMicError = ['NotAllowedError', 'NotFoundError', 'NotReadableError',
                    'SecurityError', 'AbortError'].includes(name);

if (isMicError) {
  add('error', `麦克风打不开（${name}）：${error.message}`);
} else {
  add('error', `录音初始化失败：${error.message}`);
  console.error('[voice] 录音初始化异常', error);
}
```

### 教训

`try/catch` 里包住整个初始化流程时，**后面任何一行报错都会被误报成第一行的错误**。
要么缩小 try 范围，要么按 `error.name` 分类处理。

这类 bug 靠读代码很难发现，用 `tools/check-ids.js` 静态检查最有效：

```bat
node tools\check-ids.js
```

```
=== panel.js → panel.html ===
HTML 定义 10 个 id，JS 引用 10 个
  ✓ 全部 id 都存在

=== pet.js → pet.html ===
  ✓ 全部 id 都存在
```

### 端到端验证

用注入假麦克风的方式测完整链路（自动化无法真实说话）：

```
注入测试音频 → 按住 3 秒 → 松开
录音中: 35 块音频, 48kHz
结果: inputValue = "物体保持原有运动状态不变的"
      mode = keyboard      ← 自动切换，能看到识别结果
```

---

## 模型

```bat
node tools\fetch-asr-model.js --model paraformer
```

下载到 `~/.classwhale/models/`：

| 文件 | 大小 |
|---|---|
| model.int8.onnx | 216.8 MB |
| tokens.txt | 0.1 MB |

多源重试：HF-Mirror 优先，官方 HF 兜底。

---

## 关键技术点

### 1. sherpa-onnx API 签名

试了四次才确认：

```js
// ❌ Expect only 2 arguments. Given: 3
sherpa.acceptWaveformOffline(stream, 16000, samples);

// ❌ The argument object should have a field samples
sherpa.acceptWaveformOffline(stream, samples);

// ❌ 还缺 sampleRate
sherpa.acceptWaveformOffline(stream, { samples });

// ✅ 正确
sherpa.acceptWaveformOffline(stream, { samples, sampleRate: 16000 });
```

### 2. 原生模块路径

用 DSH 自带的，不需要自己装：

```
%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar.unpacked\
  dsh\node_modules\sherpa-onnx-win-x64\sherpa-onnx.node
```

**路径里是 `DeepSeek Harness` 不是 `the agent runtime`**——写错会静默降级到 Windows 引擎。

### 3. 中文乱码

Windows 引擎的 PowerShell 输出要强制 UTF-8：

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
```

Node 侧 `encoding: 'buffer'` 再 `toString('utf8')`。

### 4. 音频格式

统一 16kHz 单声道 Float32，范围 [-1, 1]。
WebAudio 采样通常是 44.1k/48k，`downsample()` 做线性重采样。

### 5. 录音用 pointer 事件

```js
btn.addEventListener('pointerdown', (e) => {
  btn.setPointerCapture?.(e.pointerId);
  startRecording();
});

btn.addEventListener('pointerup', (e) => {
  btn.releasePointerCapture?.(e.pointerId);
  stopRecording();
});
```

用 `pointerdown/pointerup` + `setPointerCapture` 而不是 mouse 事件：
即使松手时鼠标已经移出按钮，也能正确停止录音。

用 mouse 事件的话，快速拖动后松手可能落在按钮外，
`mouseup` 不触发，录音就一直继续（最长 30 秒超时才停）。

### 6. flex 子项宽度跳动

语音按钮和 textarea 都设 `flex: 1`，但切换时宽度会跳。

原因：flex 子项默认 `min-width: auto`，内容会把它们撑开。

```css
.text-input {
  flex: 1 1 0;
  min-width: 0;   /* ← 关键 */
  min-height: 32px;
  box-sizing: border-box;
}
```

`align-items` 也要用 `center` 而不是 `flex-end` ——
否则 textarea 一旦换行变高，32px 的语音按钮会浮在上面。

---

## 引擎自动选择

```js
asr.probe()
// {
//   sherpaRuntime: true,       // 找到原生模块
//   sherpaModel: true,         // 模型已下载
//   sherpaModelKind: 'paraformer',
//   windowsSpeech: true,       // 系统识别可用
//   engine: 'sherpa-onnx'      // 最终选择
// }
```

优先 sherpa；模型没下载好时自动降级。

---

## 测试工具

```bat
:: 完整链路（通过 CDP 调用渲染端 API）
node tools\test-asr-chain.js

:: 单个音频文件
node tools\test-asr.js <音频.wav>
```

---

## 已知限制

- **没有 VAD**：必须按住按钮，不做免提自动断句
- **没有流式**：整段说完才识别
- 模型 216.8 MB，首次下载要几分钟
- Paraformer 只支持中文；要中英日韩粤换成 `--model sensevoice`
- 教室远场识别率未实测（测试用 TTS 合成音频，无噪声）
