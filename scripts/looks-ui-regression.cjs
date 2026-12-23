// 候选画面（深空星云 / 薄玻璃，舞台实验室开关，默认关）的界面回归。看不中要撤掉时和 looks-regression.mjs 一起删。
const assert = require('node:assert/strict');
const { qaRequire } = require('./qa-env.cjs');
const { openHarness } = require('./ui-harness.cjs');
const { PNG } = qaRequire('pngjs');

const looks = (page) => page.evaluate(() => {
  const d = document.documentElement.dataset;
  return { deep: d.stageLook ?? null, glass: d.glassLook ?? null, mist: document.querySelectorAll('.space-mist').length };
});
/** 屏幕里看得见的每张卡片的位置和大小（屏幕外多挂几张少挂几张不算） */
const cards = (page) => page.evaluate(() => [...document.querySelectorAll('.music-card')].filter((c) => { const r = c.getBoundingClientRect(); return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; }).map((c) => ['--card-x', '--card-y', '--card-scale'].map((k) => (+c.style.getPropertyValue(k).replace('px', '')).toFixed(2)).join()).sort());
/** 屏幕上每两张封面最多压进去多少像素；标题被别的封面压住几个 */
const overlap = (page) => page.evaluate(() => {
  const box = (e) => e.getBoundingClientRect();
  const all = [...document.querySelectorAll('.music-card')].map((c) => ({ r: box(c.querySelector('.cover')), m: c.querySelector('.meta') }));
  const on = all.filter((c) => c.r.right > 0 && c.r.bottom > 0 && c.r.left < innerWidth && c.r.top < innerHeight);
  const cut = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  let most = 0;
  let covered = 0;
  on.forEach((a, i) => {
    on.forEach((b, j) => {
      if (i < j) most = Math.max(most, cut(a.r, b.r));
      if (i !== j && a.m && +getComputedStyle(a.m).opacity > 0.5) {
        const range = document.createRange();
        range.selectNodeContents(a.m);
        if (cut(range.getBoundingClientRect(), b.r) > 1) covered++;
      }
    });
  });
  return { n: on.length, most: +most.toFixed(1), covered };
});

