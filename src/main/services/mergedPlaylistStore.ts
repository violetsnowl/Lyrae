import fs from 'node:fs';
import path from 'node:path';
import type { MergedPlaylistRecord, MergedPlaylistSummary, Track } from '../types';

interface LegacyStoreSchema {
  version: 1;
  items: MergedPlaylistRecord[];
}

interface ShardedIndexSchema {
  version: 2;
  items: MergedPlaylistSummary[];
}

const MAX_COVER_BYTES = 512 * 1024; // 压缩后 512×512 WebP/JPEG 通常仅 25–60 KB，硬顶 512 KB
const COVER_DATA_URL_RE = /^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/=]+)$/;

function toSummary(record: MergedPlaylistRecord): MergedPlaylistSummary {
  const { tracks: _tracks, customCover: _customCover, ...summary } = record;
  return summary;
}

function safeShardName(id: string): string {
  // 防止 id 含特殊字符或路径段造成文件穿越，同时保证不同 id 映射唯一
  return `${encodeURIComponent(id).replace(/\./g, '%2E')}.json`;
}

function safeCoverName(id: string, ext: string): string {
  return `${encodeURIComponent(id).replace(/\./g, '%2E')}.${ext}`;
}

function mimeByExt(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'image/webp';
}

function atomicWriteJson(target: string, data: unknown): void {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  try {
    fs.renameSync(tmp, target);
  } catch {
    // Windows 上极少场景 rename 被占时退回复制并删临时文件，确保不丢失写入。
    fs.copyFileSync(tmp, target);
    fs.rmSync(tmp, { force: true });
  }
}

