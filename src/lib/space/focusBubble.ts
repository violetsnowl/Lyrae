import { CARD_WIDTH } from '../layout';
import { captionOf } from './deep';
import { wrapDelta, type SpaceWorld } from './world';

/**
 * 深空星云：正在播放的那一首长成一张大封面，周围的让开（候选，舞台实验室「深空星云」）。
 *
 * 排布时谁大谁小是按封面定的，正在放的可能刚好是张小的。它是此刻的主角，所以放起来就长到 PLAY_MAG，
 * 旁边的封面沿径向往外挪一点给它腾地方：离它最近的挪得最多，到 R 之外不动；挪完再推几轮，
 * 把还挨着它（连同标题）或彼此挤住的分开，所以长大以后照样谁也不压谁。
 * 换歌时旧的缩回去、新的长出来，约一秒。直接改 world 的 px / py / mag，读它们的地方（投影、画布、点击、搜索）不用知道这回事。
 */
const PLAY_MAG = 1.42;
const GROW_MS = 900;
const HALF = CARD_WIDTH / 2;
/** 主角和别人、别人和别人之间至少留的空（世界坐标） */
const STAR_GAP = 40;
const PEER_GAP = 24;

/** 主角长到最大时谁挪多少：i ≥ 0 是歌，-1 - k 是第 k 个歌手名。 */
type Room = { i: number; dx: number; dy: number }[];

/** 推开时的一块（相对主角中心）：封面连同标题，或一个歌手名。 */
interface Block {
  i: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  hw: number;
  top: number;
  bottom: number;
  /** 推的时候谁多让一点：圈里的 1，圈外一圈的很小（实在挤不开才动一下），主角自己 0 */
  free: number;
}

/** 两块挨得太近就沿重叠少的那个方向推开；推了返回 true。 */
function part(a: Block, b: Block, gap: number): boolean {
  const share = a.free + b.free;
  if (!share) return false;
  const dx = b.x - a.x;
  const ox = a.hw + b.hw + gap - Math.abs(dx);
  if (ox <= 0) return false;
  const dy = b.y - a.y;
  const oy = gap + (dy >= 0 ? a.bottom + b.top : a.top + b.bottom) - Math.abs(dy);
  if (oy <= 0) return false;
  if (ox < oy) {
    const s = (dx >= 0 ? ox : -ox) / share;
    a.x -= s * a.free;
    b.x += s * b.free;
  } else {
    const s = (dy >= 0 ? oy : -oy) / share;
    a.y -= s * a.free;
    b.y += s * b.free;
  }
  return true;
}

