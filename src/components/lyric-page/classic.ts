import type { SectionKind } from '../../lib/listen/sections';
import { PH, PW, type Place, type TCtx, type Tpl } from './types';

/** 经典版式（样张 M）：只给每句一个位置和字号。原来在 LyricPage.tsx 里，样张 N 起挪到这里。 */

const stackTop = (n: number, step: number, fs: number) => PH / 2 - ((n - 1) * step) / 2 - fs * 0.6;

/** 排在原文下面的译文占的高度：上边距 4 + 15px × 1.5 行高（lyric-page.css .lp-tr.is-under）。它不跟着整页缩放。 */
const TR_UNDER = 26.5;
/**
 * 行距 = 设计值 × 缩放 + 译文没缩掉的那一截。译文字号固定，整页缩小时行距如果也照样缩，
 * 一排译文就会顶到下一句头上（缩到七成以下真的会压住）；没缩小（f = 1）时和设计值完全一样。
 */
const step = (v: number, f: number, tr: boolean) => v * f + (tr ? TR_UNDER * (1 - f) : 0);

/**
 * 估一句有多宽（以字号为 1）：中日韩一个字一格，大写字母和数字七成，小写一半出头，空格不到四分之一（按随包的两套字体量的）。
 * 选版式用，不求准，只求同一首歌每次一样。逐字歌词的 text 是一个个词直接拼起来的，词间的空格记在每个词上。
 */
