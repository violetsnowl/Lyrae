// 界面回归的公用底座：真 Chrome 打开已构建的页面（先 pnpm build），桌面接口用替身。
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { qaRequire, chrome } = require('./qa-env.cjs');
const { chromium } = qaRequire('playwright-core');
// 默认读 pnpm build 的产物；NEBULA_QA_WEB 可指向别处的产物目录
const PAGE = pathToFileURL(path.resolve(process.env.NEBULA_QA_WEB || path.resolve(__dirname, '../../lyrae-build/web'), 'index.html')).href;

/** 在页面脚本之前运行（重新载入也会再跑，歌单只放一次）：恢复一份 200 首的歌单，跳过门厅与引导；window.__delay 决定某首歌 / 某个歌单多久才回来。 */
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
  if (sessionStorage.getItem('qa-seeded')) return;
  sessionStorage.setItem('qa-seeded', '1');
  localStorage.setItem('music-nebula.session', JSON.stringify({ tracks: list('库', 200), currentId: 0, playlist: { platform: 'netease', id: 'qa', name: '测试歌单', cover: '' } }));
};

/** 打开浏览器并返回 test(名字, 步骤, { patch, ready, before })；patch 在替身接口之后运行，用来塞坏数据；ready=false 不等星云出现；before 在打开页面之前运行（装网络替身），返回值作为步骤的第二个参数。 */
async function openHarness() {
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files'] });
  let passed = 0;
  const failures = [];
  const test = async (name, run, { patch, ready = true, before } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    try {
      await ctx.addInitScript(setup);
      if (patch) await ctx.addInitScript(patch);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      const extra = await before?.(page);
      await page.goto(PAGE);
      if (ready) {
        await page.waitForFunction(() => window.__nebula?.total === 200 && window.__nebula.visible() >= 10);
        await page.waitForTimeout(600);
      }
      await run(page, extra);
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
  return { test, finish: async (label) => {
    await browser.close();
    console.log(`${label} ${passed}/${passed + failures.length}`);
    process.exit(failures.length ? 1 : 0);
  } };
}

module.exports = { openHarness };
