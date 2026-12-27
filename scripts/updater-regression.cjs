// #392 应用内更新回归：纯逻辑 + 状态机（假的 electron-updater / fetch / 计时器），不联网、不碰真实资料目录
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  createUpdater,
  compareVersions,
  isNewerVersion,
  parseFeedOverride,
  feedArgFrom,
  isAllowedDownloadUrl,
  parseLatestJson,
  DEFAULT_FEED,
} = require('../electron/updater.cjs');
const { testUserDataDirOf } = require('../electron/userDataLocation.cjs');

// Windows 上临时文件放仓库同级的 lyrae-build/dist（E 盘），不往 C 盘写；没有这个目录就用系统临时目录。
const LYRAE_DIST = path.resolve(__dirname, '..', '..', 'lyrae-build', 'dist');
const tmpBaseDir = () =>
  process.platform === 'win32' && fs.existsSync(LYRAE_DIST) ? path.join(LYRAE_DIST, 'tmp-userdata') : os.tmpdir();

const cases = [];
const test = (name, fn) => cases.push([name, fn]);
const tick = () => new Promise((r) => setImmediate(r));

// ---------- 版本比较 ----------
test('版本比较：0.9.0 < 0.9.1 < 0.10.0 < 1.0.0，相同不算新', () => {
  const order = ['0.9.0', '0.9.1', '0.10.0', '1.0.0'];
  for (let i = 0; i < order.length; i++) {
    for (let j = 0; j < order.length; j++) {
      assert.equal(compareVersions(order[i], order[j]), Math.sign(i - j), `${order[i]} vs ${order[j]}`);
    }
  }
  assert.equal(isNewerVersion('0.9.1', '0.9.0'), true);
  assert.equal(isNewerVersion('0.9.0', '0.9.0'), false);
  assert.equal(isNewerVersion('0.9.0', '0.9.1'), false);
  assert.equal(isNewerVersion('0.10.0', '0.9.9'), true);
  // 格式不对一律不算新
  for (const bad of ['', 'x', '1.0', '1.0.0-beta', 'v1.0.0', null, undefined, 3]) assert.equal(isNewerVersion(bad, '0.9.0'), false);
  assert.equal(isNewerVersion('1.0.0', 'dev'), false);
});

