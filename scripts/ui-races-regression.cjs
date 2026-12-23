// 真实界面里的「先后顺序」回归：在已构建的页面上（先 pnpm build）用替身桌面接口，故意让先点的那个慢回来。
// 覆盖：连点两张封面、连点两个歌单，结果都要停在最后点的那个；点下封面立刻有反应；悬停时缩放不冻住；前奏的大歌名不垫在封面后面。
const assert = require('node:assert/strict');
const { openHarness } = require('./ui-harness.cjs');

(async () => {
  const { test, finish } = await openHarness();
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
    test('前奏居中的大歌名：漫游时不垫在封面后面，封面让开了完整出现，一动又收回；隐藏封面时照旧显示', async (page) => {
      // 测试歌单没有歌词，整首都算前奏；只有 库曲1 一开头就唱
      const opacity = () => page.evaluate(() => { const n = document.querySelector('.lyrics-intro'); return n && Number(getComputedStyle(n).opacity); });
      const until = (min, max) => page.waitForFunction(([lo, hi]) => { const n = document.querySelector('.lyrics-intro'); const o = n && Number(getComputedStyle(n).opacity); return o !== null && o >= lo && o <= hi; }, [min, max], { timeout: 12000 });
      await page.mouse.move(700, 420);
      assert.equal(await opacity(), 0, '漫游时不出现');
      await page.evaluate(() => { const p = window.__nebula.player; if (!p.getState().playing) p.toggle(); });
      await page.waitForSelector('.app[data-listen]', { timeout: 12000 });
      await until(0.9, 1);
      // 聆听中自己换歌：歌名是新挂上去的，交接这时已经停稳，进度要当场补给它
      const play = (i) => page.evaluate((n) => { void window.__nebula.player.playSong(window.__nebula.songsData()[n]); }, i);
      await play(1);
      await page.waitForFunction(() => !document.querySelector('.lyrics-intro'));
      await play(2);
      await page.waitForFunction(() => document.querySelector('.lyrics-intro .li-title')?.textContent === '库曲2');
      assert.ok(await opacity() >= 0.9, '聆听中换歌，下一首的歌名也要完整出现');
      await page.mouse.move(760, 460, { steps: 6 });
      await until(0, 0);
      await page.evaluate(() => localStorage.setItem('music-nebula.ui-hide-cards', '1'));
      await page.reload();
      await page.waitForSelector('.stage-3d.is-cards-hidden');
      await page.mouse.move(700, 420);
      await until(0.9, 1);
    }, { patch: () => {
      window.nebulaAPI.fetchLyric = async (t) => (t.sourceId === '库1' ? { ok: true, data: { lines: [{ timeMs: 0, text: '第一句' }, { timeMs: 20000, text: '第二句' }] } } : { ok: false, error: 'not-found' });
    } }),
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
  await finish('界面先后顺序回归');
})().catch((e) => { console.error(e); process.exit(1); });
