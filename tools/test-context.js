/**
 * 测试上下文压缩。
 */

const context = require('../electron/context');

console.log('=== 1. 短对话（不该压缩）===');
let history = [
  { role: 'user', content: '你好' },
  { role: 'assistant', content: '你好！有什么问题？' },
  { role: 'user', content: '什么是惯性？' },
  { role: 'assistant', content: '物体保持运动状态不变的性质。' },
];
let r = context.prepare(history);
console.log({
  compressed: r.compressed,
  before: r.before,
  after: r.after,
  count: r.messages.length,
});

console.log('\n=== 2. 少而长：6 个大文档（每条 2810 字）===');
history = [];
for (let i = 0; i < 6; i++) {
  history.push({
    role: 'user',
    content: `第 ${i + 1} 个文档：` + '物理知识点讲解'.repeat(400),
  });
  history.push({ role: 'assistant', content: `这是第 ${i + 1} 个文档的总结。` });
}
r = context.prepare(history);
console.log({
  compressed: r.compressed,
  before: r.before,
  after: r.after,
  originalCount: history.length,
  newCount: r.messages.length,
  ratio: `${((1 - r.after / r.before) * 100).toFixed(1)}%`,
});

console.log('\n=== 3. 超长单条消息（15000 字，应截断到 8000）===');
history = [
  { role: 'user', content: '开头：' + '甲'.repeat(15000) + '结尾：重要结论' },
  { role: 'assistant', content: '好的' },
];
r = context.prepare(history);
console.log({
  compressed: r.compressed,
  before: r.before,
  after: r.after,
  lastMsgLen: r.messages[0].content.length,
});
console.log('截断后开头:', r.messages[0].content.slice(0, 30));
console.log('截断后结尾:', r.messages[0].content.slice(-30));

console.log('\n=== 4. 混合：多轮 + 大文档 ===');
history = [];
for (let i = 0; i < 8; i++) {
  history.push({ role: 'user', content: `问题 ${i}` });
  history.push({ role: 'assistant', content: `回答 ${i}` });
}
history.push({ role: 'user', content: '文档：' + '知识点'.repeat(3000) });
history.push({ role: 'assistant', content: '文档总结' });
r = context.prepare(history);
console.log({
  compressed: r.compressed,
  before: r.before,
  after: r.after,
  ratio: `${((1 - r.after / r.before) * 100).toFixed(1)}%`,
});
