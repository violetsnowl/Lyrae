/**
 * 液态玻璃的边缘折射位移贴图（docs/design/NEBULA_UI_SYSTEM.md §3.6）。
 *
 * 表面轮廓：convex squircle f(t) = (1 − (1 − t)^4)^(1/4)，t ∈ [0,1] 为离边缘的归一化距离（0 = 边缘，1 = bezel 内侧）。
 * 法线倾角 θ → 斯涅尔折射（n = 1.5）得折射角 θr → 横向位移 = f(t) · tan(θ − θr)，预先算成 256 档查找表并归一化。
 * 位移方向一律**向内**（只从玻璃内部取样，避免取到玻璃外的空白）。
 * 编码：R = 128 − nx·m·127，G = 128 − ny·m·127，B = 128（feDisplacementMap 用 R/G 通道）。
 *
 * 贴图用渐变画成 SVG，不用 PNG（#476）。背景的光团一直在缓慢漂，玻璃每帧都要重算；滤镜里的位图每帧都会重新传一份给显卡，
 * 而这些小图记账只有几 KB、实占 64KB，浏览器迟迟觉得不用清：两块玻璃在 240Hz 屏上每秒多占 230MB，放着不动能涨到 4GB 以上。
 * SVG 是画出来的，没有要传的图。（直接引用页面里的图形更省，但 backdrop-filter 不认，折射会整个消失。）
 */

const LUT_SIZE = 256;
const REFRACTIVE_INDEX = 1.5;

const LUT: Float32Array = (() => {
  const f = (t: number) => Math.pow(1 - Math.pow(1 - t, 4), 0.25);
  const out = new Float32Array(LUT_SIZE + 1);
  let max = 0;
  for (let i = 0; i <= LUT_SIZE; i++) {
    const t = Math.max(i / LUT_SIZE, 0.002);
    const lo = Math.max(0, t - 0.001);
    const hi = Math.min(1, t + 0.001);
    const slope = (f(hi) - f(lo)) / (hi - lo);
    const theta = Math.min(Math.atan(slope), 1.3);
    const thetaR = Math.asin(Math.sin(theta) / REFRACTIVE_INDEX);
    out[i] = f(t) * Math.tan(theta - thetaR);
    max = Math.max(max, out[i]!);
  }
  for (let i = 0; i <= LUT_SIZE; i++) out[i] = out[i]! / (max || 1);
  return out;
})();

/** 渐变上的一个点：[位置 0~1, 值 0~1] */
type Stop = readonly [number, number];
/** 一条渐变最多分几段。再多浏览器可能改用一张小贴图来存这条渐变，又回到每帧传图。 */
const MAX_SEGMENTS = 8;

/** 用不超过 MAX_SEGMENTS 段折线贴住一条曲线（values 在 0~1 上等距取样）：每次在差得最多的地方加一个点。 */
function fitStops(values: ArrayLike<number>): Stop[] {
  const last = values.length - 1;
  const cuts = [0, last];
  while (cuts.length <= MAX_SEGMENTS) {
    let worst = 0;
    let at = -1;
    for (let c = 1; c < cuts.length; c++) {
      const a = cuts[c - 1]!;
      const b = cuts[c]!;
      for (let i = a + 1; i < b; i++) {
        const gap = Math.abs(values[i]! - (values[a]! + ((values[b]! - values[a]!) * (i - a)) / (b - a)));
        if (gap > worst) {
          worst = gap;
          at = i;
        }
      }
    }
    if (at < 0) break;
    cuts.push(at);
    cuts.sort((a, b) => a - b);
  }
  return cuts.map((i) => [i / last, values[i]!] as const);
}

/** 四条边：从边缘（0）到折射带内侧（1）的位移大小。 */
const EDGE_STOPS: Stop[] = fitStops(LUT);

/**
 * 圆角：位移方向沿半径，大小是 m。拆成「横向、纵向各一条直线渐变」再盖一层「越靠近圆心越浓的中性灰」：
 * nx·m = (x / r) · [m · r / ρ]，前半是直线渐变，后半只和离圆心多远有关。k 让后半不超过 1。
 * gray：从圆心（0）到圆边（1），中性灰的浓度；圆外全是中性灰。
 */
function cornerStops(r: number, bezel: number): { k: number; gray: Stop[] } {
  const reach = (u: number) => LUT[Math.round(Math.min(1, ((1 - u) * r) / bezel) * LUT_SIZE)]! / u;
  let k = 1;
  // 圆心附近除以很小的数会冲得很高，那里位移本来就接近 0，不让它决定 k
  for (let i = LUT_SIZE >> 1; i <= LUT_SIZE; i++) k = Math.max(k, reach(i / LUT_SIZE));
  const gray = Array.from({ length: LUT_SIZE + 1 }, (_, i) => 1 - Math.min(1, reach(Math.max(i, 1) / LUT_SIZE) / k));
  return { k, gray: [...fitStops(gray), [1, 1]] };
}

const byte = (v: number): number => Math.round(Math.min(255, Math.max(0, v)));
const stop = (at: number, color: string, opacity = 1): string => `<stop offset="${at.toFixed(4)}" stop-color="${color}" stop-opacity="${opacity.toFixed(4)}"/>`;
const NEUTRAL = 'rgb(128,128,128)';

