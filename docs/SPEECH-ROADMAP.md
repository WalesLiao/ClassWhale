# 语音识别技术路线

> 目标：老师说一句话，鲸鱼娘听懂并回答。
> **不做语音播报**（输出只显示字幕），所以不需要 TTS，也不需要回声消除。

---

## 结论先行

**走 `sherpa-onnx-node` + SenseVoice 本地离线识别。**

理由：

| 方案 | 延迟 | 隐私 | 成本 | 结论 |
|---|---|---|---|---|
| **sherpa-onnx + SenseVoice（本地）** | 中 | 全本地 | 免费 | ✅ **推荐** |
| 云端实时 ASR（讯飞/阿里） | 最低 | 音频出网 | 按量付费 | 备选，网络好时更准 |
| Whisper（本地） | 高 | 全本地 | 免费 | 太慢，不适合实时 |
| Web Speech API（浏览器） | 低 | 走微软/谷歌 | 免费 | ❌ Electron 里不可靠 |

---

## 为什么是 sherpa-onnx

### 1. 这台机器上已经有运行时了

```
C:\Users\seewo\AppData\Local\Programs\DeepSeek Harness\resources\app.asar.unpacked\
  dsh\node_modules\sherpa-onnx-win-x64\
    sherpa-onnx.node          ← Node 原生模块
    sherpa-onnx-c-api.dll
    sherpa-onnx-cxx-api.dll
```

DSH 的语音输入插件（`dsh-experimental-speech-to-text-sensevoice`）就是用它。
**不需要额外装 ONNX Runtime，不需要编译器。**

### 2. npm 上也有现成的

```
sherpa-onnx-node  v2.0.4
sherpa-onnx       v2.0.4
```

走 npmmirror 能装，不依赖 GitHub。

### 3. 模型体积可接受

| 模型 | 大小 | 中文效果 | 速度 |
|---|---|---|---|
| **SenseVoiceSmall int8** | ~239 MB | 好 | 快（CPU 可实时） |
| SenseVoiceSmall fp32 | ~938 MB | 略好 | 中 |
| Paraformer 流式 | ~300 MB | 好，**支持流式** | 快 |

---

## 架构

```
┌─────────────────────────────────────────────────────┐
│  主进程（Electron）                                  │
│                                                     │
│  ┌──────────────┐    PCM 16k    ┌────────────────┐  │
│  │ 麦克风采集    │ ────────────▶ │ VAD 分段        │  │
│  │ (WebAudio)   │               │ (Silero VAD)   │  │
│  └──────────────┘               └────────┬───────┘  │
│                                          │ 一段语音  │
│                                          ▼          │
│                                 ┌────────────────┐  │
│                                 │ sherpa-onnx    │  │
│                                 │ SenseVoice     │  │
│                                 │ （独立 worker） │  │
│                                 └────────┬───────┘  │
│                                          │ 文字      │
│                                          ▼          │
│                                 ┌────────────────┐  │
│                                 │ 已有对话链路    │  │
│                                 │ DeepSeek/WorkB │  │
│                                 └────────────────┘  │
└─────────────────────────────────────────────────────┘
```

---

## 三个关键技术点

### 1. 麦克风采集

Electron 里用 `navigator.mediaDevices.getUserMedia` + `AudioContext`：

```js
const stream = await navigator.mediaDevices.getUserMedia({
  audio: {
    channelCount: 1,
    sampleRate: 16000,      // sherpa 要求 16k
    echoCancellation: false, // 我们不做播报，不需要
    noiseSuppression: true,  // 教室噪声大，开
    autoGainControl: true,
  },
});
```

**坑**：`sampleRate: 16000` 不一定生效，浏览器常给 44.1k/48k。
必须自己做重采样（`AudioContext({ sampleRate: 16000 })` 或手动降采样）。

### 2. VAD 分段（决定体验好坏）

不能等用户说完一整段才识别——那样延迟 3-5 秒。

**正确做法**：VAD 检测到「一句话结束」（静音 600-800ms）就切一段送去识别。

```js
// Silero VAD，sherpa-onnx 自带
const vad = new sherpa.Vad({
  model: 'silero_vad.onnx',
  threshold: 0.5,
  minSilenceDuration: 0.7,   // 700ms 静音算说完
  minSpeechDuration: 0.25,   // 太短的忽略
});
```

**参数调优建议**（课堂场景）：

| 参数 | 值 | 理由 |
|---|---|---|
| `minSilenceDuration` | 0.7s | 太短会把「嗯…」切成两段，太长每句都慢半拍 |
| `minSpeechDuration` | 0.25s | 过滤咳嗽、翻书声 |
| `threshold` | 0.5 | 教室噪声大，太高会漏字 |

### 3. 识别进程隔离

**不要在主进程里跑推理**——SenseVoice 跑起来会占满 CPU，UI 会卡死。

正确做法：**独立 worker 进程**

