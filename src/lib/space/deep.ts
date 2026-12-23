import type { Track } from '../catalog';
import { CARD_WIDTH } from '../layout';
import type { RNG } from '../rng';
import { chromaOf, toneOf } from './tone';

/**
 * 深空星云的排布（候选，舞台实验室「深空星云」，默认关；关着时这里的代码一行都不走）。
 *
 * 现在的星云每张封面一样大、间距一样，看起来是一面缩略图墙；而且间距按「中心距离」算，
 * 方形的封面斜着挨在一起时边角会互相压住。深空换一种撒法：
 *   - 封面分三等：大（约一成）、中（约三分之一）、小（其余）。大的先撒匀，中的填在之间，小的把剩下的空隙填满；
 *   - 按「方块」量距离，不按中心距离：每张封面连同标题区占一块地，谁也不进谁的地；
 *     间距里含了透镜的余量（屏幕外圈的径向压缩比封面缩小得快一点），所以在屏幕上也压不到；
 *   - 同一张封面只有一张当大 / 中的，其余的都是小的：一张专辑十几首歌不再是十几块一样的砖，而是一颗主星带几颗伴星；
 *   - 谁当大的：颜色鲜、明暗适中的封面优先（它们撑得住大尺寸），只在附近几个位置里换，不离开自己该在的颜色 / 歌手。
 *
 * 坐标说明：这里的 (x, y) 是**封面中心**，不是卡片盒中心；深空模式下卡片以封面中心为原点缩放。
 */
export const MAG_BIG = 1.5;
export const MAG_MID = 0.95;
export const MAG_SMALL = 0.6;
/** 伴星：同一张封面的第二、第三……首。坐的还是小位置，画得再小一点、周围更空，不会连成一排一样的砖 */
export const MAG_ECHO = 0.44;
/** 三等各占多少 */
const SHARE_BIG = 0.1;
const SHARE_MID = 0.34;
/** 标题区（世界坐标）：大、中两等的封面下面留；小的平时不显示标题 */
const CAPTION = 44;
/** 封面之间至少留的空（世界坐标）= 固定一截 + 两张封面平均宽度的一成多（给透镜外圈的径向压缩留的余量） */
const GAP = 22;
const GAP_K = 0.16;
/** 每首歌平均占多大一块地（世界坐标平方）：实测三等按上面的比例撒满时的值，用来一次估准周期 */
const AREA_PER_SONG = 66800;

/** 歌手星团与外面之间多留的空：比团里的间距大一截，才看得出谁和谁是一伙 */
const GROUP_GAP = 58;

const HALF = CARD_WIDTH / 2;
const TAU = Math.PI * 2;

export interface Slot {
  x: number;
  y: number;
  m: number;
  /** 属于哪个歌手星团；不属于任何一团的没有 */
  g?: number;
}

/** 歌手名占的一块地（中心 + 半宽半高，已含边距），封面和标题都不进去。 */
export interface Plate {
  x: number;
  y: number;
  hw: number;
  hh: number;
}

export const captionOf = (m: number): number => (m >= MAG_MID - 0.01 ? CAPTION : 0);
const gapOf = (a: number, b: number): number => GAP + GAP_K * HALF * (a + b);

/** 两张封面（连同标题区）是不是太近：dx / dy = b − a（封面中心），pad = 另外多留的空。 */
export function tooClose(dx: number, dy: number, a: number, b: number, pad = 0): boolean {
  const g = gapOf(a, b) + pad;
  if (Math.abs(dx) >= HALF * (a + b) + g) return false;
  const vertical = HALF * (a + b) + g + (dy >= 0 ? captionOf(a) : captionOf(b));
  return Math.abs(dy) < vertical;
}

function mod(v: number, T: number): number {
  return ((v % T) + T) % T;
}
function wrap(d: number, T: number): number {
  return d - T * Math.round(d / T);
}

/** 三等各要几张。只有几首歌时也要有一张大的当主角。 */
export function tierCounts(n: number, distinct = n): { big: number; mid: number; small: number } {
  const big = Math.min(distinct, Math.max(1, Math.round(n * SHARE_BIG)));
  const mid = Math.min(distinct - big, Math.max(2, Math.round(n * SHARE_MID)));
  return { big, mid, small: n - big - mid };
}

