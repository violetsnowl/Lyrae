export interface PlatformMeta {
  id: string;
  name: string;
  /** 是否有内置单色矢量符号（见 PlatformIcon.tsx；1.0 起不再随 GPL 包分发商业商标位图）。 */
  hasIcon: boolean;
  /** 品牌主色：语义参考色。 */
  brand: string;
  /** 素墨微染（1.0 定稿）：静置纯素单色，悬停或选中时泛出的低饱和品牌微色。 */
  soft: string;
}

export const PLATFORM_META: Record<string, PlatformMeta> = {
  netease: { id: 'netease', name: '网易云音乐', hasIcon: true, brand: '#e60026', soft: '#f28b96' },
  qq: { id: 'qq', name: 'QQ 音乐', hasIcon: true, brand: '#31c27c', soft: '#7ad8a9' },
  kugou: { id: 'kugou', name: '酷狗音乐', hasIcon: true, brand: '#2a9df4', soft: '#7cc2f8' },
  kuwo: { id: 'kuwo', name: '酷我音乐', hasIcon: true, brand: '#ffb400', soft: '#f5cf72' },
  bodian: { id: 'bodian', name: '波点音乐', hasIcon: true, brand: '#00e0b8', soft: '#76e0ce' },
  qishui: { id: 'qishui', name: '汽水音乐', hasIcon: true, brand: '#ff5a79', soft: '#94e4c2' },
  spotify: { id: 'spotify', name: 'Spotify', hasIcon: true, brand: '#1db954', soft: '#7be0a0' },
  ytmusic: { id: 'ytmusic', name: 'YouTube Music', hasIcon: true, brand: '#ff0033', soft: '#f48686' },
  applemusic: { id: 'applemusic', name: 'Apple Music', hasIcon: true, brand: '#fa243c', soft: '#f58ca0' },
  merged: { id: 'merged', name: '整合歌单', hasIcon: false, brand: '#a8b0c4', soft: '#c2cadb' },
};

/** 左右 Dock 统一的平台顺序（与后端 platform id 一致）。 */
export const DOCK_PLATFORM_ORDER = ['netease', 'qq', 'kugou', 'kuwo', 'bodian', 'qishui', 'spotify', 'ytmusic', 'applemusic'] as const;

export function platformMeta(id: string): PlatformMeta {
  return PLATFORM_META[id] ?? { id, name: id, hasIcon: false, brand: '#8b93b8', soft: '#b8c0d8' };
}

/**
 * 登录页标题下的一句话（2026-11-21 #221 统一文案）：只说「用什么、在哪里登录」，不带句号；
 * 具体步骤写在各平台的三步说明里（AccountDock 的 LoginSteps）。
 */
export const LOGIN_HOW: Record<string, string> = {
  netease: '用网易云音乐 App 扫码登录',
  qq: '用手机 QQ 扫码登录',
  kugou: '用酷狗音乐 App 扫码登录',
  qishui: '用汽水音乐 App 扫码登录',
  spotify: '在浏览器里授权 Spotify 账号',
  kuwo: '在酷我音乐官方登录页登录',
  bodian: '用波点音乐 App 扫码登录',
  ytmusic: '在浏览器里用代码授权 Google 账号',
  applemusic: '在 Apple Music 官方登录页登录',
};
