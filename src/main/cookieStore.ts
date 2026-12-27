import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Platform } from './types';
import { qqCredential } from './services/qqSession';

interface CookieRecord {
  /** 原始 Cookie 头字符串，例如 `MUSIC_U=xxx; __csrf=yyy`。 */
  cookies: string;
  token?: string;
  nickname?: string;
  updatedAt: number;
}

const COOKIE_ATTRS = new Set([
  'max-age',
  'expires',
  'domain',
  'path',
  'httponly',
  'secure',
  'samesite',
  'priority',
]);

/**
 * 归一化 Cookie 头：去属性（Max-Age/Domain/Path 等）、去空白、去重（后者覆盖前者），
 * 只保留 `name=value` 对。
 */
export function normalizeCookieHeader(input: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(input ?? '').split(/;\s*(?=\w+=)/)) {
    const seg = part.trim();
    if (!seg) continue;
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    const rawName = seg.slice(0, eq).trim();
    const name = rawName.toLowerCase();
    if (!name || COOKIE_ATTRS.has(name)) continue;
    const value = seg.slice(eq + 1).trim();
    if (!value) continue;
    if (seen.has(name)) {
      const i = out.findIndex((s) => s.slice(0, s.indexOf('=')).trim().toLowerCase() === name);
      if (i >= 0) out[i] = `${rawName}=${value}`;
      continue;
    }
    seen.add(name);
    out.push(`${rawName}=${value}`);
  }
  return out.join('; ');
}

/** CookieStore 的条目键：平台，外加汽水车机协议的独立票据（和汽水 PC 扫码登录的 qishui 条目互不覆盖）。 */
export type CookieKey = Platform | 'qishui-car';

export type CookieValidation = { ok: true } | { ok: false; error: string };

/** 平台 Cookie 有效性校验（不探测，仅结构检查）。 */
export function validatePlatformCookie(platform: Platform, normalized: string): CookieValidation {
  if (!normalized) return { ok: false, error: 'cookie 为空' };
  const pairs = new Map(
    normalized.split(';').map((s) => {
      const eq = s.indexOf('=');
      return [s.slice(0, eq).trim().toLowerCase(), s.slice(eq + 1).trim()];
    }),
  );
  if (platform === 'netease') {
    if (!pairs.get('music_u')) {
      return { ok: false, error: 'INVALID_NETEASE_COOKIE: cookie 缺少 MUSIC_U' };
    }
    return { ok: true };
  }
  if (platform === 'qq') {
    const credential=qqCredential(normalized);
    if (credential.uin==='0') return { ok: false, error: 'INVALID_QQ_COOKIE: cookie 缺少有效音乐账号（uin / wxuin / musicid）' };
    if (!credential.key) {
      return {
        ok: false,
        error: 'INVALID_QQ_COOKIE: 缺少音乐播放票据（qm_keyst / qqmusic_key / music_key / musickey / wxskey），网页或OAuth票据不能替代',
      };
    }
    return { ok: true };
  }
  if (platform === 'kuwo') {
    // 酷我网页登录：userid 为非零数字，且 sid 或 websid 至少有一个。
    const userid = pairs.get('userid') ?? '';
    if (!/^\d+$/.test(userid) || /^0+$/.test(userid)) {
      return { ok: false, error: 'INVALID_KUWO_COOKIE: cookie 缺少有效的 userid' };
    }
    if (!pairs.get('sid') && !pairs.get('websid')) {
      return { ok: false, error: 'INVALID_KUWO_COOKIE: cookie 缺少 sid / websid' };
    }
    return { ok: true };
  }
  if (platform === 'bodian') {
    // 波点扫码登录：uid 为非零数字，token 非空。
    const uid = pairs.get('uid') ?? '';
    if (!/^\d+$/.test(uid) || /^0+$/.test(uid)) {
      return { ok: false, error: 'INVALID_BODIAN_COOKIE: cookie 缺少有效的 uid' };
    }
    if (!pairs.get('token')) {
      return { ok: false, error: 'INVALID_BODIAN_COOKIE: cookie 缺少 token' };
    }
    return { ok: true };
  }
  return { ok: true };
}

/** 由 Electron 主进程注入（app.getPath('userData')），Node 环境默认 ~/.music-nebula。 */
let dataDir = process.env.NEBULA_DATA_DIR || path.join(os.homedir(), '.music-nebula');

