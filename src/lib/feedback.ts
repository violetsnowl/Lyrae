import type { DesktopFeedbackDiagnostics, DesktopFeedbackSubmitResult } from './playlist/ipcClient';

export const FEEDBACK_EMAIL = 'feedback@lyrae.top';
export const SOURCE_URL = 'https://github.com/violetsnowl/Lyrae';
export const GITHUB_ISSUES_URL = `${SOURCE_URL}/issues/new/choose`;
export const FEEDBACK_ENDPOINT = 'https://feedback.lyrae.top';

export interface FeedbackUiSnapshot {
  glassTheme: string;
  stageMode: string;
  listenMode: string;
  perfPriority: boolean;
  perfAutoLevel: number;
}

function toUiRecord(ui?: FeedbackUiSnapshot): Record<string, string | number | boolean> | undefined {
  if (!ui) return undefined;
  return {
    glassTheme: ui.glassTheme,
    stageMode: ui.stageMode,
    listenMode: ui.listenMode,
    perfPriority: ui.perfPriority,
    perfAutoLevel: ui.perfAutoLevel,
  };
}

export function buildBrowserEnvSummary(ui?: FeedbackUiSnapshot, version = ''): string {
  const lines = [
    `Lyrae: ${version ? `v${version}` : 'Web 预览'}`,
    `环境: ${typeof navigator !== 'undefined' ? navigator.platform || 'browser' : 'browser'}`,
  ];
  if (ui) {
    lines.push(
      `界面: 材质=${ui.glassTheme} · 舞台=${ui.stageMode} · 聆听=${ui.listenMode} · 性能优先=${ui.perfPriority}`,
    );
  }
  return lines.join('\n');
}

export function buildMailtoUrl({
  version,
  message,
  envText,
}: {
  version?: string;
  message?: string;
  envText?: string;
}): string {
  const ver = version ? ` v${version}` : '';
  const subject = `[Lyrae${ver}] 问题反馈`;
  const parts: string[] = [];
  const cleanMsg = (message ?? '').trim();
  if (cleanMsg) {
    parts.push(cleanMsg.slice(0, 700));
  } else {
    parts.push('请描述遇到的问题或建议（可附带截图）：');
  }
  const cleanEnv = (envText ?? '').trim();
  if (cleanEnv) {
    parts.push('', '--- 环境信息 ---', cleanEnv.slice(0, 450));
  }
  const params = new URLSearchParams({
    subject,
    body: parts.join('\n'),
  });
  return `mailto:${FEEDBACK_EMAIL}?${params.toString().replace(/\+/g, '%20')}`;
}

export async function openExternalUrl(url: string): Promise<boolean> {
  const api = typeof window !== 'undefined' ? window.nebulaAPI : undefined;
  if (api?.openExternal) {
    try {
      const res = await api.openExternal(url);
      return res.ok ? res.data : false;
    } catch {
      return false;
    }
  }
  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 无头环境或焦点限制时走下面的兼容复制 */
    }
  }
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', 'true');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export async function loadFeedbackDiagnostics(
  ui?: FeedbackUiSnapshot,
  version = '',
): Promise<DesktopFeedbackDiagnostics> {
  const api = typeof window !== 'undefined' ? window.nebulaAPI : undefined;
  const uiRec = toUiRecord(ui);
  if (api?.feedbackDiagnostics) {
    try {
      const res = await api.feedbackDiagnostics(uiRec);
      if (res) return res;
    } catch {
      /* 降级为前端环境摘要 */
    }
  }
  return {
    envText: buildBrowserEnvSummary(ui, version),
    logText: '',
    logBytes: 0,
    truncated: false,
    hasLog: false,
  };
}

export async function submitUserFeedback({
  message,
  contact,
  includeDiagnostics,
  ui,
  version = '',
}: {
  message: string;
  contact: string;
  includeDiagnostics: boolean;
  ui?: FeedbackUiSnapshot;
  version?: string;
}): Promise<DesktopFeedbackSubmitResult> {
  const cleanMsg = message.trim();
  if (cleanMsg.length < 2) {
    return { ok: false, error: '请写下具体遇到的问题或建议' };
  }
  const api = typeof window !== 'undefined' ? window.nebulaAPI : undefined;
  const uiRec = toUiRecord(ui);
  if (api?.feedbackSubmit) {
    try {
      return await api.feedbackSubmit({
        message: cleanMsg,
        contact: contact.trim(),
        includeDiagnostics,
        ui: uiRec,
      });
    } catch {
      return { ok: false, error: '提交请求未完成，请稍后重试或改用下方方式' };
    }
  }

  try {
    const res = await fetch(FEEDBACK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: cleanMsg.slice(0, 4000),
        contact: contact.trim().slice(0, 120),
        includeDiagnostics,
        appVersion: version,
        platform: 'web',
        envText: includeDiagnostics ? buildBrowserEnvSummary(ui, version) : '',
        logText: '',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `发送失败（${res.status}）` };
    }
    return { ok: true, id: data.id || '' };
  } catch {
    return { ok: false, error: '暂时连不上反馈服务，可以用下方邮件或 GitHub 联系' };
  }
}
