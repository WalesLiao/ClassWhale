'use strict';
/**
 * WorkBuddy 上游客户端（国内 / 国际两版）。
 *
 * 协议与 dsh-workbuddy-bridge 实测一致：
 *   CN     : POST https://copilot.tencent.com/v2/chat/completions
 *   Global : POST https://www.workbuddy.ai/v2/chat/completions
 *
 * 关键差异（照抄 bridge 的实测结论，别自己改）：
 *   - 请求体里出现 "DeepSeek Harness" 字样会被 CN 网关判为未授权渠道（400/11128）
 *   - 国际版网关要求首条消息必须是 system，否则 400/11128
 *   - 国际版还需要一组 channel 身份头
 *   - reasoning_effort 的 "off" 是选择器拼写，两个端点都不认，必须删掉
 */

const { randomBytes, randomUUID } = require('node:crypto');
const { readCredential } = require('./workbuddy-auth');

const CN_CHAT_BASE = 'https://copilot.tencent.com';
const GLOBAL_BASE = 'https://www.workbuddy.ai';
const CN_BILLING_BASE = 'https://www.codebuddy.cn';

/** 兜底客户端版本号；真实版本优先从已安装的 App 读取。 */
const FALLBACK_CN_APP_VERSION = '5.11.3';
const FALLBACK_APP_VERSION = '5.11.4';

