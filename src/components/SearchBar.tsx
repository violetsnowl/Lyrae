import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useGlass } from '../lib/glass';
import { useOverlayScrollbar } from '../lib/overlayScrollbar';
import { matchSongs, rankNetArtists, shouldPutArtistsFirst, type SearchMatch } from '../lib/search';
import { placeholderFill } from '../lib/coverPlaceholder';
import type { Track } from '../lib/catalog';
import { normalizeExternalTrack } from '../lib/externalTrack';
import { toFrontendTrack, type DesktopArtistHit } from '../lib/playlist/ipcClient';
import { IconChevronRight, IconClose, IconPlay } from './icons';

/** 全网搜歌的一条结果：后端已按「同一录音」合并（#227），这里只带着它的各平台来源。 */
interface NetSongGroup {
  primary: Track;
  sources: Track[];
}

type NavEntry =
  | { kind: 'local'; match: SearchMatch }
  | { kind: 'net-artist'; artist: DesktopArtistHit }
  | { kind: 'net-song'; group: NetSongGroup };

interface SearchBarProps {
  songs: Track[];
  /** 点击单条结果：定位到该卡片（仍保留当前聚簇布局）。 */
  onPick: (match: SearchMatch) => void;
  /** 直接回车（未选具体项）：把全部匹配聚簇并定位到簇团中心。 */
  onSearchAll: (matches: SearchMatch[]) => void;
  /** 输入变化（含清空）：用于实时重排聚簇。 */
  onQueryChange: (matches: SearchMatch[]) => void;
  /** 点击网络歌曲：仅播放该曲，不影响当前队列（播完自动接回歌单）。 */
  onPlayNetworkSong?: (track: Track) => void;
  /** 右键歌曲行（全网歌曲 / 本地匹配）：打开统一右键菜单。 */
  onSongContextMenu?: (e: React.MouseEvent, track: Track) => void;
  /** 点击网络歌手卡片：打开与底部条歌手名同款同逻辑的歌手页。 */
  onOpenArtist?: (platform: string, artistId: string, name: string) => void;
}

/** 下拉框各区块默认首屏条数，超出后提供「展开全部」按钮就地展开。 */
const LOCAL_COLLAPSED_LIMIT = 6;
const NET_ARTIST_LIMIT = 2;
const NET_SONG_LIMIT = 6;

function SearchIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      className="gooey-icon"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

