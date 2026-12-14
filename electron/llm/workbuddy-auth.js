'use strict';
/**
 * WorkBuddy 凭据读取。
 *
 * WorkBuddy 桌面 App 从 5.6 起把 accessToken / refreshToken 加密落盘：
 *   {"$wbEncrypted":1,"envelope":"<base64 of {suite,keyId,nonce,authTag,ciphertext}>"}
 *
 * 解密链路（全部在本机完成）：
 *   1. 用 ELECTRON_RUN_AS_NODE=1 跑 WorkBuddy 自己的 exe，读私有 binding
 *      electron_browser_workbuddy_storage.loggerGet() → {version:1, atRestSecretKey}
 *   2. protectorKey = sha256(atRestSecretKey, 'utf8')
 *   3. AES-256-GCM 解 envelope，AAD 为 WB-AAD\0 前缀的长度前缀结构
 *
 * 这套格式与 dsh-workbuddy-bridge 保持一致（该插件已验证可跑）。
 */

const { createDecipheriv, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const os = require('node:os');

/** 桌面 App 写凭据的位置（国内版 / 国际版各一份）。 */
function desktopAuthCandidates(variant) {
  const local = process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
  const roaming = process.env.APPDATA || join(os.homedir(), 'AppData', 'Roaming');
  const filename = variant === 'workbuddy-ai' ? 'workbuddy-desktop-ai.info' : 'workbuddy-desktop.info';
  const rel = ['CodeBuddyExtension', 'Data', 'Public', 'auth', filename];
  return [join(local, ...rel), join(roaming, ...rel)];
}

/**
 * WorkBuddy 自己的 Electron 可执行文件。
 *
 * 两版的可执行文件名不同：国内版是 WorkBuddy.exe，国际版是 WorkBuddyAI.exe。
 * 写成一个名字会让国际版找不到程序、解不开加密凭据。
 */
function electronCandidates(variant) {
  const isAi = variant === 'workbuddy-ai';
  const dirName = isAi ? 'WorkBuddyAI' : 'WorkBuddy';
  // 国际版的两种可能命名都试一遍，不同版本安装器不一致
  const exeNames = isAi ? ['WorkBuddyAI.exe', 'WorkBuddy.exe'] : ['WorkBuddy.exe'];

  const roots = [];
  const local = process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
  roots.push(join(local, 'Programs', dirName));
  for (const base of [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']]) {
    if (base) roots.push(join(base, dirName));
  }

  const out = [];
  for (const root of roots) {
    for (const exe of exeNames) out.push(join(root, exe));
  }
  return out;
}

const HELPER_SCRIPT =
  'process.stdout.write(String(process._linkedBinding("electron_browser_workbuddy_storage").loggerGet()))';

let cachedKey = null;

/** 跑一次 WorkBuddy 二进制，拿 at-rest 密钥。 */
function readAtRestSecret(exePath) {
  const out = execFileSync(exePath, ['-e', HELPER_SCRIPT], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const payload = JSON.parse(out.trim());
  if (!payload || payload.version !== 1) throw new Error('WorkBuddy 密钥格式不认识（version != 1）');
  const secret = payload.atRestSecretKey;
  if (typeof secret !== 'string' || secret === '') throw new Error('WorkBuddy 密钥为空');
  const raw = Buffer.from(secret, 'base64');
  if (raw.length !== 32) throw new Error('WorkBuddy 密钥长度异常');
  return secret;
}

function protectorKey(secret) {
  return createHash('sha256').update(secret, 'utf8').digest();
}

/** 复刻 App 自己的 AAD 构造。 */
function buildAad(keyId, suite) {
  const lengthPrefixed = (value) => {
    const bytes = Buffer.from(value, 'utf8');
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32BE(bytes.length);
    return Buffer.concat([header, bytes]);
  };
  const suiteBytes = Buffer.allocUnsafe(4);
  suiteBytes.writeUInt32BE(suite);
  return Buffer.concat([
    Buffer.from('WB-AAD\0', 'ascii'),
    Buffer.from([1]),
    lengthPrefixed('WBEV1'),
    lengthPrefixed('sym-v1'),
    suiteBytes,
    lengthPrefixed(keyId),
    Buffer.from([2]),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}

function parseBase64(value, length) {
  if (typeof value !== 'string' || value === '') return undefined;
  let decoded;
  try {
    decoded = Buffer.from(value, 'base64');
  } catch {
    return undefined;
  }
  if (decoded.length === 0) return undefined;
  if (decoded.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) return undefined;
  return length === undefined || decoded.length === length ? decoded : undefined;
}

/** 打开一个加密字段，失败返回 undefined。 */
function openField(key, envelope) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, envelope.nonce, { authTagLength: 16 });
    decipher.setAAD(buildAad(envelope.keyId, envelope.suite));
    decipher.setAuthTag(envelope.authTag);
    return Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/** 解析 {$wbEncrypted:1, envelope} 包装。 */
function parseWrapped(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  if (value.$wbEncrypted !== 1 || typeof value.envelope !== 'string') return undefined;
  let inner;
  try {
    inner = JSON.parse(Buffer.from(value.envelope, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof inner !== 'object' || inner === null) return undefined;
  const nonce = parseBase64(inner.nonce, 12);
  const authTag = parseBase64(inner.authTag, 16);
  const ciphertext = parseBase64(inner.ciphertext);
  if (!nonce || !authTag || !ciphertext) return undefined;
  if (inner.suite !== 1) return undefined;
  if (typeof inner.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(inner.keyId)) return undefined;
  return { suite: inner.suite, keyId: inner.keyId, nonce, authTag, ciphertext };
}

/** 秒 / 毫秒时间戳统一成毫秒。 */
function expiryToMs(value) {
  if (typeof value !== 'number' || value <= 0) return 0;
  return value > 0xe8d4a51000 ? value : value * 1e3;
}

/**
 * 读取某个 WorkBuddy 变体的凭据。
 * @returns {{accessToken,refreshToken,expiresAtMs,domain,uid,enterpriseId,nickname,source}}
 */
function readCredential(variant) {
  const candidates = desktopAuthCandidates(variant);
  const authPath = candidates.find((p) => existsSync(p));
  if (!authPath) {
    throw new Error(
      `没找到 ${variant === 'workbuddy-ai' ? 'WorkBuddy AI' : 'WorkBuddy'} 的登录文件。\n` +
        `请先安装并登录对应桌面 App。\n查找过：\n  ${candidates.join('\n  ')}`,
    );
  }

  const document = JSON.parse(readFileSync(authPath, 'utf8'));
  const auth = typeof document.auth === 'object' && document.auth !== null ? document.auth : document;
  const identity =
    typeof document.account === 'object' && document.account !== null ? document.account : {};

  const resolveField = (name) => {
    const raw = auth[name];
    if (typeof raw === 'string') return raw;
    const wrapped = parseWrapped(raw);
    if (!wrapped) return undefined;
    if (cachedKey === null) {
      const exe = electronCandidates(variant).find((p) => existsSync(p));
      if (!exe) {
        throw new Error(
          `凭据已加密，但没找到 WorkBuddy 程序来解密。\n` +
            `请确认已安装桌面 App，或设置环境变量 WORKBUDDY_ELECTRON_BIN 指向 WorkBuddy.exe。\n` +
            `查找过：\n  ${electronCandidates(variant).join('\n  ')}`,
        );
      }
      cachedKey = protectorKey(readAtRestSecret(process.env.WORKBUDDY_ELECTRON_BIN || exe));
    }
    return openField(cachedKey, wrapped);
  };

  const accessToken = resolveField('accessToken');
  if (!accessToken) {
    throw new Error(
      `无法解密 WorkBuddy 令牌。\n` +
        `可能原因：App 升级改了加密方式，或这份凭据由另一台机器/另一次安装写入。\n` +
        `请在 WorkBuddy 里重新登录一次再试。\n文件：${authPath}`,
    );
  }

  return {
    accessToken,
    refreshToken: resolveField('refreshToken') || '',
    expiresAtMs: expiryToMs(auth.expiresAt),
    refreshExpiresAtMs: expiryToMs(auth.refreshExpiresAt),
    domain: typeof auth.domain === 'string' ? auth.domain : '',
    uid: typeof identity.uid === 'string' ? identity.uid : '',
    enterpriseId: typeof identity.enterpriseId === 'string' ? identity.enterpriseId : undefined,
    nickname: typeof identity.nickname === 'string' ? identity.nickname : undefined,
    source: 'desktop',
    authPath,
  };
}

module.exports = { readCredential, desktopAuthCandidates, electronCandidates };