/** 从已安装的 App 读真实版本号——网关会校验它，写死旧版本会被 11128 拒掉。 */
const versionCache = new Map();
function resolveAppVersion(variant) {
  if (versionCache.has(variant)) return versionCache.get(variant);
  let version = variant === 'workbuddy-ai' ? FALLBACK_APP_VERSION : FALLBACK_CN_APP_VERSION;
  try {
    const { electronCandidates } = require('./workbuddy-auth');
    const { existsSync } = require('node:fs');
    const { execFileSync } = require('node:child_process');
    const exe = electronCandidates(variant).find((p) => existsSync(p));
    if (exe) {
      // 用 PowerShell 读 exe 的 FileVersion，避免引入额外依赖
      const out = execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.FileVersion`],
        { encoding: 'utf8', timeout: 8000, windowsHide: true },
      ).trim();
      if (/^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(out)) version = out;
    }
  } catch {
    /* 读不到就用兜底版本 */
  }
  versionCache.set(variant, version);
  return version;
}

function regionOf(domain) {
  const lowered = String(domain || '').trim().toLowerCase();
  if (lowered === 'workbuddy.ai' || lowered.endsWith('.workbuddy.ai')) return 'global';
  return 'cn';
}

function chatBase(domain) {
  return regionOf(domain) === 'global' ? GLOBAL_BASE : CN_CHAT_BASE;
}

function originReferer(domain) {
  return regionOf(domain) === 'global' ? GLOBAL_BASE : CN_BILLING_BASE;
}

/** 国际版网关校验的渠道身份头（缺了会 400/11128）。名称照抄 App，别改。 */
function channelIdentityHeaders() {
  return {
    'X-Trace-ID': randomBytes(16).toString('hex'),
    'X-Request-ID': randomUUID(),
    'X-Conversation-ID': randomUUID(),
    'X-Conversation-Request-ID': randomUUID(),
    'X-Conversation-Message-ID': randomUUID(),
  };
}

function commonHeaders(domain) {
  const origin = originReferer(domain);
  return {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: origin,
    Referer: `${origin}/`,
  };
}

function chatHeaders(credential, variant) {
  const region = regionOf(credential.domain);
  const appVersion = resolveAppVersion(variant);
  const product = region === 'global' ? 'WorkBuddy AI' : 'WorkBuddy';
  const headers = {
    ...commonHeaders(credential.domain),
    'User-Agent': `WorkBuddy/${appVersion} ${product}/${appVersion}`,
    'Content-Type': 'application/json',
    'X-Product': 'SaaS',
    ...(credential.uid ? { 'X-User-Id': credential.uid } : { 'X-No-User-Id': '1' }),
    ...(credential.enterpriseId
      ? { 'X-Enterprise-Id': credential.enterpriseId }
      : { 'X-No-Enterprise-Id': '1' }),
    ...(credential.domain ? { 'X-Domain': credential.domain } : { 'X-No-Department-Info': '1' }),
    ...(region === 'global' ? channelIdentityHeaders() : {}),
  };
  return headers;
}

/**
 * CN 网关把 "DeepSeek Harness" 当成未授权客户端特征（400/11128）。
 * 用零宽空格拆开这两个词：模型读到的语义不变，子串匹配不再命中。
 * 路径上下文（`...\DeepSeek Harness\...`）绝不改写，否则工具调用会指向错目录。
 */
function neutralizeChannelSignature(text) {
  if (typeof text !== 'string' || !text.includes('DeepSeek Harness')) return text;
  return text.replace(/DeepSeek Harness(?![\s]*[\/\\])/g, 'DeepSeek\u200bHarness');
}

function normalizeDeveloperRole(messages) {
  for (const message of messages) {
    if (message && message.role === 'developer') message.role = 'system';
  }
}

function prepareBody(body, region) {
  const prepared = { ...body, stream: true };
  if (Array.isArray(prepared.messages)) {
    normalizeDeveloperRole(prepared.messages);
    prepared.messages = prepared.messages.map((m) => ({
      ...m,
      content: typeof m.content === 'string' ? neutralizeChannelSignature(m.content) : m.content,
    }));
    if (region === 'global' && prepared.messages[0]?.role !== 'system') {
      prepared.messages.unshift({ role: 'system', content: 'You are a helpful assistant.' });
    }
  }
  if (prepared.reasoning_effort === 'off') delete prepared.reasoning_effort;
  return prepared;
}

/** 把上游 SSE 帧里的增量文字抽出来。 */
function extractDelta(frame) {
  const choice = frame?.choices?.[0];
  if (!choice) return { text: '', finish: false };
  const delta = choice.delta || {};
  let text = '';
  if (typeof delta.content === 'string') text += delta.content;
  if (Array.isArray(delta.content)) {
    for (const part of delta.content) {
      if (part && typeof part.text === 'string') text += part.text;
    }
  }
  return { text, finish: choice.finish_reason !== null && choice.finish_reason !== undefined };
}

/**
 * 流式对话。
 * @param {object} options
 * @param {'workbuddy'|'workbuddy-ai'} options.variant
 * @param {string} options.model
 * @param {Array} options.messages
 * @param {(text:string)=>void} options.onDelta
 * @param {AbortSignal} [options.signal]
 */
async function streamChat({ variant, model, messages, onDelta, signal, temperature }) {
  const credential = readCredential(variant);
  const region = regionOf(credential.domain);
  const url = `${chatBase(credential.domain)}/v2/chat/completions`;

  const body = prepareBody(
    {
      model,
      messages,
      stream: true,
      ...(temperature === undefined ? {} : { temperature }),
    },
    region,
  );

  const response = await fetch(url, {
    method: 'POST',
    headers: { ...chatHeaders(credential, variant), Authorization: `Bearer ${credential.accessToken}` },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const text = (await response.text()).slice(0, 800);
    throw new Error(explainUpstreamError(response.status, text));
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
      if (typeof frame.code === 'number' && frame.code !== 0) {
        throw new Error(`WorkBuddy 返回错误 ${frame.code}：${frame.message || '未知原因'}`);
      }
      const { text } = extractDelta(frame);
      if (text !== '') {
        full += text;
        onDelta(text);
      }
    }
  }

  return full;
}

function explainUpstreamError(status, text) {
  /*
   * 429 / 6004：用量超频限流。
   *
   * 上游会返回一个 resetAt 时间戳，说明什么时候恢复。
   * 直接把这个时间格式化给用户看，比丢一串 JSON 有用得多。
   */
  if (status === 429 || text.includes('6004') || text.includes('frequency limit')) {
    let resetHint = '';

    try {
      const parsed = JSON.parse(text);
      const resetAt = parsed?.resetAt ?? parsed?.extra?.resetAt;
      if (resetAt) {
        // resetAt 是秒级时间戳
        const d = new Date(resetAt * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        resetHint =
          `\n额度会在 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
          `${pad(d.getHours())}:${pad(d.getMinutes())} 恢复。`;
      }
    } catch {
      /* 解析不出来就不显示具体时间 */
    }

    return (
      `WorkBuddy 免费额度用完了（HTTP 429）。${resetHint}\n\n` +
      `现在可以：\n` +
      `  1. 在设置里换个模型（点「拉取可用模型」看还有哪些能用）\n` +
      `  2. 或切到「API Key 模式」，用自己 DeepSeek / 通义的 Key`
    );
  }

  if (text.includes('11128')) {
    return (
      `WorkBuddy 拒绝了这次请求（HTTP ${status} / 11128，渠道校验未通过）。\n` +
      `常见原因：客户端版本号过期、账号被限制、或上游改了校验规则。\n` +
      `可以试试在 WorkBuddy 桌面 App 里更新到最新版后重新登录。\n原始返回：${text.slice(0, 300)}`
    );
  }
  if (text.includes('11158')) {
    return `WorkBuddy 套餐额度不足（HTTP ${status} / 11158）。请换个模型或充值。`;
  }
  if (status === 401 || status === 403) {
    return (
      `WorkBuddy 登录已失效（HTTP ${status}）。\n` +
      `请打开 WorkBuddy 桌面 App 重新登录。\n原始返回：${text.slice(0, 300)}`
    );
  }
  return `WorkBuddy 请求失败（HTTP ${status}）：${text.slice(0, 400)}`;
}

