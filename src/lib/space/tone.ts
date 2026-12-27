import { useSyncExternalStore } from 'react';
import { drawSquare } from '../coverBitmap';
import { coverAt } from '../coverSize';
import { smallCovers } from './smallCovers';

/**
 * 封面色调（#133 主舞台方向原型）：每张封面一个代表色，用 OKLab 表示（L 亮度，a / b 色度平面）。
 * A 色彩星图按它排布；两个方向缩小看全貌时，每首歌化成一颗这种颜色的星。
 *
 * 取法：载入小缩略图（QQ 90×90 等），缩到 24×24，按 OKLab 加权求平均——彩色像素权重更高
 * （权重 0.35 + 色度/0.12，最多 1.35），所以「大片黑底 + 一小块红字」仍然偏暗、带一点红，不会被当成红封面。
 * 结果按封面地址缓存在 localStorage，1441 张只算一次。没取到不等于没有颜色：不存，能取到了再取（#480）。
 */
export type Tone = [number, number, number];

const CACHE_KEY = 'music-nebula.cover-tones.v1';
const CONCURRENCY = 8;
const SIZE = 24;
/** 本地持久化与内存缓存 LRU 上限：防止换多张大歌单后把同源 localStorage 配额吃爆（每条约 120–180B，3500 条约 0.5MB）。 */
const MAX_TONES = 3500;

// ---------------------------------------------------------------- 色彩换算

function toLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function fromLinear(v: number): number {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
}

export function rgbToOklab(r: number, g: number, b: number): Tone {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** 色度（彩度）与色相角。 */
export function chromaOf(t: Tone): number {
  return Math.hypot(t[1], t[2]);
}
export function hueOf(t: Tone): number {
  return Math.atan2(t[2], t[1]);
}

/** 星的颜色：保留明暗次序（深的封面是暗星、浅的是亮星），整体提亮一些；色度放大 2 倍，让色相读得出来。 */
export function starRgb(t: Tone): [number, number, number] {
  return oklabToRgb(0.34 + 0.66 * t[0], t[1] * 2, t[2] * 2);
}

/** 亮版本：亮度至少 lMin，色度放大 boost 倍。 */
export function brightRgb(t: Tone, lMin = 0.62, boost = 1.35): [number, number, number] {
  const L = Math.max(lMin, t[0]);
  return oklabToRgb(L, t[1] * boost, t[2] * boost);
}

// ---------------------------------------------------------------- 取色

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;

function toneOfImage(img: HTMLImageElement): Tone | null {
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!ctx) return null;
  ctx.clearRect(0, 0, SIZE, SIZE);
  drawSquare(ctx, img, 0, 0, SIZE);
  const d = ctx.getImageData(0, 0, SIZE, SIZE).data;
  let sw = 0;
  let sL = 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 128) continue;
    const [L, a, b] = rgbToOklab(d[i]!, d[i + 1]!, d[i + 2]!);
    const w = 0.35 + Math.min(1, Math.hypot(a, b) / 0.12);
    sw += w;
    sL += L * w;
    sa += a * w;
    sb += b * w;
  }
  if (!sw) return null;
  return [sL / sw, sa / sw, sb / sw];
}

// ---------------------------------------------------------------- 缓存 + 批量

/** 0 = 取到了，但没有颜色（整张透明）；只在这次有效，不存 */
type Cached = Tone | 0;
const tones = new Map<string, Cached>();
let loaded = false;
let saveTimer = 0;
/** 进度（这份歌单头一次要的）：done / total；version 在颜色取齐、该重新排布时加一（A 色彩星图据此重新排布）。 */
let snapshot = { done: 0, total: 0, version: 0 };
const subs = new Set<() => void>();

function touchTone(url: string, value: Cached): void {
  if (tones.has(url)) tones.delete(url);
  tones.set(url, value);
  while (tones.size > MAX_TONES) {
    const oldest = tones.keys().next().value;
    if (oldest === undefined) break;
    tones.delete(oldest);
  }
}

function loadCache(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, number[] | 0>;
    const entries = Object.entries(obj);
    let trimmed = false;
    // 以前没取到也会存成 0，分不出是哪一种：都当没取过。以前存的可能是别的尺寸的地址（#481），颜色一样，换成现在的写法接着用
    for (const [k, v] of entries) {
      const url = coverAt(k, 'card');
      // YouTube 换图以前的颜色混进了黑边，要重算（#482）
      if (v && (url === k || !k.includes('.ytimg.com/'))) {
        if (tones.has(url)) tones.delete(url);
        tones.set(url, [v[0]!, v[1]!, v[2]!]);
      }
    }
    while (tones.size > MAX_TONES) {
      const oldest = tones.keys().next().value;
      if (oldest === undefined) break;
      tones.delete(oldest);
      trimmed = true;
    }
    if (trimmed) saveSoon();
  } catch {
    /* 缓存坏了就重新取 */
  }
}

