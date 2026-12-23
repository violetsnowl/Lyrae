import { CARD_WIDTH } from '../layout';

/**
 * 深空星云在聆听时怎么让位（候选，舞台实验室「深空星云」）。三种让位各是各的画面：
 *   - 沉降：封面还在原处，暗下去（CSS）；
 *   - 散开：封面退到外圈，互相撞上的淡掉，正在放的那张停在播放条上面；
 *   - 退潮：封面化开，只剩它们的颜色（卡片那层散焦淡掉，色雾升起来接住）。
 * 位移本身和默认画面共用（lib/listenMode 的 partOffset、useStage 的退潮漂散），这里只算深空多出来的部分。
 */
const HALF = CARD_WIDTH / 2;

/** 画面最下面留给播放条的高度（距底 22 + 高 72，再空一截） */
export const BAR_ROOM = 116;

/** 色雾平时的浓度；散开时跟着封面退掉大半，退潮时升到这么浓 */
const MIST = 0.28;
const MIST_PART = 0.11;
const MIST_EBB = 0.7;

/** 色雾和卡片那一层随聆听进度的样子。part / ebb 是两种让位各自的进度（0–1），没变就不写。 */
export class ListenLayers {
  private key = '';

  constructor(
    private readonly mist: HTMLElement,
    private readonly plane: HTMLElement,
  ) {}

  write(part: number, ebb: number): void {
    const key = `${part.toFixed(3)}|${ebb.toFixed(3)}`;
    if (key === this.key) return;
    this.key = key;
    this.mist.style.opacity = String(MIST + (MIST_PART - MIST) * part + (MIST_EBB - MIST) * ebb);
    // 退潮：先散焦、再淡掉，到底时一张也认不出，只剩颜色
    this.plane.style.opacity = ebb > 0 ? String(1 - ebb * ebb) : '';
    this.plane.style.filter = ebb > 0.004 && ebb < 0.996 ? `blur(${(14 * ebb).toFixed(1)}px)` : '';
    this.plane.style.visibility = ebb >= 0.996 ? 'hidden' : '';
  }

  clear(): void {
    this.plane.style.opacity = '';
    this.plane.style.filter = '';
    this.plane.style.visibility = '';
  }
}

/**
 * 「散开」时正在放的那张：推到底会插进播放条里，按比例少走一点，正好停在播放条上面。
 * y0 没推时的位置，y 这一刻推到的位置，full 推到底的位置，half 缩小以后的半边长。
 */
export function starSink(y0: number, y: number, full: number, half: number, vh: number): number {
  const limit = vh - BAR_ROOM - half;
  return full > limit && full > y0 ? y0 + (y - y0) * Math.max(0, (limit - y0) / (full - y0)) : y;
}

export interface CardBox {
  id: number;
  x: number;
  y: number;
  s: number;
  /** 正在放的那张，谁撞上它谁淡掉 */
  exempt: boolean;
}

const order: CardBox[] = [];
const seen: number[] = [];

/** 「散开」把封面都挤到外圈，难免撞上：小的给大的让，压进去越多越淡，一直淡到没有。每张剩多少写进 out（按 id）。 */
export function thinOut(boxes: readonly CardBox[], n: number, out: Float32Array): void {
  order.length = 0;
  for (let i = 0; i < n; i++) order.push(boxes[i]!);
  order.sort((a, b) => Number(b.exempt) - Number(a.exempt) || b.s - a.s || a.id - b.id);
  seen.length = 0;
  for (let i = 0; i < n; i++) {
    const a = order[i]!;
    let left = 1;
    for (let j = 0; j < i && left > 0; j++) {
      if (!seen[j]) continue;
      const b = order[j]!;
      const reach = HALF * (a.s + b.s);
      const gap = Math.max(Math.abs(a.x - b.x) - reach, Math.abs(a.y - b.y) - reach);
      if (gap < 4) left = Math.min(left, 1 - seen[j]! * Math.min(1, (4 - gap) / 14));
    }
    seen.push(left);
    out[a.id] = left;
  }
}

/** 停稳以后把封面四边对到屏幕的整像素上（最多挪半个像素）：差那半个像素，标题的小字就会发虚。dpr = 系统缩放，125% 就是 1.25。 */
export function snapCard(x: number, y: number, scale: number, dpr = globalThis.devicePixelRatio || 1): { x: number; y: number; s: number } {
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  const s = snap(CARD_WIDTH * scale) / CARD_WIDTH;
  const shift = HALF * (1 - s);
  return { x: snap(x + shift) - shift, y: snap(y + shift) - shift, s };
}
