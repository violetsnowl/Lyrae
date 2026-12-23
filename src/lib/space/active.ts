import type { CSSProperties } from 'react';
import { CARD_HEIGHT, CARD_WIDTH, type CardSpec } from '../layout';
import { getSpaceLab } from './lab';
import { deepScale, lensDelta, project, type Proj } from './lens';
import type { SpaceWorld } from './world';

/**
 * 当前生效的星云（#133）。舞台在渲染时写入（和 worldRef 一样的做法），
 * 卡片组件渲染时据此算初始位置——必须和舞台帧循环算的一致，否则卡片会从错的位置滑过来（transform 有 0.45s 过渡）。
 */
let active: SpaceWorld | null = null;
export function setActiveWorld(w: SpaceWorld): void {
  active = w;
}

const tmp: Proj = { sx: 0, sy: 0, s: 0, u: 0 };

/** 屏幕上小于这个尺寸（px）的卡片不挂 DOM，由画布画缩略图。 */
export const MIN_CARD_PX = 56;

const loadedCovers = new Set<string>();
const coverListeners = new Set<() => void>();
let coverTimer = 0;
let coverRaf = 0;
let firstCoverRefreshed = false;

export function isCoverLoaded(url: string | undefined): boolean {
  return !!url && loadedCovers.has(url);
}

export function scheduleCardCoverRefresh(): void {
  if (coverTimer || coverRaf || !coverListeners.size) return;
  const flush = () => {
    firstCoverRefreshed = true;
    coverListeners.forEach((f) => f());
  };
  // 首次卡片封面就绪走 rAF 合并同帧刷新，消除 50ms 人工防抖延迟；之后沿用 50ms 防抖避免拖动高频刷新（#366）
  if (!firstCoverRefreshed && typeof requestAnimationFrame === 'function') {
    coverRaf = requestAnimationFrame(() => {
      coverRaf = 0;
      flush();
    });
    return;
  }
  coverTimer = window.setTimeout(() => {
    coverTimer = 0;
    flush();
  }, 50);
}

export function markCoverLoaded(url: string | undefined): void {
  if (url) loadedCovers.add(url);
  scheduleCardCoverRefresh();
}

export function onCardCoverReady(f: () => void): () => void {
  coverListeners.add(f);
  return () => coverListeners.delete(f);
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * 透镜外圈略暗（离屏幕中心越远越暗，最多暗 40%）。DOM 卡片和画布缩略图用同一条曲线。
 * #137：不再按离屏幕边缘的远近淡出——屏幕边缘像一扇窗，卡片本来就在那里，拖过去自然看见，而不是到了边上才浮现。
 */
export function airAlpha(u: number): number {
  return 1 - 0.4 * smoothstep(0.38, 1.05, u);
}

let onPicture = false;

/** 用户自己选了图片 / 壁纸当背景：变淡会透出照片、像褪了色，这时小封面不再压淡（舞台每帧告诉一次）。 */
export function setOnPicture(v: boolean): void {
  onPicture = v;
}

/** 深空星云：小的退在后面，暗一档；大的最亮。和透镜外圈的压暗相乘（底是近黑的，变淡就是变暗）。 */
export function magAlpha(mag: number): number {
  if (onPicture) return 1;
  return mag < 0.5 ? 0.66 : mag < 0.8 ? 0.76 : mag < 1.2 ? 0.92 : 1;
}

/** 深空星云里标题在屏幕上固定这么大（px）：像画廊里的展签，画再大，字还是一样小 */
export const CAPTION_PX = 13;

/** 深空星云的悬停放大到多大：小的放大到看得清，大的只微微一动（已经够大了，再放三成会盖掉半屏）。s = 平时的倍率。 */
export function deepHoverScale(s: number): number {
  return Math.max(s * 1.06, Math.min(s * 1.3, 1.24), 0.9);
}

/** 深空星云：这张封面现在要不要显示标题（小的不显示；离镜头中心近、字号放得下才显示）。 */
export function deepCaption(u: number, s: number, mag: number, zoom: number): number {
  return mag > 0.8 && u < 0.44 && zoom > 0.5 && CARD_WIDTH * s > 92 ? 1 : 0;
}

/**
 * 舞台帧循环每帧算出的卡片透明度（按歌曲序号，NaN = 还没算过）。
 */
let frameAlpha = new Float32Array(0);
export function frameAlphaBuffer(n: number): Float32Array {
  if (frameAlpha.length !== n) frameAlpha = new Float32Array(n).fill(NaN);
  return frameAlpha;
}

/**
 * 一张卡片的初始样式。
 * 透明度按当前镜头算好（和舞台帧循环同一条公式）：新挂上的卡片第一帧就是它该有的样子，不从 0 淡入、也不从 1 闪一下。
 */
export function boundedCardStyle(card: CardSpec, pan: { x: number; y: number }, zoom: number, hovered = false): CSSProperties {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const delta = lensDelta(getSpaceLab().lens, zoom);
  const cam = { x: pan.x, y: pan.y, zoom, vw, vh };
  const mag = active?.mag?.[card.id];
  if (active && mag !== undefined) {
    // 深空里封面会给正在放的那张让位：位置以星云里现在的为准，card.x / y 是没让开时的
    const p = project(active.px[card.id]!, active.py[card.id]!, cam, delta, tmp, active.period);
    const s = Math.min(3.4, deepScale(p, delta, mag));
    return {
      '--card-x': `${p.sx - CARD_WIDTH / 2}px`,
      '--card-y': `${p.sy - CARD_WIDTH / 2}px`,
      '--rz': '0deg',
      '--card-scale': s,
      '--card-filter': 'none',
      '--cap-k': (CAPTION_PX / (13 * (hovered ? deepHoverScale(s) : s))).toFixed(3),
      '--meta-a': deepCaption(p.u, s, mag, zoom),
      '--card-a': (Number.isNaN(frameAlpha[card.id] ?? NaN) ? airAlpha(p.u) * magAlpha(mag) : frameAlpha[card.id]!).toFixed(3),
      zIndex: Math.round((1 - Math.min(1, p.u)) * 5000) + 1,
    } as CSSProperties;
  }
  const p = project(card.x + CARD_WIDTH / 2, card.y + CARD_HEIGHT / 2, cam, delta, tmp, active?.period ?? 0);
  return {
    '--card-x': `${p.sx - CARD_WIDTH / 2}px`,
    '--card-y': `${p.sy - CARD_HEIGHT / 2}px`,
    '--rz': '0deg',
    '--card-scale': Math.min(3.4, p.s),
    '--card-filter': 'none',
    '--meta-a': p.u < 0.3 && zoom > 0.55 ? 1 : 0,
    '--card-a': (Number.isNaN(frameAlpha[card.id] ?? NaN) ? airAlpha(p.u) : frameAlpha[card.id]!).toFixed(3),
    zIndex: Math.round((1 - Math.min(1, p.u)) * 5000) + 1,
  } as CSSProperties;
}
