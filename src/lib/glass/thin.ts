import type { GlassTier } from './materials';

/**
 * 薄玻璃（候选，舞台实验室开关，默认关）的滤镜零件。manager.ts 负责注册和摆放，这里只管光怎么透过来：
 *   1. 折射照旧（位移贴图同一张），但只走一遍，不再拆三个颜色通道——一像素宽的彩边在静止时看不出来，动起来像塑料；
 *   2. 末尾一条色调曲线：身后暗的地方几乎原样透过，身后亮的地方压平。以前靠刷一层黑保证读得清，暗处也跟着变成黑塑料；
 *      现在暗处通透，亮处自己收住；
 *   3. 亮边不画白线，而是取身后的光（贴图 B 通道是受光蒙版）：身后有光边才亮，身后是黑的边就隐去。
 * 曲线逐通道压会让颜色变灰，所以 CSS 里跟着一段 saturate 把色度补回来，黄还是黄、蓝还是蓝。
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  return node;
}

/** 没有注册折射的玻璃（两侧面板、菜单、弹层、播放条里垫字的雾层）共用的一条，CSS 里写 url(#lyrae-tone)。 */
export const TONE_ID = 'lyrae-tone';

interface Tone {
  /** 身后全黑时透过来的亮度（sRGB）：几乎为零，暗处不发灰。 */
  floor: number;
  /** 身后全白时的上限。 */
  cap: number;
  /** 压缩强度：越大，亮部压得越平。 */
  k: number;
}

/**
 * 垫字的曲线：上限 .21，身后哪怕是一整片纯白，五成八白的小字（--fg-3s，全站最淡的正文）仍有约 4.5:1。
 * 镜片的曲线：播放条和按钮的边缘不垫字，放到五成多，封面透得清楚；按钮上只有图标（要 3:1），上限低一些。
 */
const BODY: Tone = { floor: 0.016, cap: 0.21, k: 2.7 };
const LENS: Record<GlassTier, Tone> = {
  g1: { floor: 0.008, cap: 0.56, k: 1.6 },
  g2: { floor: 0.012, cap: 0.44, k: 2.1 },
  g3: BODY,
};

/** 曲线采样成 feFunc 的 tableValues（17 个等距点，中间线性插值）。 */
export function toneTable({ floor, cap, k }: Tone): string {
  return Array.from({ length: 17 }, (_, i) => (floor + ((cap - floor) * (1 - Math.exp((-k * i) / 16))) / (1 - Math.exp(-k))).toFixed(4)).join(' ');
}

function toneNode(input: string, tone: Tone, result: string): SVGFEComponentTransferElement {
  const node = el('feComponentTransfer', { in: input, result });
  (['feFuncR', 'feFuncG', 'feFuncB'] as const).forEach((f) => node.appendChild(el(f, { type: 'table', tableValues: toneTable(tone) })));
  return node;
}

export function createToneFilter(): SVGFilterElement {
  const filter = el('filter', { id: TONE_ID, x: '0', y: '0', width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' });
  filter.appendChild(toneNode('SourceGraphic', BODY, 'body'));
  return filter;
}

/** 边缘取光的强度。 */
const RIM_GAIN = '0.8';

/** 接在位移贴图（result = map）后面的薄玻璃滤镜链；返回唯一的折射节点。 */
export function appendThinLens(filter: SVGFilterElement, tier: GlassTier): SVGFEDisplacementMapElement {
  const lens = el('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: '0', xChannelSelector: 'R', yChannelSelector: 'G', result: 'lens' });
  filter.appendChild(lens);
  filter.appendChild(toneNode('lens', LENS[tier], 'body'));
  filter.appendChild(el('feColorMatrix', { in: 'map', type: 'matrix', values: '0 0 1 0 0  0 0 1 0 0  0 0 1 0 0  0 0 0 1 0', result: 'mask' }));
  filter.appendChild(el('feComposite', { in: 'lens', in2: 'mask', operator: 'arithmetic', k1: RIM_GAIN, k2: '0', k3: '0', k4: '0', result: 'rim' }));
  filter.appendChild(el('feComposite', { in: 'body', in2: 'rim', operator: 'arithmetic', k1: '0', k2: '1', k3: '1', k4: '0' }));
  return lens;
}
