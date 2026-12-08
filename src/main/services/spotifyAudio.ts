import { createDecipheriv, randomBytes } from 'node:crypto';
import type http from 'node:http';
import { Readable, Transform } from 'node:stream';
import { createRequire } from 'node:module';
import type { CookieStore } from '../cookieStore';
import { looksLikeAudio } from '../audioProbe';
import { requestScope } from '../requestScope';

/**
 * Spotify 加密音频固定 AES-128-CTR 初始向量（librespot 协议公开常量，大端 128 位计数器）。
 * 明文仅在内存中按 HTTP Range 实时流式解密并交回本地 `<audio>`，不落盘明文也不暴露密钥。
 */
export const SPOTIFY_AUDIO_AES_IV_HEX = '72e067fbddcbcf77ebe8bc643f630d93';
const SPOTIFY_AES_IV_BIGINT = BigInt(`0x${SPOTIFY_AUDIO_AES_IV_HEX}`);
const UINT128_MASK = (1n << 128n) - 1n;

/** Spotify Ogg Vorbis 加密文件头部默认带 167 字节自定义页（随后是标准 OggS）。 */
export const SPOTIFY_OGG_DEFAULT_HEADER_BYTES = 167;
/** 主进程内部虚拟地址协议：由 AudioProxy.urlFor 转为 127.0.0.1 本地解密流路由，绝不把 CDN/密钥发往渲染进程。 */
export const SPOTIFY_STREAM_PREFIX = 'spotify-stream://';
export const SPOTIFY_STREAM_PATH = '/api/spotify-audio/';

const SESSION_CONNECT_TIMEOUT_MS = 20_000;
const RESOLVE_FILE_TIMEOUT_MS = 18_000;
const CDN_HEAD_TIMEOUT_MS = 12_000;
const CDN_STREAM_TIMEOUT_MS = 30_000;
const ENTRY_TTL_MS = 10 * 60_000;
const FREE_TIER_COOLDOWN_MS = 30 * 60_000;
const MAX_ENTRIES = 32;
/**
 * 登录后自检用的公开曲目（2026-12-08 经 open.spotify.com oEmbed 核对：Never Gonna Give You Up / Mr. Brightside / Shape of You）。
 * 只向 Spotify 要一次音频密钥、不读音频；某首在当前区域不可播就换下一首。
 */
export const SPOTIFY_PROBE_TRACK_IDS = ['4uLU6hMCjMI75M1A2tKUQC', '3n3Ppam7vgaVa1iaRUc9Lp', '7qiZfU4dY1lWllzX7mPBI3'] as const;

/**
 * 这个账号能否在 Lyrae 里直接播放 Spotify 音源（给账号面板与播放引导）：
 * ok 能（至少成功拿到过一次密钥）；refused Spotify 拒发音频密钥（账号级限制，多见于 2024 年底后注册与家庭 / Duo 共享账号，
 * librespot 上游 #1649 未解）；free 免费账号；reauth 登录缺播放权限；unsupported 本机无原生模块；unknown 还没确认或暂时连不上。
 */
export type SpotifyDirectPlayStatus = 'ok' | 'refused' | 'free' | 'reauth' | 'unsupported' | 'unknown';

export interface LibrespotResolveResult {
  cdnUrl: string;
  keyHex: string;
  format: string;
}

export interface LibrespotSessionLike {
  resolveAudioFileAsync(opts: { uri: string; bitrate?: number }): Promise<LibrespotResolveResult>;
  close(): Promise<void> | void;
}

export interface LibrespotModuleLike {
  createSession(opts: {
    accessToken?: string;
    clientId?: string;
    deviceName?: string;
  }): Promise<LibrespotSessionLike>;
  setLogLevel?(level: string): void;
}

export type SpotifyAudioErrorKind =
  | 'native-unavailable'
  | 'premium-required'
  | 'key-refused'
  | 'reauth-required'
  | 'track-unavailable'
  | 'network';

export interface SpotifyResolvedStream {
  url: string;
  quality: 'standard' | 'high';
  level: 'standard' | 'high';
  format: string;
  mime: string;
  plainLength: number;
  expiresAt: number;
}

interface AudioTicketEntry {
  ticketId: string;
  trackId: string;
  bitrate: 160 | 320;
  cdnUrl: string;
  keyHex: string;
  format: string;
  mime: string;
  headerOffset: number;
  rawLength: number;
  plainLength: number;
  expiresAt: number;
  refreshing?: Promise<boolean>;
}

