'use strict';
/**
 * 对话上下文压缩。
 *
 * 问题：
 *   拖进来的文档文本直接拼在用户消息里，一个 PPT 就 5866 字。
 *   连续拖几个大文档，40 条历史消息可能远超模型上下文窗口，
 *   导致请求失败或被截断。
 *
 * 方案：规则式压缩（不调 LLM，快且省钱）
 *   1. 估算总字符数
 *   2. 超阈值时，把早期消息压成一段摘要
 *   3. 最近若干条原样保留（保证当前对话连贯）
 *
 * 摘要格式：
 *   [之前对话摘要]
 *   用户：我教八年级物理
 *   ClassWhale：好的，八年级物理...（已截断）
 *   ...
 *   [摘要结束]
 *
 * 为什么不用 LLM 生成摘要：
 *   - 要额外一次 API 调用，慢且花积分
 *   - 可能失败，失败后还得降级
 *   - 课堂场景下"够用、快、稳定"比"摘要优美"更重要
 */

/** 触发压缩的字符阈值。 */
const MAX_CHARS = 12000;

/** 最近 N 条消息不压缩（6 轮问答）。 */
const KEEP_RECENT = 12;

/** 摘要里每条消息最多保留多少字符。 */
const PER_MSG_CHARS = 120;

/** 摘要总字符上限。 */
const SUMMARY_MAX_CHARS = 2400;

/** 单条消息发给模型的最大字符数（超长文档截断）。 */
const PER_MESSAGE_LIMIT = 8000;

/**
 * 估算消息列表的总字符数。
 *
 * content 可能是：
 *   - string（普通消息）
 *   - array（多模态，发送时临时用；存进 history 的已转成 string）
 */
function estimateChars(messages) {
  let total = 0;
  for (const m of messages || []) {
    const c = m.content;
    if (typeof c === 'string') total += c.length;
    else if (Array.isArray(c)) {
      for (const part of c) {
        if (part?.type === 'text') total += (part.text || '').length;
        else if (part?.type === 'image_url') total += 800; // 图片占位粗估
      }
    }
  }
  return total;
}

/**
 * 把消息压成单行摘要。
 *
 * 用户消息通常短，全留；助手消息按"先给结论"的习惯截断开头。
 */
function summarizeMessage(msg) {
  const raw =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? (msg.content.find((p) => p?.type === 'text')?.text || '[图片]')
        : String(msg.content ?? '');

  // 去掉换行，压成一行
  const flat = raw.replace(/\s+/g, ' ').trim();

  // 文档内容太长时，保留开头 + 长度提示
  if (flat.length > PER_MSG_CHARS) {
    return flat.slice(0, PER_MSG_CHARS) + `…（共 ${flat.length} 字）`;
  }
  return flat;
}

/**
 * 压缩早期消息为一段摘要 system 消息。
 */
function buildSummary(earlyMessages) {
  const lines = ['[以下是之前对话的摘要，供你了解背景，不要重复这些内容]'];

  let used = lines[0].length;
  for (const msg of earlyMessages) {
    const who = msg.role === 'user' ? '用户' : 'ClassWhale';
    const text = summarizeMessage(msg);
    const line = `${who}：${text}`;

    if (used + line.length > SUMMARY_MAX_CHARS) {
      lines.push('…（更早的内容已省略）');
      break;
    }

    lines.push(line);
    used += line.length;
  }

  lines.push('[摘要结束]');
  return lines.join('\n');
}

/**
 * 准备发给模型的消息列表。
 *
 * 返回 { messages, compressed, before, after }
 */
/**
 * 截断单条超长消息。
 *
 * 为什么需要：
 *   即使「最近消息」原样保留，一个 PPT 提取出来 6000 字，
 *   连续拖 5 个就是 30000 字，还是会爆。
 *
 * 截断时保留开头 + 结尾 + 长度提示：
 *   文档的关键信息通常在开头和结尾（标题、总结）。
 */
function truncateIfNeeded(msg) {
  if (typeof msg.content !== 'string') return msg;
  if (msg.content.length <= PER_MESSAGE_LIMIT) return msg;

  const text = msg.content;
  const half = Math.floor(PER_MESSAGE_LIMIT / 2);
  const clipped =
    text.slice(0, half) +
    `\n\n…（中间省略 ${text.length - PER_MESSAGE_LIMIT} 字）…\n\n` +
    text.slice(-half);

  return { ...msg, content: clipped };
}

function prepare(history) {
  const before = estimateChars(history);

  /*
   * 压缩条件：字符数超标。
   *
   * 注意：不能因为「消息条数少」就跳过压缩。
   *   实测：拖 6 个大文档只有 12 条消息，但已有 17034 字，
   *   远超阈值。按条数判断会漏掉这种「少而长」的情况。
   */
  if (before <= MAX_CHARS || history.length <= 2) {
    // 即使不压摘要，也要截断单条超长消息
    const messages = history.map(truncateIfNeeded);
    const after = estimateChars(messages);
    return {
      messages,
      compressed: after < before,
      before,
      after,
    };
  }

  /*
   * 早期消息压缩，最近 KEEP_RECENT 条原样保留。
   *
   * 但如果消息总数不够分（比如只有 4 条），
   * 就只留最后 2 条，其余压缩 —— 保证至少有东西可压。
   */
  const keep = Math.min(KEEP_RECENT, Math.max(2, history.length - 2));
  const early = history.slice(0, history.length - keep);
  const recent = history.slice(history.length - keep);

  const summary = buildSummary(early);
  const messages = [
    { role: 'system', content: summary },
    ...recent.map(truncateIfNeeded),
  ];

  return {
    messages,
    compressed: true,
    before,
    after: estimateChars(messages),
  };
}

module.exports = {
  prepare,
  estimateChars,
  MAX_CHARS,
  KEEP_RECENT,
};