// ---------- --update-feed ----------
test('--update-feed 只接受回环地址 + 端口', () => {
  assert.equal(parseFeedOverride('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(parseFeedOverride('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(parseFeedOverride('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  for (const bad of [
    'https://evil.example',
    'http://192.168.1.2:8080',
    'file:///C:/x',
    'https://127.0.0.1:8080', // 只认 http
    'http://127.0.0.1', // 要端口
    'http://127.0.0.1.evil.example:80',
    'http://evil.example@127.0.0.1:80',
    'http://user:pw@127.0.0.1:80',
    'http://127.0.0.1:8080/x',
    'http://127.0.0.1:8080/?a=1',
    'http://0.0.0.0:80',
    'http://[::1]:80',
    '',
    'not a url',
    undefined,
    null,
  ]) {
    assert.equal(parseFeedOverride(bad), null, String(bad));
  }
  assert.equal(feedArgFrom(['a', '--update-feed=http://127.0.0.1:1']), 'http://127.0.0.1:1');
  assert.equal(feedArgFrom(['a']), undefined);
});

// ---------- latest.json ----------
test('latest.json：缺字段 / 类型错误 → 报错，不抛异常', () => {
  const bad = [
    null,
    undefined,
    'str',
    [],
    {},
    { version: 1 },
    { version: '1.0' },
    { version: '1.0.0' }, // 没有任何下载地址
    { version: '1.0.0', files: 'x' },
    { version: '1.0.0', files: { 'mac-arm64': 5 }, page: 7 },
    { version: '1.0.0', files: null, page: null },
  ];
  for (const b of bad) {
    const r = parseLatestJson(b, 'arm64');
    assert.equal(r.ok, false, JSON.stringify(b));
    assert.equal(typeof r.error, 'string');
  }
});

test('latest.json：按架构选 mac-arm64 / mac-x64，缺该架构退回 page', () => {
  const j = {
    version: '0.9.1',
    date: '2026-12-05',
    notes: 'x',
    page: 'https://github.com/violetsnowl/Lyrae/releases/tag/v0.9.1',
    files: {
      'mac-arm64': 'https://update.lyrae.top/Lyrae-0.9.1-mac-arm64.dmg',
      'mac-x64': 'https://update.lyrae.top/Lyrae-0.9.1-mac-x64.dmg',
      'win-x64': 'https://update.lyrae.top/Lyrae-Setup-0.9.1.exe',
    },
  };
  assert.deepEqual(parseLatestJson(j, 'arm64'), { ok: true, version: '0.9.1', downloadUrl: j.files['mac-arm64'] });
  assert.deepEqual(parseLatestJson(j, 'x64'), { ok: true, version: '0.9.1', downloadUrl: j.files['mac-x64'] });
  const noX64 = { ...j, files: { 'mac-arm64': j.files['mac-arm64'] } };
  assert.equal(parseLatestJson(noX64, 'x64').downloadUrl, j.page);
  assert.equal(parseLatestJson({ version: '0.9.1', page: j.page }, 'arm64').downloadUrl, j.page);
  assert.equal(parseLatestJson({ version: '0.9.1', files: { 'mac-arm64': 'u' } }, 'x64').ok, false); // 没 page 也没这个架构
});

// ---------- 去下载白名单 ----------
test('「去下载」地址白名单：https + lyrae.top / update.lyrae.top / github.com', () => {
  for (const ok of ['https://lyrae.top/download', 'https://update.lyrae.top/Lyrae-0.9.1-mac-arm64.dmg', 'https://github.com/violetsnowl/Lyrae/releases/tag/v0.9.1']) {
    assert.equal(isAllowedDownloadUrl(ok), true, ok);
  }
  for (const bad of [
    'http://lyrae.top/x',
    'https://evil.example/lyrae.top',
    'https://lyrae.top.evil.example/',
    'https://github.com.evil.example/',
    'https://github.com/evil/fake/releases/tag/v9.9.9',
    'https://github.com/violetsnowl/other/releases/tag/v1.0.0',
    'https://evil.example@github.com@evil.example/',
    'https://user:pw@github.com/',
    'https://github.com:8443/',
    'https://www.lyrae.top/',
    'javascript:alert(1)',
    'file:///C:/Windows/System32/calc.exe',
    '//github.com/x',
    '',
    null,
    undefined,
    42,
  ]) {
    assert.equal(isAllowedDownloadUrl(bad), false, String(bad));
  }
});

// ---------- 测试包的资料目录 ----------
test('lyraeTestUserDataDir 只接受绝对路径', () => {
  const abs = path.resolve('some', 'dir');
  assert.equal(testUserDataDirOf({ lyraeTestUserDataDir: abs }), abs);
  for (const bad of [{}, null, undefined, 'x', { lyraeTestUserDataDir: '' }, { lyraeTestUserDataDir: 'rel/dir' }, { lyraeTestUserDataDir: '.' }, { lyraeTestUserDataDir: 5 }, { lyraeTestUserDataDir: null }]) {
    assert.equal(testUserDataDirOf(bad), null, JSON.stringify(bad));
  }
});

// ---------- 两处更新地址一致 ----------
test('updater.cjs 的 DEFAULT_FEED 与 electron-builder 配置的 publish.url 一致', () => {
  const cfg = require('../build/electron-builder.config.cjs')({ electronVersion: '0.0.0', outputDir: 'x' });
  assert.equal(cfg.publish.provider, 'generic');
  assert.equal(cfg.publish.url, DEFAULT_FEED);
});

// ---------- 打包脚本 ----------
test('打包脚本参数：--test-user-data-dir 必须和 --version 同给、必须绝对路径', async () => {
  const { parsePackageArgs } = await import('./package-args.mjs');
  const abs = path.resolve('tmp-ud');
  assert.deepEqual(parsePackageArgs(['--win']), { platform: 'win' });
  assert.deepEqual(parsePackageArgs(['--win', '--version', '0.9.1', '--test-user-data-dir', abs]), { platform: 'win', version: '0.9.1', testUserDataDir: abs });
  assert.deepEqual(parsePackageArgs(['--win', `--version=0.9.1`, `--test-user-data-dir=${abs}`]), { platform: 'win', version: '0.9.1', testUserDataDir: abs });
  assert.throws(() => parsePackageArgs(['--win', '--test-user-data-dir', abs]), /必须和 --version 同时给/);
  assert.throws(() => parsePackageArgs(['--win', '--version', '0.9.1', '--test-user-data-dir', 'rel/dir']), /绝对路径/);
  assert.throws(() => parsePackageArgs(['--win', '--version', '0.9.1', '--test-user-data-dir']), /绝对路径/);
  assert.throws(() => parsePackageArgs(['--win', '--version', 'v1']), /x\.y\.z/);
  assert.throws(() => parsePackageArgs([]), /用法/);
});

test('打包脚本：没给 --test-user-data-dir 时，最终 package.json 里没有 lyraeTestUserDataDir', async () => {
  const { buildStagedPackage, assertTestFieldPolicy } = await import('./package-args.mjs');
  const rootPkg = { name: 'lyrae', productName: 'Lyrae', version: '0.1.0', description: 'd', license: 'GPL-3.0' };
  const stagedPkg = { dependencies: { a: '1.0.0' } };
  const abs = path.resolve('tmp-ud');
  const formal = buildStagedPackage({ rootPkg, stagedPkg });
  assert.equal('lyraeTestUserDataDir' in formal, false);
  assert.equal(formal.version, '0.1.0');
  assertTestFieldPolicy(formal, undefined);
  // 只改版本不带测试目录：仍然不能有
  const versioned = buildStagedPackage({ rootPkg, stagedPkg, version: '0.9.1' });
  assert.equal(versioned.version, '0.9.1');
  assert.equal('lyraeTestUserDataDir' in versioned, false);
  // 测试包：有，且等于参数
  const test = buildStagedPackage({ rootPkg, stagedPkg, version: '0.9.1', testUserDataDir: abs });
  assert.equal(test.lyraeTestUserDataDir, abs);
  assertTestFieldPolicy(test, abs);
  // 闸本身：正式构建混进字段就抛错；测试包字段对不上也抛错
  assert.throws(() => assertTestFieldPolicy({ ...formal, lyraeTestUserDataDir: abs }, undefined), /不能有 lyraeTestUserDataDir/);
  assert.throws(() => assertTestFieldPolicy({ ...formal, lyraeTestUserDataDir: undefined }, undefined), /不能有/); // 键存在就算有
  assert.throws(() => assertTestFieldPolicy(formal, abs), /不一致/);
  // 仓库根 package.json 本身不能带
  const root = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal('lyraeTestUserDataDir' in root, false);
  assert.equal('lyraeTestNativeShell' in root, false);

  // --test-native-shell 政策同样严格
  const withShell = buildStagedPackage({ rootPkg, stagedPkg, version: '0.9.7', testUserDataDir: abs, testNativeShell: true });
  assert.equal(withShell.lyraeTestNativeShell, true);
  assertTestFieldPolicy(withShell, abs, true);
  assert.throws(() => assertTestFieldPolicy({ ...formal, lyraeTestNativeShell: true }, undefined, false), /不能有 lyraeTestNativeShell/);
  assert.throws(() => assertTestFieldPolicy(test, abs, true), /lyraeTestNativeShell 必须为 true/);
});

// ---------- 状态机 ----------
const fakeApp = (over = {}) => ({ isPackaged: true, getVersion: () => '0.9.0', ...over });
const fakeShell = () => {
  const opened = [];
  return { opened, openExternal: async (u) => void opened.push(u) };
};
/** 假的 electron-updater autoUpdater：checkForUpdates 的行为由测试给。 */
function fakeAutoUpdater(onCheck) {
  const au = new EventEmitter();
  au.calls = { setFeedURL: [], quitAndInstall: [], checks: 0 };
  au.setFeedURL = (o) => au.calls.setFeedURL.push(o);
  au.quitAndInstall = (...a) => au.calls.quitAndInstall.push(a);
  au.checkForUpdates = () => {
    au.calls.checks++;
    return onCheck(au);
  };
  return au;
}
/** publicKeys 默认给空（不验签）：状态机用例用的是没签名的假更新；验签有专门的用例。 */
function harness({ au, app = fakeApp(), platform = 'win32', arch = 'x64', argv = [], fetchFn, publicKeys = [], ...rest } = {}) {
  const pushed = [];
  const warns = [];
  const shell = fakeShell();
  const u = createUpdater({
    app,
    shell,
    send: (s) => pushed.push(s),
    platform,
    arch,
    argv,
    loadUpdater: () => au,
    fetchFn,
    publicKeys,
    warn: (m) => warns.push(m),
    info: () => {},
    ...rest,
  });
  return { u, pushed, warns, shell };
}

test('开发版（未打包）：disabled，不检查、不加载 electron-updater', async () => {
  let loaded = 0;
  const { u, pushed } = harness({ app: fakeApp({ isPackaged: false }), au: null, loadUpdater: () => void loaded++ });
  assert.equal(u.getState().status, 'disabled');
  const s = await u.check();
  assert.equal(s.status, 'disabled');
  u.start();
  u.dispose();
  assert.equal(loaded, 0);
  assert.equal(pushed.length, 0);
});

test('Windows：checking → downloading（进度递增）→ ready，每次变化都推送；现在重启 = quitAndInstall(true, true)', async () => {
  const au = fakeAutoUpdater(async (a) => {
    a.emit('checking-for-update');
    a.emit('update-available', { version: '0.9.1' });
    for (const p of [3, 40, 40.2, 99.9, 100]) a.emit('download-progress', { percent: p });
    a.emit('update-downloaded', { version: '0.9.1' });
    return { isUpdateAvailable: true, updateInfo: { version: '0.9.1' } };
  });
  const { u, pushed } = harness({ au });
  assert.equal(u.getState().status, 'idle');
  assert.equal(u.quitAndInstall(), false); // 还没下好
  await u.check();
  const seq = pushed.map((s) => `${s.status}:${s.percent}`);
  assert.deepEqual(seq, ['checking:0', 'downloading:0', 'downloading:3', 'downloading:40', 'downloading:99', 'ready:100']);
  const end = u.getState();
  assert.equal(end.status, 'ready');
  assert.equal(end.version, '0.9.1');
  assert.equal(typeof end.checkedAt, 'number');
  assert.equal(au.autoDownload, true);
  assert.equal(au.autoInstallOnAppQuit, true);
  assert.equal(u.quitAndInstall(), true);
  assert.deepEqual(au.calls.quitAndInstall, [[true, true]]);
  // 已下好以后不再重复检查
  await u.check();
  assert.equal(au.calls.checks, 1);
});

test('Windows：已是最新 → latest + checkedAt；再点能再查', async () => {
  const au = fakeAutoUpdater(async (a) => {
    a.emit('update-not-available', { version: '0.9.0' });
    return { isUpdateAvailable: false };
  });
  const { u } = harness({ au, now: () => 1234 });
  const s = await u.check();
  assert.equal(s.status, 'latest');
  assert.equal(s.checkedAt, 1234);
  await u.check();
  assert.equal(au.calls.checks, 2);
});

test('Windows：出错（断网 / 404 / yml 解析失败）→ error，只记警告，不抛；下次照常再查', async () => {
  let n = 0;
  const au = fakeAutoUpdater(async (a) => {
    n++;
    if (n === 1) {
      const e = new Error('net::ERR_CONNECTION_REFUSED');
      a.emit('error', e); // electron-updater 会同时发事件并 reject
      throw e;
    }
    a.emit('update-not-available', {});
    return { isUpdateAvailable: false };
  });
  const { u, warns } = harness({ au });
  const s = await u.check();
  assert.equal(s.status, 'error');
  assert.ok(warns.some((w) => w.includes('检查更新失败')));
  assert.equal((await u.check()).status, 'latest');
});

test('同一时刻只跑一个检查', async () => {
  let release;
  const au = fakeAutoUpdater(() => new Promise((r) => (release = () => { au.emit('update-not-available', {}); r({ isUpdateAvailable: false }); })));
  const { u } = harness({ au });
  const a = u.check();
  const b = u.check();
  assert.equal(a, b);
  await tick();
  assert.equal(au.calls.checks, 1);
  release();
  assert.equal((await a).status, 'latest');
});

test('看门狗：检查卡住超时 → error，之后还能再手动检查', async () => {
  let n = 0;
  const au = fakeAutoUpdater((a) => {
    n++;
    if (n === 1) return new Promise(() => {}); // 永远不返回
    a.emit('update-not-available', {});
    return Promise.resolve({ isUpdateAvailable: false });
  });
  const { u, warns } = harness({ au, watchdogMs: 30 });
  const s = await u.check();
  assert.equal(s.status, 'error');
  assert.ok(warns.some((w) => w.includes('没有结果')));
  assert.equal((await u.check()).status, 'latest');
});

test('Windows：开发/验收包开启 allowFeedOverride 时接受合法 --update-feed；正式包默认一律忽略', async () => {
  const mk = (feed, allowFeedOverride = true) => {
    const au = fakeAutoUpdater(async (a) => (a.emit('update-not-available', {}), { isUpdateAvailable: false }));
    const h = harness({ au, argv: ['x', `--update-feed=${feed}`], allowFeedOverride });
    return { au, ...h };
  };
  const good = mk('http://127.0.0.1:4567', true);
  await good.u.check();
  assert.deepEqual(good.au.calls.setFeedURL, [{ provider: 'generic', url: 'http://127.0.0.1:4567' }]);
  const bad = mk('https://evil.example', true);
  assert.ok(bad.warns.some((w) => w.includes('--update-feed')));
  await bad.u.check();
  assert.deepEqual(bad.au.calls.setFeedURL, []);
  // 正式包（未传 allowFeedOverride，即默认 false）：即使给了回环地址也必须忽略
  const formalAu = fakeAutoUpdater(async (a) => (a.emit('update-not-available', {}), { isUpdateAvailable: false }));
  const formal = harness({ au: formalAu, argv: ['x', '--update-feed=http://127.0.0.1:4567'] });
  await formal.u.check();
  assert.deepEqual(formalAu.calls.setFeedURL, []);
  assert.ok(formal.warns.some((w) => w.includes('正式包忽略')));
});

const jsonRes = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('Mac：不加载 electron-updater；读 latest.json，有新版 → manual，带 15 秒超时', async () => {
  const seen = [];
  const { u, pushed, shell } = harness({
    au: null,
    platform: 'darwin',
    arch: 'arm64',
    loadUpdater: () => { throw new Error('Mac 不应加载 electron-updater'); },
    fetchFn: async (url, init) => {
      seen.push([url, init]);
      return jsonRes({ version: '0.9.1', page: 'https://github.com/violetsnowl/Lyrae/releases/tag/v0.9.1', files: { 'mac-arm64': 'https://update.lyrae.top/Lyrae-0.9.1-mac-arm64.dmg' } });
    },
  });
  const s = await u.check();
  assert.equal(s.status, 'manual');
  assert.equal(s.version, '0.9.1');
  assert.equal(s.downloadUrl, 'https://update.lyrae.top/Lyrae-0.9.1-mac-arm64.dmg');
  assert.equal(seen[0][0], `${DEFAULT_FEED}/latest.json`);
  assert.ok(seen[0][1].signal instanceof AbortSignal, '要带 AbortSignal.timeout');
  assert.deepEqual(pushed.map((p) => p.status), ['checking', 'manual']);
  assert.equal(u.quitAndInstall(), false);
  assert.equal(u.openDownload(), true);
  assert.deepEqual(shell.opened, ['https://update.lyrae.top/Lyrae-0.9.1-mac-arm64.dmg']);
});

test('Mac：同版本 → latest；latest.json 有问题 / HTTP 错误 / 请求失败 → error，不抛异常', async () => {
  const run = async (fetchFn) => {
    const { u, warns } = harness({ au: null, platform: 'darwin', fetchFn });
    return { s: await u.check(), warns };
  };
  assert.equal((await run(async () => jsonRes({ version: '0.9.0', page: 'https://lyrae.top/' }))).s.status, 'latest');
  assert.equal((await run(async () => jsonRes({ version: '0.8.0', page: 'https://lyrae.top/' }))).s.status, 'latest');
  for (const f of [
    async () => jsonRes({ nope: 1 }),
    async () => jsonRes({ version: '0.9.1' }),
    async () => jsonRes('str'),
    async () => jsonRes({}, 404),
    async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }),
    async () => { throw new TypeError('fetch failed'); },
  ]) {
    const { s, warns } = await run(f);
    assert.equal(s.status, 'error');
    assert.ok(warns.length >= 1);
  }
});

