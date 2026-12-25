import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// 酷狗手机端扫码登录回归：假 http，不联网。依赖 pnpm build:main 产物。
const require=createRequire(import.meta.url);
const api=require('../dist-main/index.cjs');
const {CookieStore,KugouAdapter,KugouLogin,kugouWebSign,kugouMobileSign,parseKugouVip,parseKugouQrStatus,parseKugouTicket,KugouApiError}=api;
const md5=s=>crypto.createHash('md5').update(s).digest('hex');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kugou-regression-'));
let seq=0;
const newStore=cookie=>{const s=new CookieStore(path.join(tmp,`c${++seq}.json`));if(cookie)s.set('kugou',cookie);return s;};
const MOBILE_COOKIE='t=fixture-token; KugooID=42; kg_mid=123456; kg_dfid=fixture-dfid; kg_client=mobile';
const WEB_COOKIE='t=fixture-web-token; KugooID=77; kg_mid=999; kg_dfid=-';
const query=url=>Object.fromEntries(new URL(url).searchParams.entries());
const withoutSig=q=>{const {signature,...rest}=q;return rest;};
const fixed={dfid:'-',mid:'123456',uuid:'-',appid:'1005',clientver:'20489',clienttime:'1700000000',token:'tok',userid:'42',plat:'1'};
const fixedBody=JSON.stringify({userid:'42',token:'tok',total_ver:979,type:2,page:1,pagesize:50});
let passed=0;
async function test(name,fn){await fn();passed++;console.log('通过 '+name);}

