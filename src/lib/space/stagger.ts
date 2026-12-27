import { CARD_WIDTH } from '../layout';
import type { Track } from '../catalog';
import { mulberry32 } from '../rng';
import { chromaOf, toneOf } from './tone';
import { lensDelta } from './lens';
import { buildGrid, wrapDelta, zoomFloor, type SpaceWorld } from './world';

/**
 * 星云的第二层：封面怎么摆（均匀 / 错落，NEBULA_UI_SYSTEM §8.0，#485 正式落地）。
 *
 * 第一层（world.ts）管谁挨着谁：按颜色、按歌手、随机。这里拿它排好的结果再加工，管每张多大、隔多开：
 *   1. 四阶黄金韵律（每档叠加极轻微 ±2–3% 有机微差，抹平断崖、去机械感）：
 *      - L3 主峰（1.66 ± 0.04，约 8%）：一屏 2–6 张视觉锚点；
 *      - L2 肩峰（1.24 ± 0.04，约 22%）：承接大与小的中声部桥梁；
 *      - L1 基准（0.90 ± 0.03，约 48%）：稳住整片星云的丰盛密度；
 *      - L0 伴星（0.72 ± 0.02，约 22%）：穿插在大/中卡脚下的精致小卡，破齐整、造空气。
 *   2. 兼顾彩色魅力与黑白 / 深沉 / 极简低饱和美学；同专辑重复封面自动降阶陪衬；
 *      按歌手时 ≥20 首大星团按规模配 2–4 张不同专辑主峰、2 首小歌手配一中一小；
 *      按颜色时按粗色区均衡出峰并收轻小片切缝，保住彩虹连续流动。
 *   3. 大疏小密：大卡四周呼吸略宽且更稳重（massPow = 2.4），中小卡灵动嵌合进大卡边角空隙，全程零重叠。
 *   4. 支持一键重骰（seed > 0）：只重排大小格局，不打乱第一层位置记忆，且守住无封面不放大与零重叠。
 *   5. 正在播放的那张经 Spotlight 长到主峰尺度（FRONT = 1.70），周围让开，换歌时平滑回落。
 *
 * 坐标：px / py 仍是卡片盒中心，卡片以盒中心缩放，所以一张倍率 m 的卡片占的地就是 172m × 218m 的矩形。
 */

/** 正在播放主角目标倍率与基准参考倍率（供 frontness / 展签字号换算） */
export const FRONT = 1.7;
export const BASE = 0.88;

/** 四阶中心倍率（与基准面积接近守恒，同一视角封面数量几乎不缩水） */
export const TIERS = {
  L3: 1.66,
  L2: 1.24,
  L1: 0.9,
  L0: 0.72,
} as const;

const TIER_JITTER = {
  L3: 0.04,
  L2: 0.04,
  L1: 0.03,
  L0: 0.02,
} as const;

interface PackOptions {
  gapX: number;
  gapY: number;
  gapK: number;
  padGroup: number;
  padPatch: number;
  pull: number;
  fill: number;
  cloudMax: number;
  cloudFill: number;
  cloudWide: number;
  massPow: number;
  seed?: number;
}

