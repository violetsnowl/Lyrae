import type { Track } from '../catalog';
import { mulberry32 } from '../rng';
import { chromaOf, toneOf } from './tone';
import { packSpace, type PackOptions } from './stagger';
import { wrapDelta, type SpaceWorld } from './world';

/**
 * 星云第二层的新版候选：四阶黄金韵律（rhythm）。
 *
 * 与现版错落（stagger.ts，仅 FRONT / BASE 二元大小）对照设计：
 *   1. 四阶递进（带极轻微有机呼吸差），抹平 1.70 → 0.88 的断崖：
 *      - L3 主峰（1.66 ± 0.04，约 8%）：一屏 2–4 张视觉锚点；
 *      - L2 肩峰（1.24 ± 0.04，约 22%）：承接大与小的中声部，紧邻或串联主峰；
 *      - L1 基准（0.90 ± 0.03，约 48%）：稳住整片星云的丰盛密度；
 *      - L0 伴星（0.72 ± 0.02，约 22%）：穿插在大/中卡脚下的精致小卡，破齐整、造空气。
 *   2. 兼顾彩色魅力与高级低饱和 / 黑白极简美学：不再只偏爱高饱和封面，暗灰与清淡色区同样有自己的主峰；
 *      同一张专辑封面只挑一首坐镇大/中位，同专其余曲目自然退为基准或伴星陪衬。
 *   3. 顺应第一层结构：按歌手时大星团（12 首以上）按规模配多张不同专辑的主峰（上限 4 张），2 首小歌手也有一中一小呼应；
 *      按颜色时按粗色区均衡挑主峰并大幅减轻小片之间的生硬切缝，保住彩虹流动的连续感。
 *   4. 大疏小密：大卡留出更舒展的呼吸空隙且更稳重（massPow = 2.4），中小卡灵动嵌合进大卡边角空隙。
 *   5. 支持 seed 重骰：seed = 0 为确定性最优策展，seed > 0 重新洗牌大小格局，仍守住无封面不放大与零重叠。
 */

/** 四阶中心倍率（与基准面积接近守恒，同一视角封面数量几乎不缩水） */
export const RHYTHM_TIERS = {
  L3: 1.66,
  L2: 1.24,
  L1: 0.9,
  L0: 0.72,
} as const;

const RHYTHM_JITTER = {
  L3: 0.04,
  L2: 0.04,
  L1: 0.03,
  L0: 0.02,
} as const;

const RHYTHM_PACK: PackOptions = {
  gapX: 11,
  gapY: 13,
  gapK: 0.075,
  padGroup: 34,
  padPatch: 12,
  pull: 0.08,
  fill: 0.73,
  cloudMax: 64,
  cloudFill: 0.6,
  cloudWide: 1.74,
  massPow: 2.4,
};

const RHYTHM_CLUSTER_PACK: PackOptions = {
  ...RHYTHM_PACK,
  gapK: 0.068,
  padGroup: 34,
  fill: 0.76,
};

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 封面策展评分：高饱和耐看封面得分高，但不再歧视黑白 / 深沉 / 极简低饱和封面；无封面恒为 -1。 */
function curateScore(track: Track, idx: number, seed: number): number {
  if (!track.cover) return -1;
  const t = toneOf(track.cover);
  const jitter = (hashStr(`${track.cover}#${idx}#${seed}`) % 10000) / 10000;
  if (!t) return seed === 0 ? 0.34 + jitter * 0.18 : 0.24 + jitter * 0.66;
  const L = t[0];
  const C = chromaOf(t);
  const vivid = Math.min(1, C / 0.11) * (1 - Math.min(1, Math.abs(L - 0.52) / 0.46) * 0.42);
  // 黑白摄影、暗黑电影感或干净亮调极简封面给予体面的底分，不再在随机/按歌手混排中永远坐冷板凳
  const mono = C < 0.035 ? (L < 0.30 || L > 0.68 ? 0.76 : 0.52) : 0;
  const aesthetic = Math.max(0.28 + 0.64 * vivid, mono);
  return seed === 0 ? aesthetic * 0.82 + jitter * 0.18 : aesthetic * 0.34 + jitter * 0.66;
}

