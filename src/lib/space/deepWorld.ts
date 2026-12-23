import type { Track } from '../catalog';
import { CARD_WIDTH } from '../layout';
import { mulberry32 } from '../rng';
import { captionOf, CLOUD_MAX, cloudFor, ECHO_BELOW, Field, fillTorus, MAG_BIG, MAG_ECHO, MAG_MID, MAG_SMALL, packBlob, packTorus, seatByScore, settleEchoes, starScore, type Plate, type Slot } from './deep';
import { chromaOf, toneOf } from './tone';
import {
  AREA_PER_POINT,
  assignBands,
  colorOrder,
  finish,
  FIXED_SEED,
  hash,
  LABEL_MIN_SONGS,
  LABEL_S_MIN,
  MIN_PERIOD,
  primaryArtist,
  SESSION_SEED,
  textEm,
  wrapDelta,
  type ClusterLabel,
  type SpaceCluster,
  type SpaceWorld,
  type WorldMode,
} from './world';

/**
 * 深空星云的三种排法（候选，舞台实验室开关）：位置的含义和现在完全一样——按颜色横向沿彩虹、纵向由暗到鲜艳，
 * 按歌手同一位聚成一团，随机每次重撒；变的只是每张封面有大中小之分、互不压住（见 deep.ts）。
 */
export function buildDeep(mode: WorldMode, songs: Track[]): SpaceWorld {
  return mode === 'cluster' ? deepCluster(songs) : deepField(mode, songs);
}

const HALF = CARD_WIDTH / 2;
/** 按歌手时每首歌平均占多大一块地：团与团之间要多留一圈空，比另外两种排法松一点 */
const AREA_PER_CLUSTERED = 86000;

function withMag(w: SpaceWorld, mag: Float32Array, cloud: boolean): SpaceWorld {
  w.mag = mag;
  w.home = cloud ? cloudHome(w, mag) : findHome(w, mag);
  return w;
}

/** 小星云（歌少的歌单）落在整片的正中：所有封面连标题的外框中心。 */
function cloudHome(w: SpaceWorld, mag: Float32Array): { x: number; y: number } {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  mag.forEach((m, i) => {
    x0 = Math.min(x0, w.px[i]! - HALF * m);
    x1 = Math.max(x1, w.px[i]! + HALF * m);
    y0 = Math.min(y0, w.py[i]! - HALF * m);
    y1 = Math.max(y1, w.py[i]! + HALF * m + captionOf(m));
  });
  // 下沿有播放条和字幕，整片往上抬一点才是看着居中
  return x0 <= x1 ? { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + 52 } : { x: 0, y: 0 };
}

/** 坐在这个位置上的这首歌画多大：伴星坐小位置时再小一点（位置本来就够，只会更空，不会压到谁）。 */
function sizeIn(m: number, score: number): number {
  return m < MAG_MID - 0.01 && score < ECHO_BELOW ? MAG_ECHO : m;
}

/** 没有歌在放时落在哪：以每张大封面为中心看一屏，挑颜色最丰富、最鲜艳的一屏。 */
function findHome(w: SpaceWorld, mag: Float32Array): { x: number; y: number } {
  const n = w.cards.length;
  const vivid = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = toneOf(w.cards[i]!.track.cover);
    if (!t) continue;
    const c = Math.min(1, chromaOf(t) / 0.12);
    vivid[i] = c * c * mag[i]! * mag[i]! * (1 - Math.min(1, Math.abs(t[0] - 0.55) / 0.5));
  }
  let best = { x: 0, y: 0 };
  let bestV = -1;
  for (let i = 0; i < n; i++) {
    if (mag[i]! < MAG_BIG - 0.01) continue;
    let v = 0;
    for (let j = 0; j < n; j++) {
      const dx = Math.abs(wrapDelta(w.px[j]! - w.px[i]!, w.period)) / 1150;
      const dy = Math.abs(wrapDelta(w.py[j]! - w.py[i]!, w.period)) / 680;
      if (dx < 1 && dy < 1) v += vivid[j]! * (1 - dx * dx) * (1 - dy * dy);
    }
    if (v > bestV) {
      bestV = v;
      best = { x: w.px[i]!, y: w.py[i]! };
    }
  }
  return best;
}

/** 换掉坐错位置的伴星，写下每首歌的位置和大小。 */
function sit(slots: Slot[], slotOf: Int32Array, ids: number[], score: Map<number, number>, T: number, px: Float64Array, py: Float64Array, mag: Float32Array): void {
  settleEchoes(slots, slotOf, ids, score, T);
  for (const id of ids) {
    const s = slots[slotOf[id]!]!;
    px[id] = s.x;
    py[id] = s.y;
    mag[id] = sizeIn(s.m, score.get(id)!);
  }
}

/** 这些歌里有多少张不同的封面（同一张封面只有一首拿到正常的星等分）：大位置、中位置最多给这么多个。 */
function firsts(ids: number[], score: Map<number, number>): number {
  return ids.filter((id) => score.get(id)! >= ECHO_BELOW).length;
}

