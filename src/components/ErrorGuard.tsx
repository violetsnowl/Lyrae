import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { audioPlayer } from '../lib/audio/AudioPlayer';
import { copyTextToClipboard } from '../lib/feedback';
import { clearSavedSession } from '../lib/session';
import { APP_VERSION } from '../lib/whatsNew';
import { WindowControls } from './WindowControls';
import './empty-nebula.css';
import './error-screen.css';

interface ErrorGuardProps {
  /** 这一块叫什么，写进日志。 */
  name: string;
  children: ReactNode;
  /** 出错后显示什么；不给就先收起这一块。 */
  fallback?: (error: Error, stack: string) => ReactNode;
  /** 变了就重新试着显示：歌词类给歌曲标识（换首歌再试），面板类给开合状态（再打开时再试）。 */
  resetKey?: unknown;
  /** 出错时把对应的开关关掉，否则界面会以为它还开着。 */
  onError?: () => void;
}

/**
 * 界面出错的兜底：React 遇到没接住的渲染错误会卸掉整棵界面，窗口按钮也是界面画的，会一起消失。
 * 最外层包一层显示 ErrorScreen；歌词舞台、听音空间、面板、弹窗各包一层，坏一块只收起那一块。
 */
export class ErrorGuard extends Component<ErrorGuardProps, { error: Error | null; stack: string }> {
  state = { error: null as Error | null, stack: '' };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const stack = info.componentStack ?? '';
    // 渲染层的 console.error 会转进主进程日志，反馈时能带上
    console.error(`[界面] ${this.props.name}出错：${error instanceof Error ? error.message : String(error)}${stack.split('\n').slice(0, 5).join(' ')}`);
    this.setState({ stack });
    this.props.onError?.();
  }

  componentDidUpdate(prev: ErrorGuardProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null, stack: '' });
  }

  render() {
    const { error, stack } = this.state;
    if (!error) return this.props.children;
    return this.props.fallback?.(error, stack) ?? null;
  }
}

const CRASH_KEY = 'lyrae.last-crash';
/** 重新载入后这么快又出错，多半是恢复出来的歌单有问题。 */
const AGAIN_MS = 60_000;

/** 上一次出错的时间，页面载入时就读好：重新载入后的这一次要和载入前的那次比。 */
const lastCrash = (() => {
  try {
    return Number(sessionStorage.getItem(CRASH_KEY));
  } catch {
    return 0;
  }
})();

/** 整个界面出错时的兜底页。 */
export function ErrorScreen({ error, stack }: { error: Error; stack: string }) {
  const [again] = useState(() => Date.now() - lastCrash < AGAIN_MS);
  const [playing] = useState(() => audioPlayer.getState().playing);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    try {
      sessionStorage.setItem(CRASH_KEY, String(Date.now()));
    } catch {
      /* 存不下就当作第一次出错 */
    }
  }, []);
  const copy = async () => {
    const text = `Lyrae ${APP_VERSION}\n${error.stack || error.message}\n${stack.trim()}`;
    if (await copyTextToClipboard(text)) setCopied(true);
  };
  return (
    <main className="error-screen" role="alert">
      <ErrorGuard name="窗口按钮">
        <WindowControls searchOpen onOpenSearch={() => {}} onCloseSearch={() => {}} />
      </ErrorGuard>
      <div className="en-hero">
        <h2>界面出了点问题</h2>
        <p>
          {again
            ? '重新载入后又出错了，可能是当前歌单里有读不了的内容。可以清空它再打开，平台上的歌单不受影响。'
            : playing
              ? '歌还在放。重新载入会先停下，播到哪里会记住，点播放就能接着听。'
              : '重新载入就能回到刚才的歌单。'}
        </p>
        <div className="en-acts">
          <button type="button" className={`en-btn ${again ? 'en-btn--sec' : 'en-btn--primary'}`} onClick={() => window.location.reload()}>
            重新载入
          </button>
          {again && (
            <button type="button" className="en-btn en-btn--primary" onClick={() => { clearSavedSession(); window.location.reload(); }}>
              清空当前歌单再打开
            </button>
          )}
          <button type="button" className="en-btn en-btn--text" onClick={() => void copy()}>
            {copied ? '已复制' : '复制错误信息'}
          </button>
        </div>
      </div>
    </main>
  );
}