/** 同一档位内叠加 ±2%–3% 的有机微差，避免“死板套 4 个固定号”的机械感。 */
function tierMag(tier: 0 | 1 | 2 | 3, idx: number, seed: number): number {
  const u = ((hashStr(`mag:${idx}:${seed}`) % 10000) / 10000) * 2 - 1;
  if (tier === 3) return RHYTHM_TIERS.L3 + u * RHYTHM_JITTER.L3;
  if (tier === 2) return RHYTHM_TIERS.L2 + u * RHYTHM_JITTER.L2;
  if (tier === 1) return RHYTHM_TIERS.L1 + u * RHYTHM_JITTER.L1;
  return RHYTHM_TIERS.L0 + u * RHYTHM_JITTER.L0;
}

function distTorus(w: SpaceWorld, a: number, b: number): number {
  return Math.hypot(wrapDelta(w.px[a]! - w.px[b]!, w.period), wrapDelta(w.py[a]! - w.py[b]!, w.period));
}

function albumKey(track: Track, idx: number): string {
  return track.cover || track.album || `#${idx}`;
}

/**
 * 为按歌手星团分配四阶：
 *  - 大星团（≥12 首）给多张不同专辑的主峰（上限 4 张），内部按方位拉开；
 *  - 3–11 首星团给 1 张主峰 + 若干中卡；
 *  - 2 首歌手给 1 张中卡 + 1 张基准，彼此呼应；
 *  - 单曲歌手以基准为主，少量出挑的给中卡点缀、少量退为伴星。
 */
