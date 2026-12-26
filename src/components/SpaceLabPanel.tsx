import { memo, useEffect } from 'react';
import { rerollSpread, runSpaceCommand, setSpaceLab, useSpaceLab, type StageLayout, type StageSpread } from '../lib/space/lab';
import { useToneProgress } from '../lib/space/tone';
import { replayOnboarding, setOnboardingEnabled, useOnboarding } from '../lib/onboarding';
import { previewWhatsNew } from '../lib/whatsNew';
import './space-lab.css';

/**
 * 舞台实验室（#133 原型 → #134）：开发者面板，默认隐藏，Ctrl+Shift+M 开关。
 * 排法正式入口在「设置 › 外观 › 星云怎么排」；这里另外能调透镜和倾角。
 * 第二行「封面怎么摆」用于对照均匀 / 错落（现版）/ 错落（新版），并支持一键重骰大小格局。
 */
const MODES: { v: StageLayout; label: string; hint: string }[] = [
  { v: 'chroma', label: '按颜色', hint: '横向沿彩虹走，纵向由暗到鲜艳（默认）' },
  { v: 'cluster', label: '按歌手', hint: '同一位歌手的歌聚成一团，星团均匀散开；单曲歌手按颜色排在空隙里' },
  { v: 'random', label: '随机', hint: '不按歌手也不按颜色，每次打开重新撒一遍' },
];

const SPREADS: { v: StageSpread; label: string; hint: string }[] = [
  { v: 'even', label: '均匀', hint: '每张一样大，越靠中心越大（默认）' },
  { v: 'stagger', label: '错落 · 现版', hint: '二阶大小：每一小片挑一张当门面放大，其余统一基础尺寸；正在放的也会长大' },
  { v: 'rhythm', label: '错落 · 新版', hint: '四阶黄金韵律：主峰 / 肩峰 / 基准 / 伴星递进，兼顾低饱和美学、大星团多主峰与大疏小密' },
];

export const SpaceLabPanel = memo(function SpaceLabPanel({ songCount }: { songCount: number }) {
  const lab = useSpaceLab();
  const tones = useToneProgress();
  const onboarding = useOnboarding();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyM') {
        e.preventDefault();
        setSpaceLab({ open: !lab.open });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lab.open]);

  if (!lab.open) return null;
  const hint = MODES.find((m) => m.v === lab.mode)!.hint;
  const sampling = tones.total > 0 && tones.done < tones.total;

  return (
    <section className="space-lab glass-g3" aria-label="舞台实验室" onPointerDown={(e) => e.stopPropagation()}>
      <header className="sl-head">
        <h2>舞台实验室</h2>
        <button type="button" className="sl-x" aria-label="关闭" onClick={() => setSpaceLab({ open: false })}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
            <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
          </svg>
        </button>
      </header>

      <div className="sl-seg" role="group" aria-label="主舞台布局">
        {MODES.map((m) => (
          <button key={m.v} type="button" aria-pressed={lab.mode === m.v} onClick={() => setSpaceLab({ mode: m.v })}>
            {m.label}
          </button>
        ))}
      </div>
      <p className="sl-hint">{hint}</p>
      <div className="sl-seg" role="group" aria-label="封面怎么摆">
        {SPREADS.map((m) => (
          <button key={m.v} type="button" aria-pressed={lab.spread === m.v} onClick={() => setSpaceLab({ spread: m.v })}>
            {m.label}
          </button>
        ))}
      </div>
      <p className="sl-hint">{SPREADS.find((m) => m.v === lab.spread)!.hint}</p>
      {lab.spread !== 'even' && (
        <div className="sl-reroll">
          <button type="button" onClick={rerollSpread}>
            重骰大小{lab.spreadSeed > 0 ? ` · #${lab.spreadSeed}` : ''}
          </button>
          {lab.spreadSeed > 0 && (
            <button type="button" className="sl-reroll-reset" onClick={() => setSpaceLab({ spreadSeed: 0 })}>
              还原默认
            </button>
          )}
        </div>
      )}

      <div className="sl-body">
        <label className="sl-row">
          <span>透镜</span>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            value={lab.lens}
            onChange={(e) => setSpaceLab({ lens: Number(e.target.value) })}
          />
          <em>{lab.lens === 0 ? '关' : `×${(1 + lab.lens).toFixed(2)}`}</em>
        </label>
        <label className="sl-row">
          <span>倾角</span>
          <input
            type="range"
            min={0}
            max={20}
            step={1}
            value={lab.tilt}
            onChange={(e) => setSpaceLab({ tilt: Number(e.target.value) })}
          />
          <em>{lab.tilt}°</em>
        </label>
        <button type="button" className="sl-row sl-tg" aria-pressed={lab.tint} onClick={() => setSpaceLab({ tint: !lab.tint })}>
          <span>环境色跟随镜头</span>
          <i aria-hidden="true" />
        </button>
        <button type="button" className="sl-row sl-tg" aria-pressed={lab.lyricShape} onClick={() => setSpaceLab({ lyricShape: !lab.lyricShape })}>
          <span>漫游歌词随段落起伏</span>
          <i aria-hidden="true" />
        </button>
        <div className="sl-row">
          <span>聆听时的舞台</span>
        </div>
        <div className="sl-seg" role="group" aria-label="聆听时的舞台">
          {(
            [
              ['roam', '漫游歌词'],
              ['page', '版面'],
              ['travel', '穿行'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={lab.stageMode === v} onClick={() => setSpaceLab({ stageMode: v })}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="sl-row sl-tg" aria-pressed={onboarding.enabled} onClick={() => setOnboardingEnabled(!onboarding.enabled)}>
          <span>新手引导（关掉后引导和相关提示都不出现）</span>
          <i aria-hidden="true" />
        </button>
        <div className="sl-actions">
          <button type="button" onClick={() => runSpaceCommand('focusCurrent')}>
            回到正在播放
          </button>
          {onboarding.enabled && (
            <button
              type="button"
              onClick={() => {
                setSpaceLab({ open: false });
                replayOnboarding();
              }}
            >
              现在播一遍引导
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSpaceLab({ open: false });
              previewWhatsNew();
            }}
          >
            现在弹一次更新说明
          </button>
        </div>
      </div>

      <footer className="sl-foot">
        {sampling
          ? `正在给封面取色 ${tones.done} / ${tones.total}（第一次要等一会儿，取完 A 会重新排一次）`
          : `${songCount} 首 · 最远缩到封面还认得出 · 排法和聆听舞台也可以在「设置」里换`}
      </footer>
    </section>
  );
});
