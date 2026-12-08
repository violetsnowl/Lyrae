import { useCallback, useEffect, useState } from 'react';
import type { DesktopLoginPlatform, DesktopPlaylistSummary } from '../../lib/playlist/ipcClient';
import { hasDesktopAPI } from '../../lib/playlist/ipcClient';
import { emptyAccount, type AccountState } from '../../lib/accounts';

/**
 * 账号领域（docs/project/ARCHITECTURE.md §2）：
 * 多平台登录状态、歌单摘要、启动并行探活、外部「去登录」请求。
 * 不依赖任何其他 hook；「去登录后打开右侧面板」由 App 组合层接线（showPanel）。
 */
export function useAccounts() {
  const [platforms, setPlatforms] = useState<DesktopLoginPlatform[]>([]);
  const [accounts, setAccounts] = useState<Record<string, AccountState>>({});
  const [loginNonce, setLoginNonce] = useState(0);
  const [drawerPlatform, setDrawerPlatform] = useState('netease');

  const refreshAccount = useCallback(async (platform: string) => {
    if (!hasDesktopAPI()) return;
    const api = window.nebulaAPI!;
    setAccounts((prev) => ({
      ...prev,
      [platform]: { ...(prev[platform] ?? emptyAccount(platform)), loading: true },
    }));
    try {
      const acc = await api.loginAccount(platform);
      const data = acc.ok ? acc.data : null;
      const loggedIn = !!data?.loggedIn;
      const auth = !loggedIn && (data?.authStatus === 'expired' || data?.authStatus === 'missing') ? data.authStatus : undefined;
      let playlists: DesktopPlaylistSummary[] = [];
      let playlistError: string | undefined;
      if (loggedIn) {
        const pl = await api.loginPlaylists(platform);
        if (pl.ok) playlists = pl.data;
        else playlistError = pl.error;
      }
      const known = data?.directPlay;
      const needCheck = loggedIn && known === 'unknown' && !!api.loginDirectPlay;
      setAccounts((prev) => ({
        ...prev,
        [platform]: {
          platform,
          loggedIn,
          nickname: acc.ok ? acc.data?.nickname : undefined,
          avatarUrl: acc.ok ? acc.data?.avatarUrl : undefined,
          isVip: acc.ok ? acc.data?.isVip : undefined,
          isSvip: acc.ok ? acc.data?.isSvip : undefined,
          auth,
          directPlay: needCheck ? 'checking' : known,
          playlists,
          playlistError,
          loading: false,
        },
      }));
      // Spotify 登录后自检（后台跑，不挡歌单）：能不能直接播放，结果回填到账号上
      if (needCheck) {
        const r = await api.loginDirectPlay!(platform).catch(() => null);
        const status = r?.ok ? r.data : null;
        setAccounts((prev) => {
          const cur = prev[platform];
          if (!cur?.loggedIn || cur.directPlay !== 'checking') return prev;
          return { ...prev, [platform]: { ...cur, directPlay: status ?? 'unknown', isVip: status === 'ok' ? true : cur.isVip } };
        });
      }
    } catch {
      setAccounts((prev) => ({
        ...prev,
        [platform]: { ...(prev[platform] ?? emptyAccount(platform)), loading: false },
      }));
    }
  }, []);

  // 启动并行探活：拉平台列表 → 对可登录平台逐个 refresh
  useEffect(() => {
    if (!hasDesktopAPI()) return;
    let cancelled = false;
    window.nebulaAPI!
      .loginPlatforms()
      .then((res) => {
        if (!res.ok) return;
        setPlatforms(res.data);
        if (cancelled) return;
        // 除了暂不可用的都要探活。以前按登录方式白名单（qr / oauth / window）列，新加的 device（YouTube Music）漏了，重启后像是掉了登录（#187）。
        const targets = res.data.filter((p) => p.kind !== 'unavailable');
        return Promise.all(targets.map((p) => refreshAccount(p.platform)));
      })
      .catch(() => {
        /* 探活失败静默 */
      });
    return () => {
      cancelled = true;
    };
  }, [refreshAccount]);

  /** 外部「去登录」请求：记录目标平台并递增 nonce（AccountDock 据此打开登录胶囊）。 */
  const requestLogin = useCallback((platform: string) => {
    setDrawerPlatform(platform);
    setLoginNonce((n) => n + 1);
  }, []);

  /** 导入歌单后顺手同步列表中对应的曲目数（如 Apple Music 首次未拉到的数目），避免等整页刷新。 */
  const syncPlaylistTrackCount = useCallback((platform: string, id: string, trackCount: number) => {
    if (!platform || !id || trackCount <= 0) return;
    setAccounts((prev) => {
      const acc = prev[platform];
      if (!acc?.playlists.length) return prev;
      const idx = acc.playlists.findIndex((p) => p.id === id);
      if (idx < 0 || acc.playlists[idx]!.trackCount === trackCount) return prev;
      const nextPlaylists = acc.playlists.map((p, i) => (i === idx ? { ...p, trackCount } : p));
      return { ...prev, [platform]: { ...acc, playlists: nextPlaylists } };
    });
  }, []);

  return {
    platforms,
    accounts,
    loginNonce,
    drawerPlatform,
    refreshAccount,
    setDrawerPlatform,
    requestLogin,
    syncPlaylistTrackCount,
  };
}
