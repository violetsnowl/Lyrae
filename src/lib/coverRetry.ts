import { useEffect, useState } from 'react';

/**
 * 封面没取到之后的再试（#479）。
 *
 * 图片失败一次，浏览器不会自己再取，换歌前就一直空着。这里隔一阵在后台重取一次，取到了再通知显示的地方换回去，
 * 期间一直显示占位，不会闪。同一张封面可能好几处都在等（播放条、星云卡片、听音空间、背景取色），合起来只取一份；
 * 谁先取到都算数（coverCame），等着的一起换回来。
 *
 * 一次上千张的小图不走这里，见 space/smallCovers.ts。
 */

/** 每次隔多久再试（毫秒）：先快后慢，之后一分钟一次，直到取到或者没有地方在等了。 */
const WAITS = [2000, 6000, 20000, 60000];

interface Wait {
  backs: Set<() => void>;
  stop: () => void;
  came: () => void;
  hurry: () => void;
}
/** 一家图床；p1、p2…music.126.net 这种只差数字的算一家。通不通是整家的事，大图小图共用这本账（#480）。 */
export interface Host {
  /** 上一次有回音是取到了还是没取到；null = 还不知道 */
  up: boolean | null;
  /** 上一次很快就有回音（取到，或者马上报错），见 isOpen */
  open: boolean;
  aliveAt: number;
  failedAt: number;
  /** 有几张在路上 */
  road: number;
}
/** 没开代理时 Spotify、YouTube 的封面要等二十来秒才报错。浏览器自己同时只肯挂十来张，不限住的话，两家不通就能把所有图堵死。 */
export const SCOUTS = 2;
/** 这么久没回音算迟迟没回音 */
export const SLOW = 2000;
/** 这么久没回音，就当没取到 */
export const GIVE_UP = 60000;
/** 这么久以前的回音不算数了：代理可能关了 */
const STALE = 30000;
const hosts = new Map<string, Host>();
const freed = new Set<() => void>();

export function hostOf(url: string): Host {
  const name = (/^[^:]+:\/+([^/:?]+)/.exec(url)?.[1] ?? '').replace(/\d+/g, '');
  // 断网时每家都马上报错，不说明它们在有网时通不通。最早注册，别处听到「网络恢复」去取之前已经改好
  if (!hosts.size) window.addEventListener('online', () => hosts.forEach((h) => (h.open = false)));
  let host = hosts.get(name);
  if (!host) hosts.set(name, (host = { up: null, open: false, aliveAt: 0, failedAt: 0, road: 0 }));
  return host;
}
/** 可以放开取吗？不行的（迟迟没回音、还不知道）同时最多 SCOUTS 张在路上。 */
export function isOpen(host: Host): boolean {
  return host.open && Date.now() - Math.max(host.aliveAt, host.failedAt) < STALE;
}
/** 有位子空出来了：排着的接着取。 */
export function onRoadFree(f: () => void): void {
  freed.add(f);
}
/** 等这次的回音记完账再叫 */
const roadFree = () => queueMicrotask(() => freed.forEach((f) => f()));
/** 有回音了；from = 什么时候去的 */
export function answered(host: Host, ok: boolean, from: number): void {
  const now = Date.now();
  host.up = ok;
  host.open = ok || now - from < SLOW;
  if (ok) host.aliveAt = now;
  else host.failedAt = now;
}

/** 一条取图的队怎么分位子（#480，穿行 #483）：通的图床合起来最多 limit 张；不通的、还不知道的不占名额，每家最多 SCOUTS 张在路上，不挡着别家。 */
export interface Lane {
  /** 现在能去这家取吗 */
  free: (host: Host) => boolean;
  /** 去取一张；返回的函数在有回音时叫，ok = 这家答了话 */
  go: (host: Host) => (ok: boolean) => void;
}
/** 位子空出来时叫 onRoadFree 登记过的，由它们接着取。 */
export function lane(limit: number): Lane {
  /** 这条队在每家有几张在路上 */
  const mine = new Map<Host, number>();
  /** 占着名额的有几张 */
  let running = 0;
  return {
    free: (host) => (isOpen(host) ? running < limit && (mine.get(host) ?? 0) < limit : host.road < SCOUTS),
    go: (host) => {
      const from = Date.now();
      let counted = isOpen(host); // 占不占名额；超过两秒没回音的不再占
      const uncount = () => {
        if (counted) running--;
        counted = false;
      };
      host.road++;
      mine.set(host, (mine.get(host) ?? 0) + 1);
      if (counted) running++;
      const slow = window.setTimeout(() => {
        uncount();
        roadFree();
      }, SLOW);
      return (ok) => {
        window.clearTimeout(slow);
        uncount();
        host.road--;
        mine.set(host, mine.get(host)! - 1);
        answered(host, ok, from);
        roadFree();
      };
    },
  };
}

const waits = new Map<string, Wait>();
const others = new Set<() => void>();

/** 有一张失败过的取到了，多半是网好了：别的等着的也马上试，不用各等各的钟。 */
export function coversBack(): void {
  waits.forEach((w) => w.hurry());
  others.forEach((f) => f());
}
/** 别处也有等着再试的封面（小图）：网好了叫一声。 */
export function onCoversBack(f: () => void): void {
  others.add(f);
}

function begin(url: string): Wait {
  const backs = new Set<() => void>();
  const host = hostOf(url);
  let tries = 0;
  let timer = 0;
  let failedAt = Date.now();
  let img: HTMLImageElement | null = null;
  let giveUp = 0;
  const later = () => {
    timer = window.setTimeout(go, WAITS[Math.min(tries++, WAITS.length - 1)]);
  };
  const go = () => {
    window.clearTimeout(timer);
    if (!isOpen(host) && host.road >= SCOUTS) return later(); // 这家不通、已经有人在探路了：它们取到了会叫这张
    const from = Date.now();
    img = new Image();
    host.road++;
    img.onload = () => {
      letGo();
      answered(host, true, from);
      came();
    };
    img.onerror = () => {
      letGo();
      answered(host, false, from);
      failedAt = Date.now();
      later();
    };
    giveUp = window.setTimeout(img.onerror, GIVE_UP);
    img.src = url;
  };
  const letGo = () => {
    if (!img) return;
    window.clearTimeout(giveUp);
    img.onload = img.onerror = null;
    if (!img.complete) img.removeAttribute('src');
    img = null;
    host.road--;
    roadFree();
  };
  const online = () => {
    tries = 0;
    if (!img) go();
  };
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener('online', online);
    letGo();
    waits.delete(url);
  };
  const came = () => {
    stop();
    const all = [...backs];
    backs.clear(); // 清空后，它们之后再取消就不会误收了同一张后来新开的等待
    all.forEach((f) => f());
    coversBack();
  };
  const rush = () => {
    tries--; // 被催的这次不算数，原定的间隔不变
    go();
  };
  const hurry = () => {
    if (img) return;
    // 刚试过的不马上再试，免得死链接被反复催；但也不等原来的钟，凑满两秒就试
    const wait = failedAt + WAITS[0]! - Date.now();
    if (wait > 0) {
      window.clearTimeout(timer);
      timer = window.setTimeout(rush, wait);
    } else rush();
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
