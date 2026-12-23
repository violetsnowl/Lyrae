// 穿行·长句拆成错落两行（src/components/travel/pathText.ts）：两行之间不压字、一路等距、字距不变。离线，不开浏览器。
// 起因（1.0 审查）：第二行原来自己另弯一条，只在第一行中点处量行距，常见句长里六成的组合有字压着字。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrae-travel-path-'));
try {
  buildSync({ entryPoints: ['src/components/travel/pathText.ts', 'src/components/travel/choreo.ts'], bundle: true, platform: 'node', format: 'cjs', outdir: temp, outExtension: { '.js': '.cjs' }, logLevel: 'error' });
  const M = require(path.join(temp, 'pathText.cjs'));
  const { constellationCuts } = require(path.join(temp, 'choreo.cjs'));

  const FS = 70;
  const KINDS = ['ramp', 'wave', 'swoop', 'corner', 'arc'];
  /** 两行各多宽（em）：一样长、上长下短、上短下长、都很长 */
  const WIDTHS = [[9, 9], [12, 6], [6, 12], [16, 14], [22, 20]];
  /** 转正进度 → 那时镜头离句子多远（开唱前两秒多在远处，唱的时候 1250 → 1000） */
  const STAGES = [[0, 2100], [0, 3200], [0.25, 1900], [0.5, 1700], [0.75, 1500], [1, 1250], [1, 1000]];

  const line = (wA, wB, adv) => {
    const units = [];
    const fill = (from, w) => {
      let x = from;
      while (x < from + w - 1e-6) {
        units.push({ left: x, w: adv, u: null });
        x += adv;
      }
      return x;
    };
    const end = fill(0, wA);
    const split = units.length;
    const width = fill(end + 0.28, wB);
    return { g: { units, width, tr: null, trWidth: 0 }, split };
  };
  /** 一个字在画面上的四个角（按那时的镜头投影） */
  const quad = (sg, s, adv, up, down, dist) => {
    const { p, t, d } = M.segAt(sg, s);
    const h = (adv / 2) * FS * 0.86;
    return [[-h, -up * FS], [h, -up * FS], [h, down * FS], [-h, down * FS]].map(([a, b]) => {
      const k = 1000 / Math.max(40, dist + p[2] + t[2] * a + d[2] * b);
      return [(p[0] + t[0] * a + d[0] * b) * k, (p[1] + t[1] * a + d[1] * b) * k];
    });
  };
  /** 两个凸四边形隔多远（分离轴；负数 = 压进去多少） */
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

  let n = 0;
  let near = Infinity;
  let far = Infinity;
  for (const cjk of [false, true]) {
    const adv = cjk ? 1.02 : 0.5;
    const [up, down] = cjk ? [0.84, 0.1] : [0.72, 0.2];
    for (const kind of KINDS) for (const j of [0, 1]) for (const i of [0, 1, 2, 3]) for (const [wA, wB] of WIDTHS) {
      const { g, split } = line(wA, wB, adv);
      const sh = { kind, dir: M.BEATS[i][1] > 0 ? 1 : -1, j };
      const anchor = [M.BEATS[i][0] * 1600, M.BEATS[i][1] * 900, 0];
      for (const [turn, dist] of STAGES) {
        const segs = M.placeSegs(g, split, i, anchor, FS, sh, turn, { cjk });
        const what = `${cjk ? '中日韩' : '拉丁'} ${kind} 第 ${i + 1} 拍 ${wA}/${wB}em 转正 ${turn} 距 ${dist}`;
        assert.equal(segs.length, 2, what);
        const rows = segs.map((sg) => {
          const q = [];
          for (let e = adv / 2; e < sg.w; e += adv) q.push(quad(sg, (e - sg.w / 2) * FS, adv, up, down, dist));
          return q;
        });
        let gap = Infinity;
        for (const a of rows[0]) for (const b of rows[1]) gap = Math.min(gap, apart(a, b));
        gap /= (FS * 1000) / dist;
        // 正在读的时候两行之间看得见空；两秒多以前还在远处、几乎侧对着人，只要求不真的压进去
        if (turn >= 0.5) assert.ok(gap > 0.12, `两行太近：${what}，隔 ${gap.toFixed(2)} 字高`);
        else assert.ok(gap > -0.06, `两行压住了：${what}，隔 ${gap.toFixed(2)} 字高`);
        if (turn >= 0.5) near = Math.min(near, gap);
        else far = Math.min(far, gap);
        // 每一行的字距不变：曲线表的总长 = 这一行的宽
        for (const sg of segs) {
          let len = 0;
          for (let k = 3; k < sg.P.length; k += 3) len += Math.hypot(sg.P[k] - sg.P[k - 3], sg.P[k + 1] - sg.P[k - 2], sg.P[k + 2] - sg.P[k - 1]);
          assert.ok(Math.abs(len / (sg.w * FS) - 1) < 0.02, `字距变了：${what}，${(len / (sg.w * FS)).toFixed(3)}`);
        }
        // 一路等距：第二行每一点到第一行（有字的那段）最近的距离都是 1.32 字高
        const base = [];
        for (let s = -1; s <= 1; s += 0.004) base.push(M.segAt(segs[0], s * segs[0].half).p);
        for (let s = -1; s <= 1; s += 0.1) {
          const p = M.segAt(segs[1], s * segs[1].half).p;
          let at = 0;
          let d = Infinity;
          base.forEach((q, k) => {
            const v = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
            if (v < d) {
              d = v;
              at = k;
            }
          });
          if (at > 2 && at < base.length - 3) assert.ok(Math.abs(d / FS - 1.32) < 0.06, `行距不匀：${what}，${(d / FS).toFixed(2)}`);
        }
        n++;
      }
    }
  }
  // 开唱前那两秒转正（按 60 帧走一遍）：每个字的倾角平滑地变，不一格一格地跳
  const SMOOTH = (x) => x * x * (3 - 2 * x);
  let jerk = 0;
  for (const kind of KINDS) for (const cjk of [false, true]) {
    const adv = cjk ? 1.02 : 0.5;
    const { g, split } = line(16, 14, adv);
    const sh = { kind, dir: 1, j: 1 };
    const head = M.headOf(M.buildSegs(g, split, 0, [0, 0, 0], FS, sh, 1, { cjk }), FS);
    const tilt = [];
    for (let f = 0; f <= 126; f++) {
      const segs = M.placeSegsWithHead(g, split, 0, [0, 0, 0], FS, sh, SMOOTH(f / 126), head, { cjk });
      tilt.push(g.units.map((u, i) => {
        const sg = segs[i >= split ? 1 : 0];
        const { t } = M.segAt(sg, (u.left + u.w / 2 - sg.e0 - sg.w / 2) * FS);
        return (Math.atan2(t[1], t[0]) * 180) / Math.PI;
      }));
    }
    for (let f = 2; f < tilt.length; f++) for (let i = 0; i < tilt[f].length; i++) jerk = Math.max(jerk, Math.abs(tilt[f][i] - 2 * tilt[f - 1][i] + tilt[f - 2][i]));
  }
  assert.ok(jerk < 0.35, `转正时字的倾角一帧跳了 ${jerk.toFixed(2)}°`);
  // 不拆的句子还是一条弯线
  const one = line(6, 4, 0.5);
  assert.equal(M.placeSegs(one.g, 0, 0, [0, 0, 0], FS, { kind: 'wave', dir: 1, j: 0.5 }, 1, {}).length, 1);
  // 中日文拆行：不拆词、不拆叠字，虚字不留在下一行开头；有停顿时仍以停顿为准
  const zhUnits = (text, pauseAt) => {
    let t = 0;
    return [...text].map((ch, i) => {
      const u = { t: ch, s: t, e: t + 0.2, cjk: true };
      t += 0.2 + (i + 1 === pauseAt ? 0.5 : 0);
      return u;
    });
  };
  const zh = (text, pauseAt = -1, timed = true) => {
    const units = zhUnits(text, pauseAt);
    return M.splitAt({ text, units: timed ? units : null }, { units: units.map((u, i) => ({ left: i * 1.02, w: 1.02, u: timed ? u : null })), width: units.length * 1.02 });
  };
  assert.equal(zh('楼下有人在弹走了音的钢琴一遍又一遍地弹'), 10, '「的」留在了下一行开头');
  assert.equal(zh('我们在漫长的夜里奔跑直到清晨'), 6, '「夜里」被拆开');
  assert.equal(zh('楼下有人在弹走了音的钢琴一遍又一遍地弹', 12), 12, '有停顿时应该在停顿处拆');
  assert.equal(zh('收音机还在对着空荡荡的厨房自言自语地说'), 11, '叠字被拆到两行，或「的」留在了下一行开头');
  assert.equal(zh('那是我们从前约好要去的地方如今空无一人'), 11, '「地方」的「地」被当成了虚字');
  assert.equal(zh('あの日の駅でいつももう一度笑っていた'), 9, '日文把一个词拆到了两行');
  assert.equal(zh('收音机还在对着空荡荡的厨房自言自语地说', -1, false), 11, '没有逐字时间的歌没按同一条规则拆');
  // 星座招式（一句拆成 2–3 截散开挂）用同一条规则
  const star = '我们总是擅长差一点点就到达想去的地方';
  assert.deepEqual(constellationCuts({ text: star, units: zhUnits(star, -1) }), [10], '星座把叠字拆到两截');
  console.log(`穿行双行回归通过（${n} 种；读的时候最近隔 ${near.toFixed(2)} 字高，远处最近 ${far.toFixed(2)}）`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
