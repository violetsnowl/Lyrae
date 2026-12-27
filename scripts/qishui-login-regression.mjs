// 汽水扫码登录：二维码显示在账号面板里（kind 'qr'），二次验证（2046）期间轮询不得重入（#181，验证页一直闪的老问题），
// 验证页经内嵌弹窗显示、弹窗被关就取消验证；字节跳动的签名脚本不在仓库里，登录时现取。全部离线。
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mock } from 'node:test';
import { signEngineProblems } from './ci-guard.mjs';
const require = createRequire(import.meta.url), api = require('../dist-main/index.cjs');
console.log = console.warn = () => {};
const print = (s) => process.stdout.write(s + '\n');
let n = 0;
const test = async (name, fn) => { await fn(); n++; print('通过 ' + name); };

/** 假弹窗宿主句柄：closed 在 close(reason) 时 resolve；shown 由测试决定何时 resolve。 */
function fakePresent({ shownImmediately = true } = {}) {
  const presented = [];
  let current = null;
  const present = (view, title) => {
    let resolveClosed, resolveShown;
    const closed = new Promise((r) => { resolveClosed = r; });
    const shown = shownImmediately ? Promise.resolve() : new Promise((r) => { resolveShown = r; });
    current = { closed, shown, close: (reason = 'done') => { resolveClosed(reason); resolveShown?.(); } };
    presented.push({ view, title });
    return current;
  };
  return { present, presented, sheet: () => current };
}

/** 不碰网络和 Electron 的 QishuiLogin：签名引擎 / 请求 / 视图都用假的。 */
function makeLogin(present) {
  const login = new api.QishuiLogin({ get: () => null, set() {} }, { WebContentsView: class {}, session: {}, present });
  login.initSignEngine = async () => {};
  login.ensureIdentity = async () => ({ deviceId: '1', installId: '2', computerName: 'pc', verifyPortraitId: 'p' });
  const scripts = [];
  const hooks = { verify: async () => ({ status: true }) };
  login.view = {
    webContents: {
      executeJavaScript: async (js) => {
        scripts.push(js);
        if (js.startsWith('window.__qishuiSecondVerify')) return hooks.verify();
        return undefined;
      },
    },
  };
  return { login, scripts, hooks };
}

/**
 * 真的走一遍建签名引擎：会话和页面是假的，本地 server 是真的。official 决定官方地址回什么，onSeed / onHost 是两页加载时要做的事
 * （不回来 = 页面一直「加载中」），isReady 决定第几次问「好了没」才算好。
 */
function engineFixture(official, { onSeed, onHost, isReady = (times) => times === 2 } = {}) {
  const views = [], asked = [], gates = [], seen = {};
  const ses = {
    fetch: async (url, init) => { asked.push({ url, init }); return official(url); },
    webRequest: { onBeforeRequest: (filter, gate) => gates.push({ urls: filter.urls, gate }), onHeadersReceived() {}, onErrorOccurred() {} },
    setPermissionRequestHandler: (handler) => { seen.permission = handler; },
    clearStorageData: async () => { seen.clearedAfter = views.map((v) => v.closed); },
  };
  class View {
    closed = false; crashed = false; checks = 0; stops = 0; loading = Promise.resolve();
    alive() { if (this.closed) throw new Error('页面已经关了'); }
    webContents = {
      setUserAgent() {},
      isDestroyed: () => this.closed,
      isCrashed: () => this.crashed,
      close: () => { this.closed = true; },
      once: (event, fn) => { assert.equal(event, 'dom-ready'); this.domReady = fn; },
      loadURL: (url) => {
        const isHost = url.endsWith('/security_host.html');
        if (isHost) setImmediate(() => this.domReady?.());
        return (this.loading = Promise.race([Promise.resolve((isHost ? onHost : onSeed)?.(url)), new Promise((_, no) => { this.abort = no; })]));
      },
      stop: () => { this.stops++; this.abort(new Error('ERR_ABORTED')); },
      // 和真的一样：webContents 上的要等页面加载完才执行，mainFrame 上的不用等
      executeJavaScript: async (js) => { await this.loading.catch(() => {}); this.alive(); return js.includes('BrowserInfo') ? { encrypted: '' } : ''; },
      mainFrame: { executeJavaScript: async () => { this.alive(); return isReady(++this.checks); } },
    };
    constructor() { views.push(this); }
  }
  const login = new api.QishuiLogin({ get: () => null, set() {} }, { WebContentsView: View, session: { fromPartition: () => ses }, present: () => null });
  return { login, views, asked, gates, seen };
}
const GLUE = 'window._SdkGlueInit = () => {}; /* 假的 */ window._sdkGlueVersionMap = { bdmsVersion: "1" };';
const TIMEOUT = '汽水的登录组件加载超时，请检查网络';

