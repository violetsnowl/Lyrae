/** 歌词视觉设置（docs/project/ARCHITECTURE.md：共享类型，LyricsLayer 与 useLyrics 均从 lib 取）。 */
export interface LyricVisualSettings {
  fontSize: number;
  /** 悬浮层次：under = 卡片云之下（Z1）；over = 覆盖在卡片云之上。 */
  layerMode: 'under' | 'over';
  /** 当前句放大系数（可 DIY）。 */
  currentScale: number;
  /** 三句布局：stacked = 依次在上；offset = 上下错落。 */
  lyricLayout: 'stacked' | 'offset';
  /** 歌词取色源：cover = 封面自动取色；custom = 自定义基色。 */
  lyricColorSource: 'cover' | 'custom';
  /** 自定义基色（hex）。 */
  customColor: string;
  /** 歌词加粗开关（Z1 穿梭歌词）。 */
  bold?: boolean;
  /** 静止时让歌词成为主角（漫游 / 聆听交接，NEBULA_UI_SYSTEM §7.1）。 */
  listenHandoff: boolean;
  /** 静止多久进入聆听（秒）：3 / 6 / 10。 */
  listenDelay: number;
  /** 星云让开的方式：sink = 沉降（默认）；part = 散开；ebb = 退潮。 */
  listenStyle: 'sink' | 'part' | 'ebb';
  /** 聆听时播放条一起变淡。 */
  listenDimBar: boolean;
  /** 进入聆听后常驻（2026-11-22 用户要求）：动鼠标不再退出，按 Esc 或左上角收起键离开；两侧面板和播放条照常可用。 */
  listenPin: boolean;
  /**
   * 漫游时的歌词（#124）：ambient = 只留当前句、缩小半透明微虚，退成氛围；
   * caption = 播放条上方一行字幕；both = 两者都有。聆听时都换成完整的三句。
   */
  roamLyrics: 'ambient' | 'caption' | 'both';
}

/**
 * 主舞台歌词字号滑杆的范围（#441 起固定）。原来上限是窗口高度的 1/4（两三百 px），
 * 长句在那个字号下只能被整句收窄，滑杆后半段等于没用；长句改成折两行后，96px 已经是当前句一百二三十 px 的大字。
 */
export const LYRIC_FONT_MIN = 20;
export const LYRIC_FONT_MAX = 96;
export const clampLyricFont = (n: number): number => Math.round(Math.min(LYRIC_FONT_MAX, Math.max(LYRIC_FONT_MIN, n)));

/**
 * 主舞台歌词字重（#441）：加粗一律 700；不加粗时衬线用字体表的 600，无衬线用 500。
 * 字体表里无衬线本来就是 700，原来「加粗」也设成 700，开不开都一样；500 在没装思源黑体、退到微软雅黑时也能和 700 分开（雅黑 600 会被画成粗体）。
 */
export function stageLyricWeight(font: 'serif' | 'sans', bold: boolean | undefined, typoWeight: number): number {
  if (bold) return 700;
  return font === 'sans' ? 500 : typoWeight;
}

/** 交接相关的设置项（设置页一次改一项）。 */
export type ListenSettingsPatch = Partial<
  Pick<LyricVisualSettings, 'listenHandoff' | 'listenDelay' | 'listenStyle' | 'listenDimBar' | 'listenPin' | 'roamLyrics'>
>;
