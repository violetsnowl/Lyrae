import { CARD_WIDTH } from '../layout';
import type { MetaBox } from '../metaOverlap';

/**
 * 停稳以后把封面画清楚（错落用）。
 *
 * 动画时卡片用原尺寸（172px）的贴图缩放，省；门面放大到三百多像素就糊了，歌名也跟着糊。
 * 所以镜头停下 0.2 秒后，把放大过的、露着歌名的那几张标上 data-crisp：CSS 去掉它们的 will-change，浏览器按实际大小重画一遍，
 * 四边再对到屏幕的整像素上。只重画这几张——全部重画的话，镜头再动的那一下要一口气换掉上百张贴图，会顿。
 */
export interface CrispHost {
  el(id: number): HTMLElement | undefined;
  /** 最近一帧画在屏幕上的卡片，前 n 个有效 */
  boxes(): { pool: readonly MetaBox[]; n: number };
  hovered(): number | null;
  /** 卡片盒高度（封面 + 标题区），缩放以盒中心为原点 */
  boxH(): number;
}

const STILL_MS = 220;
/** 悬停放大、缩回的过渡（0.45s）走完再对齐 */
const HOVER_MS = 470;

/** 把封面的左边、上边和边长都对到整像素，最多挪半个像素。dpr = 系统缩放，125% 就是 1.25。 */
export function snapCard(x: number, y: number, scale: number, boxH: number, dpr = globalThis.devicePixelRatio || 1): { x: number; y: number; s: number } {
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  const s = snap(CARD_WIDTH * scale) / CARD_WIDTH;
  const sx = (CARD_WIDTH / 2) * (1 - s);
  const sy = (boxH / 2) * (1 - s);
  return { x: snap(x + sx) - sx, y: snap(y + sy) - sy, s };
}

export class Crisper {
  private readonly on = new Set<HTMLElement>();
  private readonly touched = new Set<number>();
  private frameAt = 0;
  private still = 0;
  private hoverTimer = 0;

  constructor(private readonly host: CrispHost) {}

  /** 每画一帧叫一次：先回到小贴图，停稳了再重画。 */
  moved(): void {
    this.frameAt = performance.now();
    if (this.on.size) {
      for (const el of this.on) delete el.dataset.crisp;
      this.on.clear();
    }
    if (!this.still) this.still = window.setTimeout(this.check, STILL_MS + 10);
  }

  /** 指针进出一张卡片：等放大缩小走完，把碰过的几张重新对齐（镜头在动就不管，停稳后会一起做）。 */
  hover(id: number): void {
    this.touched.add(id);
    window.clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      if (!this.still) this.settle(this.touched);
      this.touched.clear();
    }, HOVER_MS);
  }

  dispose(): void {
    window.clearTimeout(this.still);
    window.clearTimeout(this.hoverTimer);
    for (const el of this.on) delete el.dataset.crisp;
    this.on.clear();
  }

  private readonly check = (): void => {
    const rest = STILL_MS - (performance.now() - this.frameAt);
    if (rest > 0) {
      this.still = window.setTimeout(this.check, rest + 10);
      return;
    }
    this.still = 0;
    this.settle();
  };

  private settle(only?: ReadonlySet<number>): void {
    const { pool, n } = this.host.boxes();
    const over = this.host.hovered();
    const boxH = this.host.boxH();
    for (let i = 0; i < n; i++) {
      const b = pool[i]!;
      const hovered = b.id === over;
      if (only ? !only.has(b.id) : !(hovered || b.s > 1.02 || b.alpha > 0)) continue;
      const el = this.host.el(b.id);
      if (!el) continue;
      const at = snapCard(b.x, b.y, (hovered && parseFloat(el.style.getPropertyValue('--hover-s'))) || b.s, boxH);
      el.style.setProperty('--card-x', `${at.x}px`);
      el.style.setProperty('--card-y', `${at.y}px`);
      el.style.setProperty(hovered ? '--hover-s' : '--card-scale', String(at.s));
      el.dataset.crisp = '';
      this.on.add(el);
    }
  }
}
