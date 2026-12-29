import type { Track } from '../catalog';
import { sourceTiming, type SourceTiming } from './sourceLifetime';

export type PlayMode = 'sequential' | 'repeat-one' | 'random';

export interface AudioPlayerState {
  song: Track | null;
  playing: boolean;
  /** 用户希望播放；取链/缓冲时仍为true，实际出流仍由playing表示。 */
  playIntent: boolean;
  loading: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  /** 当前曲目音频加载失败（用于 UI 置灰）。 */
  failed: boolean;
  /** 最近一次播放失败原因（供底部播放条提示）。 */
  error: string | null;
  /** 当前歌曲可用的音质档位。*/
  qualities: { level: string; label: string; needsVip?: boolean; needsSvip?: boolean }[];
  /** 当前音质档位。*/
  quality: string;
  /** 播放模式：顺序 / 单曲循环 / 随机。 */
  mode: PlayMode;
}

/** 取链的兜底上限：后端自己最多用 11 秒（Spotify 冷启动），再加 2 秒断网确认，这里要比它们都长。 */
const RESOLVE_STALL_MS = 14000;
/** 断网后最多替用户等这么久。 */
const OFFLINE_WAIT_MS = 10 * 60000;

type Listener = () => void;
export interface ResolveContext { signal: AbortSignal; forceRefresh: boolean }
/** 需要用户处理的登录失败不能用自动跳歌掩盖。 */
export class PlaybackResolutionError extends Error {
  /** offline = 断网：停在原曲等网络恢复，见 AudioPlayer.waitForNetwork。 */
  constructor(message:string,readonly terminal=false,readonly offline=false){super(message);this.name='PlaybackResolutionError';}
}

/** 播放偏好（音量、静音、播放顺序）的持久化：localStorage，读不到 / 私密模式时用默认值。 */
const PREFS_KEY = 'music-nebula.player';
/** 上次在放的那首和位置（#220）。 */
const POS_KEY = 'music-nebula.position';
interface PlayerPrefs { volume: number; muted: boolean; mode: PlayMode }
function readPlayerPrefs(): PlayerPrefs | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null;
    if (!raw) return null;
    const o = JSON.parse(raw) as Partial<PlayerPrefs>;
    const volume = typeof o.volume === 'number' && Number.isFinite(o.volume) ? Math.min(1, Math.max(0, o.volume)) : 0.9;
    const mode: PlayMode = o.mode === 'random' || o.mode === 'repeat-one' ? o.mode : 'sequential';
    return { volume, muted: o.muted === true, mode };
  } catch {
    return null;
  }
}
function writePlayerPrefs(p: PlayerPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ volume: Math.round(p.volume * 1000) / 1000, muted: p.muted, mode: p.mode }));
  } catch {
    /* 私密模式 */
  }
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * 全局单例 HTML5 Audio 播放器。
 * - 事件驱动：订阅者可实时拿到 playing / currentTime / duration / 错误等状态；
 * - 自动队列：playSong(track, queue) 后 next/prev 在队列内循环；
 * - 容错：音频加载失败自动跳过下一首（连续失败达到队列长度则停止）。
 */
/** 换歌单后仍在播放的旧歌单曲目使用的 id：不与任何曲库下标冲突（见 adoptQueue）。 */
export const FOREIGN_SONG_ID = -1;

class AudioPlayer {
  el: HTMLAudioElement;
  private listeners = new Set<Listener>();
  /** 下一首音源解析好时的通知（歌词预取用，#198）。 */
  private upcomingListeners = new Set<(track: Track) => void>();
  /** 播放队列。曲库、歌单会把自己的数组直接传进来共用，所以这里只能整份换新，不能原地增删（会改坏曲库）。 */
  private queue: readonly Track[] = [];
  private flowNavigation: ((step: -1 | 1, automatic?: boolean) => void) | null = null;
  /** 当前播放顺序（queue 下标序列）：顺序模式为恒等序，随机模式为 Fisher-Yates 洗牌序。 */
  private order: number[] = [];
  /** 在 order 中的当前位置。 */
  private pos = -1;
  /** 队列或播放顺序变更版本号（供星流「当前歌单」视图同步重排）。 */
  private orderVersion = 0;
  /** 通过「下一首播放」插入、尚在等待播放的 queue 下标集合（FIFO 段标记）。 */
  private viaNextIdx = new Set<number>();
  private mode: PlayMode = 'sequential';
  private failStreak = 0;
  private consecutiveSkips = 0;
  private retriedSongId: number | null = null;
  /** 上一次断流重取时的播放位置：放过这一段之后再断，算新的一次，可以再重取。 */
  private retriedAt = 0;
  /** 已经按「放完」处理过的代次：试听片段到头可能先由 timeupdate 判定、随后 ended 又来一次，只认第一次。重新出声就清掉。 */
  private finishedGeneration = -1;
  private stallTimer: number | null = null;
  private generation = 0;
  private request: AbortController | null = null;
  private skipTimer: number | null = null;
  /** 断网等待：下一次重试的计时器，以及从什么时候开始等的（不在等就是 null）。 */
  private netTimer: number | null = null;
  private offlineSince: number | null = null;
  private wantsPlay = false;
  private activeSource = false;
  private pendingSeek = 0;
  private sourceTimes = new WeakMap<Track, SourceTiming & { url:string }>();
  private warm: { key:string; control:AbortController; track?:Track; el?:HTMLAudioElement } | null = null;
  /** 临时单曲（网络搜索点播）备份：播放结束后自动接回原队列。 */
  private transientBackup: { queue: readonly Track[]; order: number[]; pos: number } | null = null;

  /**
   * 音源失败重试器（由 App 注入）：
   * 主平台取流失败 / <audio> onerror 时，先尝试兜底检索再决定是否跳歌。
   */
  retryResolver?: (track: Track, reason: 'empty' | 'error', context?: ResolveContext) => Promise<Track | null>;
  /** 空音源快速解析器（next/prev/ended 遇未解析歌曲时走主平台取链，避免搜索兜底拖慢切歌）。 */
  emptyResolver?: (track: Track, reason: 'empty' | 'error', context?: ResolveContext) => Promise<Track | null>;

  state: Omit<AudioPlayerState, 'playIntent'> = {
    song: null,
    playing: false,
    loading: false,
    currentTime: 0,
    duration: 0,
    volume: 0.9,
    muted: false,
    failed: false,
    error: null,
    qualities: [],
    quality: '',
    mode: 'sequential',
  };