/** 计算加密文件偏移 rawByteOffset 所在 16 字节块的 AES-128-CTR 计数器 IV（大端）。 */
export function computeSpotifyCtrIv(rawByteOffset: number): Buffer {
  const safe = Math.max(0, Math.floor(rawByteOffset));
  const blockIndex = BigInt(Math.floor(safe / 16));
  const counter = (SPOTIFY_AES_IV_BIGINT + blockIndex) & UINT128_MASK;
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(counter >> 64n, 0);
  iv.writeBigUInt64BE(counter & 0xffffffffffffffffn, 8);
  return iv;
}

/** 对加密文件从 rawByteOffset 开始的一段字节做 AES-128-CTR 解密（支持任意非 16 字节对齐偏移）。 */
export function decryptSpotifySlice(keyHex: string, rawByteOffset: number, encrypted: Buffer): Buffer {
  if (!/^[0-9a-fA-F]{32}$/.test(keyHex)) throw new Error('无效的 Spotify 音频密钥');
  const safe = Math.max(0, Math.floor(rawByteOffset));
  const decipher = createDecipheriv('aes-128-ctr', Buffer.from(keyHex, 'hex'), computeSpotifyCtrIv(safe));
  const skip = safe % 16;
  if (skip > 0) decipher.update(Buffer.alloc(skip));
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

/** 构造流式 AES-128-CTR 解密 Transform，支持从任意加密文件偏移 rawByteOffset 开始吐出最多 maxBytes 字节。 */
export function createSpotifyDecryptTransform(keyHex: string, rawByteOffset: number, maxBytes?: number): Transform {
  if (!/^[0-9a-fA-F]{32}$/.test(keyHex)) throw new Error('无效的 Spotify 音频密钥');
  const safe = Math.max(0, Math.floor(rawByteOffset));
  const decipher = createDecipheriv('aes-128-ctr', Buffer.from(keyHex, 'hex'), computeSpotifyCtrIv(safe));
  const skip = safe % 16;
  if (skip > 0) decipher.update(Buffer.alloc(skip));
  let remaining = typeof maxBytes === 'number' && Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : Infinity;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      try {
        if (remaining <= 0) {
          callback();
          return;
        }
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        remaining -= slice.length;
        const out = decipher.update(slice);
        if (out.length) this.push(out);
        callback();
      } catch (err) {
        callback(err instanceof Error ? err : new Error(String(err)));
      }
    },
    flush(callback) {
      try {
        const tail = decipher.final();
        if (tail.length && remaining > 0) this.push(tail.subarray(0, remaining));
        callback();
      } catch (err) {
        callback(err instanceof Error ? err : new Error(String(err)));
      }
    },
  });
}

export function isSpotifyOggFormat(format: string): boolean {
  return /^OGG_VORBIS/i.test(String(format || ''));
}

export function spotifyMimeForFormat(format: string): string {
  const f = String(format || '').toUpperCase();
  if (f.startsWith('OGG_VORBIS')) return 'audio/ogg';
  if (f.startsWith('MP3_')) return 'audio/mpeg';
  if (f.startsWith('AAC_') || f.startsWith('MP4_') || f.startsWith('XHE_AAC')) return 'audio/mp4';
  if (f.startsWith('FLAC_')) return 'audio/flac';
  return 'audio/ogg';
}

export function spotifyBitrateForQuality(quality?: string): 160 | 320 {
  const q = String(quality || '').trim().toLowerCase();
  if (q === 'standard' || q === '128' || q === '128k' || q === 'sq' || q === '96') return 160;
  return 320;
}

export function spotifyLevelFromFormat(format: string, requestedBitrate: 160 | 320): 'standard' | 'high' {
  const f = String(format || '').toUpperCase();
  if (f.includes('320') || f.includes('256')) return 'high';
  if (f.includes('160') || f.includes('96')) return 'standard';
  return requestedBitrate === 320 ? 'high' : 'standard';
}

export function parseByteRange(
  header: string | undefined,
  totalLength: number,
): { start: number; end: number; partial: boolean } | 'invalid' {
  if (!Number.isFinite(totalLength) || totalLength <= 0) return 'invalid';
  if (!header) return { start: 0, end: totalLength - 1, partial: false };
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m) return 'invalid';
  const [, rawStart, rawEnd] = m;
  if (!rawStart && !rawEnd) return 'invalid';
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalLength - suffix);
    end = totalLength - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalLength - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalLength || end < start) {
      return 'invalid';
    }
    if (end >= totalLength) end = totalLength - 1;
  }
  return { start, end, partial: true };
}