function atomicWriteBuffer(target: string, buf: Buffer): void {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buf);
  try {
    fs.renameSync(tmp, target);
  } catch {
    fs.copyFileSync(tmp, target);
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * 整合歌单本机持久化仓库：
 * - v2 分片结构：轻量索引 `userData/merged-playlists.json`（只含 summary 与自定义封面文件名，约数 KB）
 *   + 单歌单曲目文件 `userData/merged-playlists/<id>.json`
 *   + 自定义封面文件 `userData/merged-playlists/covers/<id>.webp|png|jpg`；
 * - 向后兼容 v1 单文件格式：读取时自动识别内联 `tracks`，首次改写时平滑迁为分片；
 * - rename() / updateMeta() 只改轻量索引和对应小封面文件，不重写曲目大文件。
 */
export class MergedPlaylistStore {
  private filePath: string;
  private shardDir: string;
  private coversDir: string;
  private summaries: MergedPlaylistSummary[] = [];
  private tracksCache = new Map<string, Track[]>();
  private coverCache = new Map<string, string>();
  private legacyLoaded = false;
  private loaded = false;

  constructor(dirPath: string, fileName = 'merged-playlists.json') {
    this.filePath = path.join(dirPath, fileName);
    const base = path.basename(fileName, path.extname(fileName));
    this.shardDir = path.join(dirPath, base);
    this.coversDir = path.join(this.shardDir, 'covers');
  }

  private shardPath(id: string): string {
    return path.join(this.shardDir, safeShardName(id));
  }

  private coverPath(fileName: string): string | null {
    // 严格限制为单段安全文件名，禁止路径穿越
    if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return null;
    const target = path.resolve(this.coversDir, fileName);
    const root = path.resolve(this.coversDir);
    if (!target.startsWith(root + path.sep)) return null;
    return target;
  }

  private isValidSummary(item: unknown): item is MergedPlaylistSummary {
    if (!item || typeof item !== 'object') return false;
    const x = item as Partial<MergedPlaylistSummary>;
    return typeof x.id === 'string' && !!x.id && typeof x.name === 'string' && Array.isArray(x.sources);
  }

  private readCustomCover(fileName?: string): string | undefined {
    if (!fileName) return undefined;
    const cached = this.coverCache.get(fileName);
    if (cached) return cached;
    const full = this.coverPath(fileName);
    if (!full || !fs.existsSync(full)) return undefined;
    try {
      const buf = fs.readFileSync(full);
      if (!buf.length || buf.length > MAX_COVER_BYTES) return undefined;
      const dataUrl = `data:${mimeByExt(fileName)};base64,${buf.toString('base64')}`;
      this.coverCache.set(fileName, dataUrl);
      return dataUrl;
    } catch {
      return undefined;
    }
  }

  private writeCustomCover(id: string, dataUrl: string, prevFile?: string): string {
    const m = COVER_DATA_URL_RE.exec(String(dataUrl || '').trim());
    if (!m) throw new Error('封面格式不支持，请选择 PNG、JPG 或 WebP 图片');
    const mimeSubtype = m[1]!;
    const ext = mimeSubtype === 'jpeg' ? 'jpg' : mimeSubtype;
    const buf = Buffer.from(m[2]!, 'base64');
    if (!buf.length || buf.length > MAX_COVER_BYTES) {
      throw new Error('封面图片过大，请换一张较小的图片');
    }
    const nextFile = safeCoverName(id, ext);
    const target = this.coverPath(nextFile);
    if (!target) throw new Error('封面文件名无效');
    if (prevFile && prevFile !== nextFile) this.deleteCustomCoverFile(prevFile);
    atomicWriteBuffer(target, buf);
    const normalized = `data:image/${mimeSubtype};base64,${buf.toString('base64')}`;
    this.coverCache.set(nextFile, normalized);
    return nextFile;
  }

  private deleteCustomCoverFile(fileName?: string): void {
    if (!fileName) return;
    this.coverCache.delete(fileName);
    const full = this.coverPath(fileName);
    if (!full) return;
    try {
      fs.rmSync(full, { force: true });
    } catch {
      /* 忽略已删除文件 */
    }
  }

  private presentSummary(summary: MergedPlaylistSummary): MergedPlaylistSummary {
    const { customCoverFile, ...rest } = summary;
    const customCover = this.readCustomCover(customCoverFile);
    return { ...rest, ...(customCover ? { customCover } : {}) };
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LegacyStoreSchema | ShardedIndexSchema>;
      if (!Array.isArray(parsed?.items)) return;
      if (parsed.version === 2) {
        this.summaries = parsed.items
          .filter((item): item is MergedPlaylistSummary => this.isValidSummary(item))
          .map(({ customCover: _ignored, ...rest }) => rest);
        return;
      }
      // 兼容旧版 v1 单文件（tracks 内联在 items 里）
      this.legacyLoaded = true;
      for (const rawItem of parsed.items) {
        if (!this.isValidSummary(rawItem)) continue;
        const tracks = (rawItem as Partial<MergedPlaylistRecord>).tracks;
        if (!Array.isArray(tracks)) continue;
        const record: MergedPlaylistRecord = { ...rawItem, tracks };
        this.summaries.push(toSummary(record));
        this.tracksCache.set(record.id, tracks);
      }
    } catch {
      this.summaries = [];
      this.tracksCache.clear();
    }
  }

  private loadTracks(id: string): Track[] {
    const cached = this.tracksCache.get(id);
    if (cached) return cached;
    try {
      const file = this.shardPath(id);
      if (!fs.existsSync(file)) return [];
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      const tracks = Array.isArray(parsed)
        ? (parsed as Track[])
        : Array.isArray((parsed as { tracks?: unknown })?.tracks)
          ? ((parsed as { tracks: Track[] }).tracks)
          : [];
      this.tracksCache.set(id, tracks);
      return tracks;
    } catch {
      return [];
    }
  }

  /** 若刚从 v1 迁移，确保其余未改动歌单的 tracks 也已落成独立分片，再将主索引升级为 v2。 */
  private migrateLegacyShardsIfNeeded(skipId?: string): void {
    if (!this.legacyLoaded) return;
    for (const s of this.summaries) {
      if (s.id === skipId) continue;
      const tracks = this.tracksCache.get(s.id);
      if (tracks) atomicWriteJson(this.shardPath(s.id), { version: 2, tracks });
    }
    this.legacyLoaded = false;
  }

  private flushIndex(): void {
    // 索引只存轻量摘要与 customCoverFile，不把 base64 写进主索引
    const cleanItems = this.summaries.map(({ customCover: _ignored, ...rest }) => rest);
    const payload: ShardedIndexSchema = { version: 2, items: cleanItems };
    atomicWriteJson(this.filePath, payload);
  }

  list(): MergedPlaylistSummary[] {
    this.ensureLoaded();
    return [...this.summaries]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => this.presentSummary(s));
  }

  get(id: string): MergedPlaylistRecord | null {
    this.ensureLoaded();
    const summary = this.summaries.find((item) => item.id === id);
    if (!summary) return null;
    return { ...this.presentSummary(summary), tracks: this.loadTracks(id) };
  }

  /**
   * 保存整合歌单与曲目分片。
   * customCoverDataUrl:
   *  - string：写入新自定义封面；
   *  - null：移除旧自定义封面（恢复默认四宫格）；
   *  - undefined：保持已有自定义封面文件不变。
   */
  save(
    record: MergedPlaylistRecord,
    options?: { customCoverDataUrl?: string | null },
  ): MergedPlaylistSummary {
    this.ensureLoaded();
    const idx = this.summaries.findIndex((item) => item.id === record.id);
    const prevFile = idx >= 0 ? this.summaries[idx]!.customCoverFile : record.customCoverFile;
    let customCoverFile = prevFile;
    if (options?.customCoverDataUrl === null) {
      this.deleteCustomCoverFile(prevFile);
      customCoverFile = undefined;
    } else if (typeof options?.customCoverDataUrl === 'string' && options.customCoverDataUrl.trim()) {
      customCoverFile = this.writeCustomCover(record.id, options.customCoverDataUrl, prevFile);
    }

    const summary: MergedPlaylistSummary = {
      ...toSummary(record),
      ...(customCoverFile ? { customCoverFile } : {}),
    };
    if (!customCoverFile) delete summary.customCoverFile;

    if (idx >= 0) this.summaries[idx] = summary;
    else this.summaries.unshift(summary);
    this.tracksCache.set(record.id, record.tracks);
    this.migrateLegacyShardsIfNeeded(record.id);
    atomicWriteJson(this.shardPath(record.id), { version: 2, tracks: record.tracks });
    this.flushIndex();
    return this.presentSummary(summary);
  }

  /** 纯本地快速更新元信息（改名 / 换封面 / 恢复默认拼贴），不重写曲目大文件、不发网络请求。 */
  updateMeta(
    id: string,
    patch: { name?: string; customCoverDataUrl?: string | null },
  ): MergedPlaylistSummary | null {
    this.ensureLoaded();
    const target = this.summaries.find((item) => item.id === id);
    if (!target) return null;
    if (patch.name !== undefined) {
      const trimmed = String(patch.name || '').trim();
      if (!trimmed) throw new Error('歌单名称不能为空');
      target.name = trimmed;
    }
    if (patch.customCoverDataUrl === null) {
      this.deleteCustomCoverFile(target.customCoverFile);
      delete target.customCoverFile;
    } else if (typeof patch.customCoverDataUrl === 'string' && patch.customCoverDataUrl.trim()) {
      target.customCoverFile = this.writeCustomCover(id, patch.customCoverDataUrl, target.customCoverFile);
    }
    target.updatedAt = Date.now();
    this.migrateLegacyShardsIfNeeded();
    this.flushIndex();
    return this.presentSummary(target);
  }

  rename(id: string, name: string): MergedPlaylistSummary | null {
    return this.updateMeta(id, { name });
  }

  remove(id: string): boolean {
    this.ensureLoaded();
    const target = this.summaries.find((item) => item.id === id);
    if (!target) return false;
    this.summaries = this.summaries.filter((item) => item.id !== id);
    this.tracksCache.delete(id);
    this.deleteCustomCoverFile(target.customCoverFile);
    this.migrateLegacyShardsIfNeeded();
    try {
      fs.rmSync(this.shardPath(id), { force: true });
    } catch {
      /* 忽略已缺失的分片 */
    }
    this.flushIndex();
    return true;
  }
}