  constructor() {
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.volume = 0.9;
    // 音量、静音、播放顺序随重开保留（2026-11-21，#220）：先读回上次的值再挂事件，读回本身不触发保存
    const p = readPlayerPrefs();
    if (p) {
      this.el.volume = p.volume;
      this.el.muted = p.muted;
      this.mode = p.mode;
      this.state.volume = p.volume;
      this.state.muted = p.muted;
      this.state.mode = p.mode;
    }
    this.bindMedia(this.el, true);
    // 测试环境的模拟 window 可能没有 addEventListener（player-regression）
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => this.savePosition());
      window.addEventListener('online', () => this.retryNetwork());
    }
  }

  private savePrefs(): void {
    writePlayerPrefs({ volume: this.el.volume, muted: this.el.muted, mode: this.mode });
  }

  /** 播放位置随重开保留（#220）：只记当前这首在放的位置；重开恢复同一首时，进度条停在那里，第一次点播放从那里接着放。 */
  private posSavedAt = 0;
  /** 会话恢复后还没加载过音源：第一次点播放从 state.currentTime（恢复的位置，或之后拖到的位置）开始。 */
  private resumeFromState = false;
  private savePosition(): void {
    const song = this.state.song;
    if (!song || !this.activeSource) return;
    this.posSavedAt = Date.now();
    try {
      localStorage.setItem(POS_KEY, JSON.stringify({ id: this.identity(song), t: Math.round(this.state.currentTime * 10) / 10, d: Math.round(this.state.duration) }));
    } catch {
      /* 私密模式 */
    }
  }
  /** 恢复出来的这首如果就是上次在放的那首，把进度设回上次的位置（开头 3 秒内、离结尾不到 5 秒的不恢复）。 */
  private restorePosition(track: Track): void {
    this.resumeFromState = true;
    try {
      const o = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as { id?: string; t?: number; d?: number } | null;
      if (!o || o.id !== this.identity(track) || typeof o.t !== 'number' || !Number.isFinite(o.t)) return;
      const d = this.state.duration || o.d || 0;
      if (o.t < 3 || (d > 0 && o.t > d - 5)) return;
      if (!(this.state.duration > 0) && o.d) this.state.duration = o.d;
      this.state.currentTime = o.t;
    } catch {
      /* ignore */
    }
  }

  private bindMedia(el: HTMLAudioElement, add: boolean): void {
    const events = {timeupdate:this.onTimeUpdate,loadedmetadata:this.onMeta,durationchange:this.onMeta,play:this.onPlay,
      playing:this.onPlaying,pause:this.onPause,waiting:this.onWaiting,ended:this.onEnded,error:this.onError,volumechange:this.onVolume};
    for (const [name,handler] of Object.entries(events)) {
      if (add) el.addEventListener(name,handler); else el.removeEventListener(name,handler);
    }
  }
  private identity(t: Track): string { return `${t.source}:${t.sourceId || t.id}`; }
  private upcoming(): Track | undefined {
    if (this.mode === 'repeat-one' && !this.transientBackup) return undefined;
    const b = this.transientBackup;
    if (b) {
      // 临时插播期间若通过「下一首播放」追加了待播曲目，优先预取下一首临时插队曲
      if (this.pos >= 0 && this.pos + 1 < this.order.length) {
        return this.queue[this.order[this.pos + 1]!];
      }
      if (!b.order.length || (this.mode === 'random' && b.pos + 1 >= b.order.length)) return undefined;
      return b.queue[b.order[(b.pos + 1) % b.order.length]!];
    }
    if (!this.order.length || (this.mode === 'random' && this.pos + 1 >= this.order.length)) return undefined;
    return this.queue[this.order[(this.pos + 1) % this.order.length]!];
  }
  private discardWarm(): void {
    const warm=this.warm; this.warm=null;
    warm?.control.abort();
    if (warm?.el) { warm.el.pause();warm.el.removeAttribute('src');warm.el.load(); }
  }
  /** 只预取下一首，临近结束才缓冲；第二个元素永远不提前播放。 */
  private prefetch(): void {
    const next=this.upcoming(), key=next && this.identity(next);
    if (this.warm && this.warm.key!==key) this.discardWarm();
    const trialEnd=this.state.song?.trialEndTime, end=trialEnd ? Math.min(this.state.duration,trialEnd/1000) : this.state.duration;
    if (!next || this.warm || !this.state.playing || end-this.state.currentTime>45) return;
    const warm={key:key!,control:new AbortController()} as NonNullable<AudioPlayer['warm']>;
    this.warm=warm;
    const resolver=this.emptyResolver ?? this.retryResolver;
    void Promise.resolve(next.audio && !this.expired(next) ? next : resolver?.(next,'empty',{signal:warm.control.signal,forceRefresh:false})).then(track=>{
      if (this.warm!==warm || warm.control.signal.aborted || !track?.audio) return;
      warm.track={...track,...this.timingFor(track)};
      warm.el=new Audio();warm.el.preload='auto';warm.el.volume=this.el.volume;warm.el.muted=this.el.muted;
      warm.el.src=track.audio;warm.el.load();
      for (const fn of this.upcomingListeners) { try { fn(warm.track); } catch { /* 预取失败不影响播放 */ } }
    }).catch(()=>{});
  }

  /** 队列里的下一首（只读，不触发解析）；单曲循环、随机放到最后一首时没有。 */
  peekUpcoming(): Track | undefined { return this.upcoming(); }

  /** 下一首的音源解析好时通知：兜底播放的歌这时才知道实际供流那首（歌词预取用，#198）。 */
  onUpcomingResolved(fn: (track: Track) => void): () => void {
    this.upcomingListeners.add(fn);
    return () => this.upcomingListeners.delete(fn);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState(): AudioPlayerState {
    return { ...this.state, playIntent: this.wantsPlay };
  }

  /** 音质等异步操作必须绑定当前播放代次，曲目 id 本身可能被曲库复用。 */
  getGeneration(): number { return this.generation; }

  /** 当前播放位置（秒）：直接读音频元素，比 state.currentTime（timeupdate 约 4Hz）更实时；没有音源时退回 state。 */
  position(): number {
    if (!this.el.getAttribute('src')) return this.state.currentTime;
    return this.el.currentTime || 0;
  }

  /** 播放指定歌曲；可选传入整个队列用于上一首/下一首。 */
  playSong(track: Track, queue?: Track[]): void {
    this.transientBackup = null;
    this.viaNextIdx.clear();
    if (queue && queue.length) {
      this.queue = queue;
    }
    if (!this.queue.length) {
      this.queue = [track];
    }
    const trackIdx = this.queue.findIndex((t) => t.id === track.id);
    const startIdx = trackIdx < 0 ? 0 : trackIdx;
    if (this.mode === 'random') {
      this.order = this.buildRandomOrder(false);
      const at = this.order.indexOf(startIdx);
      if (at > 0) {
        this.order.splice(at, 1);
        this.order.unshift(startIdx);
      }
      this.pos = 0;
    } else {
      this.order = this.buildIdentityOrder();
      this.pos = this.order.indexOf(startIdx);
      if (this.pos < 0) this.pos = 0;
    }
    this.failStreak = 0;
    this.retriedSongId = null;
    this.consecutiveSkips = 0;
    this.orderVersion++;
    this.loadAtOrder(this.pos);
  }

  /**
   * 播放单曲（网络搜索点播等）：不替换当前播放队列、不影响 Z2 卡片；
   * 该曲播放结束后（或用户切下一首时）自动接回原队列继续。
   */
  playTransient(track: Track): void {
    if (!this.queue.length || !this.state.song) {
      this.playSong(track, [track]);
      return;
    }
    this.viaNextIdx.clear();
    this.transientBackup ??= { queue: this.queue, order: [...this.order], pos: this.pos };
    this.queue = [track];
    this.order = [0];
    this.pos = 0;
    this.failStreak = 0;
    this.consecutiveSkips = 0;
    this.retriedSongId = null;
    this.orderVersion++;
    this.loadAtOrder(0);
  }

  setFlowNavigation(navigate: ((step: -1 | 1, automatic?: boolean) => void) | null): void {
    this.flowNavigation = navigate;
  }

  playFlowTrack(track: Track): void {
    this.transientBackup ??= { queue: this.queue, order: [...this.order], pos: this.pos };
    this.queue = [track];
    this.order = [0];
    this.pos = 0;
    this.failStreak = 0;
    this.consecutiveSkips = 0;
    this.loadTrack(track);
  }

  pauseFlowTrack(id: number): void {
    if (this.state.song?.id !== id) return;
    if (this.wantsPlay) this.toggle();
  }

  /** 为星流「当前歌单」模式返回真实播放队列的只读滑动窗口（含当前曲与前后待播曲，O(1) 切片）。 */
  getFlowQueueView(): {
    items: { track: Track; order: number; key: string }[];
    cursor: number;
    current: Track | null;
    canPrev: boolean;
    canNext: boolean;
    orderVersion: number;
    mode: PlayMode;
    hasPlaylist: boolean;
  } {
    const backup = this.transientBackup;
    const q = backup ? backup.queue : this.queue;
    const ord = backup ? backup.order : this.order;
    const p = backup ? backup.pos : this.pos;
    if (!q.length || !ord.length) {
      return {
        items: [],
        cursor: -1,
        current: null,
        canPrev: false,
        canNext: false,
        orderVersion: this.orderVersion,
        mode: this.mode,
        hasPlaylist: false,
      };
    }
    if (!backup && p < 0 && this.state.song) {
      const items: { track: Track; order: number; key: string }[] = [
        {
          track: this.state.song,
          order: -1,
          key: `foreign:${this.state.song.source}:${this.state.song.sourceId ?? this.state.song.id}`,
        },
      ];
      const end = Math.min(ord.length, 14);
      for (let i = 0; i < end; i++) {
        const track = q[ord[i]!];
        if (!track) continue;
        items.push({ track, order: i, key: `${track.source}:${track.sourceId ?? track.id}:${i}` });
      }
      return {
        items,
        cursor: -1,
        current: this.state.song,
        canPrev: false,
        canNext: ord.length > 0,
        orderVersion: this.orderVersion,
        mode: this.mode,
        hasPlaylist: true,
      };
    }
    const curIdx = p >= 0 && p < ord.length ? p : 0;
    const start = Math.max(0, curIdx - 2);
    const end = Math.min(ord.length, curIdx + 14);
    const items: { track: Track; order: number; key: string }[] = [];
    for (let i = start; i < end; i++) {
      const track = q[ord[i]!];
      if (!track) continue;
      items.push({ track, order: i, key: `${track.source}:${track.sourceId ?? track.id}:${i}` });
    }
    return {
      items,
      cursor: curIdx,
      current: q[ord[curIdx]!] ?? null,
      canPrev: curIdx > 0,
      canNext: ord.length > 1,
      orderVersion: this.orderVersion,
      mode: this.mode,
      hasPlaylist: true,
    };
  }

  /** 星流「当前歌单」模式的相对步进（支持滚轮合并多格直达目标，不经中间曲取链）。 */
  stepFlowPlaylist(delta: number): void {
    if (!delta) return;
    if (this.transientBackup) {
      const b = this.transientBackup;
      this.transientBackup = null;
      this.queue = b.queue;
      this.order = b.order;
      this.pos = b.pos;
      this.orderVersion++;
    }
    if (!this.queue.length || !this.order.length) return;
    if (this.order.length === 1) {
      this.loadAtOrder(0);
      return;
    }
    const base = this.pos < 0 ? (delta > 0 ? -1 : 0) : this.pos;
    if (delta > 0) {
      let target = base + delta;
      if (target >= this.order.length) {
        if (this.mode === 'random') this.order = this.buildRandomOrder(false);
        this.orderVersion++;
        target = target % this.order.length;
      }
      this.pos = target;
    } else {
      if (base <= 0) return;
      this.pos = Math.max(0, base + delta);
    }
    this.viaNextIdx.delete(this.order[this.pos]!);
    this.loadAtOrder(this.pos);
  }

  /** 从平台推荐流切回「当前歌单」或在歌单星流启动播放：若当前已在播歌单曲目则零中断保留。 */
  resumePlaylistFromFlow(autoPlay = true): boolean {
    if (this.transientBackup) {
      const b = this.transientBackup;
      this.transientBackup = null;
      this.queue = b.queue;
      this.order = b.order;
      this.pos = b.pos;
      this.orderVersion++;
      if (!this.queue.length) {
        this.emit();
        return false;
      }
      const idx = this.pos >= 0 && this.pos < this.order.length ? this.pos : 0;
      if (autoPlay) this.loadAtOrder(idx);
      else this.emit();
      return true;
    }
    if (!this.queue.length) return false;
    if (!this.state.song) {
      if (autoPlay) this.loadAtOrder(this.pos >= 0 && this.pos < this.order.length ? this.pos : 0);
    } else if (autoPlay && !this.wantsPlay && !this.state.loading) {
      this.toggle();
    }
    return true;
  }

  /**
   * 换歌单但不打断当前播放（2026-11-14 用户确认）：新歌单成为播放队列，位置停在第一首之前（pos = -1）。
   * 当前这首继续播（暂停着就继续暂停）；它播完、出错跳过，或用户点「下一首」时，从新歌单第一首接上，
   * 语义等同「播放全部」（随机模式下按随机顺序）。用户直接点新歌单里的歌则照常播放。
   * 当前曲换成不会冲突的 id：曲目 id 是曲库下标，新曲库里同一下标是另一首歌，不能让星云把它标成「正在播放」。
   */
  adoptQueue(tracks: Track[]): void {
    this.transientBackup = null;
    this.viaNextIdx.clear();
    this.queue = tracks;
    this.order = this.mode === 'random' ? this.buildRandomOrder(false) : this.buildIdentityOrder();
    this.pos = -1;
    const cur = this.state.song;
    if (cur) {
      // 正在播的这首也在新歌单里（例如重新载入同一个歌单）：对上它在新队列里的位置，播完接它的下一首
      const idx = cur.sourceId
        ? tracks.findIndex((t) => t.source === cur.source && t.sourceId === cur.sourceId)
        : -1;
      if (idx >= 0) {
        if (this.mode === 'random') {
          this.order.splice(this.order.indexOf(idx), 1);
          this.order.unshift(idx);
        }
        this.pos = this.order.indexOf(idx);
        this.state.song = { ...cur, id: tracks[idx]!.id };
      } else {
        this.state.song = { ...cur, id: FOREIGN_SONG_ID };
      }
    }
    this.orderVersion++;
    this.emit();
  }

  /**
   * 会话恢复「插播歌」：上次退出时正在播的歌不在歌单里（搜索 / 专辑 / 歌手页点播，或换歌单后留下的那首）。
   * 按插播的方式还原：屏幕上是那首歌，播完后接回歌单，从 resumeAfter 的下一首继续（-1 = 从第一首开始）。
   */
  restoreTransient(track: Track, queue: Track[], resumeAfter: number): void {
    this.cancelLoad();
    this.viaNextIdx.clear();
    const order = this.buildIdentityOrderFor(queue.length);
    this.transientBackup = { queue, order, pos: resumeAfter >= 0 && resumeAfter < queue.length ? resumeAfter : -1 };
    this.queue = [track];
    this.order = [0];
    this.pos = 0;
    this.state.song = track;
    this.state.currentTime = 0;
    this.state.duration = track.duration ?? 0;
    this.state.playing = false;
    this.state.loading = false;
    this.state.failed = false;
    this.state.error = null;
    this.restorePosition(track);
    this.orderVersion++;
    this.emit();
  }

  /**
   * 会话记忆用：当前歌不在歌单里时，播完它之后歌单从哪首接着放。
   * 返回「已经播到的那首」的曲目 id，也就是曲库下标（-1 = 从第一首开始）；当前歌就在歌单里时返回 null。
   * 不能返回队列下标：从队列里移除过歌之后，两者就对不上了。
   */
  getResumeIndex(): number | null {
    const b = this.transientBackup;
    if (b) return b.pos >= 0 && b.pos < b.order.length ? b.queue[b.order[b.pos]!]?.id ?? -1 : -1;
    if (this.pos < 0) return -1;
    return null;
  }

  /** 恢复上次会话：设置当前歌曲与队列，但不自动播放、不加载音源。 */
  restore(track: Track, queue?: Track[]): void {
    this.cancelLoad();
    this.viaNextIdx.clear();
    if (queue && queue.length) {
      this.queue = queue;
    }
    if (!this.queue.length) this.queue = [track];
    this.order = this.buildIdentityOrder();
    const idx = this.queue.findIndex((t) => t.id === track.id);
    this.pos = idx < 0 ? 0 : idx;
    this.state.song = this.queue[this.pos] ?? track;
    // 上次停在随机播放：恢复出来的这首放在洗牌序的第一位（和切到随机时一样）
    if (this.mode === 'random') {
      this.order = this.buildRandomOrder(true);
      this.pos = 0;
    }
    this.state.currentTime = 0;
    this.state.duration = this.state.song.duration ?? 0;
    this.state.playing = false;
    this.state.loading = false;
    this.state.failed = false;
    this.state.error = null;
    this.restorePosition(this.state.song);
    this.orderVersion++;
    this.emit();
  }

  /** 把歌曲插入到「下一首」段尾部（FIFO：先添加的先播；不打断当前播放）。 */
  insertNext(track: Track): void {
    if (!this.queue.length) {
      this.queue = [track];
      this.order = [0];
      this.pos = 0;
      this.viaNextIdx.clear();
      this.state.song = track;
      this.emit();
      return;
    }
    let idx = this.queue.findIndex((t) => t.id === track.id);
    if (idx < 0) {
      idx = this.queue.length;
      this.queue = [...this.queue, track];
    }
    const existingAt = this.order.indexOf(idx);
    // 正在播放的就是它：不需要插队（以前会把当前项挪走，队列快照里的「当前」错位）
    if (existingAt === this.pos) return;
    if (existingAt >= 0) {
      this.order.splice(existingAt, 1);
      // 删掉的位置在当前曲之前：当前曲在 order 里的位置随之前移一位
      if (existingAt < this.pos) this.pos--;
    }
    // this.pos 本身就是当前曲在 order 里的位置（以前误写成 order.indexOf(pos)，只有顺序模式且未插过队时才碰巧对）。
    // 跳过已插入的「下一首」段，插到段尾，保证多首按添加顺序播放
    let insertAt = this.pos + 1;
    while (insertAt < this.order.length && this.viaNextIdx.has(this.order[insertAt]!)) insertAt++;
    this.order.splice(insertAt, 0, idx);
    this.viaNextIdx.add(idx);
    this.orderVersion++;
    this.emit();
  }

  /** 队列快照（按实际播放顺序）：当前曲 + 即将播放。 */
  getQueueSnapshot(): { current: Track | null; upcoming: Track[] } {
    if (this.pos < 0 && this.queue.length) {
      // 刚换了歌单：当前曲是旧歌单留下的那首，即将播放 = 整份新队列
      return {
        current: this.state.song,
        upcoming: this.order.map((i) => this.queue[i]).filter((t): t is Track => !!t),
      };
    }
    if (this.pos < 0 || !this.queue.length || this.pos >= this.order.length) {
      return { current: null, upcoming: [] };
    }
    const current = this.queue[this.order[this.pos]!] ?? null;
    const transientUpcoming = this.order
      .slice(this.pos + 1)
      .map((i) => this.queue[i])
      .filter((t): t is Track => !!t);
    if (!this.transientBackup) {
      return { current, upcoming: transientUpcoming };
    }
    const b = this.transientBackup;
    const seen = new Set<number>(transientUpcoming.map((t) => t.id));
    if (current) seen.add(current.id);
    const start = b.pos < 0 ? 0 : b.pos + 1;
    const backupUpcoming = b.order
      .slice(start)
      .map((i) => b.queue[i])
      .filter((t): t is Track => !!t && !seen.has(t.id));
    return { current, upcoming: [...transientUpcoming, ...backupUpcoming] };
  }

  /** 从「即将播放」中移除（当前项不可移除）。 */
  removeUpcoming(trackId: number): void {
    const qIdx = this.queue.findIndex((t) => t.id === trackId);
    if (qIdx >= 0) {
      const at = this.order.indexOf(qIdx);
      if (at > this.pos) {
        this.order.splice(at, 1);
        this.queue = this.queue.filter((_, i) => i !== qIdx);
        // 队列删除导致下标前移：统一重映射 order 与 viaNext 段
        this.order = this.order.map((i) => (i > qIdx ? i - 1 : i));
        const remapped = new Set<number>();
        for (const i of this.viaNextIdx) {
          if (i === qIdx) continue;
          remapped.add(i > qIdx ? i - 1 : i);
        }
        this.viaNextIdx = remapped;
        this.orderVersion++;
        this.emit();
        return;
      }
    }
    if (this.transientBackup) {
      const b = this.transientBackup;
      const bIdx = b.queue.findIndex((t) => t.id === trackId);
      if (bIdx < 0) return;
      const bAt = b.order.indexOf(bIdx);
      if (bAt <= b.pos) return;
      b.order.splice(bAt, 1);
      b.queue = b.queue.filter((_, i) => i !== bIdx);
      b.order = b.order.map((i) => (i > bIdx ? i - 1 : i));
      this.orderVersion++;
      this.emit();
    }
  }

  /** 跳转到队列中的指定曲目并播放（队列 UI 点击）。 */
  playQueueItem(trackId: number): void {
    const qIdx = this.queue.findIndex((t) => t.id === trackId);
    if (qIdx >= 0) {
      const at = this.order.indexOf(qIdx);
      if (at >= 0) {
        this.viaNextIdx.delete(qIdx);
        this.loadAtOrder(at);
        return;
      }
    }
    if (this.transientBackup) {
      const b = this.transientBackup;
      const bIdx = b.queue.findIndex((t) => t.id === trackId);
      if (bIdx < 0) return;
      const bAt = b.order.indexOf(bIdx);
      if (bAt < 0) return;
      this.transientBackup = null;
      this.viaNextIdx.clear();
      this.queue = b.queue;
      this.order = b.order;
      this.pos = bAt;
      this.orderVersion++;
      this.loadAtOrder(bAt);
    }
  }

  toggle(): void {
    if (!this.state.song) return;
    if (this.wantsPlay && this.state.loading) {
      this.cancelLoad();
      this.state.loading = false;
      this.state.playing = false;
      this.state.error = null;
      this.emit();
      return;
    }
    // 会话恢复（restore）只设状态、不加载音源：第一次点播放时走完整的加载流程（解析音源、卡顿计时），
    // 以前直接对空 src 调 play()，会卡在「播放中 + 加载中」且没有声音
    if (!this.el.getAttribute('src')) {
      // 会话恢复后的第一次播放：从恢复的位置（或之后拖到的位置）接着放（#220）
      const at = this.resumeFromState ? this.state.currentTime || 0 : 0;
      // 换歌单后留下的那首（pos < 0）不在队列里：直接加载屏幕上显示的这首
      if (this.pos < 0) this.loadTrack(this.state.song, at);
      else if (at > 0 && this.pos < this.order.length && this.queue[this.order[this.pos]!]) this.loadTrack(this.queue[this.order[this.pos]!]!, at);
      else this.loadAtOrder(this.pos);
      return;
    }
    if (this.el.paused) {
      if (this.expired(this.state.song)) {
        this.loadTrack(this.state.song, this.el.currentTime || this.state.currentTime, true);
      } else {
        this.wantsPlay = true;
        this.state.loading = true;
        this.armStallTimer();
        this.playCurrent(this.generation);
      }
    } else {
      this.wantsPlay = false;
      this.clearStallTimer();
      this.el.pause();
    }
    this.emit();
  }

  next(): void {
    if (this.flowNavigation) { this.flowNavigation(1); return; }
    if (this.transientBackup) {
      // 临时插播队列中还有通过「下一首播放」排队的曲目时，先依次播完再接回原主队列
      if (this.pos + 1 < this.order.length) {
        this.pos++;
        this.viaNextIdx.delete(this.order[this.pos]!);
        this.loadAtOrder(this.pos);
        return;
      }
      const b = this.transientBackup;
      this.transientBackup = null;
      this.viaNextIdx.clear();
      this.queue = b.queue;
      this.order = b.order;
      this.pos = b.pos;
      this.orderVersion++;
    }
    if (!this.queue.length) return;
    if (this.queue.length === 1) {
      this.loadAtOrder(0);
      return;
    }
    this.pos++;
    if (this.pos >= this.order.length) {
      if (this.mode === 'random') {
        // 全歌单播完一轮后再洗牌，保证整轮内不重复
        this.order = this.buildRandomOrder(false);
        this.orderVersion++;
      }
      this.pos = 0;
    }
    // 当前曲已消费：不再是「下一首」段
    this.viaNextIdx.delete(this.order[this.pos]!);
    this.loadAtOrder(this.pos);
  }

  prev(): void {
    if (this.flowNavigation) { this.flowNavigation(-1); return; }
    if (!this.queue.length) return;
    // 当前曲是换歌单前留下的那首：没有「上一首」，回到它的开头
    if (this.pos < 0) {
      this.el.currentTime = 0;
      return;
    }
    if (this.queue.length === 1) {
      this.loadAtOrder(0);
      return;
    }
    this.pos = (this.pos - 1 + this.order.length) % this.order.length;
    this.loadAtOrder(this.pos);
  }

  seek(time: number): void {
    const d = this.state.duration;
    if (!(d > 0)) return;
    if (!Number.isFinite(time)) return;
    const at = Math.min(d, Math.max(0, time));
    if (this.state.song && this.expired(this.state.song)) {
      const play = this.wantsPlay;
      this.loadTrack(this.state.song, at, true, play);
    } else if (this.activeSource) {
      // 保护不支持分片或仅返回前 30s 可播范围的试听流，避免进度条假跳后瞬间弹回
      const seekable = (this.el as HTMLAudioElement & { seekable?: TimeRanges }).seekable;
      const ready = Number((this.el as HTMLAudioElement & { readyState?: number }).readyState ?? 0);
      if (ready >= 1 && seekable && typeof seekable.length === 'number') {
        if (!Number.isFinite(this.el.duration) && seekable.length === 0) {
          this.state.error = '当前音源暂不支持拖动进度';
          this.emit();
          return;
        }
        if (seekable.length > 0) {
          const maxSeek = seekable.end(seekable.length - 1);
          const expected = this.state.song?.via?.duration || this.state.song?.duration || d;
          const looksTruncated = maxSeek > 0 && maxSeek <= 45 && (this.state.song?.trial || expected >= 90);
          if (at > maxSeek + 2 && looksTruncated) {
            if (this.state.song && !this.state.song.trial) {
              this.state.song = { ...this.state.song, trial: true };
            }
            // 留在原处：挪到片段末尾等于立刻放完，会直接跳到下一首
            this.state.error = '试听片段仅支持前段播放，暂无法拖动到后续位置';
            this.emit();
            return;
          }
        }
      }
      this.pendingSeek = at;
      this.el.currentTime = at;
      this.state.currentTime = at;
    } else {
      this.pendingSeek = at;
      this.state.currentTime = at;
    }
    this.emit();
  }

  setVolume(v: number): void {
    this.el.volume = Math.min(1, Math.max(0, v));
  }

  toggleMute(): void {
    this.el.muted = !this.el.muted;
  }

  setMode(mode: PlayMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (this.queue.length && this.state.song && this.pos < 0) {
      // 当前曲不属于这份队列（刚换了歌单）：只重排队列，位置仍停在第一首之前
      this.order = mode === 'random' ? this.buildRandomOrder(false) : this.buildIdentityOrder();
    } else if (this.queue.length && this.state.song) {
      const cur = this.pos >= 0 && this.pos < this.order.length ? this.order[this.pos] : 0;
      if (mode === 'random') {
        this.order = this.buildRandomOrder(true);
        this.pos = 0;
      } else {
        this.order = this.buildIdentityOrder();
        this.pos = this.order.indexOf(cur);
        if (this.pos < 0) this.pos = 0;
      }
    }
    this.state.mode = mode;
    this.orderVersion++;
    this.savePrefs();
    this.emit();
  }

  /** 顺序播放 → 全局随机 → 单曲循环 循环切换（2026-11-13 用户拍板，与播放器母稿一致）。 */
  cycleMode(): void {
    const next: Record<PlayMode, PlayMode> = {
      sequential: 'random',
      random: 'repeat-one',
      'repeat-one': 'sequential',
    };
    this.setMode(next[this.mode]);
  }

  private buildIdentityOrder(): number[] {
    return this.queue.map((_, i) => i);
  }

  private buildIdentityOrderFor(n: number): number[] {
    return Array.from({ length: n }, (_, i) => i);
  }

  /** Fisher-Yates 洗牌；keepCurrent 时把当前曲目固定到队首。 */
  private buildRandomOrder(keepCurrent: boolean): number[] {
    const n = this.queue.length;
    const idx = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    if (keepCurrent && this.pos >= 0 && this.pos < this.order.length) {
      const cur = this.order[this.pos];
      const at = idx.indexOf(cur);
      if (at > 0) {
        idx.splice(at, 1);
        idx.unshift(cur);
      }
    }
    return idx;
  }

  private loadAtOrder(p: number): void {
    if (p < 0 || p >= this.order.length) return;
    this.pos = p;
    this.loadAt(this.order[p]);
  }

  setQualities(list: { level: string; label: string; needsVip?: boolean; needsSvip?: boolean }[]): void {
    this.state.qualities = list;
    this.emit();
  }

  /** 不中断播放地切换音源（音质切换用），保留当前进度与播放状态。 */
  switchSource(url: string, opts?: { quality?: string; keepTime?: boolean; via?: Track['via']; resolvedAt?:number; expiresAt?: number }): void {
    if (!this.state.song) return;
    const prevPlatform = this.state.song.via?.platform ?? this.state.song.source;
    const keep = opts?.keepTime !== false ? this.el.currentTime || this.pendingSeek || this.state.currentTime || 0 : 0;
    const wasPlaying = this.wantsPlay;
    const nextVia = opts && 'via' in opts ? opts.via : this.state.song.via;
    const nextPlatform = nextVia?.platform ?? this.state.song.source;
    this.state.song = {
      ...this.state.song,
      audio: url,
      quality: opts?.quality ?? this.state.song.quality,
      via: nextVia,
    };
    if (nextPlatform !== prevPlatform) this.state.qualities = [];
    const track = this.state.song;
    (track as Track & {resolvedAt?:number}).resolvedAt=opts?.resolvedAt ?? Date.now();
    (track as Track & {expiresAt?:number}).expiresAt=opts?.expiresAt;
    this.cancelLoad();
    this.wantsPlay = wasPlaying;
    this.acceptResolved(track, this.generation, keep);
  }

  /** 手动设置提示信息（如音质切换失败）。 */
  setError(msg: string | null): void {
    this.state.error = msg;
    this.emit();
  }

  /** 停止并清空播放状态（导入新歌单时调用）。 */
  stop(): void {
    this.cancelLoad();
    this.transientBackup = null;
    this.queue = [];
    this.order = [];
    this.pos = -1;
    this.orderVersion++;
    this.failStreak = 0;
    this.state = {
      song: null,
      playing: false,
      loading: false,
      currentTime: 0,
      duration: 0,
      volume: this.el.volume,
      muted: this.el.muted,
      failed: false,
      error: null,
      qualities: [],
      quality: '',
      mode: this.mode,
    };
    this.emit();
  }

  private loadAt(i: number): void {
    if (i < 0 || i >= this.queue.length) return;
    this.loadTrack(this.queue[i]!);
  }

  /** 取消这一代的网络、计时器与媒体；先静音，再发布新曲目信息。 */
  private cancelLoad(): void {
    this.discardWarm();
    this.generation++;
    this.request?.abort();
    this.request = null;
    this.clearStallTimer();
    if (this.skipTimer !== null) window.clearTimeout(this.skipTimer);
    this.skipTimer = null;
    if (this.netTimer !== null) window.clearTimeout(this.netTimer);
    this.netTimer = null;
    this.offlineSince = null;
    this.wantsPlay = false;
    this.activeSource = false;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }

  private timingFor(track: Track): SourceTiming {
    const metadata=track as Track & Partial<SourceTiming>;
    const known=this.sourceTimes.get(track);
    const same=known?.url===track.audio ? known : undefined;
    const resolvedAt=Number.isFinite(metadata.resolvedAt) && metadata.resolvedAt!>0 ? metadata.resolvedAt! : same?.resolvedAt ?? Date.now();
    const timing=sourceTiming(track.via?.platform || track.source || '',resolvedAt,metadata.expiresAt ?? same?.expiresAt);
    this.sourceTimes.set(track,{...timing,url:track.audio});
    return timing;
  }

  private expired(track: Track): boolean {
    if (track.source === 'local' || track.source === 'demo') return false;
    if (!track.audio) return false;
    return this.timingFor(track).expiresAt <= Date.now() + 5000;
  }

  private loadTrack(track: Track, at = 0, forceRefresh = false, play = true): void {
    this.resumeFromState = false;
    const refresh = forceRefresh || this.expired(track);
    const warm=!forceRefresh && this.warm?.key===this.identity(track) && this.warm.track && !this.expired(this.warm.track) && !this.warm.el?.error ? this.warm : null;
    if (warm) this.warm=null;
    this.cancelLoad();
    if (warm?.el && warm.track) {
      this.bindMedia(this.el,false);
      warm.el.volume=this.state.volume;warm.el.muted=this.state.muted;
      this.el=warm.el;this.bindMedia(this.el,true);
      track={...warm.track,id:track.id};
    }
    this.wantsPlay = play;
    this.pendingSeek = at;
    this.retriedSongId = null;
    this.state.song = track;
    this.state.currentTime = at;
    this.state.duration = track.duration ?? 0;
    this.state.playing = false;
    this.state.loading = true;
    this.state.failed = false;
    this.state.qualities = [];
    this.state.quality = track.quality ?? '';
    this.state.error = !track.audio || refresh ? '正在获取音源…' : null;
    this.emit();
    if (!track.audio || (refresh && !warm)) this.resolveTrack(track, refresh ? 'error' : 'empty', refresh);
    else this.acceptResolved(track, this.generation, at);
  }

  private resolveTrack(track: Track, reason: 'empty' | 'error', forceRefresh: boolean): void {
    const resolver = reason === 'error' ? this.retryResolver ?? this.emptyResolver : this.emptyResolver ?? this.retryResolver;
    if (!resolver) { this.skipAfterFail(); return; }
    const generation = this.generation;
    const request = new AbortController();
    this.request?.abort();
    this.request = request;
    this.armStallTimer(RESOLVE_STALL_MS);
    void Promise.resolve().then(() => resolver(track, reason, { signal: request.signal, forceRefresh })).then(resolved => {
      if (generation !== this.generation || request.signal.aborted) return;
      this.request = null;
      if (!resolved?.audio) { this.skipAfterFail(); return; }
      // 换歌单会重映射曲库下标；异步结果不能把旧下标写回。
      this.acceptResolved({ ...resolved, id: this.state.song?.id ?? resolved.id }, generation, this.pendingSeek);
    }).catch((error:unknown) => {
      if (generation !== this.generation || request.signal.aborted) return;
      if (error instanceof PlaybackResolutionError && error.offline) this.waitForNetwork();
      else this.skipAfterFail(error instanceof Error ? error.message : undefined,error instanceof PlaybackResolutionError && error.terminal);
    });
  }

  private acceptResolved(track: Track, generation: number, at: number): void {
    if (generation !== this.generation) return;
    this.clearStallTimer();
    this.state.song = {...track,...this.timingFor(track)};
    this.state.quality = track.quality ?? '';
    this.state.failed = false;
    this.state.loading = this.wantsPlay;
    this.state.playing = false;
    this.state.error = null;
    this.pendingSeek = at;
    this.offlineSince = null;
    this.activeSource = true;
    if (this.el.getAttribute('src') !== track.audio) this.el.src = track.audio;
    try { this.el.currentTime = at; } catch { /* 元数据就绪时再定位 */ }
    this.emit();
    if (this.wantsPlay) { this.armStallTimer(); this.playCurrent(generation); }
  }

  private playCurrent(generation: number): void {
    void this.el.play()?.catch((error: unknown) => {
      if (generation !== this.generation || !this.wantsPlay) return;
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        this.wantsPlay = false;
        this.clearStallTimer();
        this.el.pause();
        this.state.playing = false;
        this.state.loading = false;
        this.state.error = '请点播放继续';
        this.emit();
      } else this.onError();
    });
  }

  private emit(): void { this.prefetch(); for (const fn of this.listeners) fn(); }

  private onTimeUpdate = (): void => {
    if (!this.activeSource || !this.el.getAttribute('src')) return;
    this.state.currentTime = this.el.currentTime || 0;
    const song = this.state.song;
    if (song?.trialEndTime && this.wantsPlay && this.state.currentTime * 1000 >= song.trialEndTime) {
      this.finish();
      return;
    }
    if (Date.now() - this.posSavedAt > 2000) this.savePosition();
    this.emit();
  };

  private onMeta = (): void => {
    if (!this.activeSource) return;
    if (Number.isFinite(this.el.duration)) {
      this.state.duration = this.el.duration;
      // 兜底识别未标 trial 的短试听切片（如酷狗等平台匿名返回 20–45s 试听但原曲 ≥90s），避免伪装整曲
      const song = this.state.song;
      if (song && !song.trial && song.source !== 'local' && song.source !== 'demo') {
        const expected = song.via?.duration || song.duration || 0;
        if (expected >= 90 && this.el.duration >= 8 && this.el.duration <= Math.min(45, expected * 0.45)) {
          this.state.song = { ...song, trial: true };
        }
      }
    }
    if (this.pendingSeek > 0) {
      try {
        this.el.currentTime = Math.min(this.pendingSeek, this.state.duration || this.pendingSeek);
        this.state.currentTime = this.el.currentTime;
        this.pendingSeek = 0;
      } catch { /* 等待下一次有效元数据 */ }
    }
    this.emit();
  };

  private onPlay = (): void => {
    if (!this.activeSource || !this.wantsPlay) return;
    // play 只表示收到播放请求，真正出流由 playing 事件确认。
    this.state.loading = true;
    this.emit();
  };

  private onPlaying = (): void => {
    if (!this.activeSource || !this.wantsPlay || this.el.paused) return;
    this.state.loading = false;
    this.state.failed = false;
    this.state.playing = true;
    this.finishedGeneration = -1;
    this.failStreak = 0;
    this.consecutiveSkips = 0;
    this.state.error = null;
    this.clearStallTimer();
    this.emit();
  };

  private onPause = (): void => {
    if (!this.activeSource || !this.el.paused) return;
    this.savePosition();
    this.state.playing = false;
    if (!this.wantsPlay) this.state.loading = false;
    this.emit();
  };

  private onWaiting = (): void => {
    if (!this.activeSource || !this.wantsPlay) return;
    this.state.playing = false;
    this.state.loading = true;
    this.armStallTimer();
    this.emit();
  };

  private onEnded = (): void => {
    if (!this.activeSource || !this.wantsPlay || !this.el.ended) return;
    this.finish();
  };

  /** 一首放完，试听片段放到头也算：星流切下一首，单曲循环重放，其余按队列往下。 */
  private finish(): void {
    if (this.finishedGeneration === this.generation) return;
    this.finishedGeneration = this.generation;
    const loop = this.mode === 'repeat-one' && !this.transientBackup && this.pos >= 0;
    this.state.playing = false;
    if (this.state.song?.trial) {
      this.el.pause();
      // 没有别的歌可接：停下说明原因，不让同一小段来回放；再点播放从头听这一段
      if (!loop && !this.flowNavigation && !this.transientBackup && this.queue.length <= 1) {
        this.wantsPlay = false;
        this.clearStallTimer();
        this.el.currentTime = 0;
        this.state.currentTime = 0;
        this.state.loading = false;
        this.state.error = '试听片段已结束（完整播放需更高会员权益或登录）';
        this.emit();
        return;
      }
    }
    this.emit();
    if (this.flowNavigation) { this.flowNavigation(1, true); return; }
    if (loop) {
      if (this.state.song && !this.expired(this.state.song)) {
        this.el.currentTime = 0;
        this.state.loading = true;
        this.armStallTimer();
        this.playCurrent(this.generation);
      }
      else if (this.state.song) this.loadTrack(this.state.song);
      return;
    }
    this.next();
  }

  private onVolume = (): void => {
    this.state.volume = this.el.volume;
    this.state.muted = this.el.muted;
    this.savePrefs();
    this.emit();
  };

  private onError = (): void => {
    if (!this.activeSource || !this.wantsPlay) return;
    const track = this.state.song;
    if (!track) return;
    const at = this.el.currentTime || this.state.currentTime;
    this.activeSource = false;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.state.playing = false;
    this.state.loading = true;
    this.state.error = '音源中断，正在重新获取…';
    this.pendingSeek = at;
    this.emit();
    if (this.retriedSongId === track.id && Math.abs(at - this.retriedAt) < 20) { this.skipAfterFail(); return; }
    this.retriedSongId = track.id;
    this.retriedAt = at;
    this.resolveTrack(track, 'error', true);
  };

  /**
   * 断网：停在当前这首等网络回来，不跳歌、不置灰；从断掉的位置接着放。
   * 等待期间仍算加载中，点暂停、换歌都会取消。最多等 10 分钟，之后停下等用户点播放——免得合盖过夜、早上连上网突然出声。
   */
  private waitForNetwork(): void {
    if (this.state.song?.source === 'local') { this.skipAfterFail(); return; }
    const at = this.pendingSeek || this.state.currentTime;
    const since = this.offlineSince ?? Date.now();
    const waited = Date.now() - since;
    const keep = this.wantsPlay && waited < OFFLINE_WAIT_MS;
    this.cancelLoad();
    this.wantsPlay = keep;
    this.pendingSeek = at;
    this.resumeFromState = true;
    this.retriedSongId = null;
    this.state.currentTime = at;
    this.state.playing = false;
    this.state.loading = keep;
    this.state.failed = false;
    this.state.error = keep ? '网络断开了，恢复后会接着放' : '网络断开了，联网后点播放继续';
    if (keep) {
      this.offlineSince = since;
      // 越等越稀：3 秒起，最长半分钟一次；系统报告联网时立刻重试（constructor 里的 online 事件）
      this.netTimer = window.setTimeout(() => this.retryNetwork(), Math.min(30000, Math.max(3000, waited / 2)));
    }
    this.emit();
  }

  private retryNetwork(): void {
    if (this.netTimer === null || !this.state.song) return;
    window.clearTimeout(this.netTimer);
    this.netTimer = null;
    this.resolveTrack(this.state.song, 'error', true);
  }

  private skipAfterFail(reason?:string,terminal=false): void {
    if (!terminal && this.state.song?.source !== 'local' && typeof navigator !== 'undefined' && navigator.onLine === false) { this.waitForNetwork(); return; }
    const continueQueue = this.wantsPlay;
    this.cancelLoad();
    const generation = this.generation;
    this.state.failed = true;
    this.state.loading = false;
    this.state.playing = false;
    this.state.error = reason || '未获取到可播音源';
    this.failStreak++;
    this.consecutiveSkips++;
    if (terminal || this.consecutiveSkips >= 6 || this.failStreak >= Math.max(1, this.queue.length)) {
      this.state.error = reason || `连续 ${this.failStreak} 首播放失败，已停止自动跳歌`;
      this.emit();
      return;
    }
    this.emit();
    if (continueQueue) this.skipTimer = window.setTimeout(() => {
      this.skipTimer = null;
      if (generation === this.generation && this.state.failed) this.next();
    }, 350);
  }

  /** 取链与播放缓冲均有上限；waiting 时也重新启动保护。 */
  private armStallTimer(ms = 10000): void {
    this.clearStallTimer();
    const generation = this.generation;
    this.stallTimer = window.setTimeout(() => {
      this.stallTimer = null;
      if (generation !== this.generation || !this.state.loading) return;
      if (this.activeSource) this.onError();
      else this.skipAfterFail();
    }, ms);
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== null) window.clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }
}

export const audioPlayer = new AudioPlayer();