export function parseContentRange(header: string | null): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total) || total <= 0 || end < start) return null;
  return { start, end, total };
}

export function classifyLibrespotError(err: unknown): SpotifyAudioErrorKind {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  if (msg.includes('premiumaccountrequired') || msg.includes('premium required') || msg.includes('not premium')) {
    return 'premium-required';
  }
  // Spotify 拒发音频密钥：librespot 报 `audio key unavailable: Error { kind: Unavailable, error: AesKey }`，
  // 其他实现报 `audio key 0 1` / `failed retrieving aes key`。会话能建、换哪首都一样，是账号级限制，重连无用。
  if (msg.includes('audio key') || msg.includes('aeskey') || msg.includes('aes key')) {
    return 'key-refused';
  }
  if (
    msg.includes('track is unavailable') ||
    msg.includes('no audio files available') ||
    msg.includes('invalid spotify')
  ) {
    return 'track-unavailable';
  }
  if (
    msg.includes('badcredentials') ||
    msg.includes('invalid_token') ||
    msg.includes('invalid scope') ||
    msg.includes('insufficient') ||
    msg.includes('unauthorized') ||
    msg.includes('access denied') ||
    msg.includes('status 401') ||
    msg.includes('status 403')
  ) {
    return 'reauth-required';
  }
  return 'network';
}

