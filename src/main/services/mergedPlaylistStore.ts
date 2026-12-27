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

function toSummary(record: MergedPlaylistRecord): MergedPlaylistSummary {
  const { tracks: _tracks, ...summary } = record;
  return summary;
}

function safeShardName(id: string): string {
  // 防止 id 含特殊字符或路径段造成文件穿越，同时保证不同 id 映射唯一
  return `${encodeURIComponent(id).replace(/\./g, '%2E')}.json`;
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

/**
 * 整合歌单本机持久化仓库：
 * - v2 分片结构：轻量索引 `userData/merged-playlists.json`（只含 summary，约数 KB）
 *   + 单歌单曲目文件 `userData/merged-playlists/<id>.json`；
 * - 向后兼容 v1 单文件格式：读取时自动识别内联 `tracks`，首次改写时平滑迁为分片；
 * - rename() 只改轻量索引不重写曲目大文件，save() 只写对应单张分片，大幅消除主进程同步 IO 阻塞。
 */
export class MergedPlaylistStore {
  private filePath: string;
  private shardDir: string;
  private summaries: MergedPlaylistSummary[] = [];
  private tracksCache = new Map<string, Track[]>();
  private legacyLoaded = false;
  private loaded = false;

  constructor(dirPath: string, fileName = 'merged-playlists.json') {
    this.filePath = path.join(dirPath, fileName);
    const base = path.basename(fileName, path.extname(fileName));
    this.shardDir = path.join(dirPath, base);
  }

  private shardPath(id: string): string {
    return path.join(this.shardDir, safeShardName(id));
  }

  private isValidSummary(item: unknown): item is MergedPlaylistSummary {
    if (!item || typeof item !== 'object') return false;
    const x = item as Partial<MergedPlaylistSummary>;
    return typeof x.id === 'string' && !!x.id && typeof x.name === 'string' && Array.isArray(x.sources);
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
        this.summaries = parsed.items.filter((item): item is MergedPlaylistSummary => this.isValidSummary(item));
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
    const payload: ShardedIndexSchema = { version: 2, items: this.summaries };
    atomicWriteJson(this.filePath, payload);
  }

  list(): MergedPlaylistSummary[] {
    this.ensureLoaded();
    return [...this.summaries]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({ ...s }));
  }

  get(id: string): MergedPlaylistRecord | null {
    this.ensureLoaded();
    const summary = this.summaries.find((item) => item.id === id);
    if (!summary) return null;
    return { ...summary, tracks: this.loadTracks(id) };
  }

  save(record: MergedPlaylistRecord): MergedPlaylistSummary {
    this.ensureLoaded();
    const summary = toSummary(record);
    const idx = this.summaries.findIndex((item) => item.id === record.id);
    if (idx >= 0) this.summaries[idx] = summary;
    else this.summaries.unshift(summary);
    this.tracksCache.set(record.id, record.tracks);
    this.migrateLegacyShardsIfNeeded(record.id);
    atomicWriteJson(this.shardPath(record.id), { version: 2, tracks: record.tracks });
    this.flushIndex();
    return { ...summary };
  }

  rename(id: string, name: string): MergedPlaylistSummary | null {
    this.ensureLoaded();
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('歌单名称不能为空');
    const target = this.summaries.find((item) => item.id === id);
    if (!target) return null;
    target.name = trimmed;
    target.updatedAt = Date.now();
    this.migrateLegacyShardsIfNeeded();
    this.flushIndex();
    return { ...target };
  }

  remove(id: string): boolean {
    this.ensureLoaded();
    const before = this.summaries.length;
    this.summaries = this.summaries.filter((item) => item.id !== id);
    if (this.summaries.length === before) return false;
    this.tracksCache.delete(id);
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
