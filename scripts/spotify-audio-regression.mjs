// Spotify 本平台解密流回归：AES-128-CTR 偏移/Range 解密、AudioProxy 端到端、免费/旧授权/无原生降级与 SongResolver 联动、
// 拒发音频密钥（AesKey）与登录自检
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const api = require('../dist-main/index.cjs');

console.warn = () => {};
console.info = () => {};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-spotify-audio-'));
let n = 0;
const test = (name, fn) =>
  Promise.resolve(fn()).then(() => {
    n++;
    console.log('通过 ' + name);
  });

/** 用标准 Spotify AES-128-CTR 加密一段「167 字节 Spotify 头 + OggS 明文」构造离线加密音频样本。 */
function buildEncryptedOgg(payloadLen = 4096) {
  const keyHex = randomBytes(16).toString('hex');
  const header = Buffer.alloc(api.SPOTIFY_OGG_DEFAULT_HEADER_BYTES, 0x53);
  const plainOgg = Buffer.concat([Buffer.from('OggS\x00\x02\x00\x00', 'latin1'), randomBytes(payloadLen - 8)]);
  const fullPlain = Buffer.concat([header, plainOgg]);
  const cipher = createCipheriv(
    'aes-128-ctr',
    Buffer.from(keyHex, 'hex'),
    Buffer.from(api.SPOTIFY_AUDIO_AES_IV_HEX, 'hex'),
  );
  const encrypted = Buffer.concat([cipher.update(fullPlain), cipher.final()]);
  return { keyHex, fullPlain, plainOgg, encrypted };
}