const FIELD_PACK: PackOptions = {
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

const CLUSTER_PACK: PackOptions = {
  ...FIELD_PACK,
  gapK: 0.068,
  padGroup: 34,
  fill: 0.76,
};

/** 卡片盒的半宽、半高（封面 172 + 标题区 46） */
const HW = CARD_WIDTH / 2;
const HH = 109;
/** 收紧途中每次碰着时往侧面滑多少 */
const SLIP = 3.5;
/** 邻居表多收的一圈 */
const SKIN = 90;
/** 剩下的重叠小于它就算分开了（留的空里还有余量，屏幕上碰不到） */
const DONE = 0.4;

function mod(v: number, T: number): number {
  return ((v % T) + T) % T;
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 倍率 m 的卡片占的半宽、半高，已含一半留的空；air = 空留几成。 */
const halfW = (m: number, air = 1, gapX = FIELD_PACK.gapX, gapK = FIELD_PACK.gapK): number =>
  HW * m + (HW * m * gapK + gapX / 2) * air;
const halfH = (m: number, air = 1, gapY = FIELD_PACK.gapY, gapK = FIELD_PACK.gapK): number =>
  HH * m + (HW * m * gapK + gapY / 2) * air;

/** 排布里的一块地：一张卡片，或一个歌手名。 */
interface Bodies {
  n: number;
  x: Float64Array;
  y: Float64Array;
  hw: Float64Array;
  hh: Float64Array;
  /** 属于哪一片（歌手 / 主峰），不同片之间多留 pad；-1 = 不属于任何一片 */
  g: Int32Array;
  /** 被推时让多少：越大越灵活，0 = 不动 */
  free: Float64Array;
}

function bodies(n: number): Bodies {
  return {
    n,
    x: new Float64Array(n),
    y: new Float64Array(n),
    hw: new Float64Array(n),
    hh: new Float64Array(n),
    g: new Int32Array(n).fill(-1),
    free: new Float64Array(n).fill(1),
  };
}

/**
 * 把挨得太近的两块推开（方块，不是圆）。画布首尾相接（T > 0）或是一片平地（T = 0）。
 * 邻居表带一圈余量，走远了才重建。推的方向取重叠少的那边；收紧途中再顺带往侧面滑一点（slip，px），
 * 不然一整列封面会上下顶成一条绕满画布的链，谁也不往旁边让，早早就收不动了。
 */
class Solver {
  private pa = new Int32Array(0);
  private pb = new Int32Array(0);
  private pairs = 0;
  private readonly ox: Float64Array;
  private readonly oy: Float64Array;
  private readonly next: Int32Array;
  private readonly rng: () => number;

  constructor(
    private readonly b: Bodies,
    private readonly pad: number,
    seed = 0,
  ) {
    this.ox = new Float64Array(b.n);
    this.oy = new Float64Array(b.n);
    this.next = new Int32Array(b.n);
    this.rng = mulberry32(20261223 + seed * 9973);
  }

  private index(T: number): void {
    const { n, x, y, hw, hh } = this.b;
    let ex = 0;
    let ey = 0;
    for (let i = 0; i < n; i++) {
      ex = Math.max(ex, hw[i]!);
      ey = Math.max(ey, hh[i]!);
    }
    let x0 = 0;
    let y0 = 0;
    let W = T;
    let H = T;
    if (!T) {
      x0 = y0 = Infinity;
      W = H = -Infinity;
      for (let i = 0; i < n; i++) {
        x0 = Math.min(x0, x[i]!);
        y0 = Math.min(y0, y[i]!);
        W = Math.max(W, x[i]!);
        H = Math.max(H, y[i]!);
      }
      W = W - x0 + 1;
      H = H - y0 + 1;
    }
    const cols = Math.max(1, Math.floor(W / 200));
    const rows = Math.max(1, Math.floor(H / 200));
    const cw = W / cols;
    const ch = H / rows;
    const head = new Int32Array(cols * rows).fill(-1);
    const gx = (i: number) => (T ? mod(Math.floor(x[i]! / cw), cols) : Math.min(cols - 1, Math.floor((x[i]! - x0) / cw)));
    const gy = (i: number) => (T ? mod(Math.floor(y[i]! / ch), rows) : Math.min(rows - 1, Math.floor((y[i]! - y0) / ch)));
    for (let i = 0; i < n; i++) {
      const k = gy(i) * cols + gx(i);
      this.next[i] = head[k]!;
      head[k] = i;
      this.ox[i] = x[i]!;
      this.oy[i] = y[i]!;
    }
    this.pairs = 0;
    for (let i = 0; i < n; i++) {
      const rx = Math.min(Math.ceil((hw[i]! + ex + this.pad + SKIN) / cw), T ? Math.floor((cols - 1) / 2) : cols);
      const ry = Math.min(Math.ceil((hh[i]! + ey + this.pad + SKIN) / ch), T ? Math.floor((rows - 1) / 2) : rows);
      const cx = gx(i);
      const cy = gy(i);
      for (let v = -ry; v <= ry; v++) {
        const r = T ? mod(cy + v, rows) : cy + v;
        if (r < 0 || r >= rows) continue;
        for (let u = -rx; u <= rx; u++) {
          const c = T ? mod(cx + u, cols) : cx + u;
          if (c < 0 || c >= cols) continue;
          for (let j = head[r * cols + c]!; j >= 0; j = this.next[j]!) {
            if (j <= i) continue;
            const dx = T ? wrapDelta(x[j]! - x[i]!, T) : x[j]! - x[i]!;
            if (Math.abs(dx) > hw[i]! + hw[j]! + this.pad + SKIN) continue;
            const dy = T ? wrapDelta(y[j]! - y[i]!, T) : y[j]! - y[i]!;
            if (Math.abs(dy) > hh[i]! + hh[j]! + this.pad + SKIN) continue;
            if (this.pairs === this.pa.length) {
              const size = Math.max(1024, this.pa.length * 2);
              const a = new Int32Array(size);
              const b = new Int32Array(size);
              a.set(this.pa);
              b.set(this.pb);
              this.pa = a;
              this.pb = b;
            }
            this.pa[this.pairs] = i;
            this.pb[this.pairs++] = j;
          }
        }
      }
    }
  }

  /** 推 rounds 轮，返回还剩的最大重叠（不到 DONE 就算分开了，提前停）。 */
  run(T: number, rounds: number, slip = 0): number {
    const { n, x, y, hw, hh, g, free } = this.b;
    this.index(T);
    let worst = 0;
    for (let r = 0; r < rounds; r++) {
      worst = 0;
      for (let k = 0; k < this.pairs; k++) {
        const i = this.pa[k]!;
        const j = this.pb[k]!;
        const extra = g[i] !== g[j] || g[i]! < 0 ? this.pad : 0;
        let dx = x[j]! - x[i]!;
        if (T) dx -= T * Math.round(dx / T);
        const ox = hw[i]! + hw[j]! + extra - Math.abs(dx);
        if (ox <= 0) continue;
        let dy = y[j]! - y[i]!;
        if (T) dy -= T * Math.round(dy / T);
        const oy = hh[i]! + hh[j]! + extra - Math.abs(dy);
        if (oy <= 0) continue;
        const o = ox < oy ? ox : oy;
        if (o > worst) worst = o;
        const share = free[i]! + free[j]!;
        if (!share) continue;
        const fi = free[i]! / share;
        const side = slip ? slip * this.rng() : 0;
        const sx = (dx >= 0 ? 1 : -1) * (ox < oy ? ox : Math.min(ox, side));
        const sy = (dy >= 0 ? 1 : -1) * (ox < oy ? Math.min(oy, side) : oy);
        x[i]! -= sx * fi;
        x[j]! += sx * (1 - fi);
        y[i]! -= sy * fi;
        y[j]! += sy * (1 - fi);
      }
      if (worst < DONE) break;
      if (r % 4 === 3) {
        for (let i = 0; i < n; i++) {
          if (Math.abs(x[i]! - this.ox[i]!) + Math.abs(y[i]! - this.oy[i]!) > SKIN / 2) {
            this.index(T);
            break;
          }
        }
      }
    }
    return worst;
  }
}

/** 封面策展评分：高饱和耐看封面得分高，同时尊重黑白 / 深沉电影感 / 极简亮调封面；无封面恒为 -1。 */
function curateScore(track: Track, idx: number, seed: number): number {
  if (!track.cover) return -1;
  const t = toneOf(track.cover);
  const jitter = (hashStr(`${track.cover}#${idx}#${seed}`) % 10000) / 10000;
  if (!t) return seed === 0 ? 0.34 + jitter * 0.18 : 0.24 + jitter * 0.66;
  const L = t[0];
  const C = chromaOf(t);
  const vivid = Math.min(1, C / 0.11) * (1 - Math.min(1, Math.abs(L - 0.52) / 0.46) * 0.42);
  const mono = C < 0.035 ? (L < 0.30 || L > 0.68 ? 0.76 : 0.52) : 0;
  const aesthetic = Math.max(0.28 + 0.64 * vivid, mono);
  return seed === 0 ? aesthetic * 0.82 + jitter * 0.18 : aesthetic * 0.34 + jitter * 0.66;
}

/** 同一档位内叠加 ±2%–3% 的有机微差，避免“死板套 4 个固定号”的机械感。 */
function tierMag(tier: 0 | 1 | 2 | 3, idx: number, seed: number): number {
  const u = ((hashStr(`mag:${idx}:${seed}`) % 10000) / 10000) * 2 - 1;
  if (tier === 3) return TIERS.L3 + u * TIER_JITTER.L3;
  if (tier === 2) return TIERS.L2 + u * TIER_JITTER.L2;
  if (tier === 1) return TIERS.L1 + u * TIER_JITTER.L1;
  return TIERS.L0 + u * TIER_JITTER.L0;
}

function distTorus(w: SpaceWorld, a: number, b: number): number {
  return Math.hypot(wrapDelta(w.px[a]! - w.px[b]!, w.period), wrapDelta(w.py[a]! - w.py[b]!, w.period));
}

function albumKey(track: Track, idx: number): string {
  return track.cover || track.album || `#${idx}`;
}

/** 按歌手星团分配四阶：大星团多主峰（上限 4），2 首小歌手一中一小，单曲点缀填隙。 */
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
    if (pickedL2.length < medGoal) {
      for (const id of valid) {
        if (pickedL2.length >= medGoal) break;
        if (tiers[id]! >= 2) continue;
        if (pickedL2.some((f) => distTorus(w, f, id) < medDist * 0.6)) continue;
        tiers[id] = 2;
        pickedL2.push(id);
      }
    }

    // 伴星小卡：约 20%，优先同专辑重复封面的陪衬曲
    const smallGoal = m >= 4 ? Math.max(1, Math.round(m * 0.2)) : 0;
    const l32Covers = new Set([...pickedL3, ...pickedL2].map((id) => albumKey(songs[id]!, id)));
    const rest = order.filter((id) => tiers[id] === 1);
    const smallCand = [
      ...rest.filter((id) => score[id]! < 0 || l32Covers.has(albumKey(songs[id]!, id))),
      ...rest.filter((id) => score[id]! >= 0 && !l32Covers.has(albumKey(songs[id]!, id))).reverse(),
    ];
    for (let i = 0; i < Math.min(smallGoal, smallCand.length); i++) tiers[smallCand[i]!] = 0;
  });

  // 单曲歌手：若整份歌单没有多曲星团产出主峰，按蓝噪声提拔约 8% 主峰避免合辑画面发平；其余约 18% 中卡、20% 伴星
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

