import { useCallback, useEffect, useRef, useState } from 'react';
import { loadBackground, saveBackground, wallpaperIdOf, type BackgroundSetting } from '../../lib/backgrounds';
import { hasDesktopAPI } from '../../lib/playlist/ipcClient';
import type { CoverBgMode } from '../../lib/backgrounds';
import { DEFAULT_AMBIENT, PRESET_AMBIENT, applyAmbient, sampleMedia } from '../../lib/bgSampler';
import { SILVER_BLUE } from '../../lib/coverColors';
import { pictureOf } from '../../lib/coverBitmap';
import { waitForCover } from '../../lib/coverRetry';
import type { DesktopWallpaperSetResult } from '../../lib/playlist/ipcClient';
import type { VisualAtmosphere } from '../../lib/atmosphere';
import {
  NEUTRAL_ENV,
  applyCoverStats,
  applyEnvironment,
  environmentFromUrl,
  extractEnvironment,
  type EnvPalette,
} from '../../lib/environment';

const COVER_MODE_KEY = 'music-nebula.bg-cover-mode.v2';
const DEFAULT_ATMOS: VisualAtmosphere = { palette: SILVER_BLUE, sample: null };

function settingFromWallpaper(result: DesktopWallpaperSetResult): BackgroundSetting | null {
  if (!('url' in result)) return null;
  if (result.type === 'web') return { type: 'web', url: result.url, preview: result.preview };
  if (result.type === 'live') {
    return { type: 'live', url: result.url, sourceId: result.sourceId, width: result.width, height: result.height, preview: result.preview };
  }
  return { type: result.type, url: result.url };
}

interface UseBackgroundOptions {
  /** 封面变化 key（由 App 传入播放器当前封面，仅用于重采样触发）。 */
  coverKey: string;
  /** 门厅只采样已加载的背景。即便保存的是场景静帧，按 id 恢复也可能启动 Wallpaper Engine。 */
  deferWallpaperRestore?: boolean;
}

/**
 * 背景/氛围领域（docs/project/ARCHITECTURE.md §2）：
 * 拥有 bgSetting / bgCoverMode，产出 VisualAtmosphere；
 * 只写自己的环境光 CSS 变量，**不直接修改歌词/玻璃**（歌词配色经中间层由消费端推导）。
 */
