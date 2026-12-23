// 候选画面（舞台实验室开关，默认关）：深空星云的排布、正在放的那张长大、薄玻璃的色调曲线。离线，不开浏览器。
// 看不中要撤掉时，这个文件连同 lib/space/{deep,deepWorld,deepListen,focusBubble,mist}.ts、lib/glass/thin.ts 一起删。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrae-looks-'));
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
/** 合成歌单：两三成歌和别的歌同一张专辑封面，歌手有多有少，封面从近黑到很艳都有 */
function playlist(n) {
  const r = rng(n * 7 + 1);
  const tones = {};
  const songs = Array.from({ length: n }, (_, i) => {
    const album = r() < 0.28 && i > 0 ? Math.floor(r() * i) : i;
    const cover = `https://img.test/${album}.jpg`;
    const c = r() < 0.4 ? r() * 0.03 : r() * 0.2;
    const h = r() * Math.PI * 2;
    tones[cover] ??= [0.12 + r() * 0.75, c * Math.cos(h), c * Math.sin(h)];
    return { id: i, title: `歌 ${i}`, artist: `歌手 ${Math.floor(r() ** 2 * n * 0.4)}`, album: `专辑 ${album}`, style: '', hue1: 0, hue2: 0, audio: '', cover };
  });
  store.set('music-nebula.cover-tones.v1', JSON.stringify(tones));
  return songs;
}