interface Spot {
  id: number;
  room: Room | null;
  /** 0 = 原来大小，1 = 主角大小 */
  k: number;
  from: number;
  to: number;
  t0: number;
}

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class FocusBubble {
  private readonly bx: Float64Array;
  private readonly by: Float64Array;
  private readonly bm: Float32Array;
  /** 歌手名的原位和占地（c = 第几个星团） */
  private readonly labels: { c: number; x: number; y: number; hw: number; hh: number }[] = [];
  private spots: Spot[] = [];
  private started = false;

  constructor(private readonly w: SpaceWorld) {
    this.bx = w.px.slice();
    this.by = w.py.slice();
    this.bm = w.mag!.slice();
    w.clusters.forEach((c, k) => {
      if (c.label) this.labels.push({ c: k, x: c.label.x, y: c.label.y, hw: c.label.w / 2 + 6, hh: c.label.h / 2 });
    });
  }

  /** 镜头要飞去的位置：正在播放的那张最终停在哪（换歌途中它可能还被旧的那张挤着）。 */
  restOf(id: number): { x: number; y: number } {
    return { x: this.bx[id]!, y: this.by[id]! };
  }

  /** 每帧调用。返回 true = 还在变，请再来一帧。 */
  step(focus: number, now: number, instant: boolean): boolean {
    const cur = this.spots[this.spots.length - 1];
    const curId = cur && cur.to === 1 ? cur.id : -1;
    let dirty = false;
    if (focus !== curId) {
      const jump = instant || !this.started;
      if (cur && cur.to === 1) {
        cur.from = cur.k;
        cur.to = 0;
        cur.t0 = now;
        if (jump) cur.k = 0;
      }
      if (focus >= 0) {
        const back = this.spots.find((s) => s.id === focus);
        if (back) this.spots.splice(this.spots.indexOf(back), 1);
        this.spots.push({ id: focus, room: this.roomFor(focus), k: jump ? 1 : (back?.k ?? 0), from: jump ? 1 : (back?.k ?? 0), to: 1, t0: now });
      }
      dirty = true;
    }
    this.started = true;
    let moving = false;
    for (const s of this.spots) {
      if (s.k === s.to) continue;
      const t = Math.min(1, (now - s.t0) / GROW_MS);
      s.k = t >= 1 ? s.to : s.from + (s.to - s.from) * ease(t);
      dirty = true;
      if (s.k !== s.to) moving = true;
    }
    this.spots = this.spots.filter((s) => s.k > 0 || s.to === 1);
    if (dirty) this.apply();
    return moving;
  }

  /** 谁要让开、让到哪。主角本来就是大封面时，排布已经给它留够了地方，谁也不用动。 */
  private roomFor(id: number): Room | null {
    const { bx, by, bm } = this;
    const T = this.w.period;
    const A = HALF * (PLAY_MAG - bm[id]!);
    if (A < 0.5) return null;
    const R = Math.min(T * 0.45, A * 15);
    const blocks: Block[] = [];
    const take = (i: number, wx: number, wy: number, hw: number, top: number, bottom: number) => {
      const x = wrapDelta(wx - bx[id]!, T);
      const y = wrapDelta(wy - by[id]!, T);
      const d = Math.hypot(x, y);
      if (d >= R + 320 + hw || d < 1) return;
      const inside = d < R;
      // 让占主要的那个方向正好多出 A（方块要的是单边的距离，斜着的要多走一点）
      const push = inside ? 1 + (A / Math.max(Math.abs(x), Math.abs(y))) * (1 - d / R) ** 2 : 1;
      blocks.push({ i, x0: x, y0: y, x: x * push, y: y * push, hw, top, bottom, free: inside ? 1 : 0.15 });
    };
    for (let i = 0; i < bx.length; i++) if (i !== id) take(i, bx[i]!, by[i]!, HALF * bm[i]!, HALF * bm[i]!, HALF * bm[i]! + captionOf(bm[i]!));
    // 歌手名也占一块地：封面挪过去会盖住它，所以它跟着一起让
    this.labels.forEach((L, k) => take(-1 - k, L.x, L.y, L.hw, L.hh, L.hh));

    const star: Block = { i: id, x0: 0, y0: 0, x: 0, y: 0, hw: HALF * PLAY_MAG, top: HALF * PLAY_MAG, bottom: HALF * PLAY_MAG + captionOf(PLAY_MAG), free: 0 };
    for (let round = 0; round < 120; round++) {
      let moved = false;
      for (const b of blocks) if (b.free && part(star, b, STAR_GAP)) moved = true;
      for (let i = 0; i < blocks.length; i++) {
        for (let j = i + 1; j < blocks.length; j++) if (part(blocks[i]!, blocks[j]!, PEER_GAP)) moved = true;
      }
      if (!moved) break;
    }
    return blocks.filter((b) => Math.abs(b.x - b.x0) + Math.abs(b.y - b.y0) > 0.05).map((b) => ({ i: b.i, dx: b.x - b.x0, dy: b.y - b.y0 }));
  }

  private apply(): void {
    const { px, py, mag, clusters } = this.w;
    px.set(this.bx);
    py.set(this.by);
    mag!.set(this.bm);
    for (const L of this.labels) {
      const label = clusters[L.c]!.label!;
      label.x = L.x;
      label.y = L.y;
    }
    for (const s of this.spots) {
      const m0 = this.bm[s.id]!;
      mag![s.id] = m0 + Math.max(0, PLAY_MAG - m0) * s.k;
      for (const r of s.room ?? []) {
        if (r.i >= 0) {
          px[r.i] = px[r.i]! + r.dx * s.k;
          py[r.i] = py[r.i]! + r.dy * s.k;
        } else {
          const label = clusters[this.labels[-1 - r.i]!.c]!.label!;
          label.x += r.dx * s.k;
          label.y += r.dy * s.k;
        }
      }
    }
  }
}
