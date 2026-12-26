import { CARD_WIDTH } from '../layout';
import type { Track } from '../catalog';
import { mulberry32 } from '../rng';
import { chromaOf, toneOf } from './tone';
import { lensDelta } from './lens';
import { buildGrid, wrapDelta, zoomFloor, type SpaceWorld } from './world';

/**
 * 星云的第二层：封面怎么摆（均匀 / 错落）。
 *
 * 第一层（world.ts）管谁挨着谁：按颜色、按歌手、随机。这里拿它排好的结果再加工，管每张多大、隔多开：
 *   - 每一小片挑一张当门面放大，其余一样大。按歌手 = 每位歌手一张；按颜色 = 每片颜色一张；随机 = 只当节奏；
 *   - 放大以后周围的往外让，再把整片一点点收紧，收到刚好谁也不碰谁为止（连同封面下面的歌名）。
 * 每首歌还在原来那一带，位置的含义不变，换排法和换摆法互不相干。
 *
 * 坐标：px / py 仍是卡片盒中心，卡片以盒中心缩放，所以一张倍率 m 的卡片占的地就是 172m × 218m 的矩形。
 */

/** 门面 / 其余的倍率（均匀时每张都是 1） */
export const FRONT = 1.7;
export const BASE = 0.88;
/** 排布的间距与密度参数（现版错落与新版韵律共用同一套物理求解器，各自传参） */
export interface PackOptions {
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
  /** 质量指数：free = 1 / mag^massPow，越大则大卡越稳、小卡越主动往空隙里嵌 */
  massPow?: number;
  /** 求解器随机种子 */
  seed?: number;
}

/** 现版错落的默认参数 */
const STAGGER_PACK: PackOptions = {
  gapX: 12,
  gapY: 14,
  gapK: 0.06,
  padGroup: 40,
  padPatch: 36,
  pull: 0.1,
  fill: 0.74,
  cloudMax: 64,
  cloudFill: 0.62,
  cloudWide: 1.72,
  massPow: 2,
};
/** 平均几首歌一张门面（按颜色 / 随机） */
const PER_FRONT = 8;
/** 一位歌手收了几首才给门面（按歌手） */
const MIN_GROUP = 3;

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

/** 倍率 m 的卡片占的半宽、半高，已含一半留的空；air = 空留几成。 */
const halfW = (m: number, air = 1, gapX = STAGGER_PACK.gapX, gapK = STAGGER_PACK.gapK): number =>
  HW * m + (HW * m * gapK + gapX / 2) * air;
const halfH = (m: number, air = 1, gapY = STAGGER_PACK.gapY, gapK = STAGGER_PACK.gapK): number =>
  HH * m + (HW * m * gapK + gapY / 2) * air;

/** 排布里的一块地：一张卡片，或一个歌手名。 */
interface Bodies {
  n: number;
  x: Float64Array;
  y: Float64Array;
  hw: Float64Array;
  hh: Float64Array;
  /** 属于哪一片（歌手 / 门面），不同片之间多留 pad；-1 = 不属于任何一片 */
  g: Int32Array;
  /** 被推时让多少：1 = 正常，0 = 不动 */
  free: Float64Array;
}