function assignClusterTiers(
  w: SpaceWorld,
  songs: Track[],
  score: number[],
  seed: number,
): { tiers: Uint8Array; g: Int32Array; fronts: number[] } {
  const n = songs.length;
  const tiers = new Uint8Array(n).fill(1);
  const g = new Int32Array(n).fill(-1);
  const fronts: number[] = [];
  const usedL3Cover = new Set<string>();
  const usedL2Cover = new Set<string>();
  const singleIds: number[] = [];

  w.clusters.forEach((c, k) => {
    const m = c.ids.length;
    if (m === 1) {
      singleIds.push(c.ids[0]!);
      return;
    }
    for (const id of c.ids) g[id] = k;
    const order = [...c.ids].sort((a, b) => score[b]! - score[a]! || a - b);
    const valid = order.filter((id) => score[id]! >= 0);

    if (m === 2) {
      if (valid.length >= 1) {
        tiers[valid[0]!] = 2;
        usedL2Cover.add(albumKey(songs[valid[0]!]!, valid[0]!));
      }
      return;
    }

    // 主峰数量：3–19 首 1 张，20 首起按规模递增（20→2、32→3、44→4），上限 4 张
    const heroGoal = m < 20 ? 1 : Math.min(4, 1 + Math.floor((m - 8) / 12));
    const minHeroDist = heroGoal > 1 ? Math.max(260, (c.r * 0.72) / Math.sqrt(heroGoal)) : 0;
    const pickedL3: number[] = [];
    for (const id of valid) {
      if (pickedL3.length >= heroGoal) break;
      const ck = albumKey(songs[id]!, id);
      if (usedL3Cover.has(ck) && pickedL3.length > 0) continue;
      if (pickedL3.some((f) => distTorus(w, f, id) < minHeroDist)) continue;
      pickedL3.push(id);
      usedL3Cover.add(ck);
    }
    // 实在挑不够（如某歌手所有歌同一封面或间距极紧）至少保 1 张主峰
    if (!pickedL3.length && valid.length) {
      const best = valid.find((id) => !usedL3Cover.has(albumKey(songs[id]!, id))) ?? valid[0]!;
      pickedL3.push(best);
      usedL3Cover.add(albumKey(songs[best]!, best));
    }
    for (const id of pickedL3) {
      tiers[id] = 3;
      fronts.push(id);
    }

    // 肩峰中卡：约 19%，5 首以上至少 1 张，优先不同封面且远离主峰
    const medGoal = m >= 5 ? Math.max(1, Math.round(m * 0.19)) : 0;
    const pickedL2: number[] = [];
    const medDist = Math.max(180, c.r * 0.36);
    for (const id of valid) {
      if (pickedL2.length >= medGoal) break;
      if (tiers[id] === 3) continue;
      const ck = albumKey(songs[id]!, id);
      if (usedL3Cover.has(ck) || usedL2Cover.has(ck)) continue;
      if (pickedL2.some((f) => distTorus(w, f, id) < medDist * 0.75)) continue;
      tiers[id] = 2;
      pickedL2.push(id);
      usedL2Cover.add(ck);
    }
    // 若同专辑占比极高导致中卡空缺，放宽封面去重补足
    if (pickedL2.length < medGoal) {
      for (const id of valid) {
        if (pickedL2.length >= medGoal) break;
        if (tiers[id]! >= 2) continue;
        if (pickedL2.some((f) => distTorus(w, f, id) < medDist * 0.6)) continue;
        tiers[id] = 2;
        pickedL2.push(id);
      }
    }

    // 伴星小卡：约 20%，优先同专辑重复封面的陪衬曲，再按节奏补齐
    const smallGoal = m >= 4 ? Math.max(1, Math.round(m * 0.2)) : 0;
    const l32Covers = new Set([...pickedL3, ...pickedL2].map((id) => albumKey(songs[id]!, id)));
    const rest = order.filter((id) => tiers[id] === 1);
    const smallCand = [
      ...rest.filter((id) => score[id]! < 0 || l32Covers.has(albumKey(songs[id]!, id))),
      ...rest.filter((id) => score[id]! >= 0 && !l32Covers.has(albumKey(songs[id]!, id))).reverse(),
    ];
    for (let i = 0; i < Math.min(smallGoal, smallCand.length); i++) tiers[smallCand[i]!] = 0;
  });

  // 单曲歌手填在星团间隙里：约 18% 给中卡点缀、20% 给伴星呼吸；
  // 若整份歌单几乎全是单曲歌手（没有任何 ≥3 首的星团产出主峰），再按蓝噪声提拔约 8% 作视觉锚点，避免纯合辑歌单画面发平
  if (singleIds.length) {
    const unit = Math.sqrt((w.period * w.period) / Math.max(1, n));
    const sOrder = [...singleIds].sort((a, b) => score[b]! - score[a]! || a - b);
    if (!fronts.length && singleIds.length >= 4) {
      const d3 = 0.84 * unit * Math.sqrt(12);
      const heroGoal = Math.max(1, Math.round(singleIds.length * 0.08));
      for (const id of sOrder) {
        if (fronts.length >= heroGoal || score[id]! < 0) break;
        if (fronts.some((f) => distTorus(w, f, id) < d3)) continue;
        tiers[id] = 3;
        fronts.push(id);
      }
    }
    const d2 = 0.85 * unit * Math.sqrt(4.5);
    const medGoal = Math.round(singleIds.length * 0.18);
    const picked: number[] = [];
    for (const id of sOrder) {
      if (picked.length >= medGoal || score[id]! < 0) break;
      if (tiers[id]! >= 2) continue;
      if (picked.some((f) => distTorus(w, f, id) < d2)) continue;
      if (fronts.some((f) => distTorus(w, f, id) < d2 * 0.8)) continue;
      tiers[id] = 2;
      picked.push(id);
    }
    const smallGoal = Math.round(singleIds.length * 0.2);
    const rng = mulberry32(0x7c31 ^ seed * 131);
    const sRest = sOrder.filter((id) => tiers[id] === 1).reverse();
    let sc = 0;
    for (const id of sRest) {
      if (sc >= smallGoal) break;
      if (score[id]! < 0 || rng() < 0.45) {
        tiers[id] = 0;
        sc++;
      }
    }
    for (const id of sRest) {
      if (sc >= smallGoal) break;
      if (tiers[id] === 1) {
        tiers[id] = 0;
        sc++;
      }
    }
  }

  return { tiers, g, fronts };
}

