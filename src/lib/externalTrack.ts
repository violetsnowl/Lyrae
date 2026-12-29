import type { Track } from './catalog';
import { toFrontendTrack, type DesktopTrack } from './playlist/ipcClient';

/**
 * 外部曲目（歌手页 / 专辑页 / 全网搜索）转可播 / 可插队 Track 的稳定 ID 池：
 * - 若该曲已在当前歌单中（同 platform + sourceId），直接复用歌单原曲目（保留卡片下标 id）；
 * - 否则按「平台:sourceId」分配跨页面、跨搜索稳定且互不冲突的唯一 ID（从 10_000_000 起递增，
 *   避开曲库下标 0..N、换歌单保留 ID -1，以及星流临时曲 <= -10_000 的会话记忆过滤区间）。
 */
const EXTERNAL_ID_BASE = 10_000_000;
let nextExternalId = EXTERNAL_ID_BASE;
const externalIdMap = new Map<string, number>();

function stableExternalId(key: string): number {
  const existing = externalIdMap.get(key);
  if (existing !== undefined) return existing;
  const allocated = nextExternalId++;
  externalIdMap.set(key, allocated);
  return allocated;
}

function keyOf(source: string, sourceId: string | undefined, title: string, artist: string): string {
  return sourceId ? `${source}:${sourceId}` : `${source}:meta:${title}\0${artist}`;
}

export function findInLibrary(
  librarySongs: readonly Track[],
  source: string,
  sourceId?: string,
): Track | undefined {
  if (!sourceId) return undefined;
  return librarySongs.find((s) => s.source === source && s.sourceId === sourceId);
}

/** 后端 DesktopTrack → 前端 Track（歌单已有则复用原曲目，否则分配稳定外部 ID）。 */
export function resolveExternalTrack(t: DesktopTrack, librarySongs: readonly Track[]): Track {
  const hit = findInLibrary(librarySongs, t.platform, t.sourceId);
  if (hit) return hit;
  const id = stableExternalId(keyOf(t.platform, t.sourceId, t.title, t.artist));
  return toFrontendTrack(t, id);
}

/** 已是前端 Track 的全网结果归一化（歌单已有则复用原曲目，否则确保携带跨搜索唯一的稳定 ID）。 */
export function normalizeExternalTrack(track: Track, librarySongs: readonly Track[]): Track {
  const hit = findInLibrary(librarySongs, track.source, track.sourceId);
  if (hit) return hit;
  const id = stableExternalId(keyOf(track.source, track.sourceId, track.title, track.artist));
  return track.id === id ? track : { ...track, id };
}
