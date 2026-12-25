// 封面按用处取多大（lib/coverSize.ts，#481、#482）。离线：各平台的地址怎么换、歌曲进界面时带的是哪一档、旧存档、听音空间的大图，
// 还有每个真去取图的地方要的是不是该要的那一档。盯的是：卡片别用原图，算颜色和穿行别用卡片那么大的图，听音空间的大图不能跟着变小。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrae-cover-size-'));
const KEY = 'music-nebula.cover-tones.v1';
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.window = globalThis;
globalThis.addEventListener = globalThis.removeEventListener = () => {};

try {
  const out = path.join(temp, 'm.cjs');
  buildSync({
    stdin: {
      resolveDir: process.cwd(), loader: 'ts',
      contents: `
        export { coverAt } from './src/lib/coverSize';
        export { toFrontendTrack, toBackendTrack } from './src/lib/playlist/ipcClient';
        export { resolveBig, statedPx, verifiedCandidates } from './src/lib/listen/bigCover';
        export { ensureTones, toneOf } from './src/lib/space/tone';
        export { thumbOf } from './src/lib/space/thumbs';
        export { bigCover } from './src/components/travel/covers';
        export { CoverTextures } from './src/components/travel/coverTex';
        export { collectCollageCovers, mergeTrackLists } from './src/main/services/playlistMerge';
        export { coverCandidates } from './src/main/services/coverService';
        export { mapKugouTrack, mapKugouMobileTrack } from './src/main/adapters/mappers';
        export { mapKugouPlaylistTrack, mapKugouMyPlaylists } from './src/main/adapters/kugouAdapter';
        export { mapKugouCardRecommendation, mapKugouRecommendation } from './src/main/services/recommendationTracks';
        export { mapAppleTrack } from './src/main/adapters/applemusicAdapter';
      `,
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent', external: ['@lox-audioserver/node-librespot', 'kuromoji', 'qrcode', '@neteasecloudmusicapienhanced/*'],
  });
  const M = require(out);

  // —— 各平台的地址：[现在的, 最大的, 听音空间够用的, 卡片, 穿行, 小图]；- = 不动 ——
  const kg = (n) => `https://imge.kugou.com/stdmusic/${n}/20250101/a.jpg`;
  const head = (n) => `https://singerimg.kugou.com/uploadpic/softhead/${n}/20250101/a.jpg`;
  const pick = (n) => `https://imgessl.kugou.com/soft/collection/${n}/20250101/a.jpg`;
  const mine = (n) => `https://c1.kgimg.com/custom/${n}/20250101/a.jpg`;
  const qq = (n) => `https://y.gtimg.cn/music/photo_new/T002${n ? `R${n}x${n}` : ''}M000003dVEHO3ti13I.jpg`;
  const ne = (n) => `https://p2.music.126.net/ab==/109.jpg${n ? `?param=${n}y${n}` : ''}`;
  const qs = (n) => `https://p3-luna.douyinpic.com/img/tos-cn-v-2774c002/abc~c5_${n}x${n}.jpg`;
  const sp = (n) => `https://i.scdn.co/image/ab67616d0000${n}cd7ad13a4237afe67e349a65`;
  const kw = (n) => `http://img1.kuwo.cn/star/albumcover/${n}/s4s56/5/123.jpg`;
  const ap = (n) => `https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/2d/46/e0/x/25UM.rgb.jpg/${n}x${n}bb.jpg`;
  const yt = (n) => `https://i.ytimg.com/vi/dQw4w9WgXcQ/${n}.jpg`;
  const TABLE = [
    [kg('{size}'), kg(0), kg(1000), kg(600), kg(400), kg(100)],
    [kg(0), kg(0), kg(1000), kg(600), kg(400), kg(100)],
    [kg(600), kg(0), kg(1000), kg(600), kg(400), kg(100)],
    [head('{size}'), head(1000), head(1000), head(600), head(400), head(100)],
    [head(0), head(1000), head(1000), head(600), head(400), head(100)],
    [pick('{size}'), pick(0), pick(1000), pick(600), pick(400), pick(100)],
    [mine(0), mine(0), mine(1000), mine(600), mine(400), mine(100)],
    [qq(500), qq(0), qq(800), '-', qq(300), qq(90)],
    [qq(0), qq(0), qq(800), '-', qq(300), qq(90)],
    [ne(500), ne(0), ne(1000), '-', ne(200), ne(48)],
    [ne(0), ne(0), ne(1000), '-', ne(200), ne(48)],
    [qs(500), '-', '-', '-', qs(300), qs(100)],
    [sp('b273'), '-', '-', '-', sp('1e02'), sp('4851')],
    [kw(500), '-', '-', '-', kw(300), kw(120)],
    [ap(1000), ap(1000), ap(1000), ap(600), ap(300), ap(100)],
    [ap(600), ap(1000), ap(1000), ap(600), ap(300), ap(100)],
    ...['hqdefault.jpg', 'hqdefault.jpg?sqp=-oay&rs=AOn4', 'hq720.jpg', 'maxresdefault.jpg', 'mqdefault.jpg'].map((n) => [yt('').replace('.jpg', n), yt('maxresdefault'), yt('maxresdefault'), yt('mqdefault'), yt('mqdefault'), yt('mqdefault')]),
    ['https://i.ytimg.com/vi_webp/dQw4w9WgXcQ/hqdefault.webp', yt('maxresdefault'), yt('maxresdefault'), yt('mqdefault'), yt('mqdefault'), yt('mqdefault')],
    // 叠了字的网易云歌单封面、别家的歌单图、本地封面、没有封面、直接是日期目录的酷狗地址：一律不动
    ...['https://imge.kugou.com/stdmusic/20161111/20161111185509585816.jpg', `${ne(0)}?imageView=1&thumbnail=800y800&image=abc`, 'https://qpic.y.qq.com/music_cover/abc/300?n=1',
      'https://pickasso.spotifycdn.com/image/ab67c0de0000deef/dt/v1/img/x/en', 'https://i.scdn.co/image/ab6761610000e5ebcd7ad13a4237afe67e349a65',
      'https://yt3.googleusercontent.com/abc=s576', 'https://i9.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg?sqp=a&rs=b', 'https://i.ytimg.com/vi/dQw4w9WgXcQ/oar2.jpg?sqp=a',
      'localcover://c/0123.jpg', 'data:image/png;base64,AAAA', ''].map((u) => [u, '-', '-', '-', '-', '-']),
  ];
  for (const [url, ...want] of TABLE) {
    ['raw', 'big', 'card', 'mid', 'mini'].forEach((use, i) => {
      const got = M.coverAt(url, use);
      assert.equal(got, want[i] === '-' ? url : want[i], `${use} ${url}`);
      assert.equal(M.coverAt(got, use), got, `再换一次不该变：${use} ${url}`);
    });
  }

  // —— 放得大的地方：只有 YouTube 另有一张更清楚的，别家就是 cover 那张 ——
  for (const [url] of TABLE) {
    const card = M.coverAt(url, 'card');
    assert.equal(M.coverAt(card, 'large'), card === yt('mqdefault') ? yt('maxresdefault') : card);
  }

  // —— 后台给出来的歌：直接就是卡片那一档，歌单封面再小一档 ——
  assert.equal(M.mapKugouTrack({ FileHash: 'h', SongName: 's', Image: kg('{size}').replace('https', 'http') }).cover, kg(600));
  assert.equal(M.mapKugouMobileTrack({ hash: 'h', songname: 's', imgurl: head('{size}') }).cover, head(600));
  assert.equal(M.mapKugouPlaylistTrack({ hash: 'h', name: '歌手 - 歌', cover: kg('{size}') }).cover, kg(600));
  assert.equal(M.mapKugouRecommendation({ hash: 'h', filename: '歌手 - 歌', sizable_cover: kg('{size}') }).cover, kg(600));
  assert.equal(M.mapKugouCardRecommendation({ hash: 'h', name: '歌手 - 歌', image: kg('{size}') }).cover, kg(600));
  assert.equal(M.mapKugouTrack({ FileHash: 'h', SongName: 's' }).cover, '', '没有封面的还是空');
  assert.equal(M.mapKugouMyPlaylists([{ specialid: 1, pic: mine('{size}') }])[0].cover, mine(400));
  assert.equal(M.mapAppleTrack({ id: '1', attributes: { name: 's', artwork: { url: ap(0).replace('0x0bb.jpg', '{w}x{h}bb.{f}') } } }).cover, ap(600));

  // —— 旧歌单、合并歌单里存着的旧地址，进界面时换掉 ——
  const back = (platform, cover) => ({ id: `${platform}:1`, sourceId: '1', platform, title: 's', artist: 'a', album: '', duration: 1, originalUrl: '', fallbackUrl: '', cover });
  assert.equal(M.toFrontendTrack(back('kugou', kg(0)), 0).cover, kg(600));
  assert.equal(M.toFrontendTrack(back('kugou', kg(400)), 0).cover, kg(600));
  assert.equal(M.toFrontendTrack(back('applemusic', ap(1000)), 0).cover, ap(600));
  for (const [p, u] of [['qq', qq(500)], ['netease', ne(500)], ['qishui', qs(500)], ['spotify', sp('b273')], ['kuwo', kw(500)]]) assert.equal(M.toFrontendTrack(back(p, u), 0).cover, u, `${p} 的卡片封面不该动`);
  assert.equal(M.toFrontendTrack(back('local', 'data:image/png;base64,AAAA'), 0).cover, '');

  // —— 听音空间：大图还是从最大的问起，界面里那张变小了也不受影响。歌是哪家的不要紧：合并歌单里 QQ 的歌会借酷狗、Apple 的封面 ——
  const ask = (platform, cover) => M.coverCandidates(M.toBackendTrack(M.toFrontendTrack(back(platform, cover), 0)));
  for (const p of ['kugou', 'qq', 'netease']) {
    assert.deepEqual(ask(p, kg(0)), [kg(0), kg(1000), kg(600)], `${p} 的歌用酷狗封面`);
    assert.deepEqual(ask(p, ap(1000)), [ap(1000), ap(600)], `${p} 的歌用 Apple 封面`);
  }
  assert.deepEqual(ask('kugou', head(0)), [head(1000), head(600)]);
  assert.deepEqual(ask('qq', qq(500)), [qq(0), qq(800), qq(500)]);
  assert.deepEqual(ask('netease', yt('hqdefault')), [yt('maxresdefault'), yt('mqdefault')], 'YouTube：没有高清版的退到没有黑边的小图');
  assert.deepEqual(ask('spotify', ne(500)), [ne(0), ne(1000), ne(500)]);
  assert.deepEqual(ask('netease', qs(500)), [qs(500).replace('~c5_500x500.jpg', '~tplv-obj.image'), qs(500)]);
  assert.deepEqual(ask('qishui', qs(500).replace('douyinpic', 'byteimg'))[0], qs(500).replace('douyinpic', 'byteimg').replace('~c5_500x500.jpg', '~tplv-obj.image'));
  assert.deepEqual(ask('qq', kw(500)), [kw(500)], '酷我的图床没有对得上的 https 证书，谁借都保持 http');
  const raw = (url) => ({ url, width: 2048, height: 2048, verified: true });
  assert.deepEqual(M.verifiedCandidates(raw(kg(0)), kg(600), 855), [kg(1000), kg(0)], '酷狗两千像素的原图，先用缩好的 1000');
  assert.deepEqual(M.verifiedCandidates(raw(kg(0)), kg(600), 1200), [kg(0)], '1000 不够就直接用原图');
  assert.deepEqual(M.verifiedCandidates(raw(qq(0)), qq(500), 855), [qq(800), qq(0)]);
  assert.deepEqual(M.verifiedCandidates(raw(qq(0)), qq(500), 900), [qq(0)]);
  assert.deepEqual(M.verifiedCandidates({ ...raw(ne(0)), width: 950, height: 950 }, ne(500), 620), [ne(700), ne(0)]);
  assert.deepEqual(M.verifiedCandidates(raw(ne(0)), ne(500), 855), [ne(900), ne(0)]);
  for (const [big, small] of [['~tplv-obj.image', qs(500)], ['big', sp('b273')], ['big', kw(500)]]) assert.deepEqual(M.verifiedCandidates(raw(big), small, 855), [big], '没有中间档的直接用原图，不能退成小图');
  assert.deepEqual([kg(600), kg(0), ap(600), qq(500), qq(0), ne(500), ne(0), sp('b273'), 'https://imge.kugou.com/stdmusic/20161111/1.jpg'].map(M.statedPx), [600, 0, 600, 500, 0, 500, 0, 0, 0]);

  // 最后选哪张：info = 主进程读到的原图（null = 没读出），broken = 打不开的
  const choose = async (cover, need, info, broken = []) => {
    let asked = 0;
    globalThis.nebulaAPI = { importPlaylist() {}, coverInfo: async () => (asked++, info ? { ok: true, data: info } : { ok: false }) };
    globalThis.Image = class { set src(u) { this.url = u; } naturalWidth = 1; decode() { return broken.includes(this.url) ? Promise.reject(new Error('打不开')) : Promise.resolve(); } };
    const url = await M.resolveBig(M.toFrontendTrack(back('kugou', cover), 0), need);
    return asked ? url : `没问：${url}`;
  };
  assert.equal(await choose(kg(0), 570, raw(kg(0))), `没问：${kg(600)}`, '600 够用就不问、不换');
  assert.equal(await choose(kg(0), 605, raw(kg(0))), kg(1000));
  assert.equal(await choose(kg(0), 605, raw(kg(0)), [kg(1000)]), kg(0), '缩好的打不开就用原图');
  assert.equal(await choose(kg(0), 605, { ...raw(kg(0)), width: 480, height: 480 }), kg(600), '原图还没有小图大');
  assert.equal(await choose(kg(0), 605, null), kg(1000), '没读出来就猜 1000');
  assert.equal(await choose(qq(500), 1200, null), qq(0), '1000 不够就猜原图');
  assert.equal(await choose(qq(500), 1200, null, [qq(0)]), qq(800), '原图打不开还有 800');
  // 没有高清版的，YouTube 回一张 120×90 的灰图，解码不会失败
  globalThis.Image = class { set src(u) { this.url = u; } get naturalWidth() { return this.url.includes('maxres') ? 120 : 320; } naturalHeight = 90; decode() { return Promise.resolve(); } };
  assert.equal(await M.resolveBig(M.toFrontendTrack(back('ytmusic', yt('hqdefault')), 0), 570), yt('mqdefault'), '灰图不能当大封面');
  assert.equal(await choose(qq(500), 1200, null, [qq(0), qq(800), qq(500)]), '', '什么都打不开：不当成结果');
  delete globalThis.nebulaAPI;

  // —— 合并歌单的四宫格：同一张图尺寸不同也只算一张 ——
  assert.deepEqual(M.collectCollageCovers([{ cover: kg(600), coverInfo: { url: kg(0) } }, { cover: qq(500) }], [{ cover: kg(400) }]), [kg(600), qq(500)]);

  // —— 以前算好的颜色：换了地址照样认得，不重取 ——
  store.set(KEY, JSON.stringify({ [kg(0)]: [0.5, 0.1, 0], [ap(1000)]: [0.6, 0, 0.1], [qq(500)]: [0.4, 0, 0], [kg(0).replace('a.jpg', 'gone.jpg')]: 0 }));
  let fetched = 0;
  globalThis.Image = class { set src(_) { fetched++; } };
  M.ensureTones([kg(600), ap(600), qq(500)]);
  assert.deepEqual([M.toneOf(kg(600)), M.toneOf(ap(600)), M.toneOf(qq(500))], [[0.5, 0.1, 0], [0.6, 0, 0.1], [0.4, 0, 0]]);
  assert.equal(fetched, 0, '算过的不该重取');
  assert.equal(M.toneOf(kg(600).replace('a.jpg', 'gone.jpg')), null);

  // —— YouTube 以前的颜色混进了黑边：不接着用，重取一次；已经是新图算的留着 ——
  const other = yt('mqdefault').replace('dQw', 'new');
  store.set(KEY, JSON.stringify({ [yt('hqdefault')]: [0.2, 0, 0], [other]: [0.7, 0, 0] }));
  delete require.cache[out];
  const N = require(out);
  assert.equal(N.toneOf(yt('mqdefault')), null);
  assert.deepEqual(N.toneOf(other), [0.7, 0, 0]);

  // —— 横的封面居中裁成方形，不压扁：取色、小封面 ——
  const drawn = [];
  globalThis.document = { createElement: () => ({ getContext: () => ({
    clearRect() {}, beginPath() {}, roundRect() {}, clip() {}, drawImage: (_, ...a) => drawn.push(a), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(200) }),
  }) }) };
  globalThis.Image = class { naturalWidth = 320; naturalHeight = 180; set src(_) { setTimeout(() => this.onload()); } };
  N.ensureTones([yt('mqdefault')]);
  N.thumbOf(yt('mqdefault'), 20);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(drawn, [[70, 0, 180, 180, 0, 0, 24, 24], [70, 0, 180, 180, 0, 0, 72, 72], [0, 0, 36, 36], [0, 0, 18, 18]]);

  // —— 真去取图的地方，要的是不是该要的那一档 ——
  const net = [];
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  globalThis.Image = class { complete = true; set src(u) { net.push(u); setTimeout(() => this.onload?.()); } };
  globalThis.fetch = async (u) => { net.push(u); throw new Error('假图床'); };
  const look = [kg(600), ap(600), qs(500), sp('b273'), kw(500), qq(500), ne(500), yt('mqdefault')].map((u) => u.replace(/a\.jpg|25UM|abc|cd7a|123|003d|109|dQw/, (s) => s.replace(/^./, '7')));
  const mini = look.map((u) => M.coverAt(u, 'mini'));
  // 穿行里 YouTube 用高清版，歌单栏还是小的
  const near = look.map((u) => M.coverAt(M.coverAt(u, 'mid'), 'large'));
  assert.equal(near[7], yt('maxresdefault').replace('dQw', '7Qw'));
  const gl = new Proxy({}, { get: (_, k) => (/^[A-Z_0-9]+$/.test(String(k)) ? 1 : () => ({})) });
  const tex = new M.CoverTextures(gl);
  for (const [where, f, want] of [
    ['取代表色', (u) => M.ensureTones([u]), mini],
    ['星云小封面', (u) => M.thumbOf(u, 20), mini],
    ['穿行（初版）', (u) => M.bigCover(u, 1), near],
    ['穿行', (u) => { tex.layerOf(u, 1); tex.pump(1); }, near.flatMap((u, i) => (i === 7 ? [mini[i]] : [mini[i], u]))], // YouTube 连不上时只问一张，不拖累别家
  ]) {
    net.length = 0;
    for (const u of look) {
      f(u);
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.deepEqual(net, want, where);
  }
  tex.stop();

  // —— 穿行：大图取不到的封面（YouTube 没有高清版的、个别取不到的），被换下去以后还要能回来 ——
  const lost = new Set([yt('maxresdefault'), kg(400)]);
  globalThis.fetch = async (u) => net.push(u) && ({ ok: !lost.has(u), status: lost.has(u) ? 404 : 200, blob: async () => u });
  globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
  globalThis.Image = class { complete = true; set src(_) {} }; // 后台重试一直没有回音，不能靠它救回来
  const world = new M.CoverTextures(gl);
  let frame = 0;
  const draw = async (u) => {
    for (let i = 0; i < 40; i++) {
      frame += 3;
      if (world.layerOf(u, frame) >= 0) return true;
      await new Promise((r) => setImmediate(r));
      world.pump(frame);
    }
    return false;
  };
  for (const u of [yt('mqdefault'), kg(600)]) {
    assert.ok(await draw(u), `头一次就没画出来 ${u}`);
    for (let i = 0; i < 140; i++) assert.ok(await draw(ne(500).replace('/1', `/${i}-1`)));
    assert.ok(await draw(u), `换下去以后没有回来 ${u}`);
  }
  net.length = 0;
  const full = yt('mqdefault').replace('dQw', 'hd1');
  assert.ok(await draw(full));
  for (let i = 0; i < 5; i++) {
    world.layerOf(full, ++frame);
    world.pump(frame);
    await new Promise((r) => setImmediate(r));
  }
  assert.deepEqual(net, [full, full.replace('mqdefault', 'maxresdefault')], '小的到了再要高清版');
  world.stop();

  // —— 穿行初版：灰图不能画上去，要退回小的那张 ——
  net.length = 0;
  globalThis.document = { createElement: () => ({ getContext: () => ({ beginPath() {}, roundRect() {}, clip() {}, drawImage: (img) => net.push(img.naturalWidth) }) }) };
  globalThis.Image = class { set src(u) { net.push(u); [this.naturalWidth, this.naturalHeight] = u.includes('maxres') ? [120, 90] : [320, 180]; setTimeout(() => this.onload()); } };
  const old = yt('mqdefault').replace('dQw', 'old');
  M.bigCover(old, 1);
  for (let i = 0; i < 100 && net.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(net, [old.replace('mqdefault', 'maxresdefault'), old, 320]);
  // 视频被删掉的，小的也是灰图：退一次就算了，不能一直取
  net.length = 0;
  globalThis.Image = class { naturalWidth = 120; naturalHeight = 90; set src(u) { net.push(u); setTimeout(() => this.onload()); } };
  const gone = yt('mqdefault').replace('dQw', 'del');
  M.bigCover(gone, 1);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(net, [gone.replace('mqdefault', 'maxresdefault'), gone]);

  console.log('封面尺寸回归通过：各平台换档、后台映射、旧存档、听音空间大图、四宫格、旧颜色、各处取图、穿行里换下去的封面');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
