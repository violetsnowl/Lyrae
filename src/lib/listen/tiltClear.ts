/** 屏幕上一块转过的方块：中心、半宽、半高（没转时的）、转角（弧度）。 */
export interface Tilted {
  x: number;
  y: number;
  w: number;
  h: number;
  a: number;
}

const within = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** 方块上沿（up）或下沿在 x 处的高低（相对自己的中心）；超出这条边两端的按端点算。 */
function edgeAt(o: Tilted, up: boolean, x: number): number {
  const c = Math.cos(o.a);
  const s = Math.sin(o.a);
  const k = up ? 1 : -1;
  const mx = k * o.h * s;
  return -k * o.h * c + Math.tan(o.a) * (within(x - o.x, mx - o.w * c, mx + o.w * c) - mx);
}

/**
 * outer 摆在 inner 的上方（sg = −1）或下方（sg = 1），两块各斜各的：outer 的中心最多摆到哪，之间还能隔着 room。
 * 两块左右错开、怎么摆都碰不到时返回 null。
 * 漫游歌词的三句用它（LyricsLayer）：只按行高算，长句斜几度、字号又大时，句尾会搭到另一句上；按外接框算又会推得太远。
 */
export function tiltClear(inner: Tilted, outer: Tilted, sg: 1 | -1, room: number): number | null {
  const reach = (o: Tilted) => o.w * Math.cos(o.a) + o.h * Math.abs(Math.sin(o.a));
  const l = Math.max(inner.x - reach(inner), outer.x - reach(outer));
  const r = Math.min(inner.x + reach(inner), outer.x + reach(outer));
  if (l >= r) return null;
  // 两条边都是直线，差最大的地方只会在重叠那段的两头，或某个角上
  const xs = [l, r];
  for (const o of [inner, outer]) {
    for (const p of [-1, 1]) {
      for (const q of [-1, 1]) xs.push(within(o.x + p * o.w * Math.cos(o.a) + q * o.h * Math.sin(o.a), l, r));
    }
  }
  let need = -Infinity;
  for (const x of xs) need = Math.max(need, sg * (edgeAt(inner, sg < 0, x) - edgeAt(outer, sg > 0, x)));
  return inner.y + sg * (need + room);
}
