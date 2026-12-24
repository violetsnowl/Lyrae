import { answered, coversBack, GIVE_UP, hostOf, isOpen, onCoversBack, onRoadFree, SCOUTS, SLOW, type Host } from '../coverRetry';

/**
 * 小封面图怎么取（#480）：取代表色（tone.ts）和星云缩小后的小封面（thumbs.ts）各有一条队，一次就是上千张。
 *
 * 每家图床各走各的，通不通是整家的事：
 * - 有回音的放开取；迟迟没回音的、还不知道的，最多两张在路上（见 coverRetry.ts 的 SCOUTS），不挡着别家。
 * - 没取到的不丢，放着等。隔一阵每家派两张探路，有一张取到了，这家等着的就全部重取。
 */

/** 第几次探路隔多久（毫秒）；之后一直是最后一档 */
const WAITS = [2000, 6000, 20000, 60000];
/** 图床是通的、它自己连着这么多次都取不到，就不再跟着反复重取，隔这么久才再来一次 */
const OWN = 3;
const OWN_WAIT = 20000;
/** 这么久以内有图回来过，算正在取 */
const ALIVE = 10000;

/** 只要很小的图：QQ R90x90、网易云 48×48、酷狗 100；认不出的原样用。 */
export function thumbUrl(url: string): string {
  if (/y\.gtimg\.cn\//.test(url) && /R\d+x\d+/.test(url)) return url.replace(/R\d+x\d+/, 'R90x90');
  if (/\.music\.126\.net\//.test(url)) return `${url.split('?')[0]}?param=48y48`;
  if (url.includes('{size}')) return url.replace('{size}', '100');
  return url;
}

interface Job {
  host: Host;
  /** 排着队 / 在路上 / 没取到，等着 */
  at: 'line' | 'road' | 'lost';
  fails: number;
  failedAt: number;
  /** 上次失败以后这家有别的图回来过、它却又没取到，有几次 */
  own: number;
  /** 在路上时歌单换了：回来就算了，不再试 */
  drop: boolean;
}

export interface SmallCovers {
  /** 要这些：没要过的、以前没取到的都去取，正在取的不重复。 */
  ask: (urls: string[]) => void;
  /** 要过、还没取到。 */
  has: (url: string) => boolean;
  /** 只留这些，别的不取了。 */
  keep: (wanted: Set<string>) => void;
  /** 有没有正取着、值得等的：图床不通的、别的都取到只有它取不到的，不算。 */
  busy: () => boolean;
}

/** 一条队要替另一条队做的事 */
interface Queue {
  pump: () => void;
  /** 这家有图回来了：等着的都重取 */
  revive: (host: Host) => void;
  /** 整家不通：还排着的不一张张去等，直接算没取到 */
  shelve: (host: Host) => void;
  /** 每家派两张去探路；force = 刚失败的也派。返回还有没有等着的 */
  scout: (force: boolean) => boolean;
}

const queues = new Set<Queue>();

// ---------------------------------------------------------------- 探路的钟（两条队共用）

let tries = 0;
let timer = 0;
let dueAt = 0;
let listening = false;

/** 最晚 ms 之后探一次路 */
function wake(ms: number): void {
  const at = Date.now() + ms;
  if (timer && dueAt <= at) return;
  window.clearTimeout(timer);
  dueAt = at;
  timer = window.setTimeout(() => {
    timer = 0;
    tries++;
    scoutAll(true);
  }, ms);
}

function scoutAll(force: boolean): void {
  let left = false;
  queues.forEach((q) => (left = q.scout(force) || left));
  if (left) wake(WAITS[Math.min(tries, WAITS.length - 1)]!);
}

/** 网多半好了：现在就探路 */
function hurry(force = false): void {
  tries = 0;
  scoutAll(force);
}
onCoversBack(() => hurry());
onRoadFree(() => queues.forEach((q) => q.pump()));

// ---------------------------------------------------------------- 一条队

/** limit = 通的图床同时取几张。done 每次有回音都叫：取到了给图；没取到给 null，之后会自己再试。 */
export function smallCovers(limit: number, done: (url: string, img: HTMLImageElement | null) => void): SmallCovers {
  const jobs = new Map<string, Job>();
  /** 每家排着的。里面可能有作废的，轮到时看 jobs 才算数 */
  const lines = new Map<Host, string[]>();
  /** 这条队在每家有几张在路上 */
  const mine = new Map<Host, number>();
  /** 占着总名额的有几张 */
  let running = 0;
  /** 等着的有几张 */
  let lost = 0;

  const enqueue = (url: string, job: Job) => {
    if (job.at === 'lost') lost--;
    job.at = 'line';
    const line = lines.get(job.host);
    if (line) line.push(url);
    else lines.set(job.host, [url]);
  };

  const free = (host: Host) => (isOpen(host) ? running < limit && (mine.get(host) ?? 0) < limit : host.road < SCOUTS);

  const pump = () => {
    for (;;) {
      const turn = [...lines].find(([host]) => free(host));
      if (!turn) return;
      const [host, line] = turn;
      const url = line.shift()!;
      lines.delete(host); // 放到最后，各家轮着来
      if (line.length) lines.set(host, line);
      const job = jobs.get(url);
      if (job?.at === 'line') load(url, job);
    }
  };

  const load = (url: string, job: Job) => {
    const { host } = job;
    const from = Date.now();
    const img = new Image();
    let counted = isOpen(host); // 占不占总名额；超过两秒没回音的不再占
    const uncount = () => {
      if (counted) running--;
      counted = false;
    };
    job.at = 'road';
    host.road++;
    mine.set(host, (mine.get(host) ?? 0) + 1);
    if (counted) running++;
    const slow = window.setTimeout(() => {
      uncount();
      pump();
    }, SLOW);
    const giveUp = window.setTimeout(() => {
      end(false);
      img.removeAttribute('src');
    }, GIVE_UP);
    const end = (ok: boolean) => {
      window.clearTimeout(slow);
      window.clearTimeout(giveUp);
      img.onload = img.onerror = null;
      uncount();
      const back = host.up !== true || job.fails > 0;
      const fresh = host.up !== false;
      host.road--;
      answered(host, ok, from);
      mine.set(host, mine.get(host)! - 1);
      if (ok) {
        jobs.delete(url);
        queues.forEach((q) => q.revive(host));
        if (back) coversBack(); // 这家刚通：大图、别家也试试
      } else if (job.drop) {
        jobs.delete(url);
      } else {
        lose(job, from, fresh);
      }
      done(url, ok ? img : null);
      queues.forEach((q) => q.pump());
    };
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => end(true);
    img.onerror = () => end(false);
    img.src = job.own && job.fails >= 3 ? url : thumbUrl(url); // 图床是通的、小图总取不到：可能没有这个尺寸，换原图
  };

  /** fresh = 这家刚刚才出事 */
  const lose = (job: Job, from: number, fresh: boolean) => {
    const { host } = job;
    if (job.fails && host.aliveAt >= job.failedAt) job.own++;
    job.at = 'lost';
    job.fails++;
    job.failedAt = Date.now();
    lost++;
    if (fresh) tries = 0; // 刚出的事从两秒开始数，不接着以前那些死链接的钟
    // 等了很久才报错、期间这家一张也没回来：整家不通
    if (!host.open && host.aliveAt < from) queues.forEach((q) => q.shelve(host));
    if (!listening) window.addEventListener('online', () => hurry(true));
    listening = true;
    wake(WAITS[Math.min(tries, WAITS.length - 1)]!);
  };

  queues.add({
    pump,
    revive: (host) => {
      if (!lost) return;
      const now = Date.now();
      for (const [url, job] of jobs) {
        if (job.at === 'lost' && job.host === host && (job.own < OWN || now - job.failedAt >= OWN_WAIT)) enqueue(url, job);
      }
    },
    shelve: (host) => {
      const out: string[] = [];
      for (const [url, job] of jobs) {
        if (job.at !== 'line' || job.host !== host) continue;
        job.at = 'lost';
        lost++;
        out.push(url);
      }
      lines.delete(host);
      out.forEach((url) => done(url, null));
    },
    scout: (force) => {
      if (!lost) return false;
      const now = Date.now();
      const going = new Set<Host>(); // 已经有人去了的，等他们回话
      for (const job of jobs.values()) if (job.at !== 'lost') going.add(job.host);
      const picks = new Map<Host, [string, Job][]>();
      for (const [url, job] of jobs) {
        if (job.at !== 'lost' || going.has(job.host) || (!force && now - job.host.failedAt < SLOW)) continue;
        const pick = picks.get(job.host) ?? [];
        picks.set(job.host, pick);
        // 失败次数少的、最久没试的先去：死链接自己沉到后面，也就轮着来了
        pick.push([url, job]);
        pick.sort(([, a], [, b]) => a.fails - b.fails || a.failedAt - b.failedAt);
        pick.length = Math.min(pick.length, SCOUTS);
      }
      picks.forEach((pick) => pick.forEach(([url, job]) => enqueue(url, job)));
      pump();
      return true;
    },
  });

  return {
    ask: (urls) => {
      for (const url of urls) {
        const job = jobs.get(url);
        if (job) {
          job.drop = false;
          if (job.at === 'lost') enqueue(url, job);
          continue;
        }
        const host = hostOf(url);
        if (host.up === false) host.up = null; // 新来的，不接着以前的账
        const fresh: Job = { host, at: 'line', fails: 0, failedAt: 0, own: 0, drop: false };
        jobs.set(url, fresh);
        enqueue(url, fresh);
      }
      pump();
    },
    has: (url) => jobs.get(url)?.drop === false,
    keep: (wanted) => {
      for (const [url, job] of jobs) {
        if (wanted.has(url)) continue;
        if (job.at === 'road') {
          job.drop = true;
          continue;
        }
        if (job.at === 'lost') lost--;
        jobs.delete(url);
      }
    },
    busy: () => {
      const now = Date.now();
      for (const job of jobs.values()) if (job.at !== 'lost' && !job.drop && !job.own && now - job.host.aliveAt < ALIVE) return true;
      return false;
    },
  };
}
