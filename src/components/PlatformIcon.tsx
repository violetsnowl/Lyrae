import type { CSSProperties } from 'react';
import { platformMeta } from './platforms';

interface PlatformIconProps {
  id: string;
  size?: number;
  className?: string;
}

/**
 * 9 音乐平台统一单色矢量符号（24×24、1.65 线宽，1.0 视觉方案「素墨微染 B」定稿）：
 * 继承 currentColor，静置纯素单色；组件容器按需在悬停或选中态将 color 切为 var(--pf-soft)。
 */
export function PlatformIcon({ id, size = 16, className }: PlatformIconProps) {
  const meta = platformMeta(id);
  const style = { '--pf-soft': meta.soft } as CSSProperties;
  const cls = className ? `pf-icon ${className}` : 'pf-icon';

  switch (id) {
    case 'netease':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12.6 4.2c-4.5.3-8.1 4-8.1 8.6 0 4.5 3.6 8 8.2 8 4.4 0 7.6-3.1 7.6-7.1 0-3.2-2.4-5.6-5.5-5.6-2.5 0-4.3 1.7-4.3 4 0 1.8 1.3 3.1 3 3.1 1.6 0 2.7-1.1 2.7-2.6 0-1.1-.6-2-1.6-2.3" />
          <path d="M13.5 3.4l-.8 9.2" />
        </svg>
      );
    case 'qq':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19.8 10.6a8.2 8.2 0 1 1-4.8-6.4" />
          <path d="M13 15.2V6.8l4.4-1.1v2.6l-4.4 1.1" />
          <circle cx="10.6" cy="15.4" r="2.3" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'kugou':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8.6" />
          <path d="M9.6 7.8v8.4" />
          <path d="M15.4 8l-5.2 4.1 5.4 4.1" />
        </svg>
      );
    case 'kuwo':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.2 14.2c1.2-3.2 2.4-3.2 3.6 0s2.4 3.2 3.6 0 2.4-8.4 3.6-4.2 2.4 8.4 4.8 2" />
        </svg>
      );
    case 'bodian':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.5 5.2v9.6" />
          <circle cx="12.5" cy="14.6" r="4" />
          <circle cx="17.8" cy="7" r="1.7" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'qishui':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12.2 16.4V5.6c0-.5.4-.9.9-.8 2.2.4 3.9 1.6 4.7 3.2" />
          <circle cx="9.4" cy="16.6" r="2.9" />
          <circle cx="18.2" cy="12.2" r="1.4" />
          <circle cx="16.4" cy="16.6" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'spotify':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8.6" />
          <path d="M7.6 9.8c2.9-.8 6.4-.5 9.1.9" />
          <path d="M8.5 13c2.3-.6 5-.4 7.2.7" />
          <path d="M9.4 16c1.7-.4 3.7-.2 5.3.5" />
        </svg>
      );
    case 'ytmusic':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8.6" />
          <circle cx="12" cy="12" r="5.6" strokeOpacity="0.45" />
          <path d="M10.5 9.5l4.4 2.5-4.4 2.5V9.5z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'applemusic':
      return (
        <svg className={cls} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 17V6.6l9-2V15" />
          <path d="M9.5 9.6l9-2" />
          <ellipse cx="7.4" cy="17.2" rx="2.3" ry="1.8" fill="currentColor" stroke="none" />
          <ellipse cx="16.4" cy="15.2" rx="2.3" ry="1.8" fill="currentColor" stroke="none" />
        </svg>
      );
    default:
      return null;
  }
}
