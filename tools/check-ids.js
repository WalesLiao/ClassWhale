/**
 * 静态检查：panel.js / pet.js 里 getElementById 的 id，
 * 是否真的存在于对应的 HTML 里。
 *
 * 这类错误很隐蔽：getElementById 返回 null，
 * 后续 .classList / .addEventListener 抛异常，
 * 被 try/catch 吞掉后伪装成完全无关的错误信息。
 */

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'renderer');

function check(jsFile, htmlFile) {
  const js = fs.readFileSync(path.join(root, jsFile), 'utf8');
  const html = fs.readFileSync(path.join(root, htmlFile), 'utf8');

  // 收集 HTML 里的所有 id
  const htmlIds = new Set();
  for (const m of html.matchAll(/\bid=["']([^"']+)["']/g)) {
    htmlIds.add(m[1]);
  }

  // 收集 JS 里引用的 id
  const refs = new Map();
  for (const m of js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    refs.set(m[1], (refs.get(m[1]) || 0) + 1);
  }

  console.log(`\n=== ${jsFile} → ${htmlFile} ===`);
  console.log(`HTML 定义 ${htmlIds.size} 个 id，JS 引用 ${refs.size} 个`);

  let bad = 0;
  for (const [id, count] of refs) {
    if (!htmlIds.has(id)) {
      console.log(`  ❌ #${id}  (JS 里引用 ${count} 次，HTML 里不存在)`);
      bad++;
    }
  }

  // 反查：HTML 有但 JS 没用的（只是提示，不算错）
  const unused = [...htmlIds].filter(
    (id) => !refs.has(id) && !/\bid=["'](btnMode|btnSend)["']/.test(id),
  );
  if (unused.length) {
    console.log(`  ℹ️  HTML 有但 JS 未直接引用: ${unused.join(', ')}`);
  }

  if (bad === 0) console.log('  ✓ 全部 id 都存在');
  return bad;
}

let total = 0;
total += check('panel.js', 'panel.html');
total += check('pet.js', 'pet.html');

console.log(total === 0 ? '\n✓ 没有悬空的 id 引用' : `\n❌ 共 ${total} 个悬空引用`);
process.exit(total === 0 ? 0 : 1);
