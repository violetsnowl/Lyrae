// 反馈诊断收集与脱敏（纯 Node + 复用 logger.cjs 凭据抹除）：
// 1. 绝不接受渲染进程传来的任意目录，固定只读主进程传入的 logsDir（<userData>/logs/main.log）；
// 2. 在 logger.cjs 抹掉 Cookie / token / password 的基础上，再把路径里的本机用户名（Windows/macOS/Linux）抹成 <user>；
// 3. 环境摘要只收白名单非敏感字段（版本、系统、外壳、材质/舞台模式），不含任何账号、歌单、曲目或播放记录。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redact } = require('./logger.cjs');

const DEFAULT_MAX_LOG_BYTES = 120 * 1024;
const ALLOWED_UI_KEYS = ['glassTheme', 'stageMode', 'listenMode', 'perfPriority', 'perfAutoLevel', 'locale'];

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 抹掉个人目录用户名（含 JSON 双反斜杠转义）、本机 homedir、邮箱、中国手机号、常见内网 IP，再跑一遍凭据脱敏。 */
function redactForFeedback(text) {
  let out = String(text ?? '');
  // JSON 转义路径 C:\\Users\\Alice\\...
  out = out.replace(/([A-Za-z]:\\\\Users\\\\)([^\\\r\n"']+)/gi, '$1<user>');
  out = out.replace(/([A-Za-z]:\\Users\\)([^\\\r\n"']+)/gi, '$1<user>');
  out = out.replace(/([A-Za-z]:\/Users\/)([^/\r\n"']+)/gi, '$1<user>');
  out = out.replace(/(\/Users\/)([^/\s\r\n"':]+)/g, '$1<user>');
  out = out.replace(/(\/home\/)([^/\s\r\n"':]+)/g, '$1<user>');
  // 动态抹除当前系统 homedir（非标准盘符或自定义主目录）
  try {
    const home = os.homedir();
    if (home && home.length >= 4) {
      out = out.replace(new RegExp(escapeRe(home), 'gi'), '<home>');
      out = out.replace(new RegExp(escapeRe(home.replace(/\\/g, '\\\\')), 'gi'), '<home>');
      out = out.replace(new RegExp(escapeRe(home.replace(/\\/g, '/')), 'gi'), '<home>');
    }
  } catch {
    /* ignore */
  }
  // 邮箱地址
  out = out.replace(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g, '<email>');
  // 中国大陆 11 位手机号（避免命中 13 位毫秒时间戳或更长数字 ID）
  out = out.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '<phone>');
  // 常见私网 IPv4（保留 127.0.0.1 本地调试回环提示，不掩盖本地代理日志）
  out = out.replace(/\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g, '<lan-ip>');
  return redact(out);
}

function sanitizeUiSnapshot(ui) {
  if (!ui || typeof ui !== 'object') return {};
  const out = {};
  for (const key of ALLOWED_UI_KEYS) {
    const val = ui[key];
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = String(val).slice(0, 64);
    }
  }
  return out;
}

function formatPlatform(platform, arch) {
  const name = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform;
  return arch ? `${name} (${arch})` : name;
}

function buildEnvironmentSummary({
  appVersion = '',
  platform = process.platform,
  arch = process.arch,
  osRelease = os.release(),
  electronVersion = process.versions.electron || '',
  packaged = false,
  nativeShell = false,
  ui = {},
} = {}) {
  const cleanUi = sanitizeUiSnapshot(ui);
  const lines = [
    `Lyrae: v${appVersion || 'unknown'} (${packaged ? '正式包' : '开发版'})`,
    `系统: ${formatPlatform(platform, arch)}${osRelease ? ` · 内核 ${osRelease}` : ''}`,
    `运行时: Electron ${electronVersion || '-'} · 外壳=${nativeShell ? '自绘' : '系统'}`,
  ];
  const uiParts = [];
  if (cleanUi.glassTheme) uiParts.push(`材质=${cleanUi.glassTheme}`);
  if (cleanUi.stageMode) uiParts.push(`舞台=${cleanUi.stageMode}`);
  if (cleanUi.listenMode) uiParts.push(`聆听=${cleanUi.listenMode}`);
  if (cleanUi.perfPriority) uiParts.push(`性能优先=${cleanUi.perfPriority}`);
  if (cleanUi.perfAutoLevel && cleanUi.perfAutoLevel !== '0') uiParts.push(`自动降级=${cleanUi.perfAutoLevel}`);
  if (uiParts.length) lines.push(`界面: ${uiParts.join(' · ')}`);
  return lines.join('\n');
}

function readRecentLogTail(logsDir, { maxBytes = DEFAULT_MAX_LOG_BYTES } = {}) {
  if (!logsDir) return { text: '', bytes: 0, truncated: false, hasLog: false };
  const logFile = path.join(logsDir, 'main.log');
  let rawBuf;
  try {
    rawBuf = fs.readFileSync(logFile);
  } catch {
    return { text: '', bytes: 0, truncated: false, hasLog: false };
  }
  if (!rawBuf.length) return { text: '', bytes: 0, truncated: false, hasLog: false };

  let truncated = false;
  let slice = rawBuf;
  if (rawBuf.length > maxBytes) {
    truncated = true;
    slice = rawBuf.subarray(rawBuf.length - maxBytes);
  }
  let text = slice.toString('utf8');
  if (truncated) {
    // 跳过被字节截断的首行残片（以及可能出现的多字节替换符），从第一条完整换行之后开始
    const nl = text.indexOf('\n');
    if (nl >= 0) text = text.slice(nl + 1);
    text = `……（已保留最近约 ${Math.round(maxBytes / 1024)} KB 日志）\n${text}`;
  }
  text = redactForFeedback(text).trim();
  return {
    text,
    bytes: Buffer.byteLength(text, 'utf8'),
    truncated,
    hasLog: text.length > 0,
  };
}

function collectFeedbackDiagnostics({
  logsDir,
  maxBytes = DEFAULT_MAX_LOG_BYTES,
  appVersion,
  platform,
  arch,
  osRelease,
  electronVersion,
  packaged,
  nativeShell,
  ui,
} = {}) {
  const envText = buildEnvironmentSummary({
    appVersion,
    platform,
    arch,
    osRelease,
    electronVersion,
    packaged,
    nativeShell,
    ui,
  });
  const log = readRecentLogTail(logsDir, { maxBytes });
  return {
    envText,
    logText: log.text,
    logBytes: log.bytes,
    truncated: log.truncated,
    hasLog: log.hasLog,
  };
}

function isAllowedFeedbackEndpoint(endpoint) {
  if (typeof endpoint !== 'string') return false;
  try {
    const u = new URL(endpoint.trim());
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

async function submitFeedback({ endpoint, payload, fetchFn = fetch, timeoutMs = 12000 }) {
  if (!isAllowedFeedbackEndpoint(endpoint)) {
    return { ok: false, error: '反馈服务地址无效' };
  }
  const message = String(payload?.message ?? '').trim();
  if (!message) {
    return { ok: false, error: '请先填写反馈内容' };
  }
  const body = {
    message: message.slice(0, 4000),
    contact: String(payload?.contact ?? '').trim().slice(0, 120),
    includeDiagnostics: payload?.includeDiagnostics === true,
    appVersion: String(payload?.appVersion ?? '').slice(0, 32),
    platform: String(payload?.platform ?? '').slice(0, 32),
    envText: payload?.includeDiagnostics === true ? String(payload?.envText ?? '').slice(0, 8192) : '',
    logText: payload?.includeDiagnostics === true ? String(payload?.logText ?? '').slice(0, 160 * 1024) : '',
  };

  try {
    const res = await fetchFn(endpoint.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      return {
        ok: false,
        error: typeof data?.error === 'string' && data.error ? data.error : `发送失败（${res.status}）`,
      };
    }
    return { ok: true, id: typeof data?.id === 'string' ? data.id : '' };
  } catch (err) {
    const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      error: isTimeout ? '连接反馈服务超时，请稍后再试或改用下方方式' : '暂时连不上反馈服务，可以用下方邮件或 GitHub 联系',
    };
  }
}

module.exports = {
  DEFAULT_MAX_LOG_BYTES,
  redactForFeedback,
  buildEnvironmentSummary,
  readRecentLogTail,
  collectFeedbackDiagnostics,
  isAllowedFeedbackEndpoint,
  submitFeedback,
};
