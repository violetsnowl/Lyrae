import test from 'node:test';
import assert from 'node:assert/strict';
import { createDailyQuota, createRateLimiter, handleRequest, singleLine } from './index.js';

function makePost(body, headers = {}) {
  return new Request('https://feedback.lyrae.top/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('OPTIONS 与健康检查返回 CORS 与 200', async () => {
  const opt = await handleRequest(new Request('https://feedback.lyrae.top/', { method: 'OPTIONS' }));
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get('Access-Control-Allow-Origin'), '*');

  const health = await handleRequest(new Request('https://feedback.lyrae.top/health'));
  assert.equal(health.status, 200);
  const data = await health.json();
  assert.equal(data.ok, true);
});

test('带诊断信息与中文日志时正常发信并附带 UTF-8 字节附件', async () => {
  const sent = [];
  const env = {
    FEEDBACK_TO_EMAIL: 'owner@example.com',
    EMAIL: {
      async send(msg) {
        sent.push(msg);
        return { messageId: 'msg_123' };
      },
    },
  };
  const limiter = createRateLimiter();
  const res = await handleRequest(
    makePost({
      message: '歌词在切歌时闪了一下\r\n测试换行',
      contact: 'alice@example.com',
      includeDiagnostics: true,
      appVersion: '0.9.3',
      platform: 'win32',
      envText: 'Lyrae: v0.9.3\n系统: Windows (x64)',
      logText: '2026-12-17 INFO [启动] 中文日志测试',
    }),
    env,
    {},
    { limiter },
  );
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.id, 'msg_123');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0].email, 'owner@example.com');
  assert.equal(typeof sent[0].to[0].name, 'string');
  assert.equal(sent[0].from.email, 'noreply@lyrae.top');
  assert.equal(typeof sent[0].from.name, 'string');
  assert.ok(!sent[0].subject.includes('\n'));
  assert.ok(sent[0].subject.includes('v0.9.3'));
  assert.ok(sent[0].text.includes('alice@example.com'));
  assert.ok(sent[0].text.includes('Lyrae: v0.9.3'));
  assert.equal(sent[0].attachments.length, 1);
  assert.equal(sent[0].attachments[0].filename, 'lyrae-main.log');
  assert.ok(sent[0].attachments[0].content instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(sent[0].attachments[0].content), '2026-12-17 INFO [启动] 中文日志测试');
});

test('关闭诊断开关时不附带环境信息与日志附件', async () => {
  const sent = [];
  const env = {
    FEEDBACK_TO_EMAIL: 'owner@example.com',
    EMAIL: {
      async send(msg) {
        sent.push(msg);
        return { messageId: 'msg_456' };
      },
    },
  };
  const res = await handleRequest(
    makePost({
      message: '建议增加快捷键提示',
      includeDiagnostics: false,
      envText: 'should-be-ignored',
      logText: 'should-not-attach',
    }),
    env,
    {},
    { limiter: createRateLimiter() },
  );
  assert.equal(res.status, 200);
  assert.equal(sent[0].attachments, undefined);
  assert.ok(!sent[0].text.includes('should-be-ignored'));
  assert.ok(sent[0].text.includes('不附带环境信息与运行日志'));
});

test('限流、空内容、超大包体与缺 Secret 保护', async () => {
  const env = {
    FEEDBACK_TO_EMAIL: 'owner@example.com',
    EMAIL: { async send() { return { messageId: 'ok' }; } },
  };

  const emptyRes = await handleRequest(makePost({ message: ' ' }), env, {}, { limiter: createRateLimiter() });
  assert.equal(emptyRes.status, 400);

  const bigRes = await handleRequest(
    makePost({ message: 'hello', includeDiagnostics: true, logText: 'x'.repeat(270 * 1024) }),
    env,
    {},
    { limiter: createRateLimiter() },
  );
  assert.equal(bigRes.status, 413);

  const noSecret = await handleRequest(makePost({ message: 'hello world' }), { EMAIL: env.EMAIL }, {}, { limiter: createRateLimiter() });
  assert.equal(noSecret.status, 503);

  const limiter = createRateLimiter({ maxHits: 2, windowMs: 60_000 });
  assert.equal((await handleRequest(makePost({ message: 'one' }), env, {}, { limiter, dailyQuota: createDailyQuota() })).status, 200);
  assert.equal((await handleRequest(makePost({ message: 'two' }), env, {}, { limiter, dailyQuota: createDailyQuota() })).status, 200);
  assert.equal((await handleRequest(makePost({ message: 'three' }), env, {}, { limiter, dailyQuota: createDailyQuota() })).status, 429);
  assert.equal(singleLine('a\r\nb\n c '), 'a b c');
});

test('非对象 JSON、502 错误脱敏与每日总量熔断保护', async () => {
  const env = {
    FEEDBACK_TO_EMAIL: 'owner@example.com',
    FEEDBACK_DAILY_LIMIT: '2',
    EMAIL: { async send() { throw new Error('internal-secret-dsn://token-xyz'); } },
  };
  const arrRes = await handleRequest(makePost('[1,2,3]'), env, {}, { limiter: createRateLimiter(), dailyQuota: createDailyQuota() });
  assert.equal(arrRes.status, 400);

  const errRes = await handleRequest(makePost({ message: '触发投递异常' }), env, {}, { limiter: createRateLimiter(), dailyQuota: createDailyQuota() });
  assert.equal(errRes.status, 502);
  const errJson = await errRes.json();
  assert.equal(errJson.ok, false);
  assert.ok(!errJson.error.includes('internal-secret-dsn'), '502 错误不应泄露上游异常原文');

  const okEnv = {
    FEEDBACK_TO_EMAIL: 'owner@example.com',
    FEEDBACK_DAILY_LIMIT: '2',
    EMAIL: { async send() { return { messageId: 'ok' }; } },
  };
  const dailyQuota = createDailyQuota();
  assert.equal((await handleRequest(makePost({ message: 'daily-1' }), okEnv, {}, { limiter: createRateLimiter(), dailyQuota })).status, 200);
  assert.equal((await handleRequest(makePost({ message: 'daily-2' }), okEnv, {}, { limiter: createRateLimiter(), dailyQuota })).status, 200);
  assert.equal((await handleRequest(makePost({ message: 'daily-3' }), okEnv, {}, { limiter: createRateLimiter(), dailyQuota })).status, 429);
});