function bodies(n: number): Bodies {
  return { n, x: new Float64Array(n), y: new Float64Array(n), hw: new Float64Array(n), hh: new Float64Array(n), g: new Int32Array(n).fill(-1), free: new Float64Array(n).fill(1) };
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
  /** 上次建邻居表时的位置 */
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
      // 只有 j 比 i 大的一对才收，所以两边都按最大的那块找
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

/** 一张封面撑不撑得住大尺寸：颜色鲜、明暗适中的高；大片纯白、纯黑、灰蒙蒙的低。 */
function photogenic(track: Track): number {
  const t = toneOf(track.cover);
  if (!t) return track.cover ? 0.2 : -1;
  const vivid = Math.min(1, chromaOf(t) / 0.12);
  const mid = 1 - Math.min(1, Math.abs(t[0] - 0.52) / 0.42);
  return 0.62 * vivid + 0.38 * mid;
}

/** 谁当门面。返回每首歌属于哪张门面（g）和门面本身。seed > 0 时重骰大小，但仍守住无封面不当门面与间距约束。 */
function pickFronts(w: SpaceWorld, songs: Track[], seed = 0): { fronts: number[]; g: Int32Array } {
  const n = songs.length;
  const g = new Int32Array(n).fill(-1);
  const raw = songs.map(photogenic);
  let score = raw;
  if (seed > 0) {
    const r = mulberry32(0x51a9e3 ^ Math.imul(seed, 2654435761));
    score = raw.map((v) => (v < 0 ? -1 : v * 0.35 + r() * 0.65));
  }
  if (w.mode === 'cluster' && w.clusters.length) {
    // 按歌手：每位歌手一张；只收了一两首的歌手不挑
    const fronts: number[] = [];
    const used = new Set<string>();
    w.clusters.forEach((c, k) => {
      if (c.ids.length < 2) return;
      for (const id of c.ids) g[id] = k;
      if (c.ids.length < MIN_GROUP) return;
      const order = [...c.ids].sort((a, b) => score[b]! - score[a]! || a - b);
      const best = order.find((id) => !used.has(songs[id]!.cover ?? '')) ?? order[0]!;
      used.add(songs[best]!.cover ?? '');
      fronts.push(best);
    });
    return { fronts, g };
  }
  // 按颜色 / 随机：分数高的先挑，挑中的周围一片都归它，直到每首歌都有归属
  const D = 0.835 * Math.sqrt(((w.period * w.period) / Math.max(1, n)) * PER_FRONT);
  const fronts: number[] = [];
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => score[b]! - score[a]! || a - b);
  for (const id of order) {
    if (score[id]! < 0) break;
    const ok = fronts.every((f) => {
      const d = Math.hypot(wrapDelta(w.px[f]! - w.px[id]!, w.period), wrapDelta(w.py[f]! - w.py[id]!, w.period));
      return d >= (songs[f]!.cover === songs[id]!.cover ? D * 2.4 : D);
    });
    if (ok) fronts.push(id);
  }
  for (let i = 0; i < n; i++) {
    let bd = Infinity;
    fronts.forEach((f, k) => {
      const d = Math.hypot(wrapDelta(w.px[f]! - w.px[i]!, w.period), wrapDelta(w.py[f]! - w.py[i]!, w.period));
      if (d < bd) {
        bd = d;
        g[i] = k;
      }
    });
  }
  return { fronts, g };
}