function deepField(mode: 'chroma' | 'random', songs: Track[]): SpaceWorld {
  const n = songs.length;
  const seed = mode === 'random' ? SESSION_SEED : FIXED_SEED;
  const all = Array.from({ length: n }, (_, i) => i);
  const rng = mulberry32(seed + 77);
  const score = starScore(songs, all, rng);
  const { slots, T, cloud } = packTorus(n, MIN_PERIOD, (k) => mulberry32(seed + k), firsts(all, score));
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  const mag = new Float32Array(n);
  const slotOf = new Int32Array(n);
  const seat = (at: number[], ids: number[]) => {
    seatByScore(at, ids, (k) => slots[k]!.m, score);
    ids.forEach((id, i) => {
      slotOf[id] = at[i]!;
    });
  };
  if (mode === 'chroma') {
    const { order, hueAng } = colorOrder(songs, all);
    const side = cloud ? Math.sqrt(Math.PI * cloud.rx * cloud.ry) : T;
    assignBands(slots, order, hueAng, T, side / Math.sqrt(Math.max(1, n) * AREA_PER_POINT), px, py, seat);
  } else {
    const at = [...all];
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [at[i], at[j]] = [at[j]!, at[i]!];
    }
    seat(at, [...all]);
  }
  sit(slots, slotOf, all, score, T, px, py, mag);
  return withMag(finish(mode, songs, px, py, T, [], new Int32Array(n).fill(-1)), mag, cloud !== undefined);
}

interface Group {
  key: string;
  name: string;
  ids: number[];
  slots: Slot[];
  /** 星团半径（到最外面那张封面的边） */
  r: number;
  /** 歌手名占的地（相对团心，含边距） */
  plate: Plate | null;
  cx: number;
  cy: number;
  label: ClusterLabel | null;
}

/** 一位歌手的歌里谁大谁小：不同的封面先排（星等分高的在前），同一张封面的其余几首排在后面当伴星。lead = 全场的主角，再少也给一张大的。 */
function groupTiers(ids: number[], score: Map<number, number>, lead: boolean): { ids: number[]; ms: number[] } {
  const sorted = [...ids].sort((a, b) => score.get(b)! - score.get(a)! || a - b);
  // 合辑的封面会出现在好几位歌手名下，所以按全场算，不只看自己这一组
  const distinct = firsts(ids, score);
  const big = ids.length >= 3 || lead ? Math.min(distinct, Math.max(1, Math.round(distinct * 0.14))) : 0;
  const mid = Math.min(distinct - big, Math.max(1, Math.round(ids.length * 0.42)));
  return { ids: sorted, ms: sorted.map((_, i) => (i < big ? MAG_BIG : i < big + mid ? MAG_MID : MAG_SMALL)) };
}

