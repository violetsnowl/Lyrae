import { useSyncExternalStore } from 'react';

/**
 * 新手引导的状态（NEBULA_UI_SYSTEM §9.12）。
 *   - enabled：总开关，默认开（#433 用户验收后转正）；舞台实验室 Ctrl+Shift+M 里可关，关着时引导、门厅注释、一次性提示都不出现。
 *   - done：播完或跳过后记下，之后只在「设置 › 通用 › 帮助」手动重播。0.9.2 的内测用户没有这个标记，升级后同样播一次。
 *   - foyerNotes：引导完成后门厅出现过几次（前 3 次给「进入星流 / 进入星云」加注释）。
 *   - tips：一次性提示是否已出现过（第一次放歌、第一次进入聆听）。
 * run 是「现在播一遍」的计数（不持久化），每加一次就从开场重新播。
 */
export interface OnboardingState {
  enabled: boolean;
  done: boolean;
  foyerNotes: number;
  tips: { cover: boolean; listen: boolean };
  run: number;
}

const KEY = 'lyrae.onboarding.v1';
/** 门厅注释显示的次数（用户 12-08 定：三次打开之后再隐去）。 */
export const FOYER_NOTE_TIMES = 3;
const DEFAULTS: OnboardingState = { enabled: true, done: false, foyerNotes: 0, tips: { cover: false, listen: false }, run: 0 };

function load(): OnboardingState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<OnboardingState>;
    return {
      enabled: v.enabled !== false,
      done: v.done === true,
      foyerNotes: typeof v.foyerNotes === 'number' && v.foyerNotes >= 0 ? Math.floor(v.foyerNotes) : 0,
      tips: { cover: v.tips?.cover === true, listen: v.tips?.listen === true },
      run: 0,
    };
  } catch {
    return DEFAULTS;
  }
}

let state: OnboardingState = typeof localStorage === 'undefined' ? DEFAULTS : load();
const subs = new Set<() => void>();

function commit(next: OnboardingState): void {
  state = next;
  try {
    const { run: _run, ...persist } = state;
    localStorage.setItem(KEY, JSON.stringify(persist));
  } catch {
    /* 存不下就只在这次有效 */
  }
  subs.forEach((f) => f());
}

export function getOnboarding(): OnboardingState {
  return state;
}

export function setOnboarding(patch: Partial<OnboardingState>): void {
  commit({ ...state, ...patch, tips: { ...state.tips, ...patch.tips } });
}

/** 开发者开关：打开时若还没播过，立刻播一遍。 */
export function setOnboardingEnabled(on: boolean): void {
  setOnboarding({ enabled: on, run: on && !state.done ? state.run + 1 : state.run });
}

/** 「再看一遍新手引导」/ 实验室里的「现在播一遍」。 */
/** 再看一遍：从开场重新播，两条一次性提示也重新算（看完后第一次放歌、第一次聆听时再出现）。 */
export function replayOnboarding(): void {
  setOnboarding({ run: state.run + 1, tips: { cover: false, listen: false } });
}

export function markOnboardingDone(): void {
  if (!state.done) setOnboarding({ done: true });
}

export function markTip(tip: keyof OnboardingState['tips']): void {
  if (!state.tips[tip]) setOnboarding({ tips: { ...state.tips, [tip]: true } });
}

/** 启动时是否该自动播：开关开着、还没播过、这次启动有门厅（演示星云和跳过门厅的脚本启动都不播）。 */
export function shouldAutoStart(noIntro: boolean): boolean {
  return state.enabled && !state.done && !noIntro;
}

/**
 * 门厅注释：这次打开是否显示。每次启动只记一次（门厅里第一次出现「进入星流 / 进入星云」时来问），
 * 引导没完成（或开关关着）时不显示、也不计数。
 */
let foyerNoteThisLaunch: boolean | null = null;
export function claimFoyerNotes(): boolean {
  if (foyerNoteThisLaunch !== null) return foyerNoteThisLaunch;
  if (!state.enabled || !state.done) return false;
  foyerNoteThisLaunch = state.foyerNotes < FOYER_NOTE_TIMES;
  if (foyerNoteThisLaunch) setOnboarding({ foyerNotes: state.foyerNotes + 1 });
  return foyerNoteThisLaunch;
}

function subscribe(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

export function useOnboarding(): OnboardingState {
  return useSyncExternalStore(subscribe, getOnboarding, getOnboarding);
}