/** 歌少于这个数：不再均匀撒满（那样一屏只剩三四张、落点还可能一张都没有），而是聚成一小片星云悬在中间，四周是空的 */
export const CLOUD_MAX = 100;
/** 小星云左右两头之间至少留的空：转一圈回来之前有一段纯粹的深空，但不会空到找不着北 */
const CLOUD_VOID = 1500;
const CLOUD_MIN_T = 2400;
/** 宽屏上横着的椭圆比正圆好看 */
const CLOUD_WIDE = 1.26;

/** 小星云的轮廓：中心在 (T/2, T/2) 的椭圆，边缘一点起伏，不是一张圆盘。 */
export interface Cloud {
  T: number;
  rx: number;
  ry: number;
  phase: number;
}

/** 面积够放 n 首（每首 areaPerSong）的小星云；grow 放不下时一次次放大。 */
export function cloudFor(n: number, areaPerSong: number, grow: number, phase: number): Cloud {
  const r = Math.sqrt((n * areaPerSong) / Math.PI) * grow;
  const rx = r * CLOUD_WIDE;
  return { T: Math.max(CLOUD_MIN_T, 2 * rx + CLOUD_VOID), rx, ry: r / CLOUD_WIDE, phase };
}

function inCloud(c: Cloud, x: number, y: number): boolean {
  const u = (x - c.T / 2) / c.rx;
  const v = (y - c.T / 2) / c.ry;
  const a = Math.atan2(v, u);
  return Math.hypot(u, v) <= 1 + 0.07 * Math.sin(3 * a + c.phase) + 0.05 * Math.sin(5 * a - c.phase * 1.7);
}

/** 首尾相接画布上的占地登记（方格索引）。T = 0 表示不首尾相接（歌手星团内部用）。 */
export class Field {
  readonly slots: Slot[] = [];
  private readonly cell: number;
  private readonly cols: number;
  private readonly cells = new Map<number, number[]>();
  private readonly plates: Plate[] = [];
  /** 歌手名的地按「封面中心落在这一格就可能碰到」登记，查的时候只看一格 */
  private readonly plateCells = new Map<number, number[]>();

  constructor(private readonly T: number) {
    this.cols = T > 0 ? Math.max(1, Math.floor(T / 150)) : 0;
    this.cell = T > 0 ? T / this.cols : 150;
  }

  private key(gx: number, gy: number): number {
    return this.T > 0 ? mod(gy, this.cols) * this.cols + mod(gx, this.cols) : (gx + 4096) * 8192 + (gy + 4096);
  }

  private delta(d: number): number {
    return this.T > 0 ? wrap(d, this.T) : d;
  }

  /** apart：同等或更大的封面之间另外要求的最小中心距；g：这张封面属于哪一团。 */
  fits(x: number, y: number, m: number, apart = 0, g?: number): boolean {
    const gx = Math.floor(x / this.cell);
    const gy = Math.floor(y / this.cell);
    const near = this.plateCells.get(this.key(gx, gy));
    if (near) {
      const h = HALF * m;
      for (const k of near) {
        const p = this.plates[k]!;
        const dy = this.delta(p.y - y);
        if (Math.abs(this.delta(p.x - x)) < p.hw + h && dy > -(p.hh + h) && dy < p.hh + h + captionOf(m)) return false;
      }
    }
    const reach = Math.ceil(Math.max(HALF * (m + MAG_BIG) + gapOf(m, MAG_BIG) + CAPTION + GROUP_GAP, apart) / this.cell);
    const span = this.T > 0 ? Math.min(reach, Math.floor((this.cols - 1) / 2)) : reach;
    const a2 = apart * apart;
    for (let j = -span; j <= span; j++) {
      for (let i = -span; i <= span; i++) {
        const list = this.cells.get(this.key(gx + i, gy + j));
        if (!list) continue;
        for (const k of list) {
          const o = this.slots[k]!;
          const dx = this.delta(o.x - x);
          const dy = this.delta(o.y - y);
          if (a2 > 0 && o.m >= m - 0.01 && dx * dx + dy * dy < a2) return false;
          if (tooClose(dx, dy, m, o.m, o.g === g ? 0 : GROUP_GAP)) return false;
        }
      }
    }
    return true;
  }

