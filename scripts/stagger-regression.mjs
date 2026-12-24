// 封面怎么摆：错落（lib/space/stagger.ts，舞台实验室开关，默认均匀）。离线，不开浏览器。
// 盯四件事：谁也不压谁、门面有规矩（不是随便放大）、每首歌还在原来那一带、正在放的那张长大和缩回都干净。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrae-stagger-'));
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.window = globalThis;
globalThis.document = { createElement: () => ({ getContext: () => null }), documentElement: { dataset: {} } };

/** 固定的伪随机：每次跑的是同一份歌单 */
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const SIZES = [0, 1, 2, 3, 5, 10, 25, 43, 63, 64, 65, 90, 161, 300, 700];
const MODES = ['chroma', 'cluster', 'random'];
/** 合成歌单：两三成歌和别的歌同一张专辑封面，歌手有多有少，封面从近黑到很艳都有，个别没有封面 */
const tones = {};
const lists = new Map(SIZES.map((n) => {
  const r = rng(n * 7 + 1);
  return [n, Array.from({ length: n }, (_, i) => {
    const album = r() < 0.28 && i > 0 ? Math.floor(r() * i) : i;
    const cover = r() < 0.03 ? undefined : `https://img.test/${n}/${album}.jpg`;
    const c = r() < 0.4 ? r() * 0.03 : r() * 0.2;
    const h = r() * Math.PI * 2;
    if (cover) tones[cover] ??= [0.12 + r() * 0.75, c * Math.cos(h), c * Math.sin(h)];
    return { id: i, title: `歌 ${i}`, artist: `歌手 ${Math.floor(r() ** 2 * n * 0.4)}`, album: `专辑 ${album}`, style: '', hue1: 0, hue2: 0, audio: '', cover };
  })];
}));
store.set('music-nebula.cover-tones.v1', JSON.stringify(tones));

