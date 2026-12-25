import { drawSquare } from '../../lib/coverBitmap';
import { isBlank } from '../../lib/coverLarge';
import { GIVE_UP, hostOf, lane, onRoadFree, type Host } from '../../lib/coverRetry';
import { coverAt } from '../../lib/coverSize';

/**
 * 穿行用的封面大图（初版）：星层的缩略图只有 72px，穿行里近处的封面要画到 200–300px，所以另取一份较大的图，
 * 载入时一次性裁成圆角、轻微降饱和与亮度（「柔化压暗」，不在每帧上做滤镜），之后每帧只 drawImage。
 * 只取视野里用得到的，按最近使用淘汰，最多留 CAP 张（每张约 110KB）。
 */
const SIZE = 168;
const CAP = 380;
const CONCURRENCY = 6;

interface Entry {
  c: HTMLCanvasElement | null;
  /** 0 = 失败，1 = 加载中，2 = 好了 */
  st: 0 | 1 | 2;
  used: number;
}

const cache = new Map<string, Entry>();
/** 后进先出：每帧从远往近请求，最近的封面最后进队、最先取 */
const queue: { url: string; host: Host }[] = [];
const road = lane(CONCURRENCY);
onRoadFree(pump);

/** 穿行里近处的封面用哪张。穿行第二版（coverTex.ts）也用它。 */
export function nearUrl(url: string): string {
  return coverAt(coverAt(url, 'mid'), 'large');
}

function prepare(img: HTMLImageElement): HTMLCanvasElement | null {
  const c = document.createElement('canvas');
  c.width = SIZE;
  c.height = SIZE;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.beginPath();
  ctx.roundRect(0, 0, SIZE, SIZE, Math.round((14 / 172) * SIZE));
  ctx.clip();
  ctx.filter = 'saturate(0.78) brightness(0.86)';
  drawSquare(ctx, img, 0, 0, SIZE);
  return c;
}

function evict(): void {
  if (cache.size <= CAP) return;
  const done = [...cache.entries()].filter(([, e]) => e.st !== 1).sort((a, b) => a[1].used - b[1].used);
  for (let i = 0; i < Math.min(done.length, cache.size - CAP + 40); i++) cache.delete(done[i]![0]);
}

/** 一家不通时它的留在队里慢慢探，别家照取。 */
function pump(): void {
  for (let i = queue.length - 1; i >= 0; i--) {
    const { url, host } = queue[i]!;
    if (!road.free(host)) continue;
    queue.splice(i, 1);
    load(url, host, cache.get(url)!);
  }
}

function load(url: string, host: Host, e: Entry): void {
  const arrive = road.go(host);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  const done = (c: HTMLCanvasElement | null, replied = true) => {
    window.clearTimeout(giveUp);
    img.onload = img.onerror = null;
    e.c = c;
    e.st = c ? 2 : 0;
    arrive(replied);
    evict();
  };
  const giveUp = window.setTimeout(() => {
    done(null, false);
    img.removeAttribute('src');
  }, GIVE_UP);
  const mid = coverAt(url, 'mid');
  let src = nearUrl(url);
  img.onload = () => {
    if (!isBlank(img)) done(prepare(img));
    // 没有高清版的退回小的；视频被删掉的，小的也是灰图，只退一次
    else if (src === mid) done(null);
    else img.src = src = mid;
  };
  img.onerror = () => done(null, false);
  img.src = src;
}

/** 某张封面的大图；还没有就排队去取（返回 null，调用方先画缩略图）。frame 用来按最近使用淘汰。 */
export function bigCover(url: string, frame: number): HTMLCanvasElement | null {
  let e = cache.get(url);
  if (!e) {
    e = { c: null, st: 1, used: frame };
    cache.set(url, e);
    queue.push({ url, host: hostOf(url) });
    pump();
    return null;
  }
  e.used = frame;
  return e.st === 2 ? e.c : null;
}

export function bigCoverStats(): { cached: number; queued: number } {
  return { cached: cache.size, queued: queue.length };
}