await test('字节的签名脚本不在仓库里，安全页拿到的是刚从官方地址现取的', async () => {
  assert.deepEqual(signEngineProblems(path.resolve(import.meta.dirname, '..')), []);
  const got = {};
  const { login, views, asked } = engineFixture(() => new Response(GLUE), {
    onHost: async (url) => {
      const html = await (await fetch(url)).text();
      for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) got[src] = await (await fetch(new URL(src, url))).text();
      got['bdms.js'] = (await fetch(new URL('bdms.js', url))).status;
      // 浏览器和 fetch 会先把 /../ 化简掉，这里原样发
      got.outside = await new Promise((r) => { http.get({ port: new URL(url).port, path: '/../qishuiLogin.ts' }, (res) => { res.resume(); r(res.statusCode); }); });
    },
  });
  await login.initSignEngine();
  assert.deepEqual(Object.keys(got), ['react.js', 'react-dom.js', 'sdk-glue.js', 'bdms.js', 'outside'], '页面按这个顺序加载脚本');
  assert.deepEqual([got['sdk-glue.js'], got['bdms.js'], got.outside], [GLUE, 404, 404], '本地 server 只给目录里的文件');
  assert.equal(asked.length, 1);
  assert.deepEqual([views[0].checks, views[0].stops], [2, 0], '签名组件没好就接着等；页面正常加载完就别去停它');
  await login.clear();
});

await test('安全页跑的是网上取来的脚本：读不了本机文件与非自身回环端口，要不到摄像头、麦克风这些权限；签名后的地址照常记下', async () => {
  const { login, gates, seen } = engineFixture(() => new Response(GLUE));
  await login.initSignEngine();
  assert.equal(gates.length, 1, '同一个会话的 onBeforeRequest 只认最后一个，多注册等于白注册');
  assert.deepEqual(gates[0].urls, ['<all_urls>']);
  const ask = (url) => { let answer; gates[0].gate({ url }, (r) => { answer = r.cancel; }); return answer; };
  assert.deepEqual(
    [
      ask('https://api.qishui.com/passport/x?a_bogus=1'),
      ask('file:///C:/x/cookies.json'),
      ask('http://127.0.0.1:19999/audio-proxy?url=x'),
      ask('wallpaper://media/abc'),
      ask('chrome://settings'),
    ],
    [false, true, true, true, true],
  );
  assert.equal(login.lastPassportRequest.url, 'https://api.qishui.com/passport/x?a_bogus=1');
  // /mcs-proxy 无口令必须 403
  const mcsStatus = await new Promise((r) => {
    const req = http.request(new URL('/mcs-proxy?url=https://mcs.zijieapi.com/v1', login.assetBase), { method: 'POST' }, (res) => {
      res.resume();
      r(res.statusCode);
    });
    req.end('{}');
  });
  assert.equal(mcsStatus, 403, '/mcs-proxy 缺进程随机口令必须拒绝');
  let allowed;
  seen.permission(null, 'media', (ok) => { allowed = ok; });
  assert.equal(allowed, false);
  await login.clear();
});

await test('官方地址一个不行换另一个；都不通、回来的是别的网页或半截脚本，马上说连不上，不留页面，网好了再点就行', async () => {
  let net = '断网';
  const { login, views, asked } = engineFixture((url) => {
    if (net === '断网') throw new Error('net::ERR_INTERNET_DISCONNECTED');
    if (net === '拦截页') return new Response('<html>请先登录网络</html>');
    if (net === '半截') return new Response(GLUE.slice(0, GLUE.length / 2));
    if (net === '撤了') return new Response('Not Found', { status: 404 });
    return url === asked[0].url ? new Response(GLUE, { status: 503 }) : new Response(GLUE);
  });
  const limits = [], realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { limits.push(ms); return realTimeout.call(AbortSignal, ms); };
  for (net of ['断网', '拦截页', '半截']) await assert.rejects(login.initSignEngine(), { message: '连不上汽水的登录服务，请检查网络' });
  net = '撤了';
  await assert.rejects(login.initSignEngine(), { message: '汽水改了登录方式，请更新 Lyrae' }, '网是通的，别让人白查网络');
  AbortSignal.timeout = realTimeout;
  assert.deepEqual([asked.length, views.length], [8, 0]);
  assert.deepEqual([...new Set(asked.map((a) => new URL(a.url).host))], ['lf-headquarters-speed.yhgfb-cn-static.com', 'lf-c-flwb.bytetos.com'], '只能是字节自己的地址；换成我们的镜像，等于又在分发');
  assert.deepEqual([limits, asked.every((a) => a.init.signal instanceof AbortSignal)], [Array(8).fill(8000), true], '对方一直不回应也要有个头');
  net = '只剩第二个';
  await login.initSignEngine();
  assert.deepEqual([asked.length, views.length], [10, 1]);
  await login.clear();
});