try {
  const out = path.join(temp, 'stagger.cjs');
  buildSync({
    stdin: { contents: `export * from './space/world'; export * from './space/stagger'; export * from './space/lab'; export { snapCard } from './space/crisp'; export { captionK } from './space/active'; export { lensDelta, project, sized } from './space/lens';`, resolveDir: 'src/lib', loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error', define: { 'import.meta.env': '{}' }, nodePaths: ['node_modules'],
  });
  const fresh = () => {
    delete require.cache[out];
    return require(out);
  };

  // —— 默认均匀：没存过设置、存着旧设置、存了看不懂的值，都不会自己打开 ——
  const KEY = 'music-nebula.stage-space.v3';
  assert.equal(fresh().getSpaceLab().spread, 'even');
  for (const v of [{ layout: 'cluster' }, { spread: 1 }, { spread: 'deep' }]) {
    store.set(KEY, JSON.stringify(v));
    assert.equal(fresh().getSpaceLab().spread, 'even', JSON.stringify(v));
  }
  store.delete(KEY);
  const M = fresh();
  assert.equal(M.stageLens(), M.getSpaceLab().lens, '均匀时透镜强度原样');
  M.setSpaceLab({ spread: 'stagger' });
  assert.equal(fresh().getSpaceLab().spread, 'stagger', '打开以后记得住');
  store.delete(KEY);

  const build = (mode, songs) => (mode === 'cluster' ? M.buildCluster(songs) : mode === 'random' ? M.buildRandom(songs) : M.buildChroma(songs));
  /** 封面连同下面的歌名是 172 × 218，按倍率放大；返回相叠最深的一对叠了多少（世界坐标） */
  const deepest = (w, only) => {
    const T = w.period;
    let worst = 0;
    for (let i = 0; i < w.px.length; i++) {
      if (only && !only(i)) continue;
      for (let j = only ? 0 : i + 1; j < w.px.length; j++) {
        if (j === i) continue;
        const m = w.mag[i] + w.mag[j];
        const o = Math.min(86 * m - Math.abs(M.wrapDelta(w.px[i] - w.px[j], T)), 109 * m - Math.abs(M.wrapDelta(w.py[i] - w.py[j], T)));
        if (o > worst) worst = o;
      }
    }
    return worst;
  };
  const near = (a, b) => Math.abs(a - b) < 1e-3;

  let slowest = 0;
  let switches = 0;
  for (const [n, songs] of lists) {
    for (const mode of MODES) {
      const name = `${mode} ${n} 首`;
      const even = build(mode, songs);
      assert.equal(even.mag, undefined, '第一层排出来的没有倍率');
      const px0 = even.px.slice();
      const t0 = performance.now();
      const w = M.stagger(even, songs);
      slowest = Math.max(slowest, performance.now() - t0);
      assert.deepEqual(even.px, px0, `${name}：不改第一层的结果，切回均匀就是原样`);
      assert.equal(w.px.length, n);
      assert.ok([...w.px, ...w.py].every((v) => v >= 0 && v < w.period), `${name}：都落在画布里`);
      if (!n) continue;

      // 谁也不压谁
      assert.ok(deepest(w) <= 0.5, `${name}：有封面相叠 ${deepest(w).toFixed(1)}`);

      // 门面：只有两种大小；按歌手 = 收了三首以上的歌手一人一张；其余 = 大约八首一张，且不挤在一起
      const fronts = [...w.mag.keys()].filter((i) => near(w.mag[i], M.FRONT));
      assert.ok([...w.mag].every((v) => near(v, M.FRONT) || near(v, M.BASE)), `${name}：只有门面和其余两种大小`);
      if (mode === 'cluster' && w.clusters.length) {
        for (const c of w.clusters) assert.equal(c.ids.filter((i) => fronts.includes(i)).length, c.ids.length >= 3 ? 1 : 0, `${name}：每位歌手一张门面`);
      } else if (mode !== 'cluster') {
        assert.ok(fronts.length >= (songs.some((t) => t.cover) ? 1 : 0) && fronts.length <= Math.ceil(n / 4) + 1, `${name}：门面 ${fronts.length} 张`);
        assert.ok(fronts.every((i) => songs[i].cover), `${name}：没有封面的不当门面`);
        if (n >= 64) assert.ok(fronts.length >= n / 20, `${name}：门面太少，${fronts.length} 张`);
      }

      if (n >= 64) {
        // 换数量：一屏能看到的张数不能比均匀少太多（画布越小，同样的镜头装得越多）
        assert.equal(w.home, undefined);
        // 位置还算数：在画布里的相对位置，中位数挪动不超过画布的一成
        const moved = songs.map((_, i) => Math.hypot(M.wrapDelta(w.px[i] / w.period - even.px[i] / even.period, 1), M.wrapDelta(w.py[i] / w.period - even.py[i] / even.period, 1))).sort((a, b) => a - b);
        assert.ok(moved[n >> 1] < 0.1, `${name}：中位数挪了画布的 ${(moved[n >> 1] * 100).toFixed(1)}%`);
      } else {
        // 歌少：聚成一小片，不撒满。十首以内一定整片放得进一屏；放得下的，每张封面都要看得见，左右留白也差不多
        // （再多就不硬塞了：缩到半倍还装不下，封面会小得认不出，改成对着正在放的那首）
        assert.ok(w.home, `${name}：聚成一小片`);
        const [vw, vh] = [1696, 1065];
        const lens = 0.8 * 0.56;
        const at = M.aim(w, 0, 0.62, vw, vh, lens);
        const cam = { x: at.x - vw / (2 * at.zoom), y: at.y - vh / (2 * at.zoom), zoom: at.zoom, vw, vh };
        const d = M.lensDelta(lens, at.zoom);
        const xs = songs.map((_, i) => {
          const p = M.sized(M.project(w.px[i], w.py[i], cam, d, {}, w.period), d, w.mag[i]);
          return { l: p.sx - 86 * p.s, r: p.sx + 86 * p.s, t: p.sy - 109 * p.s, b: p.sy + 63 * p.s };
        });
        if (n <= 10) assert.ok(at.zoom > 0.505, `${name}：装得进一屏，缩放 ${at.zoom}`);
        if (at.zoom > 0.505) {
          const box = { l: Math.min(...xs.map((c) => c.l)), r: Math.max(...xs.map((c) => c.r)), t: Math.min(...xs.map((c) => c.t)), b: Math.max(...xs.map((c) => c.b)) };
          assert.ok(box.l > 0 && box.r < vw && box.t > 0 && box.b < vh - 60, `${name}：整片在画面里 ${JSON.stringify(box)}`);
          assert.ok(Math.abs(box.l - (vw - box.r)) < 180, `${name}：左右不能一边挤一边空 ${JSON.stringify(box)}`);
        }
      }

      // 正在放的那张：长到门面大小，周围让开，还是谁也不压谁；换歌、停掉以后一张不差地回到原位
      const base = { x: w.px.slice(), y: w.py.slice(), m: w.mag.slice(), l: JSON.stringify(w.clusters.map((c) => c.label)) };
      const spot = new M.Spotlight(w);
      const picks = [...new Set([0, 1, 2, 3, 4].map((k) => Math.floor((k * n) / 5)))];
      for (const id of picks) {
        assert.equal(spot.step(id, 0, true), false, '直接到位，不需要再来一帧');
        switches++;
        assert.ok(near(w.mag[id], M.FRONT), `${name}：正在放的 ${id} 长到门面大小`);
        assert.ok(near(w.px[id], base.x[id]) && near(w.py[id], base.y[id]), '它自己不挪窝');
        const o = deepest(w, (i) => i === id || w.px[i] !== base.x[i] || w.py[i] !== base.y[i]);
        assert.ok(o <= 1, `${name}：给 ${id} 让位后相叠 ${o.toFixed(1)}`);
      }
      spot.step(-1, 0, true);
      assert.deepEqual([w.px, w.py, w.mag], [base.x, base.y, base.m], `${name}：没有正在放的歌就回到原样`);
      assert.equal(JSON.stringify(w.clusters.map((c) => c.label)), base.l, `${name}：歌手名也回到原位`);
    }
  }
  assert.ok(slowest < 1500, `排一次最慢 ${slowest.toFixed(0)}ms`);

  // —— 换歌是过渡，不是跳变；途中再换也接得上 ——
  {
    const songs = lists.get(161);
    const w = M.stagger(build('chroma', songs), songs);
    const [a, b] = [...w.mag.keys()].filter((i) => near(w.mag[i], M.BASE));
    const spot = new M.Spotlight(w);
    const clock = mock.method(performance, 'now', () => 0); // 腾位置按时间分帧算：时钟不走 = 当帧就算完
    spot.step(a, 0, false);
    assert.ok(near(w.mag[a], M.FRONT), '刚打开时直接到位');
    assert.equal(spot.step(b, 1000, false), true);
    assert.equal(spot.step(b, 1450, false), true);
    assert.ok(w.mag[a] > M.BASE && w.mag[a] < M.FRONT && w.mag[b] > M.BASE && w.mag[b] < M.FRONT, '一半的时候一个在缩、一个在长');
    const half = w.mag[a];
    spot.step(a, 1451, false);
    assert.ok(Math.abs(w.mag[a] - half) < 0.02, '途中换回去，从现在的大小接着长');
    assert.equal(spot.step(a, 3000, false), false);
    assert.ok(near(w.mag[a], M.FRONT) && near(w.mag[b], M.BASE));
    clock.mock.restore();
  }

  // —— 腾位置分几帧算：歌多时不在换歌那一帧里一口气算完，算完之前谁也不动，结果和一次算完一样 ——
  {
    const songs = lists.get(700);
    const make = () => M.stagger(build('chroma', songs), songs);
    const base = make();
    const ids = [...base.mag.keys()].filter((i) => near(base.mag[i], M.BASE)).slice(0, 12);
    let ms = 0, longest = 0;
    const clock = mock.method(performance, 'now', () => ms++); // 每看一次表过 1 毫秒
    for (const id of ids) {
      const once = make();
      new M.Spotlight(once).step(id, 0, true);
      const w = make();
      const spot = new M.Spotlight(w);
      spot.step(-1, 0, false);
      let frames = 0;
      while (spot.step(id, frames * 4, false) && w.mag[id] === base.mag[id] && frames < 200) {
        assert.deepEqual([w.px, w.py], [base.px, base.py], '没算完谁也不动');
        frames++;
      }
      longest = Math.max(longest, frames);
      assert.equal(spot.step(id, 100_000, false), false);
      assert.deepEqual([w.px, w.py, w.mag], [once.px, once.py, once.mag], `给 ${id} 腾的位置和一次算完一样`);
    }
    // 舞台被穿行盖着时：算完就到位，不再为没人看的动画每帧重画
    const [id] = ids;
    const once = make();
    new M.Spotlight(once).step(id, 0, true);
    const w = make();
    const spot = new M.Spotlight(w);
    spot.step(-1, 0, false);
    let frames = 0;
    while (spot.step(id, 0, false, true) && frames < 30) frames++;
    assert.ok(frames < 30, `盖着时又画了 ${frames} 帧`);
    assert.deepEqual([w.px, w.py, w.mag], [once.px, once.py, once.mag]);
    clock.mock.restore();
    assert.ok(longest >= 3, `最难的那首也只用了 ${longest} 帧，说明又挤进一帧里算了`);
  }

  // —— 同一份歌单每次排出来都一样（按颜色 / 按歌手）——
  for (const mode of ['chroma', 'cluster']) {
    const songs = lists.get(161);
    assert.deepEqual(M.stagger(build(mode, songs), songs).px, M.stagger(build(mode, songs), songs).px, mode);
  }

  // —— 停稳后对齐整像素：最多挪半个像素；歌名在屏幕上不小于 12.5px、不大于 15px ——
  for (const dpr of [1, 1.25, 1.5]) {
    for (const s of [0.5, 0.913, 1.37, 1.86]) {
      const p = M.snapCard(101.3, 57.8, s, 218, dpr);
      const left = (p.x + 86 * (1 - p.s)) * dpr;
      const width = 172 * p.s * dpr;
      assert.ok(Math.abs(left - Math.round(left)) < 1e-6 && Math.abs(width - Math.round(width)) < 1e-6);
      assert.ok(Math.abs(width - 172 * s * dpr) <= 0.5 + 1e-6);
    }
  }
  for (const mag of [M.BASE, M.FRONT]) for (const s of [0.4, 0.8, 1.5, 3]) {
    const px = 13 * s * M.captionK(s, mag);
    assert.ok(px >= 12.499 && px <= 15.001, `歌名 ${px}`);
  }

  console.log(`错落排布回归通过：${SIZES.length} 种歌单大小 × ${MODES.length} 种排法，换了 ${switches} 次主角，排一次最慢 ${slowest.toFixed(0)}ms`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
