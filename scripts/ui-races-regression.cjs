// 真实界面里的「先后顺序」回归：在已构建的页面上（先 pnpm build）用替身桌面接口，故意让先点的那个慢回来。
// 覆盖：连点两张封面、连点两个歌单，结果都要停在最后点的那个；点下封面立刻有反应；悬停时缩放不冻住。
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { qaRequire, chrome } = require('./qa-env.cjs');
const { chromium } = qaRequire('playwright-core');
// 默认读 pnpm build 的产物；NEBULA_QA_WEB 可指向别处的产物目录
const PAGE = pathToFileURL(path.resolve(process.env.NEBULA_QA_WEB || path.resolve(__dirname, '../../lyrae-build/web'), 'index.html')).href;

/** 在页面脚本之前运行：恢复一份 200 首的歌单，跳过门厅与引导；window.__delay 决定某首歌 / 某个歌单多久才回来。 */
const setup = () => {
  const wav = (() => {
    const n = 8000 * 30, b = new Uint8Array(44 + n).fill(128), d = new DataView(b.buffer);
    const s = (o, t) => [...t].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
    s(0, 'RIFF'); d.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
    d.setUint32(24, 8000, true); d.setUint32(28, 8000, true); d.setUint16(32, 1, true); d.setUint16(34, 8, true); s(36, 'data'); d.setUint32(40, n, true);
    return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
  })();
  const list = (prefix, n) => Array.from({ length: n }, (_, i) => ({
    id: `netease:${prefix}${i}`, title: `${prefix}曲${i}`, artist: `歌手${i % 5}`, album: '', cover: '', duration: 200,
    platform: 'netease', sourceId: `${prefix}${i}`, originalUrl: '', fallbackUrl: '',
  }));
  const wait = (key) => new Promise((r) => setTimeout(r, window.__delay[key] ?? 0));
  window.__delay = {};
  window.__resolved = [];
  const merged = [{ id: 'slow', name: '慢歌单', n: 40 }, { id: 'fast', name: '快歌单', n: 12 }].map((p) => ({
    id: p.id, name: p.name, cover: '', covers: [], sources: [], trackCount: p.n, dedupCount: 0, createdAt: 1, updatedAt: 1, n: p.n,
  }));
  const api = {
    importPlaylist: async () => ({ ok: true, data: null }),
    resolveSong: async (t) => { window.__resolved.push(t.sourceId); await wait(t.sourceId); return { ok: true, data: { url: wav, quality: 'standard', playable: true, fallback: false, platform: 'netease', sourceId: t.sourceId } }; },
    cancelResolve: async () => ({ ok: true }),
    mergedList: async () => ({ ok: true, data: merged }),
    mergedGet: async (id) => { await wait(id); const p = merged.find((x) => x.id === id); return { ok: true, data: { playlist: { ...p, tracks: list(id, p.n) } } }; },
    loginPlatforms: async () => ({ ok: true, data: [] }),
  };
  // 其余接口一律回「不支持」，订阅类（on*）回一个取消函数
  window.nebulaAPI = new Proxy(api, {
    get: (o, k) => (k in o ? o[k] : typeof k !== 'string' || /^(nativeShell|platform|then)$/.test(k) ? undefined : /^on[A-Z]/.test(k) ? () => () => {} : async () => ({ ok: false, error: 'not-supported' })),
  });
  localStorage.setItem('lyrae.onboarding.v1', JSON.stringify({ done: true, foyerNotes: 3 }));
  localStorage.setItem('music-nebula.stage-space.v3', JSON.stringify({ noFoyer: true }));
  localStorage.setItem('music-nebula.session', JSON.stringify({ tracks: list('库', 200), currentId: 0, playlist: { platform: 'netease', id: 'qa', name: '测试歌单', cover: '' } }));
};

