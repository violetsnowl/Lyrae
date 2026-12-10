import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { AccountState } from '../../lib/accounts';
import { markOnboardingDone } from '../../lib/onboarding';
import { copyFor, copyId, loggedPlatforms, SKIP_QUIPS, SKIP_TOAST, type B1State, type ObActKey, type ObBeat, type ObCopy } from './copy';
import './onboarding.css';

/**
 * 新手引导（NEBULA_UI_SYSTEM §9.12，样张定稿 2026-12-08）：开场一句 + 在真实界面上边做边教。
 * 这里只管自己的几层（开场夜空、星座、文案、进度点、边缘标签、跳过）和编排；
 * 真界面（光痕变亮、小球滑入、面板开合）通过 onCommand 交给 App 去驱动，镜头和压暗写在 .app 的属性 / 变量上（onboarding.css）。
 */

export type ObCommand =
  | { type: 'rail'; side: 'left' | 'right'; on: boolean }
  | { type: 'open'; panel: 'accounts' | 'playlists' | 'import' }
  | { type: 'close'; side: 'left' | 'right' | 'both' };

export type ObFinishNext = 'connect' | 'list' | null;

interface OnboardingProps {
  appRef: RefObject<HTMLElement>;
  /** 每加一次就从开场播一遍（0 = 不播）。 */
  run: number;
  accounts: Record<string, AccountState>;
  songCount: number;
  importing: boolean;
  playing: boolean;
  edge: Record<'top' | 'left' | 'right', boolean>;
  /** Windows / Linux 自绘三键在右上角：跳过让到三键左边。 */
  winButtons: boolean;
  onActiveChange: (active: boolean) => void;
  onCommand: (cmd: ObCommand) => void;
  onFinish: (next: ObFinishNext) => void;
  onToast: (text: string) => void;
}

type Beat = ObBeat | 'reveal';
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 落点是真卡片时，星星直接长成它的封面。 */
  src?: string;
}

/* ---------- 天琴座：织女星 + 平行四边形，坐标取自赤经赤纬（东在左） ---------- */
const CON: [number, number][] = [[4.68, 1.22], [3.18, 0.33], [3.08, 2.4], [1.11, 3.1], [0.2, 7.31], [2.0, 6.64]];
const CON_EDGES: [number, number][] = [[0, 1], [1, 2], [2, 0], [2, 3], [3, 4], [4, 5], [5, 2]];
/** 开场镜头推近的倍数（展开时拉回 1）。 */
const OPEN_ZOOM = 1.25;

function conXY([x, y]: [number, number], vw: number, vh: number): [number, number] {
  // 样张 1440×900 下：一单位 36.8px，星座中心在 (50%, 29%)
  const u = Math.min(vh * 0.0409, vw * 0.0256);
  return [vw / 2 + (x - 2.44) * u, vh * 0.29 + (y - 3.82) * u];
}

/** 星尘：固定种子，每次开场一样。 */
const DUST = (() => {
  let s = 99;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  return Array.from({ length: 150 }, () => {
    const z = 0.7 + r() * 1.2;
    return {
      left: `${(r() * 100).toFixed(2)}%`,
      top: `${(r() * 100).toFixed(2)}%`,
      size: `${z.toFixed(2)}px`,
      o: (0.08 + r() * 0.32).toFixed(2),
      t: `${(3 + r() * 5).toFixed(1)}s`,
      d: `-${(r() * 6).toFixed(1)}s`,
    };
  });
})();

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** 文案身后那团暗影的中心（视口百分比）。 */
const SHADE_AT: Record<ObCopy['pos'], [number, number]> = { open: [50, 44], center: [50, 49], left: [27.8, 49], right: [58.3, 49] };

