import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconLocate } from './components/icons';
import { BackgroundLayer } from './components/BackgroundLayer';
  import { PlayerSurface } from './components/player/PlayerSurface';
  import { BottomPlayer, lapsedPlatformOf } from './components/player/BottomPlayer';
import { SearchBar } from './components/SearchBar';
import { LyricsLayer } from './components/LyricsLayer';
import { LyricPage } from './components/LyricPage';
import { TravelStage } from './components/TravelStage';
import { StageCanvas } from './components/StageCanvas';
import { TopBar } from './components/TopBar';
import { WindowControls } from './components/WindowControls';
import { AccountDock } from './components/AccountDock';
import { PlaylistDock } from './components/PlaylistDock';
import { LoginSheet } from './components/LoginSheet';
import { OverlayStack } from './components/OverlayStack';
import { TooltipLayer } from './components/TooltipLayer';
import { LyricSourceProbe } from './components/LyricSourceProbe';
import { SpaceLabPanel } from './components/SpaceLabPanel';
import { useFoyerEnabled, type StageLayout } from './lib/space/lab';
import type { SpaceWorld } from './lib/space/world';
import { audioPlayer } from './lib/audio/AudioPlayer';
import type { PanController } from './lib/panEngine';
import { SEED } from './lib/layout';
import type { BackgroundSetting } from './lib/backgrounds';
import { generateTracks, isDemoNebulaEnabled } from './lib/catalog';
import type { Track } from './lib/catalog';
import { EmptyNebula, useEmptyPhase } from './components/EmptyNebula';
import { ErrorGuard } from './components/ErrorGuard';
import { Foyer } from './components/foyer/Foyer';
import { Onboarding, type ObCommand, type ObFinishNext } from './components/onboarding/Onboarding';
import { FirstTimeHints } from './components/onboarding/FirstTimeHints';
import { WhatsNew } from './components/whats-new/WhatsNew';
import { initWhatsNew } from './lib/whatsNew';
import { replayOnboarding, shouldAutoStart, useOnboarding } from './lib/onboarding';
import { useFoyerPalette } from './components/foyer/useFoyerPalette';
import { mulberry32 } from './lib/rng';
import { hasDesktopAPI, streamTrack, toBackendTrack, toFrontendTrack, type DesktopTrack } from './lib/playlist/ipcClient';
import { loadPlaybackSources, resolveTrackForPlay, selectPlaybackSource, selectQuality } from './lib/audio/desktopPlayback';
import type { DesktopWallpaperItem, DesktopWallpaperSetResult } from './lib/playlist/ipcClient';
import { preferredQuality } from './lib/preferences';
import { useAccounts } from './hooks/accounts/useAccounts';
import { directPlayableCount, spotifyDirectBlocked } from './lib/accounts';
import { useLibrary } from './hooks/library/useLibrary';
import { usePlaylist } from './hooks/playlist/usePlaylist';
import { usePlaylistImport, type ImportCommit } from './hooks/playlistImport/usePlaylistImport';
import { useMergedPlaylists } from './hooks/playlistImport/useMergedPlaylists';
import type { MergeSourceRef, PlaylistMeta } from './lib/playlistTypes';
import { useRecommendationGate } from './hooks/recommendation/useRecommendationGate';
import { flowLabels, flowSourcePlatform, useRecommendationFlow } from './hooks/recommendation/useRecommendationFlow';
import type { FlowSource } from './main/services/recommendationFlow';
import { RecommendationStage } from './components/recommendation/RecommendationStage';
import { FlowAtmosphere } from './components/recommendation/FlowAtmosphere';
import { useOverlays } from './hooks/overlays/useOverlays';
import { useLyrics } from './hooks/lyrics/useLyrics';
import { useBackground } from './hooks/background/useBackground';
import { useInterfaceSettings } from './hooks/interfaceSettings/useInterfaceSettings';
import { usePlayback } from './hooks/playback/PlaybackContext';
import { usePlaybackShortcuts } from './hooks/playback/usePlaybackShortcuts';
import { InterfaceSettingsProvider } from './hooks/interfaceSettings/InterfaceSettingsContext';
import { VisualAtmosphereProvider } from './hooks/background/VisualAtmosphereContext';
import { useEdgePanels } from './hooks/edgePanels/useEdgePanels';
import { useSearchCluster } from './hooks/searchCluster/useSearchCluster';
import { useStage } from './hooks/stage/useStage';
import { useListenMode } from './hooks/listen/useListenMode';
import { useGlass } from './lib/glass';
import { libraryService } from './lib/library';
import { getStartupSessionMeta, isInitialSessionUnchanged, saveSession } from './lib/session';

/** 演示曲库量（仅 `?demo=1` 开发 / QA 开关打开时生成）：渲染成本与它无关，仅影响数据生成与空间索引（线性）。 */
const CARD_COUNT = 1000;

/** localStorage 里是否有可恢复的会话歌单（读单次缓存，不重复解析 89 万字符）。 */
function readStartupSession(): { available: boolean; currentId?: number; currentTrack?: Pick<DesktopTrack, 'platform' | 'sourceId'> } {
  const s = getStartupSessionMeta();
  return { available: s.available, currentId: s.currentId, currentTrack: s.currentTrack };
}

declare global {
  interface Window {
    __nebula?: {
      reset: () => void;
      pan: () => { x: number; y: number };
      total: number;
      visible: () => number;
      revealed: () => number;
      player: typeof audioPlayer;
      songsData: () => Track[];
      setSongAudio: (id: number, url: string) => void;
      search: (q: string) => void;
      zoom: () => number;
      /** 切换星云排法、读镜头状态（QA / 调试用） */
      stageMode: (m: StageLayout) => void;
      space: () => {
        mode: StageLayout;
        zoom: number;
        center: { x: number; y: number } | null;
        period: number;
        clusters: number;
        /** 按歌手时的歌手名位置（#138） */
        labels: { name: string; kind: 'top' | 'bottom' | 'inside'; x: number; y: number; songs: number }[];
      };
      /** 镜头飞到世界坐标 (x, y)，缩放 zoom（QA / 调试用） */
      lookAt: (x: number, y: number, zoom: number) => void;
    };
  }
}