await test('连点「显示二维码」只建一个引擎；加载到一半失败就关掉那一页，再点从头来', async () => {
  let broken = true;
  const { login, views, asked } = engineFixture(() => new Response(GLUE), { onHost: async () => { if (broken) throw new Error('坏了'); } });
  const click3 = () => Promise.allSettled([login.initSignEngine(), login.initSignEngine(), login.initSignEngine()]);
  assert.deepEqual((await click3()).map((r) => r.reason?.message), ['坏了', '坏了', '坏了']);
  assert.deepEqual([asked.length, views.map((v) => v.closed), login.view], [1, [true], null]);
  broken = false;
  assert.ok((await click3()).every((r) => r.status === 'fulfilled'));
  await login.initSignEngine();
  assert.deepEqual([asked.length, views.map((v) => v.closed)], [2, [true, false]]);
  await login.clear();
});

await test('安全页的进程崩了：再点「显示二维码」会重新打开一页，不会一直报错到重启', async () => {
  const { login, views } = engineFixture(() => new Response(GLUE));
  await login.initSignEngine();
  views[0].crashed = true;
  await login.initSignEngine();
  assert.deepEqual(views.map((v) => v.closed), [true, false]);
  await login.clear();
});

await test('退出登录：先关页面再清分区；这次启动没登录过，也清得到以前留下的', async () => {
  const fresh = engineFixture(() => new Response(GLUE));
  await fresh.login.clear();
  assert.deepEqual(fresh.seen.clearedAfter, []);
  const used = engineFixture(() => new Response(GLUE));
  await used.login.initSignEngine();
  used.login.capturedCookies = { sessionid: '旧的' };
  await used.login.clear();
  assert.deepEqual([used.seen.clearedAfter, used.login.capturedCookies, used.login.initialized], [[true], {}, false]);
});

await test('安全页的地址每次启动都一样（设备身份按地址存）；端口被别的程序占着就临时换一个，照样能登录', async () => {
  const portOf = async () => {
    let port;
    const { login } = engineFixture(() => new Response(GLUE), { onHost: (url) => { port = Number(new URL(url).port); } });
    await login.initSignEngine();
    await login.clear();
    return port;
  };
  const FIXED = 47386;
  const other = net.createServer();
  // 占不到 = 这台电脑上正开着的 Lyrae 占着它：只验得了「换一个」
  const mine = await new Promise((r) => { other.once('error', () => r(false)); other.listen(FIXED, '127.0.0.1', () => r(true)); });
  const spare = await portOf();
  assert.ok(spare > 0 && spare !== FIXED);
  if (!mine) return;
  await new Promise((r) => other.close(r));
  assert.deepEqual([await portOf(), await portOf()], [FIXED, FIXED]);
});

await test('设备号重启后不变，验证编号每次启动换新；存过旧格式的沿用原来的设备号', async () => {
  const saved = new Map();
  const localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const boot = async () => {
    const login = new api.QishuiLogin({ get: () => null, set() {} }, { WebContentsView: class {}, session: {}, present: () => null });
    login.view = { webContents: { executeJavaScript: async (js) => new Function('localStorage', 'js', 'return eval(js)')(localStorage, js) } };
    return login.ensureIdentity();
  };
  const a = await boot(), b = await boot();
  assert.match(a.deviceId, /^[1-9]\d{15}$/);
  assert.match(a.installId, /^[1-9]\d{14}$/);
  assert.deepEqual([b.deviceId, b.installId, b.computerName], [a.deviceId, a.installId, a.computerName]);
  assert.notEqual(b.verifyPortraitId, a.verifyPortraitId);
  const [key] = saved.keys();
  saved.set(key, JSON.stringify({ deviceId: '7000000000000001', installId: '700000000000002', computerName: '旧电脑', verifyPortraitId: '上次的.login' }));
  const c = await boot();
  assert.deepEqual([c.deviceId, c.installId, c.computerName], ['7000000000000001', '700000000000002', '旧电脑']);
  assert.notEqual(c.verifyPortraitId, '上次的.login', '沿用上次的编号会被当成「已存在验证」');
  assert.ok(!saved.get(key).includes('login'), '验证编号不落盘');
});

