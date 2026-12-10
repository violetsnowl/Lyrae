import { useSyncExternalStore } from 'react';
import changelog from '../../CHANGELOG.md?raw';

/**
 * 更新后的「更新了这些」卡片（NEBULA_UI_SYSTEM §9.13），和 GitHub 发布页同源：
 * 内容在构建时从根目录 CHANGELOG.md 打包进来，取当前版本中文一节里**开头加粗**的条目（`- **标题**：说明……`），
 * 显示加粗标题和冒号后的第一句。想放进卡片就加粗，不加粗的只在 CHANGELOG 和发布页出现。
 *
 * 什么时候弹（每个版本只弹一次，记在 localStorage `lyrae.whatsNew.v1`.seen）：
 *   - 全新安装：不弹（新人看新手引导），只记下当前版本。
 *   - 升级上来：弹。0.9.3 以前没记过版本，靠「本地有没有旧数据」判断，快照在本模块第一次求值时拍，
 *     早于启动过程里的任何写入（全新启动只会写 `music-nebula.player`，不算旧数据）。
 *   - 这次启动在播新手引导（比如 0.9.2 升级上来被强制播一次）：留到下次打开再弹，内容不变。
 *   - 演示星云、跳过门厅的脚本启动：不弹、也不记。
 * 舞台实验室里的「现在弹一次更新说明」用 CHANGELOG 最新一节预览，不记已看。
 */

declare const __APP_VERSION__: string;
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

export interface WhatsNewItem {
  title: string;
  text: string;
}
export interface WhatsNewNotes {
  version: string;
  items: WhatsNewItem[];
  preview?: boolean;
}

const KEY = 'lyrae.whatsNew.v1';
/** 卡片最多几条：说明里加粗多了也只取前几条。 */
const MAX_ITEMS = 4;

export const releaseUrl = (version: string) => `https://github.com/violetsnowl/Lyrae/releases/tag/v${version}`;

/** 本地有没有「用过 Lyrae」的痕迹：第一次求值时拍快照。 */
const hadOldData: boolean = (() => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? '';
      if (k === KEY || k === 'music-nebula.player') continue;
      if (k.startsWith('music-nebula.') || k.startsWith('lyrae.')) return true;
    }
  } catch {
    /* 读不到就当全新 */
  }
  return false;
})();

const plain = (s: string) =>
  s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .trim();

/** 第一句：到第一个句号 / 问号 / 感叹号为止（含标点）；没有就整段。 */
const firstSentence = (s: string) => {
  const m = /^[\s\S]*?[。！？](?=\s|$|[^」』）)])/.exec(s);
  return (m ? m[0] : s).trim();
};

/**
 * 从 CHANGELOG 取某个版本（不给就取最新一节）中文一节里开头加粗的条目。
 * 中文部分在「## English」之前；版本一节从「## x.y.z」到下一个二级标题或分隔线。
 */
export function parseHighlights(md: string, version?: string): WhatsNewNotes | null {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const englishAt = lines.findIndex((l) => /^##\s+English\s*$/i.test(l));
  const end = englishAt < 0 ? lines.length : englishAt;
  let at = -1;
  let found = '';
  for (let i = 0; i < end; i++) {
    const m = /^##\s+(\d+\.\d+\.\d+)(\s|$)/.exec(lines[i]!);
    if (!m) continue;
    if (!version || m[1] === version) {
      at = i;
      found = m[1]!;
      break;
    }
  }
  if (at < 0) return null;
  const bullets: string[] = [];
  for (let i = at + 1; i < end; i++) {
    const l = lines[i]!;
    if (/^#{1,2}\s/.test(l) || /^---\s*$/.test(l)) break;
    if (/^- /.test(l)) bullets.push(l.slice(2));
    else if (/^\s{2,}\S/.test(l) && bullets.length && !/^\s*- /.test(l)) bullets[bullets.length - 1] += l.trim();
  }
  const items: WhatsNewItem[] = [];
  for (const b of bullets) {
    const m = /^\*\*(.+?)\*\*\s*[：:]\s*([\s\S]*)$/.exec(b);
    if (!m) continue;
    items.push({ title: plain(m[1]!), text: firstSentence(plain(m[2]!)) });
    if (items.length >= MAX_ITEMS) break;
  }
  return { version: found, items };
}

/* ---------- 是否已看过 ---------- */

function loadSeen(): string {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}') as { seen?: unknown };
    return typeof v.seen === 'string' ? v.seen : '';
  } catch {
    return '';
  }
}
function saveSeen(version: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ seen: version }));
  } catch {
    /* 存不进去最多下次再弹一次 */
  }
}

/* ---------- 卡片状态（给界面订阅） ---------- */

let shown: WhatsNewNotes | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const set = (next: WhatsNewNotes | null) => {
  shown = next;
  emit();
};

export function useWhatsNew(): WhatsNewNotes | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => shown,
    () => null,
  );
}

let decided = false;
/**
 * 启动时调用一次：决定这次要不要弹。noIntro = 演示星云 / 跳过门厅的启动；introPlaying = 这次在自动播新手引导。
 * 返回决定（给 QA 读）。
 */
export function initWhatsNew({ noIntro, introPlaying }: { noIntro: boolean; introPlaying: boolean }): string {
  if (decided) return 'again';
  decided = true;
  if (noIntro || !APP_VERSION) return 'off';
  const seen = loadSeen();
  if (seen === APP_VERSION) return 'seen';
  const upgraded = seen ? true : hadOldData;
  const notes = parseHighlights(changelog, APP_VERSION);
  if (!upgraded || !notes || notes.items.length === 0) {
    saveSeen(APP_VERSION);
    return upgraded ? 'no-highlights' : 'fresh';
  }
  if (introPlaying) return 'deferred';
  set(notes);
  saveSeen(APP_VERSION);
  return 'show';
}

/** 舞台实验室：用 CHANGELOG 最新一节预览卡片，不记已看。 */
export function previewWhatsNew(): void {
  const notes = parseHighlights(changelog);
  if (notes && notes.items.length) set({ ...notes, preview: true });
}

export function closeWhatsNew(): void {
  set(null);
}