  /** 歌手名的这块地上有没有封面。 */
  plateFits(p: Plate): boolean {
    const top = HALF * MAG_BIG + CAPTION;
    const x0 = Math.floor((p.x - p.hw - HALF * MAG_BIG) / this.cell);
    const x1 = Math.floor((p.x + p.hw + HALF * MAG_BIG) / this.cell);
    const y0 = Math.floor((p.y - p.hh - top) / this.cell);
    const y1 = Math.floor((p.y + p.hh + HALF * MAG_BIG) / this.cell);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        for (const k of this.cells.get(this.key(gx, gy)) ?? []) {
          const o = this.slots[k]!;
          const h = HALF * o.m;
          const dy = this.delta(p.y - o.y);
          if (Math.abs(this.delta(p.x - o.x)) < p.hw + h && dy > -(p.hh + h) && dy < p.hh + h + captionOf(o.m)) return false;
        }
      }
    }
    for (const o of this.plates) {
      if (Math.abs(this.delta(p.x - o.x)) < p.hw + o.hw && Math.abs(this.delta(p.y - o.y)) < p.hh + o.hh) return false;
    }
    return true;
  }

  add(x: number, y: number, m: number, g?: number): number {
    const k = this.slots.length;
    this.slots.push(g === undefined ? { x, y, m } : { x, y, m, g });
    const key = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    const list = this.cells.get(key);
    if (list) list.push(k);
    else this.cells.set(key, [k]);
    return k;
  }

  addPlate(p: Plate): void {
    const k = this.plates.length;
    this.plates.push(p);
    const ex = p.hw + HALF * MAG_BIG;
    const keys = new Set<number>();
    for (let gy = Math.floor((p.y - p.hh - HALF * MAG_BIG - CAPTION) / this.cell); gy <= Math.floor((p.y + p.hh + HALF * MAG_BIG) / this.cell); gy++) {
      for (let gx = Math.floor((p.x - ex) / this.cell); gx <= Math.floor((p.x + ex) / this.cell); gx++) keys.add(this.key(gx, gy));
    }
    keys.forEach((key) => {
      const list = this.plateCells.get(key);
      if (list) list.push(k);
      else this.plateCells.set(key, [k]);
    });
  }
}

/**
 * 在边长 T 的首尾相接画布上撒 count 个同等大小的位置，挨着已有的往外长（泊松圆盘的做法，距离换成方块）。
 * 返回实际撒下的个数。
 */
function grow(f: Field, T: number, m: number, count: number, apart: number, rng: RNG, cloud?: Cloud): number {
  const active = f.slots.map((_, i) => i);
  let placed = 0;
  let reseeds = 0;
  while (placed < count && reseeds < 400) {
    if (!active.length) {
      reseeds++;
      // 小星云的第一张放在正中间
      const x = cloud ? T / 2 + (reseeds === 1 ? 0 : (rng() * 2 - 1) * cloud.rx) : rng() * T;
      const y = cloud ? T / 2 + (reseeds === 1 ? 0 : (rng() * 2 - 1) * cloud.ry) : rng() * T;
      if ((!cloud || inCloud(cloud, x, y)) && f.fits(x, y, m, apart)) {
        active.push(f.add(x, y, m));
        placed++;
      }
      continue;
    }
    const ai = Math.floor(rng() * active.length);
    const p = f.slots[active[ai]!]!;
    const g = gapOf(p.m, m) + (p.g === undefined ? 0 : GROUP_GAP);
    const ex = HALF * (p.m + m) + g;
    let found = false;
    for (let k = 0; k < 22; k++) {
      const th = rng() * TAU;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const ey = HALF * (p.m + m) + g + (s >= 0 ? captionOf(p.m) : captionOf(m));
      // 这个方向上刚好不碰到的距离，再往外松一点
      const d = Math.max(apart, Math.min(ex / Math.max(1e-6, Math.abs(c)), ey / Math.max(1e-6, Math.abs(s)))) * (1 + rng() * rng() * 0.6) + 0.5;
      const x = mod(p.x + d * c, T);
      const y = mod(p.y + d * s, T);
      if ((cloud && !inCloud(cloud, x, y)) || !f.fits(x, y, m, apart)) continue;
      active.push(f.add(x, y, m));
      placed++;
      found = true;
      break;
    }
    if (!found) {
      active[ai] = active[active.length - 1]!;
      active.pop();
    }
  }
  return placed;
}

/**
 * 在边长 T 的画布上撒 n 个位置（大中小按比例，疏密均匀）；撒不下返回 null。前 big 个是大的，接着 mid 个中的，其余小的。
 * field 里可以先放好别的东西（歌手星团），新的绕开它们——那时空地是一条条夹缝，大的、中的只求互不碰到，不再要求隔多远。
 * cloud：只撒在这片小星云里（歌少的歌单）。
 */