/** 共享物理排布：拿到每张卡的倍率 mag、归属组 g 与锚点 fronts，推开并收紧至零重叠。 */
export function packSpace(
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
  const massPow = opt.massPow ?? 2;
  for (let i = 0; i < n; i++) {
    b.x[i] = w.px[i]!;
    b.y[i] = w.py[i]!;
    b.hw[i] = halfW(mag[i]!, 1, opt.gapX, opt.gapK);
    b.hh[i] = halfH(mag[i]!, 1, opt.gapY, opt.gapK);
    b.g[i] = g[i]!;
    b.free[i] = 1 / Math.pow(mag[i]!, massPow);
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
    // 歌少：以画布正中为心收成一小片，四周是空的
    const c = T / 2;
    // 方 → 圆，再压成横的
    for (let i = 0; i < m; i++) {
      const u = (b.x[i]! - c) / c;
      const v = (b.y[i]! - c) / c;
      b.x[i] = u * Math.sqrt(Math.max(0, 1 - (v * v) / 2)) * c * 1.24;
      b.y[i] = (v * Math.sqrt(Math.max(0, 1 - (u * u) / 2)) * c) / 1.24;
    }
    // 一次次往中间收，挤开，再收。目标是和屏幕差不多的横条：太高就压高、往两边让，太宽反过来。
    // 看的是装进一屏要多大（fit），记下最好的一次，连着几次没有更好就停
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
    // 画布要大到整片收进一屏时还看不见接回来的另一份（见 world.zoomFloor）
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
    // 最后收干净；还有碰着的就把画布放大一点点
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

/** 把第一层排好的星云改成错落的（现版二阶：门面 FRONT / 其余 BASE）。 */
export function stagger(w: SpaceWorld, songs: Track[], seed = 0): SpaceWorld {
  const n = songs.length;
  const mag = new Float32Array(n).fill(BASE);
  if (!n) return { ...w, mag };
  const { fronts, g } = pickFronts(w, songs, seed);
  for (const f of fronts) mag[f] = FRONT;
  return packSpace(w, mag, g, fronts, seed ? { ...STAGGER_PACK, seed } : STAGGER_PACK);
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
    // 展开到第一张旁边，再求平均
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
 * 歌少、聚成一小片时，死盯着一首会让整片偏到一边、另一边空着，所以能整片放下就对准整片，放不下也不让镜头越过边。
 */
export function aim(w: SpaceWorld, id: number, zoom: number, vw: number, vh: number, lens: number): { x: number; y: number; zoom: number } {
  const on = id >= 0 && id < w.px.length;
  const at = on ? { x: w.px[id]!, y: w.py[id]! } : { x: w.home?.x ?? 0, y: w.home?.y ?? 0 };
  if (!w.home) return { ...at, zoom };
  // 外框要把正在放的那张长大以后也算进去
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
  // 上下留出顶部按钮和播放条，左右留一点边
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
    // 播放条在下面，整片往上抬一点才是看着居中
    y: h.y + 34 / z + Math.min(slackY, Math.max(-slackY, wrapDelta(at.y - h.y, w.period))),
    zoom: z,
  };
}

/** 这张有多像门面：0 = 普通大小，1 = 门面（正在放的那张长大途中在两者之间）；均匀时没有门面，-1。 */
export function frontness(w: SpaceWorld, id: number): number {
  return w.mag ? Math.min(1, Math.max(0, (w.mag[id]! - BASE) / (FRONT - BASE))) : -1;
}

const GROW_MS = 900;
/** 主角四周比别人多留的空、大家之间的空留几成；周围实在挤不开就退到下一档 */
const STAR_ROOM = [
  [24, 1],
  [14, 1],
  [6, 1],
  [0, 0.7],
  [0, 0.35],
  [0, 0.1],
] as const;
/** 推不开时换一种往侧面滑的幅度接着推（同一档里接着上次的位置） */
const STAR_SLIPS = [0, 0.5, 1.5, 4, 0] as const;
/** 腾位置每帧最多算多久（毫秒）：歌多、按颜色排时常要试七八种摆法，一口气算完会在换歌那一刻卡一下 */
const PLAN_MS = 2;
/** 主角长大时，多远以内的让位；再往外 WALL 这么宽的一圈不动 */
const REACH = 1200;
const WALL = 750;
const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

type Room = { i: number; dx: number; dy: number }[];

interface Spot {
  id: number;
  /** 长到最大时谁挪多少：i < 歌数是歌，再往后是第几个歌手名 */
  room: Room;
  /** 还没算完谁挪多少（分几帧算）；算完之前先不长大 */
  plan: Generator<void, Room> | null;
  /** 0 = 原来大小，1 = 主角大小 */
  k: number;
  from: number;
  to: number;
  t0: number;
}

/**
 * 正在放的那张长到门面那么大，周围的让开；换歌时旧的缩回去、新的长出来，约一秒。
 * 它要是本来就是门面，谁也不用动。直接改 world 的 px / py / mag，读它们的地方（投影、画布、点击、搜索）不用知道这回事。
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

  /**
   * 每帧调用。返回 true = 还在变，请再来一帧。
   * instant = 不要动画、当帧到位（减少动态效果）；unseen = 舞台正被穿行整个盖着：位置照样分帧算，算完直接到位，不为没人看的动画每帧重画。
   */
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
        // 直接到位的（刚打开、减少动态效果）没有「慢慢长大」可等，一次算完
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

  /** 算出它长到最大时谁挪多少。每试一种摆法停一下，由 step 决定这一帧还接不接着算。 */
  private *roomFor(id: number): Generator<void, Room> {
    const { bx, by, bm, w } = this;
    if (bm[id]! >= FRONT - 0.01) return [];
    const T = w.period;
    const n = bx.length;
    // 大画布：REACH 以内的能挪，再往外一圈只当墙。小画布放不下这堵墙，整张一起让（首尾相接，没有边）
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
      // 先沿径向让出一截，越近让得越多；再一起推开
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
    // 只求不碰着，不再管片与片之间多留的缝，这样大家挪得最少；挤不开才往侧面滑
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