/** 用假时钟建引擎：reached 在卡住的那一页开始加载时 resolve；at(毫秒) 把时钟拨到那一刻，返回当时的结果（还没结果就是 undefined）。 */
async function onFakeClock(options, fn) {
  let reached;
  const loading = new Promise((r) => { reached = r; });
  const stuck = () => { reached(); return new Promise(() => {}); };
  const fx = engineFixture(() => new Response(GLUE), options(stuck));
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let result, now = 0;
    const start = () => fx.login.initSignEngine().then(() => { result = '成功'; }, (e) => { result = e.message; });
    start();
    await loading;
    const at = async (ms) => {
      for (; now < ms; now += 50) { mock.timers.tick(50); await new Promise(setImmediate); }
      return result;
    };
    await fn(fx, at);
  } finally {
    mock.timers.reset();
    await fx.login.clear();
  }
}

await test('一个域名连上了却不回应，另一个已经把 bdms.js 取来：就绪后再等页面 1 秒就停掉卡住的请求，照样出码', async () => {
  await onFakeClock((stuck) => ({ onHost: stuck, isReady: (times) => times > 50 }), async ({ views }, at) => {
    assert.deepEqual([await at(5900), views[0].stops], [undefined, 0], '约 5 秒就绪，还在给页面收尾的 1 秒');
    assert.deepEqual([await at(6200), views[0].stops, views[0].closed], ['成功', 1, false]);
  });
});

for (const page of ['onSeed', 'onHost']) {
  await test(`${page === 'onSeed' ? '种子页' : '安全页'}一直卡着：30 秒报超时并关掉页面，不会永远停在「正在生成二维码…」`, async () => {
    await onFakeClock((stuck) => ({ [page]: stuck, isReady: () => false }), async ({ views }, at) => {
      assert.equal(await at(29_900), undefined);
      assert.equal(await at(30_000), TIMEOUT);
      assert.equal(views[0].closed, true);
    });
  });
}

await test('适配器是扫码登录（kind qr）：createQr 返回二维码令牌和扫码地址', async () => {
  const adapter = api.createQishuiLoginAdapter({
    getQrCode: async () => ({ qrcode: 'u', token: 'tok', scanUrl: 'https://example.invalid/scan?token=tok' }),
    checkQrConnect: async () => ({ status: 'new', error_code: 0 }),
    getAccount: async () => null,
  });
  assert.equal(adapter.platform, 'qishui');
  assert.equal(adapter.kind, 'qr');
  assert.deepEqual(await adapter.createQr(), { unikey: 'tok', payload: 'https://example.invalid/scan?token=tok' });
});

await test('轮询结果映射：成功 / 已扫码 / 等待扫码 / 过期（界面据 final 停止查询）；出错不抛异常，只回一句话', async () => {
  const replies = [{ _loginOk: true }, { status: 'scanned' }, { status: 'new' }, { status: 'expired', error_code: 0 }, new Error('网络断了')];
  const adapter = api.createQishuiLoginAdapter({
    getQrCode: async () => ({ qrcode: '', token: 't', scanUrl: '' }),
    checkQrConnect: async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; },
    getAccount: async () => null,
  });
  assert.deepEqual(await adapter.pollLogin('t'), { ok: true, message: '汽水音乐登录成功' });
  assert.deepEqual(await adapter.pollLogin('t'), { ok: false, message: '已扫码，请在手机上确认' });
  assert.deepEqual(await adapter.pollLogin('t'), { ok: false, message: '用汽水音乐 App 扫码登录' });
  assert.deepEqual(await adapter.pollLogin('t'), { ok: false, final: true, message: '二维码已过期，请重新生成' });
  const failed = await adapter.pollLogin('t');
  assert.equal(failed.ok, false);
  assert.match(failed.message, /网络断了/);
});

