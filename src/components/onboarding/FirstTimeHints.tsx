import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { markTip, useOnboarding } from '../../lib/onboarding';
import './onboarding.css';

/**
 * 引导之后的两条一次性提示（NEBULA_UI_SYSTEM §9.12），各只出现一次：
 *   - 第一次放歌 1.1s 后，播放条封面正上方：「点封面，歌词会铺满整个屏幕。」6.5s
 *   - 第一次进入聆听 0.9s 后，画面中下：「鼠标停一会儿，星云就让开了。动一下，就回来。」7s
 * 只在引导的开发者开关打开、引导已经完成、当前没在播引导时工作。
 */
export function FirstTimeHints({ appRef, enabled, playing }: { appRef: RefObject<HTMLElement>; enabled: boolean; playing: boolean }) {
  const ob = useOnboarding();
  const [hint, setHint] = useState<{ text: string; style: CSSProperties } | null>(null);
  const [on, setOn] = useState(false);
  const hideTimer = useRef(0);

  const show = (text: string, style: CSSProperties, ms: number) => {
    setHint({ text, style });
    setOn(false);
    requestAnimationFrame(() => requestAnimationFrame(() => setOn(true)));
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setOn(false), ms);
  };
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const coverDue = enabled && !ob.tips.cover && playing;
  useEffect(() => {
    if (!coverDue) return;
    const id = window.setTimeout(() => {
      const cv = document.querySelector<HTMLElement>('.player-surface .bp-cover');
      if (!cv) return;
      const r = cv.getBoundingClientRect();
      if (!r.width) return;
      markTip('cover');
      show('点封面，歌词会铺满整个屏幕。', { left: Math.max(12, r.left - 6), bottom: window.innerHeight - r.top + 14 }, 6500);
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
          show('鼠标停一会儿，星云就让开了。动一下，就回来。', { left: '50%', top: '61%', translate: '-50% 0' }, 7000);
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
  return (
    <div className={`ob-hint glass-g3${on ? ' is-on' : ''}`} style={hint.style} role="status">
      {hint.text}
    </div>
  );
}