/** 九宫格贴图：4 个角 R×R + 4 条边（1 像素宽 / 高，拉伸使用）。中间区域是中性色，由 feFlood 填。 */
export interface DisplacementTiles {
  /** 角块边长：max(圆角, bezel)。元素宽高都 ≥ 2R 时九宫格成立。 */
  R: number;
  tl: string;
  tr: string;
  bl: string;
  br: string;
  top: string;
  bottom: string;
  left: string;
  right: string;
}

const tileCache = new Map<string, DisplacementTiles>();

/**
 * 生成九宫格位移贴图（NEBULA_UI_SYSTEM §3.6，P4 修正）。
 * 圆角矩形的位移只取决于"离最近边或角的几何关系"：角块只和圆角、bezel 有关，边条只和离边距离有关，与元素宽度无关。
 * 所以元素宽度变化（Dock 小球展开成胶囊、搜索胶囊展开）时只需移动这些块的位置，不用重画贴图，每一帧都和真实形状对齐。
 * 贴图只取决于 角块边长 R、圆角、bezel：三者不变就复用缓存（G3 的 bezel 固定，面板 / 弹窗高度变化不会重画）。
 */
export function displacementTiles(height: number, radius: number, bezel: number): DisplacementTiles | null {
  const h = Math.max(2, Math.round(height));
  const r = Math.max(0, Math.min(radius, h / 2));
  const R = Math.ceil(Math.min(Math.max(r, bezel), h / 2));
  if (R < 1) return null;
  const key = `${R}x${r.toFixed(1)}x${bezel.toFixed(1)}`;
  const hit = tileCache.get(key);
  if (hit) return hit;

  // 在一个 (2R+1)² 的虚拟圆角矩形上画，每块用 viewBox 截自己那一片
  const S = 2 * R + 1;
  const { k, gray } = cornerStops(Math.max(r, 0.01), bezel);
  /** 一条边：dx / dy = 朝外的方向。圆角比折射带窄时，两条边从圆心往里、在 45° 线上相接。 */
  const edge = (dx: number, dy: number): string => {
    const at = (along: number, depth: number) => (dx ? `${dx < 0 ? depth : S - depth},${along}` : `${along},${dy < 0 ? depth : S - depth}`);
    const from = (dx || dy) < 0 ? 0 : S;
    const to = from ? S - bezel : bezel;
    const id = dx ? `x${from}` : `y${from}`;
    const line = dx ? `x1="${from}" x2="${to}" y1="0" y2="0"` : `y1="${from}" y2="${to}" x1="0" x2="0"`;
    const stops = EDGE_STOPS.map(([t, m]) => stop(t, `rgb(${byte(128 - dx * m * 127)},${byte(128 - dy * m * 127)},128)`)).join('');
    const points = [at(r, 0), at(S - r, 0), at(S - r, r), at(S - R, R), at(R, R), at(r, r)].join(' ');
    return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" ${line}>${stops}</linearGradient><polygon points="${points}" fill="url(#${id})"/>`;
  };
  /** 一个圆角：横向写在红、纵向写在绿，另一个通道是 0，滤色叠加后互不影响；再盖中性灰。 */
  const corner = (dx: number, dy: number): string => {
    const box = `x="${dx < 0 ? 0 : S - r}" y="${dy < 0 ? 0 : S - r}" width="${r}" height="${r}"`;
    const line = (red: boolean, d: number) => {
      const c = (v: number) => (red ? `rgb(${byte(128 - v * 127)},0,128)` : `rgb(0,${byte(128 - v * 127)},128)`);
      const [a, b] = d < 0 ? [0, 1] : [1, 0];
      return `<linearGradient id="${red ? 'r' : 'g'}" ${red ? `x1="${a}" x2="${b}" y1="0" y2="0"` : `y1="${a}" y2="${b}" x1="0" x2="0"`}>${stop(0, c(d))}${stop(1 - 1 / k, c(d))}${stop(1, c(0))}</linearGradient>`;
    };
    const veil = `<radialGradient id="c" cx="${dx < 0 ? 1 : 0}" cy="${dy < 0 ? 1 : 0}" r="1">${gray.map(([t, o]) => stop(t, NEUTRAL, o)).join('')}</radialGradient>`;
    return `${line(true, dx)}${line(false, dy)}${veil}<rect ${box} fill="url(#r)"/><rect ${box} fill="url(#g)" style="mix-blend-mode:screen"/><rect ${box} fill="url(#c)"/>`;
  };
  const tile = (x: number, y: number, w: number, hh: number, shapes: string): string =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hh}" viewBox="${x} ${y} ${w} ${hh}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="${S}" height="${S}" fill="${NEUTRAL}"/>${shapes}</svg>`,
    )}`;
  const top = edge(0, -1);
  const bottom = edge(0, 1);
  const left = edge(-1, 0);
  const right = edge(1, 0);
  const tiles: DisplacementTiles = {
    R,
    tl: tile(0, 0, R, R, top + left + corner(-1, -1)),
    tr: tile(S - R, 0, R, R, top + right + corner(1, -1)),
    bl: tile(0, S - R, R, R, bottom + left + corner(-1, 1)),
    br: tile(S - R, S - R, R, R, bottom + right + corner(1, 1)),
    top: tile(R, 0, 1, R, top),
    bottom: tile(R, S - R, 1, R, bottom),
    left: tile(0, R, R, 1, left),
    right: tile(S - R, R, R, 1, right),
  };
  if (tileCache.size > 24) tileCache.clear();
  tileCache.set(key, tiles);
  return tiles;
}