await test('二次验证还没完成时，一连串轮询都共用同一次查询，不再重复发起、不再重复弹验证页', async () => {
  const { present, presented } = fakePresent();
  const { login, hooks } = makeLogin(present);
  let requests = 0, release;
  const gate = new Promise((r) => { release = r; });
  login.request = async () => {
    requests++;
    return requests === 1 ? { data: { error_code: 2046, std_verify_flow_id: 'f' } } : { data: { error_code: 0, status: 'new' } };
  };
  hooks.verify = async () => { await gate; return { status: true }; };
  const adapter = api.createQishuiLoginAdapter(login);
  const polls = [adapter.pollLogin('t')];
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 4; i++) polls.push(adapter.pollLogin('t'));
  release();
  const results = await Promise.all(polls);
  assert.equal(requests, 2, '一次检查 + 验证后一次重发，仅此而已');
  assert.equal(presented.length, 1, '验证页只弹一次');
  assert.ok(results.every((r) => r.ok === false));
});

await test('上一轮结束后才发下一轮', async () => {
  const { present } = fakePresent();
  const { login } = makeLogin(present);
  let calls = 0;
  login.checkQrConnectOnce = async () => { calls++; return calls < 3 ? { status: 'new', error_code: 0 } : { status: '3', error_code: 0, _loginOk: true }; };
  const adapter = api.createQishuiLoginAdapter(login);
  assert.equal((await adapter.pollLogin('t')).ok, false);
  assert.equal((await adapter.pollLogin('t')).ok, false);
  assert.equal((await adapter.pollLogin('t')).ok, true);
  assert.equal(calls, 3);
});

await test('QishuiLogin.checkQrConnect 并发调用共用同一次查询', async () => {
  const login = new api.QishuiLogin({ get: () => null }, { WebContentsView: class {}, session: {}, present: () => null });
  let runs = 0, release;
  const gate = new Promise((r) => { release = r; });
  login.checkQrConnectOnce = async () => { runs++; await gate; return { status: 'new', error_code: 0 }; };
  const a = login.checkQrConnect('t'), b = login.checkQrConnect('t'), c = login.checkQrConnect('t');
  release();
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.equal(runs, 1);
  assert.equal(ra, rb); assert.equal(rb, rc);
  await login.checkQrConnect('t');
  assert.equal(runs, 2);
});

await test('2046：验证页经内嵌弹窗显示，验证通过后收起弹窗（原因 done），页面本身不销毁', async () => {
  const { present, presented, sheet } = fakePresent();
  const { login, scripts } = makeLogin(present);
  let requests = 0;
  login.request = async () => (++requests === 1 ? { data: { error_code: 2046, std_verify_flow_id: 'f' } } : { data: { error_code: 0, status: 'new' } });
  const view = login.view;
  const data = await login.checkQrConnect('t');
  assert.equal(data.status, 'new');
  assert.equal(presented.length, 1);
  assert.equal(presented[0].view, view);
  assert.equal(presented[0].title, '汽水音乐安全验证');
  assert.equal(await sheet().closed, 'done');
  assert.ok(scripts.some((s) => s.startsWith('window.__qishuiSecondVerify')));
  assert.ok(!scripts.some((s) => s.includes('__qishuiCancelSecondVerify')));
  assert.equal(login.view, view);
});

await test('2046：验证页弹出前用户就关了弹窗 → 取消验证、不开始验证、本轮失败', async () => {
  const { present, sheet } = fakePresent({ shownImmediately: false });
  const { login, scripts } = makeLogin(present);
  login.request = async () => ({ data: { error_code: 2046, std_verify_flow_id: 'f' } });
  const pending = login.checkQrConnect('t');
  await new Promise((r) => setImmediate(r));
  sheet().close('user');
  await assert.rejects(pending, /二次验证未完成/);
  assert.ok(scripts.some((s) => s.includes('__qishuiCancelSecondVerify')));
  assert.ok(!scripts.some((s) => s.startsWith('window.__qishuiSecondVerify')));
});

