// 真实界面里的「先后顺序」回归：在已构建的页面上（先 pnpm build）用替身桌面接口，故意让先点的那个慢回来。
// 覆盖：连点两张封面、连点两个歌单，结果都要停在最后点的那个；连点「显示二维码」只取一次码，退出去或码过期后不再查询；换歌只记「放到哪」，重开接得上；玻璃折射不用位图；点下封面立刻有反应；悬停时缩放不冻住；前奏的大歌名不垫在封面后面；封面「错落」来回切。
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
  /** 汽水扫码登录的替身：__qrMs = 码多久才回来，__reply = 问「扫了没」时答什么。 */
  const qishuiLoginApi = () => {
    Object.assign(window, { __qrs: 0, __qrsDone: 0, __polls: 0, __qrMs: 300, __reply: { ok: false, message: '等待扫码' } });
    const api = window.nebulaAPI;
    const login = {
      loginPlatforms: async () => ({ ok: true, data: [{ platform: 'qishui', name: '汽水音乐', kind: 'qr', unavailableReason: null }] }),
      loginQrFor: async () => { window.__qrs++; await new Promise((r) => setTimeout(r, window.__qrMs)); window.__qrsDone++; return { ok: true, data: { unikey: 'k', payload: 'x', imageDataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=' } }; },
      loginPollFor: async () => { window.__polls++; return { ok: true, data: window.__reply }; },
    };
    window.nebulaAPI = new Proxy(api, { get: (o, k) => login[k] ?? o[k] });
  };
  const openQishuiLogin = async (page) => {
    await page.mouse.move(1597, 450);
    await page.locator('.sd-orb[aria-label="账号"]').click();
    await page.locator('.sd-panel.is-open').locator('button, [role=button]').filter({ hasText: '汽水音乐' }).first().click();
  };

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
    test('扫码登录连点「显示二维码」：只取一次码，之后只有一轮在查扫没扫', async (page) => {
      await openQishuiLogin(page);
      await page.locator('.sd-panel.is-open button', { hasText: '显示二维码' }).evaluate((b) => { b.click(); b.click(); b.click(); });
      await page.waitForSelector('.sd-panel.is-open .rp-qr');
      await page.waitForFunction(() => window.__polls > 0, null, { timeout: 5000 });
      await page.waitForTimeout(300);
      assert.deepEqual(await page.evaluate(() => [window.__qrs, window.__polls]), [1, 1]);
    }, { patch: qishuiLoginApi }),
    test('码还没回来就退回账号列表：晚到的码作废，不留下没人停得掉的查询', async (page) => {
      await openQishuiLogin(page);
      await page.evaluate(() => { window.__qrMs = 900; });
      await page.locator('.sd-panel.is-open button', { hasText: '显示二维码' }).click();
      await page.locator('.sd-panel.is-open .back').first().click();
      await page.waitForFunction(() => window.__qrs === 1 && window.__qrsDone === 1, null, { timeout: 3000 });
      await page.waitForTimeout(2600);
      assert.equal(await page.evaluate(() => window.__polls), 0);
    }, { patch: qishuiLoginApi }),
    test('二维码过期：说清楚、收起作废的码、不再查询，可以再点「显示二维码」', async (page) => {
      await openQishuiLogin(page);
      await page.evaluate(() => { window.__reply = { ok: false, final: true, message: '二维码已过期，请重新生成' }; });
      const show = page.locator('.sd-panel.is-open button', { hasText: '显示二维码' });
      await show.click();
      await page.waitForSelector('.sd-panel.is-open .rp-qr');
      await page.locator('.rp-flow-status', { hasText: '二维码已过期' }).waitFor({ timeout: 4000 });
      assert.equal(await page.locator('.rp-qr').count(), 0);
      await page.waitForTimeout(2600);
      assert.equal(await page.evaluate(() => window.__polls), 1, '过期后不再问');
      await show.click();
      await page.waitForSelector('.sd-panel.is-open .rp-qr');
    }, { patch: qishuiLoginApi }),
    test('玻璃折射的贴图是画出来的，不是位图（位图每帧重传，放着不动显存能涨到几个 GB），形状和规范 §3.6 的公式一致', async (page) => {
      const { hrefs, R, r, bezel, data } = await page.evaluate(async () => {
        const el = document.querySelector('.player-surface');
        const id = getComputedStyle(el).getPropertyValue('--glass-filter').match(/#([\w-]+)/)[1];
        const tl = document.querySelector(`#${id} feImage[result="t-tl"]`);
        const img = new Image();
        img.src = tl.getAttribute('href');
        await img.decode();
        const R = Number(tl.getAttribute('width'));
        const c = document.createElement('canvas');
        c.width = c.height = R;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, R, R);
        return {
          hrefs: [...document.querySelectorAll('filter[id^="nebula-glass"] feImage')].map((n) => (n.getAttribute('href') ?? '').slice(0, 18)).filter(Boolean),
          R, r: parseFloat(getComputedStyle(el).borderTopLeftRadius), bezel: Math.min(el.offsetHeight * 0.46, 30), data: [...ctx.getImageData(0, 0, R, R).data],
        };
      });
      assert.deepEqual([...new Set(hrefs)], ['data:image/svg+xml']);
      const f = (t) => (1 - (1 - t) ** 4) ** 0.25;
      const shift = (t0) => { const t = Math.max(t0, 0.002), lo = Math.max(0, t - 0.001), hi = Math.min(1, t + 0.001); const a = Math.min(Math.atan((f(hi) - f(lo)) / (hi - lo)), 1.3); return f(t) * Math.tan(a - Math.asin(Math.sin(a) / 1.5)); };
      const peak = Math.max(...Array.from({ length: 257 }, (_, i) => shift(i / 256)));
      let worst = 0;
      for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
        // 左上角：离圆心多远（圆角里）或离近的那条边多深，决定往里弯多少、朝哪弯
        const qx = r - x - 0.5, qy = r - y - 0.5, round = qx > 0 && qy > 0, d = Math.hypot(qx, qy);
        const depth = round ? r - d : r - Math.max(qx, qy);
        const m = depth > 0 ? (shift(Math.min(depth / bezel, 1)) / peak) * 127 : 0;
        const [nx, ny] = round ? [qx / d, qy / d] : qx > qy ? [1, 0] : [0, 1];
        if (!round && Math.abs(qx - qy) < 1.5) continue; // 两条边相接的 45° 线上，归哪边都行
        worst = Math.max(worst, Math.abs(data[(y * R + x) * 4] - (128 + nx * m)), Math.abs(data[(y * R + x) * 4 + 1] - (128 + ny * m)));
      }
      assert.ok(R > 10 && worst <= 12, `边长 ${R}，和公式最多差 ${worst.toFixed(1)}（满刻度 255）`);
    }),
    test('换歌只记「放到哪」，不重写整份歌单；重新打开还是这首，换歌单后又是整份', async (page) => {
      const saved = () => page.evaluate(() => ['music-nebula.session', 'music-nebula.session.spot'].map((k) => JSON.parse(localStorage.getItem(k))));
      await page.evaluate(() => { void window.__nebula.player.playSong(window.__nebula.songsData()[7]); });
      await page.waitForFunction(() => localStorage.getItem('music-nebula.session.spot'), null, { timeout: 3000 });
      const [whole, spot] = await saved();
      assert.deepEqual([whole.currentId, whole.tracks.length, spot], [0, 200, { currentId: 7 }]);
      await page.reload();
      await page.waitForFunction(() => window.__nebula?.total === 200 && window.__nebula.player.getState().song);
      assert.equal((await player(page)).id, 7);
      // 插播一首不在歌单里的：重开后还是它，存档里先前的「第 7 首」不能冒出来
      await page.evaluate(() => { window.__nebula.player.playTransient({ ...window.__nebula.songsData()[3], id: -5, sourceId: '外来', title: '外来的歌' }); });
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('music-nebula.session.spot')).currentTrack, null, { timeout: 3000 });
      await page.reload();
      await page.waitForFunction(() => window.__nebula?.total === 200 && window.__nebula.player.getState().song);
      assert.equal((await player(page)).title, '外来的歌');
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
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('music-nebula.session')).tracks.length), 12);
    }),
  ]);
  // 上面几条掐着时间，这条要反复重排整片星云，放在后面单独跑
  await test('封面错落（隐藏开关）：默认均匀，快捷键切过去谁也不压谁，点哪张哪张长大，切回来和原来一样', async (page) => {
    const read = () => page.evaluate(() => {
      const id = window.__nebula.player.getState().song?.id;
      const all = [...document.querySelectorAll('.stage-3d .music-card')].map((n) => {
        const r = n.querySelector('.cover').getBoundingClientRect();
        return { id: Number(n.getAttribute('data-song-id')), x: r.x, y: r.y, w: r.width, crisp: 'crisp' in n.dataset };
      }).filter((c) => c.x > -c.w && c.x < 1600 && c.y > -c.w && c.y < 900).sort((a, b) => a.id - b.id);
      let pressed = 0;
      all.forEach((a, i) => all.slice(i + 1).forEach((b) => {
        if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.w, b.y + b.w) - Math.max(a.y, b.y) > 1) pressed++;
      }));
      const widths = all.map((c) => c.w).sort((a, b) => a - b);
      return { all, pressed, mid: widths[widths.length >> 1], now: all.find((c) => c.id === id)?.w, spread: document.querySelector('.stage-3d').dataset.spread, saved: JSON.parse(localStorage.getItem('music-nebula.stage-space.v3')).spread };
    });
    const flip = async () => { await page.keyboard.press('Control+Shift+D'); await page.waitForTimeout(1300); };
    // 指针附近的封面会微微抬起，只在指针动的时候重算：每次量之前都把指针挪到同一处，等它停稳
    const settle = async () => { await page.mouse.move(690, 14); await page.mouse.move(700, 12); await page.waitForTimeout(900); };
    await settle();
    const before = await read();
    assert.equal(before.spread, 'even', '没动过开关就是均匀');
    await flip();
    const on = await read();
    assert.deepEqual([on.spread, on.saved], ['stagger', 'stagger']);
    assert.equal(on.pressed, 0, '错落时谁也不压谁');
    assert.ok(on.now > on.mid * 1.6, `正在放的那张是大的（${on.now} / ${on.mid}）`);
    assert.ok(on.all.some((c) => c.crisp), '停稳后重画清楚');
    const pick = (await cards(page)).find((c) => on.all.find((k) => k.id === c.id)?.w < on.mid * 1.2);
    await page.mouse.click(pick.x, pick.y);
    await page.mouse.move(700, 12, { steps: 4 });
    await page.waitForTimeout(1700);
    const next = await read();
    const grown = next.all.find((c) => c.id === pick.id);
    assert.ok(grown.w > next.mid * 1.5, `点的那张长大（${grown.w} / ${next.mid}）`);
    assert.equal(next.pressed, 0, '周围让开了');
    // 换回原来那首再切回均匀：镜头对着同一首歌，每张封面都在原来的地方、原来的大小
    await page.evaluate((id) => { void window.__nebula.player.playSong(window.__nebula.songsData()[id]); }, 0);
    await page.waitForTimeout(300);
    await flip();
    await settle();
    const after = await read();
    assert.deepEqual([after.spread, after.saved], ['even', 'even']);
    const flat = (r) => r.all.map((c) => [c.id, Math.round(c.x), Math.round(c.y), Math.round(c.w), c.crisp]);
    assert.deepEqual(flat(after), flat(before), '切回均匀，一张不差');
  });
  await finish('界面先后顺序回归');
})().catch((e) => { console.error(e); process.exit(1); });
