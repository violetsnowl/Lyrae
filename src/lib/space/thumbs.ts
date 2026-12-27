import { drawSquare } from '../coverBitmap';
import { smallCovers } from './smallCovers';

/**
 * 星层上的小封面（#133 / #134）：屏幕上小于 72px 的卡片不挂 DOM（几百张同时变动时样式重算太贵，
 * 实测每张约 50µs/帧），改在画布上画缩略图——一直画到缩小看全貌（6–12px），整片星云都是真封面。
 * 缩略图就是取色时下载过的 90px 小图（走浏览器缓存），载入后预先裁成圆角（和卡片 14px 圆角同比例），
 * 另做一份 18px 的小图（分两步缩，免得远处的小封面发花），每帧只需 drawImage。
 */
const BIG = 72;
const SMALL = 18;
const CONCURRENCY = 6;
/** 缩略图画布 LRU 上限：每条占 72px + 18px 两块画布，切多个大歌单时及时释放旧画布避免渲染/GPU 内存无限涨。 */
const MAX_THUMBS = 1600;

export interface ThumbPair {
  big: CanvasImageSource;
  small: CanvasImageSource;
}

/** null = 图取到了但画不出来（拿不到画布） */
const cache = new Map<string, ThumbPair | null>();
const listeners = new Set<() => void>();
let notifyTimer = 0;

function releaseThumb(pair: ThumbPair | null | undefined): void {
  if (!pair) return;
  if (pair.big instanceof HTMLCanvasElement) pair.big.width = pair.big.height = 0;
  if (pair.small instanceof HTMLCanvasElement) pair.small.width = pair.small.height = 0;
}

function putThumb(url: string, val: ThumbPair | null): void {
  if (cache.has(url)) {
    releaseThumb(cache.get(url));
    cache.delete(url);
  }
  cache.set(url, val);
  while (cache.size > MAX_THUMBS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    releaseThumb(cache.get(oldest));
    cache.delete(oldest);
  }
}

function notify(): void {
  if (notifyTimer) return;
  // 一批一批到：最多每 120ms 通知一次重画
  notifyTimer = window.setTimeout(() => {
    notifyTimer = 0;
    listeners.forEach((f) => f());
  }, 120);
}

function roundedCanvas(size: number, draw: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement | null {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, Math.max(1, Math.round((14 / 172) * size)));
  ctx.clip();
  draw(ctx);
  return c;
}

const covers = smallCovers(CONCURRENCY, (url, img) => {
  if (!img) return;
  const big = roundedCanvas(BIG, (ctx) => drawSquare(ctx, img, 0, 0, BIG));
  // 分两步缩到 18px（72 → 36 → 18），比一步缩清楚
  const mid = big && roundedCanvas(BIG / 2, (ctx) => ctx.drawImage(big, 0, 0, BIG / 2, BIG / 2));
  const small = mid && roundedCanvas(SMALL, (ctx) => ctx.drawImage(mid, 0, 0, SMALL, SMALL));
  if (mid) mid.width = mid.height = 0;
  putThumb(url, big && small ? { big, small } : null);
  notify();
});

/** 换歌单时叫：不在里面的不取了（以后画到还会再要）。 */
export function keepThumbs(urls: string[]): void {
  covers.keep(new Set(urls));
}

/** 某张封面在屏幕上 px 大小时用的圆角缩略图；还没有就排队去取（返回 null），没取到的会自己再试（#480）。 */
export function thumbOf(url: string | undefined, px: number): CanvasImageSource | null {
  if (!url) return null;
  const e = cache.get(url);
  if (e) {
    cache.delete(url);
    cache.set(url, e);
    return px < 26 ? e.small : e.big;
  }
  if (e === undefined && !covers.has(url)) covers.ask([url]);
  return null;
}

/** 有新的缩略图到了（节流）：舞台据此补画一帧。 */
export function onThumbsReady(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
