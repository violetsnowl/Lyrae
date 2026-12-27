/**
 * 更新清单签名（说明见 electron/updateSignature.cjs）。
 *
 *   node scripts/update-sign.mjs keygen --out <仓库外的目录>   生成一对钥匙：私钥写进文件，公钥打印出来
 *   node scripts/update-sign.mjs sign --dir <资产目录>          给 latest.yml / latest-linux.yml 签名，签完立刻验一遍
 *   node scripts/update-sign.mjs verify --dir <资产目录>        只验
 *   node scripts/update-sign.mjs check-key                      核对私钥和软件里内置的公钥是不是一对（发版流程一开头就跑）
 *
 * 私钥从环境变量 LYRAE_UPDATE_KEY 读（PEM 全文），不接受命令行参数，免得留在命令历史和日志里。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { UPDATE_PUBLIC_KEYS, FIELD, signedPayload, signedLatestPayload, verifyUpdateInfo, verifyLatestJson } = require('../electron/updateSignature.cjs');

/** 走自动更新的清单；Mac 不自动换包，latest-mac.yml 不用签。 */
export const SIGNED_MANIFESTS = ['latest.yml', 'latest-linux.yml'];

/**
 * 读 electron-builder 写出的清单，只取要签的几个字段。发版任务里不装依赖，所以不用 YAML 库；
 * 只认固定的写法，出现引号等没见过的形式就报错（回归会和软件里真正用的 js-yaml 比对）。
 */
export function readManifest(text) {
  const lines = text.split(/\r?\n/);
  const plain = (re) => lines.map((l) => re.exec(l)?.[1]).filter(Boolean);
  const [version] = plain(/^version: ([\w.+-]+)$/);
  const urls = plain(/^ {2}- url: ([\w.+-]+)$/);
  const hashes = plain(/^ {4}sha512: ([A-Za-z0-9+/=]+)$/);
  const items = lines.filter((l) => /^\s*- /.test(l)).length;
  if (!version || !urls.length || urls.length !== hashes.length || urls.length !== items) throw new Error('清单的写法和预期不同，没法签');
  const [signature] = plain(new RegExp(`^${FIELD}: ([A-Za-z0-9+/=]+)$`));
  return { version, files: urls.map((url, i) => ({ url, sha512: hashes[i] })), ...(signature ? { [FIELD]: signature } : {}) };
}

export function generateKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return { privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }), publicB64: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}

/** 读私钥。从网页粘贴 Secret 时换行可能丢掉或变成空格，所以只取中间那段内容重新拼，不要求格式完好。 */
export function loadPrivateKey(text) {
  const body = String(text ?? '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  try {
    const key = crypto.createPrivateKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType === 'ed25519') return key;
  } catch {
    /* 下面统一报错；不带出原始错误，免得把内容写进日志 */
  }
  throw new Error('私钥读不出来：应是 keygen 生成的 lyrae-update-private.pem 全文');
}

/** 私钥对应的公钥是否在内置名单里。 */
export function keyMatches(text, keys = UPDATE_PUBLIC_KEYS) {
  return keys.includes(crypto.createPublicKey(loadPrivateKey(text)).export({ format: 'der', type: 'spki' }).toString('base64'));
}

/** 给一份清单文本补上签名行（已有就换掉）。先核对安装包文件与清单里的 sha512 一致，再签。 */
export function signManifest(text, { privatePem, dir }) {
  const body = text.split(/\r?\n/).filter((l) => !l.startsWith(`${FIELD}:`)).join('\n').trimEnd();
  const info = readManifest(body);
  const payload = signedPayload(info);
  if (!payload) throw new Error('清单里缺少版本号、文件列表或 sha512');
  for (const f of info.files) {
    const file = path.join(dir, path.basename(f.url));
    const actual = crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
    if (actual !== f.sha512) throw new Error(`${path.basename(file)} 和清单里的 sha512 对不上`);
  }
  return `${body}\n${FIELD}: ${crypto.sign(null, payload, loadPrivateKey(privatePem)).toString('base64')}\n`;
}