/** 按颜色 / 随机分配四阶：粗色区均衡挑主峰 → 肩峰中卡承接 → 同专与近邻伴星造呼吸 → 其余基准。 */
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

  // 1) L3 主峰（约 8%）
  const perHero = n < 16 ? Math.max(4, Math.ceil(n / 2)) : 12;
  const D3 = 0.84 * unit * Math.sqrt(perHero);
  const heroCap = n <= 3 ? 1 : Math.max(1, Math.round(n * 0.1));
  const fronts: number[] = [];
  const usedL3Cover = new Set<string>();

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

  // 2) L2 肩峰中卡（约 22%）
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
      const minF = pass === 0 ? D2 * 0.58 : D2 * 0.48;
      const minM = pass === 0 ? D2 * 0.94 : D2 * 0.72;
      if (fronts.some((f) => distTorus(w, f, id) < minF)) continue;
      if (meds.some((m) => distTorus(w, m, id) < minM)) continue;
      tiers[id] = 2;
      meds.push(id);
      usedL2Cover.add(ck);
    }
  }

  // 3) L0 伴星小卡（约 22%）
  const smallGoal = n < 5 ? 0 : Math.round(n * 0.22);
  if (smallGoal > 0) {
    const D0 = 0.76 * unit * Math.sqrt(3.2);
    const bigCovers = new Set([...fronts, ...meds].map((id) => albumKey(songs[id]!, id)));
    const smalls: number[] = [];
    const rest = globalOrder.filter((id) => tiers[id] === 1);
    const rng = mulberry32(0x3b71 ^ Math.imul(seed + 1, 2246822519));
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

/** 物理排布：推开重叠并收紧画布（小歌单聚拢为居中云团，大歌单收紧首尾相接画布）。 */
function packSpace(
  w: SpaceWorld,
  mag: Float32Array,
  g: Int32Array,
  fronts: readonly number[],
  opt: PackOptions,
): SpaceWorld {
  const n = w.px.length;
  if (!n) return { ...w, mag };

  const grouped = w.mode === 'cluster' && w.clusters.length > 0;
  const labels = w.clusters.map((c, k) => ({ c, k })).filter((e) => e.c.label);
  const m = n + labels.length;
  const b = bodies(m);
  for (let i = 0; i < n; i++) {
    b.x[i] = w.px[i]!;
    b.y[i] = w.py[i]!;
    b.hw[i] = halfW(mag[i]!, 1, opt.gapX, opt.gapK);
    b.hh[i] = halfH(mag[i]!, 1, opt.gapY, opt.gapK);
    b.g[i] = g[i]!;
    b.free[i] = 1 / Math.pow(mag[i]!, opt.massPow);
  }
  labels.forEach(({ c, k }, i) => {
    const L = c.label!;
    b.x[n + i] = L.x;
    b.y[n + i] = L.y;
    b.hw[n + i] = L.w / 2 + 8;
    b.hh[n + i] = L.h / 2 + 12;
    b.g[n + i] = k;
    b.free[n + i] = 0.35;
  });

  let T = w.period;
  const G = grouped ? w.clusters.length : fronts.length;
  if (!grouped && opt.pull > 0) {
    for (let i = 0; i < n; i++) {
      const f = fronts[g[i]!];
      if (f === undefined) continue;
      b.x[i]! -= wrapDelta(w.px[i]! - w.px[f]!, T) * opt.pull;
      b.y[i]! -= wrapDelta(w.py[i]! - w.py[f]!, T) * opt.pull;
    }
  }
  const pad = grouped ? opt.padGroup : opt.padPatch;

  let need = 0;
  for (let i = 0; i < m; i++) need += 4 * b.hw[i]! * b.hh[i]!;
  const solver = new Solver(b, pad, opt.seed ?? 0);

  const cloud = n < opt.cloudMax;
  const goal = Math.sqrt(need / opt.fill);
  let home: SpaceWorld['home'];
  if (cloud) {
    const c = T / 2;
    for (let i = 0; i < m; i++) {
      const u = (b.x[i]! - c) / c;
      const v = (b.y[i]! - c) / c;
      b.x[i] = u * Math.sqrt(Math.max(0, 1 - (v * v) / 2)) * c * 1.24;
      b.y[i] = (v * Math.sqrt(Math.max(0, 1 - (u * u) / 2)) * c) / 1.24;
    }
    let fit = Infinity;
    let wide = opt.cloudWide;
    let best = { x: b.x.slice(), y: b.y.slice() };
    for (let k = 0, stuck = 0; k < 120 && stuck < 12; k++) {
      const off = wide / opt.cloudWide;
      shrink(b, off > 1 ? 0.93 : off < 0.8 ? 1.02 : 0.985, off < 1 ? 0.93 : off > 1.25 ? 1.02 : 0.985, grouped);
      solver.run(0, 60, SLIP);
      if (solver.run(0, 60) > DONE) solver.run(0, 200);
      const box = bounds(b, n);
      const W = box.x1 - box.x0;
      const H = box.y1 - box.y0;
      wide = W / H;
      const now = Math.max(W / opt.cloudWide, H);
      if (now > fit * 0.995) stuck++;
      else {
        stuck = 0;
        fit = now;
        best = { x: b.x.slice(), y: b.y.slice() };
      }
      if (W * H < need / opt.cloudFill && off > 0.85 && off < 1.18) break;
    }
    b.x.set(best.x);
    b.y.set(best.y);
    solver.run(0, 400);
    const box = bounds(b, n);
    const W = box.x1 - box.x0;
    const H = box.y1 - box.y0;
    T = Math.max(2200, 1.65 * W, 3.2 * H);
    const ox = T / 2 - (box.x0 + box.x1) / 2;
    const oy = T / 2 - (box.y0 + box.y1) / 2;
    for (let i = 0; i < m; i++) {
      b.x[i]! += ox;
      b.y[i]! += oy;
    }
    home = { x: T / 2, y: T / 2 };
  } else {
    solver.run(T, 80);
    for (let k = 0; k < 60; k++) {
      const q = Math.max(0.97, goal / T);
      if (q >= 0.9995 && q <= 1.0005) break;
      const sx = b.x.slice();
      const sy = b.y.slice();
      const t0 = T;
      T *= q;
      if (grouped) {
        for (let i = 0; i < m; i++) {
          const gi = b.g[i]!;
          if (gi < 0) {
            b.x[i]! *= q;
            b.y[i]! *= q;
          }
        }
        shiftGroups(b, G, q, t0);
      } else {
        for (let i = 0; i < m; i++) {
          b.x[i]! *= q;
          b.y[i]! *= q;
        }
      }
      if (solver.run(T, 40, SLIP) > DONE && solver.run(T, 120, SLIP * 2) > DONE && solver.run(T, 60) > DONE) {
        T = t0;
        b.x.set(sx);
        b.y.set(sy);
        break;
      }
      if (q > 0.97) break;
    }
    for (let k = 0; k < 12 && solver.run(T, 200) > DONE && solver.run(T, 120, SLIP) > DONE && solver.run(T, 200) > DONE; k++) {
      T *= 1.012;
      for (let i = 0; i < m; i++) {
        b.x[i]! *= 1.012;
        b.y[i]! *= 1.012;
      }
    }
  }

  const px = new Float64Array(n);
  const py = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    px[i] = mod(b.x[i]!, T);
    py[i] = mod(b.y[i]!, T);
  }
  const at = new Map(labels.map(({ k }, i) => [k, n + i]));
  const clusters = w.clusters.map((c, k) => {
    let sx = 0;
    let sy = 0;
    const o = c.ids[0]!;
    for (const id of c.ids) {
      sx += wrapDelta(px[id]! - px[o]!, T);
      sy += wrapDelta(py[id]! - py[o]!, T);
    }
    const cx = mod(px[o]! + sx / c.ids.length, T);
    const cy = mod(py[o]! + sy / c.ids.length, T);
    const r = Math.max(...c.ids.map((id) => Math.hypot(wrapDelta(px[id]! - cx, T), wrapDelta(py[id]! - cy, T)) + HW * mag[id]!)) + 12;
    const li = at.get(k);
    return { ...c, cx, cy, r, label: c.label && li !== undefined ? { ...c.label, x: b.x[li]!, y: b.y[li]! } : undefined };
  });
  const cards = w.cards.map((card, i) => ({ ...card, x: px[i]! - CARD_WIDTH / 2, y: py[i]! - 123 }));
  return { ...w, cards, px, py, period: T, clusters, grid: buildGrid(px, py, T), mag, home, group: g };
}