export function Onboarding({
  appRef,
  run,
  accounts,
  songCount,
  importing,
  playing,
  edge,
  winButtons,
  onActiveChange,
  onCommand,
  onFinish,
  onToast,
}: OnboardingProps) {
  const [beat, setBeat] = useState<Beat | null>(null);
  const [ready, setReady] = useState(false);
  const [b1, setB1] = useState<B1State>({ pre: [], last: null, mode: 'ask', late: false });
  const [arrived, setArrived] = useState(false);
  const [dots, setDots] = useState(0);
  const [night, setNight] = useState<'off' | 'on' | 'fade'>('off');
  const [starsOn, setStarsOn] = useState(0);
  const [linesDrawn, setLinesDrawn] = useState(false);
  const [targets, setTargets] = useState<Rect[] | null>(null);
  const [starsGone, setStarsGone] = useState(false);
  const [labels, setLabels] = useState<Record<'left' | 'right' | 'top', boolean>>({ left: false, right: false, top: false });
  const [praise, setPraise] = useState<'left' | 'right' | 'top' | null>(null);
  const [skipShown, setSkipShown] = useState(false);
  const [skipOpen, setSkipOpen] = useState(false);
  const [quip, setQuip] = useState(0);
  const [flyer, setFlyer] = useState<{ src: string; rect: Rect; phase: 'from' | 'to' | 'gone' } | null>(null);
  const [vp, setVp] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));

  const active = beat !== null;
  const tokRef = useRef(0);
  const knownRef = useRef<string[]>([]);
  const lastRunRef = useRef(0);
  const pickRef = useRef<{ src: string; rect: Rect; at: number } | null>(null);
  /** 星星要长成的那几张真卡片：星星盖着它们飞过去时先藏起来，星星淡出时再交还（不出现两张一样的封面）。 */
  const hiddenRef = useRef<HTMLElement[]>([]);
  const unhide = useCallback(() => {
    hiddenRef.current.forEach((el) => el.removeAttribute('data-ob-hide'));
    hiddenRef.current = [];
  }, []);
  const skipNoRef = useRef<HTMLButtonElement>(null);
  // 编排是异步的：读最新的 props 走 ref
  const live = useRef({ accounts, songCount, onCommand, onFinish, onToast, onActiveChange });
  live.current = { accounts, songCount, onCommand, onFinish, onToast, onActiveChange };

  /* ---------- 写在 .app 上的属性与镜头变量 ---------- */
  // 开场在布局阶段就开始：那时子组件先于父元素跑布局 effect，appRef 还没挂上，直接从文档里取 .app
  const appEl = useCallback(() => appRef.current ?? document.querySelector<HTMLElement>('main.app'), [appRef]);
  const attr = useCallback(
    (name: string, value: string | null) => {
      const el = appEl();
      if (!el) return;
      if (value === null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    },
    [appEl],
  );
  const cam = useCallback(
    (x: number, y: number, s: number, ms: number) => {
      const el = appEl();
      if (!el) return;
      el.style.setProperty('--ob-cd', `${ms}ms`);
      el.style.setProperty('--ob-cx', `${x}px`);
      el.style.setProperty('--ob-cy', `${y}px`);
      el.style.setProperty('--ob-cs', String(s));
    },
    [appEl],
  );
  /** 讲左右两边时镜头让开的距离：样张 1440 宽下 120px。 */
  const side = () => Math.round(Math.min(160, Math.max(80, window.innerWidth * 0.083)));

  const cleanup = useCallback(() => {
    unhide();
    const el = appEl();
    if (el) {
      ['data-ob', 'data-ob-dim', 'data-ob-near', 'data-ob-press', 'data-ob-play'].forEach((a) => el.removeAttribute(a));
      ['--ob-cd', '--ob-cx', '--ob-cy', '--ob-cs'].forEach((v) => el.style.removeProperty(v));
    }
    setBeat(null);
    setNight('off');
    setTargets(null);
    setFlyer(null);
    live.current.onActiveChange(false);
  }, [appEl, unhide]);

  // 卸载时把 .app 上的东西收干净
  useEffect(() => () => {
    const el = appEl();
    if (!el) return;
    ['data-ob', 'data-ob-dim', 'data-ob-near', 'data-ob-press', 'data-ob-play'].forEach((a) => el.removeAttribute(a));
  }, [appEl]);

  useEffect(() => {
    if (!active) return;
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [active]);

  // 引导中有歌在放（用户在第 2 步点了封面）：播放条照常出来，进度点让到它上面
  useEffect(() => {
    attr('data-ob-play', active && playing ? '' : null);
  }, [active, playing, attr]);

  /* ---------- 开场 ---------- */
  const start = useCallback(async () => {
    const t = ++tokRef.current;
    const alive = () => t === tokRef.current;
    live.current.onActiveChange(true);
    live.current.onCommand({ type: 'close', side: 'both' });
    setVp({ w: window.innerWidth, h: window.innerHeight });
    setBeat('open');
    setReady(false);
    setB1({ pre: [], last: null, mode: 'ask', late: false });
    setArrived(false);
    setDots(0);
    setNight('on');
    setStarsOn(0);
    setLinesDrawn(false);
    setTargets(null);
    setStarsGone(false);
    setLabels({ left: false, right: false, top: false });
    setSkipOpen(false);
    setSkipShown(false);
    setFlyer(null);
    attr('data-ob', 'open');
    attr('data-ob-dim', null);
    attr('data-ob-near', null);
    attr('data-ob-press', null);
    cam(0, 0, OPEN_ZOOM, 0);
    await sleep(500);
    if (!alive()) return;
    setSkipShown(true);
    for (let k = 0; k < CON.length; k++) {
      setStarsOn(k + 1);
      await sleep(k === 0 ? 650 : 150);
      if (!alive()) return;
    }
    await sleep(250);
    if (!alive()) return;
    setLinesDrawn(true);
    await sleep(900);
    if (!alive()) return;
    setReady(true);
  }, [attr, cam]);

  // 布局阶段就开场：第一帧画出来时夜空已经盖上，门厅 / 星云不会先闪一下
  useLayoutEffect(() => {
    if (!run || run === lastRunRef.current) return;
    lastRunRef.current = run;
    void start();
  }, [run, start]);

  /** 星星要长成的卡片：星云里离中心最近的六张（有歌是封面，没歌是空卡轮廓），按镜头拉回 1 倍后的位置算。 */
  const measureTargets = useCallback((): Rect[] => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ox = w / 2;
    const oy = h / 2;
    const pick = (sel: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(sel))
        .map((el) => ({ el, r: el.getBoundingClientRect(), src: el.querySelector('img')?.src }))
        .filter(({ r }) => r.width > 24)
        .map(({ el, r, src }) => {
          const cw = r.width / OPEN_ZOOM;
          const cx = ox + (r.left + r.width / 2 - ox) / OPEN_ZOOM;
          const cy = oy + (r.top + r.height / 2 - oy) / OPEN_ZOOM;
          return { x: cx - cw / 2, y: cy - cw / 2, w: cw, h: cw, cx, cy, src, el: (el.closest('.music-card') as HTMLElement | null) ?? el };
        })
        .filter((r) => r.cx > 40 && r.cx < w - 40 && r.cy > 40 && r.cy < h - 40);
    let cands = pick('.stage-3d .music-card .cover');
    if (cands.length < CON.length) cands = pick('.en-ghosts span');
    cands.sort((a, b) => Math.hypot(a.cx - ox, (a.cy - h * 0.47) * 1.4) - Math.hypot(b.cx - ox, (b.cy - h * 0.47) * 1.4));
    cands = cands.slice(0, CON.length);
    const stars = CON.map((p) => conXY(p, w, h));
    const [mx, my] = conXY([2.44, 3.82], w, h);
    const out: Rect[] = [];
    const taken = new Set<number>();
    stars.forEach(([sx, sy], i) => {
      // 星星沿着离星座中心的方向往外长：找方向最接近的那张
      const want = [ox + (sx - mx) * 4, h * 0.47 + (sy - my) * 3];
      let best = -1;
      let bd = Infinity;
      cands.forEach((c, k) => {
        if (taken.has(k)) return;
        const d = Math.hypot(c.cx - want[0]!, c.cy - want[1]!);
        if (d < bd) {
          bd = d;
          best = k;
        }
      });
      if (best >= 0) {
        taken.add(best);
        const c = cands[best]!;
        out[i] = { x: c.x, y: c.y, w: c.w, h: c.h, src: c.src };
        c.el.setAttribute('data-ob-hide', '');
        hiddenRef.current.push(c.el);
      } else {
        const size = Math.round(h * 0.15);
        out[i] = { x: want[0]! - size / 2, y: want[1]! - size / 2, w: size, h: size };
      }
    });
    return out;
  }, []);

  /* ---------- 四步 ---------- */
  const beat1 = useCallback(async () => {
    const t = ++tokRef.current;
    const alive = () => t === tokRef.current;
    const pre = loggedPlatforms(live.current.accounts);
    knownRef.current = pre;
    setB1({ pre, last: null, mode: 'ask', late: false });
    setBeat('b1');
    setReady(false);
    setDots(1);
    attr('data-ob', 'guide');
    attr('data-ob-dim', '');
    cam(-side(), 0, 0.98, 1500);
    attr('data-ob-near', 'right');
    await sleep(420);
    if (!alive()) return;
    live.current.onCommand({ type: 'rail', side: 'right', on: true });
    await sleep(480);
    if (!alive()) return;
    attr('data-ob-press', 'right');
    await sleep(160);
    attr('data-ob-press', null);
    live.current.onCommand({ type: 'open', panel: 'accounts' });
    await sleep(320);
    if (!alive()) return;
    attr('data-ob-near', null);
    setReady(true);
  }, [attr, cam]);

  const reveal = useCallback(async () => {
    const t = ++tokRef.current;
    const alive = () => t === tokRef.current;
    setReady(false);
    await sleep(240);
    if (!alive()) return;
    setBeat('reveal');
    setTargets(measureTargets());
    setNight('fade');
    attr('data-ob', 'reveal');
    attr('data-ob-seen', '');
    cam(0, 0, 1, 1900);
    await sleep(1800);
    if (!alive()) return;
    // 星星和真卡片同时落地：交还真卡片，星星淡出
    unhide();
    setStarsGone(true);
    await sleep(200);
    if (!alive()) return;
    void beat1();
    await sleep(900);
    setNight((n) => (n === 'fade' ? 'off' : n));
  }, [attr, cam, measureTargets, beat1, unhide]);

  const beat2 = useCallback(async () => {
    const t = ++tokRef.current;
    const alive = () => t === tokRef.current;
    setBeat('b2');
    setReady(false);
    setArrived(false);
    setDots(2);
    pickRef.current = null;
    await sleep(240);
    if (!alive()) return;
    live.current.onCommand({ type: 'close', side: 'right' });
    await sleep(200);
    if (!alive()) return;
    live.current.onCommand({ type: 'rail', side: 'right', on: false });
    cam(side(), 0, 0.98, 1600);
    await sleep(500);
    if (!alive()) return;
    attr('data-ob-near', 'left');
    await sleep(420);
    if (!alive()) return;
    live.current.onCommand({ type: 'rail', side: 'left', on: true });
    await sleep(480);
    if (!alive()) return;
    const logged = loggedPlatforms(live.current.accounts).length > 0;
    attr('data-ob-press', logged ? 'left-1' : 'left-2');
    await sleep(160);
    attr('data-ob-press', null);
    live.current.onCommand({ type: 'open', panel: logged ? 'playlists' : 'import' });
    await sleep(320);
    if (!alive()) return;
    attr('data-ob-near', null);
    setReady(true);
  }, [attr, cam]);

  const beat3 = useCallback(async () => {
    const t = ++tokRef.current;
    const alive = () => t === tokRef.current;
    setBeat('b3');
    setReady(false);
    setDots(3);
    await sleep(240);
    if (!alive()) return;
    live.current.onCommand({ type: 'close', side: 'left' });
    await sleep(200);
    if (!alive()) return;
    live.current.onCommand({ type: 'rail', side: 'left', on: false });
    attr('data-ob-dim', '');
    cam(0, 0, 1, 1500);
    await sleep(700);
    if (!alive()) return;
    setReady(true);
    await sleep(1100);
    const lit: string[] = [];
    for (const s of ['left', 'right', 'top'] as const) {
      if (!alive()) return;
      lit.push(s);
      attr('data-ob-near', lit.join(' '));
      setLabels((l) => ({ ...l, [s]: true }));
      await sleep(750);
    }
  }, [attr, cam]);

  const beat4 = useCallback(() => {
    ++tokRef.current;
    setBeat('b4');
    setDots(4);
    setLabels({ left: false, right: false, top: false });
    setPraise(null);
    attr('data-ob-near', null);
  }, [attr]);

  /** 收尾 / 跳过：镜头回正、真界面交还给用户，1.3s 后撤掉引导的所有东西。 */
  const wrapUp = useCallback(
    async (next: ObFinishNext, skipped: boolean) => {
      const t = ++tokRef.current;
      markOnboardingDone();
      setSkipOpen(false);
      setSkipShown(false);
      setReady(false);
      setDots(0);
      setLabels({ left: false, right: false, top: false });
      setPraise(null);
      attr('data-ob-near', null);
      attr('data-ob-press', null);
      attr('data-ob-dim', null);
      if (skipped) {
        unhide();
        live.current.onCommand({ type: 'close', side: 'both' });
        live.current.onCommand({ type: 'rail', side: 'left', on: false });
        live.current.onCommand({ type: 'rail', side: 'right', on: false });
        setNight((n) => (n === 'on' ? 'fade' : n));
        setStarsGone(true);
      }
      attr('data-ob', 'reveal');
      attr('data-ob-seen', '');
      cam(0, 0, 1, 1200);
      live.current.onFinish(next);
      if (skipped) live.current.onToast(SKIP_TOAST);
      await sleep(1300);
      if (t !== tokRef.current) return;
      cleanup();
    },
    [attr, cam, cleanup, unhide],
  );

  const onAct = useCallback(
    (act: ObActKey) => {
      switch (act) {
        case 'start':
          void reveal();
          return;
        case 'later':
          setB1((s) => ({ ...s, mode: 'later' }));
          return;
        case 'more':
          setB1((s) => ({ ...s, mode: 'more', last: null }));
          live.current.onCommand({ type: 'open', panel: 'accounts' });
          return;
        case 'next':
          if (beat === 'b1') void beat2();
          else if (beat === 'b2') void beat3();
          else if (beat === 'b3') beat4();
          return;
        case 'finish':
          void wrapUp(null, false);
          return;
        case 'finish-list':
          void wrapUp('list', false);
          return;
        case 'finish-connect':
          void wrapUp('connect', false);
      }
    },
    [beat, reveal, beat2, beat3, beat4, wrapUp],
  );

  /* ---------- 第 1 步：跟着真实账号状态走 ---------- */
  useEffect(() => {
    if (beat !== 'b1') return;
    const now = loggedPlatforms(accounts);
    const added = now.filter((p) => !knownRef.current.includes(p));
    knownRef.current = now;
    if (added.length) setB1((s) => ({ ...s, last: added[added.length - 1]!, mode: 'ask', late: false }));
  }, [beat, accounts]);

  // Spotify 自检超过 20 秒还没结论：不让用户干等
  const spotifyChecking = beat === 'b1' && accounts.spotify?.loggedIn && accounts.spotify.directPlay === 'checking';
  useEffect(() => {
    if (!spotifyChecking) return;
    const id = window.setTimeout(() => setB1((s) => ({ ...s, late: true })), 20000);
    return () => window.clearTimeout(id);
  }, [spotifyChecking]);

  /* ---------- 第 2 步：用户真的导入了 → 封面飞进星云 → 「到了」 ---------- */
  useEffect(() => {
    if (beat !== 'b2') return;
    const onDown = (e: PointerEvent) => {
      const row = (e.target as HTMLElement | null)?.closest?.('.sd-panel.sd-left .pl-row');
      const cv = row?.querySelector<HTMLElement>('.cv');
      if (!cv) return;
      const img = cv.tagName === 'IMG' ? (cv as HTMLImageElement) : cv.querySelector('img');
      const r = cv.getBoundingClientRect();
      pickRef.current = img?.src ? { src: img.src, rect: { x: r.left, y: r.top, w: r.width, h: r.height }, at: Date.now() } : null;
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [beat]);

  const wasImporting = useRef(importing);
  useEffect(() => {
    const was = wasImporting.current;
    wasImporting.current = importing;
    if (beat !== 'b2' || arrived || !importing || was) return;
    const t = ++tokRef.current;
    const pick = pickRef.current && Date.now() - pickRef.current.at < 6000 ? pickRef.current : null;
    setReady(false);
    attr('data-ob-dim', null);
    if (pick) {
      setFlyer({ src: pick.src, rect: pick.rect, phase: 'from' });
      requestAnimationFrame(() => requestAnimationFrame(() => setFlyer((f) => (f ? { ...f, phase: 'to' } : f))));
      window.setTimeout(() => setFlyer((f) => (f ? { ...f, phase: 'gone' } : f)), 860);
      window.setTimeout(() => setFlyer(null), 1300);
    }
    void sleep(2000).then(() => {
      if (t !== tokRef.current) return;
      setArrived(true);
      attr('data-ob-dim', '');
      setReady(true);
    });
  }, [importing, beat, arrived, attr]);

  /* ---------- 第 3 步：用户真的碰了边缘 ---------- */
  const prevEdge = useRef(edge);
  useEffect(() => {
    const prev = prevEdge.current;
    prevEdge.current = edge;
    if (beat !== 'b3') return;
    const hit = (['left', 'right', 'top'] as const).find((k) => edge[k] && !prev[k]);
    if (!hit) return;
    setPraise(hit);
    const id = window.setTimeout(() => setPraise((p) => (p === hit ? null : p)), 1400);
    return () => window.clearTimeout(id);
  }, [edge, beat]);

  /* ---------- 文案：内容一变就淡出再淡入 ---------- */
  const desired = useMemo<ObCopy | null>(() => {
    if (!beat || beat === 'reveal' || !ready) return null;
    return copyFor({ beat: beat === 'b2' && arrived ? 'b2-arrived' : beat, accounts, songCount, b1 });
  }, [beat, ready, arrived, accounts, songCount, b1]);
  const [shown, setShown] = useState<ObCopy | null>(null);
  const [copyOut, setCopyOut] = useState(true);
  const desiredId = desired ? copyId(desired) : '';
  const shownId = shown ? copyId(shown) : '';
  useEffect(() => {
    if (desiredId === shownId && desired) {
      setCopyOut(false);
      return;
    }
    const wasOut = copyOut;
    setCopyOut(true);
    if (!desired) return;
    const id = window.setTimeout(() => {
      setShown(desired);
      setCopyOut(false);
    }, shown && !wasOut ? 220 : 0);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desiredId]);

  // 文案身后的暗影跟着文案走
  useLayoutEffect(() => {
    const el = appEl();
    if (!el || !shown) return;
    const [x, y] = SHADE_AT[shown.pos];
    el.style.setProperty('--ob-shx', `${x}vw`);
    el.style.setProperty('--ob-shy', `${y}vh`);
  }, [shown, appEl]);

  /* ---------- 跳过（两段式） ---------- */
  const openSkip = useCallback(() => {
    setQuip((q) => q + 1);
    setSkipOpen(true);
    window.setTimeout(() => skipNoRef.current?.focus(), 50);
  }, []);
  const closeSkip = useCallback(() => setSkipOpen(false), []);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !skipShown) return;
      if (skipOpen) {
        closeSkip();
        return;
      }
      // 侧面板开着时 Esc 归面板（SideDock 自己关）；别的浮层开着时也不抢
      if (document.querySelector('.sd-panel.is-open, .info-overlay, .ctx-menu, .login-sheet')) return;
      openSkip();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, skipShown, skipOpen, openSkip, closeSkip]);

  if (!active) return null;

  const pts = CON.map((p) => conXY(p, vp.w, vp.h));
  const copy = shown;

  return (
    <>
      {night !== 'off' && (
        <div className={`ob-night${night === 'fade' ? ' is-fading' : ''}`} aria-hidden="true">
          {DUST.map((d, i) => (
            <i
              key={i}
              style={{ left: d.left, top: d.top, width: d.size, height: d.size, '--o': d.o, '--t': d.t, animationDelay: d.d } as CSSProperties}
            />
          ))}
        </div>
      )}
      {(beat === 'open' || beat === 'reveal' || night !== 'off') && (
        <div className="ob-sky" aria-hidden="true">
          <svg className={`ob-lines${linesDrawn ? ' is-drawn' : ''}${targets || starsGone ? ' is-gone' : ''}`} viewBox={`0 0 ${vp.w} ${vp.h}`}>
            {CON_EDGES.map(([a, b], k) => (
              <line
                key={k}
                pathLength={1}
                x1={pts[a]![0]}
                y1={pts[a]![1]}
                x2={pts[b]![0]}
                y2={pts[b]![1]}
                style={{ transitionDelay: `${k * 130}ms` }}
              />
            ))}
          </svg>
          {pts.map(([x, y], i) => {
            const d = i === 0 ? 7.2 : 3.9;
            const t = targets?.[i];
            const st = t
              ? { '--x': `${t.x}px`, '--y': `${t.y}px`, '--w': `${t.w}px`, '--h': `${t.h}px`, ...(t.src ? { backgroundImage: `url("${t.src}")` } : null) }
              : { '--x': `${x - d / 2}px`, '--y': `${y - d / 2}px`, '--w': `${d}px`, '--h': `${d}px` };
            return (
              <i
                key={i}
                className={`ob-star${i < starsOn ? ' is-on' : ''}${t ? (t.src ? ' is-card is-cover' : ' is-card') : ''}${starsGone ? ' is-gone' : ''}`}
                style={{ ...st, '--halo': `${d * 6.2}px` } as CSSProperties}
              />
            );
          })}
        </div>
      )}

      <div className={`ob-shade${copy && !copyOut ? ' is-on' : ''}`} aria-hidden="true" />
      {copy && (
        <div
          key={copyId(copy)}
          className={`ob-copy${copyOut ? ' is-out' : ''}`}
          data-pos={copy.pos}
          role="dialog"
          aria-live="polite"
          aria-label="新手引导"
        >
          <h2>
            {copy.h.split('\n').map((line, i) => (
              <span key={i}>
                {i > 0 && <br />}
                {line}
              </span>
            ))}
          </h2>
          {copy.p && (
            <p>
              {copy.p.split('\n').map((line, i) => (
                <span key={i}>
                  {i > 0 && <br />}
                  {line}
                </span>
              ))}
            </p>
          )}
          {copy.small && <p className={`ob-small${copy.wait ? ' is-wait' : ''}`}>{copy.small}</p>}
          <div className="ob-acts">
            {copy.acts.map((a) => (
              <button key={a.act + a.label} type="button" className={`ob-btn ob-btn--${a.kind}`} disabled={copyOut} onClick={() => onAct(a.act)}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`ob-dots${dots ? '' : ' is-hidden'}`} aria-hidden="true">
        {[1, 2, 3, 4].map((n) => (
          <i key={n} className={n === dots ? 'is-on' : ''} />
        ))}
      </div>

      {(['left', 'right', 'top'] as const).map((s) => (
        <div
          key={s}
          className={`ob-label glass-g3 ob-label--${s}${labels[s] ? ' is-on' : ''}${edge[s] ? ' is-pushed' : ''}`}
          aria-hidden="true"
        >
          {praise === s ? '对，就是这样' : s === 'left' ? '歌单 · 导入' : s === 'right' ? '账号 · 设置' : '搜索'}
        </div>
      ))}

      {flyer && (
        <img
          className="ob-flyer"
          data-phase={flyer.phase}
          src={flyer.src}
          alt=""
          draggable={false}
          style={
            (flyer.phase === 'from'
              ? { '--x': `${flyer.rect.x}px`, '--y': `${flyer.rect.y}px`, '--w': `${flyer.rect.w}px` }
              : { '--x': `${vp.w / 2 - vp.h * 0.1}px`, '--y': `${vp.h * 0.45 - vp.h * 0.1}px`, '--w': `${vp.h * 0.2}px` }) as CSSProperties
          }
        />
      )}

      <button
        type="button"
        className={`ob-skip${skipShown && !skipOpen ? '' : ' is-hidden'}${winButtons ? ' is-beside-win' : ''}`}
        onClick={openSkip}
        tabIndex={skipShown && !skipOpen ? 0 : -1}
      >
        跳过引导
      </button>
      <div
        className={`ob-skipc glass-g3${skipOpen ? ' is-open' : ''}${winButtons ? ' is-beside-win' : ''}`}
        role="dialog"
        aria-label="确认跳过"
        aria-hidden={!skipOpen}
      >
        <h4>真的要跳过吗？</h4>
        <p className="ob-quip">{SKIP_QUIPS[(quip - 1 + SKIP_QUIPS.length) % SKIP_QUIPS.length]}</p>
        <div className="ob-skipc-acts">
          <button type="button" className="ob-btn ob-btn--text" tabIndex={skipOpen ? 0 : -1} onClick={() => void wrapUp(null, true)}>
            跳过
          </button>
          <button ref={skipNoRef} type="button" className="ob-btn ob-btn--primary" tabIndex={skipOpen ? 0 : -1} onClick={closeSkip}>
            再陪我看看
          </button>
        </div>
        <p className="ob-back-tip">反悔了也行：设置 › 外观，最下面能再看一遍。</p>
      </div>
    </>
  );
}
