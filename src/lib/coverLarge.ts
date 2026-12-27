import { useEffect, useReducer } from 'react';
import { coverAt } from './coverSize';

/** YouTube 没有高清封面的视频不会报错：回一张 120×90 的灰图，`<img>` 当它取到了，只能按大小认出来。 */
export function isBlank(img: HTMLImageElement): boolean {
  return img.naturalWidth === 120 && img.naturalHeight === 90;
}

/** 问过的封面有没有高清版（已经下好了才算有）；null = 正在问 */
const MAX_KNOWN = 1000;
const known = new Map<string, boolean | null>();
const waiting = new Map<string, Set<() => void>>();

function remember(cover: string, val: boolean | null): void {
  if (known.has(cover)) known.delete(cover);
  known.set(cover, val);
  while (known.size > MAX_KNOWN) {
    const oldest = known.keys().next().value;
    if (oldest === undefined) break;
    known.delete(oldest);
  }
}

function ask(cover: string, large: string, ready: () => void): void {
  const queue = waiting.get(cover) ?? new Set();
  waiting.set(cover, queue.add(ready));
  if (known.has(cover)) return;
  remember(cover, null);
  const img = new Image();
  img.onload = () => {
    remember(cover, !isBlank(img));
    waiting.delete(cover);
    queue.forEach((f) => f());
  };
  img.onerror = () => {
    // 断网：不记，下次显示再问
    known.delete(cover);
    waiting.delete(cover);
  };
  img.src = large;
}

/**
 * 封面放得大的地方（星云卡片、心流）用：先显示一定有的 `cover`，后台确认有更清楚的、而且下好了，再换上去（#482）。
 * 现在只有 YouTube 的分两张。`cover` 显示出来以后叫 sharpen；不通的图床就不会多占一条路。
 */
export function useLargeCover(cover = '', lost = false): { src: string; sharpen: () => void } {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const large = coverAt(cover, 'large');
  // 没取到：等它回来时先显示 cover，高清版重新问
  useEffect(() => {
    if (lost && known.get(cover)) known.delete(cover);
  }, [lost, cover]);
  // 卸载或换封面时撤销回调，避免对已卸载组件触发空 redraw
  useEffect(() => () => {
    if (!cover) return;
    const q = waiting.get(cover);
    if (q) {
      q.delete(redraw);
      if (!q.size) waiting.delete(cover);
    }
  }, [cover]);
  return {
    src: known.get(cover) ? large : cover,
    sharpen: () => {
      if (large !== cover && typeof known.get(cover) !== 'boolean') ask(cover, large, redraw);
    },
  };
}
