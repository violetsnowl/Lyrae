// 更新清单的签名：latest.yml / latest-linux.yml 里多一行 lyraeSignature，由发版流程用私钥签（scripts/update-sign.mjs），
// 软件用内置公钥验过才下载。签的是「版本号 + 每个安装包的文件名和 sha512」；安装包本身是否与 sha512 一致由 electron-updater 核对，
// 所以换掉清单、换掉安装包、或两样一起换，都过不了。存放更新的桶、域名、上传令牌即使被人拿到，也推不了假的更新。
'use strict';

const crypto = require('node:crypto');

/**
 * 内置公钥（Ed25519，SPKI DER 的 base64），任一把验过即可；没有签名或签名不对的更新一律不装。
 * 换钥匙时先发一版两把都认的，等大家升上来再停用旧的，直接换掉会让已装的软件收不到更新。私钥在仓库 Secret LYRAE_UPDATE_KEY 里。
 */
const UPDATE_PUBLIC_KEYS = [
  'MCowBQYDK2VwAyEASMRUmYWKy/3u3IPoxwVblNvHxgD4Rc8Uh6y9fVY5a7c=', // 2026-12-22
];

const FIELD = 'lyraeSignature';
const SHA512_B64 = /^[A-Za-z0-9+/]{86}==$/;

/** 被签名的内容；清单里缺版本号、文件列表或 sha512 就返回 null。 */
function signedPayload(info) {
  if (!info || typeof info.version !== 'string' || !Array.isArray(info.files) || !info.files.length) return null;
  const lines = [];
  for (const f of info.files) {
    if (!f || typeof f.url !== 'string' || !f.url || /[\r\n]/.test(f.url) || typeof f.sha512 !== 'string' || !SHA512_B64.test(f.sha512)) return null;
    lines.push(`${f.sha512} ${f.url}`);
  }
  return Buffer.from(['lyrae-update-v1', info.version, ...lines.sort()].join('\n'), 'utf8');
}

/** Mac / 官网读的 latest.json 被签名内容：版本号 + 发布页 + 按键排序的各平台下载地址。 */
function signedLatestPayload(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (typeof json.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(json.version)) return null;
  const page = typeof json.page === 'string' ? json.page : '';
  if (/[\r\n]/.test(page)) return null;
  const filesObj = json.files && typeof json.files === 'object' && !Array.isArray(json.files) ? json.files : {};
  const entries = [];
  for (const [k, v] of Object.entries(filesObj)) {
    if (typeof v !== 'string' || !v || /[\r\n]/.test(k) || /[\r\n]/.test(v)) return null;
    entries.push(`${k} ${v}`);
  }
  if (!page && !entries.length) return null;
  return Buffer.from(['lyrae-latest-v1', json.version, page, ...entries.sort()].join('\n'), 'utf8');
}

const publicKeyOf = (b64) => crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });

/** 验清单的签名。返回 null 表示通过，否则是原因。 */
function verifyUpdateInfo(info, keys = UPDATE_PUBLIC_KEYS) {
  const payload = signedPayload(info);
  if (!payload) return '更新清单不完整';
  const sig = info[FIELD];
  if (typeof sig !== 'string' || !sig) return '更新清单没有签名';
  const raw = Buffer.from(sig, 'base64');
  for (const key of keys) {
    try {
      if (crypto.verify(null, payload, publicKeyOf(key), raw)) return null;
    } catch {
      /* 这把公钥用不了，试下一把 */
    }
  }
  return '更新清单的签名不对';
}

/** 验 latest.json 的签名。返回 null 表示通过，否则是原因。 */
function verifyLatestJson(json, keys = UPDATE_PUBLIC_KEYS) {
  const payload = signedLatestPayload(json);
  if (!payload) return 'latest.json 不完整';
  const sig = json[FIELD];
  if (typeof sig !== 'string' || !sig) return 'latest.json 没有签名';
  const raw = Buffer.from(sig, 'base64');
  for (const key of keys) {
    try {
      if (crypto.verify(null, payload, publicKeyOf(key), raw)) return null;
    } catch {
      /* 这把公钥用不了，试下一把 */
    }
  }
  return 'latest.json 的签名不对';
}

module.exports = { UPDATE_PUBLIC_KEYS, FIELD, signedPayload, signedLatestPayload, verifyUpdateInfo, verifyLatestJson };
