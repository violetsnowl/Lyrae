import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { markTip, useOnboarding } from '../../lib/onboarding';
import './onboarding.css';

/**
 * 引导之后的两条一次性提示（NEBULA_UI_SYSTEM §9.12），各只出现一次：
 *   - 第一次放歌 1.1s 后，播放条封面正上方：「点封面，歌词会铺满整个屏幕。」
 *     用户点了封面就收起；没点的话 6.5s 后自己淡掉。
 *   - 第一次进入聆听 0.9s 后，画面中下：「鼠标停一会儿，星云就让开了。动一下，就回来。」
 *     用户动鼠标、星云回来后再停 0.8s 收起（至少显示 1.6s，保证看清）；一直不动的话 7s 后自己淡掉。
 * 照着做了的收起是轻轻上浮、虚化散开（is-done）；超时是原地慢慢淡掉（is-gone）。
 * 只在引导已经完成、当前没在播引导时工作。
 */
type Kind = 'cover' | 'listen';
type Phase = 'pre' | 'on' | 'done' | 'gone';

const STAY: Record<Kind, number> = { cover: 6500, listen: 7000 };
const LISTEN_MIN = 1600;
const LISTEN_LINGER = 800;
const OUT_MS = 800;

export function FirstTimeHints({ appRef, enabled, playing }: { appRef: RefObject<HTMLElement>; enabled: boolean; playing: boolean }) {
  const ob = useOnboarding();
  const [hint, setHint] = useState<{ kind: Kind; text: string; style: CSSProperties } | null>(null);
  const [phase, setPhase] = useState<Phase>('pre');
  const shownAt = useRef(0);
  const busy = useRef(false);
  busy.current = !!hint;
  const queued = useRef(0);
  useEffect(() => () => window.clearTimeout(queued.current), []);

  const show = (kind: Kind, text: string, style: CSSProperties) => {
    // 上一条还在（比如放歌后一直没动、直接进了聆听）：先让它原地淡掉，再出新的，不硬换
    if (busy.current) {
      setPhase('gone');
      window.clearTimeout(queued.current);
      queued.current = window.setTimeout(() => show(kind, text, style), OUT_MS + 120);
      return;
    }
    busy.current = true;
    setHint({ kind, text, style });
    setPhase('pre');
    shownAt.current = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => setPhase('on')));
  };

  // 显示中：超时自己淡掉；收起动画播完再卸载
  useEffect(() => {
    if (!hint) return;
    if (phase === 'on') {
      const id = window.setTimeout(() => setPhase('gone'), STAY[hint.kind]);
      return () => window.clearTimeout(id);
    }
    if (phase === 'done' || phase === 'gone') {
      const id = window.setTimeout(() => setHint(null), OUT_MS + 60);
      return () => window.clearTimeout(id);
    }
  }, [hint, phase]);

  // 照着做了就收：点封面立刻收；聆听里动鼠标（星云回来）再停一会儿收
  useEffect(() => {
    if (!hint || phase !== 'on') return;
    if (hint.kind === 'cover') {
      const onDown = (e: PointerEvent) => {
        if ((e.target as Element | null)?.closest?.('.player-surface .bp-cover')) setPhase('done');
      };
      document.addEventListener('pointerdown', onDown, true);
      return () => document.removeEventListener('pointerdown', onDown, true);
    }
    const el = appRef.current;
    if (!el) return;
    let t = 0;
    const check = () => {
      if (el.hasAttribute('data-listen') || t) return;
      const wait = Math.max(LISTEN_LINGER, LISTEN_MIN - (performance.now() - shownAt.current));
      t = window.setTimeout(() => setPhase('done'), wait);
    };
    const mo = new MutationObserver(check);
    mo.observe(el, { attributes: true, attributeFilter: ['data-listen'] });
    check();
    return () => {
      mo.disconnect();
      window.clearTimeout(t);
    };
  }, [hint, phase, appRef]);

  const coverDue = enabled && !ob.tips.cover && playing;
  useEffect(() => {
    if (!coverDue) return;
    const id = window.setTimeout(() => {
      const cv = document.querySelector<HTMLElement>('.player-surface .bp-cover');
      if (!cv) return;
      const r = cv.getBoundingClientRect();
      if (!r.width) return;
      markTip('cover');
      show('cover', '点封面，歌词会铺满整个屏幕。', { left: Math.max(12, r.left - 6), bottom: window.innerHeight - r.top + 14 });
    }, 1100);
    return () => window.clearTimeout(id);
  }, [coverDue]);

  const listenDue = enabled && !ob.tips.listen;
  useEffect(() => {
    const el = appRef.current;
    if (!listenDue || !el) return;
    let t = 0;
    const check = () => {
      if (el.hasAttribute('data-listen')) {
        if (t) return;
        t = window.setTimeout(() => {
          t = 0;
          if (!el.hasAttribute('data-listen')) return;
          markTip('listen');
          show('listen', '鼠标停一会儿，星云就让开了。动一下，就回来。', { left: '50%', top: '61%', translate: '-50% 0' });
        }, 900);
      } else if (t) {
        window.clearTimeout(t);
        t = 0;
      }
    };
    const mo = new MutationObserver(check);
    mo.observe(el, { attributes: true, attributeFilter: ['data-listen'] });
    check();
    return () => {
      mo.disconnect();
      window.clearTimeout(t);
    };
  }, [listenDue, appRef]);

  if (!hint) return null;
  const cls = phase === 'on' ? ' is-on' : phase === 'done' ? ' is-done' : phase === 'gone' ? ' is-gone' : '';
  return (
    <div className={`ob-hint glass-g3${cls}`} style={hint.style} role="status" data-hint={hint.kind}>
      {hint.text}
    </div>
  );
}