test('Mac：fetch 挂死 → 先被 15 秒超时（这里缩短）/ 看门狗兜底，状态回到 error', async () => {
  const { u } = harness({ au: null, platform: 'darwin', fetchFn: () => new Promise(() => {}), watchdogMs: 30 });
  assert.equal((await u.check()).status, 'error');
});

test('Mac「去下载」：地址不在白名单、或状态不是 manual → 拒绝', async () => {
  const { u, shell } = harness({
    au: null,
    platform: 'darwin',
    fetchFn: async () => jsonRes({ version: '0.9.1', page: 'https://evil.example/x' }),
  });
  assert.equal(u.openDownload(), false); // idle
  await u.check();
  assert.equal(u.getState().status, 'manual');
  assert.equal(u.openDownload(), false); // 地址不在白名单
  assert.deepEqual(shell.opened, []);
});

test('Mac 分支源码里 process.platform === darwin 时不会 require electron-updater', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'updater.cjs'), 'utf8');
  // electron-updater 只在 loadUpdater 默认实现里 require，且只被非 Mac 分支（ensureAutoUpdater）调用
  assert.equal((src.match(/require\('electron-updater'\)/g) || []).length, 1);
  assert.match(src, /isMac \? checkWithLatestJson\(token\) : checkWithElectronUpdater\(token\)/);
});