/** 给 latest.json 对象补上 Ed25519 签名字段（不改原对象）。 */
export function signLatestJson(json, { privatePem }) {
  const clean = { ...json };
  delete clean[FIELD];
  const payload = signedLatestPayload(clean);
  if (!payload) throw new Error('latest.json 缺少合法版本号或下载地址，没法签');
  return { ...clean, [FIELD]: crypto.sign(null, payload, loadPrivateKey(privatePem)).toString('base64') };
}

/** 逐份验清单（若目录存在 latest.json 也一并验签）；有问题就抛错。 */
export function verifyManifests(dir, keys = UPDATE_PUBLIC_KEYS) {
  for (const name of SIGNED_MANIFESTS) {
    const problem = verifyUpdateInfo(readManifest(fs.readFileSync(path.join(dir, name), 'utf8')), keys);
    if (problem) throw new Error(`${name}：${problem}`);
  }
  const latestFile = path.join(dir, 'latest.json');
  if (fs.existsSync(latestFile)) {
    const parsed = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
    const problem = verifyLatestJson(parsed, keys);
    if (problem) throw new Error(`latest.json：${problem}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const val = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const fail = (msg) => {
    console.error(`[更新签名] ✘ ${msg}`);
    process.exit(1);
  };
  if (cmd === 'keygen') {
    const out = path.resolve(val('--out') || fail('缺少 --out <仓库外的目录>'));
    if (!path.relative(root, out).startsWith('..') && !path.isAbsolute(path.relative(root, out))) fail('私钥不能放在仓库里');
    const file = path.join(out, 'lyrae-update-private.pem');
    if (fs.existsSync(file)) fail(`${file} 已存在，不覆盖`);
    const keys = generateKeys();
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(file, keys.privatePem, { mode: 0o600 });
    console.log(`[更新签名] 私钥已写到 ${file}\n[更新签名] 公钥（填进 electron/updateSignature.cjs）：${keys.publicB64}`);
  } else if (cmd === 'check-key') {
    const text = String(process.env.LYRAE_UPDATE_KEY || '').trim();
    if (!text) fail('没有读到私钥：仓库 Settings → Secrets and variables → Actions 里缺 LYRAE_UPDATE_KEY');
    let ok = false;
    try {
      ok = keyMatches(text);
    } catch (err) {
      fail(err.message);
    }
    if (!ok) fail('私钥和软件里内置的公钥不是一对，用它签的更新软件不会认');
    console.log('[更新签名] ✔ 私钥和软件里的公钥是一对');
  } else if (cmd === 'sign' || cmd === 'verify') {
    const dir = path.resolve(val('--dir') || fail('缺少 --dir <资产目录>'));
    try {
      if (cmd === 'sign') {
        const privatePem = String(process.env.LYRAE_UPDATE_KEY || '').trim();
        if (!privatePem) fail('缺少环境变量 LYRAE_UPDATE_KEY（私钥 PEM 全文）');
        for (const name of SIGNED_MANIFESTS) {
          const file = path.join(dir, name);
          fs.writeFileSync(file, signManifest(fs.readFileSync(file, 'utf8'), { privatePem, dir }));
        }
        const latestFile = path.join(dir, 'latest.json');
        if (fs.existsSync(latestFile)) {
          const raw = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
          fs.writeFileSync(latestFile, JSON.stringify(signLatestJson(raw, { privatePem }), null, 2) + '\n', 'utf8');
        }
      }
      verifyManifests(dir);
    } catch (err) {
      fail(err.message);
    }
    console.log(`[更新签名] ✔ ${SIGNED_MANIFESTS.join('、')} ${cmd === 'sign' ? '已签名并验过' : '签名正确'}`);
  } else fail('用法：keygen --out <目录> | check-key | sign --dir <目录> | verify --dir <目录>');
}