try {
  const out = path.join(temp, 'looks.cjs');
  const bundle = () => {
    delete require.cache[out];
    return require(out);
  };
  buildSync({
    stdin: {
      contents: `export * from './space/deepWorld'; export * from './space/deep'; export { FocusBubble } from './space/focusBubble'; export { BAR_ROOM, snapCard, starSink, thinOut } from './space/deepListen'; export { getSpaceLab } from './space/lab'; export { toneTable } from './glass/thin'; export { effectiveTierParams, glassThemeCssVars } from './glass/materials';`,
      resolveDir: 'src/lib',
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error', define: { 'import.meta.env': '{}' }, nodePaths: ['node_modules'],
  });

  // —— 两个候选默认都关：没存过设置、存着旧设置，都不会自己打开 ——
  assert.deepEqual([bundle().getSpaceLab().deep, bundle().getSpaceLab().thinGlass], [false, false]);
  store.set('music-nebula.stage-space.v3', JSON.stringify({ layout: 'cluster', deep: 1, thinGlass: 'yes' }));
  assert.deepEqual([bundle().getSpaceLab().deep, bundle().getSpaceLab().thinGlass], [false, false]);
  store.delete('music-nebula.stage-space.v3');

  const HALF = 86; // 封面半边
  const wrap = (v, T) => v - T * Math.round(v / T);
  /** 每两张封面（连同下面的标题）隔多远，取最近的一对 */
  const nearest = (M, w, ids) => {
    const T = w.period;
    const C = Math.max(1, Math.floor(T / 420));
    const at = (v) => Math.min(C - 1, Math.floor((((v % T) + T) % T) / T * C));
    const cells = new Map();
    for (const i of ids) {
      const k = at(w.px[i]) + at(w.py[i]) * C;
      cells.set(k, [...(cells.get(k) ?? []), i]);
    }
    let min = Infinity;
    for (const i of ids) {
      const seen = new Set();
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const k = ((at(w.px[i]) + a + C) % C) + ((at(w.py[i]) + b + C) % C) * C;
        if (seen.has(k)) continue;
        seen.add(k);
        for (const j of cells.get(k) ?? []) {
          if (j <= i) continue;
          const side = HALF * (w.mag[i] + w.mag[j]);
          const dy = wrap(w.py[j] - w.py[i], T);
          min = Math.min(min, Math.max(Math.abs(wrap(w.px[j] - w.px[i], T)) - side, Math.abs(dy) - side - M.captionOf(w.mag[dy >= 0 ? i : j])));
        }
      }
    }
    return min;
  };

  let worst = Infinity;
  let grown = Infinity;
  for (const n of [1, 2, 3, 10, 43, 99, 100, 300, 1500]) {
    const songs = playlist(n);
    const M = bundle(); // 色调缓存是模块加载时读的，换一份歌单重新加载
    for (const mode of ['chroma', 'cluster', 'random']) {
      const what = `${mode} ${n} 首`;
      const w = M.buildDeep(mode, songs);
      const all = songs.map((_, i) => i);
      assert.ok(w.mag.length === n && w.px.every(Number.isFinite) && w.py.every(Number.isFinite), `${what}：有歌没排上`);
      const gap = nearest(M, w, all);
      assert.ok(gap >= 30, `${what}：封面挨得太近，隔 ${gap.toFixed(1)}`);
      worst = Math.min(worst, gap);
      // 同一张封面只有一张坐大位置，其余退成小的
      const big = new Map();
      songs.forEach((s, i) => w.mag[i] > 0.9 && big.set(s.cover, (big.get(s.cover) ?? 0) + 1));
      assert.ok([...big.values()].every((v) => v === 1), `${what}：同一张封面占了几个大位置`);
      assert.ok(all.some((i) => w.mag[i] > 1.2), `${what}：一张大封面都没有`);
      assert.ok(w.home && Number.isFinite(w.home.x), `${what}：没有落点`);
      // 正在放的长大、周围让开，谁也不压谁；停了以后每一张都回到原位
      const px = w.px.slice();
      const py = w.py.slice();
      const mag = w.mag.slice();
      const b = new M.FocusBubble(w);
      for (let q = 0; q < Math.min(n, 40); q++) {
        const id = Math.floor((q * n) / Math.min(n, 40));
        b.step(id, 0, true);
        const near = all.filter((i) => Math.hypot(wrap(w.px[i] - w.px[id], w.period), wrap(w.py[i] - w.py[id], w.period)) < 1400);
        const g = nearest(M, w, near);
        assert.ok(g > 0, `${what}：第 ${id} 首长大以后压到了别的封面（${g.toFixed(1)}）`);
        assert.ok(w.mag[id] >= mag[id] - 1e-6 && w.mag[id] > 1.4, `${what}：正在放的没长大`);
        grown = Math.min(grown, g);
        b.step(-1, 0, true);
      }
      const off = Math.max(...all.map((i) => Math.abs(w.px[i] - px[i]) + Math.abs(w.py[i] - py[i]) + Math.abs(w.mag[i] - mag[i])));
      assert.ok(off < 1e-3, `${what}：停下后没回原位（${off}）`);
    }
  }

  const M = bundle();
  // —— 深空·聆听时让位 ——
  {
    const r = rng(9);
    // 散开：挤到外圈以后，还看得清的两张不叠在一起；正在放的那张从不淡掉
    for (let round = 0; round < 60; round++) {
      const boxes = Array.from({ length: 60 }, (_, id) => ({ id, x: r() * 1600, y: r() * 900, s: 0.3 + r() * 0.9, exempt: id === 7 }));
      const left = new Float32Array(60);
      M.thinOut(boxes, 60, left);
      assert.equal(left[7], 1, '正在放的那张淡掉了');
      const clear = boxes.filter((b) => left[b.id] > 0.75);
      for (const a of clear) for (const b of clear) {
        if (a.id >= b.id) continue;
        const over = HALF * (a.s + b.s) - Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
        assert.ok(over < 1, `散开以后两张看得清的封面叠了 ${over.toFixed(1)}px`);
      }
    }
    // 散开：正在放的那张推到底也停在播放条上面，推的过程一路往下、不回头
    for (let round = 0; round < 200; round++) {
      const vh = 700 + r() * 700;
      const half = 20 + r() * 60;
      const y0 = r() * (vh - M.BAR_ROOM - half);
      const full = y0 + r() * vh * 0.6;
      let last = y0;
      for (let k = 0; k <= 10; k++) {
        const y = M.starSink(y0, y0 + ((full - y0) * k) / 10, full, half, vh);
        assert.ok(y >= last - 1e-6 && y + half <= vh - M.BAR_ROOM + 1e-6, `正在放的封面伸进了播放条（${(y + half - vh + M.BAR_ROOM).toFixed(1)}px）`);
        last = y;
      }
    }
    // 停稳：四边落在屏幕的整像素上，最多挪半个多一点；系统缩放 125%、150% 也一样
    for (const dpr of [1, 1.25, 1.5, 2]) for (let round = 0; round < 200; round++) {
      const [x, y, k] = [r() * 1600, r() * 900, 0.4 + r() * 1.4];
      const at = M.snapCard(x, y, k, dpr);
      const edges = [at.x + HALF * (1 - at.s), at.y + HALF * (1 - at.s), 2 * HALF * at.s].map((v) => v * dpr);
      assert.ok(edges.every((v) => Math.abs(v - Math.round(v)) < 1e-6), `系统缩放 ${dpr}：没对上整像素 ${edges}`);
      assert.ok(Math.hypot(at.x - x, at.y - y) * dpr < 1.1 && Math.abs(at.s - k) * 2 * HALF * dpr <= 0.5 + 1e-6, `系统缩放 ${dpr}：挪得太多`);
    }
  }

  // —— 薄玻璃：身后全白时，全站最淡的正文（白字 58%）还有 4.5:1；身后全黑时不发灰；中间只升不降 ——
  const table = M.toneTable({ floor: 0.016, cap: 0.21, k: 2.7 }).split(' ').map(Number);
  assert.ok(table.every((v, i) => i === 0 || v > table[i - 1]), '曲线不是一路往上');
  const src = fs.readFileSync('src/lib/glass/thin.ts', 'utf8');
  const [, floor, cap] = src.match(/const BODY: Tone = \{ floor: ([\d.]+), cap: ([\d.]+)/).map(Number);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const ratio = (0.05 + lin(0.58 + 0.42 * cap)) / (0.05 + lin(cap));
  assert.ok(ratio >= 4.5, `身后全白时淡字只有 ${ratio.toFixed(2)}:1`);
  assert.ok(floor <= 0.02, '身后全黑时发灰');
  // 关着时参数和以前一样，不多写变量
  for (const theme of ['liquid', 'frost']) {
    assert.deepEqual(Object.keys(M.glassThemeCssVars(theme, 0)).filter((k) => k.startsWith('--thin')), []);
    for (const tier of ['g1', 'g2', 'g3']) assert.equal(M.effectiveTierParams(theme, tier, 0, true).tint, 0);
    // 性能降档是为了省，面板的模糊不能越降越重
    for (const level of [1, 2, 3, 4]) assert.deepEqual(M.effectiveTierParams(theme, 'g3', level, true), M.effectiveTierParams(theme, 'g3', 0, true));
  }

  console.log(`候选画面回归通过（深空 9 种歌数 × 3 种排法，最近隔 ${worst.toFixed(1)}，正在放的长大后最近隔 ${grown.toFixed(1)}；薄玻璃最坏 ${ratio.toFixed(2)}:1）`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