/** 把第一层排好的星云改成四阶黄金韵律的错落星云。seed = 0 为默认最优策展，seed > 0 为一键重骰。 */
export function stagger(w: SpaceWorld, songs: Track[], seed = 0): SpaceWorld {
  const n = songs.length;
  const mag = new Float32Array(n).fill(TIERS.L1);
  if (!n) return { ...w, mag };
  const score = songs.map((t, i) => curateScore(t, i, seed));
  const grouped = w.mode === 'cluster' && w.clusters.length > 0;
  const { tiers, g, fronts } = grouped
    ? assignClusterTiers(w, songs, score, seed)
    : assignFieldTiers(w, songs, score, seed);

  for (let i = 0; i < n; i++) mag[i] = tierMag(tiers[i] as 0 | 1 | 2 | 3, i, seed);
  const pack = grouped ? CLUSTER_PACK : FIELD_PACK;
  return packSpace(w, mag, g, fronts, seed ? { ...pack, seed } : pack);
}

/** 以整片的中心为心收紧。成团的：团与团靠拢，团里也往团心收，收得慢一半，团的样子不散。 */
function shrink(b: Bodies, qx: number, qy: number, grouped: boolean): void {
  const { n, x, y, g } = b;
  let ox = 0;
  let oy = 0;
  for (let i = 0; i < n; i++) {
    ox += x[i]! / n;
    oy += y[i]! / n;
  }
  const sum = new Map<number, [number, number, number]>();
  if (grouped) {
    for (let i = 0; i < n; i++) {
      if (g[i]! < 0) continue;
      const s = sum.get(g[i]!) ?? [0, 0, 0];
      s[0] += x[i]!;
      s[1] += y[i]!;
      s[2]++;
      sum.set(g[i]!, s);
    }
  }
  for (let i = 0; i < n; i++) {
    const s = sum.get(g[i]!);
    const gx = s ? s[0] / s[2] : x[i]!;
    const gy = s ? s[1] / s[2] : y[i]!;
    x[i]! += ((gx - ox) + (x[i]! - gx) / 2) * (qx - 1);
    y[i]! += ((gy - oy) + (y[i]! - gy) / 2) * (qy - 1);
  }
}

