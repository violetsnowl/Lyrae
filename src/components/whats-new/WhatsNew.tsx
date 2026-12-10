import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { closeWhatsNew, releaseUrl, useWhatsNew, type WhatsNewNotes } from '../../lib/whatsNew';
import '../onboarding/onboarding.css';
import './whats-new.css';

/**
 * 「更新了这些」卡片（NEBULA_UI_SYSTEM §9.13）：更新后第一次打开，启动稳下来约 1.1s 后从中间浮现，
 * 条目像星点一样依次亮起；「关闭」/ Esc / 点卡外收起（上浮、虚化散开，和一次性提示同一套收法）。
 * 「完整说明」在浏览器打开这一版的发布页。新手引导在播时不出现。
 */
type Phase = 'pre' | 'on' | 'out';
const SHOW_DELAY = 1100;
const OUT_MS = 700;

export function WhatsNew({ blocked }: { blocked: boolean }) {
  const notes = useWhatsNew();
  const [cur, setCur] = useState<WhatsNewNotes | null>(null);
  const [phase, setPhase] = useState<Phase>('pre');
  const okRef = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);

  useEffect(() => {
    if (!notes || blocked) return;
    const id = window.setTimeout(
      () => {
        closing.current = false;
        setCur(notes);
        setPhase('pre');
        requestAnimationFrame(() => requestAnimationFrame(() => setPhase('on')));
      },
      notes.preview ? 160 : SHOW_DELAY,
    );
    return () => window.clearTimeout(id);
  }, [notes, blocked]);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    setPhase('out');
    window.setTimeout(() => {
      setCur(null);
      closeWhatsNew();
    }, OUT_MS);
  };

  useEffect(() => {
    if (phase !== 'on') return;
    okRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  if (!cur) return null;
  const openFull = () => {
    const url = releaseUrl(cur.version);
    const api = window.nebulaAPI;
    if (api?.openExternal) void api.openExternal(url);
    else window.open(url, '_blank', 'noopener');
  };
  return (
    <>
      <div className={`wn-veil is-${phase}`} onPointerDown={close} aria-hidden="true" />
      <section className={`wn-card glass-g3 is-${phase}`} role="dialog" aria-labelledby="wn-title">
        <p className="wn-eyebrow">Lyrae {cur.version}</p>
        <h2 id="wn-title">更新了这些</h2>
        <ul className="wn-list">
          {cur.items.map((it, i) => (
            <li key={it.title} style={{ '--i': i } as CSSProperties}>
              <b>{it.title}</b>
              <span>{it.text}</span>
            </li>
          ))}
        </ul>
        <div className="wn-acts">
          <button type="button" className="ob-btn ob-btn--text" onClick={openFull}>
            完整说明
          </button>
          <button type="button" ref={okRef} className="ob-btn ob-btn--primary" onClick={close}>
            关闭
          </button>
        </div>
      </section>
    </>
  );
}