function saveSoon(): void {
  if (saveTimer) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    try {
      const obj: Record<string, number[]> = {};
      for (const [k, v] of tones) if (v) obj[k] = v.map((n) => Math.round(n * 1000) / 1000);
      localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
    } catch {
      /* 存不下就缩半后再试一次，避免写爆配额波及同源其他设置 */
      try {
        while (tones.size > Math.floor(MAX_TONES / 2)) {
          const oldest = tones.keys().next().value;
          if (oldest === undefined) break;
          tones.delete(oldest);
        }
        const obj: Record<string, number[]> = {};
        for (const [k, v] of tones) if (v) obj[k] = v.map((n) => Math.round(n * 1000) / 1000);
        localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
      } catch {
        /* 仍存不下就只在这次有效 */
      }
    }
  }, 1500);
}

function emit(): void {
  subs.forEach((f) => f());
}

/** 现在这份歌单有几首歌；每张封面有几首歌用 */
let songs = 0;
let want = new Map<string, number>();
/** 还没有颜色的封面；其中头一次去取、还没回音的 */
let missing = new Set<string>();
let first = new Set<string>();
/** 有了颜色、还没排进星云的有几首；其中有没有头一次去取就取到的 */
let owed = 0;
let early = false;
let quiet = 0;
/** 这份歌单已经排过一次 */
let settled = false;
/**
 * 重排会让整片星云换位置、镜头回到正在放的歌，一份歌单尽量只排一次：取齐了就排；通的图床都取完、只差没取到的那些时，
 * 等三秒看回不回得来再排。排过一次以后要安静十五秒才再排，时断时续的网不会每断一次就排一次。
 */
const QUIET = 3000;
const QUIET_AGAIN = 15000;

const covers = smallCovers(CONCURRENCY, (url, img) => {
  if (img) keepTone(url, img);
  if (first.delete(url)) {
    snapshot = { ...snapshot, done: snapshot.total - first.size };
    // 进度每 24 张、以及最后一张时通知一次，别让面板每张都重绘
    if (!first.size || snapshot.done % 24 === 0) emit();
  }
  if (!missing.size) settle();
  else if (img || !quiet) {
    // 只有真取到了才重新数：没取到的回音（探路的、死链接）不作数，不然永远数不完
    stopQuiet();
    if (owed && !covers.busy()) quiet = window.setTimeout(settle, settled ? QUIET_AGAIN : QUIET);
  }
});

function stopQuiet(): void {
  window.clearTimeout(quiet);
  quiet = 0;
}

function keepTone(url: string, img: HTMLImageElement): void {
  let tone: Tone | null = null;
  try {
    tone = toneOfImage(img);
  } catch {
    /* 跨域被拦（画布被污染）时拿不到像素 */
  }
  touchTone(url, tone ?? 0);
  if (tone) saveSoon();
  if (!missing.delete(url) || !tone) return;
  owed += want.get(url)!;
  if (first.has(url)) early = true;
}

function settle(): void {
  stopQuiet();
  // 失败过、后来才补回来的，不到歌单的二十分之一就不为它们惊动，下次排布时顺带排对；新加的歌一首也要到位
  const due = early ? owed > 0 : owed > 0 && owed * 20 >= songs;
  early = false;
  if (!due) return;
  owed = 0;
  settled = true;
  snapshot = { ...snapshot, version: snapshot.version + 1 };
  emit();
}

/** 确保这份歌单的封面都有色调：缺的去取，上一份歌单没取完的不取了。每首歌一项，没有封面的给空串。 */
export function ensureTones(urls: string[]): void {
  loadCache();
  songs = urls.length;
  want = new Map();
  for (const u of urls) if (u) want.set(u, (want.get(u) ?? 0) + 1);
  stopQuiet();
  owed = 0; // 换歌单时星云已经按手上的颜色排过了
  early = settled = false;
  const ask = [...want.keys()].filter((u) => !tones.has(u));
  const idle = !ask.length && snapshot.done >= snapshot.total;
  missing = new Set(ask);
  first = new Set(ask);
  covers.keep(new Set(want.keys()));
  if (idle) return;
  snapshot = { done: 0, total: ask.length, version: snapshot.version };
  emit();
  covers.ask(ask);
}

/** 某张封面的色调；还没取到 / 取不到返回 null。 */
export function toneOf(url: string | undefined): Tone | null {
  if (!url) return null;
  loadCache();
  const v = tones.get(url);
  if (!v) return null;
  // LRU 命中保鲜：正在用的封面留在最近位置，不被淘汰
  tones.delete(url);
  tones.set(url, v);
  return v;
}

function subscribe(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}
function getSnapshot() {
  return snapshot;
}
export function useToneProgress(): { done: number; total: number; version: number } {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
