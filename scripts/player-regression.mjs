import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
const require = createRequire(import.meta.url);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-player-test-'));
buildSync({ entryPoints: ['src/lib/audio/AudioPlayer.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(temp, 'player.cjs') });
class FakeAudio extends EventTarget {
  _src = ''; currentSrc = ''; paused = true; currentTime = 0; duration = 240;
  readyState = 0; error = null; ended = false; volume = .9; muted = false;
  get src() { return this._src; }
  set src(v) { this._src = v; this.currentSrc = v; this.currentTime = 0; this.error = null; this.readyState = 0; }
  getAttribute(name) { return name === 'src' ? this._src || null : null; }
  removeAttribute(name) { if (name === 'src') this._src = ''; }
  load() { this.currentSrc = this._src; this.currentTime = 0; this.error = null; this.paused = true; this.readyState = 0; }
  async play() {
    if (this.rejectPlay) throw new DOMException('需要用户手势', 'NotAllowedError');
    if (!this._src) throw new DOMException('没有音源', 'NotSupportedError');
    this.paused = false; this.ended = false; this.readyState = 4;
    this.dispatchEvent(new Event('play'));
    this.dispatchEvent(new Event('loadedmetadata'));
    this.dispatchEvent(new Event('playing'));
  }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  finish() { this.ended = true; this.paused = true; this.dispatchEvent(new Event('ended')); }
  fail() { this.error = { message: '模拟断流' }; this.dispatchEvent(new Event('error')); }
}
globalThis.Audio = FakeAudio;
globalThis.window = { setTimeout, clearTimeout };
const { audioPlayer, PlaybackResolutionError } = require(path.join(temp, 'player.cjs'));
const make = () => new audioPlayer.constructor();
const track = (id, audio = '') => ({ id, source: 'netease', sourceId: String(id), title: `测试${id}`, artist: '测试歌手', style: '', hue1: 0, hue2: 0, audio });
const resolved = t => ({ ...t, audio: `https://audio.test/${t.sourceId}.mp3`, resolvedAt: Date.now(), expiresAt: Date.now() + 300000 });
const tick = () => new Promise(r => setImmediate(r));
const wait = ms => new Promise(r => setTimeout(r, ms));
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const cases = [];
const test = (name, run) => cases.push({ name, run });
test('确认登录过期停在原曲并保留提示，不能自动跳歌掩盖',async p=>{
 const songs=[track(1),track(2)];let calls=0;
 p.emptyResolver=async()=>{calls++;throw new PlaybackResolutionError('QQ 登录已过期，请重新登录',true)};
 p.playSong(songs[0],songs);await wait(450);
 assert.equal(calls,1);assert.equal(p.state.song.id,1);assert.equal(p.state.failed,true);
 assert.equal(p.state.error,'QQ 登录已过期，请重新登录');assert.equal(p.getState().playIntent,false);
});
test('取链和缓冲期间保持播放意图，点击暂停立即清除', async p => {
 const t=track(1),d=defer();p.emptyResolver=()=>d.promise;p.playSong(t,[t]);
 assert.equal(p.getState().playIntent,true);assert.equal(p.getState().playing,false);
 d.resolve(resolved(t));await tick();p.el.dispatchEvent(new Event('waiting'));
 assert.equal(p.getState().playIntent,true);assert.equal(p.getState().playing,false);
 p.toggle();assert.equal(p.getState().playIntent,false);assert.equal(p.state.loading,false);
});
test('失败停止和浏览器拒绝播放时不再显示暂停意图', async p => {
 const t=track(1);p.emptyResolver=async()=>null;p.playSong(t,[t]);await tick();
 assert.equal(p.getState().playIntent,false);assert.equal(p.state.failed,true);
 p.el.rejectPlay=true;const ready=resolved(t);p.playSong(ready,[ready]);await tick();
 assert.equal(p.getState().playIntent,false);assert.match(p.state.error,/点播放/);
});
test('切歌取链立即停止旧音频并清空旧进度', async p => {
  const a = { ...track(1, 'file:///old.wav'), source: 'local' }, b = track(2), d = defer();
  p.playSong(a, [a, b]); p.el.currentTime = 68; p.emptyResolver = () => d.promise; p.next();
  assert.equal(p.el.paused, true); assert.equal(p.el.getAttribute('src'), null);
  assert.equal(p.state.playing, false); assert.equal(p.position(), 0); assert.equal(p.state.loading, true);
});
test('一秒内五次点歌只接纳最后一次返回', async p => {
  const ds = Array.from({length:5}, defer), songs = ds.map((_,i) => track(i));
  p.emptyResolver = t => ds[t.id].promise;
  songs.forEach(t => p.playSong(t, songs));
  for (const i of [4,2,0,3,1]) { ds[i].resolve(resolved(songs[i])); await tick(); }
  assert.equal(p.state.song.id, 4); assert.match(p.el.src, /4\.mp3/);
});
test('取链途中暂停不会在迟到响应后自动出声', async p => {
  const d = defer(), t = track(1); p.emptyResolver = () => d.promise;
  p.playSong(t); p.toggle(); d.resolve(resolved(t)); await tick();
  assert.equal(p.state.loading, false); assert.equal(p.state.playing, false); assert.equal(p.el.paused, true);
});
test('stop 取消正在解析的歌曲及其回写', async p => {
  const d = defer(), t = track(1); p.emptyResolver = () => d.promise;
  p.playSong(t); p.stop(); d.resolve(resolved(t)); await tick();
  assert.equal(p.state.song, null); assert.equal(p.el.getAttribute('src'), null);
});
test('取链失败有出口且旧音频停止', async p => {
  const songs = [{ ...track(0, 'file:///old.wav'), source:'local' }, track(1), track(2)];
  p.emptyResolver = async t => t.id === 1 ? null : resolved(t);
  p.playSong(songs[0], songs); p.next(); await wait(450);
  assert.equal(p.state.song.id, 2); assert.match(p.el.src, /2\.mp3/);
});
test('失败跳歌计时器不能覆盖后续手动选歌', async p => {
  const songs = [track(1), track(2), track(3)]; p.emptyResolver = async t => t.id === 1 ? null : resolved(t);
  p.playSong(songs[0], songs); await tick(); p.playSong(songs[2], songs); await wait(450);
  assert.equal(p.state.song.id, 3);
});
test('单曲取链失败停止，不无限重试', async p => {
  let n = 0; p.emptyResolver = async () => { n++; return null; };
  p.playSong(track(1)); await wait(450);
  assert.equal(n,1); assert.equal(p.state.failed,true); assert.equal(p.state.loading,false); assert.equal(p.el.paused,true);
});
test('浏览器拒绝 play 时进入明确暂停状态', async p => {
  p.el.rejectPlay = true; p.playSong({ ...track(1,'file:///x.wav'), source:'local' }); await tick();
  assert.equal(p.state.loading,false); assert.equal(p.state.playing,false); assert.ok(p.state.error);
});
test('断流重取保留进度且强制刷新', async p => {
  let options; p.emptyResolver = async t => resolved(t);
  p.retryResolver = async (t, _, o) => { options = o; return resolved(t); };
  p.playSong(track(1)); await tick(); p.el.currentTime = 97; p.el.fail(); await tick();
  assert.equal(p.el.currentTime,97); assert.equal(options?.forceRefresh,true);
});
test('重复插播后仍接回最初队列', async p => {
  const songs = [0,1,2].map(i => ({ ...track(i,`file:///${i}.wav`), source:'local' }));
  p.playSong(songs[0],songs); p.playTransient({...songs[1],id:99}); p.playTransient({...songs[2],id:98}); p.next();
  assert.equal(p.state.song.id,1);
});
test('顺序、随机、单曲循环及队列末尾', async p => {
  const songs = [0,1,2].map(i => ({ ...track(i,`file:///${i}.wav`), source:'local' }));
  p.playSong(songs[2],songs); p.el.finish(); assert.equal(p.state.song.id,0);
  p.setMode('repeat-one'); p.el.finish(); assert.equal(p.state.song.id,0);
  p.setMode('random'); const ids=[p.state.song.id]; p.el.finish(); ids.push(p.state.song.id); p.el.finish(); ids.push(p.state.song.id);
  assert.equal(new Set(ids).size,3);
});
test('31 分钟暂停后继续与拖动刷新过期地址', async p => {
  let n=0; p.emptyResolver=p.retryResolver=async t=>{n++;return resolved(t)};
  p.playSong(track(1)); await tick(); p.el.currentTime=55; p.toggle();
  const now=Date.now; Date.now=()=>now()+31*60000;
  try { p.toggle(); await tick(); assert.equal(n,2); assert.equal(p.el.currentTime,55); p.seek(103); assert.equal(p.el.currentTime,103); }
  finally { Date.now=now; }
});
test('预取的媒体只在下一首开始时接管，旧元素事件不回写', async p => {
  const songs=[track(1),track(2)];let calls=0;
  p.emptyResolver=async t=>{calls++;return resolved(t)};
  p.playSong(songs[0],songs);await tick();const old=p.el;
  old.currentTime=220;old.dispatchEvent(new Event('timeupdate'));await tick();
  assert.equal(calls,2);assert.equal(p.warm.el.paused,true);const warm=p.warm.el;
  old.finish();await tick();assert.equal(p.el,warm);assert.equal(p.state.song.id,2);assert.equal(calls,2);
  old.currentTime=239;old.dispatchEvent(new Event('timeupdate'));assert.equal(p.state.currentTime,0);
});
test('下一首可只读查看；音源预取解析好时通知（歌词预取用，#197），供流兜底信息随之带出', async p => {
  const songs=[track(1),track(2)];const seen=[];
  p.emptyResolver=async t=>({...resolved(t),via:t.id===2?{platform:'qq',sourceId:'q2'}:undefined});
  const off=p.onUpcomingResolved(t=>seen.push(t));
  p.playSong(songs[0],songs);await tick();
  assert.equal(p.peekUpcoming().id,2);assert.equal(seen.length,0,'离结尾还远，不预取');
  p.el.currentTime=220;p.el.dispatchEvent(new Event('timeupdate'));await tick();
  assert.equal(seen.length,1);assert.equal(seen[0].id,2);assert.deepEqual(seen[0].via,{platform:'qq',sourceId:'q2'});
  off();p.el.finish();await tick();p.el.currentTime=230;p.el.dispatchEvent(new Event('timeupdate'));await tick();
  assert.equal(seen.length,1,'退订后不再通知');
});
test('插队后废弃旧预取，按 FIFO 播放新下一首', async p => {
  const songs=[track(1),track(2)];p.emptyResolver=async t=>resolved(t);
  p.playSong(songs[0],songs);await tick();p.el.currentTime=220;p.el.dispatchEvent(new Event('timeupdate'));await tick();
  const old=p.warm.el;p.insertNext(track(3));await tick();assert.equal(old.getAttribute('src'),null);
  p.el.finish();await tick();assert.equal(p.state.song.id,3);
});
test('一秒内连续五次下一首只接纳最终队列项',async p=>{
 const ds=Array.from({length:6},defer),songs=ds.map((_,i)=>track(i));p.emptyResolver=t=>ds[t.id].promise;
 p.playSong(songs[0],songs);for(let i=0;i<5;i++)p.next();for(let i=5;i>=0;i--){ds[i].resolve(resolved(songs[i]));await tick();}
 assert.equal(p.state.song.id,5);assert.match(p.el.src,/5\.mp3/);
});
test('取链途中再次点同一首不会接纳前一次迟到结果',async p=>{
 const first=defer(),second=defer();let calls=0;p.emptyResolver=()=>++calls===1?first.promise:second.promise;
 p.playSong(track(1),[track(1)]);await tick();p.playSong(track(1),[track(1)]);await tick();
 second.resolve({...resolved(track(1)),audio:'https://audio.test/new.mp3'});await tick();first.resolve({...resolved(track(1)),audio:'https://audio.test/old.mp3'});await tick();assert.match(p.el.src,/new\.mp3/);
});
const trialOf=(id,end)=>({...track(id,`https://audio.test/trial${id}.mp3`),trial:true,...(end?{trialEndTime:end}:{})});
test('试听片段放完接着放下一首：片段文件放完、整首里只让听一段，两种都算',async p=>{
 const songs=[trialOf(1),trialOf(2,30000),track(3,'https://audio.test/3.mp3')];
 p.playSong(songs[0],songs);await tick();p.el.finish();await tick();
 assert.equal(p.state.song.id,2);assert.equal(p.state.playing,true);assert.equal(p.state.error,null);
 p.el.currentTime=31;p.el.dispatchEvent(new Event('timeupdate'));await tick();
 assert.equal(p.state.song.id,3);assert.equal(p.state.playing,true);assert.equal(p.getState().playIntent,true);assert.equal(p.state.failed,false);
});
test('星流里试听放完只切一次：先判定到头、随后 ended 又来，不能多跳一首',async p=>{
 const t=trialOf(1,30000),steps=[];p.playSong(t,[t]);p.setFlowNavigation((step,auto)=>steps.push([step,auto]));await tick();
 p.el.currentTime=30;p.el.dispatchEvent(new Event('timeupdate'));p.el.finish();p.el.dispatchEvent(new Event('timeupdate'));
 assert.deepEqual(steps,[[1,true]]);
 await p.el.play();p.el.finish();assert.equal(steps.length,2,'重新出声后再放完，要照常往下');
});
test('单曲循环时试听片段照样循环，不跳走',async p=>{
 const songs=[trialOf(1,30000),track(2,'https://audio.test/2.mp3')];p.playSong(songs[0],songs);p.setMode('repeat-one');await tick();
 for(let i=0;i<3;i++){p.el.currentTime=31;p.el.dispatchEvent(new Event('timeupdate'));await tick();assert.equal(p.state.song.id,1);assert.equal(p.state.playing,true);assert.equal(p.el.currentTime,0);}
 p.setMode('sequential');
});
test('搜索点播的歌只有试听：放完接回原来的队列',async p=>{
 const songs=[track(1,'https://audio.test/1.mp3'),track(2,'https://audio.test/2.mp3')];p.playSong(songs[0],songs);await tick();
 p.playTransient(trialOf(9,30000));await tick();assert.equal(p.state.song.id,9);
 p.el.currentTime=31;p.el.dispatchEvent(new Event('timeupdate'));await tick();assert.equal(p.state.song.id,2);assert.equal(p.state.playing,true);
});
test('整首里只让听一段时，按这一段的末尾预取下一首',async p=>{
 const songs=[trialOf(1,60000),track(2)];let calls=0;p.emptyResolver=async t=>{calls++;return resolved(t)};p.playSong(songs[0],songs);await tick();
 p.el.currentTime=5;p.el.dispatchEvent(new Event('timeupdate'));assert.equal(calls,0);
 p.el.currentTime=20;p.el.dispatchEvent(new Event('timeupdate'));assert.equal(calls,1);
});
test('只有一首且是试听：放完停下说明原因，再点播放从头听',async p=>{
 const t={...track(1,'https://audio.test/trial.mp3'),trial:true,trialEndTime:30000};p.playSong(t,[t]);p.el.currentTime=31;p.el.dispatchEvent(new Event('timeupdate'));
 assert.equal(p.state.playing,false);assert.equal(p.el.paused,true);assert.match(p.state.error,/试听/);assert.equal(p.state.song.id,1);
 assert.equal(p.getState().playIntent,false);p.toggle();await tick();assert.equal(p.state.playing,true);assert.equal(p.state.error,null);assert.ok(p.el.currentTime<1);
});
test('原曲时长较长但实际音频仅 30 秒时自动识别为试听，超范围拖动给出提示不假跳',async p=>{
 const t={...track(1,'https://audio.test/short-clip.mp3'),source:'spotify',duration:240};
 p.playSong(t,[t]);
 p.el.duration=30;p.el.dispatchEvent(new Event('loadedmetadata'));
 assert.equal(p.state.song.trial,true,'实测 30s 远短于 240s 原曲应自动标为试听');
 p.el.readyState=1;p.el.duration=240;p.el.seekable={length:1,start:()=>0,end:()=>30};
 p.state.duration=240;p.el.currentTime=12;
 p.seek(120);
 assert.equal(p.el.currentTime,12,'超出试听区间的拖动留在原处：挪到末尾会立刻放完、跳到下一首');
 assert.match(p.state.error,/试听/);
});
test('主平台登录原因能到达现有错误栏而不丢失失败出口',async p=>{
 p.emptyResolver=async()=>{throw new Error('当前平台需要登录，其他平台也未找到可用音源')};p.playSong(track(1),[track(1)]);await tick();assert.equal(p.state.failed,true);assert.equal(p.state.loading,false);assert.match(p.state.error,/需要登录/);
});
test('有效地址播放超过两分钟后暂停继续和多次seek不重取',async p=>{
 const now=Date.now;let clock=now(),calls=0;Date.now=()=>clock;
 try{
  p.emptyResolver=p.retryResolver=async t=>{calls++;return {...resolved(t),expiresAt:clock+3600000}};
  p.playSong(track(1));await tick();const original=p.el.src;clock+=180000;
  p.seek(100);p.seek(150);p.toggle();p.toggle();await tick();
  assert.equal(calls,1);assert.equal(p.el.src,original);assert.equal(p.state.loading,false);assert.equal(p.state.playing,true);
 }finally{Date.now=now;}
});
test('未知期限按每首的首次持有时间，前一首播放六分钟不使新曲过期',async p=>{
 const now=Date.now;let clock=now(),calls=0;Date.now=()=>clock;
 try{
  p.emptyResolver=p.retryResolver=async t=>{calls++;return resolved(t)};
  const a=track(1,'https://audio.test/a.mp3'),b=track(2,'https://audio.test/b.mp3');
  p.playSong(a,[a]);clock+=6*60000;p.seek(80);assert.equal(calls,0);
  p.playSong(b,[b]);await tick();assert.equal(calls,0);assert.equal(p.state.song.resolvedAt,clock);
  assert.equal(p.state.song.expiresAt,clock+15*60000);
 }finally{Date.now=now;}
});
test('旧源真的临近上游到期时才重新解析并保留seek位置',async p=>{
 const now=Date.now;let clock=now(),calls=0;Date.now=()=>clock;
 try{
  p.emptyResolver=p.retryResolver=async t=>{calls++;return {...resolved(t),expiresAt:clock+600000}};
  p.playSong(track(1));await tick();clock+=596000;p.seek(120);await tick();
  assert.equal(calls,2);assert.equal(p.el.currentTime,120);assert.equal(p.state.playing,true);
 }finally{Date.now=now;}
});
test('音质换源刷新本曲时间而不继承上一地址的取链时间',async p=>{
 const now=Date.now;let clock=now();Date.now=()=>clock;
 try{
  p.playSong({...track(1,'https://audio.test/a.mp3'),resolvedAt:clock,expiresAt:clock+600000});
  clock+=540000;p.switchSource('https://audio.test/b.mp3',{quality:'flac'});
  assert.equal(p.state.song.resolvedAt,clock);assert.equal(p.state.song.expiresAt,clock+900000);
 }finally{Date.now=now;}
});
test('星流歌单视图、合并步进与跨流无缝恢复（#370）',async p=>{
 const songs=[0,1,2,3,4].map(i=>({...track(i,`file:///${i}.wav`),source:'local'}));
 p.playSong(songs[0],songs);
 const v0=p.getFlowQueueView();
 assert.equal(v0.hasPlaylist,true);assert.equal(v0.cursor,0);assert.equal(v0.current.id,0);assert.equal(v0.items.length,5);
 p.stepFlowPlaylist(3);
 assert.equal(p.state.song.id,3);assert.equal(p.getFlowQueueView().cursor,3);
 p.stepFlowPlaylist(-2);
 assert.equal(p.state.song.id,1);assert.equal(p.getFlowQueueView().cursor,1);
 p.playFlowTrack({...track(99,'file:///fm.wav'),source:'local'});
 assert.equal(p.state.song.id,99);
 assert.equal(p.resumePlaylistFromFlow(true),true);
 assert.equal(p.state.song.id,1);
 p.el.currentTime=42;
 assert.equal(p.resumePlaylistFromFlow(true),true);
 assert.equal(p.el.currentTime,42);
});
test('从队列移除、插播到下一首都不改动传进来的曲库数组',async p=>{
 const library=[0,1,2,3,4].map(i=>({...track(i,`file:///${i}.wav`),source:'local'})),before=[...library];
 p.playSong(library[0],library);p.removeUpcoming(2);
 assert.deepEqual(library,before,'移除只影响队列，曲库一首不少');
 assert.deepEqual(p.getQueueSnapshot().upcoming.map(t=>t.id),[1,3,4]);
 p.insertNext({...track(1000005,'file:///net.wav'),source:'local'});
 assert.deepEqual(library,before,'搜索结果插到下一首不能混进曲库');
 p.next();assert.equal(p.state.song.id,1000005);p.next();assert.equal(p.state.song.id,1);p.next();
 assert.equal(p.state.song.id,3,'跳过移除的那首');
 p.playSong(library[3],library);assert.equal(p.state.song.id,3,'之后按曲库点歌仍是点的那首');
});
test('换歌单后移除队列里的歌不改动新曲库；插播时记住的续播位置是曲库下标',async p=>{
 const library=[0,1,2,3,4].map(i=>({...track(i,`file:///${i}.wav`),source:'local'})),before=[...library];
 p.adoptQueue(library);p.removeUpcoming(0);p.removeUpcoming(1);assert.deepEqual(library,before);
 p.next();p.next();assert.equal(p.state.song.id,3);
 p.playTransient({...track(-1,'file:///t.wav'),source:'local'});
 assert.equal(p.getResumeIndex(),3,'移除过两首后，队列下标是 1，曲库下标是 3');
 p.next();assert.equal(p.state.song.id,4);
});
test('断网切歌停在这一首等，不跳歌不置灰；恢复后接着放',async p=>{
 const songs=[track(1),track(2),track(3)];let online=false,calls=0;
 p.emptyResolver=p.retryResolver=async t=>{calls++;if(!online)throw new PlaybackResolutionError('网络连接不可用',false,true);return resolved(t)};
 p.playSong(songs[1],songs);await wait(450);
 assert.equal(calls,1);assert.equal(p.state.song.id,2);assert.equal(p.state.failed,false);
 assert.equal(p.state.loading,true);assert.equal(p.getState().playIntent,true);assert.match(p.state.error,/网络断开/);
 online=true;p.retryNetwork();await tick();
 assert.equal(p.state.song.id,2);assert.equal(p.state.playing,true);assert.equal(p.state.error,null);
});
test('播到一半断网，恢复后从断掉的位置接着放；等待中点暂停就不再自动出声',async p=>{
 const songs=[track(1),track(2)];let online=true;
 p.emptyResolver=p.retryResolver=async t=>{if(!online)throw new PlaybackResolutionError('网络连接不可用',false,true);return resolved(t)};
 p.playSong(songs[0],songs);await tick();p.el.currentTime=97;online=false;p.el.fail();await tick();
 assert.equal(p.state.song.id,1);assert.equal(p.state.currentTime,97);assert.equal(p.state.loading,true);
 online=true;p.retryNetwork();await tick();assert.equal(p.el.currentTime,97);assert.equal(p.state.playing,true);
 p.el.currentTime=130;online=false;p.el.fail();await tick();p.toggle();
 assert.equal(p.state.loading,false);assert.equal(p.getState().playIntent,false);
 online=true;p.retryNetwork();await tick();assert.equal(p.state.playing,false,'用户已经按了暂停');
 p.toggle();await tick();assert.equal(p.state.song.id,1);assert.equal(p.el.currentTime,130);assert.equal(p.state.playing,true);
});
test('断网超过 10 分钟停下等用户，不在很久之后突然出声',async p=>{
 const now=Date.now;let clock=now();Date.now=()=>clock;
 try{
  p.emptyResolver=p.retryResolver=async()=>{throw new PlaybackResolutionError('网络连接不可用',false,true)};
  p.playSong(track(1),[track(1),track(2)]);await tick();assert.equal(p.getState().playIntent,true);
  clock+=11*60000;p.retryNetwork();await tick();
  assert.equal(p.getState().playIntent,false);assert.equal(p.state.loading,false);assert.equal(p.state.failed,false);assert.match(p.state.error,/点播放继续/);
 }finally{Date.now=now;}
});
test('本地文件坏了照常跳过，不当成断网',async p=>{
 const songs=[{...track(1,'file:///bad.mp3'),source:'local'},{...track(2,'file:///ok.mp3'),source:'local'}];
 p.emptyResolver=p.retryResolver=async()=>{throw new PlaybackResolutionError('网络连接不可用',false,true)};
 p.playSong(songs[0],songs);await tick();p.el.fail();await wait(450);assert.equal(p.state.song.id,2);
});
test('同一首放过一段后再次断流仍会重取，原地反复断才跳过',async p=>{
 const songs=[track(1),track(2)];p.emptyResolver=p.retryResolver=async t=>resolved(t);
 p.playSong(songs[0],songs);await tick();p.el.currentTime=60;p.el.fail();await tick();
 p.el.currentTime=150;p.el.fail();await tick();assert.equal(p.state.song.id,1);assert.equal(p.el.currentTime,150);
 p.el.currentTime=152;p.el.fail();await wait(450);assert.equal(p.state.song.id,2);
});
test('switchSource 在媒体未就绪时保留 state.currentTime，跨平台切源清空旧音质列表',async p=>{
 const t=track(1,'https://audio.test/a.mp3');
 p.playSong(t,[t]);await tick();
 p.setQualities([{level:'flac',label:'无损'}]);
 p.state.currentTime=77;p.el.currentTime=0;
 p.switchSource('https://audio.test/b.mp3',{quality:'320k',via:{platform:'qq',sourceId:'q1'}});
 assert.equal(p.el.currentTime,77,'el.currentTime 为 0 时应沿用 state.currentTime 落位');
 assert.deepEqual(p.state.qualities,[],'跨平台切源后旧平台音质档位应清空');
});
test('repeat-one 循环重播进入 loading 并启动 stall 保护',async p=>{
 const t=track(1,'https://audio.test/loop.mp3');
 p.setMode('repeat-one');
 p.playSong(t,[t]);await tick();
 p.el.play=()=>new Promise(()=>{});
 p.el.ended=true;p.el.dispatchEvent(new Event('ended'));
 assert.equal(p.state.loading,true,'单曲循环重播缓冲期间应标记 loading');
 assert.equal(p.stallTimer!==null,true,'单曲循环重播必须启动 stallTimer 防网络挂死');
});
test('临时插播期间连续「下一首播放」FIFO 顺播完后接回主队列，且队列快照与移除/点播联动正确',async p=>{
 const songs=[0,1,2,3].map(i=>({...track(i,`file:///${i}.wav`),source:'local'}));
 p.playSong(songs[0],songs);
 const extA={...track(10000001,'file:///a.wav'),source:'local'};
 const extB={...track(10000002,'file:///b.wav'),source:'local'};
 const extC={...track(10000003,'file:///c.wav'),source:'local'};
 p.playTransient(extA);
 p.insertNext(extB);
 p.insertNext(extC);
 assert.equal(p.peekUpcoming().id,10000002,'临时播期间预取应指向插队首曲');
 const snap=p.getQueueSnapshot();
 assert.equal(snap.current.id,10000001);
 assert.deepEqual(snap.upcoming.map(t=>t.id),[10000002,10000003,1,2,3],'快照应拼接临时插队与主歌单待播段');
 p.removeUpcoming(2);
 assert.deepEqual(p.getQueueSnapshot().upcoming.map(t=>t.id),[10000002,10000003,1,3],'临时播期间可移除主歌单待播曲');
 p.next();assert.equal(p.state.song.id,10000002);
 p.next();assert.equal(p.state.song.id,10000003);
 assert.equal(p.peekUpcoming().id,1,'临时插队末曲的预取应接回主歌单下一首');
 p.next();assert.equal(p.state.song.id,1,'播完所有临时插队曲后回到主歌单下一首');
 p.next();assert.equal(p.state.song.id,3,'主歌单已移除的曲目保持跳过');
 // 临时播期间从队列弹窗直接点播主队列曲目
 p.playTransient(extA);
 p.playQueueItem(3);
 assert.equal(p.state.song.id,3,'临时播期间点播队列中的主歌单曲目应正确跳转');
});
let failed=0;
for (const c of cases) { const p=make(); try { await c.run(p); console.log(`通过 ${c.name}`); } catch(e) { failed++; console.log(`失败 ${c.name}: ${e.message}`); } finally { p.stop(); } }
audioPlayer.stop();
fs.rmSync(temp,{recursive:true,force:true});
console.log(`播放回归 ${cases.length-failed}/${cases.length}`);
process.exit(failed ? 1 : 0);
