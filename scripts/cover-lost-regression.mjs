// 封面小图怎么取、没取到之后怎么办（space/smallCovers.ts、coverRetry.ts；取色 space/tone.ts、星云小封面 space/thumbs.ts、穿行 travel/coverTex.ts、covers.ts）。离线，不开浏览器，图床和时钟都是假的。
// 盯五件事：没取到不当成「没有颜色」存下来、网好了自己补齐、断网时不拿上千个请求反复撞、连不上的图床和旧歌单不拖累别的、
// 星云该重排的只重排一次（只差几首的不动，重排会把镜头挪走）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrae-cover-lost-'));
const KEY = 'music-nebula.cover-tones.v1';
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.window = globalThis;
let onlines = [];
globalThis.addEventListener = (type, f) => type === 'online' && onlines.push(f);
globalThis.removeEventListener = (type, f) => { onlines = onlines.filter((x) => x !== f); };

/**
 * 图床：ok(地址) 这会儿取不取得到，delay(地址) 多久才有回音（Infinity = 一直没有）。
 * rate 不为 0 时改成一根大家平分的水管：每秒 rate KB，每张 size KB。
 */
let ok;
let delay;
let rate;
let size;
let asked = [];
const flying = new Set();
let most = 0;
let mostDead = 0;
globalThis.Image = class {
  complete = false;
  set src(url) {
    asked.push(url);
    this.url = url;
    this.left = size;
    flying.add(this);
    most = Math.max(most, flying.size);
    mostDead = Math.max(mostDead, [...flying].filter((x) => dead(x.url)).length);
    const ms = rate ? Infinity : delay(url);
    if (ms < Infinity) setTimeout(() => this.end(ok(url)), ms);
  }
  end(good) {
    if (!flying.delete(this)) return;
    this.complete = true;
    (good ? this.onload : this.onerror)?.();
  }
  removeAttribute() { flying.delete(this); }
};
/** 穿行用 fetch 取，走同一个图床；status(地址) = 图床回的状态码 */
let status;
AbortSignal.timeout = (ms) => {
  const c = new AbortController();
  setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
  return c.signal;
};
globalThis.fetch = (url, { signal }) => new Promise((done, fail) => {
  const img = new Image();
  img.onload = () => done({ ok: status(url) < 400, status: status(url), blob: async () => url });
  img.onerror = () => fail(new TypeError('Failed to fetch'));
  signal.addEventListener('abort', () => { img.removeAttribute(); fail(signal.reason); });
  img.src = url;
});
globalThis.createImageBitmap = async (blob) => {
  if (blob.includes('broken')) throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
  return { width: 256, height: 256, close() {} };
};
const gl = new Proxy({}, { get: (_, k) => (/^[A-Z_0-9]+$/.test(String(k)) ? 1 : () => ({})) });
const flow = (ms) => {
  const share = (rate * ms) / 1000 / flying.size;
  for (const x of [...flying]) if ((x.left -= share) <= 0) x.end(true);
};
let drawnUrl = '';
globalThis.document = { createElement: () => ({ getContext: () => ({
  clearRect() {}, drawImage(img) { drawnUrl = img.url ?? ''; }, beginPath() {}, roundRect() {}, clip() {},
  // clear.test 的图整张透明
  getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).map((_, i) => (i % 4 === 3 ? (drawnUrl.includes('//clear') ? 0 : 255) : i % 4 === 0 ? 200 : 40)) }),
}) }) };

const covers = (n, tag = 'a') => Array.from({ length: n }, (_, i) => `https://${tag}.test/${i}.jpg`);
const cached = (list) => Object.fromEntries(list.map((u) => [u, [0.5, 0.1, 0.1]]));
const saved = () => JSON.parse(store.get(KEY) ?? '{}');
const dead = (u) => /\/\/(\w+\.)?dead/.test(u);