export function ticketIdFromSpotifyUrl(raw: string): string | null {
  if (!raw) return null;
  if (raw.startsWith(SPOTIFY_STREAM_PREFIX)) {
    const id = raw.slice(SPOTIFY_STREAM_PREFIX.length);
    return /^[a-f0-9]{24,64}$/i.test(id) ? id : null;
  }
  try {
    const u = new URL(raw);
    if (u.hostname === '127.0.0.1' && u.pathname.startsWith(SPOTIFY_STREAM_PATH)) {
      const id = u.pathname.slice(SPOTIFY_STREAM_PATH.length);
      return /^[a-f0-9]{24,64}$/i.test(id) ? id : null;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function defaultLoadLibrespot(): LibrespotModuleLike | null {
  try {
    // 经 createRequire 懒加载：esbuild 标记 --external:@lox-audioserver/node-librespot 后运行时从 node_modules 解析。
    const req = typeof require === 'function' ? require : createRequire(__filename);
    const mod = req('@lox-audioserver/node-librespot') as Partial<LibrespotModuleLike> | null;
    if (!mod || typeof mod.createSession !== 'function') return null;
    try {
      mod.setLogLevel?.('warn');
    } catch {
      /* 忽略日志等级设置失败 */
    }
    return mod as LibrespotModuleLike;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[SpotifyAudio] 原生播放模块不可用（将自动走跨平台兜底）: ${reason}`);
    return null;
  }
}

function raceTimeout<T>(promise: Promise<T>, ms: number, label: string, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Error('请求已取消'));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => done(() => reject(new Error('请求已取消')));
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => done(() => reject(new Error(`${label}超时`))), ms);
    timer.unref?.();
    promise.then(
      (v) => done(() => resolve(v)),
      (e) => done(() => reject(e)),
    );
  });
}

function isAllowedCdnUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

export interface SpotifyAudioServiceOptions {
  cookies: CookieStore;
  clientId: string;
  /** 返回可用 accessToken；forceRefresh=true 时强制续期一次。 */
  ensureAccessToken: (forceRefresh?: boolean) => Promise<string | null>;
  loadNative?: () => LibrespotModuleLike | null;
  fetchFn?: typeof fetch;
  deviceName?: string;
}

/**
 * Spotify 本平台原生解密流服务：
 * - 懒加载 `@lox-audioserver/node-librespot`，仅在 Premium 账号真实播放 Spotify 曲目时建立 AP 会话；
 * - 取回 CDN URL 与 AES-128 密钥后仅存主进程内存票据表，对外吐出不含任何敏感信息的本地代理地址；
 * - 由 AudioProxy 接管 `/api/spotify-audio/<ticket>`，按 Range 边读 CDN 边解密，跳过 167 字节 Ogg 头，零明文落盘。
 */
export class SpotifyAudioService {
  private nativeMod: LibrespotModuleLike | null | undefined = undefined;
  private session: LibrespotSessionLike | null = null;
  private sessionConnecting: Promise<LibrespotSessionLike> | null = null;
  private sessionEpoch = 0;
  private entries = new Map<string, AudioTicketEntry>();
  private tier: 'unknown' | 'premium' | 'free' | 'refused' = 'unknown';
  private freeCheckedAt = 0;
  private needsReauth = false;
  private checking: Promise<SpotifyDirectPlayStatus> | null = null;
  private readonly loadNative: () => LibrespotModuleLike | null;
  private readonly fetchFn: typeof fetch;
  private readonly deviceName: string;

  constructor(private opts: SpotifyAudioServiceOptions) {
    this.loadNative = opts.loadNative ?? defaultLoadLibrespot;
    this.fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
    this.deviceName = opts.deviceName ?? 'Lyrae';
  }

  /** 当前环境与账号状态是否具备尝试直接出声的条件（不触发网络或原生加载）。 */
  canPlayDirect(): boolean {
    if (!this.opts.cookies.get('spotify')?.cookies) return false;
    if (this.nativeMod === null) return false;
    if (this.blockedTier()) return false;
    return true;
  }

  /** 冷却期内的「免费账号 / 拒发密钥」判定：期间不再去连 Spotify，直接交给跨平台兜底。 */
  private blockedTier(): 'free' | 'refused' | null {
    if (this.tier !== 'free' && this.tier !== 'refused') return null;
    return Date.now() - this.freeCheckedAt < FREE_TIER_COOLDOWN_MS ? this.tier : null;
  }

  /** 当前已知的直接播放能力（不触发网络）；还没确认过时为 unknown。 */
  directPlayStatus(): SpotifyDirectPlayStatus {
    if (!this.opts.cookies.get('spotify')?.cookies) return 'unknown';
    if (this.nativeMod === null) return 'unsupported';
    if (this.tier === 'premium') return 'ok';
    const blocked = this.blockedTier();
    if (blocked) return blocked;
    if (this.needsReauth) return 'reauth';
    return 'unknown';
  }

  /**
   * 登录后自检（单飞）：建会话并向 Spotify 要一首公开曲目的音频密钥，不读音频。
   * 结论缓存在本服务里（换号 / 退出时 reset 清空）；顺带把会话热好，第一首歌不用再等握手。
   */
  checkDirectPlay(): Promise<SpotifyDirectPlayStatus> {
    const known = this.directPlayStatus();
    if (known !== 'unknown' || !this.opts.cookies.get('spotify')?.cookies) return Promise.resolve(known);
    if (this.checking) return this.checking;
    if (!this.getNative()) return Promise.resolve(this.directPlayStatus());
    const epoch = this.sessionEpoch;
    const task = (async (): Promise<SpotifyDirectPlayStatus> => {
      for (const id of SPOTIFY_PROBE_TRACK_IDS) {
        const r = await this.resolveCdnAndKey(id, 160);
        if (epoch !== this.sessionEpoch) return 'unknown';
        if (r.ok || r.kind !== 'track-unavailable') break;
      }
      const status = this.directPlayStatus();
      console.info(`[SpotifyAudio] 登录自检：${status}`);
      return status;
    })().finally(() => {
      if (this.checking === task) this.checking = null;
    });
    this.checking = task;
    return task;
  }

  /** 已核实为 Premium（至少成功建连/取钥一次）时返回 true，供账号卡与来源列表标 VIP。 */
  isConfirmedPremium(): boolean {
    return this.tier === 'premium';
  }

  /** 是否在本次会话中检测到需要重新授权（如旧版登录未含 streaming scope）。 */
  isReauthSuggested(): boolean {
    return this.needsReauth;
  }

  /** 校验内部票据是否有效（给 SongResolver probe 回调确认用）。 */
  hasValidTicket(url: string): boolean {
    const id = ticketIdFromSpotifyUrl(url);
    if (!id) return false;
    const entry = this.entries.get(id);
    return !!entry && entry.expiresAt > Date.now();
  }

  /** 登出 / 换号时调用：关闭 librespot 会话并立刻作废全部已发出的音频地址。 */
  reset(): void {
    this.sessionEpoch++;
    this.entries.clear();
    this.tier = 'unknown';
    this.freeCheckedAt = 0;
    this.needsReauth = false;
    this.checking = null;
    this.sessionConnecting = null;
    const s = this.session;
    this.session = null;
    if (s) {
      try {
        void Promise.resolve(s.close()).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }

  dispose(): void {
    this.reset();
  }

  private getNative(): LibrespotModuleLike | null {
    if (this.nativeMod !== undefined) return this.nativeMod;
    this.nativeMod = this.loadNative();
    return this.nativeMod;
  }

  private dropSession(expectedEpoch: number): void {
    if (expectedEpoch !== this.sessionEpoch) return;
    const s = this.session;
    this.session = null;
    this.sessionConnecting = null;
    if (s) {
      try {
        void Promise.resolve(s.close()).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }

  private async ensureSession(forceRefreshToken = false, signal?: AbortSignal): Promise<LibrespotSessionLike> {
    if (!forceRefreshToken && this.session) return this.session;
    if (!forceRefreshToken && this.sessionConnecting) {
      return raceTimeout(this.sessionConnecting, SESSION_CONNECT_TIMEOUT_MS, 'Spotify 音频会话连接', signal);
    }
    const mod = this.getNative();
    if (!mod) throw new Error('native-unavailable');
    const epoch = this.sessionEpoch;
    if (forceRefreshToken) this.dropSession(epoch);

    const connecting = (async () => {
      const t0 = Date.now();
      const token = await this.opts.ensureAccessToken(forceRefreshToken);
      if (!token) throw new Error('unauthorized: missing spotify access token');
      const tToken = Date.now() - t0;
      let sess: LibrespotSessionLike;
      try {
        sess = await raceTimeout(
          mod.createSession({
            accessToken: token,
            clientId: this.opts.clientId,
            deviceName: this.deviceName,
          }),
          SESSION_CONNECT_TIMEOUT_MS,
          'Spotify 音频会话连接',
        );
      } catch (err) {
        console.warn(`[SpotifyAudio] 会话建立失败：令牌 ${tToken}ms，连接 ${Date.now() - t0 - tToken}ms，${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
        throw err;
      }
      console.info(`[SpotifyAudio] 会话已建立：令牌 ${tToken}ms，连接 ${Date.now() - t0 - tToken}ms`);
      if (epoch !== this.sessionEpoch) {
        try {
          void Promise.resolve(sess.close()).catch(() => {});
        } catch {
          /* ignore */
        }
        throw new Error('会话已重置');
      }
      this.session = sess;
      return sess;
    })();

    this.sessionConnecting = connecting;
    try {
      return await raceTimeout(connecting, SESSION_CONNECT_TIMEOUT_MS, 'Spotify 音频会话连接', signal);
    } finally {
      if (this.sessionConnecting === connecting) this.sessionConnecting = null;
    }
  }

  private async resolveCdnAndKey(
    trackId: string,
    bitrate: 160 | 320,
    signal?: AbortSignal,
  ): Promise<{ ok: true; file: LibrespotResolveResult } | { ok: false; kind: SpotifyAudioErrorKind; message: string }> {
    const uri = `spotify:track:${trackId}`;
    let retried = false;
    let refreshedToken = false;

    while (true) {
      const epoch = this.sessionEpoch;
      let step = '等待会话';
      const t0 = Date.now();
      try {
        const sess = await this.ensureSession(refreshedToken, signal);
        step = '解析音源';
        const tSession = Date.now() - t0;
        const file = await raceTimeout(
          sess.resolveAudioFileAsync({ uri, bitrate }),
          RESOLVE_FILE_TIMEOUT_MS,
          'Spotify 音源解析',
          signal,
        );
        console.info(`[SpotifyAudio] 音源已解析：等会话 ${tSession}ms，解析 ${Date.now() - t0 - tSession}ms，格式 ${file?.format ?? '?'}`);
        if (!file?.cdnUrl || !isAllowedCdnUrl(file.cdnUrl) || !/^[0-9a-fA-F]{32}$/.test(file.keyHex || '')) {
          return { ok: false, kind: 'track-unavailable', message: 'Spotify 返回的音频参数无效' };
        }
        this.tier = 'premium';
        this.needsReauth = false;
        return { ok: true, file };
      } catch (err) {
        if (signal?.aborted) {
          console.warn(`[SpotifyAudio] 取链被取消（播放超时预算用完）：卡在「${step}」${Date.now() - t0}ms`);
          return { ok: false, kind: 'network', message: '请求已取消' };
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[SpotifyAudio] 「${step}」失败 ${Date.now() - t0}ms：${msg.slice(0, 160)}`);
        if (msg === 'native-unavailable') {
          return { ok: false, kind: 'native-unavailable', message: '当前系统不支持 Spotify 原生音频模块' };
        }
        const kind = classifyLibrespotError(err);
        if (kind === 'premium-required') {
          this.tier = 'free';
          this.freeCheckedAt = Date.now();
          this.dropSession(epoch);
          console.warn('[SpotifyAudio] 当前账号为 Spotify 免费版，直出音频仅支持 Premium 会员，将回落其他平台');
          return { ok: false, kind, message: 'Spotify 直接播放仅支持 Premium 会员' };
        }
        if (kind === 'key-refused') {
          // 账号级限制：会话本身是好的，不断开、不重试（以前当网络抖动重连，白白耗光播放预算）
          this.tier = 'refused';
          this.freeCheckedAt = Date.now();
          console.warn('[SpotifyAudio] Spotify 拒绝向这个账号发放音频密钥，将由其他平台接力播放');
          return { ok: false, kind, message: 'Spotify 未向这个账号开放第三方播放' };
        }
        if (kind === 'track-unavailable') {
          return { ok: false, kind, message: '该曲目在 Spotify 暂不可播' };
        }
        if (kind === 'reauth-required') {
          this.dropSession(epoch);
          if (!refreshedToken) {
            refreshedToken = true;
            continue;
          }
          this.needsReauth = true;
          console.warn('[SpotifyAudio] 授权范围不足或令牌被拒，请退出 Spotify 后重新授权一次');
          return { ok: false, kind, message: 'Spotify 授权需要更新，请退出后重新登录' };
        }
        // network / stale session: 重建会话重试一次
        this.dropSession(epoch);
        if (!retried) {
          retried = true;
          continue;
        }
        console.warn(`[SpotifyAudio] 解析音频失败: ${msg.slice(0, 140)}`);
        return { ok: false, kind: 'network', message: 'Spotify 音频服务暂时不可用' };
      }
    }
  }

  /** 向 CDN 探读前 512 字节并原地解密核对音频魔数（确定 Ogg 头偏移与精确明文长度）。 */
  private async probeEncryptedHead(
    cdnUrl: string,
    keyHex: string,
    format: string,
    signal?: AbortSignal,
  ): Promise<{ headerOffset: number; rawLength: number; plainLength: number } | null> {
    const ac = new AbortController();
    const onParentAbort = () => ac.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => ac.abort(), CDN_HEAD_TIMEOUT_MS);
    timer.unref?.();
    try {
      const res = await this.fetchFn(cdnUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-511', Accept: '*/*' },
        redirect: 'follow',
        signal: ac.signal,
      });
      if (res.status !== 206 && res.status !== 200) {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        return null;
      }
      let rawLength = 0;
      if (res.status === 206) {
        const cr = parseContentRange(res.headers.get('content-range'));
        if (!cr || cr.start !== 0) {
          try { await res.body?.cancel?.(); } catch { /* ignore */ }
          return null;
        }
        rawLength = cr.total;
      } else {
        rawLength = Number(res.headers.get('content-length') || 0);
      }

      const chunks: Buffer[] = [];
      let collected = 0;
      if (res.body && typeof (res.body as ReadableStream<Uint8Array>).getReader === 'function') {
        const reader = (res.body as ReadableStream<Uint8Array>).getReader();
        try {
          while (collected < 512) {
            const { value, done } = await reader.read();
            if (done || !value) break;
            const buf = Buffer.from(value);
            const take = buf.subarray(0, Math.min(buf.length, 512 - collected));
            chunks.push(take);
            collected += take.length;
          }
        } finally {
          void reader.cancel().catch(() => {});
        }
      } else {
        const ab = await res.arrayBuffer();
        const buf = Buffer.from(ab);
        if (!rawLength) rawLength = buf.length;
        chunks.push(buf.subarray(0, 512));
      }

      const encryptedHead = Buffer.concat(chunks);
      if (encryptedHead.length < 32 || !Number.isFinite(rawLength) || rawLength <= 0) return null;
      const plainHead = decryptSpotifySlice(keyHex, 0, encryptedHead);

      let headerOffset = 0;
      if (isSpotifyOggFormat(format)) {
        const oggIdx = plainHead.indexOf('OggS', 0, 'latin1');
        if (oggIdx < 0) return null;
        headerOffset = oggIdx;
      } else {
        if (!looksLikeAudio(plainHead)) return null;
      }
      const plainLength = rawLength - headerOffset;
      if (plainLength <= 0) return null;
      return { headerOffset, rawLength, plainLength };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  /** 解析单曲并生成内存票据（返回 `spotify-stream://<ticketId>`，由 AudioProxy 转为本地 URL）。 */
  async resolveTrack(
    trackId: string,
    quality?: string,
  ): Promise<
    | { ok: true; stream: SpotifyResolvedStream }
    | { ok: false; kind: SpotifyAudioErrorKind; message: string }
  > {
    const id = String(trackId || '').trim();
    if (!/^[0-9A-Za-z]{22}$/.test(id)) {
      return { ok: false, kind: 'track-unavailable', message: '无效的 Spotify 歌曲 ID' };
    }
    if (!this.opts.cookies.get('spotify')?.cookies) {
      return { ok: false, kind: 'reauth-required', message: '未登录 Spotify' };
    }
    const blocked = this.blockedTier();
    if (blocked === 'free') {
      return { ok: false, kind: 'premium-required', message: 'Spotify 直接播放仅支持 Premium 会员' };
    }
    if (blocked === 'refused') {
      return { ok: false, kind: 'key-refused', message: 'Spotify 未向这个账号开放第三方播放' };
    }
    if (!this.getNative()) {
      return { ok: false, kind: 'native-unavailable', message: '当前系统不支持 Spotify 原生音频模块' };
    }

    const signal = requestScope()?.signal;
    const bitrate = spotifyBitrateForQuality(quality);
    const resolved = await this.resolveCdnAndKey(id, bitrate, signal);
    if (!resolved.ok) return resolved;

    const { cdnUrl, keyHex, format } = resolved.file;
    const tProbe = Date.now();
    const head = await this.probeEncryptedHead(cdnUrl, keyHex, format, signal);
    if (!head) {
      console.warn(`[SpotifyAudio] 音频开头校验未通过（读 CDN ${Date.now() - tProbe}ms${signal?.aborted ? '，被播放超时取消' : ''}）`);
      return { ok: false, kind: 'network', message: 'Spotify 音频流校验未通过' };
    }
    console.info(`[SpotifyAudio] 音频开头校验通过：读 CDN ${Date.now() - tProbe}ms`);

    const ticketId = randomBytes(16).toString('hex');
    const mime = spotifyMimeForFormat(format);
    const expiresAt = Date.now() + ENTRY_TTL_MS;
    const entry: AudioTicketEntry = {
      ticketId,
      trackId: id,
      bitrate,
      cdnUrl,
      keyHex,
      format,
      mime,
      headerOffset: head.headerOffset,
      rawLength: head.rawLength,
      plainLength: head.plainLength,
      expiresAt,
    };
    this.entries.set(ticketId, entry);
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.entries.delete(oldest);
    }

    const level = spotifyLevelFromFormat(format, bitrate);
    return {
      ok: true,
      stream: {
        url: `${SPOTIFY_STREAM_PREFIX}${ticketId}`,
        quality: level,
        level,
        format,
        mime,
        plainLength: head.plainLength,
        expiresAt: expiresAt - 60_000,
      },
    };
  }

  /** 当 CDN 签名即将过期或返回 401/403/410 时原地续签；若音频长度或格式变化则作废旧票据让播放器重建。 */
  private async refreshTicket(entry: AudioTicketEntry): Promise<boolean> {
    if (entry.refreshing) return entry.refreshing;
    const epoch = this.sessionEpoch;
    const task = (async () => {
      const resolved = await this.resolveCdnAndKey(entry.trackId, entry.bitrate);
      if (!resolved.ok || epoch !== this.sessionEpoch) return false;
      const head = await this.probeEncryptedHead(resolved.file.cdnUrl, resolved.file.keyHex, resolved.file.format);
      if (!head || epoch !== this.sessionEpoch) return false;
      const nextMime = spotifyMimeForFormat(resolved.file.format);
      if (head.plainLength !== entry.plainLength || nextMime !== entry.mime) {
        this.entries.delete(entry.ticketId);
        return false;
      }
      entry.cdnUrl = resolved.file.cdnUrl;
      entry.keyHex = resolved.file.keyHex;
      entry.format = resolved.file.format;
      entry.headerOffset = head.headerOffset;
      entry.rawLength = head.rawLength;
      entry.expiresAt = Date.now() + ENTRY_TTL_MS;
      return true;
    })().finally(() => {
      if (entry.refreshing === task) entry.refreshing = undefined;
    });
    entry.refreshing = task;
    return task;
  }

  /** 供 AudioProxy 调用：处理 `/api/spotify-audio/<ticketId>` 的 GET / HEAD Range 请求并边读边解密。 */
  async handleHttp(ticketId: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const fail = (status: number, message: string) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else {
        res.statusCode = status;
        res.end(message);
      }
    };

    const entry = this.entries.get(ticketId);
    if (!entry) {
      fail(404, 'spotify stream expired');
      return;
    }

    if (Date.now() > entry.expiresAt - 30_000) {
      const ok = await this.refreshTicket(entry);
      if (!ok) {
        fail(503, 'spotify stream refresh required');
        return;
      }
    }

    const parsed = parseByteRange(req.headers.range, entry.plainLength);
    if (parsed === 'invalid') {
      res.setHeader('Content-Range', `bytes */${entry.plainLength}`);
      fail(416, 'range not satisfiable');
      return;
    }

    const { start, end, partial } = parsed;
    const wantBytes = end - start + 1;
    if (req.method === 'HEAD') {
      res.statusCode = partial ? 206 : 200;
      res.setHeader('Content-Type', entry.mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', String(wantBytes));
      res.setHeader('Cache-Control', 'no-store');
      if (partial) res.setHeader('Content-Range', `bytes ${start}-${end}/${entry.plainLength}`);
      res.end();
      return;
    }

    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.once('close', onClose);

    try {
      let refreshed = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (res.destroyed) return;
        const rawStart = entry.headerOffset + start;
        const rawEnd = entry.headerOffset + end;
        const timer = setTimeout(() => ac.abort(), CDN_STREAM_TIMEOUT_MS);
        timer.unref?.();
        let upstream: Response;
        try {
          upstream = await this.fetchFn(entry.cdnUrl, {
            method: 'GET',
            headers: { Range: `bytes=${rawStart}-${rawEnd}`, Accept: '*/*' },
            redirect: 'follow',
            signal: ac.signal,
          });
        } catch {
          clearTimeout(timer);
          fail(502, 'spotify cdn unavailable');
          return;
        }
        clearTimeout(timer);

        if ([401, 403, 404, 410].includes(upstream.status)) {
          try { await upstream.body?.cancel?.(); } catch { /* ignore */ }
          if (!refreshed) {
            refreshed = true;
            const ok = await this.refreshTicket(entry);
            if (ok) continue;
            fail(503, 'spotify stream refresh required');
            return;
          }
          fail(503, 'spotify stream expired');
          return;
        }

        if (upstream.status === 206) {
          const cr = parseContentRange(upstream.headers.get('content-range'));
          // 起点必须严格等于 rawStart，否则 AES-CTR 计数器错位会产生刺耳白噪
          if (!cr || cr.start !== rawStart) {
            try { await upstream.body?.cancel?.(); } catch { /* ignore */ }
            fail(502, 'spotify cdn range mismatch');
            return;
          }
        } else if (upstream.status === 200) {
          if (rawStart !== 0) {
            try { await upstream.body?.cancel?.(); } catch { /* ignore */ }
            fail(502, 'spotify cdn ignored range');
            return;
          }
        } else {
          try { await upstream.body?.cancel?.(); } catch { /* ignore */ }
          fail(502, 'spotify cdn error');
          return;
        }

        res.statusCode = partial ? 206 : 200;
        res.setHeader('Content-Type', entry.mime);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Length', String(wantBytes));
        res.setHeader('Cache-Control', 'no-store');
        if (partial) res.setHeader('Content-Range', `bytes ${start}-${end}/${entry.plainLength}`);

        const decrypt = createSpotifyDecryptTransform(entry.keyHex, rawStart, wantBytes);
        if (!upstream.body) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          const plain = decryptSpotifySlice(entry.keyHex, rawStart, buf.subarray(0, wantBytes));
          res.end(plain);
          return;
        }

        const nodeSrc = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          const abortBoth = () => {
            nodeSrc.destroy();
            decrypt.destroy();
            finish();
          };
          res.once('close', abortBoth);
          nodeSrc.once('error', () => {
            fail(502, 'spotify cdn interrupted');
            abortBoth();
          });
          decrypt.once('error', () => {
            fail(502, 'spotify decrypt error');
            abortBoth();
          });
          res.once('finish', () => {
            res.removeListener('close', abortBoth);
            finish();
          });
          nodeSrc.pipe(decrypt).pipe(res);
        });
        return;
      }
    } finally {
      res.removeListener('close', onClose);
    }
  }
}
