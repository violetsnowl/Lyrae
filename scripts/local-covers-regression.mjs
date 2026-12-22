// 本地音乐内嵌封面：落盘、去重、协议访问、清理（离线）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { LocalCovers } = require('../dist-main/index.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-local-covers-'));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`通过 ${name}`); };
const jpg = (n, fill = 1) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const get = (c, url) => c.handle(new Request(url));
try {
  const covers = new LocalCovers(dir, () => Buffer.from(jpg(64, 9)));
  let url;
  await test('music-metadata 给的是 Uint8Array（可能是大缓冲区里的一段），取回来逐字节一致', async () => {
    const big = new Uint8Array(4000); big.set(jpg(1000), 500);
    url = await covers.save(big.subarray(500, 1500));
    assert.match(url, /^localcover:\/\/c\/[0-9a-f]{40}\.jpg$/);
    const r = await get(covers, url);
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg');
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), jpg(1000));
  });
  await test('同一张专辑封面只存一份；地址足够短，不会撑大会话', async () => {
    assert.equal(await covers.save(jpg(1000)), url);
    assert.equal(fs.readdirSync(dir).length, 1); assert.ok(url.length < 64);
  });
  await test('过大的封面缩小后再存，第二次导入直接复用', async () => {
    let calls = 0; const c = new LocalCovers(dir, () => { calls++; return Buffer.from(jpg(64, 9)); });
    const a = await c.save(jpg(500 * 1024, 3)); assert.equal(await c.save(jpg(500 * 1024, 3)), a); assert.equal(calls, 1);
    assert.equal((await (await get(c, a)).arrayBuffer()).byteLength, 64);
  });
  await test('空数据、网址冒充的封面不落盘', async () => {
    assert.equal(await covers.save(undefined), ''); assert.equal(await covers.save(new Uint8Array()), '');
    assert.equal(await covers.save(new TextEncoder().encode('https://example.com/a.jpg')), '');
  });
  await test('协议只认自己存的文件名，拿不到别的文件', async () => {
    fs.writeFileSync(path.join(dir, '..', 'nebula-secret.jpg'), 'x');
    for (const u of ['localcover://c/../nebula-secret.jpg', 'localcover://c/%2e%2e/nebula-secret.jpg', 'localcover://c/' + 'a'.repeat(40) + '.jpg', 'localcover://x/' + url.slice(15), 'localcover://c/'])
      assert.equal((await get(covers, u)).status, 404, u);
    fs.rmSync(path.join(dir, '..', 'nebula-secret.jpg'));
  });
  await test('清理只删这次没用到且一个月没碰过的', async () => {
    const old = await covers.save(jpg(200, 5)), recent = await covers.save(jpg(200, 6));
    const past = new Date(Date.now() - 40 * 86400_000);
    for (const u of [url, old]) fs.utimesSync(path.join(dir, u.slice(15)), past, past);
    await covers.prune([url]);
    assert.equal((await get(covers, url)).status, 200); assert.equal((await get(covers, recent)).status, 200); assert.equal((await get(covers, old)).status, 404);
  });
  console.log(`本地封面回归 ${passed}/${passed}`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
