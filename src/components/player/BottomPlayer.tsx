import { memo } from 'react';
import { audioPlayer, formatTime, type PlayMode } from '../../lib/audio/AudioPlayer';
import { useAudioPlayer } from '../../lib/audio/useAudioPlayer';
import { ProgressLine } from './ProgressLine';
import { VolumeControl } from './VolumeControl';
import { QueueControl } from './QueueControl';
import { QualityControl } from './QualityControl';
import type { DesktopPlaybackSourceOption } from '../../lib/playlist/ipcClient';
import type { PlaybackSourceSwitchResult, QualitySwitchResult } from '../../lib/audio/desktopPlayback';
import { platformName } from '../../lib/quality';
import { placeholderBg } from '../../lib/coverPlaceholder';
import { coverCame, useCover } from '../../lib/coverRetry';
import {
  IconPrev,
  IconNext,
  IconPlay,
  IconPause,
  IconModeSequential,
  IconModeShuffle,
  IconModeRepeatOne,
  IconComments,
} from './icons';

interface BottomPlayerProps {
  mode: PlayMode;
  qualities: { level: string; label: string; needsVip?: boolean; needsSvip?: boolean }[];
  quality: string;
  onCycleMode: () => void;
  onSelectQuality: (level: string) => Promise<QualitySwitchResult> | void;
  onLoadSources?: () => Promise<DesktopPlaybackSourceOption[]>;
  onSelectSource?: (platform: string) => Promise<PlaybackSourceSwitchResult> | void;
  onOpenNowPlaying: () => void;
  onOpenComments: () => void;
  onOpenSongDetail: () => void;
  onOpenArtist: (artistName: string) => void;
  /** 提示「登录已过期」时点它去重新登录（#157） */
  onRelogin: (platform: string) => void;
  /** 已登录、能直接出整曲的平台数（国内五家 + 自检通过的 Spotify）：用于试听 / 无源时给出克制的多平台引导 */
  loggedDirectCount?: number;
  /** Spotify 已登录但自检确认不能直接播放：Spotify 歌单的歌转试听时，引导里说清原因 */
  spotifyBlocked?: boolean;
  /** 点击引导提示时打开右侧「账号」平台列表 */
  onOpenAccounts?: () => void;
}

/** 播放失败是因为登录过期：返回要重新登录的平台（后端只对 QQ 报这个错，文案里带「QQ」）。 */
export function lapsedPlatformOf(error: string | null | undefined, source: string | undefined): string | null {
  if (!error || !/登录已过期/.test(error)) return null;
  return /QQ/.test(error) ? 'qq' : source || null;
}