export function setCookieDataDir(dir: string): void {
  dataDir = dir;
}

/** 可选的本地加解密器（Electron 主进程注入 safeStorage；Node 回归测试留空自动退回明文）。 */
export interface CookieCipher {
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

let defaultCipher: CookieCipher | null = null;

export function setCookieCipher(cipher: CookieCipher | null): void {
  defaultCipher = cipher;
}

const ENCRYPTED_FORMAT = 'safeStorage-v1';

/**
 * 平台 Cookie/Token 隔离与持久化：
 * - 按平台分桶存储，互不串扰；
 * - 写入采用「临时文件 + rename」原子替换，权限收紧为 0600，避免半写损坏；
 * - Electron 环境下经 safeStorage（DPAPI / Keychain / libsecret）加密落盘，并向后兼容旧明文无缝升级。
 */
export class CookieStore {
  private file: string;
  private cipher: CookieCipher | null;
  private data: Partial<Record<CookieKey, CookieRecord>> = {};
  private listeners = new Set<(platform: CookieKey) => void>();
  onChange(fn: (platform: CookieKey) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  constructor(filePath?: string, cipher?: CookieCipher | null) {
    this.file = filePath || path.join(dataDir, 'cookies.json');
    this.cipher = cipher === undefined ? defaultCipher : cipher;
    this.load();
  }

  set(platform: CookieKey, cookies: string, token?: string, nickname?: string): void {
    // Spotify / YouTube Music 存的是访问令牌（Bearer），不是 Cookie 头；Apple Music 只存一条「page-session」标记（登录态在页面分区里）；汽水车机票据是一段 JSON；按 Cookie 格式清洗会把它们洗成空串。
    const normalized = platform === 'spotify' || platform === 'ytmusic' || platform === 'applemusic' || platform === 'qishui-car' ? String(cookies || '').trim() : normalizeCookieHeader(cookies);
    this.data[platform] = {
      cookies: normalized,
      token,
      nickname,
      updatedAt: Date.now(),
    };
    this.save();
    this.listeners.forEach(fn => fn(platform));
  }

  get(platform: CookieKey): CookieRecord | undefined {
    return this.data[platform];
  }

  /** 生成可直接写入请求头的 Cookie 字符串。 */
  getHeader(platform: CookieKey): string | undefined {
    const raw = this.data[platform]?.cookies;
    if (!raw) return undefined;
    // ||| delimiter used for KuGoo-safe storage (KuGoo value contains & separators)
    if (raw.includes('|||')) {
      return raw.split('|||').join('; ');
    }
    return raw;
  }

  has(platform: CookieKey): boolean {
    return !!this.data[platform]?.cookies;
  }

  clear(platform: CookieKey): void {
    delete this.data[platform];
    this.save();
    this.listeners.forEach(fn => fn(platform));
  }

  get filePath(): string {
    return this.file;
  }

  private load(): void {
    try {
      const raw = fs.readFileSync(this.file, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { __lyraeEncrypted?: unknown }).__lyraeEncrypted === ENCRYPTED_FORMAT &&
        typeof (parsed as { payload?: unknown }).payload === 'string'
      ) {
        if (!this.cipher) {
          this.data = {};
          return;
        }
        const plain = this.cipher.decrypt((parsed as { payload: string }).payload);
        const decoded = JSON.parse(plain) as unknown;
        this.data =
          decoded && typeof decoded === 'object' && !Array.isArray(decoded)
            ? (decoded as Partial<Record<CookieKey, CookieRecord>>)
            : {};
        return;
      }
      this.data =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Partial<Record<CookieKey, CookieRecord>>)
          : {};
      // 读到旧版明文文件且当前加密器可用时，顺手原地加密升级落盘
      if (this.cipher && Object.keys(this.data).length > 0) this.save();
    } catch {
      this.data = {};
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      const plain = JSON.stringify(this.data, null, 2);
      let out = plain;
      if (this.cipher) {
        try {
          out = JSON.stringify({ __lyraeEncrypted: ENCRYPTED_FORMAT, payload: this.cipher.encrypt(plain) }, null, 2);
        } catch {
          // 极端环境加密失败时退回明文，至少不丢用户登录态
          out = plain;
        }
      }
      fs.writeFileSync(tmp, out, { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      console.warn('[CookieStore] 保存失败:');
    }
  }
}
