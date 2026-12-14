# 附件与文档

## 拖入文件

把文件从资源管理器拖进面板，松手就开始读。

- 拖拽时显示虚线高亮「松手，让我读这个文件」
- 图片（png/jpg/webp/gif/bmp）→ 作为图片附件发给模型
- 文档（txt/md/docx/xlsx/pptx/code）→ 提取文本附在提问里

---

## 多附件支持

**一次可以拖多个文件**，全部会附加到同一条提问里。

### 之前的 bug

`state.pending` 是**单个对象**而不是数组：

```js
// ❌ 旧代码：每次附加都覆盖前一个
state.pending = { kind: 'doc', path, name, text };
```

所以拖两个文件时，第二个会覆盖第一个——
表现为「发两个只读一个」。

### 修法

改成数组，并在附加时去重：

```js
if (!Array.isArray(state.pending)) state.pending = [];

// 同一个文件拖两次只留一份
if (state.pending.some((a) => a.path === filePath)) {
  add('system', `${name} 已经加过了`);
  return;
}

state.pending.push({ kind: 'doc', path, name, text, chars });
```

### 发送时组装

```js
const docs = attachments.filter((a) => a.kind === 'doc');
const images = attachments.filter((a) => a.kind === 'image');

// 所有文档文本依次拼接
for (const doc of docs) {
  text += `\n\n--- 文档：${doc.name} ---\n${doc.text.slice(0, 8000)}`;
}

// 图片路径数组传给主进程
const imagePaths = images.map((a) => a.path);
```

主进程逐个转 base64 塞进多模态 `content` 数组：

```js
const parts = [{ type: 'text', text }];
for (const imgPath of imagePaths) {
  parts.push({ type: 'image_url', image_url: { url: `data:image/${mime};base64,${b64}` } });
}
```

### 实测

拖入两个文档：

```
state.pending: [
  { kind: 'doc', name: 'cw-multi-a.txt', text: '文档A：今天天气晴，气温20度。' },
  { kind: 'doc', name: 'cw-multi-b.txt', text: '文档B：明天有雨，记得带伞。' }
]

模型回答：
"文档A：今天天气晴，气温20度。
 文档B：明天有雨，提醒记得带伞。"
```

两个文档都读到了。

---

## 支持的文件类型

| 类型 | 扩展名 | 说明 |
|---|---|---|
| 纯文本 | txt / md / json / 代码 | 自动识别 UTF-8 / GBK |
| Office | docx / xlsx / pptx | 调 Python 解析 |
| PDF | pdf | 只返回基本信息，正文提取未实现 |
| 图片 | png / jpg / jpeg / webp / gif / bmp | 走多模态 |

不支持 `.doc` / `.xls` 旧格式，不支持扫描版 PDF（需要 OCR）。

---

## 中文编码识别

中文 Windows 的 txt 经常是 **GBK**，按 UTF-8 读会全乱码。

`decodeTextBuffer()` 顺序：

```
BOM → UTF-8 严格解码 → GBK → latin1 兜底
```

---

## Office 文档

不需要手动配环境变量——`findPython()` 会自动探测：

1. `CLASSWHALE_PYTHON`（用户显式指定）
2. DSH 自带的 Python（已知装齐 python-docx / openpyxl / python-pptx）
3. PATH 里的 python

实测读 PPT：

```
[pc] 找到可用 Python（docx=true xlsx=true pptx=true）
ok: true  kind: pptx  chars: 5866
```
