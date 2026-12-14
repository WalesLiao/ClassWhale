'use strict';
/**
 * 统一的 LLM 入口。
 *
 * 所有供应商在这里汇合，业务代码只认 provider id + model，不关心底下是谁：
 *
 *   deepseek      → DeepSeek 官方 API（API Key，可换任意 OpenAI 兼容端点）
 *   workbuddy     → WorkBuddy 国内版（复用桌面 App 登录态）
 *   workbuddy-ai  → WorkBuddy 国际版（复用桌面 App 登录态）
 *   mock          → 本地假数据，用来验证 UI 和链路，不花积分
 */

const deepseek = require('./deepseek');
const workbuddy = require('./workbuddy');

const PROVIDERS = {
  deepseek: {
    id: 'deepseek',
    label: 'API Key 模式',
    kind: 'apikey',
    defaultModel: 'deepseek-chat',
    describe: '填入任意 OpenAI 兼容接口的 Key（DeepSeek、通义、豆包、本地 Ollama 等）',
  },
  workbuddy: {
    id: 'workbuddy',
    label: 'WorkBuddy 国内版',
    kind: 'login',
    // 国内版的 cli 白名单里没有 deepseek-v4.1-flash，只有 deepseek-v4-flash
    defaultModel: 'deepseek-v4-flash',
    describe: '复用 WorkBuddy 桌面 App 的登录态，按积分计费',
  },
  'workbuddy-ai': {
    id: 'workbuddy-ai',
    label: 'WorkBuddy 国际版',
    kind: 'login',
    defaultModel: 'deepseek-v4.1-flash',
    describe: '复用 WorkBuddy AI 桌面 App 的登录态',
  },
  mock: {
    id: 'mock',
    label: '离线演示',
    kind: 'none',
    defaultModel: 'mock',
    describe: '不联网，用固定话术验证界面',
  },
};

function listProviders() {
  return Object.values(PROVIDERS).map((p) => ({ ...p }));
}

/**
 * 流式对话。返回完整文本。
 *
 * @param {object} options
 * @param {string} options.provider
 * @param {string} options.model
 * @param {Array<{role:string,content:string}>} options.messages
 * @param {object} options.config  当前设置（含 apiKey 等）
 * @param {(text:string)=>void} options.onDelta
 * @param {AbortSignal} [options.signal]
 */
async function streamChat({ provider, model, messages, config, onDelta, signal }) {
  const resolved = PROVIDERS[provider];
  if (!resolved) throw new Error(`不认识的供应商：${provider}`);

  switch (provider) {
    case 'deepseek':
      return deepseek.streamChat({
        apiKey: config?.deepseek?.apiKey,
        baseUrl: config?.deepseek?.baseUrl,
        model: model || resolved.defaultModel,
        messages,
        onDelta,
        signal,
      });

    case 'workbuddy':
    case 'workbuddy-ai':
      return workbuddy.streamChat({
        variant: provider,
        model: model || resolved.defaultModel,
        messages,
        onDelta,
        signal,
      });

    case 'mock':
      return mockStream(messages, onDelta, signal);

    default:
      throw new Error(`供应商 ${provider} 未实现`);
  }
}

/** 离线演示：把用户的话复述一遍，带一点思考感。 */
async function mockStream(messages, onDelta, signal) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const reply =
    `（离线演示模式，没有真的调用模型）\n\n` +
    `我听到你说：「${lastUser?.content ?? ''}」\n\n` +
    `这条链路是通的：键盘输入 → 主进程 → 供应商层 → 流式返回 → ClassWhale 说话。\n` +
    `接上真实账号后，这里就是模型的回答。`;
  let full = '';
  for (const char of reply) {
    if (signal?.aborted) break;
    full += char;
    onDelta(char);
    await new Promise((r) => setTimeout(r, 12));
  }
  return full;
}

/** 拉模型列表。 */
async function listModels({ provider, config }) {
  switch (provider) {
    case 'deepseek':
      return deepseek.listModels({
        apiKey: config?.deepseek?.apiKey,
        baseUrl: config?.deepseek?.baseUrl,
      });
    case 'workbuddy':
    case 'workbuddy-ai':
      return workbuddy.listModels(provider);
    case 'mock':
      return [{ id: 'mock', name: '离线演示', credits: '', free: true }];
    default:
      throw new Error(`不认识的供应商：${provider}`);
  }
}

/** 检查某个供应商当前是否可用（不真正发请求）。 */
function probe(provider, config) {
  try {
    switch (provider) {
      case 'deepseek': {
        const key = config?.deepseek?.apiKey;
        if (!key) return { ok: false, message: '还没填 API Key' };
        return { ok: true, message: `Key 已填（${key.slice(0, 6)}…）` };
      }
      case 'workbuddy':
      case 'workbuddy-ai': {
        const credential = workbuddy.readCredential(provider);
        const who = credential.nickname || credential.uid || '未知账号';
        const expires = credential.expiresAtMs
          ? new Date(credential.expiresAtMs).toLocaleString('zh-CN')
          : '未知';
        return { ok: true, message: `已登录 ${who}，有效期至 ${expires}` };
      }
      case 'mock':
        return { ok: true, message: '随时可用' };
      default:
        return { ok: false, message: '未知供应商' };
    }
  } catch (error) {
    return { ok: false, message: error.message.split('\n')[0] };
  }
}

module.exports = { listProviders, streamChat, listModels, probe, PROVIDERS };