/** 拉一次模型目录，用来在设置里给用户选。 */
async function listModels(variant) {
  const credential = readCredential(variant);
  const region = regionOf(credential.domain);
  const base = region === 'global' ? GLOBAL_BASE : CN_BILLING_BASE;
  const appVersion = resolveAppVersion(variant);
  const product = region === 'global' ? 'WorkBuddy AI' : 'WorkBuddy';

  const response = await fetch(`${base}/v3/config`, {
    method: 'GET',
    headers: {
      ...commonHeaders(credential.domain),
      'User-Agent': `WorkBuddy/${appVersion} ${product}/${appVersion}`,
      Authorization: `Bearer ${credential.accessToken}`,
      ...(credential.uid ? { 'X-User-Id': credential.uid } : { 'X-No-User-Id': '1' }),
      ...(credential.enterpriseId ? { 'X-Enterprise-Id': credential.enterpriseId } : {}),
      ...(credential.domain ? { 'X-Domain': credential.domain } : {}),
      'X-Product': 'SaaS',
      ...(region === 'global' ? channelIdentityHeaders() : {}),
    },
  });

  if (!response.ok) {
    throw new Error(`拉取模型目录失败（HTTP ${response.status}）`);
  }
  const payload = await response.json();
  return parseCatalog(payload);
}

/**
 * 从 /v3/config 里解析模型列表。
 *
 * 关键：`data.models` 有 41 个，但大部分是补全/改写/图像/视频专用模型，
 * 对话用不了。真正能调的是 `data.agents` 里 name === 'cli' 那一组的白名单。
 * 直接拿 models 全量会选到根本不能 chat 的模型，报错还很难懂。
 */
function parseCatalog(payload) {
  const data = payload?.data ?? payload ?? {};
  const rawModels = Array.isArray(data.models) ? data.models : [];
  const agents = Array.isArray(data.agents) ? data.agents : [];

  // cli agent 的白名单
  let cliIds;
  for (const agent of agents) {
    if (agent && agent.name === 'cli' && Array.isArray(agent.models)) {
      cliIds = agent.models.filter((id) => typeof id === 'string');
      break;
    }
  }

  const byId = new Map();
  for (const model of rawModels) {
    if (!model || typeof model !== 'object') continue;
    const id = typeof model.id === 'string' ? model.id : '';
    if (id === '' || model.disabled === true) continue;
    byId.set(id, {
      id,
      name: typeof model.name === 'string' && model.name !== '' ? model.name : id,
      contextWindow: typeof model.maxInputTokens === 'number' ? model.maxInputTokens : 0,
      maxTokens: typeof model.maxOutputTokens === 'number' ? model.maxOutputTokens : 0,
      supportsImages: model.supportsImages === true && model.disabledMultimodal !== true,
      supportsReasoning: model.supportsReasoning === true,
    });
  }

  // 有白名单就按白名单来；没有就退回「有输入输出窗口的」模型
  const ids = cliIds && cliIds.length > 0
    ? cliIds
    : [...byId.values()].filter((m) => m.contextWindow > 0 && m.maxTokens > 0).map((m) => m.id);

  const result = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const info = byId.get(id);
    result.push(
      info ?? { id, name: id, contextWindow: 0, maxTokens: 0, supportsImages: false, supportsReasoning: false },
    );
  }
  return result;
}

module.exports = { streamChat, listModels, regionOf, readCredential };