/** 首尾相接的画布从 t0 收到 t0 × q：每一团整个平移，团里不缩。 */
function shiftGroups(b: Bodies, G: number, q: number, t0: number): void {
  const first = new Int32Array(G).fill(-1);
  const sx = new Float64Array(G);
  const sy = new Float64Array(G);
  const cnt = new Float64Array(G);
  for (let i = 0; i < b.n; i++) {
    const k = b.g[i]!;
    if (k < 0) continue;
    if (first[k]! < 0) first[k] = i;
    b.x[i] = b.x[first[k]!]! + wrapDelta(b.x[i]! - b.x[first[k]!]!, t0);
    b.y[i] = b.y[first[k]!]! + wrapDelta(b.y[i]! - b.y[first[k]!]!, t0);
    sx[k]! += b.x[i]!;
    sy[k]! += b.y[i]!;
    cnt[k]!++;
  }
  for (let i = 0; i < b.n; i++) {
    const k = b.g[i]!;
    if (k < 0) continue;
    b.x[i]! += (sx[k]! / cnt[k]!) * (q - 1);
    b.y[i]! += (sy[k]! / cnt[k]!) * (q - 1);
  }
}

function bounds(b: Bodies, n: number): { x0: number; x1: number; y0: number; y1: number } {
  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (let i = 0; i < n; i++) {
    box.x0 = Math.min(box.x0, b.x[i]! - b.hw[i]!);
    box.x1 = Math.max(box.x1, b.x[i]! + b.hw[i]!);
    box.y0 = Math.min(box.y0, b.y[i]! - b.hh[i]!);
    box.y1 = Math.max(box.y1, b.y[i]! + b.hh[i]!);
  }
  return box;
}