/** 顶部搜索：原生 CSS 果冻展开形态；下拉点击或键盘上下键定位本歌单与全网结果；回车聚簇全览。 */
export function SearchBar({
  songs,
  onPick,
  onSearchAll,
  onQueryChange,
  onPlayNetworkSong,
  onSongContextMenu,
  onOpenArtist,
}: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  // 用户是否用方向键主动移动过高亮：只有移动过，回车才选高亮项；否则本地有匹配时回车仍是「聚簇全览」
  const [navigated, setNavigated] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [netSongs, setNetSongs] = useState<NetSongGroup[]>([]);
  /** 当前展开来源的那一条（键 = 平台:id），同时只展开一条 */
  const [openSrc, setOpenSrc] = useState<string | null>(null);
  const [netArtists, setNetArtists] = useState<DesktopArtistHit[]>([]);
  const [netSearching, setNetSearching] = useState(false);
  const [netError, setNetError] = useState(false);
  const [localExpanded, setLocalExpanded] = useState(false);
  const [netArtistsExpanded, setNetArtistsExpanded] = useState(false);
  const [netSongsExpanded, setNetSongsExpanded] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 搜索胶囊 = G1，展开后的放大镜小球 = G2（NEBULA_UI_SYSTEM §9.3 / §3.3）
  const pillRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  useGlass(pillRef, 'g1');
  useGlass(bubbleRef, 'g2');
  const dropRef = useRef<HTMLDivElement>(null);
  useOverlayScrollbar(dropRef, open && query.trim().length > 0);
  const prevExpandedRef = useRef(false);
  const netSeqRef = useRef(0);

  const matches = useMemo(
    () => (query.trim() ? matchSongs(query, songs) : []),
    [query, songs],
  );

  // 输入变化实时通知 App 重排聚簇（清空时恢复原布局）
  useEffect(() => {
    onQueryChange(matches);
  }, [matches, onQueryChange]);

  // 点击组件外部关闭下拉（右键菜单浮层操作时不提前收起下拉，方便连续插队多首全网歌曲）
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('.ctx-menu, .ctx-backdrop')) return;
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDocDown);
    return () => document.removeEventListener('pointerdown', onDocDown);
  }, []);

  // 展开后自动聚焦；收起时保留上次输入（仅手动清空）
  useEffect(() => {
    if (isExpanded) {
      inputRef.current?.focus();
    } else if (prevExpandedRef.current) {
      setOpen(false);
    }
    prevExpandedRef.current = isExpanded;
  }, [isExpanded]);

  // 全网搜索（防抖）：歌曲 + 歌手，网络结果展示在本歌单之后
  useEffect(() => {
    const q = query.trim();
    const seq = ++netSeqRef.current;
    if (!q || !window.nebulaAPI?.searchSongs || !window.nebulaAPI?.searchArtists) {
      setNetSongs([]);
      setNetArtists([]);
      setNetSearching(false);
      setNetError(false);
      return;
    }
    setNetSearching(true);
    setNetError(false);
    const timer = window.setTimeout(() => {
      const songsP = window.nebulaAPI!.searchSongs(q, 12).catch(() => ({ ok: false as const, error: 'network' }));
      const artistsP = window.nebulaAPI!.searchArtists(q, 6).catch(() => ({ ok: false as const, error: 'network' }));
      void Promise.all([songsP, artistsP]).then(([sr, ar]) => {
        if (netSeqRef.current !== seq) return;
        setNetSongs(
          sr.ok
            ? sr.data.map((g, gi) => ({
                primary: toFrontendTrack(g.primary, 1_000_000 + gi * 10),
                sources: g.sources.map((s, si) => toFrontendTrack(s, 1_000_000 + gi * 10 + si + 1)),
              }))
            : [],
        );
        setOpenSrc(null);
        setNetArtists(ar.ok ? ar.data : []);
        setNetError(!sr.ok && !ar.ok);
        setNetSearching(false);
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  const handleExpand = useCallback(() => setIsExpanded(true), []);

  const commit = useCallback(
    (m: SearchMatch) => {
      setOpen(false);
      onPick(m);
    },
    [onPick],
  );

  const rankedNetArtists = useMemo(() => rankNetArtists(query, netArtists), [query, netArtists]);
  const artistsFirst = useMemo(
    () => shouldPutArtistsFirst(query, rankedNetArtists, netSongs),
    [query, rankedNetArtists, netSongs],
  );
  const visibleLocalMatches = useMemo(
    () => (localExpanded ? matches : matches.slice(0, LOCAL_COLLAPSED_LIMIT)),
    [localExpanded, matches],
  );
  const visibleNetArtists = useMemo(
    () => (netArtistsExpanded ? rankedNetArtists : rankedNetArtists.slice(0, NET_ARTIST_LIMIT)),
    [netArtistsExpanded, rankedNetArtists],
  );
  const visibleNetSongs = useMemo(
    () => (netSongsExpanded ? netSongs : netSongs.slice(0, NET_SONG_LIMIT)),
    [netSongsExpanded, netSongs],
  );

  /** 与渲染顺序完全一致的可导航条目表：本地匹配 →（全网歌手 / 全网歌曲按 artistsFirst 排序）。 */
  const navEntries = useMemo<NavEntry[]>(() => {
    const localEntries: NavEntry[] = visibleLocalMatches.map((match) => ({ kind: 'local', match }));
    const artistEntries: NavEntry[] = visibleNetArtists.map((artist) => ({ kind: 'net-artist', artist }));
    const songEntries: NavEntry[] = visibleNetSongs.map((group) => ({ kind: 'net-song', group }));
    return artistsFirst
      ? [...localEntries, ...artistEntries, ...songEntries]
      : [...localEntries, ...songEntries, ...artistEntries];
  }, [visibleLocalMatches, visibleNetArtists, visibleNetSongs, artistsFirst]);

  const artistBaseIdx = artistsFirst
    ? visibleLocalMatches.length
    : visibleLocalMatches.length + visibleNetSongs.length;
  const songBaseIdx = artistsFirst
    ? visibleLocalMatches.length + visibleNetArtists.length
    : visibleLocalMatches.length;

  const activateEntry = useCallback(
    (entry: NavEntry) => {
      setOpen(false);
      if (entry.kind === 'local') {
        onPick(entry.match);
      } else if (entry.kind === 'net-artist') {
        onOpenArtist?.(entry.artist.platform, entry.artist.id, entry.artist.name);
      } else {
        onPlayNetworkSong?.(normalizeExternalTrack(entry.group.primary, songs));
      }
    },
    [onPick, onOpenArtist, onPlayNetworkSong, songs],
  );

  const submit = useCallback(() => {
    if (navigated) {
      const picked = navEntries[activeIndex];
      if (picked) {
        activateEntry(picked);
        return;
      }
    }
    if (matches.length === 1) {
      setOpen(false);
      onPick(matches[0]!);
      return;
    }
    if (matches.length > 1) {
      setOpen(false);
      onSearchAll(matches);
      return;
    }
    // 本歌单无命中时，回车直接触发第一条全网结果
    const first = navEntries[0];
    if (first) activateEntry(first);
  }, [navigated, navEntries, activeIndex, activateEntry, matches, onPick, onSearchAll]);

  // 列表收缩时同步夹紧高亮下标，防止方向键回车越界
  useEffect(() => {
    if (activeIndex >= navEntries.length) {
      setActiveIndex(Math.max(0, navEntries.length - 1));
    }
  }, [activeIndex, navEntries.length]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setActiveIndex(0);
    setNavigated(false);
    setLocalExpanded(false);
    setNetArtistsExpanded(false);
    setNetSongsExpanded(false);
    setOpen(true);
  }, []);

  const handleBlur = useCallback(() => {
    // 无内容时收起（有内容保持展开，方便继续筛选）
    if (!query) setIsExpanded(false);
  }, [query]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        // 回车语义：方向键选过高亮项 -> 激活该项（含全网歌手/歌曲）；否则本地单条命中 -> 定位该卡片；本地多条命中 -> 聚簇全览
        submit();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!navEntries.length) return;
        setOpen(true);
        setNavigated(true);
        setActiveIndex((i) => Math.min(navEntries.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!navEntries.length) return;
        setOpen(true);
        setNavigated(true);
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        setIsExpanded(false);
      }
    },
    [navEntries.length, submit],
  );

  const hasNet = rankedNetArtists.length > 0 || netSongs.length > 0;

  const netArtistsBlock = rankedNetArtists.length > 0 && (
    <>
      <li className="search-divider" data-section="net-artists">
        <span>全网歌手</span>
      </li>
      {visibleNetArtists.map((a, idx) => {
        const navIdx = artistBaseIdx + idx;
        return (
          <li key={`artist-${a.platform}-${a.id}`}>
            <button
              type="button"
              className={`search-item search-net-item${navigated && activeIndex === navIdx ? ' is-active' : ''}`}
              onMouseEnter={() => {
                setActiveIndex(navIdx);
                setNavigated(true);
              }}
              onClick={() => {
                setOpen(false);
                onOpenArtist?.(a.platform, a.id, a.name);
              }}
            >
              <span className="search-thumb">
                {a.avatar ? <img src={a.avatar} alt="" loading="lazy" /> : <span className="search-initial">{a.name.slice(0, 1)}</span>}
              </span>
              <span className="search-info">
                <span className="search-title">{a.name}</span>
                <span className="search-artist">
                  {platformLabel(a.platform)}
                  <em className="search-kind is-artist">歌手</em>
                </span>
              </span>
              <span className="search-go" aria-hidden="true">
                <IconChevronRight size={14} />
              </span>
            </button>
          </li>
        );
      })}
      {rankedNetArtists.length > NET_ARTIST_LIMIT && (
        <li className="search-more-item">
          <button
            type="button"
            className={`search-more${netArtistsExpanded ? ' is-expanded' : ''}`}
            data-search-more="net-artists"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => setNetArtistsExpanded((v) => !v)}
          >
            <span>{netArtistsExpanded ? '收起歌手' : `展开更多歌手（共 ${rankedNetArtists.length} 位）`}</span>
            <span className="search-more-icon" aria-hidden="true">
              <IconChevronRight size={12} />
            </span>
          </button>
        </li>
      )}
    </>
  );

  const netSongsBlock = netSongs.length > 0 && (
    <>
      <li className="search-divider" data-section="net-songs">
        <span>全网歌曲</span>
      </li>
      {visibleNetSongs.map((g, idx) => {
        const key = `${g.primary.source}-${g.primary.sourceId}`;
        const srcOpen = openSrc === key;
        const multi = g.sources.length > 1;
        const navIdx = songBaseIdx + idx;
        return (
          <li key={`net-${key}`} className="search-net-group">
            <div className="search-net-row">
              <button
                type="button"
                className={`search-item search-net-item${navigated && activeIndex === navIdx ? ' is-active' : ''}`}
                onMouseEnter={() => {
                  setActiveIndex(navIdx);
                  setNavigated(true);
                }}
                onClick={() => {
                  setOpen(false);
                  onPlayNetworkSong?.(normalizeExternalTrack(g.primary, songs));
                }}
                onContextMenu={(e) => onSongContextMenu?.(e, normalizeExternalTrack(g.primary, songs))}
              >
                <span className="search-thumb" style={{ background: placeholderFill(g.primary.hue1) }}>
                  {g.primary.cover ? <img src={g.primary.cover} alt="" loading="lazy" /> : null}
                </span>
                <span className="search-info">
                  <span className="search-title">{g.primary.title}</span>
                  <span className="search-artist">
                    {g.primary.artist}
                    <em className="search-kind">
                      {multi ? `${g.sources.length} 个来源` : platformLabel(g.primary.source)}
                    </em>
                  </span>
                </span>
                <span className="search-go" aria-hidden="true">
                  <IconPlay size={12} />
                </span>
              </button>
              {multi && (
                <button
                  type="button"
                  className={`search-src-toggle${srcOpen ? ' is-open' : ''}`}
                  aria-expanded={srcOpen}
                  aria-label={srcOpen ? '收起来源' : `展开 ${g.sources.length} 个来源`}
                  onClick={() => setOpenSrc(srcOpen ? null : key)}
                >
                  <IconChevronRight size={13} />
                </button>
              )}
            </div>
            {multi && (
              <div className={`search-src-body${srcOpen ? ' open' : ''}`} aria-hidden={!srcOpen}>
                <div>
                  {g.sources.map((s) => (
                    <button
                      key={`${s.source}-${s.sourceId}`}
                      type="button"
                      className="search-src"
                      onClick={() => {
                        setOpen(false);
                        onPlayNetworkSong?.(normalizeExternalTrack(s, songs));
                      }}
                      onContextMenu={(e) => onSongContextMenu?.(e, normalizeExternalTrack(s, songs))}
                    >
                      <span className="search-src-name">{platformLabel(s.source)}</span>
                      {s.source === g.primary.source && <span className="search-src-tag">默认</span>}
                      <span className="search-go" aria-hidden="true">
                        <IconPlay size={11} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </li>
        );
      })}
      {netSongs.length > NET_SONG_LIMIT && (
        <li className="search-more-item">
          <button
            type="button"
            className={`search-more${netSongsExpanded ? ' is-expanded' : ''}`}
            data-search-more="net-songs"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => setNetSongsExpanded((v) => !v)}
          >
            <span>{netSongsExpanded ? '收起歌曲' : `展开全部 ${netSongs.length} 首全网歌曲`}</span>
            <span className="search-more-icon" aria-hidden="true">
              <IconChevronRight size={12} />
            </span>
          </button>
        </li>
      )}
    </>
  );

  return (
    <div ref={wrapRef} className="gooey-search">
      <div className={`gooey-stage${isExpanded ? ' is-expanded' : ''}`}>
        <div className="gooey-pill-row">
          <div
            ref={pillRef}
            role={isExpanded ? undefined : 'button'}
            tabIndex={isExpanded ? undefined : 0}
            className={`gooey-pill glass-g1${isExpanded ? '' : ' is-collapsed'}`}
            onClick={() => {
              if (!isExpanded) handleExpand();
              else inputRef.current?.focus();
            }}
            onKeyDown={(e) => {
              if (!isExpanded && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                handleExpand();
              }
            }}
            data-tip={isExpanded ? undefined : '搜索歌曲 / 歌手'}
            aria-label={isExpanded ? undefined : '搜索歌曲 / 歌手'}
          >
            {!isExpanded && <SearchIcon />}
            <input
              ref={inputRef}
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={handleChange}
              onFocus={() => setOpen(true)}
              onBlur={handleBlur}
              onKeyDown={handleKeyDown}
              disabled={!isExpanded}
              placeholder="搜索歌曲 / 歌手"
            />
            {isExpanded && query && (
              <button
                type="button"
                className="search-clear gooey-clear"
                aria-label="清空搜索"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setQuery('');
                  setOpen(false);
                  inputRef.current?.focus();
                }}
              >
                <IconClose size={14} />
              </button>
            )}
          </div>
        </div>

        <div className="gooey-bubble" aria-hidden={!isExpanded}>
          <div ref={bubbleRef} className="gooey-bubble-surface glass-g2">
            <SearchIcon />
          </div>
        </div>
      </div>

      {open && query.trim() && (
        <div className="search-drop" ref={dropRef}>
          {matches.length === 0 && !hasNet && !netSearching ? (
            <div className="search-empty">
              {netError ? '全网搜索暂不可用，请检查网络连接' : '未找到匹配的歌曲或歌手'}
            </div>
          ) : (
            <>
              <div className="search-drop-count">
                {matches.length > 0 ? (
                  <>
                    共 {matches.length} 首匹配{matchTotalArtist(matches) > 0 ? ` · ${matchTotalArtist(matches)} 位歌手` : ''}
                    {matches.length > 1 && ' — 回车定位'}
                  </>
                ) : (
                  '当前歌单无匹配'
                )}
                {netSearching && <em className="search-net-searching"> · 全网搜索中…</em>}
                {!netSearching && netError && <em className="search-net-searching"> · 全网暂不可用</em>}
                {hasNet && (
                  <em className="search-net-count">
                    {' '}
                    · 全网 {netSongs.length} 首{rankedNetArtists.length > 0 ? ` · ${rankedNetArtists.length} 位歌手` : ''}
                  </em>
                )}
              </div>
              <ul className="search-results">
                {visibleLocalMatches.map((m, i) => (
                  <li key={m.index}>
                    <button
                      type="button"
                      className={`search-item search-local-item${i === activeIndex ? ' is-active' : ''}`}
                      onMouseEnter={() => {
                        setActiveIndex(i);
                        setNavigated(true);
                      }}
                      onClick={() => commit(m)}
                      onContextMenu={(e) => {
                        const track = songs[m.index];
                        if (track) onSongContextMenu?.(e, track);
                      }}
                    >
                      <span className="search-thumb" style={{ background: m.hue1 != null ? placeholderFill(m.hue1) : undefined }}>
                        {m.cover ? <img src={m.cover} alt="" loading="lazy" /> : null}
                      </span>
                      <span className="search-info">
                        <span className="search-title">{m.title}</span>
                        <span className="search-artist">
                          {m.artist}
                          {m.kind === 'artist' && <em className="search-kind is-artist">歌手</em>}
                        </span>
                      </span>
                      <span className="search-go" aria-hidden="true">
                        <IconPlay size={12} />
                      </span>
                    </button>
                  </li>
                ))}
                {matches.length > LOCAL_COLLAPSED_LIMIT && (
                  <li className="search-more-item">
                    <button
                      type="button"
                      className={`search-more${localExpanded ? ' is-expanded' : ''}`}
                      data-search-more="local"
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => setLocalExpanded((v) => !v)}
                    >
                      <span>{localExpanded ? '收起' : `展开全部 ${matches.length} 首`}</span>
                      <span className="search-more-icon" aria-hidden="true">
                        <IconChevronRight size={12} />
                      </span>
                    </button>
                  </li>
                )}
                {artistsFirst ? (
                  <>
                    {netArtistsBlock}
                    {netSongsBlock}
                  </>
                ) : (
                  <>
                    {netSongsBlock}
                    {netArtistsBlock}
                  </>
                )}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function matchTotalArtist(matches: SearchMatch[]): number {
  return new Set(matches.filter((m) => m.kind === 'artist').map((m) => m.artist)).size;
}

function platformLabel(platform: string): string {
  switch (platform) {
    case 'netease':
      return '网易云音乐';
    case 'qq':
      return 'QQ 音乐';
    case 'kugou':
      return '酷狗音乐';
    case 'kuwo':
      return '酷我音乐';
    case 'bodian':
      return '波点音乐';
    case 'qishui':
      return '汽水音乐';
    case 'spotify':
      return 'Spotify';
    case 'ytmusic':
      return 'YouTube Music';
    case 'applemusic':
      return 'Apple Music';
    default:
      return platform;
  }
}