(async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files'] });
  let passed = 0;
  const failures = [];
  const test = async (name, run) => {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    try {
      await ctx.addInitScript(setup);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(PAGE);
      await page.waitForFunction(() => window.__nebula?.total === 200 && window.__nebula.visible() >= 10);
      await page.waitForTimeout(600);
      await run(page);
      assert.deepEqual(errors, [], '不得有页面异常');
      passed++;
      console.log(`通过 ${name}`);
    } catch (e) {
      failures.push(name);
      console.log(`失败 ${name}: ${e.message}`);
    } finally {
      await ctx.close();
    }
  };
  /** 画面里能直接点到的两张封面（不在底部播放条和边缘触发区内）。 */
  const cardsNow = (page) => page.evaluate(() => [...document.querySelectorAll('.stage-3d .music-card')].map((n) => {
    const r = n.querySelector('.cover').getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return { id: Number(n.getAttribute('data-song-id')), x, y, hit: n.contains(document.elementFromPoint(x, y)) };
  }).filter((c) => c.hit && c.x > 250 && c.x < 1350 && c.y > 130 && c.y < 700 && c.id > 0));
  const cards = async (page) => {
    for (let i = 0; i < 20; i++) {
      const c = await cardsNow(page);
      if (c.length >= 2) return c;
      await page.waitForTimeout(150);
    }
    throw new Error('画面里可点的封面不足两张');
  };
  const player = (page) => page.evaluate(() => { const s = window.__nebula.player.getState(); return { id: s.song?.id, playing: s.playing, loading: s.loading, title: s.song?.title }; });

  await Promise.all([
    test('连点两张封面：点下立刻换成这首并进入加载，最后停在后点的那首', async (page) => {
      const [a, b] = await cards(page);
      const key = await page.evaluate((id) => window.__nebula.songsData()[id].sourceId, a.id);
      await page.evaluate((k) => { window.__delay[k] = 1500; }, key);
      await page.mouse.click(a.x, a.y);
      await page.waitForTimeout(80);
      const now = await player(page);
      assert.equal(now.id, a.id, '点下后马上换成点的那首');
      assert.equal(now.loading, true, '取链期间处于加载中');
      assert.equal(await page.locator('.bp-shell.is-loading').count(), 1, '播放条有加载提示');
      await page.mouse.click(b.x, b.y);
      await page.waitForFunction((id) => { const s = window.__nebula.player.getState(); return s.song?.id === id && s.playing; }, b.id, { timeout: 3000 });
      await page.waitForTimeout(1900);
      const end = await player(page);
      assert.equal(end.id, b.id, '先点的那首晚回来不能抢走播放');
      assert.equal(end.playing, true);
    }),
    test('点一张封面只取一次播放地址', async (page) => {
      const [a] = await cards(page);
      await page.mouse.click(a.x, a.y);
      await page.waitForFunction((id) => { const s = window.__nebula.player.getState(); return s.song?.id === id && s.playing; }, a.id, { timeout: 3000 });
      const key = await page.evaluate((id) => window.__nebula.songsData()[id].sourceId, a.id);
      assert.equal(await page.evaluate((k) => window.__resolved.filter((x) => x === k).length, key), 1);
    }),
    test('指针停在封面上滚轮缩放：悬停的那张跟着一起变大变小', async (page) => {
      const [a] = await cards(page);
      await page.mouse.move(a.x, a.y);
      await page.waitForSelector('.music-card.is-hovered');
      const read = () => page.evaluate(() => {
        const n = document.querySelector('.music-card.is-hovered');
        return n && { hover: Number(n.style.getPropertyValue('--hover-s')), base: Number(n.style.getPropertyValue('--card-scale')) };
      });
      const start = await read();
      const wheel = async (dy, n) => { for (let i = 0; i < n; i++) { await page.mouse.wheel(0, dy); await page.waitForTimeout(16); } await page.waitForTimeout(500); };
      await wheel(-120, 8);
      const near = await read();
      assert.ok(near && near.base > start.base * 1.3, '镜头确实拉近了');
      assert.ok(near.hover >= near.base * 1.1, `拉近后悬停的那张不能比原样还小（${JSON.stringify(near)}）`);
      await wheel(120, 14);
      const far = await read();
      if (far) assert.ok(far.hover < near.hover * 0.8 && far.hover >= far.base * 1.1, `拉远后要一起变小（${JSON.stringify({ near, far })}）`);
    }),
    test('先点慢歌单再点快歌单：画面停在后点的歌单', async (page) => {
      await page.evaluate(() => { window.__delay.slow = 2200; });
      const row = (name) => page.locator('.sd-left .pl-row', { hasText: name }).first();
      await page.mouse.move(700, 300);
      await page.mouse.move(1, 450);
      await page.waitForTimeout(400);
      await page.getByRole('navigation', { name: '左侧工具' }).getByRole('button', { name: '歌单', exact: true }).click({ timeout: 2000 });
      await row('慢歌单').waitFor({ timeout: 2000 });
      await page.waitForTimeout(400);
      await row('慢歌单').click({ timeout: 2000 });
      const started = Date.now();
      await page.locator('.sd-left .back').first().click({ timeout: 1500 });
      await row('快歌单').click({ timeout: 1500 });
      assert.ok(Date.now() - started < 2200, '第二次点击要赶在慢歌单回来之前');
      await page.waitForFunction(() => window.__nebula.total === 12, null, { timeout: 3000 });
      await page.waitForTimeout(Math.max(0, 2200 - (Date.now() - started)) + 700);
      assert.equal(await page.evaluate(() => window.__nebula.total), 12, '慢歌单晚回来不能换掉画面');
      assert.match(await page.evaluate(() => JSON.parse(localStorage.getItem('music-nebula.session')).playlist.name), /快歌单/);
    }),
  ]);
  await browser.close();
  console.log(`界面先后顺序回归 ${passed}/${passed + failures.length}`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