```js
// worker.js
const sherpa = require('sherpa-onnx-node');
const recognizer = new sherpa.OfflineRecognizer({
  model: 'sensevoice-small-int8.onnx',
  tokens: 'tokens.txt',
  numThreads: 2,          // 别用满，留 CPU 给 UI
  provider: 'cpu',
});

process.on('message', ({ pcm }) => {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples: pcm });
  recognizer.decode(stream);
  process.send({ text: recognizer.getResult(stream).text });
});
```

主进程通过 `child_process.fork` 管理，空闲 30 秒后退出释放内存。

---

## 关键难点与对策

### 难点 1：教室远场识别率（最大风险）

老师站在 3-10 米外说话，混响大、有风扇噪音、还有学生答问。

**对策，按性价比排序**：

1. **用指向性麦克风或领夹麦** —— 硬件解决比算法解决便宜十倍
2. **热词表** —— 把学科词灌进去（见下）
3. **DeepSeek 纠错后处理** —— 识别完让模型修同音字
4. **噪声抑制** —— `noiseSuppression: true` 已开

### 难点 2：学科专有名词

「抛物线」「电动势」「文言文虚词」这类词通用 ASR 常错。

**对策**：

- SenseVoice 支持 `hotwords`（部分版本）
- 更通用的做法：**用 DeepSeek 做后处理纠错**

```js
const corrected = await llm.streamChat({
  messages: [{
    role: 'system',
    content: '你是语音识别纠错器。只修正同音字和学科术语，不要改变原意，不要添加内容。直接输出修正后的文本。',
  }, {
    role: 'user',
    content: `学科：物理\n原文：${asrText}`,
  }],
});
```

成本极低（几十 token），效果明显。

### 难点 3：延迟

预算（目标 < 2 秒到首字）：

| 环节 | 目标 |
|---|---|
| VAD 尾部静音判定 | 600-800ms |
| SenseVoice 识别 | 200-500ms（CPU int8） |
| LLM 首 token | 300-800ms |
| **合计** | **1.1-2.1s** |

**优化点**：
- 模型用 int8（快 3 倍，精度损失很小）
- `numThreads: 2` 而不是 4（避免抢 UI 的 CPU）
- 预热：启动时加载一次模型，别等第一次说话才加载

### 难点 4：模型分发

239 MB 的模型不能塞进 git。

**对策**（照抄 dsh-pet 的做法）：

```js
// tools/fetch-model.js
// 从 HuggingFace 或 HF-Mirror 下载，校验 SHA-256，存到 %APPDATA%\ClassWhale\models\
```

镜像：`https://hf-mirror.com`（国内可用）

---

## 实施步骤

### 阶段 1：验证可行性（1 天）

**不做 UI**，先写一个命令行脚本：

```js
// tools/test-asr.js
// 读一个 wav 文件 → 输出识别文字 + 耗时
```

验收标准：
- 一段 10 秒的课堂录音，识别率 > 85%
- CPU 推理时间 < 3 秒（10 秒音频）

**这一步如果不过，后面都别做。**

### 阶段 2：接入面板（2-3 天）

- 面板加一个麦克风按钮（按住说话）
- 录音 → 16k PCM → worker 识别 → 填入输入框
- **先做「按住说话」，不做 VAD**

为什么：按住说话的边界明确，不会切错；
VAD 是体验优化，等基础链路稳了再加。

### 阶段 3：VAD 免提（2-3 天）

- 加 VAD 常驻监听
- 说话自动切段识别
- 加「正在听」的视觉反馈（波形 + 状态点）

### 阶段 4：调优（1 周）

- 真实课堂录音测准确率
- 调 VAD 参数
- 加热词 / 纠错
- 断网降级

---

## 如果 sherpa-onnx 走不通

**备选：云端实时 ASR**

| 服务 | 流式 | 中文 | 价格 |
|---|---|---|---|
| 讯飞实时语音转写 | ✅ | 很好 | 有免费额度 |
| 阿里云智能语音 | ✅ | 好 | 按量 |
| 腾讯云实时语音 | ✅ | 好 | 按量 |

优点：延迟最低、准确率最高、不用管模型分发。
缺点：音频出网（教室场景有隐私顾虑）、要联网。

**建议**：做成可切换的 provider，本地兜底、云端增强。
这和现有的 LLM provider 抽象是同一套思路。

---

## 现在就能做的验证

先确认这台机器上 sherpa-onnx 能跑：

```bat
cd ClassWhale
node tools\test-asr.js
```

如果 `sherpa-onnx-win-x64` 的 DLL 能被加载，
这条路就是通的，剩下的只是工程活。

---

## 不建议的方案

| 方案 | 为什么不行 |
|---|---|
| **Web Speech API** | Electron 里依赖 Google/微软在线服务，国内不可用，且无法控制 |
| **Whisper 本地** | 精度好但太慢，10 秒音频要 10-20 秒推理，没法实时 |
| **浏览器 `SpeechRecognition`** | 同上，且 Chromium 已移除离线支持 |
| **自己训练模型** | 完全不必要，SenseVoice 中文已经很好了 |

---

## 一句话总结

**用 sherpa-onnx + SenseVoice 本地跑，VAD 切段，DeepSeek 纠错。
先在命令行验证识别率和延迟，再接入面板，最后加 VAD 免提。**
