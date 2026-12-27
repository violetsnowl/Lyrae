// 真实界面里的「先后顺序」回归：在已构建的页面上（先 pnpm build）用替身桌面接口，故意让先点的那个慢回来。
// 覆盖：连点两张封面、连点两个歌单，结果都要停在最后点的那个；连点「显示二维码」只取一次码，退出去或码过期后不再查询；换歌只记「放到哪」，重开接得上；封面没取到会自己再试；歌单栏的小封面不取原图；YouTube 封面先出小的再换高清版；玻璃折射不用位图；点下封面立刻有反应；悬停时缩放不冻住；前奏的大歌名不垫在封面后面；封面「错落」来回切。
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

  /** 第 0 首（开着时正在放的那首）换成有封面的；背景用「雾中封面」，那里也有它。 */
  const coverPatch = () => {
    const s = JSON.parse(localStorage.getItem('music-nebula.session'));
    s.tracks[0].cover = 'https://cover.test/a.png';
    localStorage.setItem('music-nebula.session', JSON.stringify(s));
    localStorage.setItem('music-nebula.bg-cover-mode.v2', 'blend');
  };
  /** 图床的替身：down 时一律取不到。hits = 一共来要过几次；取色和星云小封面用的小图（带跨域头）另走一条队，不算，见 cover-lost-regression.mjs。 */
  const coverNet = async (page) => {
    const net = { down: true, hits: 0, failed: new Set() };
    /** 等到这张真的取过一次、没取到。 */
    net.lost = async (url) => {
      for (let i = 0; i < 400 && !net.failed.has(url); i++) await page.waitForTimeout(20);
      assert.ok(net.failed.has(url), `没人来取 ${url}`);
    };
    /** 等到一次隔了三秒以上的再试（前后隔 2、6、20 秒，也就是第二次），之后二十秒内不会再自动试。返回这次之前一共来要过几次。 */
    net.retried = async () => {
      const end = Date.now() + 30000;
      for (let seen = net.hits, since = Date.now(); Date.now() < end; await page.waitForTimeout(50)) {
        if (net.hits === seen) continue;
        if (Date.now() - since > 3000) return seen;
        seen = net.hits;
        since = Date.now();
      }
      throw new Error('三十秒里没有自动再试');
    };
    const png = Buffer.from((await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
      const x = c.getContext('2d');
      x.fillStyle = 'rgb(200 40 40)';
      x.fillRect(0, 0, 64, 64);
      return c.toDataURL();
    })).split(',')[1], 'base64');
    await page.route(/^https:\/\/(cover\.test|y\.gtimg\.cn)\//, (route) => {
      const small = route.request().resourceType() === 'image' && !!route.request().headers().origin;
      if (!small) net.hits++;
      if (!small && net.down) net.failed.add(route.request().url());
      return net.down ? route.abort() : route.fulfill({ body: png, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } });
    });
    return net;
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
    test('歌单栏的小封面不取原图，四宫格也不取', async (page) => {
      await page.mouse.move(700, 300);
      await page.mouse.move(1, 450);
      await page.waitForTimeout(400);
      await page.getByRole('navigation', { name: '左侧工具' }).getByRole('button', { name: '歌单', exact: true }).click({ timeout: 2000 });
      await page.locator('.sd-left .pl-row', { hasText: '慢歌单' }).first().waitFor({ timeout: 2000 });
      const urls = await page.evaluate(() => ['慢歌单', '快歌单'].map((name) => {
        const cv = [...document.querySelectorAll('.sd-left .pl-row')].find((r) => r.textContent.includes(name)).querySelector('.cv');
        return [cv, ...cv.children].map((n) => /url\("(.*)"\)/.exec(getComputedStyle(n).backgroundImage)?.[1]).filter(Boolean);
      }));
      const kg = 'https://imge.kugou.com/stdmusic/400/20250101/a.jpg', ne = 'https://p1.music.126.net/x==/1.jpg?param=200y200';
      assert.deepEqual(urls, [[ne], [kg, ne, kg, ne]]);
    }, { patch: () => {
      const api = window.nebulaAPI;
      const kg = 'https://imge.kugou.com/stdmusic/0/20250101/a.jpg', ne = 'https://p1.music.126.net/x==/1.jpg';
      window.nebulaAPI = new Proxy(api, { get: (o, k) => (k !== 'mergedList' ? o[k] : async () => {
        const { data } = await o.mergedList();
        return { ok: true, data: data.map((m) => ({ ...m, covers: m.name === '慢歌单' ? [ne] : [kg, ne] })) };
      }) });
    }, before: (page) => page.route(/kugou\.com|126\.net/, (route) => route.abort()) }),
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
    test('听音空间切歌慢取词与后台逐字热更新：is-arrive 不抹掉 lw、单词独行照常扫字、升级通知原地切逐字', async (page) => {
      const readSweep = () => page.evaluate(() => {
        const root = document.querySelector('.ls-lyrics.lc-root');
        const cur = root?.querySelector('.ly-line.is-cur');
        const painted = [...(cur?.querySelectorAll('.u.has-ch .ch, .u:not(.has-ch)') ?? [])];
        const first = painted[0] ? getComputedStyle(painted[0]) : null;
        return {
          hasLw: !!root?.classList.contains('lw'),
          arriving: !!root?.classList.contains('is-arrive'),
          loading: !!document.querySelector('.ls-loading'),
          whole: !!cur?.querySelector('.ly-whole'),
          grad: !!cur?.classList.contains('is-grad'),
          unitCount: cur?.querySelectorAll('.u').length ?? 0,
          paintedCount: painted.length,
          clip: first ? (first.backgroundClip || first.webkitBackgroundClip) : '',
          color: first?.color ?? '',
          bgImg: first?.backgroundImage ?? '',
          text: cur?.textContent?.trim() ?? '',
        };
      });
      const assertActiveSweep = (s, label) => {
        assert.equal(s.hasLw, true, `${label}：.lc-root 必须保留 lw`);
        assert.equal(s.whole, false, `${label}：不能退化成整句`);
        assert.equal(s.grad, true, `${label}：当前句必须启用逐字渐变`);
        assert.ok(s.unitCount >= 1 && s.paintedCount >= 1, `${label}：必须渲染逐字节点`);
        assert.equal(s.clip, 'text', `${label}：必须命中 .lw 逐字裁剪（实测 ${JSON.stringify(s)}）`);
        assert.equal(s.color, 'rgba(0, 0, 0, 0)', `${label}：文字自身透明以便透出扫光渐变`);
        assert.notEqual(s.bgImg, 'none', `${label}：必须带有扫光渐变背景`);
      };
      const playAndSeek = async (idx, sec) => {
        await page.evaluate(([i, t]) => {
          const p = window.__nebula.player;
          void p.playSong(window.__nebula.songsData()[i]);
          window.__targetSeek = t;
        }, [idx, sec]);
        await page.waitForFunction((i) => {
          const s = window.__nebula.player.getState();
          return s.song?.id === i && s.playing;
        }, idx, { timeout: 4000 });
        await page.evaluate((t) => { window.__nebula.player.seek(t); }, sec);
      };

      // 打开听音空间，第 0 首立即返回逐字，作为基线
      await page.locator('.bp-cover').click();
      await page.waitForSelector('.ls-root.is-shown');
      await playAndSeek(0, 1.5);
      await page.waitForFunction(() => document.querySelectorAll('.ls-lyrics .ly-line.is-cur .u').length >= 2, null, { timeout: 4000 });
      assertActiveSweep(await readSweep(), '首曲基线');

      // 1) 切到第 1 首：手动闸门卡住取词，确保 100% 走过 .ls-loading.is-on → .is-arrive 切换 className
      await page.evaluate(() => {
        window.__sawArrive = false;
        const root = document.querySelector('.ls-lyrics.lc-root');
        const obs = new MutationObserver(() => {
          if (root?.classList.contains('is-arrive')) window.__sawArrive = true;
        });
        if (root) obs.observe(root, { attributes: true, attributeFilter: ['class'] });
        window.__arriveObs = obs;
      });
      await playAndSeek(1, 1.5);
      await page.waitForSelector('.ls-loading.is-on', { timeout: 3000 });
      await page.evaluate(() => { window.__releaseSong1?.(); });
      await page.waitForFunction(() => document.querySelector('.ls-lyrics .ly-line')?.textContent?.includes('Tonight'), null, { timeout: 4000 });
      assert.equal(await page.evaluate(() => { window.__arriveObs?.disconnect(); return window.__sawArrive; }), true, '慢取词到达必须确实触发过 .is-arrive 类名切换');
      await page.evaluate(() => { window.__nebula.player.seek(1.2); });
      await page.waitForTimeout(80);
      // 动画途中与动画结束后，.lw 都必须保留；英文单词独行「Tonight」按逐字渲染（长音拆字母）
      assertActiveSweep(await readSweep(), '慢取词刚到达（英文单词独行）');
      await page.waitForFunction(() => !document.querySelector('.ls-lyrics.is-arrive'), null, { timeout: 2500 });
      await page.evaluate(() => { window.__nebula.player.seek(5.5); });
      await page.waitForFunction(() => document.querySelector('.ls-lyrics .ly-line.is-cur')?.textContent?.includes('星光'), null, { timeout: 2500 });
      await page.waitForTimeout(80);
      assertActiveSweep(await readSweep(), 'is-arrive 结束后的多字句');

      // 2) 切到第 2 首：先给纯行级，再推送 onLyricUpdated 热更新为逐字
      await playAndSeek(2, 1.5);
      await page.waitForFunction(() => document.querySelector('.ls-lyrics .ly-line.is-cur .ly-whole')?.textContent?.includes('热更新测试'), null, { timeout: 4000 });
      // 别的歌的通知必须忽略
      await page.evaluate(() => { window.__emitLyricUpdated?.({ platform: 'netease', sourceId: '库999' }); });
      await page.waitForTimeout(120);
      assert.equal((await readSweep()).whole, true, '其他曲目的升级通知不得误触发');
      assert.equal(await page.evaluate(() => window.__lyricHits['库2']), 1);
      // 监听 .ls-loading.is-on，热更新期间不得清屏闪加载点
      await page.evaluate(() => {
        window.__sawLoadingOnHot = false;
        const el = document.querySelector('.ls-loading');
        const obs = new MutationObserver(() => {
          if (document.querySelector('.ls-loading.is-on')) window.__sawLoadingOnHot = true;
        });
        if (el) obs.observe(el, { attributes: true, attributeFilter: ['class'] });
        window.__hotObs = obs;
        window.__emitLyricUpdated?.({ platform: 'netease', sourceId: '库2' });
      });
      await page.waitForFunction(() => document.querySelectorAll('.ls-lyrics .ly-line.is-cur .u').length >= 2, null, { timeout: 4000 });
      await page.waitForTimeout(80);
      const hot = await readSweep();
      assertActiveSweep(hot, 'onLyricUpdated 原地热更新');
      assert.equal(await page.evaluate(() => { window.__hotObs?.disconnect(); return window.__sawLoadingOnHot; }), false, '热更新不闪加载点');
    }, { patch: () => {
      const mkWord = (start, parts) => {
        let t = start;
        const body = parts.map(([w, d]) => { const seg = `(${t},${d},0)${w}`; t += d; return seg; }).join('');
        return `[${start},${t - start}]${body}`;
      };
      const song0 = {
        lines: [{ timeMs: 0, text: '第一首星河' }, { timeMs: 4000, text: '逐字流动正常' }],
        yrc: [
          mkWord(0, [['第', 600], ['一', 600], ['首', 600], ['星', 900], ['河', 900]]),
          mkWord(4000, [['逐', 600], ['字', 600], ['流', 600], ['动', 600], ['正', 600], ['常', 600]]),
        ].join('\n'),
      };
      const song1 = {
        lines: [{ timeMs: 0, text: 'Tonight' }, { timeMs: 4000, text: '星光慢慢亮起' }],
        yrc: [
          mkWord(0, [['Tonight', 3000]]),
          mkWord(4000, [['星', 500], ['光', 500], ['慢', 600], ['慢', 600], ['亮', 700], ['起', 700]]),
        ].join('\n'),
      };
      const song2Plain = {
        lines: [{ timeMs: 0, text: '热更新测试首句' }, { timeMs: 4000, text: '第二句等待逐字' }],
      };
      const song2Word = {
        ...song2Plain,
        yrc: [
          mkWord(0, [['热', 500], ['更', 500], ['新', 500], ['测', 500], ['试', 500], ['首', 500], ['句', 500]]),
          mkWord(4000, [['第', 500], ['二', 500], ['句', 500], ['等', 500], ['待', 500], ['逐', 500], ['字', 500]]),
        ].join('\n'),
      };
      window.__lyricHits = {};
      const listeners = new Set();
      window.__emitLyricUpdated = (info) => listeners.forEach((fn) => fn(info));
      window.nebulaAPI.onLyricUpdated = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };
      window.nebulaAPI.fetchLyric = async (t) => {
        window.__lyricHits[t.sourceId] = (window.__lyricHits[t.sourceId] ?? 0) + 1;
        if (t.sourceId === '库0') return { ok: true, data: song0 };
        if (t.sourceId === '库1') {
          return new Promise((resolve) => {
            window.__releaseSong1 = () => resolve({ ok: true, data: song1 });
          });
        }
        if (t.sourceId === '库2') {
          return { ok: true, data: window.__lyricHits['库2'] === 1 ? song2Plain : song2Word };
        }
        return { ok: false, error: 'not-found' };
      };
    } }),
  ]);

  // 封面这几条另起一批：页面一起开得太多，机器太忙，别的检查会等超时
  await Promise.all([
    test('封面头一次没取到：先显示占位，过一会儿自己补上，播放条、卡片、听音空间、背景颜色、雾中封面一起回来，每次只重取一份', async (page, net) => {
      await page.waitForSelector('.music-card.is-current .vinyl');
      const look = () => page.evaluate(() => ({
        bar: document.querySelector('.bp-cover img')?.naturalWidth ?? 0,
        barBg: getComputedStyle(document.querySelector('.bp-cover')).backgroundImage,
        card: document.querySelector('.music-card.is-current .cover-img')?.naturalWidth ?? 0,
        hero: document.querySelector('.ls-hero')?.style.backgroundImage ?? '',
        ghost: document.querySelector('.env-ghost .ghost-far')?.naturalWidth ?? 0,
        acc: document.documentElement.style.getPropertyValue('--cover-acc'),
      }));
      await page.locator('.bp-cover').click();
      await page.waitForSelector('.ls-hero');
      const before = await net.retried();
      await page.waitForTimeout(800);
      assert.equal(net.hits, before + 1, '几处都在等同一张，一次只重取一份');
      const gone = await look();
      assert.deepEqual([gone.bar, gone.card, gone.ghost], [0, 0, 0]);
      for (const bg of [gone.barBg, gone.hero]) assert.match(bg, /^linear-gradient/, `没取到时显示占位渐变（${JSON.stringify(gone)}）`);
      net.down = false;
      await page.waitForFunction((acc) => document.querySelector('.bp-cover img')?.naturalWidth > 0
        && document.querySelector('.music-card.is-current .cover-img')?.naturalWidth > 0
        && document.querySelector('.env-ghost .ghost-far')?.naturalWidth > 0
        && /cover\.test/.test(document.querySelector('.ls-hero')?.style.backgroundImage)
        && document.documentElement.style.getPropertyValue('--cover-acc') !== acc, gone.acc, { timeout: 26000 });
    }, { patch: coverPatch, before: coverNet }),
    test('封面没取到：网络恢复马上重取；切走再切回来也马上重取，还挂着的那张卡片跟着一起回来', async (page, net) => {
      // 刚自动再试过一次，下一次要等二十秒：这之后马上回来的，不是靠自动再试
      const shown = () => page.waitForFunction(() => document.querySelector('.bp-cover img')?.naturalWidth > 0
        && document.querySelector('.music-card[data-song-id="0"] .cover-img')?.naturalWidth > 0, null, { timeout: 8000 });
      const lost = () => page.waitForSelector('.music-card[data-song-id="0"] .vinyl', { timeout: 8000 });
      const play = (i) => page.evaluate((n) => { void window.__nebula.player.playSong(window.__nebula.songsData()[n]); }, i);
      await lost();
      await net.retried();
      net.down = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await shown();
      net.down = true;
      await page.reload();
      await lost();
      const near = (await cards(page)).find((c) => c.id !== 0).id;
      await net.retried();
      await play(near);
      await page.waitForFunction((id) => window.__nebula.player.getState().song?.id === id, near);
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.music-card[data-song-id="0"] .vinyl').count(), 1, '切走后那张卡片还挂着、还空着');
      net.down = false;
      await play(0);
      await shown();
    }, { patch: coverPatch, before: coverNet }),
    test('YouTube 封面：先出小的再换高清版；没有高清版的灰图不露出来；断网恢复时不空一个洞', async (page, net) => {
      // 每一帧都看：灰图有没有进画面、占位撤掉以后空了多久
      await page.addInitScript(() => {
        window.__gray = window.__hole = 0;
        const empty = new Map();
        const look = () => {
          for (const c of document.querySelectorAll('.music-card')) {
            const img = c.querySelector('.cover-img');
            if (img?.naturalWidth === 120) window.__gray++;
            if (c.dataset.imgReady !== '1' || c.querySelector('.vinyl') || img?.naturalWidth) empty.delete(c);
            else {
              if (!empty.has(c)) empty.set(c, performance.now());
              window.__hole = Math.max(window.__hole, performance.now() - empty.get(c));
            }
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      const settle = async (when) => {
        await page.waitForFunction(() => {
          const l = [...document.querySelectorAll('.music-card')].map((c) => [c.dataset.songId, c.querySelector('.cover-img')?.naturalWidth]);
          return l.length > 3 && l.every(([id, w]) => w === (id === '0' ? 1280 : 320));
        }, null, { timeout: 15000 }).catch(() => assert.fail(`${when}：封面没有到位`));
        await page.waitForTimeout(net.wait + 200); // 灰图比小图晚到，等它回来再下结论
        const [gray, hole] = await page.evaluate(() => [window.__gray, window.__hole]);
        assert.equal(gray, 0, `${when}：灰图露出来了`);
        assert.ok(hole < net.wait / 2, `${when}：占位撤掉以后空了 ${Math.round(hole)} 毫秒`);
      };
      await page.reload();
      await settle('网络正常');
      assert.equal(await page.evaluate(() => document.querySelector('.bp-cover img').naturalWidth), 320, '播放条用小的就够');
      // 换上高清版以后又取不到了：回来时还是先出小的
      const back = await page.evaluate(() => new Promise((done) => {
        const cover = document.querySelector('.music-card[data-song-id="0"] .cover');
        new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => n.className === 'cover-img' && done(n.src)))).observe(cover, { childList: true });
        cover.querySelector('.cover-img').dispatchEvent(new Event('error'));
      }));
      assert.match(back, /mqdefault/, '回来时先出小的');
      await settle('取不到以后又回来');
      net.down = true;
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('.music-card .vinyl').length > 3);
      net.down = false;
      await settle('断网恢复');
      assert.deepEqual([...net.asked].filter((n) => !/^(mq|maxres)default$/.test(n)), [], '不再要带黑边的');
    }, { patch: () => {
      const s = JSON.parse(localStorage.getItem('music-nebula.session'));
      s.tracks.forEach((t, i) => Object.assign(t, { platform: 'ytmusic', cover: `https://i.ytimg.com/vi/${i ? `none${i}` : 'full'}/hqdefault.jpg?sqp=x` }));
      localStorage.setItem('music-nebula.session', JSON.stringify(s));
    }, before: async (page) => {
      const pics = await page.evaluate(() => Object.fromEntries([[1280, 720], [320, 180], [120, 90]].map(([width, height]) => {
        const c = Object.assign(document.createElement('canvas'), { width, height });
        c.getContext('2d').fillRect(0, 0, width, height);
        return [width, c.toDataURL().split(',')[1]];
      })));
      const net = { asked: new Set(), down: false, wait: 800 };
      await page.route(/^https:\/\/i\.ytimg\.com\//, async (route) => {
        const [, id, name] = /vi\/(\w+)\/(\w+)\.jpg/.exec(route.request().url());
        net.asked.add(name);
        if (net.down) return route.abort();
        const w = name !== 'maxresdefault' ? 320 : id === 'full' ? 1280 : 120;
        if (w !== 320) await new Promise((r) => setTimeout(r, net.wait));
        return route.fulfill({ status: w === 120 ? 404 : 200, body: Buffer.from(pics[w], 'base64'), contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
      });
      return net;
    } }),
    test('有一张封面取回来了，别的也马上跟着试，不各等各的钟', async (page, net) => {
      await page.waitForSelector('.music-card[data-song-id="0"] .vinyl');
      await net.retried(); // 第 0 首的下一次要等二十秒
      await page.evaluate(() => { void window.__nebula.player.playTransient({ ...window.__nebula.songsData()[3], id: -5, sourceId: '外来', title: '外来的歌', cover: 'https://cover.test/b.png' }); });
      await net.lost('https://cover.test/b.png');
      await page.waitForFunction(() => window.__nebula.player.getState().song?.id === -5 && !document.querySelector('.bp-cover img'));
      net.down = false;
      await page.waitForFunction(() => document.querySelector('.bp-cover img')?.naturalWidth > 0
        && document.querySelector('.music-card[data-song-id="0"] .cover-img')?.naturalWidth > 0, null, { timeout: 12000 });
    }, { patch: coverPatch, before: coverNet }),
    test('断网时听音空间退回小图，不当成最终结果：网好了再打开就换成清楚的大图', async (page, net) => {
      const hero = () => page.evaluate(() => document.querySelector('.ls-hero')?.style.backgroundImage ?? '');
      await page.reload();
      await page.waitForSelector('.music-card.is-current .vinyl');
      await page.locator('.bp-cover').click();
      await page.waitForSelector('.ls-hero');
      await net.retried();
      net.down = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForFunction(() => /R300x300/.test(document.querySelector('.ls-hero')?.style.backgroundImage), null, { timeout: 8000 });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.ls-hero', { state: 'detached' });
      await page.locator('.bp-cover').click();
      await page.waitForFunction(() => /R800x800/.test(document.querySelector('.ls-hero')?.style.backgroundImage), null, { timeout: 8000 }).catch(async () => assert.fail(`大图没换上（${await hero()}）`));
    }, { before: coverNet, patch: () => {
      const s = JSON.parse(localStorage.getItem('music-nebula.session'));
      Object.assign(s.tracks[0], { cover: 'https://y.gtimg.cn/music/photo_new/T002R300x300M000qa.jpg', platform: 'qq' });
      localStorage.setItem('music-nebula.session', JSON.stringify(s));
    } }),
    test('门厅「继续播放」的封面没取到，过一会儿自己补上', async (page, net) => {
      await page.waitForSelector('.foyer-resume');
      await page.waitForFunction(() => !document.querySelector('.foyer-resume img'));
      net.down = false;
      await page.waitForFunction(() => document.querySelector('.foyer-resume img')?.naturalWidth > 0, null, { timeout: 26000 });
    }, { ready: false, before: coverNet, patch: () => {
      const s = JSON.parse(localStorage.getItem('music-nebula.session'));
      s.tracks[0].cover = 'https://cover.test/a.png';
      localStorage.setItem('music-nebula.session', JSON.stringify(s));
      localStorage.setItem('music-nebula.stage-space.v3', JSON.stringify({ noFoyer: false }));
    } }),
  ]);
  // 上面几条掐着时间，这条要反复重排整片星云，放在后面单独跑
  await test('封面错落（外观正式设置）：默认均匀，搬出舞台实验室，切错落零重叠，小卡悬停与点播长大全程锁死字号，换一批大小与还原有效，切回均匀一张不差', async (page) => {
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
      const saved = JSON.parse(localStorage.getItem('music-nebula.stage-space.v3') || '{}');
      return { all, pressed, mid: widths[widths.length >> 1], now: all.find((c) => c.id === id)?.w, spread: document.querySelector('.stage-3d').dataset.spread, saved: saved.spread, seed: saved.spreadSeed ?? 0 };
    });
    const openLookSettings = async () => {
      await page.mouse.move(1597, 450);
      await page.locator('.sd-orb[aria-label="设置"]').click();
      await page.locator('.sd-panel.is-open .rp-tabs button', { hasText: '外观' }).click();
      await page.waitForTimeout(200);
    };
    const closeSettings = async () => {
      await page.keyboard.press('Escape');
      // 关面板后指针停在播放条空白处，不悬停任何星云卡片，也不触发边缘面板
      await page.mouse.move(500, 868);
      await page.waitForTimeout(300);
    };
    const pickSpread = async (label) => {
      await openLookSettings();
      await page.locator('.sd-panel.is-open [aria-label="封面怎么摆"] button', { hasText: label }).click();
      await closeSettings();
      await page.waitForTimeout(1100);
    };
    const readTitleVisual = (id) => page.evaluate((sid) => {
      const card = document.querySelector(`.stage-3d .music-card[data-song-id="${sid}"]`);
      if (!card) return null;
      const cover = card.querySelector('.cover').getBoundingClientRect();
      const meta = card.querySelector('.meta').getBoundingClientRect();
      const title = card.querySelector('.title').getBoundingClientRect();
      return { coverW: cover.width, metaW: meta.width, titleH: title.height };
    }, id);
    const allHitCards = (p) => p.evaluate(() => [...document.querySelectorAll('.stage-3d .music-card')].map((n) => {
      const r = n.querySelector('.cover').getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      return { id: Number(n.getAttribute('data-song-id')), x, y, w: r.width, hit: n.contains(document.elementFromPoint(x, y)) };
    }).filter((c) => c.hit && c.x > 250 && c.x < 1350 && c.y > 130 && c.y < 700));
    const settle = async () => { await page.mouse.move(495, 868); await page.mouse.move(500, 868); await page.waitForTimeout(900); };
    await settle();
    const before = await read();
    assert.equal(before.spread, 'even', '没动过开关就是均匀');

    // 确认已搬出舞台实验室，且 Ctrl+Shift+D 不再占用
    await page.keyboard.press('Control+Shift+M');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.space-lab [aria-label="封面怎么摆"]').count(), 0, '舞台实验室已移除封面怎么摆');
    await page.keyboard.press('Control+Shift+M');
    await page.keyboard.press('Control+Shift+D');
    await page.waitForTimeout(200);
    assert.equal((await read()).spread, 'even', 'Ctrl+Shift+D 不再切错落');

    // 1) 经「设置 › 外观」切到错落，验证零重叠、停稳高清、缩小后小卡 hover 与点击长大字号锁死
    await pickSpread('错落');
    const on = await read();
    assert.deepEqual([on.spread, on.saved], ['stagger', 'stagger']);
    assert.equal(on.pressed, 0, '错落时谁也不压谁');
    assert.ok(on.now > on.mid * 1.5, `正在放的那张是大的（${on.now} / ${on.mid}）`);
    assert.ok(on.all.some((c) => c.crisp), '停稳后重画清楚');

    // 缩远镜头后悬停一张小卡与一张大卡：两者文字渲染高度应几乎一致，绝不爆成 30px+ 巨字
    await page.evaluate(() => {
      const s = window.__nebula.space();
      window.__nebula.lookAt(s.center.x, s.center.y, 0.5);
    });
    await page.waitForTimeout(900);
    const zoomed = await read();
    const hits = await allHitCards(page);
    const smallHit = hits.find((c) => c.id > 0 && c.w < zoomed.mid * 1.15);
    const bigHit = hits.find((c) => c.w > zoomed.mid * 1.5);
    assert.ok(smallHit && bigHit, `缩放后画面里能同时找到可悬停的小卡和大卡（共 ${hits.length} 张可点，mid=${zoomed.mid?.toFixed(1)}）`);

    await page.mouse.move(bigHit.x, bigHit.y, { steps: 4 });
    await page.waitForTimeout(600);
    const bigMetrics = await readTitleVisual(bigHit.id);
    await page.mouse.move(smallHit.x, smallHit.y, { steps: 4 });
    await page.waitForTimeout(600);
    const smallMetrics = await readTitleVisual(smallHit.id);
    assert.ok(smallMetrics.titleH >= 13 && smallMetrics.titleH <= 24, `小卡悬停标题渲染高度应正常，实测 ${smallMetrics.titleH.toFixed(1)}px`);
    assert.ok(Math.abs(smallMetrics.titleH - bigMetrics.titleH) < 2.2, `小卡与大卡悬停字号应对齐（小 ${smallMetrics.titleH.toFixed(1)} / 大 ${bigMetrics.titleH.toFixed(1)}）`);
    assert.ok(Math.abs(smallMetrics.metaW - smallMetrics.coverW) < 4, `小卡悬停文字宽度应贴合当前封面宽（meta ${smallMetrics.metaW.toFixed(1)} / cover ${smallMetrics.coverW.toFixed(1)}）`);

    // 点击这张原本小的卡片播放，在 Spotlight 长大过程中逐帧采样：标题渲染高度应锁死不缩水、不剧烈波动
    await page.mouse.click(smallHit.x, smallHit.y);
    const samples = [];
    for (let i = 0; i < 14; i++) {
      await page.waitForTimeout(65);
      const m = await readTitleVisual(smallHit.id);
      if (m) samples.push(m.titleH);
    }
    const minH = Math.min(...samples);
    const maxH = Math.max(...samples);
    assert.ok(maxH - minH < 1.8, `点击放大过程中标题字号应锁死（波动 ${(maxH - minH).toFixed(2)}px: ${samples.map((v) => v.toFixed(1)).join(',')}）`);
    await page.mouse.move(500, 868, { steps: 4 });
    await page.waitForTimeout(1000);
    const next = await read();
    const grown = next.all.find((c) => c.id === smallHit.id);
    assert.ok(grown.w > next.mid * 1.5, `点的那张长大（${grown.w} / ${next.mid}）`);
    assert.equal(next.pressed, 0, '周围让开了');

    // 2) 在正式设置里点「换一批封面大小」与「还原默认」
    const widthsBeforeReroll = new Map(next.all.map((c) => [c.id, Math.round(c.w)]));
    await openLookSettings();
    await page.locator('.sd-panel.is-open .btn-row', { hasText: '换一批封面大小' }).click();
    await closeSettings();
    await page.waitForTimeout(1100);
    const rerolled = await read();
    assert.equal(rerolled.seed, 1, '换一批后 seed 递增');
    assert.equal(rerolled.pressed, 0, '换一批后依然零重叠');
    const changed = rerolled.all.filter((c) => widthsBeforeReroll.has(c.id) && Math.abs(c.w - widthsBeforeReroll.get(c.id)) > 12).length;
    assert.ok(changed >= 3, `换一批应切实改变封面大小分布（变了 ${changed} 张）`);

    await openLookSettings();
    await page.locator('.sd-panel.is-open .hint-inline button', { hasText: '还原默认' }).click();
    await closeSettings();
    await page.waitForTimeout(400);
    assert.equal((await read()).seed, 0, '还原默认后 seed 归 0');

    // 3) 换回原来那首再切回均匀：镜头对着同一首歌，每张封面都在原来的地方、原来的大小
    await page.evaluate((id) => { void window.__nebula.player.playSong(window.__nebula.songsData()[id]); }, 0);
    await page.waitForTimeout(300);
    await pickSpread('均匀');
    await settle();
    const after = await read();
    assert.deepEqual([after.spread, after.saved], ['even', 'even']);
    const flat = (r) => r.all.map((c) => [c.id, Math.round(c.x), Math.round(c.y), Math.round(c.w), c.crisp]);
    assert.deepEqual(flat(after), flat(before), '切回均匀，一张不差');
  }, {
    before: async (page) => {
      const net = await coverNet(page);
      net.down = false;
      return net;
    },
    patch: () => {
      const s = JSON.parse(localStorage.getItem('music-nebula.session'));
      const tones = {};
      s.tracks.forEach((t, i) => {
        t.cover = `https://cover.test/s${i}.png`;
        const h = (i * 2.39996) % (Math.PI * 2);
        const c = (i % 5 === 0) ? 0.015 : 0.06 + (i % 7) * 0.018;
        tones[t.cover] = [0.22 + ((i * 17) % 60) / 100, c * Math.cos(h), c * Math.sin(h)];
      });
      localStorage.setItem('music-nebula.session', JSON.stringify(s));
      localStorage.setItem('music-nebula.cover-tones.v1', JSON.stringify(tones));
    },
  });
  await finish('界面先后顺序回归');
})().catch((e) => { console.error(e); process.exit(1); });