try {
  const out = path.join(temp, 'covers.cjs');
  buildSync({
    stdin: { contents: `export * from './coverRetry'; export * from './space/tone'; export * from './space/thumbs'; export * from '../components/travel/coverTex'; export * from '../components/travel/covers';`, resolveDir: path.resolve('src/lib'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error', define: { 'import.meta.env': '{}' }, nodePaths: ['node_modules'],
    footer: { js: 'module.exports.__progress = () => snapshot;' },
  });
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  /** 过 ms 毫秒 */
  const pass = async (ms) => {
    for (let t = 0; t < ms; t += 50) {
      mock.timers.tick(50);
      if (rate) flow(50);
      await null;
    }
  };
  /** 最多等 ms 毫秒，返回等了多久才成 */
  const until = async (ms, done) => {
    for (let t = 0; t <= ms; t += 50) {
      if (done()) return t;
      await pass(50);
    }
    return Infinity;
  };
  const online = () => [...onlines].forEach((f) => f());
  /** 重新打开软件：cache 是上次存下的颜色 */
  const open = (cache) => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
    onlines = [];
    asked = [];
    flying.clear();
    most = mostDead = rate = 0;
    size = 1;
    ok = () => true;
    delay = () => 50;
    status = () => 200;
    if (cache) store.set(KEY, JSON.stringify(cache));
    else store.delete(KEY);
    delete require.cache[out];
    const M = require(out);
    return { ...M, progress: M.__progress, version: () => M.__progress().version, have: (list) => list.filter((u) => M.toneOf(u)).length };
  };

  // —— 断网时打开一份新歌单：什么都不存，也不反复撞；网好了（系统没通知）一分钟内补齐、存好，星云只重排一次 ——
  {
    const list = covers(1254);
    const M = open();
    ok = () => false;
    M.ensureTones(list);
    await pass(30000);
    const first = asked.length;
    assert.ok(first <= 1254 + 5 * 2, `先各试一次，之后只派几张探路，却要了 ${first} 次`);
    await pass(300000);
    assert.ok(asked.length - first <= 6 * 2, `断网五分钟又要了 ${asked.length - first} 次`);
    assert.deepEqual([M.have(list), Object.keys(saved()).length, M.version()], [0, 0, 0], '没取到不能存成没有颜色，也不为此重排');
    assert.deepEqual([M.progress().done, M.progress().total], [1254, 1254], '进度走完，不能一直显示正在取');
    ok = () => true;
    await pass(75000);
    assert.deepEqual([M.have(list), Object.keys(saved()).length, M.version()], [1254, 1254, 1], '网好了自己补齐、存好、只重排一次');
    assert.ok(most <= 8, `同时取了 ${most} 张`);
  }

  // —— 系统说网络恢复了：马上补，刚失败的也算 ——
  for (const ms of [100000, 700]) {
    const list = covers(30);
    const M = open();
    ok = () => false;
    M.ensureTones(list);
    await pass(ms);
    ok = () => true;
    online();
    await pass(400);
    assert.deepEqual([M.have(list), M.version()], [30, 1], `断了 ${ms} 毫秒`);
  }

  // —— 网络抖了大半秒：两秒后补上，一起排，不先排一半 ——
  for (const n of [200, 100]) { // 100 首的，抖的那会儿就全试完了
    const list = covers(n);
    const M = open();
    ok = () => Date.now() - 1e12 < 300 || Date.now() - 1e12 > 1100;
    M.ensureTones(list);
    await pass(1100);
    assert.ok(M.have(list) > 20 && M.have(list) < 100);
    assert.equal(M.version(), 0);
    assert.ok(await until(9000, () => M.version()) <= 3000);
    await pass(20000);
    assert.deepEqual([M.have(list), M.version()], [n, 1]);
  }

  // —— 弱网，随机丢三成：慢慢取齐，只排一次 ——
  {
    let seed = 7;
    const list = covers(600);
    const M = open();
    ok = () => (seed = (seed * 16807) % 2147483647) / 2147483647 >= 0.3;
    delay = () => 300;
    M.ensureTones(list);
    assert.ok(await until(300000, () => M.have(list) >= 588) <= 45000);
    assert.ok(await until(300000, () => M.have(list) === 600) <= 60000);
    await pass(60000);
    assert.equal(M.version(), 1);
  }

  // —— 新加几首歌：颜色一到就排到位 ——
  {
    const [old, add] = [covers(1200), covers(3, 'new')];
    const M = open(cached(old));
    M.ensureTones(old);
    await pass(60000);
    M.ensureTones([...old, ...add]);
    await pass(300);
    assert.deepEqual([M.have(add), M.version(), asked.length], [3, 1, 3]);
  }

  // —— 只差两三首：大家先排好；这几首后来补回来只记下颜色，不为它们把整片星云重排。够二十分之一就排 ——
  for (const [n, versions] of [[14, 1], [15, 2]]) {
    const list = covers(300);
    const M = open();
    ok = (u) => Number(u.match(/(\d+)\.jpg/)[1]) >= n;
    M.ensureTones(list);
    await pass(8000);
    assert.deepEqual([M.have(list), M.version()], [300 - n, 1]);
    ok = () => true;
    await pass(40000);
    assert.deepEqual([M.have(list), M.version(), Object.keys(saved()).length], [300, versions, 300]);
  }

  // —— 大半是没有封面的本地歌：一两张封面晚回来，也不为它们重排 ——
  {
    const list = [...covers(2), ...Array(98).fill('')];
    const M = open();
    ok = () => false;
    M.ensureTones(list);
    await pass(8000);
    ok = () => true;
    await pass(40000);
    assert.deepEqual([M.have(list), M.version()], [2, 0]);
  }

  // —— 以前存下的 0（没取到也存成了没颜色）不算数，在歌单里的重新取；有颜色的照旧不再取 ——
  {
    const [good, bad] = covers(2);
    const M = open({ [good]: [0.5, 0.1, 0.1], [bad]: 0, 'https://a.test/old.jpg': 0 });
    M.ensureTones([good, bad]);
    await pass(3000);
    assert.deepEqual(asked, [bad]);
    assert.deepEqual(M.toneOf(good), [0.5, 0.1, 0.1]);
    assert.deepEqual(Object.keys(saved()), [good, bad]);
  }

  // —— 整张透明：取到了但确实没有颜色，不再试 ——
  {
    const list = [...covers(1, 'clear'), ...covers(1)];
    const M = open();
    M.ensureTones(list);
    await pass(200000);
    assert.deepEqual([asked.length, M.toneOf(list[0]), Object.keys(saved())], [2, null, [list[1]]]);
  }

  // —— 有图床连不上（没开代理时的 Spotify、YouTube，二十来秒才报错；或者一直不报错）：别的照旧，几秒内排好 ——
  for (const wait of [3000, 21000, 70000, Infinity]) for (const n of [1, 2, 5]) {
    const say = `${n} 家连不上、${wait} 毫秒才报错`;
    const slow = (u) => (dead(u) ? wait : 50);
    const bad = Array.from({ length: n }, (_, i) => covers(400 / n, `dead${'abcde'[i]}`)).flat();
    // 第一次打开：好的几秒就取齐，排一次
    const list = [...bad, ...covers(1000)];
    const M = open();
    ok = (u) => !dead(u);
    delay = slow;
    M.ensureTones(list);
    list.forEach((u) => M.thumbOf(u, 20));
    assert.ok(await until(60000, () => M.have(list) === 1000) <= 8000, `${say}：拖累了别的`);
    assert.ok(await until(60000, () => M.version()) <= 3500, `${say}：迟迟不排`);
    await pass(200000);
    const before = asked.length;
    await pass(300000);
    assert.ok(asked.length - before <= 6 * 2 * 2 * n, `${say}：五分钟又要了 ${asked.length - before} 次`);
    assert.equal(M.version(), 1, `${say}：一直取不到的，不能反复重排`);
    assert.ok(mostDead <= 2 * n, `${say}：同时 ${mostDead} 张挂在连不上的图床上，浏览器一共只肯挂十来张`);
    // 加几首新歌：不排在连不上的后面
    const more = covers(3, 'new');
    M.ensureTones([...list, ...more]);
    assert.ok(await until(9000, () => M.have(more) === 3) <= 200, `${say}：新歌被挡住`);
    assert.ok(await until(9000, () => M.version() === 2) <= 3500, `${say}：新歌没排到位`);
    // 刚打开就换成全新的歌单
    const N = open(cached(covers(1000)));
    ok = (u) => !dead(u);
    delay = slow;
    N.ensureTones(list);
    await pass(5000);
    const fresh = covers(300, 'new');
    N.ensureTones(fresh);
    assert.ok(await until(60000, () => N.version()) <= 2500, `${say}：换歌单后迟迟不排`);
    assert.equal(N.have(fresh), 300);
    const left = asked.length;
    await pass(200000);
    assert.equal(asked.length, left, '换走的不再问');
  }

  // —— 本来好好的图床突然没了回音：别家几秒内照样取齐 ——
  {
    const [a, b] = [covers(500), covers(100, 'other')];
    const M = open();
    delay = (u) => (u.includes('//a.') && Date.now() - 1e12 > 1000 ? Infinity : 50);
    M.ensureTones([...a, ...b.slice(0, 1)]);
    await pass(1500);
    M.ensureTones([...a, ...b]);
    assert.ok(await until(100000, () => M.have(b) === 100) <= 4000);
  }

  // —— 连不上的那家还没试完一轮时网抖了一下：好的那家几秒内补齐，只排一次 ——
  {
    const good = covers(300);
    const list = [...good, ...covers(1000, 'dead')].sort((a, b) => a.length - b.length || a.localeCompare(b));
    const M = open();
    let down = false;
    ok = (u) => !dead(u) && !down;
    delay = (u) => (dead(u) ? 21000 : 200);
    M.ensureTones(list);
    await pass(1500);
    down = true;
    await pass(800);
    down = false;
    assert.ok(await until(300000, () => M.have(good) === 300) <= 12000);
    await pass(300000);
    assert.equal(M.version(), 1);
  }

  // —— 连不上的排在最前、别的也断过网：探路每家都派，不能只问连不上的那家 ——
  {
    const list = [...covers(200, 'dead'), ...covers(300)];
    const M = open();
    let down = true;
    ok = (u) => !down && !dead(u);
    M.ensureTones(list);
    await pass(200000);
    down = false;
    assert.ok(await until(200000, () => M.have(list) === 300) <= 65000);
  }

  // —— 同一家里一大片死链接（很快就报错）排在前面：不拖慢后面的 ——
  {
    const list = [...covers(700, 'dead'), 'https://dead.test/good.jpg'];
    const M = open();
    ok = (u) => u.endsWith('/good.jpg');
    M.ensureTones(list);
    assert.ok(await until(300000, () => M.have(list)) <= 8000);
  }

  // —— 等着的里面有一堆死链接时，偶尔失败一次的不排在它们后面 ——
  {
    const list = [...covers(40, 'dead'), ...covers(300)];
    const M = open();
    ok = (u) => !dead(u);
    M.ensureTones(list);
    await pass(300000);
    let once = true;
    const one = ['https://dead.test/good.jpg']; // 和死链接同一家，不能靠「每家先出一张」轮到
    ok = (u) => (u === one[0] ? !once || (once = false) : !dead(u));
    M.ensureTones([...list, ...one]);
    assert.ok(await until(300000, () => M.have(one)) <= 3000);
  }

  // —— 很慢但在动的网（大家平分带宽）：不越开越多、不中途掐掉重来，一共就下这么些 ——
  for (const [kb, each] of [[100, 300], [50, 100], [50, 300]]) {
    const list = covers(60);
    const M = open();
    rate = kb;
    size = each;
    M.ensureTones(list);
    assert.ok(await until(1000000, () => M.have(list) === 60) <= (60 * each) / kb * 1000 * 1.1 + 1000, `每秒 ${kb}KB、每张 ${each}KB：太慢`);
    assert.equal(asked.length, 60, `每秒 ${kb}KB、每张 ${each}KB：白下载了 ${asked.length - 60} 张`);
    assert.ok(most <= 8, `同时取了 ${most} 张`);
    assert.equal(M.version(), 1);
  }

  // —— 新加几首歌时，歌单里有些一直取不到的（死链接，或者整家很快报错）：探路的失败不能把「等三秒」反复清零 ——
  for (const [n, tag, ms] of [[5, 'a', 50], [5, 'a', 400], [200, 'dead', 800]]) {
    const bad = covers(n, tag).map((u) => u.replace('.jpg', '-gone.jpg'));
    const old = covers(1200);
    const M = open(cached(old));
    ok = (u) => !u.includes('-gone');
    delay = (u) => (u.includes('-gone') ? ms : 50);
    M.ensureTones([...old, ...bad, ...covers(3, 'a').map((u) => u.replace('.jpg', '-new.jpg'))]);
    old.slice(0, 100).forEach((u) => M.thumbOf(u, 20));
    assert.ok(await until(60000, () => M.version() === 1) <= 4500, `${n} 张取不到、${ms} 毫秒报错：迟迟不排`);
    await pass(100000);
    assert.equal(M.version(), 1);
  }

  // —— 好好的图床里有一张一直没回音：一分钟后算没取到，星云照排，进度走得完 ——
  {
    const list = covers(300);
    const M = open();
    delay = (u) => (u.endsWith('/299.jpg') ? Infinity : 50);
    M.ensureTones(list);
    await pass(75000);
    assert.deepEqual([M.version(), M.progress().done, M.progress().total], [1, 300, 300]);
  }

  // —— 上一份歌单欠着没排的几首，换了歌单就不算了 ——
  {
    const list = covers(300);
    const M = open(cached(covers(100, 'b')));
    ok = (u) => Number(u.match(/(\d+)\.jpg/)[1]) >= 10;
    M.ensureTones(list);
    await pass(8000);
    ok = () => true;
    await pass(40000);
    assert.deepEqual([M.have(list), M.version()], [300, 1]);
    ok = () => false;
    M.ensureTones([...covers(100, 'b'), 'https://b.test/x.jpg']);
    await pass(60000);
    assert.equal(M.version(), 1);
  }

  // —— 一张封面很多首歌：够不够「二十分之一」按歌数算 ——
  {
    const albums = [...covers(51), ...covers(49, 'late')];
    const list = albums.flatMap((u) => Array(10).fill(u));
    const M = open();
    let down = true;
    ok = (u) => !down || !u.includes('late');
    M.ensureTones(list);
    await pass(60000);
    assert.equal(M.version(), 1);
    down = false;
    await pass(65000);
    assert.deepEqual([M.have(albums), M.version()], [100, 2], '490 首补回来了，要排进去');
  }

  // —— 有一张头一次没取到、马上又补回来：和大家一起排，不为它再排一次 ——
  for (const at of [100, 299]) {
    const list = covers(300);
    const M = open();
    let once = true;
    ok = (u) => !(u.endsWith(`/${at}.jpg`) && once && !(once = false));
    M.ensureTones(list);
    await pass(60000);
    assert.deepEqual([M.have(list), M.version()], [300, 1], `第 ${at} 张`);
  }

  // —— 网很慢但一直有图回来、或者只卡了一下：取齐才排，只排一次 ——
  for (const slow of [6000, 400]) {
    const list = covers(400);
    const M = open();
    delay = () => (slow === 400 && Date.now() - 1e12 > 8000 && Date.now() - 1e12 < 13000 ? 5000 : slow);
    M.ensureTones(list);
    await pass(400000);
    assert.deepEqual([M.have(list), M.version()], [400, 1], `每张 ${slow} 毫秒`);
  }

  // —— 时断时续（通二十秒断五秒；断的时候马上报错，或者挂着等）：不能每断一次就排一次 ——
  for (const hang of [false, true]) {
    const list = covers(1254);
    const M = open();
    const up = () => (Date.now() - 1e12) % 25000 < 20000;
    ok = () => hang || up();
    delay = () => (up() ? 400 : 5400);
    if (!hang) delay = () => 400;
    M.ensureTones(list);
    await pass(200000);
    assert.equal(M.have(list), 1254);
    assert.ok(M.version() <= (hang ? 1 : 2), `排了 ${M.version()} 次`);
  }

  // —— 一直断断续续、每次只通一小会儿 ——
  {
    const list = covers(3000);
    const M = open();
    delay = () => 200;
    ok = () => (Date.now() - 1e12) % 17000 < 6000;
    M.ensureTones(list);
    await pass(300000);
    assert.ok(M.have(list) > 1000);
    assert.ok(M.version() <= 5, `五分钟里排了 ${M.version()} 次`);
  }

  // —— 新加的歌取得慢（一张八秒）：到了也要排到位 ——
  {
    const old = covers(1200);
    const M = open(cached(old));
    delay = () => 8000;
    M.ensureTones([...old, ...covers(3, 'new')]);
    await pass(20000);
    assert.equal(M.version(), 1);
  }

  // —— 系统说「网络恢复」说早了半秒：也只多等两秒，一次补齐、只排一次 ——
  {
    const list = covers(100);
    const M = open();
    delay = () => 1200;
    ok = () => false;
    M.ensureTones(list);
    await pass(100000);
    online();
    await pass(500);
    ok = () => Date.now() - 1e12 > 101500;
    assert.ok(await until(100000, () => M.have(list) === 100) <= 25000);
    await pass(60000);
    assert.equal(M.version(), 1);
  }

  // —— 没有小尺寸的图：图床是通的、小图取不到，就换原图 ——
  {
    const [url, other] = ['https://y.gtimg.cn/music/T002R300x300M000a.jpg', 'https://y.gtimg.cn/music/T002R300x300M000b.jpg'];
    const M = open();
    ok = (u) => !u.includes('R90x90M000a');
    M.ensureTones([url, other]);
    await pass(60000);
    assert.equal(M.have([url, other]), 2);
  }

  // —— 等了很久的，再要一次（重新导入同一份歌单）就马上取 ——
  {
    const list = covers(20);
    const M = open();
    ok = () => false;
    M.ensureTones(list);
    await pass(100000);
    ok = () => true;
    M.ensureTones([...list]);
    await pass(300);
    assert.deepEqual([M.have(list), M.version()], [20, 1]);
  }

  // —— 换歌单时旧歌单还在路上的：回来了颜色留着，但不为它们重排 ——
  {
    const [a, b] = [covers(8, 'old'), covers(20)];
    const M = open(cached(b));
    delay = () => 1500;
    M.ensureTones(a);
    await pass(500);
    M.ensureTones(b);
    await pass(10000);
    assert.deepEqual([M.have(a), M.version()], [2, 0], '还不知道通不通，先只有两张在路上');
  }

  // —— 断网时取到一半换歌单：旧歌单的不再问，网好了也不为它们重排 ——
  {
    const [a, b] = [covers(600, 'old'), covers(300)];
    const M = open(cached(b));
    ok = () => false;
    delay = () => 500;
    M.ensureTones(a);
    await pass(5000);
    M.ensureTones(b);
    await pass(1000);
    const before = asked.length;
    ok = () => true;
    online();
    await pass(100000);
    assert.deepEqual([asked.length, M.version()], [before, 0]);
    // 换回来接着取
    M.ensureTones(a);
    await pass(60000);
    assert.equal(M.have(a), 600);
  }

  // —— 上一份歌单等得很久了，换一份再抖一下：还是两秒后就补 ——
  {
    const [a, b] = [[...covers(3, 'dead'), ...covers(100, 'old')], covers(300)];
    const M = open();
    ok = (u) => !dead(u);
    M.ensureTones(a);
    await pass(100000);
    let down = true;
    ok = (u) => !dead(u) && !down;
    M.ensureTones(b);
    await pass(700);
    down = false;
    const v = M.version();
    assert.ok(await until(90000, () => M.version() > v) <= 6000);
    assert.equal(M.have(b), 300);
  }

  // —— 星云里的小封面：没取到先没有（画色块），网好了自己有；已经取到的不重取；换歌单就不管旧的 ——
  {
    const list = covers(200, 'thumb');
    const M = open();
    const draw = (l) => l.filter((u) => M.thumbOf(u, 20)).length;
    let drawn = 0;
    M.onThumbsReady(() => { drawn++; draw(list); });
    ok = (u) => u.endsWith('/7.jpg');
    draw(list);
    await pass(5000);
    assert.equal(draw(list), 1);
    const n = asked.length;
    for (let i = 0; i < 40; i++) {
      draw(list);
      await pass(50);
    }
    assert.equal(asked.length, n, '没取到的，每画一帧就要一次');
    ok = () => true;
    await pass(75000);
    drawn = 0;
    assert.equal(draw(list), 200);
    assert.equal(asked.filter((u) => u.endsWith('/7.jpg')).length, 1);
    await pass(100000);
    assert.equal(drawn, 0, '都有了就不再重画');

    const [a, b] = [covers(1000, 'old'), covers(200, 'now')];
    ok = () => false;
    draw(a);
    await pass(20000);
    M.keepThumbs(b);
    draw(b);
    await pass(20000);
    const before = asked.length;
    ok = () => true;
    online();
    await pass(3000);
    assert.deepEqual([draw(b), asked.length - before], [200, 200], '先取现在看着的，不取旧歌单的');
    draw(a); // 换回去还会再要
    await pass(12000);
    assert.equal(draw(a), 1000);
  }

  // —— 互相叫：别处等着的一张取到了，小图马上跟着取；小图取到了，别处等着的也马上取 ——
  {
    const list = covers(50);
    const big = 'https://img.test/big.jpg';
    let came = false;
    // 只有大图在等：网络恢复马上重取
    let M = open();
    ok = () => false;
    M.waitForCover(big, () => (came = true));
    await pass(40000);
    ok = () => true;
    online();
    await pass(200);
    assert.ok(came, '网络恢复，大图没有马上重取');

    // 两边都从第 28 秒起要隔一分钟才再试
    came = false;
    M = open();
    ok = () => false;
    M.ensureTones(list);
    M.waitForCover(big, () => (came = true));
    await pass(40000);
    ok = () => true;
    M.coverCame(big);
    await pass(1000);
    assert.deepEqual([came, M.have(list)], [true, 50], '大图先回来，小图马上跟着取');

    came = false;
    M = open();
    ok = () => false;
    M.ensureTones(list);
    await pass(5000);
    M.waitForCover(big, () => (came = true)); // 晚五秒开始等，自己的钟要到第 93 秒
    await pass(35000);
    ok = () => true;
    await pass(50000);
    assert.deepEqual([came, M.have(list)], [true, 50], '小图先回来，大图马上跟着取');
  }

  // —— 大图被反复催过以后，自己再试的间隔不能因此变长 ——
  {
    const M = open();
    let came = false;
    let down = true;
    delay = (u) => (dead(u) ? 50 : 200);
    ok = (u) => !down && !dead(u);
    M.ensureTones(covers(800));
    M.waitForCover('https://dead.test/big.jpg', () => (came = true));
    await pass(3000);
    down = false;
    await until(100000, () => M.progress().version);
    await pass(3000);
    ok = () => true;
    assert.ok(await until(100000, () => came) <= 20500);
  }

  // —— 大图占着探路的两个位子时要的小图：位子一空就轮到，不能一直排着没人叫 ——
  for (const how of ['取到了', '不要了']) {
    const list = covers(200);
    const M = open();
    let down = true;
    ok = () => !down;
    delay = () => (down ? 21000 : 50);
    const stops = covers(3, 'a').map((u) => M.waitForCover(u.replace('.jpg', '-big.jpg'), () => {}));
    await pass(10000);
    M.ensureTones(list);
    list.forEach((u) => M.thumbOf(u, 20));
    await pass(1000);
    assert.equal(asked.length, 2);
    down = false;
    if (how === '不要了') stops.forEach((stop) => stop());
    assert.ok(await until(100000, () => M.have(list) === 200) <= 65000, how);
    await pass(5000);
    assert.equal(list.filter((u) => M.thumbOf(u, 20)).length, 200, how);
  }

  // —— 一家以前通、后来不回话了（代理关了；或断网时马上报错、恢复后不回话）：也最多两张挂着，不拖累别家 ——
  {
    const [a, b] = [covers(200, 'dead'), covers(300)];
    const M = open();
    M.ensureTones(a.slice(0, 5));
    await pass(600000);
    ok = (u) => !dead(u);
    delay = (u) => (dead(u) ? 21000 : 50);
    mostDead = 0;
    M.ensureTones([...a, ...b]);
    a.forEach((u) => M.thumbOf(u, 20));
    assert.ok(await until(60000, () => M.version() === 2) <= 6500);
    await pass(100000);
    assert.ok(mostDead <= 2, `同时挂着 ${mostDead} 张`);

    const N = open();
    ok = () => false;
    for (const u of covers(30, 'dead')) N.waitForCover(u, () => {});
    N.ensureTones([...a, ...b]);
    await pass(100000);
    ok = (u) => !dead(u);
    delay = (u) => (dead(u) ? 21000 : 50);
    mostDead = 0; // 断网那会儿马上报错，不占位子，不算
    online();
    assert.ok(await until(60000, () => N.have(b) === 300) <= 3500);
    await pass(100000);
    assert.ok(mostDead <= 2, `恢复后同时挂着 ${mostDead} 张`);
  }

  // —— 大图等得久了，系统没说网络恢复：小图头一张取到，就该马上叫它们 ——
  {
    const M = open();
    let came = 0;
    ok = () => false;
    for (const u of covers(60, 'big.a')) M.waitForCover(u, () => came++);
    await pass(100000);
    ok = () => true;
    M.ensureTones(covers(50, 'big.a').map((u) => u.replace('.jpg', '-s.jpg')));
    assert.ok(await until(100000, () => came === 60) <= 1000);
  }

  // —— 屏幕上几十张大图都在一家连不上的图床上：重试时也最多两张挂着；那家通了一起回来 ——
  {
    const M = open();
    let down = true;
    let came = 0;
    ok = () => !down;
    delay = () => (down ? 21000 : 50);
    for (const u of covers(60, 'dead')) M.waitForCover(u, () => came++);
    M.ensureTones(covers(60, 'dead'));
    await pass(300000);
    assert.ok(mostDead <= 2, `同时挂着 ${mostDead} 张`);
    down = false;
    assert.ok(await until(100000, () => came === 60) <= 85000);
  }

  // —— 上千张一起回来时，连不上的只被多催一两次，不会越催越密 ——
  {
    const list = [...covers(1254), ...covers(100, 'dead')];
    const M = open();
    let down = true;
    ok = (u) => !down && !dead(u);
    M.ensureTones(list);
    M.waitForCover('https://dead.test/big.jpg', () => assert.fail('死链接不会好'));
    await pass(100000);
    down = false;
    online();
    const count = (big) => asked.filter((u) => dead(u) && u.endsWith('/big.jpg') === big).length;
    const before = [count(true), count(false)];
    await pass(60000);
    assert.equal(M.have(list), 1254);
    assert.ok(count(true) - before[0] <= 8, `大图一分钟里催了 ${count(true) - before[0]} 次`);
    assert.ok(count(false) - before[1] <= 40, `一百张连不上的小图一分钟里催了 ${count(false) - before[1]} 次`);
  }

  // —— 图床是通的、自己坏了的那些：小封面一张张回来时，不会每张都把它们再要一遍 ——
  {
    const bad = Array.from({ length: 100 }, (_, i) => `https://a.test/gone${i}.jpg`);
    const M = open();
    ok = (u) => !u.includes('/gone');
    M.ensureTones(bad);
    await pass(3000);
    const before = asked.length;
    covers(1000).forEach((u) => M.thumbOf(u, 20));
    await pass(20000);
    const again = asked.slice(before).filter((u) => u.includes('/gone')).length;
    assert.ok(again <= 500, `一百张坏的又要了 ${again} 次`);
  }

  // —— 星云小封面一张张回来时，取色那边连不上的不会跟着被反复催 ——
  for (const ms of [50, 1000]) {
    const M = open();
    let down = true;
    ok = (u) => !down && !dead(u);
    delay = (u) => (dead(u) ? ms : 50);
    M.ensureTones(covers(400, 'dead'));
    covers(1000, 'see').forEach((u) => M.thumbOf(u, 20));
    await pass(100000);
    down = false;
    online();
    const before = asked.filter(dead).length;
    await pass(15000);
    assert.ok(asked.filter(dead).length - before <= 40, `四百张连不上的又要了 ${asked.filter(dead).length - before} 次`);
  }

  // —— 穿行：一家连不上，别家的封面照样很快出图；连不上的最多两张挂着，通了自己补齐 ——
  /** 打开穿行：list 从近到远，都在画面里（改它就是换画面），每 50 毫秒画三帧。shown = 其中几张有图了 */
  const travel = (M, list) => {
    const tex = new M.CoverTextures(gl);
    let frame = 0;
    const shown = (some = list) => some.filter((u) => tex.layerOf(u, frame) >= 0).length;
    const draw = () => {
      for (let i = 0; i < 3; i++) {
        frame++;
        shown();
        tex.pump(frame);
      }
      timer = setTimeout(draw, 50);
    };
    let timer = setTimeout(draw, 50);
    return { shown, tex, stop: () => { clearTimeout(timer); tex.stop(); } };
  };
  /** 混在一起排：每三张里一张连不上的 */
  const mix = (bad, good) => good.flatMap((u, i) => (i % 2 ? [u] : [bad[i / 2], u]));
  for (const wait of [21000, Infinity]) {
    const [a, b] = [covers(40, 'dead'), covers(80)];
    const M = open();
    let down = true;
    ok = (u) => !down || !dead(u);
    delay = (u) => (down && dead(u) ? wait : 50);
    const T = travel(M, mix(a, b));
    assert.ok(await until(60000, () => T.shown(b) === 80) <= 2500, '别家的被拖慢了');
    await pass(100000);
    assert.ok(mostDead <= 2, `同时挂着 ${mostDead} 张`);
    assert.ok(most <= 14, `同时取了 ${most} 张`);
    down = false;
    const back = await until(120000, () => T.shown(a) === 40);
    assert.ok(back <= 65000, `通了以后 ${back} 毫秒才补齐`);
    T.stop();
  }

  // —— 本来通的那家突然不回话：也只耽误别家几秒 ——
  {
    const [a, b] = [covers(60, 'dead'), covers(60)];
    const M = open();
    const T = travel(M, a.slice(0, 5));
    await pass(1000);
    assert.equal(T.shown(), 5);
    T.stop();
    ok = (u) => !dead(u);
    delay = (u) => (dead(u) ? 21000 : 50);
    const U = travel(M, [...a.slice(5), ...b]); // 连不上的最近、最先取
    assert.ok(await until(60000, () => U.shown(b) === 60) <= 4500);
    U.stop();
  }

  // —— 图床慢但是通的，一大片封面没有（404）或者图是坏的：都是答了话，不能当成连不上只放两张 ——
  for (const list of [covers(60), covers(60, 'broken')]) {
    const M = open();
    delay = () => 3000;
    status = (u) => (u.includes('broken') ? 200 : 404);
    const T = travel(M, list);
    await pass(3500);
    most = 0;
    await pass(3000);
    assert.ok(most >= 10, `只同时取了 ${most} 张`);
    T.stop();
  }

  // —— 穿行取到了一张：别处等着这家的也马上取 ——
  {
    const M = open();
    let down = true;
    ok = () => !down;
    let came = false;
    M.waitForCover('https://a.test/hero.jpg', () => { came = true; });
    await pass(100000); // 下一次要等一分钟
    const list = covers(3);
    const T = travel(M, list);
    await pass(1000);
    down = false;
    list.push('https://a.test/new.jpg');
    assert.ok(await until(60000, () => came) <= 2500, '别处等着的没有跟着取');
    T.stop();
  }

  // —— 离开穿行时还有两张在路上：它们取到了，别处等着的也马上取 ——
  {
    const M = open();
    let down = true;
    ok = () => !down;
    let came = false;
    M.waitForCover('https://a.test/hero.jpg', () => { came = true; });
    await pass(100000);
    delay = () => 3000;
    const T = travel(M, covers(20));
    await pass(4000);
    T.stop();
    assert.equal(flying.size, 2);
    down = false;
    assert.ok(await until(60000, () => came) <= 8000, '离开以后取到的没有叫别处');
  }

  // —— 有一张是死链接：穿行一直取到新封面，也不能拿它反复去试 ——
  {
    const M = open();
    const gone = 'https://a.test/gone.jpg';
    ok = (u) => u !== gone;
    M.waitForCover(gone, () => {});
    const all = covers(120);
    const list = all.slice(0, 5);
    const T = travel(M, list);
    for (let i = 5; i < 120; i++) {
      await pass(1000);
      list.splice(0, 1, all[i]);
    }
    const n = asked.filter((u) => u === gone).length;
    assert.ok(n <= 8, `死链接两分钟试了 ${n} 次`);
    T.stop();
  }

  // —— 近处的先取；飞出画面的不再取；几家都通时合起来也不超过 12 张；离开后不占位子 ——
  {
    const M = open();
    delay = () => 200;
    const list = covers(100);
    const T = travel(M, list);
    await pass(2000);
    const n = T.shown();
    assert.ok(n >= 20 && n <= 80, `两秒出了 ${n} 张`);
    assert.ok(T.shown(list.slice(0, n)) >= n - 12, '近处的没有先取');
    const before = asked.length;
    const next = ['b', 'c', 'd'].flatMap((h) => covers(20, h));
    list.splice(0, 100, ...next);
    most = 0;
    assert.ok(await until(20000, () => T.shown() === 60) <= 2600, '还在取飞出画面的');
    assert.ok(asked.length - before <= 62, `又要了 ${asked.length - before} 张`);
    assert.ok(most <= 12, `同时取了 ${most} 张`);
    list.splice(0, 60, ...covers(100));
    assert.ok(await until(20000, () => T.shown() === 100) <= 4000, '飞回来的没有重新取');
    list.splice(0, 100, ...covers(30, 'e'));
    await pass(300);
    T.stop();
    await pass(1000);
    assert.equal(M.hostOf('https://e.test/1.jpg').road, 0, '离开后还占着位子');
  }

  // —— 网一直跟不上：刚露头的先取，才来得及看；等最久的快飞出去了，取到也白取 ——
  {
    const M = open();
    delay = () => 1500;
    const all = covers(400);
    const list = all.slice(0, 40);
    const T = travel(M, list);
    let sum = 0;
    for (let i = 40; i < 400; i++) {
      await pass(100);
      list.shift();
      list.push(all[i]);
      if (i >= 200) sum += T.shown() / 40;
    }
    assert.ok(sum / 200 >= 0.2, `画面里只有 ${Math.round(sum / 2)}% 有图`);
    T.stop();
  }

  // —— 先让每张都有图，再换清楚的；认不出的平台只有一张，那就是它的头一张，不能当成换清楚的排到最后 ——
  {
    const M = open();
    delay = () => 500;
    const qq = Array.from({ length: 60 }, (_, i) => `https://y.gtimg.cn/music/photo_new/T002R500x500M000${String(i).padStart(14, '0')}.jpg`);
    const T = travel(M, qq);
    const took = await until(20000, () => T.shown() === 60);
    assert.ok(took <= 5000, `${took} 毫秒才都有图`);
    T.stop();
    const N = open();
    delay = () => 500;
    const one = covers(4);
    const U = travel(N, [...one, ...qq]);
    await pass(50);
    const late = await until(20000, () => U.shown(one) === 4);
    assert.ok(late <= 2500, `认不出的 ${late} 毫秒才出图`);
    U.stop();
  }

  // —— 主角封面后来才出现：不用等前面排着的 ——
  {
    const M = open();
    delay = () => 300;
    const list = covers(200);
    const T = travel(M, list);
    await pass(1500);
    const hero = 'https://a.test/hero.jpg';
    list.unshift(hero);
    assert.ok(await until(20000, () => T.shown([hero]) === 1) <= 1200, '主角封面排到后面去了');
    assert.ok(T.shown() < 150);
    T.stop();
  }

  // —— 穿行初版也一样；探路的两个位子让给别处用过以后，一空就轮到 ——
  {
    const [a, b] = [covers(30, 'dead'), covers(60)];
    const M = open();
    let down = true;
    ok = (u) => !down || !dead(u);
    delay = (u) => (down && dead(u) ? 21000 : 50);
    const waits = covers(2, 'dead').map((u) => M.waitForCover(u.replace('.jpg', 'x.jpg'), () => {}));
    await pass(2500);
    const list = mix(a, b);
    list.forEach((u) => M.bigCover(u, 1));
    assert.ok(await until(60000, () => b.every((u) => M.bigCover(u, 1))) <= 2500);
    down = false;
    waits.forEach((stop) => stop());
    await until(60000, () => a.every((u) => M.bigCover(u, 1)));
    assert.equal(a.filter((u) => M.bigCover(u, 1)).length, 30, '位子空了没有接着取');

    const N = open();
    ok = () => false;
    delay = () => 21000;
    a.forEach((u) => N.bigCover(u, 1));
    await pass(60000);
    assert.ok(mostDead <= 2, `初版同时挂着 ${mostDead} 张`);

    const K = open();
    delay = () => Infinity;
    a.forEach((u) => K.bigCover(u, 1));
    await pass(50000);
    ok = () => true;
    delay = () => 50;
    assert.ok(await until(100000, () => a.slice(2).every((u) => K.bigCover(u, 1))) <= 12000, '初版一直没回音不放弃');
  }

  console.log('封面小图回归通过：断网打开、网络恢复、抖一下、连不上的图床、换歌单、旧存档、星云小封面、互相叫、穿行');
} finally {
  mock.timers.reset();
  fs.rmSync(temp, { recursive: true, force: true });
}