/** 试听 / 游客兜底受限时给出的温和引导文案（不改变原有登录过期逻辑，也不打扰本地 / 演示曲目）。 */
export function playbackGuideOf(
  error: string | null | undefined,
  song: { source?: string; trial?: boolean; via?: { platform: string } } | null | undefined,
  loggedDirectCount: number,
  canOpenAccounts: boolean,
  spotifyBlocked = false,
): { text: string; tip?: string; clickable: boolean } | null {
  if (!song || song.source === 'demo' || song.source === 'local') return null;
  const viaPlat = song.via?.platform || song.source || '';
  const viaLabel = viaPlat ? platformName(viaPlat) : '';
  // Spotify 歌单里的歌、而这个 Spotify 账号不能直接播放（自检确认）：说清原因，并告诉用户连一个平台就能听完整的同一首
  if (spotifyBlocked && song.source === 'spotify' && canOpenAccounts && loggedDirectCount === 0 && (song.trial || error)) {
    if (error && lapsedPlatformOf(error, song.source)) return null;
    return {
      text: song.trial ? '试听片段 · Spotify 未开放此账号播放，连一个平台听完整版 ›' : '暂无整曲 · 连一个常用平台，Spotify 歌单就能完整播放 ›',
      tip: '连接一个常用平台后，你 Spotify 歌单里的歌会按同一首从那里完整播放',
      clickable: true,
    };
  }
  if (error) {
    if (lapsedPlatformOf(error, song.source)) return null;
    if (!canOpenAccounts || loggedDirectCount >= 2) return null;
    if (/试听片段已结束/.test(error)) {
      return {
        text: loggedDirectCount === 0
          ? '试听已结束 · 登录常用国内平台可听完整曲库 ›'
          : '试听已结束 · 多连一个常用平台可自动补全版权 ›',
        tip: '打开账号面板，连接更多平台互补音源与歌词',
        clickable: true,
      };
    }
    if (/未获取到可播音源|需要登录|权限或版权|暂不可用/.test(error) && !/正在/.test(error)) {
      return {
        text: loggedDirectCount === 0
          ? '暂无可播整曲 · 登录常用国内平台即可接续播放 ›'
          : '当前平台暂无整曲 · 多连一个平台可自动补全 ›',
        tip: '打开账号面板，连接更多平台互补音源与歌词',
        clickable: true,
      };
    }
    return null;
  }
  if (!song.trial) return null;
  const from = viaLabel ? `（${viaLabel}${loggedDirectCount === 0 ? '游客' : ''}）` : '';
  if (canOpenAccounts && loggedDirectCount === 0) {
    return {
      text: `试听片段${from} · 登录常用平台可解锁完整曲库 ›`,
      tip: '点击打开账号面板',
      clickable: true,
    };
  }
  if (canOpenAccounts && loggedDirectCount === 1) {
    return {
      text: `试听片段${from} · 多连一个平台可自动补全版权 ›`,
      tip: '点击打开账号面板',
      clickable: true,
    };
  }
  return {
    text: `试听片段${from} · 完整版需对应平台会员`,
    clickable: false,
  };
}

const MODE_ICON = {
  sequential: <IconModeSequential />,
  random: <IconModeShuffle />,
  'repeat-one': <IconModeRepeatOne />,
};

/**
 * 底部播放器（PlayerSurface compact 态内容，NEBULA_UI_SYSTEM §9.1）：
 * 左 Now Playing Object / 中 Playback Core / 右 Utility Cluster，按视觉权重而非等宽排列。
 * 听音空间打开时（.app[data-ls]）播放条缩成胶囊：左侧封面与歌名淡出，改显示 .bp-left-time。
 */