/** 构造模拟加密 CDN fetch（支持 Range、错位 Content-Range 注入、一次性 403 过期注入）。 */
function makeMockCdn(filesByUrl, opts = {}) {
  return async (url, init = {}) => {
    const u = String(url);
    if (opts.onFetch) {
      const override = opts.onFetch(u, init);
      if (override) return override;
    }
    const buf = filesByUrl.get(u);
    if (!buf) return new Response('not found', { status: 404 });
    const range = init.headers?.Range || init.headers?.range;
    if (!range) {
      return new Response(buf, { status: 200, headers: { 'Content-Length': String(buf.length) } });
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(String(range));
    if (!m) return new Response('bad range', { status: 416 });
    const start = Number(m[1]);
    const end = Math.min(buf.length - 1, m[2] ? Number(m[2]) : buf.length - 1);
    const slice = buf.subarray(start, end + 1);
    const reportedStart = opts.badRangeStart != null ? opts.badRangeStart : start;
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${reportedStart}-${end}/${buf.length}`,
      },
    });
  };
}

await test('OAuth scope 包含 streaming 且跨平台音质阶梯识别 high 档位', () => {
  assert.ok(api.SPOTIFY_SCOPES.split(/\s+/).includes('streaming'), 'SPOTIFY_SCOPES 必须含 streaming');
  assert.equal(api.qualityRank('high'), 2);
  assert.equal(api.mapQualityTo(['high', 'standard'], 'lossless'), 'high');
  assert.equal(api.mapQualityTo(['high', 'standard'], 'exhigh'), 'high');
  assert.equal(api.mapQualityTo(['high', 'standard'], 'standard'), 'standard');
  assert.equal(api.mapQualityTo(['high', 'standard'], '128k'), 'standard');
  assert.equal(api.spotifyBitrateForQuality('standard'), 160);
  assert.equal(api.spotifyBitrateForQuality('high'), 320);
  assert.equal(api.spotifyBitrateForQuality('lossless'), 320);
});

await test('AES-128-CTR 任意偏移切片与碎块流式解密与原明文逐字节一致', async () => {
  const { keyHex, fullPlain, plainOgg, encrypted } = buildEncryptedOgg(3000);
  // 块 0 与块 1 计数器校验
  const iv0 = api.computeSpotifyCtrIv(0);
  const iv1 = api.computeSpotifyCtrIv(16);
  assert.equal(iv0.toString('hex'), api.SPOTIFY_AUDIO_AES_IV_HEX);
  assert.equal(BigInt('0x' + iv1.toString('hex')) - BigInt('0x' + iv0.toString('hex')), 1n);

  // 非 16 字节对齐偏移（167 % 16 = 7, 173 % 16 = 13, 1001 % 16 = 9）
  for (const offset of [0, 167, 173, 512, 1001, 2999]) {
    const dec = api.decryptSpotifySlice(keyHex, offset, encrypted.subarray(offset, offset + 257));
    assert.deepEqual(dec, fullPlain.subarray(offset, offset + 257), `offset=${offset} 解密应完全一致`);
  }
  assert.equal(api.decryptSpotifySlice(keyHex, 167, encrypted.subarray(167, 171)).toString('latin1'), 'OggS');

  // 流式 Transform：故意切成 13 字节不规则碎片 + maxBytes 截断
  const rawStart = 167 + 205;
  const want = 777;
  const xform = api.createSpotifyDecryptTransform(keyHex, rawStart, want);
  const src = encrypted.subarray(rawStart, rawStart + want + 50);
  const chunks = [];
  for (let i = 0; i < src.length; i += 13) chunks.push(src.subarray(i, i + 13));
  const out = [];
  await new Promise((resolve, reject) => {
    xform.on('data', (c) => out.push(c));
    xform.on('end', resolve);
    xform.on('error', reject);
    Readable.from(chunks).pipe(xform);
  });
  assert.deepEqual(Buffer.concat(out), plainOgg.subarray(205, 205 + want));
});

await test('AudioProxy 端到端：本地路由流式解密（HEAD / 全量 / Range / 416 / 过期续签 / 登出失效）', async () => {
  const store = new api.CookieStore(path.join(dir, 'a.json'));
  store.set('spotify', 'tok-1', 'ref-1', 'Spotify');
  const sample1 = buildEncryptedOgg(2048);
  const cdnUrl1 = 'https://audio-fa.scdn.co/audio/fixture-v1?sig=1';
  const cdnUrl2 = 'https://audio-fa.scdn.co/audio/fixture-v2?sig=2';
  const files = new Map([
    [cdnUrl1, sample1.encrypted],
    [cdnUrl2, sample1.encrypted],
  ]);
  let resolveCount = 0;
  let closed = 0;
  const mockNative = {
    createSession: async () => ({
      resolveAudioFileAsync: async ({ uri, bitrate }) => {
        resolveCount++;
        assert.equal(uri, 'spotify:track:1BxfuPKGuaTgP7aM0Bbdwr');
        return {
          cdnUrl: resolveCount === 1 ? cdnUrl1 : cdnUrl2,
          keyHex: sample1.keyHex,
          format: bitrate === 160 ? 'OGG_VORBIS_160' : 'OGG_VORBIS_320',
        };
      },
      close: () => {
        closed++;
      },
    }),
  };

  let expireFirstCdn = false;
  const svc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => store.get('spotify')?.cookies || null,
    loadNative: () => mockNative,
    fetchFn: makeMockCdn(files, {
      onFetch: (u) => {
        if (expireFirstCdn && u === cdnUrl1) return new Response('expired', { status: 403 });
        return null;
      },
    }),
  });
  const proxy = new api.AudioProxy(store);
  proxy.setSpotifyAudio(svc);
  await proxy.start();
  try {
    const resolved = await svc.resolveTrack('1BxfuPKGuaTgP7aM0Bbdwr', 'high');
    assert.equal(resolved.ok, true);
    assert.equal(resolved.stream.quality, 'high');
    assert.equal(resolved.stream.plainLength, sample1.plainOgg.length);
    assert.equal(svc.isConfirmedPremium(), true);

    const localUrl = proxy.urlFor(resolved.stream.url);
    assert.ok(localUrl.startsWith('http://127.0.0.1:') && localUrl.includes('/api/spotify-audio/'));
    assert.ok(!localUrl.includes('scdn.co') && !localUrl.includes(sample1.keyHex), '本地地址不得暴露 CDN 或密钥');

    // HEAD
    const h = await fetch(localUrl, { method: 'HEAD' });
    assert.equal(h.status, 200);
    assert.equal(h.headers.get('content-type'), 'audio/ogg');
    assert.equal(h.headers.get('accept-ranges'), 'bytes');
    assert.equal(Number(h.headers.get('content-length')), sample1.plainOgg.length);

    // 全量 GET：跳过 167 字节头，首 4 字节为 OggS
    const full = await fetch(localUrl);
    assert.equal(full.status, 200);
    const fullBuf = Buffer.from(await full.arrayBuffer());
    assert.deepEqual(fullBuf, sample1.plainOgg);

    // 跨块非对齐 Range
    const r1 = await fetch(localUrl, { headers: { Range: 'bytes=333-1111' } });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get('content-range'), `bytes 333-1111/${sample1.plainOgg.length}`);
    assert.deepEqual(Buffer.from(await r1.arrayBuffer()), sample1.plainOgg.subarray(333, 1112));

    // 后缀 Range
    const r2 = await fetch(localUrl, { headers: { Range: 'bytes=-64' } });
    assert.equal(r2.status, 206);
    assert.deepEqual(Buffer.from(await r2.arrayBuffer()), sample1.plainOgg.subarray(sample1.plainOgg.length - 64));

    // 越界 Range → 416
    const rBad = await fetch(localUrl, { headers: { Range: `bytes=${sample1.plainOgg.length + 10}-` } });
    assert.equal(rBad.status, 416);

    // 模拟 CDN 403 过期 → 自动续签新 CDN URL 并继续吐出正确明文
    expireFirstCdn = true;
    const rRefreshed = await fetch(localUrl, { headers: { Range: 'bytes=100-299' } });
    assert.equal(rRefreshed.status, 206);
    assert.equal(resolveCount, 2, '403 后应自动重新解析一次 CDN URL');
    assert.deepEqual(Buffer.from(await rRefreshed.arrayBuffer()), sample1.plainOgg.subarray(100, 300));

    // 登出 reset：关会话 + 旧地址立即 404
    svc.reset();
    assert.equal(closed, 1);
    assert.equal(svc.hasValidTicket(resolved.stream.url), false);
    const afterReset = await fetch(localUrl);
    assert.equal(afterReset.status, 404);
  } finally {
    svc.dispose();
    proxy.dispose();
  }
});

await test('CDN 返回错位 Content-Range 起点时拒绝返回 502（防错位解密噪音）', async () => {
  const store = new api.CookieStore(path.join(dir, 'b.json'));
  store.set('spotify', 'tok-1', 'ref-1', 'Spotify');
  const sample = buildEncryptedOgg(1024);
  const cdnUrl = 'https://audio-fa.scdn.co/audio/mismatch';
  const files = new Map([[cdnUrl, sample.encrypted]]);
  let badRange = false;
  const svc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok-1',
    loadNative: () => ({
      createSession: async () => ({
        resolveAudioFileAsync: async () => ({ cdnUrl, keyHex: sample.keyHex, format: 'OGG_VORBIS_320' }),
        close: () => {},
      }),
    }),
    fetchFn: async (u, init) => makeMockCdn(files, { badRangeStart: badRange ? 0 : null })(u, init),
  });
  const proxy = new api.AudioProxy(store);
  proxy.setSpotifyAudio(svc);
  await proxy.start();
  try {
    const resolved = await svc.resolveTrack('1BxfuPKGuaTgP7aM0Bbdwr', 'high');
    assert.equal(resolved.ok, true);
    badRange = true;
    const res = await fetch(proxy.urlFor(resolved.stream.url), { headers: { Range: 'bytes=200-399' } });
    assert.equal(res.status, 502);
  } finally {
    svc.dispose();
    proxy.dispose();
  }
});

await test('免费账号 / 旧授权 / 无原生模块 / 单曲不可用 均优雅降级，SongResolver 正确联动', async () => {
  const store = new api.CookieStore(path.join(dir, 'c.json'));
  store.set('spotify', 'tok-free', 'ref-free', 'Spotify');
  const track = {
    id: 'spotify:1BxfuPKGuaTgP7aM0Bbdwr',
    title: 'Cruel Summer',
    artist: 'Taylor Swift',
    album: 'Lover',
    cover: '',
    duration: 178,
    platform: 'spotify',
    sourceId: '1BxfuPKGuaTgP7aM0Bbdwr',
    originalUrl: '',
    fallbackUrl: '',
  };

  // 1) 无原生预编译模块（如 macOS x64）
  const noNativeSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok-free',
    loadNative: () => null,
  });
  const adNoNative = new api.SpotifyAdapter(new api.HttpClient(store), store);
  adNoNative.setAudioService(noNativeSvc);
  assert.equal(await adNoNative.fetchSongUrl(track.sourceId, undefined, 'high'), null);
  assert.equal(adNoNative.canPlayDirect(), false);
  assert.deepEqual(await adNoNative.listQualities(), []);

  // 2) 免费账号（PremiumAccountRequired）→ 标记冷却，SongResolver 自动回落国内平台
  let connectCalls = 0;
  const freeSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok-free',
    loadNative: () => ({
      createSession: async () => {
        connectCalls++;
        throw new Error('session connect failed: PremiumAccountRequired');
      },
    }),
  });
  const adFree = new api.SpotifyAdapter(new api.HttpClient(store), store);
  adFree.setAudioService(freeSvc);
  const neteaseStub = {
    platform: 'netease',
    searchSongs: async () => [{ ...track, id: 'netease:99', platform: 'netease', sourceId: '99' }],
    fetchSongUrl: async () => ({ url: 'https://m7.music.126.net/ok.mp3', quality: 'exhigh', playable: true }),
    fetchPlaylist: async () => { throw new Error('unused'); },
    fetchLyric: async () => null,
  };
  const emptyAd = (p) => ({
    platform: p,
    fetchPlaylist: async () => { throw new Error('unused'); },
    fetchSongUrl: async () => null,
    fetchLyric: async () => null,
  });
  const resolver = new api.SongResolver(
    {
      netease: neteaseStub,
      qq: emptyAd('qq'),
      kugou: emptyAd('kugou'),
      kuwo: emptyAd('kuwo'),
      bodian: emptyAd('bodian'),
      qishui: emptyAd('qishui'),
      spotify: adFree,
      ytmusic: emptyAd('ytmusic'),
      applemusic: emptyAd('applemusic'),
    },
    () => {},
    async () => true,
  );
  const res1 = await resolver.resolve(track, 'high');
  assert.equal(res1.platform, 'netease');
  assert.equal(res1.fallback, true);
  assert.equal(freeSvc.canPlayDirect(), false, '确认免费版后进入冷却，不再反复连接 AP');
  assert.equal(connectCalls, 1);

  // 3) 旧授权（缺 streaming scope）→ 自动刷新 1 次令牌重试，仍失败标记 isReauthSuggested
  let refreshCount = 0;
  const reauthSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async (force) => {
      if (force) refreshCount++;
      return force ? 'tok-refreshed' : 'tok-old';
    },
    loadNative: () => ({
      createSession: async () => {
        throw new Error('session connect failed: BadCredentials');
      },
    }),
  });
  const rReauth = await reauthSvc.resolveTrack(track.sourceId, 'high');
  assert.equal(rReauth.ok, false);
  assert.equal(rReauth.kind, 'reauth-required');
  assert.equal(refreshCount, 1);
  assert.equal(reauthSvc.isReauthSuggested(), true);

  // 4) Premium 账号直出成功 → SongResolver 优先走 Spotify 且不触发兜底，并出现在手动切换来源里
  const sample = buildEncryptedOgg(1024);
  const cdnUrl = 'https://audio-fa.scdn.co/audio/premium';
  const premiumSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok-premium',
    loadNative: () => ({
      createSession: async () => ({
        resolveAudioFileAsync: async ({ bitrate }) => ({
          cdnUrl,
          keyHex: sample.keyHex,
          format: bitrate === 160 ? 'OGG_VORBIS_160' : 'OGG_VORBIS_320',
        }),
        close: () => {},
      }),
    }),
    fetchFn: makeMockCdn(new Map([[cdnUrl, sample.encrypted]])),
  });
  const adPremium = new api.SpotifyAdapter(new api.HttpClient(store), store);
  adPremium.setAudioService(premiumSvc);
  assert.deepEqual(
    (await adPremium.listQualities()).map((q) => q.level),
    ['high', 'standard'],
  );
  const resolver2 = new api.SongResolver(
    {
      netease: neteaseStub,
      qq: emptyAd('qq'),
      kugou: emptyAd('kugou'),
      kuwo: emptyAd('kuwo'),
      bodian: emptyAd('bodian'),
      qishui: emptyAd('qishui'),
      spotify: adPremium,
      ytmusic: emptyAd('ytmusic'),
      applemusic: emptyAd('applemusic'),
    },
    () => {},
    async (u, p) => (p === 'spotify' ? premiumSvc.hasValidTicket(u) : true),
  );
  const resP = await resolver2.resolve(track, 'lossless');
  assert.equal(resP.platform, 'spotify');
  assert.equal(resP.fallback, false);
  assert.equal(resP.quality, 'high', 'lossless 应自动落到 Spotify 最高档 high (320k)');
  assert.ok(resP.url.startsWith(api.SPOTIFY_STREAM_PREFIX));

  // 非 Spotify 曲目在手动来源列表里也能看到已登录可用的 Spotify（带 vip 标）
  const sources = await resolver2.listPlayableSources({ ...track, id: 'netease:1', platform: 'netease', sourceId: '1' });
  const spOpt = sources.find((s) => s.platform === 'spotify');
  assert.ok(spOpt && spOpt.tier === 'vip', '确认 Premium 的 Spotify 应出现在手动切换播放来源中');
});

await test('Spotify 拒发音频密钥（AesKey）：不重连硬撑、立刻交给兜底；登录自检给出 refused / ok / unknown', async () => {
  // 1) 各家 librespot 实现的报法都归为账号级「拒发密钥」
  for (const m of [
    'audio key unavailable: Error { kind: Unavailable, error: AesKey }',
    'error audio key 0 1',
    'failed retrieving aes key with code 1',
  ]) {
    assert.equal(api.classifyLibrespotError(new Error(m)), 'key-refused', m);
  }

  const store = new api.CookieStore(path.join(dir, 'k.json'));
  store.set('spotify', 'tok-family', 'ref-family', 'Spotify');
  const track = {
    id: 'spotify:1BxfuPKGuaTgP7aM0Bbdwr', title: 'Cruel Summer', artist: 'Taylor Swift', album: 'Lover', cover: '',
    duration: 178, platform: 'spotify', sourceId: '1BxfuPKGuaTgP7aM0Bbdwr', originalUrl: '', fallbackUrl: '',
  };

  // 2) 自检：会话能建，但要密钥被拒 → refused；只建一次会话、只要一次密钥（不当网络抖动重连）
  let connects = 0;
  let resolves = 0;
  const refusedSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok-family',
    loadNative: () => ({
      createSession: async () => {
        connects++;
        return {
          resolveAudioFileAsync: async () => {
            resolves++;
            throw new Error('audio key unavailable: Error { kind: Unavailable, error: AesKey }');
          },
          close: () => {},
        };
      },
    }),
  });
  assert.equal(refusedSvc.directPlayStatus(), 'unknown', '没自检过不下结论');
  const [c1, c2] = await Promise.all([refusedSvc.checkDirectPlay(), refusedSvc.checkDirectPlay()]);
  assert.equal(c1, 'refused');
  assert.equal(c2, 'refused', '并发自检共用同一次');
  assert.equal(connects, 1);
  assert.equal(resolves, 1, '被拒后不换歌再试、不重连');
  assert.equal(refusedSvc.canPlayDirect(), false);

  // 3) 播放时立刻返回「不可播」，SongResolver 不再白等 Spotify 预算
  const adRefused = new api.SpotifyAdapter(new api.HttpClient(store), store);
  adRefused.setAudioService(refusedSvc);
  const r = await adRefused.fetchSongUrl(track.sourceId, undefined, 'high');
  assert.equal(r?.playable, false);
  assert.equal(r?.code, 'RIGHTS_OR_UNAVAILABLE');
  assert.equal(resolves, 1, '冷却期内播放不再去要密钥');
  const netease = {
    platform: 'netease',
    searchSongs: async () => [{ ...track, id: 'netease:99', platform: 'netease', sourceId: '99' }],
    fetchSongUrl: async () => ({ url: 'https://m7.music.126.net/ok.mp3', quality: 'exhigh', playable: true }),
    fetchPlaylist: async () => { throw new Error('unused'); },
    fetchLyric: async () => null,
  };
  const emptyAd = (p) => ({ platform: p, fetchPlaylist: async () => { throw new Error('unused'); }, fetchSongUrl: async () => null, fetchLyric: async () => null });
  const resolver = new api.SongResolver(
    { netease, qq: emptyAd('qq'), kugou: emptyAd('kugou'), kuwo: emptyAd('kuwo'), bodian: emptyAd('bodian'), qishui: emptyAd('qishui'), spotify: adRefused, ytmusic: emptyAd('ytmusic'), applemusic: emptyAd('applemusic') },
    () => {},
    async () => true,
  );
  const t0 = Date.now();
  const res = await resolver.resolve(track, 'high');
  assert.equal(res.platform, 'netease');
  assert.ok(Date.now() - t0 < 2000, '拒发密钥的账号应立即交给兜底');

  // 4) 退出 / 换号清空结论
  refusedSvc.reset();
  assert.equal(refusedSvc.directPlayStatus(), 'unknown');

  // 5) 第一首在当前区域不可播 → 换下一首自检；拿到密钥即 ok（并标 Premium）
  const tried = [];
  const okSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok-premium',
    loadNative: () => ({
      createSession: async () => ({
        resolveAudioFileAsync: async ({ uri }) => {
          tried.push(uri);
          if (tried.length === 1) throw new Error('track is unavailable');
          return { cdnUrl: 'https://audio-fa.scdn.co/audio/x', keyHex: 'a'.repeat(32), format: 'OGG_VORBIS_160' };
        },
        close: () => {},
      }),
    }),
  });
  assert.equal(await okSvc.checkDirectPlay(), 'ok');
  assert.equal(tried.length, 2);
  assert.equal(tried[0], `spotify:track:${api.SPOTIFY_PROBE_TRACK_IDS[0]}`);
  assert.equal(okSvc.isConfirmedPremium(), true);

  // 6) 连不上（网络）→ unknown，不下错误结论；没有原生模块 → unsupported
  const netSvc = new api.SpotifyAudioService({
    cookies: store,
    clientId: api.SPOTIFY_CLIENT_ID,
    ensureAccessToken: async () => 'tok',
    loadNative: () => ({ createSession: async () => { throw new Error('connection reset by peer'); } }),
  });
  assert.equal(await netSvc.checkDirectPlay(), 'unknown');
  const noNative = new api.SpotifyAudioService({ cookies: store, clientId: api.SPOTIFY_CLIENT_ID, ensureAccessToken: async () => 'tok', loadNative: () => null });
  assert.equal(await noNative.checkDirectPlay(), 'unsupported');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`Spotify 本平台解密流回归 ${n}/${n}`);