export default function App() {
  // 曲库初始化：默认不预置任何歌曲（首次启动显示空状态，后续由导入 / 会话恢复接管）。
  // 演示星云只在 `?demo=1` 开发 / QA 开关打开时生成（舞台测试依赖它）。
  const [demoNebula] = useState(isDemoNebulaEnabled);
  useState(() => {
    if (demoNebula && libraryService.getState().songs.length === 0) {
      libraryService.applyImported(generateTracks(mulberry32(SEED), CARD_COUNT));
    }
  });
  const { songs } = useLibrary();
  // 会话恢复在 useStage 的挂载 effect 里做（首帧曲库仍是空的）：有会话时首帧不能闪空状态，
  // 所以先同步嗅探 localStorage，等恢复 effect 跑完（下面那个 effect 在它之后）再放开
  const [startupSession] = useState(readStartupSession);
  const [sessionPending, setSessionPending] = useState(startupSession.available);
  const foyerEnabled = useFoyerEnabled() && !demoNebula;
  const [welcomeAtStartup] = useState(foyerEnabled);
  const [foyerDismissed, setFoyerDismissed] = useState(false);
  // 新手引导（NEBULA_UI_SYSTEM §9.12）：第一次打开就播；开发期挂在舞台实验室的开关后面。
  // 要自动播时第一帧就算「引导中」，门厅不会先闪出来
  const onboarding = useOnboarding();
  // 跳过门厅的启动（性能 / 回归脚本的 noFoyer）同样不自动播引导，与演示星云一样只能手动重播
  const [obAuto] = useState(() => (shouldAutoStart(!foyerEnabled) ? 1 : 0));
  // 更新后第一次打开弹「更新了这些」（§9.13）；这次在播引导就留到下次
  useState(() => initWhatsNew({ noIntro: !foyerEnabled, introPlaying: obAuto === 1 }));
  const obRun = onboarding.enabled && !demoNebula ? onboarding.run + obAuto : 0;
  const [obActive, setObActive] = useState(obAuto === 1);

  // ---------- 多平台账号状态（领域 hook：useAccounts） ----------
  const {
    platforms,
    accounts,
    loginNonce,
    drawerPlatform,
    refreshAccount,
    setDrawerPlatform,
    requestLogin,
    syncPlaylistTrackCount,
  } = useAccounts();
  // ---------- 歌单/导入领域（组合层接线） ----------
  const playlist = usePlaylist();
  const recommendation = useRecommendationGate();
  const flow = useRecommendationFlow(recommendation.enabled, accounts);
  // 默认星流：按来源弹层的顺序取第一个已登录的平台（#380 起七家；汽水、酷狗还要车机授权 / 手机扫码，缺了由星流自己提示）
  const flowSource = (Object.keys(flowLabels) as FlowSource[]).find((s) => accounts[flowSourcePlatform[s]]?.loggedIn);
  const enterFlow = useCallback(() => flow.enter(flowSource ?? 'netease-fm', songs.length > 0), [flowSource, songs.length, flow.enter]);
  const toggleFlow = useCallback(() => {
    if (flow.view) flow.leave();
    else enterFlow();
  }, [flow.view, flow.leave, enterFlow]);

  // 转发 ref：打破 TDZ，保持 hook 调用顺序稳定（resetImportState / beginImport 在其后定义）
  const sessionStartRef = useRef<() => void>(() => {});
  const commitRef = useRef<(c: ImportCommit) => void>(() => {});
  const handleImportSessionStart = useCallback(() => { setFoyerDismissed(true); flow.leave(); sessionStartRef.current(); }, [flow.leave]);
  const handleImportCommitted = useCallback((c: ImportCommit) => commitRef.current(c), []);
  const importer = usePlaylistImport({
    onSessionStart: handleImportSessionStart,
    onImported: handleImportCommitted,
  });
  const { complete: completeImport } = importer;
  const merged = useMergedPlaylists();
  const fewPlaylists = Object.values(accounts).reduce((count, account) => count + (account.loggedIn ? account.playlists.length : 0), 0) + merged.mergedPlaylists.length <= 2;
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  // 内嵌登录 / 验证弹窗（第三方页面叠在弹窗里，见 LoginSheet）：打开时和其他全局弹窗一样不进入聆听
  const [loginSheetOpen, setLoginSheetOpen] = useState(false);
  // ---------- 浮层领域（useOverlays） ----------
  const overlays = useOverlays();
  const {
    contextMenu,
    contextMenuRef,
    infoModal,
    listenPane,
    setListenPane,
    nowPlayingOpen,
    modeToast,
    openContextMenu,
    closeContextMenu,
    copyTrackLink,
    openCommentsModal,
    openCommentsFor,
    openSongDetailModal,
    openLyricVersions,
    openArtistByName,
    openArtistFromChip,
    openAlbum,
    playArtistTrack,
    setNowPlayingOpen,
    setModeToast,
    setInfoModal,
  } = overlays;
  // 浮层稳定回调（供 memo 区块与后续领域 hook 使用）
  const openNowPlaying = useCallback(() => setNowPlayingOpen(true), [setNowPlayingOpen]);
  const closeNowPlaying = useCallback(() => setNowPlayingOpen(false), [setNowPlayingOpen]);
  const closeListenPane = useCallback(() => setListenPane(null), [setListenPane]);
  const openWallpapers = useCallback(() => setWallpaperOpen(true), []);
  const closeWallpaper = useCallback(() => setWallpaperOpen(false), []);
  const closeInfo = useCallback(() => setInfoModal(null), [setInfoModal]);
  // ---------- 歌词领域（useLyrics） ----------
  const lyrics = useLyrics();
  const {
    lyricLines,
    lyricSettings,
    lyricTranslationEnabled,
    handleLyricFontSize,
    handleLayerMode,
    handleCurrentScale,
    handleLyricLayout,
    handleLyricColorSource,
    handleCustomColor,
    handleLyricBold,
    handleListenSettings,
    toggleTranslation,
    lyricDebugInfo,
    lyricLoading,
  } = lyrics;

  // ---------- 边缘感应面板（useEdgePanels） ----------
  const nativeShell = typeof window !== 'undefined' && !!window.nebulaAPI?.nativeShell;
  const edgePanels = useEdgePanels({ contextMenuRef, nativeShell });
  const { edge, near, showPanel, hidePanel, enterTop, leaveTop, enterRight, leaveRight, enterLeft, leaveLeft, pinLeft, pinRight } =
    edgePanels;

  const openTopSearch = useCallback(
    (focusInput = false) => {
      showPanel('top');
      if (!focusInput) return;
      requestAnimationFrame(() => {
        const pill = document.querySelector<HTMLElement>('.topbar .gooey-pill.is-collapsed');
        if (pill) pill.click();
        window.setTimeout(() => {
          document.querySelector<HTMLInputElement>('.topbar input[type="search"]')?.focus();
        }, 20);
      });
    },
    [showPanel],
  );

  const closeTopSearch = useCallback(() => {
    const input = document.querySelector<HTMLInputElement>('.topbar input[type="search"]');
    if (input && document.activeElement === input) input.blur();
    hidePanel('top');
  }, [hidePanel]);

  // 低频播放状态（不含 currentTime/duration；高频值由叶子组件订阅）
  const playerState = usePlayback();
  const resumeSong = playerState.song && (startupSession.currentTrack
    ? startupSession.currentTrack.platform === playerState.song.source && startupSession.currentTrack.sourceId === playerState.song.sourceId
    : startupSession.currentId === playerState.song.id) ? playerState.song : null;
  const showEmpty = !demoNebula && songs.length === 0 && !sessionPending;
  const inPlayback = playerState.playing || playerState.loading;
  const showFoyer = foyerEnabled && !foyerDismissed && !obActive && (welcomeAtStartup || showEmpty) && !flow.view && !nowPlayingOpen && !inPlayback;
  const foyerPhase = useEmptyPhase(showFoyer);
  const dismissFoyer = useCallback(() => setFoyerDismissed(true), []);
  useEffect(() => {
    if (foyerEnabled && (flow.view || nowPlayingOpen || inPlayback)) dismissFoyer();
  }, [foyerEnabled, flow.view, nowPlayingOpen, inPlayback, dismissFoyer]);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    if (!foyerEnabled) return;
    const update = () => setVisible(document.visibilityState === 'visible');
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [foyerEnabled]);

  // ---------- 背景/界面设置领域（useBackground 产出 VisualAtmosphere；useInterfaceSettings） ----------
  const background = useBackground({
    coverKey: playerState.song?.cover ?? '',
    deferWallpaperRestore: foyerEnabled && (showFoyer || !!flow.view),
  });
  const {
    bgSetting,
    bgCoverMode,
    atmosphere,
    handleSelectBg,
    handleCoverMode,
    applyWallpaperResult,
    handleBgFile,
  } = background;
  const foyerPalette = useFoyerPalette(showFoyer, bgSetting, resumeSong?.cover ?? '');
  const flowCover = flow.view?.current?.cover;
  const flowPlaying = inPlayback && (flow.view?.channel === 'playlist'
    ? !!playerState.song
    : flow.view?.activePlaybackId === playerState.song?.id);
  const fieldWanted = foyerEnabled && !nowPlayingOpen && (showFoyer || !!flow.view);
  const [fieldSeen, setFieldSeen] = useState(fieldWanted);
  if (fieldWanted && !fieldSeen) setFieldSeen(true);
  const fieldPhase = useEmptyPhase(fieldWanted || (fieldSeen && foyerEnabled && !nowPlayingOpen && !background.wallpaperReady));
  if (fieldSeen && !fieldWanted && fieldPhase === 'off') setFieldSeen(false);
  const interfaceSettings = useInterfaceSettings();
  const {
    uiHideCards,
    uiHideLyrics,
    toggleHideCards,
    toggleHideLyrics,
    glassTheme,
    setGlassTheme,
    perfPriority,
    setPerfPriority,
    perfAutoLevel,
  } = interfaceSettings;

  // ---------- 搜索聚簇 + 舞台（useSearchCluster 先声明 refs，useStage 渲染时填充） ----------
  const controllerRef = useRef<PanController | null>(null);
  // 值在 useStage 渲染时填充；null! 仅为早期声明（运行时 action 时已赋值）
  const worldRef = useRef<SpaceWorld>(null!);
  const searchCluster = useSearchCluster({ controllerRef, worldRef });
  const {
    searchMatches,
    applySearch,
    handleSearchPick,
    handleSearchAll,
    handleSearchQueryChange,
  } = searchCluster;

  const currentSongId = playerState.song?.id ?? null;
  const stage = useStage({
    controllerRef,
    songs,
    searchMatches,
    applySearch,
    contextMenuRef,
    onContextMenu: openContextMenu,
    completeImport,
    currentSongId,
    worldRef,
  });
  const {
    stageRef,
    starCanvasRef,
    tintRef,
    matchSet,
    tilt,
    frameBusRef,
    panRef,
    importing,
    hoveredId,
    visibleIds,
    failedIds,
    effectiveCards,
    registerEl,
    handleHoverChange,
    handleCardPlay,
    handleReset,
    beginImport,
    resetImportState,
  } = stage;

  // 必须声明在 useStage 之后：同一次提交里 effect 按声明顺序执行，会话恢复先写入曲库，这里再放开空状态，
  // 两次 setState 合并成一次渲染（有会话时空状态一帧都不出现）
  useEffect(() => setSessionPending(false), []);
  /** 首次启动空状态：曲库里没有任何真实歌曲（演示开关打开时从不显示）。 */
  const emptyPhase = useEmptyPhase(showEmpty && (!foyerEnabled || (foyerPhase === 'off' && !flow.view)));

  // 回到中心 = G2 透镜圆按钮（NEBULA_UI_SYSTEM §3.3）
  const centerRef = useRef<HTMLButtonElement>(null);
  useGlass(centerRef, 'g2');

  // ---------- 漫游 / 聆听交接（useListenMode，NEBULA_UI_SYSTEM §7.1） ----------
  const appRef = useRef<HTMLElement>(null);
  const listenConfig = useMemo(
    () => ({
      // 「隐藏星云卡片 / 星云上的歌词」只管漫游态的画面，不再关掉聆听（2026-12-02 用户报 bug）
      enabled: lyricSettings.listenHandoff,
      delayMs: lyricSettings.listenDelay * 1000,
      style: lyricSettings.listenStyle,
      dimBar: lyricSettings.listenDimBar,
      pin: lyricSettings.listenPin,
      lyricsUnder: lyricSettings.layerMode === 'under',
      layout: lyricSettings.lyricLayout,
    }),
    [lyricSettings],
  );
  // 隐藏星云上的歌词：漫游态不出歌词（LyricsLayer 关掉氛围句与字幕），聆听时歌词照常接管；
  // 聆听关掉时没有「聆听态」，整层不挂
  const lyricStagesOn = (!uiHideLyrics || lyricSettings.listenHandoff) && !flow.view;
  // 硬阻断：右键菜单、覆盖全局的弹层（信息弹窗、壁纸、登录）、导入中；听音空间单独传入，常驻聆听下底层舞台保持 k=1 原地待命。
  // 指针静止在卡片上也能进入聆听（2026-11-14 用户确认，NEBULA_UI_SYSTEM §7.1）：悬停不再阻断；
  // 聆听中悬停态由 CSS 压回普通态（.app[data-lk] .music-card.is-hovered），一动鼠标自然恢复。
  // 侧栏 / 设置 / 顶部搜索面板开着、鼠标不动也算静止（#125，用户确认）；在搜索框里打字由引擎的输入框判断挡住
  const listenBlocked = !!contextMenu || !!infoModal || wallpaperOpen || loginSheetOpen || importing;
  const exitListen = useListenMode(appRef, listenConfig, listenBlocked || !!flow.view || showFoyer || obActive, nowPlayingOpen);
  usePlaybackShortcuts();

  /** 全网搜索点播：仅播放该曲，不影响当前队列；播完自动接回歌单（playTransient）。 */
  const handlePlayNetworkSong = useCallback((track: Track) => {
    audioPlayer.playTransient(track);
  }, []);

  // 会话记忆：导入歌单 + 当前播放歌曲（退出后重开自动恢复，见 lib/session.ts）
  useEffect(() => {
    if (!songs.length || songs[0]?.source === 'demo' || playlist.currentPlaylist?.recommendation || (playerState.song?.id ?? 0) <= -10000) return;
    const song = playerState.song;
    // 当前歌是否就是歌单里的那一首（曲目 id = 曲库下标；插播歌 / 换歌单后留下的那首不在歌单里）
    const listed =
      !!song &&
      song.id >= 0 &&
      songs[song.id]?.source === song.source &&
      songs[song.id]?.sourceId === song.sourceId;
    const currentId = listed ? song!.id : undefined;
    const resumeAfter = song && !listed ? (audioPlayer.getResumeIndex() ?? -1) : undefined;
    // 启动刚同步恢复的快照若未发生任何变化，跳过这次原样序列化与 localStorage 写回（#366）
    if (isInitialSessionUnchanged(songs, currentId, song, listed, resumeAfter, playlist.currentPlaylist)) return;
    // 歌单身份随会话保存：刷新后列表里才能标出「当前」，点它不会重新导入、打断恢复出来的当前歌
    saveSession(songs, playlist.currentPlaylist, {
      currentId,
      // 不在歌单里的当前歌：存下这首歌本身，以及播完后歌单从哪首接着放（重开后按插播还原）
      currentTrack: song && !listed ? toBackendTrack(song) : undefined,
      resumeAfter,
    });
  }, [songs, playerState.song?.id, playerState.song?.sourceId, playlist.currentPlaylist]);

  // 音质档位：随当前歌曲变化拉取可用列表（桌面版）。兜底到别的平台供流时，列的是那个平台的档位
  useEffect(() => {
    const song = playerState.song;
    if (!song || !hasDesktopAPI() || !song.sourceId) {
      audioPlayer.setQualities([]);
      return;
    }
    let cancelled = false;
    window.nebulaAPI!
      .songQualities(streamTrack(song))
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.data?.length) {
          audioPlayer.setQualities(res.data);
          if (!preferredQuality()) {
            try {
              localStorage.setItem('music-nebula.quality', res.data[0]!.level);
            } catch {
              /* ignore */
            }
          }
        } else {
          audioPlayer.setQualities([]);
        }
      })
      .catch(() => {
        if (!cancelled) audioPlayer.setQualities([]);
      });
    return () => {
      cancelled = true;
    };
  }, [playerState.song?.id, playerState.song?.sourceId, playerState.song?.via?.platform]);

  // 组合层接线：导入会话开始 → resetImportState；导入成功 → 曲库 + 歌单身份 + 渐进揭示
  sessionStartRef.current = resetImportState;
  commitRef.current = (c) => {
    playlist.setCurrent(c.meta);
    if (c.meta && c.meta.platform !== 'merged' && c.tracks.length > 0) {
      syncPlaylistTrackCount(c.meta.platform, c.meta.id, c.tracks.length);
    }
    beginImport(c.adapterName, c.tracks, c.simulated, c.note);
  };

  const openRecommendation = useCallback((meta: PlaylistMeta, tracks: DesktopTrack[]) => {
    dismissFoyer();
    flow.leave();
    importer.supersede();
    resetImportState();
    playlist.setCurrent(meta);
    beginImport(meta.name, tracks.map((track, index) => toFrontendTrack(track, index)));
  }, [beginImport, dismissFoyer, flow.leave, importer.supersede, playlist.setCurrent, resetImportState]);

  useEffect(() => {
    audioPlayer.retryResolver = resolveTrackForPlay;
    audioPlayer.emptyResolver = resolveTrackForPlay;
  }, []);

  const handleQualitySelect = useCallback(
    (level: string) => selectQuality(level, setModeToast),
    [setModeToast],
  );
  const handleSelectSource = useCallback(
    (platform: string) => selectPlaybackSource(platform, setModeToast),
    [setModeToast],
  );
  /** 歌单列表：双击播放某首 → 回到该歌曲卡片中心。 */
  const playSongFromList = useCallback(
    (index: number) => {
      playlist.playFromList(index);
      handleReset();
    },
    [playlist, handleReset],
  );

  const playPlaylistFromStart = useCallback(() => {
    playlist.playFromStart();
    handleReset();
  }, [playlist, handleReset]);

  const insertNextSong = useCallback(
    (track: Track) => {
      playlist.insertNext(track);
      setModeToast('已加入下一首播放');
    },
    [playlist, setModeToast],
  );

  // 右键菜单（审查第 17 条）：曲库内曲目走卡片同路（handleCardPlay），曲库外曲目（歌手页 / 专辑页 / 全网搜索）走临时插播不打乱主队列；
  // 歌手 / 专辑复用二级页的打开逻辑（多歌手只取第一位，其余歌手可在歌手页 / 详情里进入）
  const playTrackNow = useCallback(
    (track: Track) => {
      if (songs.some((s) => s.id === track.id)) {
        handleCardPlay(track.id);
        return;
      }
      dismissFoyer();
      flow.leave();
      audioPlayer.playTransient(track);
    },
    [songs, handleCardPlay, dismissFoyer, flow.leave],
  );
  const viewTrackArtist = useCallback(
    (track: Track) => openArtistByName(track.artist.split(/[\/、&,，]/)[0]!.trim(), track),
    [openArtistByName],
  );
  const viewTrackAlbum = useCallback(
    (track: Track) => {
      if (track.album) openAlbum(track.source, '', track.album, track.artist.split(/[\/、&,，]/)[0]!.trim());
    },
    [openAlbum],
  );

  /** 歌手页 / 专辑页点播：歌单内曲目同步回到卡片中心，歌单外曲目走临时插播（不关窗、不打乱原队列）。 */
  const handlePlayArtistTrack = useCallback(
    (t: DesktopTrack) => {
      dismissFoyer();
      flow.leave();
      const inLibrary = playArtistTrack(t);
      if (inLibrary) handleReset();
    },
    [dismissFoyer, flow.leave, playArtistTrack, handleReset],
  );

  const cycleModeWithToast = useCallback(() => {
    audioPlayer.cycleMode();
    const m = audioPlayer.getState().mode;
    const label = m === 'sequential' ? '顺序播放' : m === 'repeat-one' ? '单曲循环' : '随机播放';
    setModeToast(label); // 停留时长由 useOverlays 统一计时（2.4s）
  }, [setModeToast]);

  /** 组合层接线：壁纸应用结果 → useBackground 设背景（壁纸库自己播完退出动画后关闭）。 */
  const handleWallpaperApply = useCallback(
    (_item: DesktopWallpaperItem, result: DesktopWallpaperSetResult) => applyWallpaperResult(result),
    [applyWallpaperResult],
  );

  /** 组合层接线：账号域 requestLogin + 边缘面板 showPanel。 */
  const handleGoLogin = useCallback(
    (platform: string) => {
      requestLogin(platform);
      showPanel('right');
    },
    [requestLogin, showPanel],
  );

  // 播放时才发现登录过期（#157）：马上重查这个平台的账号，账号区和歌单面板跟着显示「登录已过期」
  const lapsedPlatform = lapsedPlatformOf(playerState.error, playerState.song?.source);
  useEffect(() => {
    if (lapsedPlatform) void refreshAccount(lapsedPlatform);
  }, [lapsedPlatform, refreshAccount]);

  /** 空状态「登录音乐平台」：打开右侧账号页、停在平台列表（第一次用，不替用户选平台）。 */
  const [accountListNonce, setAccountListNonce] = useState(0);
  const loggedDirectCount = useMemo(() => directPlayableCount(accounts), [accounts]);
  const spotifyBlocked = spotifyDirectBlocked(accounts.spotify);

  /** 空状态「登录音乐平台」/ 播放引导「连接更多平台」：打开右侧「账号」平台列表。 */
  const handleEmptyLogin = useCallback(() => {
    setAccountListNonce((n) => n + 1);
    showPanel('right');
  }, [showPanel]);
  /** 空状态「粘贴歌单链接」：左侧 Dock 的「导入」页 + 输入框聚焦。 */
  const [playlistDockRequest, setPlaylistDockRequest] = useState<
    { panel: 'import' | 'playlists'; focusInput?: boolean; nonce: number } | undefined
  >(undefined);
  const handleEmptyPasteLink = useCallback(() => {
    setPlaylistDockRequest((r) => ({ panel: 'import', focusInput: true, nonce: (r?.nonce ?? 0) + 1 }));
    showPanel('left');
  }, [showPanel]);
  const handleFoyerImport = useCallback(() => {
    setPlaylistDockRequest(request => ({ panel: 'import', nonce: (request?.nonce ?? 0) + 1 }));
    showPanel('left');
  }, [showPanel]);
  const resumeFromFoyer = useCallback(() => {
    const playback = audioPlayer.getState();
    if (!playback.song || playback.playing || playback.loading) return;
    dismissFoyer();
    audioPlayer.toggle();
  }, [dismissFoyer]);

  /** 新手引导驱动真界面：光痕旁的小球滑入 / 收回、面板打开到某一页、面板收起。 */
  const [dockClose, setDockClose] = useState({ left: 0, right: 0 });
  const handleObCommand = useCallback(
    (cmd: ObCommand) => {
      if (cmd.type === 'rail') {
        if (cmd.on) showPanel(cmd.side);
        else hidePanel(cmd.side);
        return;
      }
      if (cmd.type === 'open') {
        if (cmd.panel === 'accounts') {
          setAccountListNonce((n) => n + 1);
          showPanel('right');
        } else {
          const panel = cmd.panel;
          setPlaylistDockRequest((r) => ({ panel, nonce: (r?.nonce ?? 0) + 1 }));
          showPanel('left');
        }
        return;
      }
      setDockClose((c) => ({
        left: cmd.side === 'right' ? c.left : c.left + 1,
        right: cmd.side === 'left' ? c.right : c.right + 1,
      }));
    },
    [showPanel, hidePanel],
  );
  /** 引导收尾：这次不再出门厅，直接进星云；按收尾按钮打开账号列表或歌单。 */
  const handleObFinish = useCallback(
    (next: ObFinishNext) => {
      setFoyerDismissed(true);
      if (next === 'connect') handleEmptyLogin();
      else if (next === 'list') {
        setPlaylistDockRequest((r) => ({ panel: 'playlists', nonce: (r?.nonce ?? 0) + 1 }));
        showPanel('left');
      }
    },
    [handleEmptyLogin, showPanel],
  );

  /** 全平台歌单一键刷新：只刷新已登录平台，账号信息与歌单一并重新拉取。 */
  const handleRefreshAll = useCallback(() => {
    const targets = Object.keys(accounts).filter((p) => accounts[p].loggedIn);
    if (!targets.length) return;
    void Promise.all(targets.map((p) => refreshAccount(p))).catch(() => {
      /* 单个平台刷新失败不影响其他平台 */
    });
  }, [accounts, refreshAccount]);

  const handleCreateMerged = useCallback(
    async (sources: MergeSourceRef[], name: string, customCoverDataUrl?: string | null) => {
      const started = importer.sequence();
      const res = await merged.createMerged(sources, name, accounts, customCoverDataUrl);
      if (res.ok && res.response) importer.commitMergedResult(res.response, res.notice, started);
      return res;
    },
    [merged.createMerged, accounts, importer.sequence, importer.commitMergedResult],
  );

  const handleUpdateMerged = useCallback(
    async (
      id: string,
      patch: { name?: string; sources?: MergeSourceRef[]; customCoverDataUrl?: string | null },
    ) => {
      const started = importer.sequence();
      const res = await merged.updateMerged(id, patch, accounts);
      if (res.ok && res.response) {
        if (res.response.tracksChanged === false) {
          const rec = res.response.record;
          const cur = playlist.currentPlaylist;
          if (cur && cur.platform === 'merged' && cur.id === id) {
            playlist.setCurrent({
              ...cur,
              name: rec.name,
              cover: rec.customCover || rec.covers[0] || cur.cover,
              customCover: rec.customCover,
              covers: rec.covers,
              sources: rec.sources,
            });
          }
          setModeToast('已保存整合歌单设置');
        } else {
          importer.commitMergedResult(res.response, res.notice, started);
        }
      }
      return res;
    },
    [
      merged.updateMerged,
      accounts,
      importer.sequence,
      importer.commitMergedResult,
      playlist.currentPlaylist,
      playlist.setCurrent,
      setModeToast,
    ],
  );

  const handleRefreshMerged = useCallback(
    async (id: string) => {
      const started = importer.sequence();
      const res = await merged.refreshMerged(id, accounts);
      if (res.ok && res.response) importer.commitMergedResult(res.response, res.notice, started);
      return res;
    },
    [merged.refreshMerged, accounts, importer.sequence, importer.commitMergedResult],
  );

  const handleClearCurrentPlaylist = useCallback(() => playlist.setCurrent(null), [playlist.setCurrent]);

  const coverUrl = playerState.song?.cover;
  const effectiveBgSetting: BackgroundSetting = useMemo(
    () =>
      bgSetting.type === 'cover'
        ? coverUrl
          ? { type: 'image', url: coverUrl }
          : { type: 'preset', id: 'midnight' }
        : bgSetting,
    [bgSetting, coverUrl],
  );

  // 界面设置 context（低频；App 组合层持有状态与 setter）
  const interfaceSettingsValue = useMemo(
    () => ({
      lyricSettings,
      uiHideCards,
      uiHideLyrics,
      lyricTranslationEnabled,
      toggleHideCards,
      toggleHideLyrics,
      toggleTranslation,
    }),
    [
      lyricSettings,
      uiHideCards,
      uiHideLyrics,
      lyricTranslationEnabled,
      toggleHideCards,
      toggleHideLyrics,
      toggleTranslation,
    ],
  );

  // 视觉氛围 context（useBackground 只产出氛围数据，消费端自行推导歌词色板）
  const atmosphereValue = useMemo(
    () => ({
      palette: atmosphere.palette,
      sample: atmosphere.sample,
      coverMode: bgCoverMode,
      effectiveBg: effectiveBgSetting,
      isCoverBackground: bgSetting.type === 'cover',
    }),
    [atmosphere.palette, atmosphere.sample, bgCoverMode, effectiveBgSetting, bgSetting.type],
  );

  // 稳定 searchSlot（TopBar memo 化需要引用稳定）
  const searchSlot = useMemo(
    () => (
      <SearchBar
        songs={songs}
        onPick={handleSearchPick}
        onSearchAll={handleSearchAll}
        onQueryChange={handleSearchQueryChange}
        onPlayNetworkSong={handlePlayNetworkSong}
        onSongContextMenu={openContextMenu}
        onOpenArtist={openArtistFromChip}
      />
    ),
    [songs, handleSearchPick, handleSearchAll, handleSearchQueryChange, handlePlayNetworkSong, openContextMenu, openArtistFromChip],
  );

  const songKey = playerState.song ? `${playerState.song.source}:${playerState.song.sourceId ?? playerState.song.id}` : 'none';
  /** 某一块出错被收起时：把它的开关关掉，并告诉用户。 */
  const sectionFailed = (name: string, close?: () => void) => {
    close?.();
    setModeToast(`${name}出错了，已先收起`);
  };

  return (
    <InterfaceSettingsProvider value={interfaceSettingsValue}>
      <VisualAtmosphereProvider value={atmosphereValue}>
        {/* data-no-song：还没有当前歌时播放条和「回到中心」先不出现；data-empty：空状态期间的中性环境光（empty-nebula.css） */}
        <main
          className="app"
          ref={appRef}
          data-no-song={playerState.song ? undefined : ''}
          data-empty={emptyPhase === 'off' ? undefined : emptyPhase}
          data-ls={nowPlayingOpen ? '' : undefined}
          data-flow={flow.view ? '' : undefined}
          data-foyer={foyerPhase === 'off' ? undefined : foyerPhase}
        >
      <BackgroundLayer setting={effectiveBgSetting} coverMode={bgSetting.type === 'cover' ? bgCoverMode : undefined} />
      {foyerEnabled && visible && !nowPlayingOpen && fieldPhase !== 'off' && <div className="foyer-field" data-phase={fieldPhase}>
        <FlowAtmosphere cover={flowCover} palette={showFoyer ? foyerPalette : undefined}
          revealWallpaper={!!flow.view && bgSetting.type !== 'cover'} paused={!showFoyer && !flowPlaying} />
      </div>}
      <ErrorGuard name="星流" resetKey={flow.view} onError={() => sectionFailed('星流', flow.leave)}>
        {flow.view && <RecommendationStage view={flow.view}
          accounts={accounts}
          currentPlaylist={playlist.currentPlaylist}
          hasPlaylist={songs.length > 0}
          lyricLines={lyricLines}
          songKey={songKey}
          hideLyrics={uiHideLyrics}
          playing={flowPlaying} sharedAtmosphere={foyerEnabled}
          hidden={nowPlayingOpen} blocked={listenBlocked} failed={playerState.failed}
          selectChannel={flow.selectChannel} close={flow.leave} move={flow.move} />}
      </ErrorGuard>

      <ErrorGuard name="漫游歌词" resetKey={songKey} onError={() => sectionFailed('漫游歌词')}>
        {lyricStagesOn && (
          <LyricsLayer
            lines={lyricLines}
            frameBus={frameBusRef.current}
            lsOpen={nowPlayingOpen}
            songKey={songKey}
            songTitle={playerState.song?.title}
            songArtist={playerState.song?.artist}
            overCovers={songs.length > 0 && !uiHideCards}
          />
        )}
      </ErrorGuard>
      {/* 版面（样张 M）：舞台实验室选「版面」时，聆听中取代漫游歌词 */}
      <ErrorGuard name="版面歌词" resetKey={songKey} onError={() => sectionFailed('版面歌词')}>
        {lyricStagesOn && (
          <LyricPage
            lines={lyricLines}
            loading={lyricLoading}
            songKey={songKey}
            lsOpen={nowPlayingOpen}
            title={playerState.song?.title ?? ''}
          />
        )}
      </ErrorGuard>
      {/* 穿行（初版）：舞台实验室选「穿行」时，聆听中取代星云与漫游歌词 */}
      <ErrorGuard name="穿行" resetKey={songKey} onError={() => sectionFailed('穿行')}>
        {lyricStagesOn && (
          <TravelStage
            lines={lyricLines}
            loading={lyricLoading}
            songKey={songKey}
            lsOpen={nowPlayingOpen}
            song={playerState.song ?? null}
            cards={effectiveCards}
            onNotice={overlays.setModeToast}
          />
        )}
      </ErrorGuard>

      <StageCanvas
        stageRef={stageRef}
        starCanvasRef={starCanvasRef}
        tintRef={tintRef}
        tilt={tilt}
        matchSet={matchSet}
        importing={importing}
        uiHideCards={uiHideCards}
        visibleIds={visibleIds}
        effectiveCards={effectiveCards}
        pan={panRef.current}
        zoom={frameBusRef.current.zoom}
        hoveredId={hoveredId}
        currentSongId={currentSongId}
        failedIds={failedIds}
        onPlay={handleCardPlay}
        onContextMenu={openContextMenu}
        onHoverChange={handleHoverChange}
        registerEl={registerEl}
      />

      <EmptyNebula
        phase={emptyPhase}
        onLogin={handleEmptyLogin}
        onPasteLink={handleEmptyPasteLink}
        onLocal={importer.openLocal}
        onFlow={recommendation.enabled && fewPlaylists ? enterFlow : undefined}
      />
      {foyerPhase !== 'off' && <Foyer phase={foyerPhase}
        song={resumeSong}
        onResume={resumeFromFoyer} onMain={songs.length ? dismissFoyer : undefined}
        onFlow={recommendation.enabled && (songs.length > 0 || flowSource) ? enterFlow : undefined}
        onImport={handleFoyerImport} onLogin={handleEmptyLogin} />}

      <TopBar
        visible={edge.top}
        localBusy={importer.localBusy}
        searchSlot={searchSlot}
        onEnter={enterTop}
        onLeave={leaveTop}
        onOpenLocal={importer.openLocal}
      />

      {nativeShell && (
        <WindowControls
          searchOpen={edge.top}
          onOpenSearch={openTopSearch}
          onCloseSearch={closeTopSearch}
        />
      )}

      <ErrorGuard name="右侧面板" resetKey={edge.right} onError={() => sectionFailed('右侧面板')}>
        <AccountDock
          visible={edge.right}
          selectedPlatform={drawerPlatform}
          loginNonce={loginNonce}
          accountListNonce={accountListNonce}
          closeNonce={dockClose.right}
          onReplayOnboarding={onboarding.enabled ? replayOnboarding : undefined}
          platforms={platforms}
          accounts={accounts}
          bgSetting={bgSetting}
          coverMode={bgCoverMode}
          lyricSettings={lyricSettings}
          uiHideCards={uiHideCards}
          uiHideLyrics={uiHideLyrics}
          onEnter={enterRight}
          onLeave={leaveRight}
          onSelectPlatform={setDrawerPlatform}
          onRefreshAccount={refreshAccount}
          onSelectBg={handleSelectBg}
          onFile={handleBgFile}
          onCoverMode={handleCoverMode}
          onFontSize={handleLyricFontSize}
          onLayerMode={handleLayerMode}
          onCurrentScale={handleCurrentScale}
          onLyricLayout={handleLyricLayout}
          onLyricColorSource={handleLyricColorSource}
          onCustomColor={handleCustomColor}
          onLyricBold={handleLyricBold}
          onListenSettings={handleListenSettings}
          onToggleHideCards={toggleHideCards}
          onToggleHideLyrics={toggleHideLyrics}
          onOpenWallpapers={openWallpapers}
          glassTheme={glassTheme}
          onGlassTheme={setGlassTheme}
          perfPriority={perfPriority}
          onPerfPriority={setPerfPriority}
          perfAutoLevel={perfAutoLevel}
          near={near.right}
          coverUrl={playerState.song?.cover ?? ''}
          lyricLines={lyricLines}
          onPinChange={pinRight}
          onToast={setModeToast}
        />
      </ErrorGuard>

      <ErrorGuard name="左侧面板" resetKey={edge.left} onError={() => sectionFailed('左侧面板')}>
        <PlaylistDock
          visible={edge.left}
          accounts={accounts}
          importStatus={importer.importStatus}
          importMessage={importer.importMessage}
          onEnter={enterLeft}
          onLeave={leaveLeft}
          onImportPlaylist={importer.importPlaylistId}
          onImportUrl={importer.importUrl}
          onGoLogin={handleGoLogin}
          onRefreshAll={handleRefreshAll}
          songs={songs}
          currentPlaylist={playlist.currentPlaylist}
          onPlaySongFromList={playSongFromList}
          onPlayPlaylist={playPlaylistFromStart}
          onSongContextMenu={openContextMenu}
          onOpenLocal={importer.openLocal}
          near={near.left}
          onPinChange={pinLeft}
          openRequest={playlistDockRequest}
          closeNonce={dockClose.left}
          mergedPlaylists={merged.mergedPlaylists}
          mergeBusy={merged.mergeBusy}
          mergeError={merged.mergeError}
          mergeNotice={merged.mergeNotice}
          onImportMerged={importer.importMergedPlaylist}
          onCreateMerged={handleCreateMerged}
          onUpdateMerged={handleUpdateMerged}
          onRefreshMerged={handleRefreshMerged}
          onDeleteMerged={merged.deleteMerged}
          onClearCurrentPlaylist={handleClearCurrentPlaylist}
          onClearMergeFeedback={merged.clearMergeFeedback}
          recommendationEnabled={recommendation.enabled}
          onOpenRecommendation={recommendation.enabled ? openRecommendation : undefined}
          inFlow={!!flow.view}
          onToggleFlow={recommendation.enabled ? toggleFlow : undefined}
        />
      </ErrorGuard>

      <button ref={centerRef} className="center-btn glass-g2" onClick={handleReset} aria-label="回到中心" data-tip="回到中心">
        {/* 准星（审查第 18 条），统一图标集 */}
        <span>
          <IconLocate size={18} />
        </span>
      </button>

      {/* 常驻聆听的收起键（2026-11-22）：和听音空间左上角的收起键同一个样子，只在常驻聆听时出现（styles.css .listen-exit） */}
      <button type="button" className="listen-exit" onClick={exitListen} aria-label="离开聆听" data-tip="收起（Esc）" data-tip-side="right">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9.5l6 6 6-6" />
        </svg>
      </button>

      {/* 开发者工具：歌词来源面板（默认隐藏，Ctrl+Shift+L 开关） */}
      <LyricSourceProbe info={lyricDebugInfo} />
      <SpaceLabPanel songCount={songs.length} />

      <ErrorGuard name="播放条" resetKey={songKey} onError={() => sectionFailed('播放条')}>
        <PlayerSurface variant="compact">
          <BottomPlayer
            qualities={playerState.qualities}
            quality={playerState.quality || preferredQuality()}
            mode={playerState.mode}
            onSelectQuality={handleQualitySelect}
            onLoadSources={loadPlaybackSources}
            onSelectSource={handleSelectSource}
            onCycleMode={cycleModeWithToast}
            onOpenNowPlaying={openNowPlaying}
            onOpenComments={openCommentsModal}
            onOpenSongDetail={openSongDetailModal}
            onOpenArtist={openArtistByName}
            onRelogin={handleGoLogin}
            loggedDirectCount={loggedDirectCount}
            spotifyBlocked={spotifyBlocked}
            onOpenAccounts={handleEmptyLogin}
          />
        </PlayerSurface>
      </ErrorGuard>

      <OverlayStack
        nowPlayingOpen={nowPlayingOpen}
        lines={lyricLines}
        lyricLoading={lyricLoading}
        listenPane={listenPane}
        onListenPaneBack={closeListenPane}
        onOpenSongDetail={openSongDetailModal}
        onOpenLyricVersions={openLyricVersions}
        lyricInfo={lyricDebugInfo}
        onOpenArtistByName={openArtistByName}
        wallpaperOpen={wallpaperOpen}
        infoModal={infoModal}
        modeToast={modeToast}
        contextMenu={contextMenu}
        onCloseNowPlaying={closeNowPlaying}
        onCloseWallpaper={closeWallpaper}
        onApplyWallpaper={handleWallpaperApply}
        onCloseInfo={closeInfo}
        onOpenComments={openCommentsFor}
        onOpenArtist={openArtistFromChip}
        onOpenAlbum={openAlbum}
        onPlayArtistTrack={handlePlayArtistTrack}
        onSongContextMenu={openContextMenu}
        onCloseContextMenu={closeContextMenu}
        onInsertNext={insertNextSong}
        onPlayNow={playTrackNow}
        onViewArtist={viewTrackArtist}
        onViewAlbum={viewTrackAlbum}
        onCopyLink={copyTrackLink}
        onSectionError={setModeToast}
      />
      <ErrorGuard name="新手引导" onError={() => sectionFailed('新手引导', () => { setObActive(false); handleObFinish(null); })}>
        {obRun > 0 && (
          <Onboarding
            appRef={appRef}
            run={obRun}
            accounts={accounts}
            songCount={songs.length}
            importing={importing}
            playing={playerState.playing}
            edge={edge}
            winButtons={nativeShell && window.nebulaAPI?.platform !== 'darwin'}
            onActiveChange={setObActive}
            onCommand={handleObCommand}
            onFinish={handleObFinish}
            onToast={setModeToast}
          />
        )}
      </ErrorGuard>
      <FirstTimeHints appRef={appRef} enabled={onboarding.enabled && onboarding.done && !obActive} playing={playerState.playing} />
      <ErrorGuard name="更新说明">
        <WhatsNew blocked={obActive || !!infoModal || loginSheetOpen} />
      </ErrorGuard>
      <ErrorGuard name="登录弹窗" onError={() => sectionFailed('登录弹窗', () => setLoginSheetOpen(false))}>
        <LoginSheet onOpenChange={setLoginSheetOpen} />
      </ErrorGuard>
      <TooltipLayer />
        </main>
      </VisualAtmosphereProvider>
    </InterfaceSettingsProvider>
  );
}
