// 界面出错的兜底回归：塞进会让渲染报错的坏数据，坏一块只能收起那一块，整个界面出错要有出路。
const assert = require('node:assert/strict');
const { openHarness } = require('./ui-harness.cjs');

(async () => {
  const { test, finish } = await openHarness();
  await Promise.all([
    test('歌单列表里有坏数据：只收起左侧面板并提示，星云和播放照常', async (page) => {
      await page.mouse.move(700, 300);
      await page.mouse.move(1, 450);
      await page.waitForFunction(() => /左侧面板出错了/.test(document.querySelector('.mode-toast')?.textContent ?? ''), null, { timeout: 4000 });
      assert.equal(await page.locator('.error-screen').count(), 0);
      assert.ok(await page.locator('.music-card').count() > 10, '星云还在');
      await page.evaluate(() => window.__nebula.player.playSong(window.__nebula.songsData()[1], window.__nebula.songsData()));
      await page.waitForFunction(() => window.__nebula.player.getState().playing, null, { timeout: 3000 });
      assert.equal(await page.locator('.bp-shell').count(), 1, '播放条还在');
    }, {
      patch: () => {
        const real = window.nebulaAPI;
        window.nebulaAPI = new Proxy(real, { get: (o, k) => (k === 'mergedList' ? async () => ({ ok: true, data: [{ id: 'x', name: { bad: 1 }, covers: [], sources: [], trackCount: 3 }] }) : o[k]) });
      },
    }),
    test('恢复出来的歌单读不了：显示兜底页，窗口按钮能用；重新载入又出错时可以清空歌单，清空后正常打开', async (page) => {
      const screen = page.locator('.error-screen');
      await screen.waitFor({ timeout: 6000 });
      assert.match(await screen.innerText(), /界面出了点问题/);
      assert.equal(await page.getByRole('button', { name: '清空当前歌单再打开' }).count(), 0, '第一次出错不提清空');
      await page.locator('.wb-close').click();
      assert.equal(await page.evaluate(() => window.__closed), 1, '关闭按钮能用');
      await page.getByRole('button', { name: '重新载入' }).click();
      const clear = page.getByRole('button', { name: '清空当前歌单再打开' });
      await clear.waitFor({ timeout: 6000 });
      await clear.click();
      await page.getByTestId('empty-nebula').waitFor({ timeout: 6000 });
      assert.equal(await screen.count(), 0);
    }, {
      ready: false,
      patch: () => {
        const real = window.nebulaAPI;
        window.nebulaAPI = new Proxy(real, { get: (o, k) => (k === 'nativeShell' ? true : k === 'platform' ? 'win32' : k === 'windowClose' ? () => { window.__closed = 1; } : o[k]) });
        const key = 'music-nebula.session', s = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (s?.tracks) { s.tracks[3].title = { bad: 1 }; localStorage.setItem(key, JSON.stringify(s)); }
      },
    }),
  ]);
  await finish('界面出错兜底回归');
})().catch((e) => { console.error(e); process.exit(1); });