export function fillTorus(T: number, n: number, rng: RNG, field?: Field, cloud?: Cloud, distinct = n): Slot[] | null {
  const want = tierCounts(n, distinct);
  const spread = field ? 0 : Math.sqrt((cloud ? Math.PI * cloud.rx * cloud.ry : T * T) / Math.max(1, n));
  field ??= new Field(T);
  const first = field.slots.length;
  // 小星云本来就小，大的之间隔得太开会全挤到边上去
  if (grow(field, T, MAG_BIG, want.big, spread * (cloud ? 1.7 : 2.3), rng, cloud) < want.big) return null;
  if (grow(field, T, MAG_MID, want.mid, spread * (cloud ? 0.8 : 1.1), rng, cloud) < want.mid) return null;
  // 小的撒满为止：多出来的随机去掉（空位很分散）
  const head = first + want.big + want.mid;
  if (grow(field, T, MAG_SMALL, n * 2, 0, rng, cloud) < want.small) return null;
  const tail = field.slots.slice(head);
  for (let i = tail.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [tail[i], tail[j]] = [tail[j]!, tail[i]!];
  }
  tail.length = want.small;
  return field.slots.slice(first, head).concat(tail);
}

/** 正好 n 个位置，周期不小于 minT；撒不下就放大画布重来。歌少时聚成一小片（cloud）。 */
export function packTorus(n: number, minT: number, makeRng: (attempt: number) => RNG, distinct = n): { slots: Slot[]; T: number; cloud?: Cloud } {
  if (n > 0 && n < CLOUD_MAX) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const rng = makeRng(attempt);
      const cloud = cloudFor(n, AREA_PER_SONG, 0.86 * 1.04 ** attempt, rng() * TAU);
      const slots = fillTorus(cloud.T, n, rng, undefined, cloud, distinct);
      if (slots) return { slots, T: cloud.T, cloud };
    }
  }
  let T = Math.max(minT, Math.sqrt(n * AREA_PER_SONG));
  for (let attempt = 0; attempt < 8; attempt++, T *= 1.04) {
    const slots = fillTorus(T, n, makeRng(attempt), undefined, undefined, distinct);
    if (slots) return { slots, T };
  }
  // 兜底（不会走到）：全部按中等大小排成网格
  const side = Math.ceil(Math.sqrt(Math.max(1, n)));
  T = Math.max(minT, side * (CARD_WIDTH * MAG_MID + CAPTION + gapOf(MAG_MID, MAG_MID)));
  return {
    slots: Array.from({ length: n }, (_, k) => ({ x: ((k % side) + 0.5) * (T / side), y: (Math.floor(k / side) + 0.5) * (T / side), m: MAG_MID })),
    T,
  };
}

/**
 * 一位歌手的星团：大的先放在中间，中的、小的依次贴着外面长——中间亮、外面碎，像被引力聚在一起。
 * ms 要按从大到小排好；hole 是歌手名放在星团中间时的空地。
 */
export function packBlob(ms: number[], rng: RNG, hole?: Plate): Slot[] {
  const f = new Field(0);
  if (hole) f.addPlate(hole);
  ms.forEach((m, i) => {
    if (i === 0) {
      if (hole) f.add(hole.x, hole.y + hole.hh + HALF * m + 1, m);
      else f.add(0, 0, m);
      return;
    }
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    // 在已放好的旁边随机试一批贴边的位置，取离团心最近的（带一点随机，轮廓不会是正圆）
    for (let round = 0; round < 4 && !best; round++) {
      for (let k = 0; k < 90; k++) {
        const p = f.slots[Math.floor(rng() * f.slots.length)]!;
        const th = rng() * TAU;
        const c = Math.cos(th);
        const s = Math.sin(th);
        const g = gapOf(p.m, m);
        const ex = HALF * (p.m + m) + g;
        const ey = HALF * (p.m + m) + g + (s >= 0 ? captionOf(p.m) : captionOf(m));
        const d = Math.min(ex / Math.max(1e-6, Math.abs(c)), ey / Math.max(1e-6, Math.abs(s))) * (1 + rng() * 0.12) + 0.5;
        const x = p.x + d * c;
        const y = p.y + d * s;
        const dist = Math.hypot(x, y * 1.12) * (1 + rng() * 0.22);
        if (dist < bestD && f.fits(x, y, m)) {
          bestD = dist;
          best = { x, y };
        }
      }
    }
    // 四轮都没找到（几乎不会）：放到最外面
    if (!best) {
      const R = Math.max(...f.slots.map((q) => Math.hypot(q.x, q.y))) + CARD_WIDTH * 2.2;
      best = { x: R, y: 0 };
    }
    f.add(best.x, best.y, m);
  });
  return f.slots;
}

