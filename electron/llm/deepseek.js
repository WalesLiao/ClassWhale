'use strict';
/**
 * DeepSeek 官方 API（OpenAI 兼容）。
 * 也支持任何 OpenAI 兼容端点：改 baseURL 即可（通义、豆包、本地 Ollama 等）。
 */

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';

/**
 * 流式对话。
 * @param {object} options
 * @param {string} options.apiKey
 * @param {string} [options.baseUrl]
 * @param {string} [options.model]
 * @param {Array} options.messages
 * @param {(text:string)=>void} options.onDelta
 * @param {AbortSignal} [options.signal]
 */
async function streamChat({ apiKey, baseUrl, model, messages, onDelta, signal, temperature }) {
  if (!apiKey) throw new Error('还没有填 DeepSeek API Key，请到设置里填写。');

  const endpoint = `${(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || DEFAULT_MODEL,
      messages,
      stream: true,
      ...(temperature === undefined ? {} : { temperature }),
    }),
    signal,
  });

  if (!response.ok) {
    const text = (await response.text()).slice(0, 600);
    throw new Error(explainError(response.status, text));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '' || payload === '[DONE]') continue;
      let frame;
      try {
        frame = JSON.parse(payload);
      } catch {
        continue;
      }
      const text = frame?.choices?.[0]?.delta?.content;
      if (typeof text === 'string' && text !== '') {
        full += text;
        onDelta(text);
      }
    }
  }

  return full;
}

function explainError(status, text) {
  if (status === 401) return `DeepSeek API Key 无效（HTTP 401）。请检查 Key 是否填对。`;
  if (status === 402) {
    return (
      `DeepSeek 账户余额不足（HTTP 402）。\n` +
      `请到 https://platform.deepseek.com 充值，或改用 WorkBuddy 账号。`
    );
  }
  if (status === 429) return `请求太频繁（HTTP 429），稍等一下再试。`;
  return `DeepSeek 请求失败（HTTP ${status}）：${text.slice(0, 400)}`;
}

/** 列模型；DeepSeek 有 /models 接口。 */
async function listModels({ apiKey, baseUrl }) {
  if (!apiKey) throw new Error('还没有填 DeepSeek API Key。');
  const endpoint = `${(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}/models`;
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok) throw new Error(`拉取模型列表失败（HTTP ${response.status}）`);
  const payload = await response.json();
  return (payload.data || []).map((m) => ({ id: m.id, name: m.id, credits: '', free: false }));
}

module.exports = { streamChat, listModels, DEFAULT_BASE_URL, DEFAULT_MODEL };
