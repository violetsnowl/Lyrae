// Lyrae 用户反馈接收 Worker（feedback.lyrae.top）：
// 接收客户端「设置 › 通用 › 帮助 › 反馈问题」提交的正文、联系方式与可选脱敏诊断日志，
// 经 Cloudflare Email Sending（env.EMAIL.send）投递到已验证的目标邮箱（Secret: FEEDBACK_TO_EMAIL）。
// 目标邮箱地址不写进仓库，部署时通过 `npx wrangler secret put FEEDBACK_TO_EMAIL` 注入。

const MAX_BODY_BYTES = 256 * 1024;
const MAX_MESSAGE_CHARS = 4000;
const MAX_CONTACT_CHARS = 120;
const MAX_ENV_CHARS = 8192;
const MAX_LOG_CHARS = 160 * 1024;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_HITS = 5;
const MAX_RATE_KEYS = 1000;
const DEFAULT_DAILY_LIMIT = 200;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

/** 去掉回车换行防止邮件头注入，并收窄单行长度。 */
export function singleLine(raw, maxLen = 100) {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** 单实例进程内按 IP 限流（防无意连点或简单脚本刷接口）。 */
export function createRateLimiter({ windowMs = RATE_WINDOW_MS, maxHits = RATE_MAX_HITS, maxKeys = MAX_RATE_KEYS, now = Date.now } = {}) {
  const buckets = new Map();
  return {
    allow(ip) {
      const key = String(ip || 'unknown');
      const t = now();
      const prev = buckets.get(key);
      if (!prev || t - prev.start >= windowMs) {
        if (buckets.size >= maxKeys && !buckets.has(key)) {
          const oldest = buckets.keys().next().value;
          if (oldest !== undefined) buckets.delete(oldest);
        }
        buckets.set(key, { start: t, hits: 1 });
        return true;
      }
      if (prev.hits >= maxHits) return false;
      prev.hits += 1;
      return true;
    },
  };
}

/** 单实例每日总投递上限（防异常洪峰耗尽免费邮件额度）。 */
export function createDailyQuota({ defaultLimit = DEFAULT_DAILY_LIMIT, now = Date.now } = {}) {
  let day = '';
  let count = 0;
  return {
    consume(limitOverride) {
      const limit = Number.isFinite(Number(limitOverride)) && Number(limitOverride) > 0 ? Math.floor(Number(limitOverride)) : defaultLimit;
      const today = new Date(now()).toISOString().slice(0, 10);
      if (today !== day) {
        day = today;
        count = 0;
      }
      if (count >= limit) return false;
      count += 1;
      return true;
    },
  };
}

const defaultLimiter = createRateLimiter();
const defaultDailyQuota = createDailyQuota();

export async function handleRequest(request, env = {}, _ctx = {}, deps = {}) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
  }

  if (method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    return json(200, { ok: true, service: 'lyrae-feedback-worker' });
  }

  if (method !== 'POST' || (url.pathname !== '/' && url.pathname !== '/feedback')) {
    return json(404, { ok: false, error: 'Not Found' });
  }

  const limiter = deps.limiter || defaultLimiter;
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  if (!limiter.allow(ip)) {
    return json(429, { ok: false, error: '提交太频繁了，请稍后再试' });
  }

  const declaredLen = Number(request.headers.get('Content-Length') || '0');
  if (declaredLen > MAX_BODY_BYTES) {
    return json(413, { ok: false, error: '反馈内容过大' });
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return json(400, { ok: false, error: '无法读取请求内容' });
  }
  if (new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
    return json(413, { ok: false, error: '反馈内容过大' });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return json(400, { ok: false, error: '请求格式不是有效 JSON' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json(400, { ok: false, error: '请求体必须是 JSON 对象' });
  }

  const message = String(body.message ?? '').trim().slice(0, MAX_MESSAGE_CHARS);
  if (message.length < 2) {
    return json(400, { ok: false, error: '请写下具体遇到的问题或建议' });
  }

  const dailyQuota = deps.dailyQuota || defaultDailyQuota;
  if (!dailyQuota.consume(env.FEEDBACK_DAILY_LIMIT)) {
    return json(429, { ok: false, error: '今日反馈通道已达上限，请明天再试或通过邮件联系' });
  }

  const toEmail = singleLine(env.FEEDBACK_TO_EMAIL || '', 120);
  if (!toEmail || !toEmail.includes('@')) {
    return json(503, { ok: false, error: '反馈邮箱尚未配置完成' });
  }
  const fromEmail = singleLine(env.FEEDBACK_FROM_EMAIL || 'noreply@lyrae.top', 120);

  const contact = singleLine(body?.contact || '', MAX_CONTACT_CHARS);
  const includeDiagnostics = body?.includeDiagnostics === true;
  const appVersion = singleLine(body?.appVersion || '', 32);
  const platform = singleLine(body?.platform || '', 32);
  const envText = includeDiagnostics ? String(body?.envText ?? '').trim().slice(0, MAX_ENV_CHARS) : '';
  const logText = includeDiagnostics ? String(body?.logText ?? '').trim().slice(0, MAX_LOG_CHARS) : '';

  const tagParts = [appVersion ? `v${appVersion}` : '', platform].filter(Boolean);
  const tag = tagParts.length ? ` · ${tagParts.join(' · ')}` : '';
  const summary = singleLine(message, 60) || '用户反馈';
  const subject = `[Lyrae 反馈${tag}] ${summary}`;

  const sections = [
    '【反馈内容】',
    message,
    '',
    `【联系方式】${contact || '未填写'}`,
  ];
  if (includeDiagnostics) {
    sections.push('', '【环境信息】', envText || '无');
    if (logText) {
      sections.push('', '【运行日志】见附件 lyrae-main.log（客户端已抹除凭据与个人目录名）');
    } else {
      sections.push('', '【运行日志】本次无日志文件');
    }
  } else {
    sections.push('', '【诊断信息】用户选择不附带环境信息与运行日志');
  }

  const attachments = [];
  if (includeDiagnostics && logText) {
    // Cloudflare Email Sending 会对 string 附件再做一层编码导致收到 Base64 文本；
    // 直接传 UTF-8 Uint8Array，收件人下载 lyrae-main.log 即为可读明文。
    attachments.push({
      content: new TextEncoder().encode(logText),
      filename: 'lyrae-main.log',
      type: 'text/plain; charset=utf-8',
      disposition: 'attachment',
    });
  }

  const mailer = env.EMAIL;
  if (!mailer || typeof mailer.send !== 'function') {
    return json(503, { ok: false, error: '邮件发送通道未就绪' });
  }

  try {
    const result = await mailer.send({
      to: [{ email: toEmail, name: 'Lyrae' }],
      from: { email: fromEmail, name: 'Lyrae 反馈' },
      subject,
      text: sections.join('\n'),
      ...(attachments.length ? { attachments } : {}),
    });
    return json(200, { ok: true, id: result?.messageId || '' });
  } catch (err) {
    // 仅在服务端日志记录精简原因，不向客户端透传上游错误原文，防止泄露内部配置或域名细节
    const detail = err && typeof err.message === 'string' ? singleLine(err.message, 160) : 'unknown';
    console.error(`[feedback-worker] mail send failed: ${detail}`);
    return json(502, { ok: false, error: '邮件投递暂时失败，请稍后重试或通过邮件联系' });
  }
}

export default {
  fetch: handleRequest,
};