/**
 * 镜头落在哪（打开、回到正在播放）。撒满整张画布时就对准那首歌；
 * 歌少、聚成一小片时，能整片放下就对准整片，放不下也不让镜头越过边。
 */
export function aim(w: SpaceWorld, id: number, zoom: number, vw: number, vh: number, lens: number): { x: number; y: number; zoom: number } {
  const on = id >= 0 && id < w.px.length;
  const at = on ? { x: w.px[id]!, y: w.py[id]! } : { x: w.home?.x ?? 0, y: w.home?.y ?? 0 };
  if (!w.home) return { ...at, zoom };
  const c0 = w.home;
  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (let i = 0; i < w.px.length; i++) {
    const m = i === id ? FRONT : w.mag![i]!;
    const x = wrapDelta(w.px[i]! - c0.x, w.period);
    const y = wrapDelta(w.py[i]! - c0.y, w.period);
    box.x0 = Math.min(box.x0, x - HW * m);
    box.x1 = Math.max(box.x1, x + HW * m);
    box.y0 = Math.min(box.y0, y - HH * m);
    box.y1 = Math.max(box.y1, y + HH * m);
  }
  const h = { x: c0.x + (box.x0 + box.x1) / 2, y: c0.y + (box.y0 + box.y1) / 2, hw: (box.x1 - box.x0) / 2, hh: (box.y1 - box.y0) / 2 };
  const rs = Math.hypot(vw, vh) / 2;
  const roomX = vw / 2 - 64;
  const roomY = vh / 2 - 92;
  const reach = (room: number, z: number) => {
    const d = lensDelta(lens, z);
    const u = room / Math.max(1e-6, rs * (1 + d) - d * room);
    return (u * rs) / z;
  };
  let z = 0.95;
  while (z > 0.5 && (reach(roomX, z) < h.hw || reach(roomY, z) < h.hh)) z -= 0.01;
  z = Math.max(z, zoomFloor(w, vw, vh));
  const slackX = Math.max(0, h.hw - reach(roomX, z));
  const slackY = Math.max(0, h.hh - reach(roomY, z));
  return {
    x: h.x + Math.min(slackX, Math.max(-slackX, wrapDelta(at.x - h.x, w.period))),
    y: h.y + 34 / z + Math.min(slackY, Math.max(-slackY, wrapDelta(at.y - h.y, w.period))),
    zoom: z,
  };
}

