import { useEffect, useState } from 'react';

/**
 * 封面没取到之后的再试（#479）。
 *
 * 图片失败一次，浏览器不会自己再取，换歌前就一直空着。这里隔一阵在后台重取一次，取到了再通知显示的地方换回去，
 * 期间一直显示占位，不会闪。同一张封面可能好几处都在等（播放条、星云卡片、听音空间、背景取色），合起来只取一份；
 * 谁先取到都算数（coverCame），等着的一起换回来。
 */

/** 每次隔多久再试（毫秒）：先快后慢，之后一分钟一次，直到取到或者没有地方在等了。 */
const WAITS = [2000, 6000, 20000, 60000];

interface Wait {
  backs: Set<() => void>;
  stop: () => void;
  came: () => void;
  hurry: () => void;
}
const waits = new Map<string, Wait>();

function begin(url: string): Wait {
  const backs = new Set<() => void>();
  let tries = 0;
  let timer = 0;
  let failedAt = Date.now();
  let img: HTMLImageElement | null = null;
  const later = () => {
    timer = window.setTimeout(go, WAITS[Math.min(tries++, WAITS.length - 1)]);
  };
  const go = () => {
    window.clearTimeout(timer);
    img = new Image();
    img.onload = came;
    img.onerror = () => {
      img = null;
      failedAt = Date.now();
      later();
    };
    img.src = url;
  };
  const online = () => {
    tries = 0;
    if (!img) go();
  };
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener('online', online);
    if (img) img.onload = img.onerror = null;
    waits.delete(url);
  };
  const came = () => {
    stop();
    const all = [...backs];
    backs.clear(); // 清空后，它们之后再取消就不会误收了同一张后来新开的等待
    all.forEach((f) => f());
    waits.forEach((w) => w.hurry());
  };
  // 有一张取到了，多半是网好了：别的也马上试，不用各等各的钟。刚试过的不算，免得死链接被反复催
  const hurry = () => {
    if (img || Date.now() - failedAt < WAITS[0]!) return;
    tries--; // 被催的这次不算数，原定的间隔不变
    go();
  };
  window.addEventListener('online', online);
  later();
  return { backs, stop, came, hurry };
}

/** 这张封面刚才没取到：等它能取到了叫一声 back（只叫一次）。返回取消函数，不再需要时一定要叫，不然会一直试下去。 */
export function waitForCover(url: string, back: () => void): () => void {
  let wait = waits.get(url);
  if (!wait) waits.set(url, (wait = begin(url)));
  const { backs, stop } = wait;
  backs.add(back);
  return () => {
    if (backs.delete(back) && !backs.size) stop();
  };
}

/** 这张封面在某一处取到了：还在等它的别处不用再等。 */
export function coverCame(url: string): void {
  waits.get(url)?.came();
}

/** 显示一张封面的地方用：onLoad 调 coverCame，onError 调 onLost。lost = 没取到，先显示占位；能取到了自己变回 false。 */
export function useCover(url: string | undefined): { lost: boolean; onLost: () => void } {
  const [bad, setBad] = useState<string>();
  const lost = !!url && bad === url;
  useEffect(() => {
    if (!lost) return;
    // 换走时也清掉：切回同一首要马上重取，不用先等两秒
    const clear = () => setBad((b) => (b === url ? undefined : b));
    const cancel = waitForCover(url, clear);
    return () => {
      cancel();
      clear();
    };
  }, [lost, url]);
  return { lost, onLost: () => setBad(url) };
}
