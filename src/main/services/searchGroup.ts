import type { Platform, SearchSongGroup, Track } from '../types';
import { identityText, recordingMatch } from './recordingMatch';

/**
 * 组内「默认来源」的偏好顺序：点整条就按这家优先播。排前面的能直接取链、音质稳、歌词全。
 * 只决定默认用哪家、以及展开列表的展示顺序，不影响用户自己挑。
 */
export const SOURCE_ORDER: Platform[] = ['netease', 'qq', 'kugou', 'kuwo', 'bodian', 'spotify', 'qishui', 'ytmusic', 'applemusic'];
const rank = (p: Platform): number => {
  const i = SOURCE_ORDER.indexOf(p);
  return i < 0 ? SOURCE_ORDER.length : i;
};

/** 衍生版识别：仅当用户关键词未主动包含这些词时轻度降权，让原唱排在伴奏 / 翻唱 / DJ / Live 之前。 */
const DERIVATIVE_RE =
  /\b(?:live|unplugged|remix|mix|acoustic|instrumental|inst\.?|off\s*vocal|karaoke|cover|dj|sped\s*up|slowed|demo)\b|伴奏|纯音乐|純音樂|翻唱|混音|现场|現場|演唱会|演唱會|不插电|不插電|加速|降速|铃声|鈴聲|片段|钢琴版|鋼琴版|吉他版|女声版|男声版|カラオケ|翻自|歌ってみた/i;
const PAREN_NOTE_RE = /\s*(?:\([^()]*\)|（[^（）]*）|\[[^\[\]]*\]|【[^【】]*】)\s*/g;

function scoreTrackText(track: Track, qId: string, tokens: string[]): number {
  const titleId = identityText(track.title);
  const bareTitleId = identityText(track.title.replace(PAREN_NOTE_RE, ' '));
  const artistId = identityText(track.artist);
  if (titleId === qId || (bareTitleId && bareTitleId === qId)) return 100;
  if (tokens.length >= 2) {
    let titleHits = 0;
    let artistHits = 0;
    let anyHits = 0;
    for (const tok of tokens) {
      const inT = titleId.includes(tok);
      const inA = artistId.includes(tok);
      if (inT) titleHits++;
      if (inA) artistHits++;
      if (inT || inA) anyHits++;
    }
    if (anyHits === tokens.length && titleHits > 0 && artistHits > 0) return 95;
  }
  if (titleId.startsWith(qId) || (bareTitleId && bareTitleId.startsWith(qId))) return 75;
  if (artistId === qId) return 65;
  if (titleId.includes(qId)) return 55;
  if (tokens.length >= 2) {
    let anyHits = 0;
    for (const tok of tokens) {
      if (titleId.includes(tok) || artistId.includes(tok)) anyHits++;
    }
    if (anyHits === tokens.length) return 50;
    if (artistId.startsWith(qId) || artistId.includes(qId)) return 42;
    if (anyHits > 0) return Math.round((anyHits / tokens.length) * 28);
    return 0;
  }
  if (artistId.startsWith(qId) || artistId.includes(qId)) return 42;
  return 0;
}

/**
 * 计算合并后的单曲组与关键词的综合排序分：
 * - 文本匹配度（歌名精确 / 歌名+歌手双命中 > 歌名前缀 > 歌手精确 > 歌名包含 > 歌手包含）；
 * - 多平台共识（几家平台都搜到的同一录音原版天然压过孤本翻唱）；
 * - 衍生版轻度降权（仅在用户没搜对应版本词时生效）。
 */
export function scoreSearchGroup(group: SearchSongGroup, keyword: string): number {
  const qId = identityText(keyword);
  if (!qId) return 0;
  const tokens = keyword.trim().split(/\s+/).map(identityText).filter(Boolean);
  let textScore = 0;
  for (const src of group.sources) {
    const s = scoreTrackText(src, qId, tokens);
    if (s > textScore) textScore = s;
  }
  const consensusScore = Math.min(group.sources.length - 1, 5) * 14;
  const derivativePenalty = !DERIVATIVE_RE.test(keyword) && DERIVATIVE_RE.test(group.primary.title) ? -25 : 0;
  return textScore + consensusScore + derivativePenalty;
}

/**
 * 把「全网搜歌」的扁平结果按**同一录音**合并成一条（#227）。
 *
 * 为什么不是「歌名一样就合并」：同一个歌名在不同平台常对应不同版本（Live / Remix / 伴奏 / 翻唱），
 * 硬按字符串去重会把它们吃掉。这里复用播放兜底与歌词补全同一套 `recordingMatch`
 * （歌名 + 歌手 + 时长 + 版本约束），判定标准全项目一致。
 *
 * 组内来源按 `SOURCE_ORDER` 排序，第一位作为 `primary`（点按默认播的那家）；
 * 传入 `keyword` 时按「关键词贴合度 + 多平台共识 + 非衍生版优先」稳定重排（同分保留原交错序）。
 */
export function groupSearchResults(tracks: Track[], limit?: number, keyword?: string): SearchSongGroup[] {
  const groups: Track[][] = [];
  for (const track of tracks) {
    const home = groups.find((g) => recordingMatch(track, g[0]!).ok);
    if (home) home.push(track);
    else groups.push([track]);
  }
  const merged: SearchSongGroup[] = groups.map((items) => {
    // 同一录音在同一平台可能出现多条不同 sourceId（专辑版 / 合集版），展开列表只按平台展示，
    // 保留每家最靠前的一条，避免出现两个「QQ 音乐」或两个「酷我音乐」。
    const perPlatform = new Map<Platform, Track>();
    for (const item of items) {
      if (!perPlatform.has(item.platform)) perPlatform.set(item.platform, item);
    }
    const sources = [...perPlatform.values()].sort((a, b) => rank(a.platform) - rank(b.platform));
    return { primary: sources[0]!, sources };
  });
  const ordered =
    keyword && keyword.trim()
      ? merged
          .map((g, i) => ({ g, i, score: scoreSearchGroup(g, keyword) }))
          .sort((a, b) => b.score - a.score || a.i - b.i)
          .map((x) => x.g)
      : merged;
  return limit && limit > 0 ? ordered.slice(0, limit) : ordered;
}