/** 这张有多像主峰：0 = 基准及以下，~0.44 = 肩峰中卡，1 = 主峰；均匀时返回 -1。 */
export function frontness(w: SpaceWorld, id: number): number {
  return w.mag ? Math.min(1, Math.max(0, (w.mag[id]! - BASE) / (FRONT - BASE))) : -1;
}

const GROW_MS = 900;
const STAR_ROOM = [
  [24, 1],
  [14, 1],
  [6, 1],
  [0, 0.7],
  [0, 0.35],
  [0, 0.1],
] as const;
const STAR_SLIPS = [0, 0.5, 1.5, 4, 0] as const;
const PLAN_MS = 2;
const REACH = 1200;
const WALL = 750;
const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

type Room = { i: number; dx: number; dy: number }[];

interface Spot {
  id: number;
  room: Room;
  plan: Generator<void, Room> | null;
  k: number;
  from: number;
  to: number;
  t0: number;
}

/**
 * 正在放的那张长到主峰大小，周围的让开；换歌时旧的缩回去、新的长出来，约一秒。
 * 它要是本来就是主峰，谁也不用动。直接改 world 的 px / py / mag，读它们的地方不用知道这回事。
 */
export class Spotlight {
  private readonly bx: Float64Array;
  private readonly by: Float64Array;
  private readonly bm: Float32Array;
  private readonly labels: { k: number; x: number; y: number }[] = [];
  private spots: Spot[] = [];
  private started = false;

  constructor(private readonly w: SpaceWorld) {
    this.bx = w.px.slice();
    this.by = w.py.slice();
    this.bm = w.mag!.slice();
    w.clusters.forEach((c, k) => {
      if (c.label) this.labels.push({ k, x: c.label.x, y: c.label.y });
    });
  }

  /** 该卡片是否正在经历主角长大或缩回过渡（用于过渡期间锁住展签字号）。 */
  isMoving(id: number): boolean {
    return this.spots.some((s) => s.id === id && s.k !== s.to);
  }