await test('网页签名与手机端签名固定输入输出（期望值由 KuGouMusicApi 的 helper 语义独立算出）',()=>{
 assert.equal(kugouWebSign(fixed),'9e91fe588fea0747f9a889d5a92e3d40');
 assert.equal(kugouWebSign(fixed,fixedBody),'2a8b4e734321f8a7de200f89cc793765');
 assert.equal(kugouMobileSign(fixed),'d5d483a6e9963b976e0f46c4f8d0a2fb');
 assert.equal(kugouMobileSign(fixed,fixedBody),'696586fd0b7c0ab5dc80fa656d3e44dd');
});
await test('手机端签名直接拼接，不是旧 androidSign 的 & 拼接',()=>{
 const salt='OIlwieks28dk2k092lksi2UIkp';
 const amp=md5(salt+Object.keys(fixed).sort().map(k=>k+'='+fixed[k]).join('&')+fixedBody+salt);
 assert.notEqual(kugouMobileSign(fixed,fixedBody),amp);
 assert.equal(kugouMobileSign(fixed,fixedBody),md5(salt+Object.keys(fixed).sort().map(k=>k+'='+fixed[k]).join('')+fixedBody+salt));
 // 数字值与字符串值签名一致
 assert.equal(kugouMobileSign({a:1,b:2}),kugouMobileSign({a:'1',b:'2'}));
});
await test('二维码各状态解析：过期 / 等待 / 已扫待确认 / 成功 / 未知',()=>{
 assert.deepEqual(parseKugouQrStatus({data:{status:0}}),{state:'expired'});
 assert.deepEqual(parseKugouQrStatus({data:{status:1}}),{state:'waiting'});
 assert.deepEqual(parseKugouQrStatus({data:{status:2}}),{state:'scanned'});
 const ok=parseKugouQrStatus({data:{status:4,token:'tk',userid:123,nickname:'昵称'}});
 assert.deepEqual(ok,{state:'success',token:'tk',userid:'123',nickname:'昵称'});
 assert.equal(parseKugouQrStatus({data:{status:4,token:'',userid:1}}).state,'unknown');
 assert.equal(parseKugouQrStatus({data:{status:4,token:'tk',userid:0}}).state,'unknown');
 assert.equal(parseKugouQrStatus({status:0,error_code:20006}).state,'unknown');
 assert.equal(parseKugouQrStatus(null).state,'unknown');
});
await test('已有取票据逻辑读得到扫码写入的字段，并识别手机端标记',()=>{
 const t=parseKugouTicket(MOBILE_COOKIE);
 assert.deepEqual({...t},{userid:'42',token:'fixture-token',mid:'123456',dfid:'fixture-dfid',mobile:true});
 assert.equal(parseKugouTicket(WEB_COOKIE).mobile,false);
 assert.equal(parseKugouTicket('KugooID=1'),null);
 assert.equal(parseKugouTicket(''),null);
});
await test('createQr：网页签名、appid=1001、二维码内容带 appid=1005，并本地生成图片',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{calls.push({url,o});return {status:1,error_code:0,data:{qrcode:'fixturekey1001'}}}};
 const login=new KugouLogin(newStore(),http);
 const qr=await login.createQr();
 assert.equal(qr.unikey,'fixturekey1001');
 assert.equal(qr.payload,'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=fixturekey1001');
 assert.match(qr.imageDataUrl,/^data:image\/png;base64,/);
 const u=new URL(calls[0].url);
 assert.equal(u.origin+u.pathname,'https://login-user.kugou.com/v2/qrcode');
 const q=query(calls[0].url);
 assert.equal(q.appid,'1001');assert.equal(q.type,'1');assert.equal(q.plat,'4');assert.equal(q.srcappid,'2919');
 assert.equal(q.qrcode_txt,'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&');
 assert.equal(q.uuid,'-');assert.equal(q.clientver,'20489');
 assert.equal(q.signature,kugouWebSign(withoutSig(q)));
 assert.equal(calls[0].o.headers['User-Agent'],'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi');
 assert.equal(calls[0].o.cookie,'');
 await assert.rejects(()=>new KugouLogin(newStore(),{requestJson:async()=>({status:0,error_code:20006})}).createQr(),/20006/);
});
await test('pollLogin：各状态文案；成功后存 token/userid/mid/dfid 与手机端标记，mid 与取码时一致',async()=>{
 const store=newStore();
 const responses=[{data:{status:1}},{data:{status:2}},{data:{status:0}}];
 const urls=[];
 let phase='create';
 const http={requestJson:async(url)=>{
  urls.push(url);
  if(url.includes('/v2/qrcode'))return {status:1,data:{qrcode:'k1'}};
  if(phase==='success')return {status:1,error_code:0,data:{status:4,token:'new-token',userid:555,nickname:'测试昵称'}};
  return responses.shift();
 }};
 const login=new KugouLogin(store,http);
 await login.createQr();
 const midAtCreate=query(urls[0]).mid;
 assert.equal((await login.pollLogin('k1')).message,'等待扫码…');
 assert.equal((await login.pollLogin('k1')).message,'已扫码，请在手机上确认');
 const q=query(urls[1]);
 assert.equal(new URL(urls[1]).pathname,'/v2/get_userinfo_qrcode');
 assert.equal(q.plat,'4');assert.equal(q.appid,'1005');assert.equal(q.srcappid,'2919');assert.equal(q.qrcode,'k1');
 assert.equal(q.mid,midAtCreate);
 assert.equal(q.signature,kugouWebSign(withoutSig(q)));
 const expired=await login.pollLogin('k1');
 assert.deepEqual(expired,{ok:false,final:true,message:'二维码已过期，请重新生成'}); // final：界面据此停止查询、收起作废的码
 assert.equal(store.has('kugou'),false);
 phase='success';
 const okSession=new KugouLogin(store,http);
 await okSession.createQr();
 const mid2=query(urls[urls.length-1]).mid;
 const done=await okSession.pollLogin('k1');
 assert.equal(done.ok,true);assert.match(done.message,/登录成功/);
 const t=parseKugouTicket(store.get('kugou').cookies);
 assert.deepEqual({...t},{userid:'555',token:'new-token',mid:mid2,dfid:'-',mobile:true});
 assert.equal(store.get('kugou').nickname,'测试昵称');
});
await test('pollLogin 网络异常不抛出也不写入票据',async()=>{
 const store=newStore();
 const login=new KugouLogin(store,{requestJson:async()=>{throw Error('fixture-network')}});
 const r=await login.pollLogin('k');
 assert.equal(r.ok,false);assert.match(r.message,/网络波动/);
 assert.equal(store.has('kugou'),false);
});
await test('getAccount：20017 判过期（loggedIn=false, authStatus=expired）',async()=>{
 const http={requestJson:async()=>({status:0,error_code:20017})};
 const a=await new KugouLogin(newStore(MOBILE_COOKIE),http).getAccount();
 assert.equal(a.loggedIn,false);assert.equal(a.authStatus,'expired');assert.equal(a.error,'酷狗登录已过期，请重新登录');
 const web=await new KugouLogin(newStore(WEB_COOKIE),http).getAccount();
 assert.equal(web.loggedIn,false);assert.equal(web.authStatus,'expired');
});
await test('getAccount：网络异常不判登出（authStatus=unknown，保持已登录）',async()=>{
 const a=await new KugouLogin(newStore(MOBILE_COOKIE),{requestJson:async()=>{throw Error('fixture-network')}}).getAccount();
 assert.equal(a.loggedIn,true);assert.equal(a.authStatus,'unknown');assert.equal(a.userId,'42');assert.equal(a.nickname,'酷狗用户');
});
await test('getAccount：签名错误（20006）等非票据错误码不判过期',async()=>{
 const a=await new KugouLogin(newStore(MOBILE_COOKIE),{requestJson:async()=>({status:0,error_code:20006})}).getAccount();
 assert.equal(a.loggedIn,true);assert.equal(a.authStatus,'unknown');
});
await test('getAccount：核验成功返回真实昵称；无 cookie 为 null；缺票据为 missing',async()=>{
 const http={requestJson:async()=>({status:1,error_code:0,data:{info:[
  {listid:1,name:'别人的收藏',list_create_userid:9,list_create_username:'路人'},
  {listid:2,name:'我喜欢',list_create_userid:42,list_create_username:'真实昵称'}]}})};
 const a=await new KugouLogin(newStore(MOBILE_COOKIE),http).getAccount();
 assert.equal(a.loggedIn,true);assert.equal(a.authStatus,'valid');assert.equal(a.nickname,'真实昵称');assert.equal(a.userId,'42');
 assert.equal(await new KugouLogin(newStore(),http).getAccount(),null);
 const missing=await new KugouLogin(newStore('KugooID=42'),http).getAccount();
 assert.equal(missing.loggedIn,false);assert.equal(missing.authStatus,'missing');
});
await test('getAccount：手机端票据用手机端参数核验',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{calls.push({url,o});return {status:1,data:{info:[]}}}};
 await new KugouLogin(newStore(MOBILE_COOKIE),http).getAccount();
 const q=query(calls[0].url);
 assert.equal(q.appid,'1005');assert.equal(q.clientver,'20489');assert.equal(q.uuid,'-');
 assert.equal(q.signature,kugouMobileSign(withoutSig(q),JSON.stringify(calls[0].o.body)));
});
await test('手机端票据下「我的歌单」请求用手机端参数、手机端签名和手机端请求头',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{calls.push({url,o});return {status:1,error_code:0,data:{info:[
  {global_collection_id:'collection_3_42_7_0',name:'我喜欢',count:12,pic:'http://x/{size}/a.jpg'},
  {listid:5,name:'<b>跑步</b>',songcount:3}]}}}};
 const adapter=new KugouAdapter(http,newStore(MOBILE_COOKIE));
 const lists=await adapter.fetchMyPlaylists();
 assert.deepEqual(lists.map(l=>[l.id,l.name,l.trackCount]),[['collection_3_42_7_0','我喜欢',12],['5','跑步',3]]);
 assert.equal(lists[0].cover,'https://x/400/a.jpg');
 assert.equal(adapter.lastPlaylistError,null);
 const {url,o}=calls[0];
 const u=new URL(url);
 assert.equal(u.origin+u.pathname,'https://gateway.kugou.com/v7/get_all_list');
 const q=query(url);
 assert.equal(q.appid,'1005');assert.equal(q.clientver,'20489');assert.equal(q.uuid,'-');assert.equal(q.plat,'1');
 assert.equal(q.token,'fixture-token');assert.equal(q.userid,'42');assert.equal(q.mid,'123456');assert.equal(q.dfid,'fixture-dfid');
 assert.equal(q.srcappid,undefined);
 assert.match(q.clienttime,/^\d{10}$/);
 assert.deepEqual(o.body,{userid:'42',token:'fixture-token',total_ver:979,type:2,page:1,pagesize:50});
 assert.equal(q.signature,kugouMobileSign(withoutSig(q),JSON.stringify(o.body)));
 assert.notEqual(q.signature,kugouWebSign(withoutSig(q),JSON.stringify(o.body)));
 assert.equal(o.method,'POST');assert.equal(o.cookie,'');
 assert.equal(o.headers['x-router'],'cloudlist.service.kugou.com');
 assert.equal(o.headers['User-Agent'],'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi');
 assert.equal(o.headers.dfid,'fixture-dfid');assert.equal(o.headers.mid,'123456');assert.equal(o.headers.clienttime,q.clienttime);
 assert.equal(o.headers['kg-rc'],'1');assert.equal(o.headers['kg-thash'],'5d816a0');assert.equal(o.headers['kg-rec'],'1');
 assert.equal(o.headers['kg-rf'],'B9EDA08A64250DEFFBCADDEE00F8F25F');
});
await test('网页票据老用户：「我的歌单」保持网页协议（appid=1014 + 网页签名），不崩',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{calls.push({url,o});return {status:1,data:{info:[{listid:9,name:'旧歌单',count:1}]}}}};
 const lists=await new KugouAdapter(http,newStore(WEB_COOKIE)).fetchMyPlaylists();
 assert.equal(lists.length,1);
 const q=query(calls[0].url);
 assert.equal(q.appid,'1014');assert.equal(q.srcappid,'2919');assert.equal(q.clientver,'20000');
 assert.equal(q.signature,kugouWebSign(withoutSig(q),JSON.stringify(calls[0].o.body)));
 assert.equal(calls[0].o.headers['User-Agent'],undefined);
});
await test('status=0 不再静默：返回空的同时记录错误码，20017 标记为票据失效，空歌单与失效可区分',async()=>{
 const expired=new KugouAdapter({requestJson:async()=>({status:0,error_code:20017})},newStore(MOBILE_COOKIE));
 assert.deepEqual(await expired.fetchMyPlaylists(),[]);
 assert.deepEqual({...expired.lastPlaylistError},{code:20017,expired:true});
 const other=new KugouAdapter({requestJson:async()=>({status:0,error_code:20006})},newStore(MOBILE_COOKIE));
 assert.deepEqual(await other.fetchMyPlaylists(),[]);
 assert.deepEqual({...other.lastPlaylistError},{code:20006,expired:false});
 const empty=new KugouAdapter({requestJson:async()=>({status:1,error_code:0,data:{info:[]}})},newStore(MOBILE_COOKIE));
 assert.deepEqual(await empty.fetchMyPlaylists(),[]);
 assert.equal(empty.lastPlaylistError,null);
 const net=new KugouAdapter({requestJson:async()=>{throw Error('fixture-network')}},newStore(MOBILE_COOKIE));
 assert.deepEqual(await net.fetchMyPlaylists(),[]);
 assert.equal(net.lastPlaylistError,null);
});
await test('手机端票据读歌单歌曲：collection 歌单走 pubsongs，手机端签名（无请求体）',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{calls.push({url,o});return {status:1,error_code:0,data:{songs:[
  {hash:'HASHAAA',name:'歌手 - 歌名',singerinfo:[{id:1,name:'歌手'}],albuminfo:{name:'专辑',id:3},timelen:200000}]}}}};
 const adapter=new KugouAdapter(http,newStore(MOBILE_COOKIE));
 const tracks=await adapter.fetchPlaylistTracks('collection_3_42_7_0');
 assert.equal(tracks.length,1);assert.equal(tracks[0].id,'kugou:HASHAAA');assert.equal(tracks[0].title,'歌名');
 const q=query(calls[0].url);
 assert.equal(new URL(calls[0].url).pathname,'/pubsongs/v2/get_other_list_file_nofilt');
 assert.equal(q.global_collection_id,'collection_3_42_7_0');assert.equal(q.begin_idx,'0');assert.equal(q.appid,'1005');
 assert.equal(q.signature,kugouMobileSign(withoutSig(q)));
 assert.equal(calls[0].o.method,undefined);
 const pl=await adapter.fetchPlaylist('collection_3_42_7_0');
 assert.equal(pl.tracks.length,1);assert.equal(pl.platform,'kugou');
});
await test('手机端歌单歌曲接口出错带错误码抛出，fetchPlaylistTracks 返回空而不崩',async()=>{
 const adapter=new KugouAdapter({requestJson:async()=>({status:0,error_code:20017})},newStore(MOBILE_COOKIE));
 assert.deepEqual(await adapter.fetchPlaylistTracks('collection_3_42_7_0'),[]);
 assert.ok(KugouApiError);
});
await test('第四路（手机端网关 /v5/url）：签名是 "k=v" 直接拼接、无请求体，不再是旧 androidSign 的 & 拼接',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{calls.push({url,o});return {status:1,url:['http://cdn.example.invalid/a.mp3','http://cdn.example.invalid/b.mp3'],bitRate:320000}}};
 const adapter=new KugouAdapter(http,newStore(MOBILE_COOKIE));
 const r=await adapter.fetchGateway('HASHAAA','320','999','320','42','fixture-token','123456','fixture-dfid');
 assert.deepEqual({...r},{url:'https://cdn.example.invalid/a.mp3',quality:'320'});
 const {url,o}=calls[0];
 assert.equal(new URL(url).origin+new URL(url).pathname,'https://gateway.kugou.com/v5/url');
 const q=query(url);
 const salt='OIlwieks28dk2k092lksi2UIkp';
 const sorted=Object.keys(withoutSig(q)).sort().map(k=>k+'='+q[k]);
 assert.equal(q.signature,md5(salt+sorted.join('')+salt));
 assert.notEqual(q.signature,md5(salt+sorted.join('&')+salt));
 assert.equal(q.signature,kugouMobileSign(withoutSig(q)));
 assert.equal(q.appid,'1005');assert.equal(q.clientver,'20489');assert.equal(q.token,'fixture-token');assert.equal(q.userid,'42');
 assert.equal(q.hash,'HASHAAA');assert.equal(q.quality,'320');assert.equal(q.srcappid,undefined);
 assert.equal(q.key,md5('HASHAAA'+'57ae12eb6890223e355ccfcb74edf70d'+'1005'+'123456'+'42'));
 assert.equal(o.headers['x-router'],'trackercdn.kugou.com');
 assert.equal(o.headers['User-Agent'],'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi');
 assert.equal(o.cookie,'');
});
await test('第四路：url 为字符串也能取；status 不是 1（如 2 需付费）或没有 url 返回 null；缺票据直接跳过不发请求',async()=>{
 const make=resp=>new KugouAdapter({requestJson:async()=>resp},newStore(MOBILE_COOKIE));
 const ok=await make({status:1,url:'http://cdn.example.invalid/c.flac',bitRate:1000000}).fetchGateway('H','flac','','flac','42','t','1','d');
 assert.deepEqual({...ok},{url:'https://cdn.example.invalid/c.flac',quality:'flac'});
 assert.equal(await make({status:2,url:''}).fetchGateway('H','320','','320','42','t','1','d'),null);
 assert.equal(await make({status:1,url:[]}).fetchGateway('H','320','','320','42','t','1','d'),null);
 let sent=0;
 const none=new KugouAdapter({requestJson:async()=>{sent++;return {}}},newStore(MOBILE_COOKIE));
 assert.equal(await none.fetchGateway('H','320','','320','','','1','d'),null);
 assert.equal(sent,0);
});
await test('会员字段映射（假数据）：非会员 / 普通会员 / 超级会员 / 已过期 / 接口出错',()=>{
 const now=Date.parse('2030-01-01T00:00:00+08:00');
 const free={status:1,error_code:0,data:{is_vip:0,vip_type:0,vip_end_time:'',su_vip_end_time:'',busi_vip:[{is_vip:0,product_type:'',vip_end_time:''},{}]}};
 assert.deepEqual({...parseKugouVip(free,now)},{isVip:false,isSvip:false,vipType:0,expireTime:0});
 const vip={status:1,error_code:0,data:{is_vip:1,vip_end_time:'2030-06-01 12:00:00',su_vip_end_time:'',busi_vip:[{is_vip:1,product_type:'tvip',vip_end_time:'2030-06-01 12:00:00'}]}};
 assert.deepEqual({...parseKugouVip(vip,now)},{isVip:true,isSvip:false,vipType:1,expireTime:Date.parse('2030-06-01T12:00:00+08:00')});
 const svipBusi={status:1,error_code:0,data:{is_vip:1,vip_end_time:'2030-03-01 00:00:00',busi_vip:[{is_vip:1,product_type:'svip',vip_end_time:'2031-01-01 00:00:00'}]}};
 const s1=parseKugouVip(svipBusi,now);
 assert.equal(s1.isVip,true);assert.equal(s1.isSvip,true);assert.equal(s1.vipType,2);assert.equal(s1.expireTime,Date.parse('2031-01-01T00:00:00+08:00'));
 const svipSu={status:1,error_code:0,data:{is_vip:0,su_vip_end_time:'2030-09-09 09:09:09'}};
 const s2=parseKugouVip(svipSu,now);
 assert.equal(s2.isVip,true);assert.equal(s2.isSvip,true);assert.equal(s2.vipType,2);
 const expired={status:1,error_code:0,data:{is_vip:1,vip_end_time:'2029-12-31 23:59:59',su_vip_end_time:'2029-01-01 00:00:00',busi_vip:[{is_vip:1,product_type:'svip',vip_end_time:'2029-01-01 00:00:00'}]}};
 assert.deepEqual({...parseKugouVip(expired,now)},{isVip:false,isSvip:false,vipType:0,expireTime:0});
 assert.equal(parseKugouVip({status:1,error_code:0,data:{is_vip:1}},now).isVip,true);
 assert.equal(parseKugouVip({status:0,error_code:20017},now),null);
 assert.equal(parseKugouVip({status:1,error_code:20006,data:{is_vip:1}},now),null);
 assert.equal(parseKugouVip(null,now),null);
});
await test('getAccount 带会员：手机端票据请求会员接口（手机端签名，不带手机端标识头），字段进 isVip / isSvip / vipType',async()=>{
 const calls=[];
 const http={requestJson:async(url,o)=>{
  calls.push({url,o});
  if(url.includes('/v1/get_union_vip'))return {status:1,error_code:0,data:{is_vip:1,vip_end_time:'2099-01-01 00:00:00',su_vip_end_time:'2099-01-01 00:00:00'}};
  return {status:1,data:{info:[]}};
 }};
 const a=await new KugouLogin(newStore(MOBILE_COOKIE),http).getAccount();
 assert.equal(a.loggedIn,true);assert.equal(a.isVip,true);assert.equal(a.isSvip,true);assert.equal(a.vipType,2);
 const v=calls.find(c=>c.url.includes('/v1/get_union_vip'));
 assert.equal(new URL(v.url).origin,'https://kugouvip.kugou.com');
 const q=query(v.url);
 assert.equal(q.appid,'1005');assert.equal(q.token,'fixture-token');assert.equal(q.userid,'42');
 assert.equal(q.signature,kugouMobileSign(withoutSig(q)));
 assert.equal(v.o.cookie,'');assert.equal(v.o.headers,undefined);
 // 普通会员
 const normal=await new KugouLogin(newStore(MOBILE_COOKIE),{requestJson:async(url)=>url.includes('get_union_vip')?{status:1,error_code:0,data:{is_vip:1,vip_end_time:'2099-01-01 00:00:00'}}:{status:1,data:{info:[]}}}).getAccount();
 assert.equal(normal.isVip,true);assert.equal(normal.isSvip,false);assert.equal(normal.vipType,1);
});
await test('getAccount 会员查询失败（接口错误码 / 网络异常）按非会员处理，登录态不受影响；网页老票据不查会员',async()=>{
 const base={status:1,data:{info:[{listid:2,name:'我喜欢',list_create_userid:42,list_create_username:'昵称'}]}};
 const bad=await new KugouLogin(newStore(MOBILE_COOKIE),{requestJson:async(url)=>url.includes('get_union_vip')?{status:0,error_code:20017}:base}).getAccount();
 assert.equal(bad.loggedIn,true);assert.equal(bad.authStatus,'valid');assert.equal(bad.isVip,false);assert.equal(bad.vipType,0);
 const net=await new KugouLogin(newStore(MOBILE_COOKIE),{requestJson:async(url)=>{if(url.includes('get_union_vip'))throw Error('fixture-network');return base}}).getAccount();
 assert.equal(net.loggedIn,true);assert.equal(net.isVip,false);assert.equal(net.isSvip,false);
 const urls=[];
 const web=await new KugouLogin(newStore(WEB_COOKIE),{requestJson:async(url)=>{urls.push(url);return base}}).getAccount();
 assert.equal(web.loggedIn,true);assert.equal(web.isVip,false);
 assert.equal(urls.some(u=>u.includes('get_union_vip')),false);
});
await test('probeVip：手机端票据走手机端会员接口，会员档位进可选音质',async()=>{
 const http={requestJson:async()=>({status:1,error_code:0,data:{is_vip:1,vip_end_time:'2099-01-01 00:00:00'}})};
 const adapter=new KugouAdapter(http,newStore(MOBILE_COOKIE));
 const v=await adapter.probeVip();
 assert.equal(v.isVip,true);assert.equal(v.isSvip,false);
 assert.deepEqual((await adapter.listQualities()).map(x=>x.level),['128','320','flac','hires']);
});
await test('歌名「歌手1、歌手2 - 歌名」：左边全是这首的歌手才去掉（#211）；不是歌手的「 - 副标题」保留',()=>{
 const f=api.stripKugouFileName;
 assert.equal(f('编的甲、编的乙 - 编的歌','编的甲 / 编的乙'),'编的歌');
 assert.equal(f('Some Band, Other One - Made Up Song','Some Band / Other One'),'Made Up Song');
 assert.equal(f('编的甲 - 编的歌.mp3','编的甲'),'编的歌');
 assert.equal(f('编的歌 - 现场版','编的甲'),'编的歌 - 现场版','左边不是歌手不动');
 assert.equal(f('编的甲、路人 - 编的歌','编的甲 / 编的乙'),'编的甲、路人 - 编的歌','左边有一位不是这首的歌手也不动');
 assert.equal(f('编的甲编的歌','编的甲'),'编的歌','老规则：歌手直接连着歌名');
});
await test('取链手机路由：vip 参数按账号真实会员状态传，不再有 token 就报 vip=1（#387）',async()=>{
 const run=async isVip=>{
  let mobileVip=null;
  const http={requestJson:async url=>{
   if(url.includes('/recharge/roleinfo'))return {data:{is_vip:isVip?1:0,is_svip:0}};
   if(url.includes('getSongInfo.php')){mobileVip=new URL(url).searchParams.get('vip');return {url:'http://fixture/m.mp3',bitRate:128};}
   return null;
  }};
  const r=await new KugouAdapter(http,newStore(WEB_COOKIE)).fetchSongUrl('ABCDEF0123456789ABCDEF0123456789');
  return {mobileVip,url:r?.url};
 };
 const free=await run(false);
 assert.equal(free.mobileVip,'65530','非会员账号不得报 vip=1');
 const vip=await run(true);
 assert.equal(vip.mobileVip,'1','会员账号照常报 vip=1');
 assert.ok(vip.url?.endsWith('//fixture/m.mp3'),'会员账号能拿到手机路由的地址');
});
await test('判档按真实文件（#448）：816k FLAC 不再标 320k；码率缺失的 .flac 标无损；Hi-Res 只认 24 bit 级码率',()=>{
 const L=api.kugouActualLevel;
 assert.equal(L('https://x.invalid/a.flac',816000,'flac'),'flac');
 assert.equal(L('https://x.invalid/a.flac',0,'flac'),'flac','网关回 bitRate 0 的真 FLAC 以前标成空串');
 assert.equal(L('https://x.invalid/a.flac',0,'hires'),'hires');
 assert.equal(L('https://x.invalid/a.flac',900,'hires'),'flac','Hi-Res 档 hash 拿到 16 bit 照实标无损');
 assert.equal(L('https://x.invalid/a.flac',2300000,'hires'),'hires');
 assert.equal(L('https://x.invalid/a.mp3',320000,'flac'),'320');
 assert.equal(L('https://x.invalid/a.mp3',128,'320'),'128');
 assert.equal(L('https://x.invalid/a.mp3?k=1',0,'128'),'128');
 assert.equal(L('https://x.invalid/a.mp3',0,'flac'),'320','MP3 最高 320k');
 assert.equal(L('https://x.invalid/a',0,'hires'),'');
 assert.equal(L('not a url',0,'320'),'320');
});
await test('取链请求 Hi-Res：每个 hash 按自己那一档要（hires→high、无损→flac），Hi-Res 拿不到降到无损（#448）',async()=>{
 const seen=[];
 const http={requestJson:async url=>{
  const u=new URL(url);
  if(u.hostname==='gateway.kugou.com'&&u.pathname==='/v5/url'){
   const q=u.searchParams;seen.push(q.get('hash')+':'+q.get('quality'));
   return q.get('hash')==='SQHASH'&&q.get('quality')==='flac'?{status:1,url:'http://cdn.example.invalid/s.flac',bitRate:0}:{status:0,error_code:20010};
  }
  return null;
 }};
 const r=await new KugouAdapter(http,newStore(MOBILE_COOKIE)).fetchSongUrl('BASEHASH',undefined,'hires',{resHash:'RESHASH',sqHash:'SQHASH',hqHash:'HQHASH'});
 assert.equal(r.url,'https://cdn.example.invalid/s.flac');assert.equal(r.quality,'flac');
 assert.ok(seen.includes('RESHASH:high'),'Hi-Res 档按酷狗的叫法 high 要');
 assert.ok(!seen.some(x=>x.endsWith(':hires')),'不再把无效的 hires 传给网关');
 assert.ok(!seen.some(x=>x.startsWith('HQHASH')||x.startsWith('BASEHASH')),'无损拿到就不再往下试');
});
await test('取链没指定档位：保持旧行为，每个 hash 都按 320 要（#448 不改新用户的起播路径）',async()=>{
 const seen=[];
 const http={requestJson:async url=>{
  const u=new URL(url);
  if(u.hostname==='gateway.kugou.com'&&u.pathname==='/v5/url'){seen.push(u.searchParams.get('quality'));return {status:1,url:'http://cdn.example.invalid/r.mp3',bitRate:320000};}
  return null;
 }};
 const r=await new KugouAdapter(http,newStore(MOBILE_COOKIE)).fetchSongUrl('BASEHASH',undefined,undefined,{resHash:'RESHASH'});
 assert.equal(r.quality,'320');
 assert.ok(seen.length>0&&seen.every(x=>x==='320'));
});
await test('歌单歌曲带上各音质 hash（relate_goods 4 / 5 / 6 = 320k / 无损 / Hi-Res）和歌曲编号',()=>{
 const t=api.mapKugouPlaylistTrack({hash:'H128',name:'编的甲 - 编的歌',singerinfo:[{id:1,name:'编的甲'}],album_id:'11',mixsongid:22,relate_goods:[{level:2,hash:'H128'},{level:4,hash:'H320'},{level:5,hash:'HSQ'},{level:6,hash:'HRES'}]});
 assert.equal(t.extra.hqHash,'H320');assert.equal(t.extra.sqHash,'HSQ');assert.equal(t.extra.resHash,'HRES');assert.equal(t.extra.mixSongId,'22');
 const bare=api.mapKugouPlaylistTrack({hash:'H',name:'编的歌'});
 assert.equal(bare.extra.sqHash,'','没有 relate_goods 时留空');
});
const v5=(reply,seen=[])=>({seen,requestJson:async url=>{
 const u=new URL(url);
 if(u.pathname==='/v1/get_union_vip')return {status:1,error_code:0,data:{is_vip:0}};
 if(u.pathname!=='/v5/url')return null;
 seen.push(Object.fromEntries(u.searchParams));return reply(Object.fromEntries(u.searchParams));
}});
await test('取链两路网关都传歌曲编号，不再拿专辑编号顶替；没有编号时传空',async()=>{
 const http=v5(()=>({status:2,fail_process:['pkg','buy']}));
 await new KugouAdapter(http,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','11','128',{mixSongId:'22'});
 assert.deepEqual(http.seen.map(q=>q.appid).sort(),['1005','1014']);
 assert.ok(http.seen.every(q=>q.album_audio_id==='22'&&q.album_id==='11'));
 const none=v5(()=>({status:2}));
 await new KugouAdapter(none,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','11','128',{});
 assert.ok(none.seen.length&&none.seen.every(q=>q.album_audio_id===''));
});
await test('网页网关的 url 是候选数组也能取',async()=>{
 const http=v5(q=>q.appid==='1014'?{status:1,url:['http://cdn.example.invalid/w.flac','http://cdn.example.invalid/x.flac'],bitRate:900000}:{status:0});
 const r=await new KugouAdapter(http,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','11','flac',{mixSongId:'22',sqHash:'SQ'});
 assert.equal(r.url,'https://cdn.example.invalid/w.flac');assert.equal(r.quality,'flac');
});
await test('要付费：回 PAYMENT_REQUIRED；非会员高档被拒后直接试标准档，标准档免费就照放',async()=>{
 const extra={mixSongId:'22',hqHash:'HQ',sqHash:'SQ',resHash:'RES'};
 const all=v5(()=>({status:2,fail_process:['pkg','buy']}));
 const no=await new KugouAdapter(all,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','11','hires',extra);
 assert.equal(no.url,'');assert.equal(no.code,'PAYMENT_REQUIRED');
 assert.deepEqual([...new Set(all.seen.map(q=>q.hash))],['RES','BASE']);
 const base=v5(q=>q.hash==='BASE'?{status:1,url:['http://cdn.example.invalid/b.mp3'],bitRate:128000}:{status:2,fail_process:['pkg','buy']});
 const ok=await new KugouAdapter(base,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','11','flac',extra);
 assert.equal(ok.quality,'128');
 const gone=v5(()=>({status:0,error_code:20010}));
 assert.notEqual((await new KugouAdapter(gone,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','11','flac',extra)).code,'PAYMENT_REQUIRED','不是付费原因不乱说');
});
await test('曲目缺高音质信息（旧歌单 / 整合歌单 / 中途切来）：先补查再取，查一次就记住；查不到照旧放标准',async()=>{
 let lookups=0,okLookup=true;
 const http={requestJson:async(url,o)=>{
  const u=new URL(url),q=u.searchParams;
  if(u.pathname==='/v2/get_res_privilege/lite'){lookups++;assert.equal(o.body.resource[0].hash,'BASE');assert.equal(q.get('signature'),kugouMobileSign(withoutSig(query(url)),JSON.stringify(o.body)));
   return okLookup?{status:1,data:[{album_audio_id:77,relate_goods:[{level:2,hash:'BASE'},{level:5,hash:'SQ'},{level:6,hash:'RES'}]}]}:{status:0};}
  if(u.pathname!=='/v5/url')return null;
  if(okLookup)assert.equal(q.get('album_audio_id'),'77');
  return {status:1,url:['http://cdn.example.invalid/'+q.get('hash')+(q.get('hash')==='BASE'?'.mp3':'.flac')],bitRate:q.get('hash')==='BASE'?128000:q.get('hash')==='RES'?1700000:900000};
 }};
 const a=new KugouAdapter(http,newStore(MOBILE_COOKIE));
 assert.equal((await a.fetchSongUrl('BASE',undefined,'flac',undefined)).quality,'flac');
 assert.equal((await a.fetchSongUrl('BASE',undefined,'hires',{albumId:'1'})).quality,'hires');
 assert.equal(lookups,1);
 okLookup=false;
 assert.equal((await new KugouAdapter(http,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE',undefined,'flac',{})).quality,'128');
});
await test('切到酷狗时把同曲其他专辑版本也当候选：非会员先试免费的，会员照旧按匹配程度，对不上的版本不收',async()=>{
 const row=(hash,priv,extra={})=>({FileHash:hash,SongName:'编的歌',SingerName:'编的甲',AlbumName:'编的专辑',Duration:200,Privilege:priv,MixSongID:hash,...extra});
 const run=async vip=>{
  const tried=[];
  const http={requestJson:async url=>{
   const u=new URL(url);
   if(u.pathname==='/song_search_v2')return {data:{lists:[row('PAID',10,{Grp:[row('LIVE',0,{SongName:'编的歌 (Live)'}),row('FREE',0,{AlbumName:'另一张'})]})]}};
   if(u.pathname==='/v1/get_union_vip')return {status:1,error_code:0,data:{is_vip:vip?1:0}};
   if(u.pathname==='/v5/url'){const h=u.searchParams.get('hash');tried.push(h);return vip||h!=='PAID'?{status:1,url:['http://cdn.example.invalid/'+h+'.mp3'],bitRate:128000}:{status:2,fail_process:['pkg','buy']};}
   return null;
  }};
  const a=new KugouAdapter(http,newStore(MOBILE_COOKIE));await a.probeVip();
  const r=await new api.SongResolver({kugou:a},()=>{}).resolveOnPlatform({id:'n',title:'编的歌',artist:'编的甲',artists:['编的甲'],album:'编的专辑',cover:'',duration:200,platform:'netease',sourceId:'1',originalUrl:'',fallbackUrl:''},'kugou','128');
  assert.ok(!tried.includes('LIVE'));
  return r.sourceId;
 };
 assert.equal(await run(false),'FREE');
 assert.equal(await run(true),'PAID');
});
await test('多路抢答：只给 128k 的手机页先到，也等无损那一路；其余都没有才用 128k，且不久等',async()=>{
 const run=async mode=>{
  const http={requestJson:async url=>{
   const u=new URL(url);
   if(u.pathname.includes('getSongInfo'))return {url:'http://cdn.example.invalid/m.mp3',bitRate:128};
   if(u.pathname==='/v5/url'){if(mode==='挂住')return new Promise(()=>{});await new Promise(r=>setTimeout(r,60));return mode==='有'?{status:1,url:['http://cdn.example.invalid/s.flac'],bitRate:0}:{status:0};}
   return null;
  }};
  const s=Date.now(),r=await new KugouAdapter(http,newStore(MOBILE_COOKIE)).fetchSongUrl('BASE','1','flac',{sqHash:'SQ',mixSongId:'2'});
  return [r.quality,Date.now()-s];
 };
 assert.equal((await run('有'))[0],'flac');
 assert.equal((await run('无'))[0],'128');
 const [q,ms]=await run('挂住');assert.equal(q,'128');assert.ok(ms<1000,`等了 ${ms}ms`);
});
await test('手动切到酷狗遇到付费歌，解析结果带 PAYMENT_REQUIRED',async()=>{
 const r=new api.SongResolver({kugou:{fetchSongUrl:async()=>({url:'',playable:false,code:'PAYMENT_REQUIRED'})}},()=>{});
 const x=await r.resolveOnPlatform({id:'k',title:'编的歌',artist:'编的甲',artists:['编的甲'],album:'',cover:'',duration:200,platform:'kugou',sourceId:'H',originalUrl:'',fallbackUrl:''},'kugou','flac');
 assert.equal(x.code,'PAYMENT_REQUIRED');assert.equal(x.url,'');
});
fs.rmSync(tmp,{recursive:true,force:true});
console.log(`酷狗登录回归全部通过：${passed} 项`);
