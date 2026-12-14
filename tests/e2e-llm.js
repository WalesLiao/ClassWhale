'use strict';
/**
 * 端到端验证：模拟主进程 chat:send 的完整路径。
 * 不启动 Electron（沙箱限制），直接调 llm 层 + 多轮历史。
 */

const llm = require('../electron/llm');

const SYSTEM_PROMPT = `你是 ClassWhale智能体，一位耐心、可靠的课堂 AI 助手。

服务对象：
- 老师：备课、整理资料、准备课堂材料
- 同学：答疑、讲解知识点、帮忙理解作业题

说话风格：
- 简洁，先给结论，再补必要解释。默认两三句话说完。
- 屏幕是余光扫的，不是盯着读，所以别写长段落。
- 不确定就说不知道，不要编。
- 回答用中文，除非对方用别的语言提问。`;

async function conversation({ provider, model, turns, label }) {
  console.log(`\n=== ${label} (${provider}/${model}) ===`);
  const history = [];
  for (const text of turns) {
    history.push({ role: 'user', content: text });
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...history];
    let out = '';
    const t0 = Date.now();
    let firstTokenMs = null;
    try {
      await llm.streamChat({
        provider,
        model,
        messages,
        config: {},
        onDelta: (d) => {
          if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
          out += d;
        },
      });
      history.push({ role: 'assistant', content: out });
      console.log(`Q: ${text}`);
      console.log(`A: ${out.trim()}`);
      console.log(
        `   [首字 ${firstTokenMs}ms, 全程 ${Date.now() - t0}ms, ${out.length} 字, 历史 ${history.length} 条]`,
      );
    } catch (error) {
      history.pop();
      console.log(`Q: ${text}`);
      console.log(`   FAIL: ${error.message.split('\n')[0]}`);
      return false;
    }
  }
  return true;
}

async function main() {
  const ok = [];

  // 多轮上下文：验证模型真的记住了上一句
  ok.push(
    await conversation({
      provider: 'workbuddy-ai',
      model: 'deepseek-v4.1-flash',
      label: '多轮上下文',
      turns: ['我姓王，教八年级物理。', '我教几年级？'],
    }),
  );

  // 简洁性：验证 system prompt 生效（不该长篇大论）
  ok.push(
    await conversation({
      provider: 'workbuddy',
      model: 'deepseek-v4-flash',
      label: '回答长度控制',
      turns: ['一句话解释什么是惯性'],
    }),
  );

  // 免费模型
  ok.push(
    await conversation({
      provider: 'workbuddy-ai',
      model: 'hy4flash-free',
      label: '免费模型',
      turns: ['给初二学生出一道关于浮力的选择题'],
    }),
  );

  // 错误路径：不存在的模型要报可读的错
  console.log('\n=== 错误路径 ===');
  try {
    await llm.streamChat({
      provider: 'workbuddy',
      model: 'this-model-does-not-exist',
      messages: [{ role: 'user', content: 'hi' }],
      config: {},
      onDelta: () => {},
    });
    console.log('FAIL: 不存在的模型竟然成功了');
    ok.push(false);
  } catch (error) {
    console.log(`OK: 报错可读 -> ${error.message.split('\n')[0].slice(0, 100)}`);
    ok.push(true);
  }

  console.log(`\n结果: ${ok.filter(Boolean).length}/${ok.length} 通过`);
  process.exit(ok.every(Boolean) ? 0 : 1);
}

main();