/**
 * 为按颜色 / 随机分配四阶：
 *  - L3 主峰（约 8%）：按色区网格先各挑代表再全局补齐，保证冷色/素色区同样有主峰，且彼此隔开蓝噪声排斥距；
 *  - L2 肩峰（约 22%）：在主峰之间形成连贯的次级高地，优先与邻近主峰不同封面；
 *  - L0 伴星（约 22%）：优先同专辑伴生曲与主峰/中卡近邻的节奏点缀；
 *  - L1 基准（约 48%）：稳住整片星云密度。
 */
function assignFieldTiers(
  w: SpaceWorld,
  songs: Track[],
  score: number[],
  seed: number,
): { tiers: Uint8Array; g: Int32Array; fronts: number[] } {
  const n = songs.length;
  const tiers = new Uint8Array(n).fill(1);
  const g = new Int32Array(n).fill(-1);
  const unit = Math.sqrt((w.period * w.period) / Math.max(1, n));
  const globalOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => score[b]! - score[a]! || a - b);

  // 1) L3 主峰（目标约 8%，极小歌单控制不喧宾夺主）
  const perHero = n < 16 ? Math.max(4, Math.ceil(n / 2)) : 12;
  const D3 = 0.84 * unit * Math.sqrt(perHero);
  const heroCap = n <= 3 ? 1 : Math.max(1, Math.round(n * 0.1));
  const fronts: number[] = [];
  const usedL3Cover = new Set<string>();

  // 按颜色时先做粗色区均衡：每个区域最出挑的一张优先入围，避免高饱和区垄断所有大卡
  const candidateOrder: number[] = [];
  if (w.mode === 'chroma' && n >= 24) {
    const cells = Math.max(2, Math.min(8, Math.round(w.period / Math.max(1, D3 * 1.15))));
    const buckets = new Map<number, number[]>();
    for (const id of globalOrder) {
      if (score[id]! < 0) break;
      const cx = Math.min(cells - 1, Math.floor((w.px[id]! / w.period) * cells));
      const cy = Math.min(cells - 1, Math.floor((w.py[id]! / w.period) * cells));
      const key = cy * cells + cx;
      const arr = buckets.get(key);
      if (arr) arr.push(id);
      else buckets.set(key, [id]);
    }
    const regionalTop = [...buckets.values()].map((arr) => arr[0]!).sort((a, b) => score[b]! - score[a]! || a - b);
    const seen = new Set(regionalTop);
    candidateOrder.push(...regionalTop);
    for (const id of globalOrder) {
      if (score[id]! < 0) break;
      if (!seen.has(id)) candidateOrder.push(id);
    }
  } else {
    for (const id of globalOrder) {
      if (score[id]! < 0) break;
      candidateOrder.push(id);
    }
  }

  for (const id of candidateOrder) {
    if (fronts.length >= heroCap) break;
    const ck = albumKey(songs[id]!, id);
    const sameCoverPenalty = usedL3Cover.has(ck) ? 2.6 : 1;
    const ok = fronts.every((f) => {
      const same = songs[f]!.cover && songs[f]!.cover === songs[id]!.cover;
      return distTorus(w, f, id) >= D3 * (same ? 2.6 : sameCoverPenalty > 1 ? 1.5 : 1);
    });
    if (!ok) continue;
    fronts.push(id);
    tiers[id] = 3;
    usedL3Cover.add(ck);
  }
  if (!fronts.length && candidateOrder.length) {
    const id = candidateOrder[0]!;
    fronts.push(id);
    tiers[id] = 3;
    usedL3Cover.add(albumKey(songs[id]!, id));
  }

  // 每首歌归属最近的主峰
  for (let i = 0; i < n; i++) {
    let bd = Infinity;
    fronts.forEach((f, k) => {
      const d = distTorus(w, f, i);
      if (d < bd) {
        bd = d;
        g[i] = k;
      }
    });
  }

  // 2) L2 肩峰中卡（目标约 22%）：在主峰周边与间隙里搭起中尺度桥梁
  const medGoal = n <= 2 ? 0 : Math.max(n >= 4 ? 1 : 0, Math.round(n * 0.22));
  const D2 = 0.74 * unit * Math.sqrt(3.6);
  const meds: number[] = [];
  const usedL2Cover = new Set<string>();
  for (const pass of [0, 1]) {
    for (const id of globalOrder) {
      if (meds.length >= medGoal || score[id]! < 0) break;
      if (tiers[id]! >= 2) continue;
      const ck = albumKey(songs[id]!, id);
      if (pass === 0 && (usedL3Cover.has(ck) || usedL2Cover.has(ck))) continue;
      // 距离控制：允许靠在主峰附近作肩峰（0.58 D2），但两张中卡彼此不挤死（0.95 D2）
      const minF = pass === 0 ? D2 * 0.58 : D2 * 0.48;
      const minM = pass === 0 ? D2 * 0.94 : D2 * 0.72;
      if (fronts.some((f) => distTorus(w, f, id) < minF)) continue;
      if (meds.some((m) => distTorus(w, m, id) < minM)) continue;
      tiers[id] = 2;
      meds.push(id);
      usedL2Cover.add(ck);
    }
  }

  // 3) L0 伴星小卡（目标约 22%）：同专辑伴生曲优先，其次穿插在主峰/中卡周围制造疏密呼吸，避免小卡自己扎堆
  const smallGoal = n < 5 ? 0 : Math.round(n * 0.22);
  if (smallGoal > 0) {
    const D0 = 0.76 * unit * Math.sqrt(3.2);
    const bigCovers = new Set([...fronts, ...meds].map((id) => albumKey(songs[id]!, id)));
    const smalls: number[] = [];
    const rest = globalOrder.filter((id) => tiers[id] === 1);
    const rng = mulberry32(0x3b71 ^ Math.imul(seed + 1, 2246822519));
    // 排序：无封面 > 与大/中卡同专辑的伴生曲 > 靠近大/中卡的曲目（让精致小卡自然依偎在大/中卡脚下）
    const nearBig = (id: number) => {
      const f = fronts[g[id]!];
      return f !== undefined ? distTorus(w, f, id) : Infinity;
    };
    const smallRank = rest.map((id) => {
      const noCov = score[id]! < 0 ? 3 : 0;
      const sameAlb = bigCovers.has(albumKey(songs[id]!, id)) ? 1.5 : 0;
      const prox = Math.max(0, 1 - nearBig(id) / (D3 * 0.9)) * 0.8;
      return { id, p: noCov + sameAlb + prox + rng() * 0.65 };
    });
    smallRank.sort((a, b) => b.p - a.p || a.id - b.id);
    for (const pass of [0, 1]) {
      for (const { id } of smallRank) {
        if (smalls.length >= smallGoal) break;
        if (tiers[id] === 0) continue;
        if (pass === 0 && smalls.some((s) => distTorus(w, s, id) < D0 * 0.78)) continue;
        tiers[id] = 0;
        smalls.push(id);
      }
    }
  }

  return { tiers, g, fronts };
}

/** 把第一层排好的星云改成新版「四阶黄金韵律」错落。 */
export function rhythm(w: SpaceWorld, songs: Track[], seed = 0): SpaceWorld {
  const n = songs.length;
  const mag = new Float32Array(n).fill(RHYTHM_TIERS.L1);
  if (!n) return { ...w, mag };
  const score = songs.map((t, i) => curateScore(t, i, seed));
  const grouped = w.mode === 'cluster' && w.clusters.length > 0;
  const { tiers, g, fronts } = grouped
    ? assignClusterTiers(w, songs, score, seed)
    : assignFieldTiers(w, songs, score, seed);

  for (let i = 0; i < n; i++) mag[i] = tierMag(tiers[i] as 0 | 1 | 2 | 3, i, seed);
  const pack = grouped ? RHYTHM_CLUSTER_PACK : RHYTHM_PACK;
  return packSpace(w, mag, g, fronts, seed ? { ...pack, seed } : pack);
}