function deepCluster(songs: Track[]): SpaceWorld {
  const n = songs.length;
  const groups = new Map<string, { name: string; ids: number[] }>();
  songs.forEach((s, i) => {
    const { key, name } = primaryArtist(s.artist);
    const g = groups.get(key);
    if (g) g.ids.push(i);
    else groups.set(key, { name, ids: [i] });
  });
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  const mag = new Float32Array(n);
  const score = starScore(songs, Array.from({ length: n }, (_, i) => i), mulberry32(FIXED_SEED + 77));
  const list: Group[] = [...groups.entries()]
    .map(([key, g]) => ({ key, name: g.name, ids: g.ids, slots: [] as Slot[], r: 0, plate: null as Plate | null, cx: 0, cy: 0, label: null as ClusterLabel | null }))
    .sort((a, b) => b.ids.length - a.ids.length || (a.key < b.key ? -1 : 1));
  const singles = list.filter((c) => c.ids.length === 1);
  const multi = list.filter((c) => c.ids.length > 1);
  // 谁都不到三首歌：挑一位当主角给一张大的，不然一屏封面差不多大
  const lead = multi[0] ?? singles.reduce<Group | undefined>((a, c) => (!a || score.get(c.ids[0]!)! > score.get(a.ids[0]!)! ? c : a), undefined);
  if (lead && !multi.length) multi.push(...singles.splice(singles.indexOf(lead), 1));

  for (const c of multi) {
    const m = c.ids.length;
    const t = groupTiers(c.ids, score, c === lead);
    c.ids = t.ids;
    const rng = mulberry32(hash(c.key));
    let kind: ClusterLabel['kind'] | null = null;
    let hole: Plate | undefined;
    let font = 0;
    let lw = 0;
    let lh = 0;
    if (m >= LABEL_MIN_SONGS) {
      const lr = mulberry32(hash(c.key + '#label'));
      font = Math.round(Math.min(16, 10.5 + Math.sqrt(m) * 0.8));
      lw = (font * textEm(c.name)) / LABEL_S_MIN;
      lh = (font * 1.3) / LABEL_S_MIN;
      const roll = lr();
      kind = roll < 0.42 ? 'inside' : roll < 0.71 ? 'top' : 'bottom';
      if (kind === 'inside') {
        const hw = lw / 2 + 22 + 0.06 * lw;
        const hh = lh / 2 + 26 + 0.1 * lh;
        // 围得住才放中间：空地一圈至少要有约四分之三圈的歌
        if (m < ((4 * (hw + hh + 2 * HALF)) / 200) * 0.75) kind = lr() < 0.5 ? 'top' : 'bottom';
        else hole = { x: 0, y: 0, hw, hh };
      }
    }
    const slots = packBlob(t.ms, rng, hole);
    const gx = slots.reduce((s, p) => s + p.x, 0) / m;
    const gy = slots.reduce((s, p) => s + p.y, 0) / m;
    for (const p of slots) {
      p.x -= gx;
      p.y -= gy;
    }
    c.slots = slots;
    c.r = Math.max(...slots.map((p) => Math.hypot(p.x, p.y) + HALF * p.m * 1.15)) + 10;
    if (kind === 'inside' && hole) c.label = { kind, x: -gx, y: -gy, w: lw, h: lh, font };
    else if (kind) {
      const y =
        kind === 'top'
          ? Math.min(...slots.map((p) => p.y - HALF * p.m)) - 16 - lh / 2
          : Math.max(...slots.map((p) => p.y + HALF * p.m + captionOf(p.m))) + 16 + lh / 2;
      c.label = { kind, x: 0, y, w: lw, h: lh, font };
    }
    if (c.label) c.plate = { x: c.label.x, y: c.label.y, hw: lw / 2 + 24, hh: lh / 2 + 14 };
  }

  // 星团按真实轮廓（每张封面、歌手名各占一块地）互相嵌着放，不按外接圆，疏密才和另外两种排法一样；
  // 候选位置用低差异序列铺开，放不下就把画布放大一点重来
  // 歌少的歌单聚成一小片：从正中往外一圈圈找（葵花籽的排法），先到先得
  const small = n < CLOUD_MAX;
  const g2 = 1.32471795724474602596;
  for (let attempt = 0; attempt < 24; attempt++) {
    const cloud = small ? cloudFor(n, AREA_PER_CLUSTERED, 1.05 ** attempt, 0.6) : undefined;
    const T = cloud ? cloud.T : Math.max(MIN_PERIOD, Math.sqrt(n * AREA_PER_CLUSTERED)) * 1.05 ** attempt;
    const field = new Field(T);
    let k = 0;
    const placed = multi.every((c, ci) => {
      if (cloud) k = 0;
      for (let tries = 0; tries < 2600; tries++, k++) {
        const x = cloud ? T / 2 + cloud.rx * Math.sqrt(k / 2600) * 1.1 * Math.cos(k * 2.399963) : ((0.5 + k / g2) % 1) * T;
        const y = cloud ? T / 2 + cloud.ry * Math.sqrt(k / 2600) * 1.1 * Math.sin(k * 2.399963) : ((0.5 + k / (g2 * g2)) % 1) * T;
        if (!c.slots.every((p) => field.fits(x + p.x, y + p.y, p.m, 0, ci))) continue;
        const plate = c.plate && { ...c.plate, x: x + c.plate.x, y: y + c.plate.y };
        if (plate && !field.plateFits(plate)) continue;
        c.cx = x;
        c.cy = y;
        c.slots.forEach((p) => field.add(x + p.x, y + p.y, p.m, ci));
        if (plate) field.addPlate(plate);
        k++;
        return true;
      }
      return false;
    });
    if (!placed) continue;
    // 只有一首歌的歌手：填在团与团之间，按颜色分色带
    if (singles.length) {
      const ids = singles.map((c) => c.ids[0]!);
      const free = fillTorus(T, singles.length, mulberry32(FIXED_SEED + 1 + attempt), field, cloud, firsts(ids, score));
      if (!free) continue;
      const { order, hueAng } = colorOrder(songs, ids);
      const slotOf = new Int32Array(n);
      assignBands(free, order, hueAng, T, 200, px, py, (at, who) => {
        seatByScore(at, who, (s) => free[s]!.m, score);
        who.forEach((id, i) => {
          slotOf[id] = at[i]!;
        });
      });
      sit(free, slotOf, ids, score, T, px, py, mag);
      for (const c of singles) {
        c.cx = px[c.ids[0]!]!;
        c.cy = py[c.ids[0]!]!;
        c.r = 98;
      }
    }
    const clusterOf = new Int32Array(n);
    const clusters: SpaceCluster[] = list.map((c, ci) => {
      c.ids.forEach((id, j) => {
        clusterOf[id] = ci;
        const p = c.slots[j];
        if (!p) return;
        px[id] = c.cx + p.x;
        py[id] = c.cy + p.y;
        mag[id] = sizeIn(p.m, score.get(id)!);
      });
      const label = c.label ? { ...c.label, x: c.cx + c.label.x, y: c.cy + c.label.y } : undefined;
      return { key: c.key, name: c.name, cx: c.cx, cy: c.cy, r: c.r, ids: c.ids, label };
    });
    return withMag(finish('cluster', songs, px, py, T, clusters, clusterOf), mag, small);
  }
  // 放不下（不会走到）：退回随机
  return { ...deepField('random', songs), mode: 'cluster' };
}
