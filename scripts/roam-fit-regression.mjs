// 漫游歌词的三句各斜各的，字号调大、句子一长，一头会搭到另一句上（src/lib/listen/tiltClear.ts 管让开多少）。离线，不开浏览器。
// 起因：qa.cjs 的 z1Geometry 偶尔报红，一直当成误报；按转过的四个角量，最大字号 88px 时少数几组站位确实压住了。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrae-roam-fit-'));
try {
  buildSync({ entryPoints: ['src/lib/listen/tiltClear.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(temp, 'fit.cjs'), logLevel: 'error' });
  const { tiltClear } = require(path.join(temp, 'fit.cjs'));

  let seed = 466;
  const rnd = (a, b) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return a + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (b - a);
  };
  const quad = (o) => {
    const c = Math.cos(o.a);
    const s = Math.sin(o.a);
    return [[-o.w, -o.h], [o.w, -o.h], [o.w, o.h], [-o.w, o.h]].map(([x, y]) => [o.x + x * c - y * s, o.y + x * s + y * c]);
  };
  /** 两个转过的方块隔多远（分离轴；负数 = 压进去多少） */
  const apart = (A, B) => {
    let best = -Infinity;
    for (const P of [A, B]) {
      for (let i = 0; i < 4; i++) {
        const [ax, ay] = P[i];
        const [bx, by] = P[(i + 1) % 4];
        const l = Math.hypot(by - ay, ax - bx) || 1;
        const on = (Q) => Q.map(([x, y]) => (x * (by - ay) + y * (ax - bx)) / l);
        const a = on(A);
        const b = on(B);
        best = Math.max(best, Math.min(...b) - Math.max(...a), Math.min(...a) - Math.max(...b));
      }
    }
    return best;
  };
  const deg = (d) => (d * Math.PI) / 180;

  let n = 0;
  let saved = 0;
  const slack = [];
  while (n < 6000) {
    // 当前句斜 0–3°、候句 5–12°；字高、句长从 36px 一行到 88px 两行
    const inner = { x: rnd(700, 900), y: 450, w: rnd(60, 670), h: rnd(24, 140), a: deg(rnd(-3, 3)) };
    const outer = { x: rnd(300, 1300), y: 0, w: rnd(40, 460), h: rnd(12, 64), a: deg(rnd(5, 12) * (rnd(0, 1) < 0.5 ? -1 : 1)) };
    const sg = rnd(0, 1) < 0.5 ? -1 : 1;
    const room = 13;
    const y = tiltClear(inner, outer, sg, room);
    if (y === null) {
      // 左右错开了：摆到同一高度也碰不到
      assert.ok(apart(quad(inner), quad({ ...outer, y: 450 })) >= -1e-6, '说碰不到，其实会压住');
      continue;
    }
    n++;
    const gap = apart(quad(inner), quad({ ...outer, y }));
    assert.ok(gap >= room * 0.95, `让开以后还是太近：隔 ${gap.toFixed(1)}px`);
    // 只按行高算（原来的做法）会不会压住
    if (apart(quad(inner), quad({ ...outer, y: inner.y + sg * (inner.h + outer.h) })) < -1) saved++;
    // 不多推：往回挪 room 再多 3px 就该碰上了
    slack.push(apart(quad(inner), quad({ ...outer, y: y - sg * (room + 3) })) < 0 ? 1 : 0);
  }
  const tight = slack.reduce((a, b) => a + b, 0) / n;
  assert.ok(tight > 0.97, `推得太远：只有 ${(tight * 100).toFixed(1)}% 是刚好让开`);
  assert.ok(saved > n * 0.5, '样本太松，没有考到斜着压住的情形');
  console.log(`漫游歌词让位回归通过（${n} 组；只按行高算会压住的 ${((saved / n) * 100).toFixed(0)}%，刚好让开的 ${(tight * 100).toFixed(1)}%）`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
