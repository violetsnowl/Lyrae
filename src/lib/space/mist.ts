import { mulberry32 } from '../rng';
import { chromaOf, oklabToRgb, toneOf } from './tone';
import type { CamLike } from './lens';
import type { SpaceWorld } from './world';

/**
 * 深空星云的色雾（候选，舞台实验室「深空星云」）：底是近黑的，空间里那一点颜色由封面自己照出来。
 *
 * 现在的做法是把镜头附近四十张封面的颜色平均成一个色块铺满整屏——颜色一多就平均成灰褐色的泥，底也被整片抬亮。
 * 这里换成「每一片地方有自己的颜色」：
 *   - 整张画布（首尾相接）烘成一张小贴图：每首歌把自己的颜色洒在自己那块地上，越鲜艳、越大的封面洒得越多；
 *   - 混色时方向（色相）取加权平均，浓淡（彩度）取加权平均的浓淡——两种颜色相遇是过渡，不会互相抵消成灰；
 *   - 再乘一层首尾相接的云（低频噪声），有浓有淡、有空洞，黑白封面那一带几乎没有雾；
 *   - 云在卡片后面很远：拖动时它只走一半，缩放时也只变一半，空间就有了前后。
 * 每帧只是把贴图画到一张 1/8 分辨率的小画布上，由显卡放大；镜头没动就不画。
 */
const N = 224;
/** 小画布的分辨率 = 屏幕 / 它 */
const DOWN = 8;
/** 默认缩放（0.62）下云的缩放；其余缩放按 0.5 次方跟 */
const FAR_ZOOM = 0.5;

/** 首尾相接的值噪声：格点按 freq 取模，接缝处连续。 */
function tileNoise(freq: number, seed: number): (u: number, v: number) => number {
  const rng = mulberry32(seed);
  const g = new Float32Array(freq * freq);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  const at = (x: number, y: number) => g[(((y % freq) + freq) % freq) * freq + (((x % freq) + freq) % freq)]!;
  const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (u, v) => {
    const x = u * freq;
    const y = v * freq;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = ease(x - x0);
    const fy = ease(y - y0);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
    return a + (b - a) * fy;
  };
}

/** 首尾相接的方框模糊，横竖各一遍；三遍近似高斯。 */
function blurWrap(src: Float32Array, r: number, tmp: Float32Array): void {
  const w = 2 * r + 1;
  for (let pass = 0; pass < 3; pass++) {
    for (const [from, to, step, line] of [
      [src, tmp, 1, N],
      [tmp, src, N, 1],
    ] as const) {
      for (let k = 0; k < N; k++) {
        const base = k * line;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += from[base + (((i % N) + N) % N) * step]!;
        for (let i = 0; i < N; i++) {
          to[base + i * step] = sum / w;
          sum += from[base + ((i + r + 1) % N) * step]! - from[base + ((((i - r) % N) + N) % N) * step]!;
        }
      }
    }
  }
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 把一片星云烘成 N×N 的色雾贴图（首尾相接）。 */
function bake(w: SpaceWorld): HTMLCanvasElement | null {
  const n = w.cards.length;
  const T = w.period;
  const W = new Float32Array(N * N);
  const A = new Float32Array(N * N);
  const B = new Float32Array(N * N);
  const C = new Float32Array(N * N);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const t = toneOf(w.cards[i]!.track.cover);
    if (!t) continue;
    const c = chromaOf(t);
    const vivid = Math.min(1, c / 0.11);
    const m = w.mag?.[i] ?? 1;
    const ww = m * m * (0.02 + vivid * vivid);
    const gx = Math.floor((w.px[i]! / T) * N) % N;
    const gy = Math.floor((w.py[i]! / T) * N) % N;
    const k = gy * N + gx;
    W[k]! += ww;
    A[k]! += ww * t[1];
    B[k]! += ww * t[2];
    C[k]! += ww * c;
    total += ww;
  }
  if (!total) return null;
  // 每首歌的颜色洒开约 300 个世界单位（一张半封面的距离）
  const r = Math.max(1, Math.min(Math.floor(N / 7), Math.round(((300 / T) * N) / 1.05)));
  const tmp = new Float32Array(N * N);
  for (const f of [W, A, B, C]) blurWrap(f, r, tmp);

  const canvas = document.createElement('canvas');
  canvas.width = N;
  canvas.height = N;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(N, N);
  // 云的起伏：最大的一团约 1500 个世界单位宽，再叠两层细的；取样位置先被另一层噪声推歪，边缘才像云不像圆斑
  const f0 = Math.max(2, Math.round(T / 1500));
  const n1 = tileNoise(f0, 11);
  const n2 = tileNoise(f0 * 2, 12);
  const n3 = tileNoise(f0 * 4, 13);
  const wx = tileNoise(f0, 21);
  const wy = tileNoise(f0, 22);
  const ref = (total / (N * N)) * 1.5;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      const ww = W[k]!;
      const u = x / N;
      const v = y / N;
      const du = (wx(u, v) - 0.5) * (1.1 / f0);
      const dv = (wy(u, v) - 0.5) * (1.1 / f0);
      const cloud = n1(u + du, v + dv) * 0.55 + n2(u + du, v + dv) * 0.3 + n3(u + du, v + dv) * 0.15;
      const density = smooth(0.34, 0.76, cloud);
      const lit = ww / (ww + ref);
      let a = A[k]! / Math.max(1e-9, ww);
      let b = B[k]! / Math.max(1e-9, ww);
      const c = C[k]! / Math.max(1e-9, ww);
      const gain = Math.min(2.4, c / Math.max(1e-4, Math.hypot(a, b)));
      a *= gain * 0.95;
      b *= gain * 0.95;
      const [R, G, Bl] = oklabToRgb(0.6, a, b);
      const i = k * 4;
      img.data[i] = R;
      img.data[i + 1] = G;
      img.data[i + 2] = Bl;
      img.data[i + 3] = Math.round(255 * (0.05 + 0.95 * density) * lit);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export class MistField {
  private readonly ctx: CanvasRenderingContext2D | null;
  private pattern: CanvasPattern | null = null;
  private baked: { world: SpaceWorld; tones: number } | null = null;
  private key = '';

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
  }

  draw(world: SpaceWorld, cam: CamLike, tones: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!this.baked || this.baked.world !== world || this.baked.tones !== tones) {
      this.baked = { world, tones };
      const tex = bake(world);
      this.pattern = tex ? ctx.createPattern(tex, 'repeat') : null;
      this.key = '';
    }
    const w = Math.max(1, Math.round(cam.vw / DOWN));
    const h = Math.max(1, Math.round(cam.vh / DOWN));
    const z = Math.max(FAR_ZOOM * Math.sqrt(cam.zoom / 0.62), cam.vw / world.period);
    const cx = cam.x + cam.vw / (2 * cam.zoom);
    const cy = cam.y + cam.vh / (2 * cam.zoom);
    const key = `${w}x${h}:${cx.toFixed(1)}:${cy.toFixed(1)}:${z.toFixed(4)}`;
    if (key === this.key) return;
    this.key = key;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!this.pattern) return;
    const s = ((world.period / N) * z) / DOWN;
    ctx.imageSmoothingEnabled = true;
    this.pattern.setTransform(new DOMMatrix([s, 0, 0, s, w / 2 - (cx / world.period) * N * s, h / 2 - (cy / world.period) * N * s]));
    ctx.fillStyle = this.pattern;
    ctx.fillRect(0, 0, w, h);
  }
}