test('CI 工具：make-latest-json 产出符合附录格式且可被 parseLatestJson 消费，缺包时报错', async () => {
  const { buildLatestJson } = await import('./make-latest-json.mjs');
  const tmpBase = tmpBaseDir();
  fs.mkdirSync(tmpBase, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpBase, 'latest-json-'));
  try {
    for (const f of [
      'Lyrae-0.9.9-mac-arm64.dmg',
      'Lyrae-0.9.9-mac-x64.dmg',
      'Lyrae-Setup-0.9.9.exe',
      'Lyrae-0.9.9-linux-x86_64.AppImage',
    ]) {
      fs.writeFileSync(path.join(dir, f), '');
    }
    const out = buildLatestJson({
      version: '0.9.9',
      page: 'https://github.com/violetsnowl/Lyrae/releases/tag/v0.9.9',
      dir,
      date: '2026-12-03',
      notes: 'test notes',
    });
    assert.deepEqual(out, {
      version: '0.9.9',
      date: '2026-12-03',
      notes: 'test notes',
      page: 'https://github.com/violetsnowl/Lyrae/releases/tag/v0.9.9',
      files: {
        'mac-arm64': 'https://update.lyrae.top/Lyrae-0.9.9-mac-arm64.dmg',
        'mac-x64': 'https://update.lyrae.top/Lyrae-0.9.9-mac-x64.dmg',
        'win-x64': 'https://update.lyrae.top/Lyrae-Setup-0.9.9.exe',
        'linux-x64': 'https://update.lyrae.top/Lyrae-0.9.9-linux-x86_64.AppImage',
      },
    });
    assert.equal(parseLatestJson(out, 'arm64').downloadUrl, out.files['mac-arm64']);
    assert.equal(parseLatestJson(out, 'x64').downloadUrl, out.files['mac-x64']);

    fs.rmSync(path.join(dir, 'Lyrae-0.9.9-linux-x86_64.AppImage'));
    assert.throws(() => buildLatestJson({ version: '0.9.9', dir }), /缺少安装包.*linux-x64/);
    const partial = buildLatestJson({ version: '0.9.9', dir, allowMissing: true });
    assert.equal('linux-x64' in partial.files, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CI 工具：release-notes 从 CHANGELOG 只摘本版中英文两节，相对链接改成该标签的绝对地址，缺节报错', async () => {
  const { extractReleaseNotes } = await import('./release-notes.mjs');
  const sample = [
    '# 更新记录', '', '写给使用者的版本说明。', '',
    '## 0.9.1 — 2026-12-20', '', '- 修了更新。', '',
    '## 0.9.0 — 2026-12-07（预发布）', '', '第一个公开版本。', '', '### 曲库', '', '- 九个平台，见[下载](README.md#下载)。', '',
    '---', '', '## English', '', 'Release notes for people who use Lyrae.', '',
    '### 0.9.1 — 2026-12-20', '', '- Fixed updates.', '',
    '### 0.9.0 — 2026-12-07 (pre-release)', '', 'The first public version.', '', '**Library**', '',
    '- See [Download](./README.en.md#download), the [site](https://lyrae.top) or [top](#top).', '',
  ].join('\r\n');

  const notes = extractReleaseNotes(sample, '0.9.0', { repo: 'violetsnowl/Lyrae', ref: 'v0.9.0' });
  assert.match(notes, /^第一个公开版本。\n\n### 曲库/);
  assert.equal(notes.includes('修了更新') || notes.includes('Fixed updates') || notes.includes('Release notes for'), false);
  assert.match(notes, /\n---\n\n\*\*English\*\*\n\nThe first public version\./);
  assert.ok(notes.includes('[下载](https://github.com/violetsnowl/Lyrae/blob/v0.9.0/README.md#下载)'));
  assert.ok(notes.includes('[Download](https://github.com/violetsnowl/Lyrae/blob/v0.9.0/README.en.md#download)'));
  assert.ok(notes.includes('[site](https://lyrae.top)') && notes.includes('[top](#top)'));
  assert.equal(notes.includes('\r'), false);

  const newest = extractReleaseNotes(sample, '0.9.1');
  assert.equal(newest, '- 修了更新。\n\n---\n\n**English**\n\n- Fixed updates.\n');

  assert.throws(() => extractReleaseNotes(sample, '0.8.0'), /没有中文的「## 0\.8\.0」/);
  assert.throws(() => extractReleaseNotes(sample.replace('### 0.9.0 — 2026-12-07 (pre-release)', '### 0.9.0b'), '0.9.0'), /English 部分没有/);
  assert.throws(() => extractReleaseNotes(sample, 'v0.9.0'), /x\.y\.z/);
  assert.throws(() => extractReleaseNotes(sample, '0.9.0', { repo: 'a b', ref: 'v0.9.0' }), /owner\/name/);

  // 仓库里真实的 CHANGELOG.md 必须写好当前 package.json 版本的中英文说明：改了版本号忘写说明，这里就红
  const root = path.join(__dirname, '..');
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const real = extractReleaseNotes(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version);
  assert.ok(real.includes('\n**English**\n'), `CHANGELOG.md 里 ${version} 缺英文一节`);
});

test('CI 工具：r2-upload 先传安装包与 blockmap（一年 immutable），最后才传 latest*.yml 和 latest.json（5 分钟），旧标签不碰清单', async () => {
  const { planR2Upload, awsCpArgs, CACHE_IMMUTABLE, CACHE_MANIFEST, JSON_CONTENT_TYPE } = await import('./r2-upload.mjs');
  const v = '0.9.1';
  const assets = [
    `Lyrae-Setup-${v}.exe`, `Lyrae-Setup-${v}.exe.blockmap`,
    `Lyrae-${v}-mac-arm64.dmg`, `Lyrae-${v}-mac-arm64.dmg.blockmap`, `Lyrae-${v}-mac-x64.dmg`, `Lyrae-${v}-mac-x64.dmg.blockmap`,
    `Lyrae-${v}-mac-arm64.zip`, `Lyrae-${v}-mac-arm64.zip.blockmap`, `Lyrae-${v}-mac-x64.zip`, `Lyrae-${v}-mac-x64.zip.blockmap`,
    `Lyrae-${v}-linux-x86_64.AppImage`,
  ];
  // 故意打乱，清单夹在中间：顺序必须由脚本排，不能靠目录列举碰巧对
  const all = ['latest.json', ...assets.slice(0, 5), 'latest-mac.yml', 'latest.yml', ...assets.slice(5), 'latest-linux.yml'];

  const { uploads, skipped } = planR2Upload(all, { version: v });
  assert.deepEqual(skipped, []);
  assert.equal(uploads.length, all.length);
  const names = uploads.map((u) => u.name);
  assert.deepEqual(names.slice(-4), ['latest-linux.yml', 'latest-mac.yml', 'latest.yml', 'latest.json'], 'latest.json 必须最后一个传');
  assert.deepEqual(new Set(names.slice(0, assets.length)), new Set(assets), '安装包和 blockmap 全部排在清单前面');
  for (const u of uploads.slice(0, assets.length)) {
    assert.equal(u.cacheControl, CACHE_IMMUTABLE);
    assert.equal(u.contentType, undefined);
  }
  for (const u of uploads.slice(-4)) assert.equal(u.cacheControl, CACHE_MANIFEST);
  assert.equal(CACHE_IMMUTABLE, 'public, max-age=31536000, immutable');
  assert.equal(CACHE_MANIFEST, 'public, max-age=300');
  assert.equal(uploads.at(-1).contentType, 'application/json; charset=utf-8');
  assert.equal(uploads.at(-1).contentType, JSON_CONTENT_TYPE);
  assert.equal(uploads.at(-2).contentType, undefined, 'yml 不额外指定类型');

  const args = awsCpArgs(uploads.at(-1), { dir: 'assets', bucket: 'lyrae-releases', endpoint: 'https://acc.r2.cloudflarestorage.com' });
  assert.deepEqual(args, [
    's3', 'cp', path.join('assets', 'latest.json'), 's3://lyrae-releases/latest.json',
    '--endpoint-url', 'https://acc.r2.cloudflarestorage.com',
    '--cache-control', CACHE_MANIFEST, '--content-type', JSON_CONTENT_TYPE, '--only-show-errors',
  ]);
  assert.equal(awsCpArgs(uploads[0], { dir: 'a', bucket: 'b', endpoint: 'https://e' }).includes('--content-type'), false);

  // 旧标签补货：只传包，清单原样留在桶里
  const old = planR2Upload(all, { version: v, manifests: false });
  assert.deepEqual(old.uploads.map((u) => u.name), names.slice(0, assets.length));
  assert.deepEqual(old.skipped, ['latest-linux.yml', 'latest-mac.yml', 'latest.yml', 'latest.json']);

  assert.throws(() => planR2Upload([...all, 'Lyrae-Setup-0.9.0.exe'], { version: v }), /不是 0\.9\.1 的文件/);
  assert.throws(() => planR2Upload([...all, 'Lyrae-Setup-0.9.10.exe'], { version: v }), /不是 0\.9\.1 的文件/);
  assert.throws(() => planR2Upload([...all, 'builder-debug.yml'], { version: v }), /认不出「builder-debug\.yml」/);
  assert.throws(() => planR2Upload(all.filter((n) => n !== 'latest.json'), { version: v }), /缺少 latest\.json/);
  assert.throws(() => planR2Upload(all.filter((n) => n !== 'latest.yml'), { version: v }), /缺少 latest\.yml/);
  assert.throws(() => planR2Upload(['latest.yml', 'latest.json', `Lyrae-Setup-${v}.exe.blockmap`], { version: v }), /没有安装包/);
  assert.throws(() => planR2Upload(all, { version: 'v0.9.1' }), /x\.y\.z/);

  // Secrets 粘贴失误：首尾换行（12-08 第一次补货栽在这里，aws 报 Invalid endpoint）、端点带桶名路径
  const { normalizeR2Target } = await import('./r2-upload.mjs');
  const ep = 'https://0123abcd.r2.cloudflarestorage.com';
  assert.deepEqual(normalizeR2Target({ endpoint: ep, bucket: 'lyrae-releases' }), { endpoint: ep, bucket: 'lyrae-releases', notes: [] });
  const messy = normalizeR2Target({ endpoint: `${ep}\n`, bucket: ' lyrae-releases\r\n' });
  assert.equal(messy.endpoint, ep);
  assert.equal(messy.bucket, 'lyrae-releases');
  assert.equal(messy.notes.length, 2);
  for (const withBucket of [`${ep}/lyrae-releases`, `${ep}/lyrae-releases/`]) {
    const fixed = normalizeR2Target({ endpoint: withBucket, bucket: 'lyrae-releases' });
    assert.equal(fixed.endpoint, ep, '端点末尾的桶名要去掉，否则文件会进同名子目录');
    assert.match(fixed.notes[0], /桶名/);
  }
  assert.equal(normalizeR2Target({ endpoint: `${ep}/`, bucket: 'lyrae-releases' }).endpoint, ep);
  assert.throws(() => normalizeR2Target({ endpoint: `${ep}/other`, bucket: 'lyrae-releases' }), /不要带路径/);
  assert.throws(() => normalizeR2Target({ endpoint: 'http://0123abcd.r2.cloudflarestorage.com', bucket: 'lyrae-releases' }), /https/);
  assert.throws(() => normalizeR2Target({ endpoint: '0123abcd.r2.cloudflarestorage.com', bucket: 'lyrae-releases' }), /合法网址/);
  assert.throws(() => normalizeR2Target({ endpoint: ep, bucket: 'Lyrae_Releases' }), /桶名/);

  // 发布流程：R2 上传接在「创建 GitHub Release」之后；手动补货流程对旧标签自动 --no-manifests
  const root = path.join(__dirname, '..');
  const release = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  const created = release.indexOf('gh release create');
  const uploaded = release.indexOf('node scripts/r2-upload.mjs');
  assert.ok(created > 0 && uploaded > created, 'release.yml 里 R2 上传必须在 gh release create 之后');
  for (const secret of ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
    assert.ok(release.includes(`secrets.${secret}`), `release.yml 没有接上 Secret ${secret}`);
  }
  const sync = fs.readFileSync(path.join(root, '.github', 'workflows', 'r2-sync.yml'), 'utf8');
  assert.ok(sync.includes('workflow_dispatch') && sync.includes('node scripts/r2-upload.mjs') && sync.includes('--no-manifests'));
  assert.equal(/\$\{\{\s*(?:github\.event\.)?inputs\.[\w-]+\s*\}\}/.test(sync.split('\njobs:')[1].replace(/^\s*TAG: \$\{\{ inputs\.tag \}\}$/m, '')), false,
    'r2-sync.yml 的 run 脚本里不要直接拼 ${{ inputs.* }}，经环境变量传');
});

test('CI 护栏与 DMG 预留：tag 版本一致校验、prerelease 判断、暂存目录无测试字段及 DMG 背景按存在启用', async () => {
  const { checkTagMatchesPkg, resolveDispatchVersion, checkStagedApp, isPrereleaseVersion } = await import('./ci-guard.mjs');
  const createBuilderConfig = require('../build/electron-builder.config.cjs');

  assert.equal(isPrereleaseVersion('0.9.9'), true);
  assert.equal(isPrereleaseVersion('1.0.0'), false);
  assert.deepEqual(checkTagMatchesPkg({ tag: 'v0.1.0', rootPkg: { version: '0.1.0' } }), {
    version: '0.1.0',
    prerelease: true,
    override_version: false,
  });
  assert.deepEqual(resolveDispatchVersion({ inputVersion: '0.9.9', rootPkg: { version: '0.1.0' } }), {
    version: '0.9.9',
    prerelease: true,
    override_version: true,
  });
  assert.throws(() => checkTagMatchesPkg({ tag: 'v0.2.0', rootPkg: { version: '0.1.0' } }), /不一致/);

  const tmpBase = tmpBaseDir();
  fs.mkdirSync(tmpBase, { recursive: true });
  const staging = fs.mkdtempSync(path.join(tmpBase, 'ci-guard-'));
  try {
    const stubDir = path.join(staging, 'node_modules', '@neteasecloudmusicapienhanced', 'unblockmusic-utils');
    fs.mkdirSync(stubDir, { recursive: true });
    fs.writeFileSync(path.join(stubDir, 'package.json'), JSON.stringify({ version: '0.0.0-lyrae-disabled' }));
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify({ name: 'lyrae', version: '0.1.0' }));
    // 没有许可证正文和第三方声明就不让发
    assert.throws(() => checkStagedApp(staging, '0.1.0'), /缺少 electron\/recover\.html[^]*缺少 LICENSE\.txt[^]*没有 qrc-decoder/);
    fs.mkdirSync(path.join(staging, 'electron'));
    fs.writeFileSync(path.join(staging, 'electron', 'recover.html'), 'x');
    const engine = path.join('src', 'main', 'login', 'qishui-sign-engine');
    fs.cpSync(path.join(__dirname, '..', engine), path.join(staging, engine), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'LICENSE'), path.join(staging, 'LICENSE.txt'));
    fs.writeFileSync(path.join(staging, 'THIRD-PARTY-NOTICES.txt'), ['react 1', 'qrc-decoder 1', 'kuromoji 1', '@neteasecloudmusicapienhanced/api 1', 'librespot（x）', 'Mineradio（x）'].join('\n'));
    assert.equal(checkStagedApp(staging, '0.1.0').version, '0.1.0');
    // 字节跳动的签名脚本不能随包分发；安全页自己的文件也不能少
    fs.writeFileSync(path.join(staging, engine, 'bdms.js'), 'x');
    fs.rmSync(path.join(staging, engine, 'react.js'));
    assert.throws(() => checkStagedApp(staging, '0.1.0'), /缺少 \S+react\.js[^]*多出 bdms\.js/);
    fs.rmSync(path.join(staging, engine, 'bdms.js'));
    // 塞进别的文件也认得出来
    fs.writeFileSync(path.join(staging, engine, 'react.js'), 'window.bdms||function(){}');
    assert.throws(() => checkStagedApp(staging, '0.1.0'), /react\.js 里是字节跳动的脚本/);
    fs.writeFileSync(path.join(staging, engine, 'react.js'), 'x');

    // Mac dmg 无背景图时不设 background，有 build/dmg-background.png 时自动带上
    const cfgWithoutBg = createBuilderConfig({ electronVersion: '0.0.0', outputDir: staging, stagingDir: staging });
    assert.equal('background' in cfgWithoutBg.dmg, false);
    assert.equal(cfgWithoutBg.dmg.contents.length, 2);
    assert.equal(cfgWithoutBg.dmg.contents[1].path, '/Applications');

    fs.mkdirSync(path.join(staging, 'build'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'build', 'dmg-background.png'), 'png');
    const cfgWithBg = createBuilderConfig({ electronVersion: '0.0.0', outputDir: staging, stagingDir: staging });
    assert.equal(cfgWithBg.dmg.background, 'build/dmg-background.png');

    // 白名单内的 Spotify 原生插件放行；其他任意 .node / .exe / .dll 仍拦截
    const spPrebuild = path.join(staging, 'node_modules', '@lox-audioserver', 'node-librespot', 'prebuilds', 'win32-x64-msvc');
    fs.mkdirSync(spPrebuild, { recursive: true });
    fs.writeFileSync(path.join(spPrebuild, 'librespot_addon.node'), 'fake-node');
    assert.equal(checkStagedApp(staging, '0.1.0').version, '0.1.0');
    assert.ok(cfgWithBg.asarUnpack.includes('node_modules/@lox-audioserver/node-librespot/**'));

    const badNative = path.join(staging, 'node_modules', 'rogue-pkg');
    fs.mkdirSync(badNative, { recursive: true });
    fs.writeFileSync(path.join(badNative, 'evil.node'), 'bad');
    assert.throws(() => checkStagedApp(staging, '0.1.0'), /发现原生/);
    fs.rmSync(badNative, { recursive: true, force: true });

    // 含测试字段或原生文件时拦截
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify({ name: 'lyrae', version: '0.1.0', lyraeTestNativeShell: true }));
    assert.throws(() => checkStagedApp(staging, '0.1.0'), /lyraeTestNativeShell/);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

test('第三方声明：安装包里的依赖和打进 bundle 的依赖都有条目与许可正文，找不到正文就失败', async () => {
  const { buildNotices, collectPackages } = await import('./third-party-notices.mjs');
  const esbuild = require('esbuild');
  const root = path.join(__dirname, '..');
  fs.mkdirSync(tmpBaseDir(), { recursive: true });
  const staging = fs.mkdtempSync(path.join(tmpBaseDir(), 'notices-'));
  try {
    const dep = (name, pkg, license) => {
      const dir = path.join(staging, 'node_modules', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...pkg }));
      if (license) fs.writeFileSync(path.join(dir, 'LICENSE'), license);
    };
    dep('with-text', { license: 'MIT' }, '某某的许可正文');
    dep('no-text', { license: 'MIT', author: 'Someone <a@b.c>' });
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify({ version: '1.2.3', dependencies: { kuromoji: '1', '@neteasecloudmusicapienhanced/api': '1', 'electron-updater': '1' } }));
    const text = buildNotices(staging);
    assert.equal(text.includes('/tree/v1.2.3'), true, '写明对应版本的源码地址');
    assert.match(text, /Mozilla Public License 2\.0（MPL-2\.0）/, '原生模块编入的 Symphonia 必须明示 MPL-2.0 与源码来源');
    assert.match(text, /Lyrae 主许可证正文（GNU General Public License v3\.0 only）[^]*GNU GENERAL PUBLIC LICENSE/, '第三方声明末尾附带完整 GPL-3.0-only 正文');
    assert.match(text, /^React 17\.\d+\.\d+（汽水音乐登录安全页[^]*?Copyright \(c\) Facebook/m, '随仓库的 React 不是 npm 依赖，要单独写');
    assert.ok(text.includes('某某的许可正文') && /no-text 1\.0\.0[^]*?Copyright \(c\) Someone\n/.test(text));
    // 主进程与界面两个 bundle 里实际出现的包，一个都不能少
    const common = { absWorkingDir: root, bundle: true, write: false, metafile: true, logLevel: 'silent', outdir: 'x' };
    const loader = { '.webp': 'empty', '.png': 'empty', '.jpg': 'empty', '.svg': 'empty', '.woff2': 'empty', '.md': 'text' };
    const built = await Promise.all([
      esbuild.build({ ...common, entryPoints: ['src/main/index.ts'], platform: 'node', format: 'cjs', external: ['@neteasecloudmusicapienhanced/*', 'qrcode', 'kuromoji', '@lox-audioserver/node-librespot'] }),
      esbuild.build({ ...common, entryPoints: ['src/main.tsx'], platform: 'browser', format: 'esm', loader, external: ['/fonts/*'] }),
    ]);
    const bundled = new Set(built.flatMap((b) => Object.keys(b.metafile.inputs)).map((f) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f)?.[1]).filter(Boolean));
    assert.ok(bundled.has('qrc-decoder') && bundled.has('react-dom'));
    const listed = new Set(collectPackages(staging).map((p) => p.name));
    assert.deepEqual([...bundled].filter((n) => !listed.has(n)), []);
    dep('mystery', { license: 'SEE LICENSE IN 某处' });
    assert.throws(() => buildNotices(staging), /mystery@1\.0\.0/);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

// ---------- 更新清单签名 ----------
test('更新清单签名：签对了才下载；没签名、换版本、换安装包、别人的钥匙一律拒绝，内置公钥可用', async () => {
  const { generateKeys, keyMatches, readManifest, signManifest, verifyManifests, SIGNED_MANIFESTS } = await import('./update-sign.mjs');
  const yaml = require('node:module').createRequire(fs.realpathSync(require.resolve('electron-updater')))('js-yaml');
  const mine = generateKeys();
  const other = generateKeys();
  // 粘贴进 Secret 时换行丢了、变成空格、多了 Windows 换行，都要认得；内容坏了要报错，且不带出内容
  for (const text of [mine.privatePem, mine.privatePem.replace(/\n/g, ' '), mine.privatePem.replace(/\n/g, ''), `\r\n${mine.privatePem.replace(/\n/g, '\r\n')}`]) {
    assert.equal(keyMatches(text, [other.publicB64, mine.publicB64]), true);
    assert.equal(keyMatches(text, [other.publicB64]), false);
  }
  assert.throws(() => keyMatches(mine.privatePem.slice(0, 60), [mine.publicB64]), (e) => /读不出来/.test(e.message) && !e.message.includes(mine.privatePem.slice(30, 50)));
  fs.mkdirSync(tmpBaseDir(), { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpBaseDir(), 'sign-'));
  try {
    const sha = (s) => require('node:crypto').createHash('sha512').update(s).digest('base64');
    fs.writeFileSync(path.join(dir, 'Lyrae-Setup-0.9.1.exe'), '安装包');
    // 与 electron-builder 写出的 latest.yml 同一个样子
    const plain = `version: 0.9.1\nfiles:\n  - url: Lyrae-Setup-0.9.1.exe\n    sha512: ${sha('安装包')}\n    size: 9\npath: Lyrae-Setup-0.9.1.exe\nsha512: ${sha('安装包')}\nreleaseDate: '2026-12-22T00:00:00.000Z'\n`;
    const signed = signManifest(plain, { privatePem: mine.privatePem, dir });
    assert.ok(signed.startsWith(plain), '原来的字段一个不动，旧版软件照常能读');
    assert.equal(signManifest(signed, { privatePem: mine.privatePem, dir }), signed, '重签不会多出一行');
    const { version, files, lyraeSignature } = yaml.load(signed);
    assert.deepEqual(readManifest(signed), { version, files: files.map(({ url, sha512 }) => ({ url, sha512 })), lyraeSignature }, '和软件读到的一样');
    assert.throws(() => readManifest(plain.replace('url: Lyrae-Setup-0.9.1.exe', "url: 'Lyrae Setup.exe'")), /没法签/);
    assert.throws(() => signManifest(plain.replaceAll(sha('安装包'), sha('别的')), { privatePem: mine.privatePem, dir }), /对不上/);

    const run = async (text, publicKeys) => {
      const info = yaml.load(text);
      const au = fakeAutoUpdater(async (a) => {
        a.emit('update-available', info);
        if (a.autoDownload) a.downloadUpdate();
        return { isUpdateAvailable: true, updateInfo: info };
      });
      au.downloads = 0;
      au.downloadUpdate = async () => {
        au.downloads++;
        au.emit('update-downloaded', info);
      };
      const { u, warns } = harness({ au, publicKeys });
      const s = await u.check();
      return { status: s.status, downloads: au.downloads, warn: warns.join('') };
    };
    assert.deepEqual(await run(signed, [mine.publicB64]), { status: 'ready', downloads: 1, warn: '' });
    assert.equal((await run(signed, [other.publicB64, mine.publicB64])).status, 'ready', '换钥匙期间两把都认');
    for (const [text, keys, why] of [
      [plain, [mine.publicB64], /没有签名/],
      [signed, [other.publicB64], /签名不对/],
      [signed.replace('version: 0.9.1', 'version: 0.9.2'), [mine.publicB64], /签名不对/],
      [signed.replaceAll(sha('安装包'), sha('被换掉的安装包')), [mine.publicB64], /签名不对/],
      [signed.replace('url: Lyrae', 'url: https://evil.example/Lyrae'), [mine.publicB64], /签名不对/],
      [signed.replace(/files:[^]*?size: 9\n/, ''), [mine.publicB64], /不完整/],
    ]) {
      const r = await run(text, keys);
      assert.deepEqual([r.status, r.downloads], ['error', 0], String(why));
      assert.match(r.warn, why);
    }
    assert.deepEqual(await run(plain, []), { status: 'ready', downloads: 1, warn: '' });
    // 内置的公钥必须是能用的 Ed25519 公钥；空了或写坏了，等于不验签或者再也更新不了
    const { UPDATE_PUBLIC_KEYS } = require('../electron/updateSignature.cjs');
    assert.ok(UPDATE_PUBLIC_KEYS.length > 0);
    for (const k of UPDATE_PUBLIC_KEYS) {
      assert.equal(require('node:crypto').createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519');
    }
    // 不传 publicKeys（软件里就是这样用的）：默认就要验，别的钥匙签的不认
    const real = new EventEmitter();
    Object.assign(real, { downloads: 0, downloadUpdate: async () => void real.downloads++, checkForUpdates: async () => {
      real.emit('update-available', yaml.load(signed));
      return { isUpdateAvailable: true, updateInfo: yaml.load(signed) };
    } });
    const byDefault = createUpdater({ app: fakeApp(), shell: fakeShell(), platform: 'win32', arch: 'x64', argv: [], loadUpdater: () => real, warn: () => {}, info: () => {} });
    assert.deepEqual([(await byDefault.check()).status, real.downloads, real.autoDownload], ['error', 0, false]);

    for (const name of SIGNED_MANIFESTS) fs.writeFileSync(path.join(dir, name), signed);
    verifyManifests(dir, [mine.publicB64]);
    fs.writeFileSync(path.join(dir, SIGNED_MANIFESTS[1]), plain);
    assert.throws(() => verifyManifests(dir, [mine.publicB64]), /latest-linux\.yml：更新清单没有签名/);

    // latest.json 同样强制 Ed25519 验签（Mac 更新路径）
    const { signLatestJson } = await import('./update-sign.mjs');
    const rawLatest = {
      version: '0.9.9',
      page: 'https://github.com/violetsnowl/Lyrae/releases/tag/v0.9.9',
      files: { 'mac-arm64': 'https://update.lyrae.top/Lyrae-0.9.9-mac-arm64.dmg' },
    };
    const signedLatest = signLatestJson(rawLatest, { privatePem: mine.privatePem });
    const runMac = async (body, keys) => {
      const { u, warns } = harness({
        au: null,
        platform: 'darwin',
        arch: 'arm64',
        publicKeys: keys,
        fetchFn: async () => jsonRes(body),
      });
      return { status: (await u.check()).status, warn: warns.join('') };
    };
    assert.equal((await runMac(signedLatest, [mine.publicB64])).status, 'manual');
    assert.equal((await runMac(rawLatest, [mine.publicB64])).status, 'error');
    assert.equal((await runMac({ ...signedLatest, files: { 'mac-arm64': 'https://evil.example/a.dmg' } }, [mine.publicB64])).status, 'error');
    assert.equal((await runMac(signedLatest, [other.publicB64])).status, 'error');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      console.log(`  ✔ ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✘ ${name}\n    ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n    ') : err}`);
    }
  }
  console.log(failed ? `[应用内更新] ${failed} 项失败` : `[应用内更新] ${cases.length} 项全部通过`);
  process.exit(failed ? 1 : 0);
})();
