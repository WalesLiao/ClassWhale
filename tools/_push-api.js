/**
 * 用 GitHub Git Data API 推送整个仓库。
 *
 * 为什么不用 git push：
 *   本机 git 到 GitHub 的 push 被 Connection reset，
 *   但 HTTPS API 请求正常。用 API 可以绕开 git 传输层。
 *
 * 流程（Git Data API）：
 *   1. 逐个文件创建 blob      POST /git/blobs
 *   2. 创建 tree              POST /git/trees
 *   3. 创建 commit            POST /git/commits
 *   4. 更新 branch ref        PATCH /git/refs/heads/main
 *
 * 注意用 base64 传输，保持二进制文件（webm/png）完整。
 */

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ROOT = path.join(__dirname, '..');
const TOKEN = process.env.GH_TOKEN_LOCAL;
const OWNER = 'WalesLiao';
const REPO = 'ClassWhale';
const BRANCH = 'main';

if (!TOKEN) {
  console.error('缺少 GH_TOKEN_LOCAL 环境变量');
  process.exit(1);
}

/** 发起 GitHub API 请求。 */
function api(method, endpoint, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: 'api.github.com',
      path: endpoint,
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ClassWhale-pusher',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      timeout: 60000,
    };
    if (payload) {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = https.request(opts, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(b);
        } catch {
          /* 非 JSON 响应 */
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(parsed);
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${(parsed?.message || b).slice(0, 300)}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/** 递归收集要推送的文件（遵循 .gitignore 的核心规则）。 */
function collectFiles(dir, rel = '') {
  const out = [];
  const SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'vendor',
    '_shots',
    '.git',
    'models',
    '__pycache__',
    '.vscode',
    '.idea',
  ]);
  const SKIP_EXT = new Set(['.onnx', '.log']);

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;

    const abs = path.join(dir, entry.name);
    const r = rel ? `${rel}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      out.push(...collectFiles(abs, r));
    } else {
      const ext = path.extname(entry.name).toLowerCase();
      if (SKIP_EXT.has(ext)) continue;
      if (entry.name === 'config.json') continue;
      out.push({ rel: r, abs });
    }
  }
  return out;
}

async function main() {
  console.log('=== 用 Git Data API 推送 ===\n');

  // 1. 取当前分支的 HEAD（作为父提交）
  let parentSha = null;
  try {
    const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
    parentSha = ref.object.sha;
    console.log(`当前 HEAD: ${parentSha.slice(0, 7)}`);
  } catch (e) {
    console.log('分支不存在，将创建首个提交');
  }

  // 2. 取父提交的 tree（保留远端已有的 LICENSE 等文件）
  let baseTree = null;
  if (parentSha) {
    const commit = await api('GET', `/repos/${OWNER}/${REPO}/git/commits/${parentSha}`);
    baseTree = commit.tree.sha;
    console.log(`父 tree: ${baseTree.slice(0, 7)}`);
  }

  // 3. 逐文件上传 blob
  const files = collectFiles(ROOT);
  console.log(`\n待上传 ${files.length} 个文件\n`);

  const treeItems = [];
  let done = 0;
  let bytes = 0;

  for (const f of files) {
    const buf = fs.readFileSync(f.abs);
    bytes += buf.length;

    const blob = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, {
      content: buf.toString('base64'),
      encoding: 'base64',
    });

    treeItems.push({
      path: f.rel,
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
    });

    done++;
    if (done % 20 === 0 || done === files.length) {
      process.stdout.write(`\r  已上传 ${done}/${files.length}  ${(bytes / 1048576).toFixed(2)} MB`);
    }
  }
  console.log('\n');

  // 4. 创建 tree
  console.log('创建 tree ...');
  const treeBody = { tree: treeItems };
  if (baseTree) treeBody.base_tree = baseTree;
  const tree = await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, treeBody);
  console.log(`✓ tree: ${tree.sha}`);

  // 5. 创建 commit
  console.log('创建 commit ...');
  const commitBody = {
    message:
      'ClassWhale v1.0.0\n\n' +
      'Windows 桌面课堂 AI 助手。\n\n' +
      '功能：\n' +
      '- 本地离线语音识别（sherpa-onnx + Paraformer），模型随包分发\n' +
      '- 文档拖入即读：txt / md / docx / xlsx / pptx / 图片，可多选\n' +
      '- 多供应商：OpenAI 兼容 API、WorkBuddy 国内版/国际版、离线演示\n' +
      '- 桌宠形态，启动默认收进托盘，点托盘图标唤出\n' +
      '- 对话上下文自动压缩（规则式，不调 LLM）\n' +
      '- 对话历史留档（只写不删，界面清空不影响留档）\n\n' +
      '技术要点：\n' +
      '- Office 文档用纯 Node 解析（ZIP+XML），不依赖 Python\n' +
      '- 托盘图标按物理像素选图，适配高 DPI 缩放\n' +
      '- 打包器不依赖 electron-builder，直接组装 Electron 运行时\n\n' +
      '许可：MIT',
    tree: tree.sha,
    parents: parentSha ? [parentSha] : [],
  };
  const commit = await api('POST', `/repos/${OWNER}/${REPO}/git/commits`, commitBody);
  console.log(`✓ commit: ${commit.sha}`);

  // 6. 更新分支
  console.log('更新分支 ...');
  if (parentSha) {
    await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, {
      sha: commit.sha,
      force: false,
    });
  } else {
    await api('POST', `/repos/${OWNER}/${REPO}/git/refs`, {
      ref: `refs/heads/${BRANCH}`,
      sha: commit.sha,
    });
  }
  console.log(`✓ ${BRANCH} → ${commit.sha.slice(0, 7)}`);

  console.log(`\n=== 完成 ===`);
  console.log(`https://github.com/${OWNER}/${REPO}`);
}

main().catch((error) => {
  console.error('\n失败:', error.message);
  process.exit(1);
});