  step(focus: number, now: number, instant: boolean, unseen = false): boolean {
    const cur = this.spots.find((s) => s.to === 1);
    let dirty = false;
    if (focus !== (cur?.id ?? -1)) {
      const jump = instant || !this.started;
      if (cur) Object.assign(cur, { from: cur.k, to: 0, t0: now, k: jump ? 0 : cur.k });
      if (focus >= 0) {
        const back = this.spots.find((s) => s.id === focus);
        const k = jump ? 1 : (back?.k ?? 0);
        this.spots = this.spots.filter((s) => s !== back);
        this.spots.push({ id: focus, room: back?.room ?? [], plan: back ? back.plan : this.roomFor(focus), k, from: k, to: 1, t0: now });
      }
      dirty = true;
    }
    this.started = true;
    let moving = false;
    for (const s of this.spots) {
      if (s.plan && s.to === 1) {
        const until = performance.now() + PLAN_MS;
        let r = s.plan.next();
        while (!r.done && (s.k === 1 || performance.now() < until)) r = s.plan.next();
        if (!r.done) {
          moving = true;
          continue;
        }
        Object.assign(s, { room: r.value, plan: null, t0: now });
        dirty = true;
      }
      if (s.k === s.to) continue;
      const t = unseen ? 1 : Math.min(1, (now - s.t0) / GROW_MS);
      s.k = t >= 1 ? s.to : s.from + (s.to - s.from) * ease(t);
      dirty = true;
      if (t < 1) moving = true;
    }
    this.spots = this.spots.filter((s) => s.k > 0 || s.to === 1);
    if (dirty) this.apply();
    return moving;
  }

  private *roomFor(id: number): Generator<void, Room> {
    const { bx, by, bm, w } = this;
    if (bm[id]! >= FRONT - 0.01) return [];
    const T = w.period;
    const n = bx.length;
    const whole = T / 2 < REACH + WALL;
    const R = whole ? T / 2 : REACH;
    const still = (d: number): boolean => !whole && d >= REACH;
    const grow = HW * (FRONT - bm[id]!);
    const near: { i: number; x: number; y: number; d: number }[] = [];
    const take = (i: number, wx: number, wy: number) => {
      const x = wrapDelta(wx - bx[id]!, T);
      const y = wrapDelta(wy - by[id]!, T);
      const d = Math.hypot(x, y);
      if (whole || d < REACH + WALL) near.push({ i, x, y, d });
    };
    for (let i = 0; i < n; i++) take(i, bx[i]!, by[i]!);
    this.labels.forEach((L, k) => take(n + k, L.x, L.y));
    const b = bodies(near.length);
    near.forEach((o, j) => {
      const L = o.i >= n ? w.clusters[this.labels[o.i - n]!.k]!.label! : null;
      const m = L ? 0 : o.i === id ? FRONT : bm[o.i]!;
      const star = o.i === id;
      const push = star || o.d >= R ? 1 : 1 + (grow / Math.max(1, Math.abs(o.x), Math.abs(o.y))) * (1 - o.d / R) ** 2;
      b.x[j] = o.x * push;
      b.y[j] = o.y * push;
      if (L) {
        b.hw[j] = L.w / 2 + 8;
        b.hh[j] = L.h / 2 + 12;
      }
      b.g[j] = L ? this.labels[o.i - n]!.k : w.group![o.i]!;
      b.free[j] = star || still(o.d) ? 0 : 1 / (L ? 3 : m * m);
    });
    const me = near.findIndex((o) => o.i === id);
    const x0 = b.x.slice();
    const y0 = b.y.slice();
    search: for (const [room, air] of STAR_ROOM) {
      near.forEach((o, j) => {
        b.x[j] = x0[j]!;
        b.y[j] = y0[j]!;
        if (o.i >= n) return;
        const m = j === me ? FRONT : bm[o.i]!;
        b.hw[j] = halfW(m, air) + (j === me ? room : 0);
        b.hh[j] = halfH(m, air) + (j === me ? room : 0);
      });
      const solver = new Solver(b, 0);
      for (const slip of STAR_SLIPS) {
        if (solver.run(whole ? T : 0, 200, slip) <= DONE) break search;
        yield;
      }
    }
    return near.map((o, j) => ({ i: o.i, dx: b.x[j]! - o.x, dy: b.y[j]! - o.y })).filter((r) => Math.abs(r.dx) + Math.abs(r.dy) > 0.05);
  }

  private apply(): void {
    const { px, py, mag, clusters } = this.w;
    const n = px.length;
    px.set(this.bx);
    py.set(this.by);
    mag!.set(this.bm);
    for (const L of this.labels) Object.assign(clusters[L.k]!.label!, { x: L.x, y: L.y });
    for (const s of this.spots) {
      mag![s.id] = this.bm[s.id]! + Math.max(0, FRONT - this.bm[s.id]!) * s.k;
      for (const r of s.room) {
        if (r.i < n) {
          px[r.i]! += r.dx * s.k;
          py[r.i]! += r.dy * s.k;
        } else {
          const label = clusters[this.labels[r.i - n]!.k]!.label!;
          label.x += r.dx * s.k;
          label.y += r.dy * s.k;
        }
      }
    }
  }
}