export function useBackground({ coverKey, deferWallpaperRestore }: UseBackgroundOptions) {
  const [saved] = useState(loadBackground);
  const savedId = wallpaperIdOf(saved);
  const [restored, setRestored] = useState(() => !savedId || !hasDesktopAPI());
  const restoration = useRef<Promise<BackgroundSetting | null>>();
  // 保存的是壁纸库壁纸时，地址口令已过期：先按跟随封面显示，等下面按 id 换到新地址再切过去
  const [bgSetting, setBgSetting] = useState<BackgroundSetting>(() => savedId ? { type: 'cover' } : saved);
  /** 用户这次启动后自己换过背景：恢复结果晚到时不再覆盖。 */
  const userPicked = useRef(false);

  useEffect(() => {
    if (!savedId || !hasDesktopAPI() || deferWallpaperRestore || userPicked.current) return;
    let cancelled = false;
    restoration.current ??= window.nebulaAPI!.wallpaperSet(savedId)
      .then(res => res.ok ? settingFromWallpaper(res.data) : null).catch(() => null);
    void restoration.current.then(next => {
      if (cancelled || userPicked.current) return;
      if (next) setBgSetting(next);
      setRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, [deferWallpaperRestore, savedId]);
  const [bgCoverMode, setBgCoverMode] = useState<CoverBgMode>(() => {
    // v2：全局 UI 重构后默认「环境光」（NEBULA_UI_SYSTEM §4.3）。只剩环境光和雾中封面两种，已删除的旧模式迁移到环境光。
    let m: string | null = null;
    try {
      m = typeof localStorage !== 'undefined' ? localStorage.getItem(COVER_MODE_KEY) : null;
    } catch {
      m = null;
    }
    return m === 'blend' ? 'blend' : 'nebula';
  });

  const handleSelectBg = useCallback((s: BackgroundSetting) => {
    userPicked.current = true;
    setBgSetting(s);
    saveBackground(s);
  }, []);

  const handleCoverMode = useCallback((m: CoverBgMode) => {
    setBgCoverMode(m);
    try {
      localStorage.setItem(COVER_MODE_KEY, m);
    } catch {
      /* ignore */
    }
  }, []);

  const applyWallpaperResult = useCallback((result: DesktopWallpaperSetResult) => {
    const next = settingFromWallpaper(result);
    if (next) {
      userPicked.current = true;
      setBgSetting(next);
      saveBackground(next);
    }
  }, []);

  const blobUrlRef = useRef<string | null>(null);
  const revokeOldBlob = useCallback((nextUrl?: string) => {
    if (blobUrlRef.current && blobUrlRef.current !== nextUrl) {
      try {
        URL.revokeObjectURL(blobUrlRef.current);
      } catch {
        /* ignore */
      }
      blobUrlRef.current = null;
    }
  }, []);
  useEffect(() => () => revokeOldBlob(), [revokeOldBlob]);

  // 切到其他背景时顺带释放之前通过 URL.createObjectURL 创建的本地大图/视频内存
  useEffect(() => {
    const curUrl = 'url' in bgSetting ? bgSetting.url : undefined;
    if (blobUrlRef.current && curUrl !== blobUrlRef.current) revokeOldBlob(curUrl);
  }, [bgSetting, revokeOldBlob]);

  const handleBgFile = useCallback((file: File) => {
    userPicked.current = true;
    if (file.type.startsWith('video/')) {
      const url = URL.createObjectURL(file);
      revokeOldBlob(url);
      blobUrlRef.current = url;
      setBgSetting({ type: 'video', url });
      return;
    }
    if (file.size <= 2.5 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        revokeOldBlob();
        setBgSetting({ type: 'image', url });
        saveBackground({ type: 'image', url });
      };
      reader.readAsDataURL(file);
    } else {
      const url = URL.createObjectURL(file);
      revokeOldBlob(url);
      blobUrlRef.current = url;
      setBgSetting({ type: 'image', url });
    }
  }, [revokeOldBlob]);

  // 环境光和雾中封面都以环境光为底（雾中封面只是在环境光里多一层封面残影）
  const envMode = bgSetting.type === 'cover';

  // 背景种类写在根节点：env = 环境光 / 雾中封面；media = 自定义图片、视频、壁纸、预设。
  // 正在播放卡片的封面光据此调整：实景背景上收紧成贴着封面的一圈，不在照片上铺开一团雾
  useEffect(() => {
    document.documentElement.dataset.bgKind = envMode ? 'env' : 'media';
  }, [envMode]);

  // 封面那一下没取到：先用中性色，等能取到了，下面几处取色重来一遍
  const [coverBack, setCoverBack] = useState(0);
  useEffect(() => {
    if (!coverKey) return;
    let gone = false;
    let cancel = () => {};
    // 真的取到了才重来；最多补三回，图床不让读像素时不会没完没了
    const look = (left: number) => {
      pictureOf(coverKey).then(
        () => { if (!gone && left < 3) setCoverBack((n) => n + 1); },
        () => { if (!gone && left) cancel = waitForCover(coverKey, () => look(left - 1)); },
      );
    };
    look(3);
    return () => {
      gone = true;
      cancel();
    };
  }, [coverKey]);

  // 当前封面自身的亮度 / 饱和度（壁纸模式下取色来源是壁纸，这里单独按封面再算一次）
  useEffect(() => {
    let cancelled = false;
    if (!coverKey) {
      applyCoverStats(NEUTRAL_ENV);
      return;
    }
    environmentFromUrl(coverKey).then((env) => {
      if (!cancelled) applyCoverStats(env ?? NEUTRAL_ENV);
    });
    return () => {
      cancelled = true;
    };
  }, [coverKey, coverBack]);

  // 环境光取色（NEBULA_UI_SYSTEM §4）：所有背景模式都产出 --acc 等变量（进度条、当前项等要用），
  // 「环境光」模式下背景层直接由这些变量绘制，并顺带写旧的 ambient 变量（--glow-rgb / 歌词明暗）。
  useEffect(() => {
    let cancelled = false;
    const apply = (env: EnvPalette) => {
      if (cancelled) return;
      applyEnvironment(env, envMode);
      // 环境光模式下背景始终是深色空间：歌词明暗按渲染出来的环境亮度判断，不被白色封面误导
      if (envMode) applyAmbient({ luma: env.bgLum, sat: env.sat, hue: env.hue });
    };
    if (bgSetting.type === 'video' || bgSetting.type === 'live') {
      const media = document.querySelector<HTMLVideoElement>('video.bg-media');
      if (!media) {
        apply(NEUTRAL_ENV);
        return;
      }
      const sample = () => apply(extractEnvironment(media) ?? NEUTRAL_ENV);
      if (media.readyState >= 2) sample();
      media.addEventListener('loadeddata', sample);
      return () => {
        cancelled = true;
        media.removeEventListener('loadeddata', sample);
      };
    }
    // 网页壁纸读不到画面像素（与页面不同源），用它的预览图取色
    const src =
      bgSetting.type === 'cover'
        ? coverKey
        : bgSetting.type === 'image'
          ? bgSetting.url
          : bgSetting.type === 'web'
            ? bgSetting.preview
            : '';
    if (!src) {
      apply(NEUTRAL_ENV);
    } else {
      environmentFromUrl(src).then((env) => apply(env ?? NEUTRAL_ENV));
    }
    return () => {
      cancelled = true;
    };
  }, [bgSetting, coverKey, envMode, coverBack]);

  // 环境光：背景自有输出（--glow-rgb 等 CSS 变量）；「环境光」模式由上面的取色统一写入
  useEffect(() => {
    if (envMode) return;
    if (bgSetting.type === 'preset') {
      applyAmbient(PRESET_AMBIENT[bgSetting.id] ?? DEFAULT_AMBIENT);
      return;
    }
    const media = document.querySelector<HTMLImageElement | HTMLVideoElement>('.bg-media');
    if (!media) {
      applyAmbient(DEFAULT_AMBIENT);
      return;
    }
    const trySample = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const s = sampleMedia(media);
      if (s) applyAmbient(s);
    };
    const onLoad = () => trySample();
    media.addEventListener('load', onLoad);
    if ((media as HTMLImageElement).complete || (media as HTMLVideoElement).readyState >= 1) trySample();
    let iv = 0;
    if (media.tagName === 'VIDEO') iv = window.setInterval(trySample, 3000);
    return () => {
      media.removeEventListener('load', onLoad);
      if (iv) window.clearInterval(iv);
    };
  }, [bgSetting, coverKey, envMode]);

  // 旧的 480×480 Canvas sampleCover() 调色板管道已被 lib/environment.ts（--e1..e3 / --acc / --ly-a）完全取代，
  // 保留 atmosphere 常量返回以维持 VisualAtmosphere 接口向后兼容，避免每次切歌白算大图像素。
  return { bgSetting, bgCoverMode, atmosphere: DEFAULT_ATMOS, handleSelectBg, handleCoverMode, applyWallpaperResult, handleBgFile,
    wallpaperReady: restored || userPicked.current };
}