(async () => {
  const { test, finish } = await openHarness();
  await Promise.all([
    test('默认都关；Ctrl+Shift+D 一起打开、再按一次回到原样', async (page) => {
      assert.deepEqual(await looks(page), { deep: null, glass: null, mist: 0 });
      const before = await cards(page);
      assert.ok(before.length > 20);
      await page.keyboard.press('Control+Shift+D');
      await page.waitForTimeout(1500);
      assert.deepEqual(await looks(page), { deep: 'deep', glass: 'thin', mist: 1 });
      assert.notDeepEqual(await cards(page), before);
      await page.keyboard.press('Control+Shift+D');
      await page.waitForTimeout(1500);
      assert.deepEqual(await looks(page), { deep: null, glass: null, mist: 0 });
      assert.deepEqual(await cards(page), before, '关掉以后每张卡片都在原来的地方');
    }),
    test('实验室面板里能单独开关，重新打开软件还记得', async (page) => {
      await page.keyboard.press('Control+Shift+M');
      await page.getByRole('button', { name: '薄玻璃（候选）' }).click();
      assert.deepEqual(await looks(page), { deep: null, glass: 'thin', mist: 0 });
      await page.getByRole('button', { name: '薄玻璃（候选）' }).click();
      await page.getByRole('button', { name: '深空星云（候选）' }).click();
      await page.waitForTimeout(300);
      assert.deepEqual(await looks(page), { deep: 'deep', glass: null, mist: 1 });
      await page.reload();
      await page.waitForFunction(() => window.__nebula?.total === 200 && window.__nebula.visible() >= 10);
      assert.deepEqual(await looks(page), { deep: 'deep', glass: null, mist: 1 });
    }),
    test('深空：封面谁也不压谁，正在放的长大以后也一样，标题不被压', async (page) => {
      await page.keyboard.press('Control+Shift+D');
      await page.waitForTimeout(1600);
      const idle = await overlap(page);
      assert.ok(idle.n > 20 && idle.most <= 1 && idle.covered === 0, JSON.stringify(idle));
      await page.evaluate(() => window.__nebula.player.playSong(window.__nebula.songsData()[7], window.__nebula.songsData()));
      await page.waitForTimeout(2600);
      const playing = await overlap(page);
      assert.ok(playing.most <= 1 && playing.covered === 0, JSON.stringify(playing));
      await page.mouse.move(800, 420);
      await page.waitForTimeout(600);
      // 悬停的那张要在最前面：邻居抬到它前面时，会盖住它的标题
      const lift = await page.evaluate(() => {
        const z = (e) => new DOMMatrix(getComputedStyle(e).transform).m43;
        const h = document.querySelector('.music-card.is-hovered');
        return h ? Math.max(...[...document.querySelectorAll('.music-card:not(.is-hovered)')].map(z)) - z(h) : null;
      });
      assert.ok(lift !== null && lift <= 0, `邻居抬到了悬停那张的前面 ${lift}`);
      // 扫过主角旁边的封面：谁也不能滑回没让开时的位置，标题的字一直是 13px
      await page.mouse.move(800, 24);
      await page.waitForTimeout(700);
      const near = await page.evaluate(() => [...document.querySelectorAll('.music-card')].map((c) => ({ id: c.dataset.songId, r: c.querySelector('.cover').getBoundingClientRect() })).filter(({ r }) => r.left > 60 && r.right < 1540 && r.top > 110 && r.bottom < 760).map(({ id, r }) => ({ id, x: r.x, y: r.y, cx: r.x + r.width / 2, cy: r.y + r.height / 2 })));
      assert.ok(near.length > 8, `能扫到的封面太少 ${near.length}`);
      let cap = 0;
      for (const c of near) {
        await page.mouse.move(c.cx, c.cy);
        await page.waitForTimeout(110);
        cap = Math.max(cap, await page.evaluate(() => { const h = document.querySelector('.music-card.is-hovered'); return h ? 13 * +h.style.getPropertyValue('--cap-k') * +h.style.getPropertyValue('--hover-s') : 0; }));
      }
      await page.mouse.move(800, 24);
      await page.waitForTimeout(700);
      const slid = await page.evaluate((was) => Math.max(...was.map((c) => { const r = document.querySelector(`.music-card[data-song-id="${c.id}"] .cover`)?.getBoundingClientRect(); return r ? Math.hypot(r.x - c.x, r.y - c.y) : 0; })), near);
      assert.ok(slid <= 1.5, `扫过之后封面挪了 ${slid.toFixed(1)}px`);
      assert.ok(cap > 12.8 && cap < 13.2, `悬停时标题的字变成了 ${cap.toFixed(1)}px`);
      for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 240);
      await page.waitForTimeout(1400);
      const far = await overlap(page);
      assert.ok(far.most <= 1, `缩小以后 ${JSON.stringify(far)}`);
    }),
    test('深空：版面、穿行各自的退场不被漫游的规则盖掉', async (page) => {
      await page.keyboard.press('Control+Shift+D');
      await page.waitForTimeout(400);
      // 直接摆成聆听到底的样子，看样式最后落在哪
      const at = (stageMode, style) => page.evaluate(([stageMode, style]) => {
        const root = document.documentElement;
        const app = document.querySelector('.app');
        const stage = document.querySelector('.stage-3d');
        if (stageMode) root.dataset.stageMode = stageMode;
        else delete root.dataset.stageMode;
        app.dataset.listenStyle = style;
        app.dataset.lk = '';
        stage.style.setProperty('--lk', '1');
        const intro = document.createElement('div');
        intro.className = 'lyrics-intro';
        intro.style.opacity = '0.5';
        intro.style.transition = 'none';
        app.append(intro);
        const s = getComputedStyle(stage);
        const out = { filter: s.filter, opacity: +s.opacity, intro: +getComputedStyle(intro).opacity };
        intro.remove();
        return out;
      }, [stageMode, style]);
      for (const style of ['sink', 'part', 'ebb']) {
        const travel = await at('travel', style);
        assert.deepEqual([travel.filter, travel.opacity, travel.intro], ['none', 0, 0], `穿行 ${style} ${JSON.stringify(travel)}`);
        const sheet = await at('page', style);
        assert.deepEqual([sheet.opacity, sheet.intro], [0, 0], `版面 ${style} ${JSON.stringify(sheet)}`);
      }
      const roam = await at(null, 'sink');
      assert.match(roam.filter, /brightness\(0\.32\)/, JSON.stringify(roam));
    }),
    test('薄玻璃：身后一整片白，面板和播放条仍然是暗的，打开着的那颗小球是亮的', async (page) => {
      await page.keyboard.press('Control+Shift+D');
      await page.waitForTimeout(900);
      await page.addStyleTag({ content: '.stage-3d{background:#fff !important}.stage-3d>*,.lyrics-layer{visibility:hidden !important}' });
      await page.mouse.move(700, 300);
      await page.mouse.move(3, 450);
      const orb = await page.waitForFunction(() => {
        const r = [...document.querySelectorAll('.sd-orb')].map((o) => o.getBoundingClientRect()).find((q) => q.x > 0 && q.x < 300);
        return r ? [r.x + r.width / 2, r.y + r.height / 2] : null;
      }, null, { timeout: 4000 });
      await page.waitForTimeout(300);
      await page.mouse.click(...(await orb.jsonValue()));
      await page.locator('.sd-panel.is-open').first().waitFor({ timeout: 4000 });
      await page.waitForTimeout(900);
      const spots = await page.evaluate(() => {
        const p = document.querySelector('.sd-panel.is-open').getBoundingClientRect();
        const b = document.querySelector('.bp-shell').getBoundingClientRect();
        return { panel: [p.right - 14, p.top + p.height * 0.6], bar: [b.left + b.width * 0.36, b.top + b.height / 2], open: [1500, 200] };
      });
      const img = PNG.sync.read(await page.screenshot({ type: 'png' }));
      const at = ([x, y]) => Math.max(...[0, 1, 2].map((c) => img.data[(Math.round(y) * img.width + Math.round(x)) * 4 + c]));
      const seen = Object.fromEntries(Object.entries(spots).map(([k, v]) => [k, at(v)]));
      assert.ok(seen.open > 240, `身后没有变白 ${JSON.stringify(seen)}`);
      // 曲线上限 .21 = 54，面板上另有一层很淡的高光；曲线没生效时这里会是两百多
      assert.ok(seen.panel < 84 && seen.bar < 72, JSON.stringify(seen));
      const lit = await page.evaluate(() => [...document.querySelectorAll('.sd-orb')].map((o) => [o.classList.contains('is-active'), getComputedStyle(o).backgroundColor]));
      assert.ok(lit.some(([on, bg]) => on && /0\.16\)$/.test(bg)) && lit.every(([on, bg]) => on || /, 0\)$/.test(bg)), JSON.stringify(lit));
    }),
  ]);
  await finish('候选画面界面回归');
})().catch((e) => { console.error(e); process.exit(1); });