/** 一张封面撑不撑得住大尺寸：颜色鲜、明暗适中的高；大片纯白、纯黑、灰蒙蒙的低。 */
function photogenic(track: Track): number {
  const t = toneOf(track.cover);
  if (!t) return 0.2;
  const vivid = Math.min(1, chromaOf(t) / 0.12);
  const mid = 1 - Math.min(1, Math.abs(t[0] - 0.52) / 0.42);
  return 0.62 * vivid + 0.38 * mid;
}

/** 星等分低于它的是伴星（同一张封面的其余几首）。 */
export const ECHO_BELOW = -2;

/** 每首歌的「星等分」：同一张封面只有第一首参与竞争，其余的一律排到最后（当伴星）。 */
export function starScore(songs: Track[], ids: number[], rng: RNG): Map<number, number> {
  const seen = new Set<string>();
  const score = new Map<number, number>();
  for (const id of ids) {
    const track = songs[id]!;
    const cover = track.cover ?? '';
    const dup = cover !== '' && seen.has(cover);
    if (cover) seen.add(cover);
    score.set(id, (dup ? -10 : 0) + (cover ? photogenic(track) : -1) + rng() * 0.12);
  }
  return score;
}

/**
 * 在一串相邻的位置里决定谁坐大位置：每个小窗口（9 个，前后错开一半）里，星等分高的坐大的、次高的坐中的，其余坐小的；
 * 同一等里保持原来的先后（颜色顺序不乱）。slots 与 ids 一一对应，就地改 ids。
 */
export function seatByScore(slots: number[], ids: number[], magOf: (slot: number) => number, score: Map<number, number>, win = 9): void {
  const n = ids.length;
  if (n < 2) return;
  const w = Math.min(win, n);
  const step = Math.max(1, Math.floor(w / 2));
  for (let at = 0; ; at += step) {
    const lo = Math.min(at, n - w);
    const pos = Array.from({ length: w }, (_, i) => lo + i);
    const seats = [...pos].sort((a, b) => magOf(slots[b]!) - magOf(slots[a]!) || a - b);
    const people = [...pos].sort((a, b) => score.get(ids[b]!)! - score.get(ids[a]!)!);
    const next = new Map<number, number>();
    for (let i = 0; i < w; ) {
      let j = i;
      while (j < w && magOf(slots[seats[j]!]!) === magOf(slots[seats[i]!]!)) j++;
      const group = people.slice(i, j).sort((a, b) => a - b);
      const chairs = seats.slice(i, j).sort((a, b) => a - b);
      chairs.forEach((c, k) => next.set(c, ids[group[k]!]!));
      i = j;
    }
    for (const [p, id] of next) ids[p] = id;
    if (lo >= n - w) break;
  }
}

/**
 * 伴星不占好位置：同一张封面的其余几首如果坐在大、中的位置上，就和最近的一首「自己有封面的小歌」换座。
 * 一张专辑的歌颜色一样，按颜色排时会挤在一起，只在九个一窗里换（seatByScore）换不干净。
 */
export function settleEchoes(slots: Slot[], slotOf: Int32Array, ids: number[], score: Map<number, number>, T: number): void {
  const small: number[] = [];
  for (const id of ids) if (slots[slotOf[id]!]!.m < MAG_MID - 0.01 && score.get(id)! >= ECHO_BELOW) small.push(id);
  for (const id of ids) {
    if (score.get(id)! >= ECHO_BELOW) continue;
    const a = slots[slotOf[id]!]!;
    if (a.m < MAG_MID - 0.01) continue;
    let best = -1;
    let bestCost = Infinity;
    small.forEach((o, k) => {
      const b = slots[slotOf[o]!]!;
      const cost = Math.hypot(wrap(b.x - a.x, T), wrap(b.y - a.y, T)) / 700 - score.get(o)! * 0.7;
      if (cost < bestCost) {
        bestCost = cost;
        best = k;
      }
    });
    if (best < 0) return;
    const other = small[best]!;
    [slotOf[id], slotOf[other]] = [slotOf[other]!, slotOf[id]!];
    small[best] = small[small.length - 1]!;
    small.pop();
  }
}
