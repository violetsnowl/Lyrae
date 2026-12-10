import { useEffect, useState } from 'react';
import type { Track } from '../../lib/catalog';
import { claimFoyerNotes } from '../../lib/onboarding';
import type { EmptyPhase } from '../EmptyNebula';
import './foyer.css';

function greeting(hour: number) {
  if (hour < 5 || hour >= 23) return '夜里适合慢一点的歌';
  if (hour < 11) return '用一首歌开始今天';
  if (hour < 18) return '给今天留一首歌';
  return '今晚，想听点什么';
}

function Arrow({ play }: { play?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill={play ? 'currentColor' : 'none'}
    stroke={play ? 'none' : 'currentColor'} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={play ? 'M8 5v14l11-7z' : 'M5 12h13m-5-5 5 5-5 5'} />
  </svg>;
}

type Props = {
  phase: EmptyPhase;
  song: Track | null;
  onResume: () => void;
  onMain?: () => void;
  onFlow?: () => void;
  onImport: () => void;
  onLogin: () => void;
};

/** 门厅注释（NEBULA_UI_SYSTEM §9.12）：新手引导完成后的前 3 次门厅，给两种去处各配一句说明，不说谜语。 */
const NOTE: Record<string, string> = {
  进入星流: '按你的口味，一首接一首',
  进入星云: '你的歌铺成一片，随手点着听',
};

function Note({ on, label }: { on: boolean; label: string }) {
  return on && NOTE[label] ? <small className="foyer-note">{NOTE[label]}</small> : null;
}

export function Foyer({ phase, song, onResume, onMain, onFlow, onImport, onLogin }: Props) {
  const [welcome] = useState(() => greeting(new Date().getHours()));
  const [brokenArt, setBrokenArt] = useState('');
  const primary = onFlow ? { label: '进入星流', action: onFlow }
    : onMain ? { label: '进入星云', action: onMain } : { label: '导入音乐', action: onImport };
  // 门厅里真有「进入星流 / 进入星云」时才来问（这次启动只算一次），没有可注释的入口时不占次数
  const hasNoteTarget = !!NOTE[primary.label] || !!(onFlow && song) || !!(onMain && (song || primary.action !== onMain));
  const [notes, setNotes] = useState(false);
  useEffect(() => {
    if (hasNoteTarget && phase !== 'off') setNotes(claimFoyerNotes());
  }, [hasNoteTarget, phase]);
  if (phase === 'off') return null;
  const leaving = phase === 'leaving';
  const primaryNote = notes && !!NOTE[primary.label];
  return <section className="foyer" aria-labelledby="foyer-title" aria-hidden={leaving || undefined}>
    <div className="foyer-copy">
      <h1 id="foyer-title">{welcome}</h1>
      {song ? <button className="foyer-resume" type="button" disabled={leaving} onClick={onResume}>
        {song.cover && brokenArt !== song.cover && <img src={song.cover} onError={() => setBrokenArt(song.cover ?? '')} alt="" draggable={false} />}
        <span className="foyer-resume-copy">
          <span className="foyer-action-label">继续播放 <Arrow play /></span>
          <span className="foyer-song">{song.title}</span>
          {song.artist && <span className="foyer-artist">{song.artist}</span>}
        </span>
      </button> : <button className={`foyer-primary${primaryNote ? ' has-note' : ''}`} type="button" disabled={leaving} onClick={primary.action}>
        {primaryNote ? <span className="foyer-primary-label">{primary.label} <Arrow /></span> : <>{primary.label} <Arrow /></>}
        <Note on={notes} label={primary.label} />
      </button>}
      <div className={`foyer-links${notes ? ' has-notes' : ''}`}>
        {onFlow && song && <button type="button" disabled={leaving} onClick={onFlow}>进入星流<Note on={notes} label="进入星流" /></button>}
        {onMain && (song || primary.action !== onMain) && <button type="button" disabled={leaving} onClick={onMain}>进入星云<Note on={notes} label="进入星云" /></button>}
        {!onMain && onFlow && <button type="button" disabled={leaving} onClick={onImport}>导入音乐</button>}
        {!onMain && !onFlow && <button type="button" disabled={leaving} onClick={onLogin}>连接音乐平台</button>}
      </div>
    </div>
  </section>;
}