await test('2046：验证进行中用户关掉弹窗 → 跑取消脚本，验证页收尾，本轮失败', async () => {
  const { present, sheet } = fakePresent();
  const { login, scripts, hooks } = makeLogin(present);
  login.request = async () => ({ data: { error_code: 2046, std_verify_flow_id: 'f' } });
  let cancelVerify;
  hooks.verify = () => new Promise((r) => { cancelVerify = () => r({ status: false, message: '已取消' }); });
  const pending = login.checkQrConnect('t');
  await new Promise((r) => setTimeout(r, 20));
  sheet().close('user');
  await new Promise((r) => setImmediate(r));
  assert.ok(scripts.some((s) => s.includes('__qishuiCancelSecondVerify')));
  cancelVerify();
  await assert.rejects(pending, /已取消/);
});

await test('getAccount 会员：my_info.is_vip / vip_stage 映射到 isVip / isSvip / vipType（假数据）', async () => {
  const realFetch = globalThis.fetch;
  const accountFor = async (myInfo) => {
    globalThis.fetch = async () => ({ json: async () => ({ my_info: { id: '9', nickname: '假昵称', ...myInfo } }) });
    const store = { get: () => ({ cookies: 'sessionid=fixture' }), set() {} };
    const login = new api.QishuiLogin(store, { WebContentsView: class {}, session: {}, present: () => null });
    return login.getAccount();
  };
  try {
    const free = await accountFor({ is_vip: false, vip_stage: 'free' });
    assert.deepEqual([free.isVip, free.isSvip, free.vipType, free.nickname], [false, false, 0, '假昵称']);
    const vip = await accountFor({ is_vip: true, vip_stage: 'vip' });
    assert.deepEqual([vip.isVip, vip.isSvip, vip.vipType], [true, false, 1]);
    const byStage = await accountFor({ is_vip: false, vip_stage: 'paid' });
    assert.deepEqual([byStage.isVip, byStage.isSvip, byStage.vipType], [true, false, 1]);
    const svip = await accountFor({ is_vip: true, vip_stage: 'svip' });
    assert.deepEqual([svip.isVip, svip.isSvip, svip.vipType], [true, true, 2]);
    const none = await accountFor({});
    assert.deepEqual([none.isVip, none.isSvip, none.vipType], [false, false, 0]);
    globalThis.fetch = async () => { throw new Error('断网'); };
    const store = { get: () => ({ cookies: 'sessionid=fixture' }), set() {} };
    const offline = await new api.QishuiLogin(store, { WebContentsView: class {}, session: {}, present: () => null }).getAccount();
    assert.deepEqual([offline.loggedIn, offline.isVip, offline.vipType], [true, false, 0]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test('getAccount 登录态核验（#230）：票据失效 → expired；断网 → 仍算登录（unknown）；正常 → valid', async () => {
  const realFetch = globalThis.fetch;
  const accountFor = async (reply) => {
    globalThis.fetch = reply;
    const store = { get: () => ({ cookies: 'sessionid=fixture; uid_v2=42' }), set() {} };
    return new api.QishuiLogin(store, { WebContentsView: class {}, session: {}, present: () => null }).getAccount();
  };
  try {
    // 实测形状：HTTP 200 + status_code 1000016 + 没有 my_info
    const expired = await accountFor(async () => ({
      json: async () => ({ status_code: 1000016, status_info: { status_msg: '登录状态已失效，请重新登录' } }),
    }));
    assert.deepEqual([expired.loggedIn, expired.authStatus, expired.error], [false, 'expired', '汽水登录已过期，请重新登录']);

    const valid = await accountFor(async () => ({
      json: async () => ({ status_code: 0, my_info: { id: '9', nickname: '真用户' } }),
    }));
    assert.deepEqual([valid.loggedIn, valid.authStatus, valid.nickname], [true, 'valid', '真用户']);

    // 有 my_info 时不因为别的 status_code 误判过期
    const withInfo = await accountFor(async () => ({
      json: async () => ({ status_code: 1000016, my_info: { id: '9', nickname: '仍在' } }),
    }));
    assert.equal(withInfo.loggedIn, true);
    assert.equal(withInfo.authStatus, 'valid');

    // 断网 / 超时：不能因为网络问题把用户登出
    const offline = await accountFor(async () => { throw new Error('断网'); });
    assert.deepEqual([offline.loggedIn, offline.authStatus], [true, 'unknown']);

    // 返回 null（解析不出东西）时也算未知，不判过期
    const empty = await accountFor(async () => ({ json: async () => null }));
    assert.equal(empty.loggedIn, true);
    assert.equal(empty.authStatus, 'unknown');
  } finally {
    globalThis.fetch = realFetch;
  }
});

print(`汽水扫码登录回归 ${n}/${n}`);