export const BottomPlayer = memo(function BottomPlayer({
  mode,
  qualities,
  quality,
  onCycleMode,
  onSelectQuality,
  onLoadSources,
  onSelectSource,
  onOpenNowPlaying,
  onOpenComments,
  onOpenSongDetail,
  onOpenArtist,
  onRelogin,
  loggedDirectCount = 0,
  spotifyBlocked = false,
  onOpenAccounts,
}: BottomPlayerProps) {
  const state = useAudioPlayer();
  const hasSong = !!state.song;
  const cover = state.song?.cover;
  const { lost, onLost } = useCover(cover);
  const timeText = `${formatTime(state.currentTime)} / ${formatTime(state.duration)}`;
  const lapsedPlat = lapsedPlatformOf(state.error, state.song?.source);
  const guide = lapsedPlat ? null : playbackGuideOf(state.error, state.song, loggedDirectCount, !!onOpenAccounts, spotifyBlocked);
  return (
    <div className={`bp-shell${state.loading ? ' is-loading' : ''}`}>
      <ProgressLine current={state.currentTime} duration={state.duration} disabled={!hasSong} playing={state.playing} />
      {/* 悬停播放条时显示在进度线右端下方；听音空间里由左侧的 .bp-left-time 代替 */}
      <span className="bp-time" aria-hidden="true">
        {timeText}
      </span>
      <span className="bp-left-time" aria-hidden="true">
        {timeText}
      </span>
      <div className="bp-row">
        {/* 左：Now Playing Object */}
        <div className="bp-now">
          <button
            className="bp-cover"
            data-np-cover
            style={{ background: placeholderBg(state.song?.hue1, state.song?.hue2) }}
            aria-label="进入听音空间"
            data-tip="进入听音空间"
            disabled={!hasSong}
            onClick={onOpenNowPlaying}
          >
            {/* 用 <img> 不用背景图：背景图没取到时没有任何通知，没法再试 */}
            {cover && !lost && <img key={cover} className="cover-img" src={cover} onLoad={() => coverCame(cover)} onError={onLost} alt="" draggable={false} />}
          </button>
          <div className="bp-meta">
            <button className="bp-title" disabled={!hasSong} onClick={onOpenSongDetail} data-tip="查看歌曲详情">
              {state.song?.title ?? '未在播放'}
            </button>
            {lapsedPlat ? (
              // 登录过期（#157）：警告色，整句可点，直接打开该平台的登录
              <button
                type="button"
                className="bp-status is-warn is-action"
                role="status"
                data-tip="重新登录"
                onClick={() => onRelogin(lapsedPlat)}
              >
                {state.error}
              </button>
            ) : guide ? (
              guide.clickable && onOpenAccounts ? (
                <button
                  type="button"
                  className="bp-status is-guide is-action"
                  role="status"
                  data-tip={guide.tip}
                  onClick={onOpenAccounts}
                >
                  {guide.text}
                </button>
              ) : (
                <span className="bp-status is-guide" role="status">
                  {guide.text}
                </span>
              )
            ) : state.error ? (
              // 状态提示临时占用歌手这一行，不新增一行、不把播放条顶高（#106）；
              // 进行中的提示用中性灰，只有真的失败才用警示色（审查第 15 条）
              <span
                className={`bp-status${/失败|不可用/.test(state.error) && !/正在/.test(state.error) ? ' is-danger' : ''}`}
                role="status"
              >
                {state.error}
              </span>
            ) : (
            <button
              className="bp-artist"
              disabled={!hasSong || !state.song?.artist}
              onClick={() => state.song && onOpenArtist(state.song.artist)}
              data-tip="查看歌手"
            >
              {state.song ? state.song.artist : '点击星云卡片开始播放'}
            </button>
            )}
          </div>
        </div>

        {/* 中：Playback Core（播放 / 暂停无底，只有图形略大） */}
        <div className="bp-core">
          <button className="bp-ctrl" aria-label="上一首" disabled={!hasSong} onClick={() => audioPlayer.prev()}>
            <IconPrev />
          </button>
          <button
            className="bp-play"
            aria-label={state.playIntent ? '暂停' : '播放'}
            disabled={!hasSong}
            onClick={() => audioPlayer.toggle()}
          >
            {state.playIntent ? <IconPause /> : <IconPlay />}
          </button>
          <button className="bp-ctrl" aria-label="下一首" disabled={!hasSong} onClick={() => audioPlayer.next()}>
            <IconNext />
          </button>
        </div>

        {/* 右：Utility Cluster（按权重，非等宽按钮游行） */}
        <div className="bp-tools">
          <button
            className={`bp-ctrl${mode !== 'sequential' ? ' is-active' : ''}`}
            aria-label="播放模式"
            data-tip="切换播放模式"
            disabled={!hasSong}
            onClick={onCycleMode}
          >
            {MODE_ICON[mode]}
          </button>
          <VolumeControl state={state} />
          <QueueControl />
          <QualityControl
            qualities={qualities}
            quality={quality}
            songKey={state.song ? `${state.song.source}:${state.song.sourceId || state.song.id}` : ''}
            source={state.song?.via ? platformName(state.song.via.platform) : undefined}
            trial={!!state.song?.trial}
            activePlatform={state.song?.via?.platform ?? state.song?.source}
            onSelectQuality={onSelectQuality}
            onLoadSources={onLoadSources}
            onSelectSource={onSelectSource}
            onOpenAccounts={
              onOpenAccounts && loggedDirectCount < 2 && state.song && state.song.source !== 'demo' && state.song.source !== 'local'
                ? onOpenAccounts
                : undefined
            }
          />
          <button className="bp-ctrl" aria-label="评论" data-tip="查看评论" disabled={!hasSong} onClick={onOpenComments}>
            <IconComments />
          </button>
        </div>
      </div>
    </div>
  );
});
