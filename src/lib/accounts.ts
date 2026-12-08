import type { DesktopPlaylistSummary, DirectPlayStatus } from './playlist/ipcClient';

/** 全局多平台账号状态（可多平台同时登录）。 */
export interface AccountState {
  platform: string;
  loggedIn: boolean;
  nickname?: string;
  avatarUrl?: string;
  isVip?: boolean;
  isSvip?: boolean;
  /**
   * 登录失效（#157）：本地还留着这个平台的登录，但平台确认它已过期（expired）或票据缺失（missing）。
   * 此时 loggedIn 为 false；账号区、歌单面板、播放条据此提示「登录已过期」，而不是装作从没登录过。
   */
  auth?: 'expired' | 'missing';
  /** 只有 Spotify 有：能否在这里直接播放本平台音源；checking 为登录后自检进行中。 */
  directPlay?: DirectPlayStatus | 'checking';
  playlists: DesktopPlaylistSummary[];
  /** 拉「我的歌单」失败时后端给的中文原因（如 Apple Music 没有订阅）；成功时为空。 */
  playlistError?: string;
  loading: boolean;
}

export function emptyAccount(platform: string): AccountState {
  return { platform, loggedIn: false, playlists: [], loading: false };
}

/** 能在本平台直接出声的国内平台；Spotify 要登录后自检确认能直接播放才算。 */
const DIRECT_PLATFORMS = ['netease', 'qq', 'kugou', 'kuwo', 'bodian'] as const;

/** 已登录、且能直接出整曲的平台数（试听引导、账号面板提示共用）。 */
export function directPlayableCount(accounts: Record<string, AccountState | undefined>): number {
  const n = DIRECT_PLATFORMS.filter((p) => accounts[p]?.loggedIn).length;
  return n + (accounts.spotify?.loggedIn && accounts.spotify.directPlay === 'ok' ? 1 : 0);
}

/** Spotify 已登录、但确认不能直接播放（被拒发密钥 / 免费账号 / 本机不支持）。 */
export function spotifyDirectBlocked(a: AccountState | undefined): boolean {
  return !!a?.loggedIn && (a.directPlay === 'refused' || a.directPlay === 'free' || a.directPlay === 'unsupported');
}