function estEm(l: TCtx['lines'][number]): number {
  let em = 0;
  for (const ch of l.eu ? l.eu.map((u) => (u.sp ? `${u.t} ` : u.t)).join('') : l.text) {
    if (/\s/.test(ch)) em += 0.23;
    else if (/[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/.test(ch)) em += 1.02;
    else em += /[A-Z\u00c0-\u00de0-9]/.test(ch) ? 0.7 : 0.52;
  }
  return em;
}
/** 这几句用 fs 号字排、每句 room 宽，整页最多只要缩到 min 倍。再长就换一套，别把整页缩成一片小字、缩到头了还冲出画面。 */
const roomy = (lines: TCtx['lines'], fs: number, room: (i: number) => number, min: number) => lines.every((l, i) => estEm(l) * fs * min <= room(i));

/** 带旁注的版式里原文能占多宽：译文长时旁注栏会左移，按给它让出一截算。 */
const sideRoom = (c: TCtx) => (c.hasTr ? 800 : 950);

// ———— 横排 ————
const H: Record<string, Tpl> = {
  // 左栏：左对齐一栏，翻译作旁注排在右栏
  left: { id: 'left', place: (i, n, f) => ({ left: 190, top: stackTop(n, 80 * f, 42 * f) + i * 80 * f, fs: 42 * f, tr: 'side' }), room: () => 950, fits: (c) => roomy(c.lines, 42, () => sideRoom(c), 0.62) },
  // 右栏：右对齐一栏，翻译排在下面
  right: { id: 'right', place: (i, n, f, _w, t) => ({ right: 190, top: stackTop(n, step(96, f, t), 44 * f) + i * step(96, f, t), fs: 44 * f, tr: 'under' }), room: () => 1150 },
  // 居中轴
  axis: { id: 'axis', place: (i, n, f, _w, t) => ({ center: true, top: stackTop(n, step(100, f, t), 48 * f) + i * step(100, f, t), fs: 48 * f, tr: 'under' }), room: () => 1250 },
  // 阶梯：每行往右错开
  stairs: { id: 'stairs', place: (i, n, f, _w, t) => ({ left: 190 + i * 56, top: stackTop(n, step(108, f, t), 64 * f) + i * step(108, f, t), fs: 64 * f, tr: 'under' }), room: (i) => PW - 150 - (190 + i * 56), fits: (c) => roomy(c.lines, 64, (i) => PW - 340 - i * 56, 0.5) },
  // 反阶梯：右对齐，每行往左错开
  stairsR: { id: 'stairsR', place: (i, n, f, _w, t) => ({ right: 190 + i * 56, top: stackTop(n, step(108, f, t), 64 * f) + i * step(108, f, t), fs: 64 * f, tr: 'under' }), room: (i) => PW - 150 - (190 + i * 56), fits: (c) => roomy(c.lines, 64, (i) => PW - 340 - i * 56, 0.5) },
  // 首句大字：第一句压满一行，其余小字跟在下面；第一句长到放不大就没有「大字」可言，换别的版式
  headline: {
    id: 'headline',
    place: (i, n, f, _w, t) => {
      const top = 210 - (n > 4 ? 40 : 0);
      if (i === 0) return { left: 190, top, fs: 88 * f, tr: 'under' };
      // 首句带译文时第二句再让开半行：原来译文到第二句只剩一条缝，分不清它是谁的译文
      return { left: 190, top: top + step(150, f, t) + (t ? 14 : 0) + (i - 1) * 66 * f, fs: 34 * f, tr: 'side' };
    },
    room: (i) => (i === 0 ? PW - 340 : 950),
    fits: (c) => roomy(c.lines.slice(0, 1), 88, () => PW - 340, 0.72) && roomy(c.lines.slice(1), 34, () => sideRoom(c), 0.62),
  },
  // 上下分置：前半句组在左上，后半在右下
  split: {
    id: 'split',
    place: (i, n, f, _w, t) => {
      const h = Math.ceil(n / 2);
      const s = step(82, f, t);
      if (i < h) return { left: 190, top: 190 + i * s, fs: 44 * f, tr: 'under' };
      return { right: 190, top: PH - 150 - (n - h) * s + (i - h) * s, fs: 44 * f, tr: 'under' };
    },
    room: () => 1050,
  },
  // 两栏交错：单句在左栏、双句在右栏，逐句往下走
  columns: {
    id: 'columns',
    place: (i, n, f) => ({ left: i % 2 ? 840 : 190, top: stackTop(n, 74 * f, 40 * f) + i * 74 * f, fs: 40 * f, tr: 'under' }),
    room: () => 600,
    fits: (c) => roomy(c.lines, 40, () => 600, 0.5),
  },
  // 散点：一句一个位置往右下错开，留白最多（桥段）
  scatter: {
    id: 'scatter',
    italic: true,
    place: (i, n, f, w) => ({ left: Math.max(150, Math.min(200 + (i % 3) * 340, PW - 150 - w * f)), top: 230 + i * Math.min(180, 440 / Math.max(1, n - 1)), fs: 54 * f, tr: 'under' }),
    room: () => PW - 300,
  },
  // 右下斜体（预副歌）
  corner: {
    // 与大胆版式「转角」（bold-c.ts 的 corner）区分：同名时「相邻两页不重复」会把下一页的转角误跳过（2026-11-25 真实数据审查发现）
    id: 'cornerR',
    italic: true,
    place: (i, n, f, _w, t) => ({ right: 190, top: Math.min(470, PH - 130 - n * step(96, f, t)) + i * step(96, f, t), fs: 44 * f, tr: 'under' }),
    room: () => 1260,
  },
  // 左上斜体（预副歌的另一套）
  cornerL: {
    id: 'cornerL',
    italic: true,
    place: (i, _n, f, _w, t) => ({ left: 190, top: 180 + i * step(90, f, t), fs: 42 * f, tr: 'under' }),
    room: () => 1150,
  },
  // 居中小字（尾声）
  coda: { id: 'coda', place: (i, n, f) => ({ center: true, top: PH / 2 - 20 - (n - 1) * 55 + i * 110, fs: 38 * f, tr: 'under' }), room: () => 1300 },
};

// ———— 竖排（中文歌，从右往左一列一句；right = 这一列的右边） ————
const vCol = (right: number, top: number, fs: number): Place => ({ left: right - fs, top, fs, tr: 'under' });
/** 从 top 往下能放多高：到 800 为止，播放条从 808 起（以前放到 830，长句最后一个字会被播放条盖住一截） */
const vRoom = (top: number) => 800 - top;
const V: Record<string, Tpl> = {
  rightStart: { id: 'v-right', place: (i, _n, f) => vCol(1290 - i * 104 * f, 200, 50 * f), room: () => vRoom(200) },
  group: { id: 'v-group', place: (i, n, f) => vCol(PW / 2 + ((n - 1) * 136 * f) / 2 + 36 * f - i * 136 * f, 130, 72 * f), room: () => vRoom(130) },
  steps: { id: 'v-steps', place: (i, _n, f) => vCol(1240 - i * 112 * f, 150 + i * 56, 50 * f), room: (i) => vRoom(150 + i * 56) },
  leftStart: { id: 'v-left', place: (i, n, f) => vCol(380 + (n - 1 - i) * 100 * f + 48 * f, 220, 48 * f), room: () => vRoom(220) },
  headline: {
    id: 'v-headline',
    place: (i, _n, f) => (i === 0 ? vCol(1250, 130, 92 * f) : vCol(1250 - 160 * f - (i - 1) * 80 * f, 300, 40 * f)),
    room: (i) => vRoom(i === 0 ? 130 : 300),
  },
  pre: { id: 'v-pre', place: (i, _n, f) => vCol(700 - i * 90 * f, 300, 44 * f), room: () => vRoom(300) },
  scatter: { id: 'v-scatter', place: (i, _n, f) => vCol(1120 - i * 190 * f, 170 + i * 70, 52 * f), room: (i) => vRoom(170 + i * 70) },
  coda: { id: 'v-coda', place: (i, n, f) => vCol(PW / 2 + ((n - 1) * 96 * f) / 2 + 20 - i * 96 * f, 330, 42 * f), room: () => vRoom(330) },
};

/** 每种段落的经典版式（第几次轮到经典版式就用第几套）。 */
export const CLASSIC_H: Record<SectionKind, Tpl[]> = {
  verse: [H.left!, H.right!, H.headline!, H.columns!, H.axis!],
  pre: [H.corner!, H.cornerL!],
  chorus: [H.stairs!, H.stairsR!, H.headline!, H.axis!],
  bridge: [H.scatter!, H.split!],
  outro: [H.coda!, H.right!],
};
export const CLASSIC_V: Record<SectionKind, Tpl[]> = {
  verse: [V.rightStart!, V.steps!, V.leftStart!],
  pre: [V.pre!, V.leftStart!],
  chorus: [V.group!, V.headline!, V.steps!],
  bridge: [V.scatter!],
  outro: [V.coda!],
};
/** 按名字找经典版式（QA 逐套核对用）。 */
export const CLASSIC_BY_ID: Record<string, Tpl> = Object.fromEntries([...Object.values(H), ...Object.values(V)].map((t) => [t.id, t]));
/** 横排一套都不合适时借用的：副歌里只有居中轴放得下长句，上一页又正好是它，就排成右栏。 */
export const CLASSIC_SPARE_H = H.right!;
/** 唱片纹之类强制横排的页、中文歌没有横排经典版式可退时用。 */
export const CLASSIC_FALLBACK_H = H.left!;
