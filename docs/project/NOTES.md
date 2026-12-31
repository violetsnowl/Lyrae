# Music Nebula — 踩坑记录与待办

## 已知坑（遇事优先查这里）

- **打包裁剪依赖目录时切勿删掉 `kuromoji/src/`（2026-12-27，#492）**：`kuromoji/package.json` 的 Node 入口是 `"main": "./src/kuromoji.js"`（`build/` 仅是浏览器包），删掉 `src/` 会导致打包后日语罗马音转写报 `Cannot find module`。`scripts/package-app.mjs` 的 `trimBloatInDeps` 只裁 `{test,demo,example}` 并保留 `src/` 与 `dict/`；同时凡修改 `build/app-deps/package.json` 必须同步更新 `build/app-deps/package-lock.json`，否则打包阶段的 `npm ci --omit=dev` 立刻失败。
- **外部曲目 ID 不可落进 `<= -10000` 区间（2026-12-29，#493）**：`App.tsx` 会话记忆用 `(playerState.song?.id ?? 0) <= -10000` 过滤星流推荐曲不落盘；给歌手页、专辑页和全网搜索曲目分配外部 ID 若取大负数，会导致插播歌重启后无法恢复。统一走 `src/lib/externalTrack.ts`（歌单内已有则复用原下标，否则走 `10_000_000+` 稳定递增映射池）即可同时避开曲库下标、`-1` 与 `<= -10000`。
- **`WhatsNew` 更新卡的 `blocked` 不得包含 `showFoyer`，且 `ui-playback-regression.cjs` 需配 `.md` loader（2026-12-27～29，#491/#493）**：老用户升级重启时门厅仍在，更新卡必须能在门厅之上弹出（`qa.cjs` 明确断言）；`scripts/ui-playback-regression.cjs` 若直接引入会间接导入 `CHANGELOG.md?raw` 的组件（如 `OverlayStack`），esbuild `loader` 必须带 `'.md': 'text'`。

- **挂载 DOM 引擎的容器 JSX `className` 必须写齐引擎命令式添加的类名（2026-12-27，#487）**：`LyricEngine` 构造时只调一次 `host.classList.add('lc-root', 'lw')`，`LyricColumn.tsx` 此前 JSX 只写了 `lc-root ${className}` 漏了 `lw`。只要切歌冷取词超过 250ms，`ListenSpace` 动态增删 `.is-arrive` 就会触发 React 重写整串 `div.className`，永久冲掉 `lw`，令 `lyric-words.css` 扫光规则全部失配、歌词退化成纯白逐行直到卸载重挂。以后凡是同时由 React 控制动态 `className` 与由纯 DOM 引擎挂类的宿主节点，所有静态基类必须一并写进 JSX。

- **Cloudflare Email Sending（`env.EMAIL.send`）投递踩坑（2026-12-17，#444–#445）**：
  - **`EmailAddress` 对象必须带字符串 `name`**：`infra/feedback-worker/index.js` 传 `to: [{ email: toEmail }]` 时未写 `name`，Cloudflare 运行时报错 `Incorrect type for the 'name' field on 'EmailAddress': the provided value is not of type 'string'`。传 `{ email, name: 'Lyrae' }`（非空字符串）即可。
  - **文本附件不要传 Base64 字符串**：Cloudflare Email Sending 会对 `string` 类型的 `attachment.content` 再做一层 Base64 编码；预先编码后收件人下载 `lyrae-main.log` 会变成一整行 Base64 文本（`4oCm4oCm...`）。改为直接传 `new TextEncoder().encode(logText)`（UTF-8 `Uint8Array`），收件人下载即直接可读。

- **酷狗取链按歌曲编号核对权限（2026-12-21，#452）**：
  - 网关 `/v5/url` 的 `album_audio_id` 要填 `mixsongid`，专辑编号另走 `album_id`。填错时结果不可信：免费歌可能被拒，付费歌可能误放。没有编号就传空，别拿专辑编号顶替。
  - 歌单接口没有 `SQFileHash` 这类字段，各音质在 `relate_goods`（`level` 4 / 5 / 6 = 320k / 无损 / Hi-Res）；`privilege` 10 是要付费，同一首各档位可以不同。
  - 曲目只剩标准档 hash 时，用 `/v2/get_res_privilege/lite`（`x-router: media.store.kugou.com`）按 hash 补查各档 hash，约 30ms。改映射只影响新导入的歌，已存的歌单要靠它兜住。
  - 搜索结果的 `Grp` 是同曲其他专辑版本，主条目要付费时里面常有免费的同一录音；只看主条目会误判成整首都要付费。
  - 四路抢答不能谁先到用谁：手机页那一路（`getSongInfo.php`）不管要哪档都只给 128k，偶尔先到就把无损丢了。这类问题单跑一次看不出来，要重复取同一首。
  - 排查「酷狗总换源」先看 `fail_process`：含 `pkg` / `buy` 就是要会员或购买，不是我们取不到。

- **安装包冒烟要传绝对路径**（2026-12-17，0.9.4 发版）：`node scripts/package-smoke.cjs ../lyrae-build/dist/win-unpacked/Lyrae.exe` 用相对路径时，读 `app.asar` 的三项（kuromoji、解灰闸、node-librespot 加载）会失败——它们由 `package-smoke-asar.cjs` 在另一个工作目录里起的子进程执行，相对路径解析不到。传 `E:/CUFE/vibecoding/lyrae-build/dist/win-unpacked/Lyrae.exe` 即 23 项全过。
- **音质标签必须看真实文件（2026-12-17，#448）**：
  - **酷我取链接口只回 `code / msg / url`，没有任何码率或格式字段**：拿请求档位当标签必然虚标（非会员请求 320k / flac 拿到的是同一个 128k MP3）。现在按地址扩展名 + `Content-Range` 总字节 ÷ 时长判（`kuwoActualLevel`）；旧的完整性下限「请求档位码率 × 0.4」恰好让 128k 文件混过 320k 档，改成按实际格式核对（MP3 至少 128k 的七成、FLAC 至少 360k）。
  - **酷狗网关的 Hi-Res 档叫 `high`**（和 `highbitrate` / `highfilesize` 一致），传 `hires` 四路全回 `error_code 20010`；而且每个候选 hash 要按它自己那一档要（Res → `high`、SQ → `flac`、HQ → `320`、原 hash → `128`），以前一律带请求档位，请求 Hi-Res 时整首取不到——别的平台偏好「超清母带」映射成 `hires` 兜底到酷狗时也一样。没指定档位时仍按旧行为每个 hash 都要 320，不拖慢新用户起播。
  - **酷狗按码率判无损要放宽**：16 bit / 44.1 kHz FLAC 平均只有 700–1000k，旧的 `≥ 900k` 门槛把它标成 320k；网关对部分歌回 `bitRate: 0`，要看扩展名。判档统一走 `kugouActualLevel`。
  - 核验脚本做法同 #429：资料副本（只留要测的平台，先删 `spotify`）、每档取一次地址只读前 64 KB、间隔 3 秒，副本与临时包用完即删。
- **日志里的 `Failed to construct 'URL': Invalid URL (renderer_init:2)` 只出现在开发版**（2026-12-17 查）：`main.log` 里 20 次全部在 `packaged=false` 的启动之后约 5 秒，正式版 26 次启动一次都没有；位置是 Electron 自带的渲染层初始化脚本 `renderer_init`（压缩成一行，所以是第 2 行），不是我们的代码，推测是开发版才跑的 Electron 安全提示检查对某个资源地址解析失败。用户不会遇到，不修；反馈日志里看到它可以忽略。

- **顶部搜索与玻璃过渡踩坑（2026-12-13，#439–#440）**：
  - **含玻璃（`backdrop-filter`）子元素的容器不要做 `opacity: 0 → 1` 过渡**：Chromium 合成器中，祖先 `opacity < 1` 会建 Backdrop Filter Root 阻断背景采样；`.edge-top`（顶栏滑落）和 `.gooey-bubble`（展开左侧放大镜泡泡）此前做 `opacity` 淡入，导致滑入/展开途中显得完全通透、到达终点 `opacity` 归 1 那一帧才“啪”地接通模糊与折射（肉眼像突然雾成磨砂）。解法：外层始终保持 `opacity: 1`，收起态靠移出视口外 / `scale: 0` + `visibility: hidden` 收藏；`TopBar` 本地导入球的 `useGlass` 也改为常驻注册（隐藏时不绘制）。
  - **原生自绘壳顶部浮层不可叠在 36px 拖拽顶带上**：原 `y = 8px` 落位有 70% 与 `.wb-drag` 重合，既易在拖拽带边缘丢失点击 / 点不到 `×`，在 macOS 全屏下还会被系统顶部白菜单栏直接盖死；且 `.wb-sensor` 唤起瞬间立刻 `pointer-events: none` 会导致滑出途中鼠标微动掉进 `.wb-drag` 触发 300ms 误收。现行做法：`.edge-top` 用 `top: 0; padding-top: 44px; min-width: 180px; -webkit-app-region: no-drag` 形成视觉全透明的隐形鼠标通道，配合 420ms 滑出保护窗与外部 `pointerdown` / `focusout` 一帧后评估收起（防止点击外部后鼠标不动导致顶栏僵住）。
  - **搜索胶囊外层不可用 `<button>` 嵌套 `<input>` 与清空 `<button>`**：非法嵌套会引发点击与焦点冲突；外层改 `<div>`（折叠态 `role="button"` + 回车/空格展开），清空按钮与下拉的「展开全部」按钮均须在 `onPointerDown` 调 `preventDefault()` 避免点击瞬间令输入框先失焦。

- **海外 / 车机出声真机实测（2026-12-08，#428）**：
  - **Spotify 拒发音频密钥（`audio key unavailable … AesKey`）是账号级限制**：会话 3–6 秒能建好，但每首要密钥都被拒；librespot 上游 #1649 未解，社区报告多见于 2024 年底后注册与家庭 / Duo 共享账号，Folia 用同一个号登录后自检给出同样结论。别再当网络抖动重连（以前就是这样把 7 秒主源预算耗光，才退成网易云游客试听）。现在登录后自检一次（`SpotifyAudioService.checkDirectPlay`，三首公开曲目轮流要一次密钥、不读音频），`refused` 记 30 分钟、播放立刻转兜底。**#426 至今没有用任何能出声的真实 Premium 号验收过**。
  - **汽水车机 `/media/mget/` 现在对所有曲目都不返回 `player_info`**：新授权号、用户真实授权副本、随机设备匿名三种身份，连 `commerce_info.playable_condition` 为 `1 == 1` 的免费歌都没有，`risk_info.risk_result` 均为 2；参考实现 qishui-music-api 的请求（公共令牌读、同样 body）与我们一致，签名读对这个接口回 28001003。11-29 验收时还能出声，原因待查（服务端改动或按出口 IP 风控都有可能）。用户同号在 Folia 里也全部失败（「汽水未返回音频」）。**#430 结案**：用户把账号升到 SVIP、重新登录后复测（日志 13:02 起每首仍 `NO_SOURCE`；主对话用升级后的号直接请求，免费歌与 SVIP 歌都没有 `player_info`），判定为汽水服务端收紧了车机出声。注意车机授权里存的会员快照仍是「非会员」（授权那一刻存的，重新登录汽水账号不会刷新它，要重扫车机授权），但免费歌也拿不到，所以与会员无关。以后汽水用户反馈能放了，先用 `[QishuiCar] 取链失败` 日志和单曲 `/media/mget/` 看 `player_info` 是否回来。
  - **音质档位要看真实文件，别信自己的标记**（#429 记录，#430 修波点）：波点请求无损时接口回 `format: mp3, bitrate: 320`，适配器却按请求档位标 `flac`，界面显示「无损」；#430 起按 `bodianActualLevel` 标实际档位，「无损」只在真拿到过 FLAC 时才列。核验办法：同一首按各档取一次地址，只读前 64 KB 看文件头（`fLaC` / MP3 帧头码率）与 `Content-Range` 总大小；脚本思路见 #429。#448（2026-12-17）已逐家核验：网易云、QQ、波点属实，酷我（直接用请求档位当标签）和酷狗（`≥ 900k` 才算无损）有虚标，已改为按真实文件标，详表见 PLATFORM_MATRIX「音质档位真伪核验」。会员歌另有 `playable_condition: membership_type == 'svip'`。#428 起车机取链失败码写进日志（`[QishuiCar] 取链失败：not-playable`）。
  - **取链日志以前被 #146 整段去掉了内容**（只剩 `[SongResolver]` 标题），#428 恢复：那段 JSON 只有平台、各阶段耗时与结果码，不含歌名、账号、地址。排查播放问题先看它：`fetch / spotify / TIMEOUT` 是主源超时，`availability / <平台> / NO_SOURCE` 是平台没给音源。
  - **`pnpm qa`「穿行·空间歌词」偶发 `covers: 0`**（2026-12-08 结项时一次）：其余指标全正常，只是取样时隧道里还没有加载完的封面；重跑通过（`covers: 1`）。当时本机同时开着一个测试实例。再出现就要查封面加载与取样时机，别只靠重跑。
  - **开发版用独立资料目录测试**：`pnpm exec electron . --user-data-dir=<仓库外目录>`。别用 `pnpm desktop -- --user-data-dir=…`：pnpm 会把 `--` 原样传给 Electron，开关被当成普通参数，照样读真实资料（启动行的 `userData=` 可核对）。

- **后端清算踩坑沉淀（2026-11-28，#321–#325）**：
  - **Spotify 公开 Web API（`/v1/search`、`/v1/albums`）对桌面客户端令牌恒 429**：不止 `/v1/me`，搜歌和搜专辑同样 429；所有搜索、专辑与歌手总览现已迁至 `api-partner.spotify.com/pathfinder/v2/query`（`QUERY_HASH` 在 `spotifyAdapter.ts`）。若未来 Spotify 轮换某个 hash，从 `open.spotify.com` 首页和 `xpui-routes-search.*.js` 提取新 hash 更新即可。
  - **Spotify 原生出声（`#426`，`@lox-audioserver/node-librespot` 0.5.1）**：① 0.5.1 含 `win32-x64-msvc`、`darwin-arm64`、`linux-x64-gnu`、`linux-arm64-gnu` 预编译，**无 `darwin-x64`**（Intel Mac 自动回落兜底）；② 安装/打包必须设 `LOX_LIBRESPOT_SKIP_BUILD=1`（`pnpm-workspace.yaml` 已置 `allowBuilds: false`），避免无预编译架构触发 Rust 编译；③ `package-app.mjs` 只保留目标平台 prebuild 并放行 `isAllowedNativeAddon()` 白名单，`asarUnpack` 必须包含 `node_modules/@lox-audioserver/node-librespot/**`；④ 旧登录用户缺 `streaming` scope 时需退出 Spotify 重授权一次；⑤ `librespot` 连 Access Point 走直连 TCP（不走 HTTP 系统代理，但 TUN 正常），音频 CDN 走标准 fetch。
  - **酷狗 `singer/album` 封面必须用 `a.imgurl` 替换 `{size}`**：不要硬拼 `imge.kugou.com/msoft/480/{id}.jpg`（全 404）；真实字段是 `imgurl`（`stdmusic/{size}/...`），用 `kugouCoverUrl(a.imgurl, 400)` 稳定 200。
  - **适配器加高音质别忘了同步 `SongResolver.LEVELS`**：`#229` 改了 `kuwoAdapter` 支持 `flac/320/128`，但 `SongResolver.LEVELS.kuwo` 仍写死 `['128']`，导致高档请求在进适配器前就被 `mapQualityTo` 截断；以后调音质档位两处必须一起改。
  - **Apple Music 页面引擎白名单不可对 `library-songs` 放行 `editorialNotes`**：`applemusic-engine-regression` 明确校验资料库曲目剥离 `editorialNotes`；扩展目录歌手/专辑字段时必须限定 `out.type === 'artists' || out.type === 'albums'`。
  - **汽水登录后 PC 评论/详情实测封板**：即使带用户真实登录 Cookie 与 `pcParams`，`/luna/pc/comments` `count` 仍为 `0`，`/luna/pc/track_v2` 与 `/luna/pc/search/track` 无 `a_bogus` 签名回空体；评论/详情固定走网易云/QQ 兜底，搜歌走 volcengine 公开目录（UA `MusicNebula/1.0` 实测可用）。
  - **手动单平台切换不能直接复用后台 5 平台兜底的紧超时与熔断**（`#324`）：`POLICY.searchMs = 1600ms` 适合 5 家并发竞速，但 QQ `client_search_cp` 常在 1.3–2.5s，`resolveOnPlatform` 直接复用 1600ms 且不重搜会导致手动切 QQ 频发超时且被静默归为无源；手动单平台应给足单路预算（`totalMs >= 10s`、`searchMs >= 4s` + 1 次重搜、`candidateMs >= 4.5s`）、绕过后台兜底熔断，并在 UI 弹层原地显示 `切换中… / 无整曲 / 超时` + 居中轻提示，避免弹层直接关掉让用户误以为按钮点不动。
  - **中文演出场次括注常以城市站名结尾，不能只靠 `CJK_VERSION_END` 末尾锚定拦截**（`#325`）：波点《孤勇者 (2023 FEAR and DREAMS世界巡回演唱会上海站)》恰好 256s 与原版同长，因「演唱会」不在括注末尾而绕过版本门禁顶替了需会员的原版；`CJK_LIVE_EVENT` 现对「演唱会/巡演/巡回/音乐节/音乐会/跨年晚会/春晚」等场次词全段匹配拦截。
  - **YouTube Music 直出音频实测封板结论（2026-11-28，#326）**：实测 `youtubei/v1/player` 各客户端——`TVHTML5 + OAuth + real sts` 返回 `UNPLAYABLE`（需 BotGuard / PO Token），`ANDROID_VR 1.71` 全走 `signatureCipher` 轮换 JS 签名，`IOS 20.10.4` 虽给 5 条直链且前 512KB / 1MB 范围请求 206，但 **满 1,048,576 字节（约 60 秒）后所有 Range（含 tail）全部 403**（GVS PO Token 强制拦截）。不做反爬绕过，也不上线 60 秒断流半成品；保持跨平台兜底，如未来要播纯海外曲只能评估内嵌官方播放器等合规路线。

- **歌词「同一句显示两遍」先查 yrc 里是不是有两份逐字**（2026-11-26，#285）：缓存的 `lines` 每句一份不代表界面每句一份——跨源补逐字可能把本平台和补充来源（AMLL）的同一句逐字都留在 `yrc` 里，开始时间只差几十毫秒。凡是「本行已有逐字吗 / 这两行是同一句吗」的判断，时间窗口要和配对用的 `PAIR_WINDOW_MS`（1.2 秒）一致并按顺序配对，别再写死 250ms：网易云普通行常比自己的逐字早 1 秒多。前端合并逐字也要保证一句正文只认一份。
- **新增任何逐字歌词视图都必须给当前句 `.u` / `.u .ch` 挂 `will-change: transform` 并对时钟做单调保护**（2026-12-02，#372；此前听音空间、版面 `#243` 已踩过两次）：只给外层轨道挂 `will-change: transform` 不够，不给当前句每个 `.u` / `.u .ch` 独立合成层，Chromium 仍会把每个字的 `translate3d` 浮起对齐到整像素，慢歌波浪会一格一格跳；且时钟外推在音频读数回落 `< 0.15s` 时须保持单调不回退（同 `LyricColumn.tsx`），并避免在带 `background-clip: text` 扫光的逐字句上叠 `text-shadow`。
- **逐字歌词独立空白词块不可按 `!word.trim()` 或 `span > 0` 直接丢弃**（2026-12-02，#371）：QQ QRC（如 ` (40240,0)`）、酷狗 KRC（`<470,0,0> `）、部分网易云 YRC 及酷我 LRCX 会把英文/日文词间空格编码成独立空白词块（时长常为 0）或后一词的前置空格。`timedLines()`、`parseKuwoLyric()` 与前端 `parseYrcText()` 现均在时长过滤前将独立空白与词首空白归并到前一词末尾，行末词统一 `trimEnd()`（不造行首空词、不重复叠加空格），歌词缓存 `CACHE_SCHEMA` 同步升至 v8。
- **英文逐字粘词先比字母数字**（同上）：网易云部分逐字把「, 」整个丢了（`souls` 后直接 `but`），逐字拼起来与正文差一个逗号。照正文还原空格时只比字母和数字（`alignLoose`），别要求一字不差。查歌词显示问题可用 esbuild 把 `src/lib/lyrics.ts` 的 `normalizeLyricLines` 打包，对 `%APPDATA%\music-nebula\lyric-cache.json` 的副本批量跑。
- **版面转场替身要跟着「被副本覆盖」的版式走**（2026-11-26，#282）：色场里的字是色块那份副本（深墨），转场替身照原文克隆就是浅色，飞行时色块又在淡入，看着像浅字透过色块、露出星云，落地才变深。排查时别先怀疑层级 / 合成层（关 `will-change` 无效）：逐帧读原文与副本的 `opacity`，两者都是 0 就说明画面上是替身。以后新增「另有一份副本盖在原文上」的版式，漫游 ↔ 版面（`LyricPage` 的 `ctxF`）和版面 ↔ 听音空间（`FlySide.ink`）两条转场都要补。
- **QA 量字口径要覆盖播放条与页码**（2026-11-25，#278 / #279）：只量 1600 × 900 画幅时，压进播放条、压住页码量不出来（真实审计斜线 25 首里 14 首压条）。`bounds()` 现在报 `bar` / `no`，`pnpm qa` 判红；有意沉到播放条玻璃后的装饰大字（`.lp-deco`、`.lp-plate`、`.lp-cut-big`、`[data-edge]`）不计。
- **歌词署名行写法远比白名单多**（2026-11-25，#278）：真实 840 首里 265 首漏网（「弦乐编写 / 混音师 / 出品人 / 制作人 Producer：」「Recorded at …」），版面首页、尾声常整页是名单。规则改成「标签以角色词结尾」；以后再补先在真实缓存上跑新旧差异清单、逐条人工过目。
- **部分源码 / 文档是 CRLF**（`bold-b.ts`、`NEBULA_UI_SYSTEM.md`、`CONTEXT_SNAPSHOT.md` 等）：用 node 脚本按 `
` 匹配替换会匹配失败甚至拼坏文件，先归一化换行再写回原换行，或直接用编辑工具。
- **真实数据批量审查的做法**（2026-11-25）：歌词缓存 + Local Storage 副本 → esbuild 打包前端纯函数批量切分 → 无头 Chrome 驱动构建产物读 `__nebulaLyricPage.pages / bounds` → 按封面色系定向截图。脚本曾暂存 `docs/project/page-rotation-kit/`，版面第 2 步（#284）结束后已删除，要用时从 #283 的提交取回（`git show a6a991a:docs/project/page-rotation-kit/harness.cjs`）。第 2 步补充的两条经验（2026-11-26）：
  - **Local Storage 的 LevelDB 现在是 Snappy 压缩**：kit 的 `extract-tracks.cjs` 直接正则抠 `.ldb` 会一首都抠不到，要先解压 `.ldb` 块、按键序号取每个键的最新值再抠（第 2 步临时写了解码脚本，没进仓库）。
  - **调轮换不用每次整页渲染**：用 esbuild 把 `pools.ts` / `sections.ts` / `words.ts` 的 `renderUnits` 打成浏览器脚本，在空白页里只建每页的 DOM、调各版式的 `fits` 和分配函数，1495 首几秒跑完；它和真实渲染逐页比对过（现行 23006 页、新规则 25880 页都 100% 一致）。改方案先在这上面量，再落代码，落完用整页渲染复核一次。

- **URL缓存期限不等于音频失效期限（#B11）**：解析缓存两分钟仅决定是否重用解析结果，不得用 min(cacheTTL, upstreamExpiry) 给播放器写 expiresAt。播放器按每首每个URL记取源时间，不能沿用上一首的全局 loadedAt。无上游期限时的平台默认值只是客户端保守策略，不是实测CDN承诺；真实125秒对照可用 `qa:valid-source` 复测。
- **QQ网页授权、音乐登录、会员和单曲授权是不同证据（#B13）**：有uin或公开昵称不能证明音乐票据有效；p_skey/skey及OAuth token不能替代authst。统一使用qqCredential取身份/播放票据，会员查询只解析当前账号块；空purl本身不能证明过期或无会员。明确AUTH_EXPIRED停止兜底/自动跳歌；未知保持unknown。诊断用 `qa:qq-session --profile=仓库外副本 --out=仓库外结果`，不要在命令行粘贴真实Cookie。

### 网易云接口（重要）

- **明文扫码接口已废弃**：`music.163.com/api/login/qrcode/unikey|client/login` 扫码确认后会报「请切换其他登录方式或升级新版本再试」。必须使用 eapi（`interface.music.163.com/eapi/...`，`type=3`）或 weapi 加密接口。
- eapi 请求必须带设备 Cookie（`osver / deviceId / WNMCID / _ntes_nnid / _ntes_nuid / appver`）与客户端 UA，否则可能触发风控或返回异常。
- 登录成功凭证可能在响应的 JSON `cookie` 字段，也可能在 Set-Cookie 头；两者都要收集合并。
- **网易云主路径已切换到成熟库 `@neteasecloudmusicapienhanced/api`**：直接 require 其 module 函数 + `util/request`（不用起 Express 服务）。启动前必须先写 `os.tmpdir()/anonymous_token`（空文件）并调 `generateConfig()`；esbuild 需 `--external:@neteasecloudmusicapienhanced/* --external:qrcode`。
- 歌单详情 v6 接口默认只回 10 首，需用 `trackIds` 分 100 首一批调 `/api/v3/song/detail` 补全。
- 无版权/VIP 时 `/api/song/enhance/player/url` 返回占位地址（`music.163.com/song/media/outer/url...`），需判定为失败并触发兜底。
- 取链音质：`song_url_v1` 的 level 体系（jymaster/sky 需 SVIP，hires/lossless 需 VIP），匿名仅 standard/exhigh；`freeTrialInfo` 存在即试听片段。注意真实接口的 `freeTrialInfo` 字段是 `{ fragmentType, start, end }`（单位**秒**，不是旧代码曾假设的 `startTime / endTime` 毫秒），且试听 CDN 常返回 `Content-Type: application/octet-stream;charset=UTF-8`，统一由 `parseNeteaseTrialEndMs()` 与 `audioProxy.inferAudioMime()` 兜底处理（#425）。
- 音频播放必须走主进程 `AudioProxy`（`http://127.0.0.1:port/api/audio?url=...`），禁止把平台原始 URL 直接喂给 `<audio>`；代理白名单外域名返回 403。
- Cookie 校验：netease 必须含 `MUSIC_U`；qq 必须含有效音乐账号（uin/wxuin或成对musicid）与音乐播放票据（qm_keyst/qqmusic_key/music_key/musickey/wxskey），否则 `setCookie` IPC 拒绝写入。p_skey/skey不再算音乐登录成功。

### 构建 / 运行

- Windows PowerShell 下 pnpm 必须带 `$env:pnpm_config_verify_deps_before_run='false'`。
- 后端统一入口是 `dist-main/index.cjs`（由 `src/main/index.ts` 经 esbuild 打包）；改 `src/main` 后必须 `pnpm build:main` 才能让 Electron 和冒烟测试生效。
- `pnpm build` 会清空并重建 `../lyrae-build/web/`（README 等内容需在构建后重写，见构建脚本说明）。
- **构建产物在仓库外**：`pnpm build` 输出到同级目录 `../lyrae-build/web/index.html`（本机 `../lyrae-build/web`）；而 `pnpm qa` 正是读取这个文件，所以**必须先 build 再 qa**。
- **新开工作树时 Electron 本体不会自动装上**（2026-11-26，`travel-opus5.5`）：本机 pnpm 11 在工作树里 `pnpm install` 不跑 electron 的安装脚本，`node_modules/.pnpm/electron@*/node_modules/electron/` 下缺 `dist/` 和 `path.txt`，`pnpm desktop` 起不来。从主目录同一路径把这两样复制过去即可（本地复制，不用联网下载）。工作树要放在多一层的目录里（如 `<工作区>/travel-opus5.5\nebula`），否则 `../lyrae-build/web` 和主目录是同一个，两边的 build / qa 会互相覆盖。
- **穿行的镜头别用「停—推」或「目标 + 指数追赶」**（2026-11-26，#287，两份初版录屏比较）：停—推（唱句时静止、换句正弦缓入缓出）速度每句归零再起步，看着像「一脚油门一脚刹车」，问题不在最快速度高低而在速度反复归零；目标瞬跳 + 指数追赶起步最猛（首尾相接的句子换句瞬间每秒 4500 单位），像快速穿梭。现行做法：折线目标轨迹 + 整条轨迹高斯平滑（`travel/route.ts`）。再调参先在真实时间轴上量顿挫（最大加加速度）、一句周期内最低速 / 最高速、最快速度、开唱 / 唱完时句子大小，三者此消彼长：句间距越大越深，但换句越快、或唱句时靠近越多。
- **穿行第二版（WebGL2）的真实数据自检**（2026-11-27，#291）：不用起 Electron。无头 Chrome `launchPersistentContext` 指向一个草稿目录，把 `%APPDATA%\music-nebula\Local Storage` 复制到它的 `Default\Local Storage`（软件和 Chrome 打开 `file://` 产物是同一个源，曲库、实验室设置都跟着恢复）；`addInitScript` 注入一个假的 `window.nebulaAPI`（`fetchLyric` 从 `lyric-cache.json` 按 `平台:sourceId` 取 `.lyric`，`resolveSong` 返回页面里生成的静音 WAV 的 blob 地址；其余方法返回失败、`on*` 返回空退订）。两个坑：① 封面跨域——Electron 主进程给所有响应加了 `Access-Control-Allow-Origin`，无头 Chrome 没有，要用 `ctx.route` 给图片响应补上，否则 WebGL 贴图全是占位色；② 音频要能跳转——用路由一次性返回整个 WAV 时浏览器认为不能 seek，`player.seek` 不生效，改用 blob 地址。参数 `--use-angle=d3d11` 时走本机 RTX 4070 硬件渲染，和用户看到的一致。脚本在当次会话的草稿目录，思路照此重写即可。
- **WebGL 里画字和上传封面别卡帧**（2026-11-27，#292）：① 字形贴图不要 CPU 画字再 getImageData 读回（每句 3–10ms，新句子出现那一帧掉帧），用显卡 2D 画布黑底白字直接 texSubImage2D 进 R8 贴图的红通道；② 封面不要把 HTMLImageElement / 画布直接传给 texSubImage3D（同步解码），先 createImageBitmap 异步裁缩再传；③ 纹理数组别每次 generateMipmap（整组重算），只给新写的那一层用 blitFramebuffer 逐级缩一半；④ getError 会让 CPU 等显卡，只在第一次检查。
- **查 Electron 本机 `Local Storage` 的方法**（2026-11-27）：Local Storage 的 `.ldb` 是压缩的，直接 grep 文件找不到键；如需核对用户本机持久化状态，可复制 `%APPDATA%\music-nebula` 的 `Local Storage` 到草稿目录，用 Playwright `_electron.launch` 起一个 `app.setPath('userData', 副本)` 的引导脚本读 `localStorage`。
- **改源码用 Python 脚本按原换行符替换，脚本写成文件再跑**（2026-11-27）：本仓库多数文件是 CRLF，Edit 工具直接用没问题；要成批替换时，Python `io.open(..., newline='')` 读进来、按文件自己的换行符替换并断言命中 1 次。Bash 里用 `python - <<'EOF'` 内联很长的补丁（含反引号、`**`、正则）偶发报 `unexpected EOF while looking for matching`，把补丁写成 `.py` 文件再跑就稳了。
- **自检用的构建别清空仓库外目录**：`vite build --outDir <草稿目录>` 输出到草稿目录（新目录，不要加 `--emptyOutDir`）；对 `../lyrae-build/web` 加 `--emptyOutDir` 会被权限拦下（删仓库外文件）。`pnpm build` 本来就输出到 `../lyrae-build/web`。
- **两个目录不要同时跑 `pnpm qa`**（2026-11-22，前端工作树 `fe\nebula` 与主目录并行时踩到）：两个无头浏览器同时播放，播放时间会卡住，「空域歌词逐字层」「进度填充逐帧推进」两项报红（表现是 `flights:0`、`moved:0`）。产物没变却突然红这两项，先用任务管理器 / `Get-CimInstance Win32_Process` 看有没有另一个 `node scripts/qa.cjs`，等它跑完再跑。
- **用 node 脚本改源码时，模板字符串里的反斜杠会被吃掉**（2026-11-22，fe/next 踩了两次）：在 `node -e` / heredoc 里用反引号模板把 `/\s+/g` 写进 TS 文件，落盘变成 `/s+/g`（这一条第一次写进本文件时也被吃掉了）——不再去空白，反而把字母 s 删了（稿纸按格计数、一镜到底按文字对齐都因此全错）。改含正则的源码用编辑工具；用脚本时写完 grep 一下实际落盘的内容。
- **替身 / 克隆每帧同步原元素的行内样式时，别用行内样式藏原元素**（2026-11-22，版面 ↔ 听音空间一镜到底）：原元素设了 `visibility:hidden`，同步过去替身也全程不可见，用户看到的只是两幕之间一段黑。藏原元素用属性（`data-flyhide` + 样式表规则），同步只拷行内样式和类名。
- **QA 只量位置不量可见性，会把「看不见的动画」测成通过**（同上）：一镜到底的落位误差一直是 0，可替身根本没显示。动画类检查至少同时量一次「字可见、透明度 > .3」。
- **听音空间打开后歌词栏要 300–450ms 才把各句淡入**（真实速度；QA 里更快）：按句子当时的透明度判断「看不看得见」会一句都配不上。要判断可见只看位置。
- **QA 里按「交接进度」抓帧的阈值不要写死**：抓帧时机每次不同（lk 在 .35–.45 之间漂），漫游歌词其余句子的淡出值会在固定阈值附近偶发不过；阈值按抓帧时的 lk 算（1 − smoothstep(lk/.55) + .03）。
- **逐帧改 `<html>` / `.app` 上的 CSS 变量很贵**：星云上千张卡片，根上的变量每变一次整棵页面重算样式（版面进听音空间时交接曲线 0.4s 吃掉约 250ms 样式重算）。新的逐帧效果把变量写在用得到的元素上，或者让曲线直接落地。排查用 Chrome 性能追踪（CDP `Tracing`，按事件名汇总 UpdateLayoutTree / FunctionCall，按线程看长任务）。
- **听音空间 `.ly-main` 内含 `.ly-rb` 日语假名注音节点**（2026-11-24，一镜到底）：`engine.ts` 把 `<span class="ly-rb">` 直接挂在汉字所在的 `.u` 内，读 `.ly-main.textContent` 会把汉字和假名拼成一串（如 `君きみの名な前まえ`），与主舞台纯正文永远对不上；提取歌词栏纯文本必须跳过 `.ly-rb`，制作飞行克隆时也要一并剥离 `.ly-rb / .ly-ro / .ly-tr / .ly-bg`。
- **需要量起落坐标的歌词节点别用 `display: none` 隐藏**（同上）：听音空间打开时若把 `.lyric-caption` 设成 `display: none`，`getBoundingClientRect()` 全为 0，若再拿屏幕中心兜底就会出现「整句从屏幕正中心炸开飞走」；应保持容器布局盒、只将子元素设 `opacity: 0`，对确实不可测的 0 尺寸节点直接跳过不飞。
- **克隆非扫光歌词节点必须同步计算后的实色**（同上）：`.is-grad` 靠背景渐变上色，而 `.is-past`（已唱句，「变成白色」模式下为纯白）和整句节点（`.ly-whole / .fl-whole / .lp-whole`）靠 `color` 上色；脱离原父级选择器后若只给半透明 `--lc-rest` 兜底，飞行途中会发灰跳色，克隆时需把 `getComputedStyle(el).color` 写进 `--lc-rest`。
- **常驻聆听不要靠轮询 `.ls-root` 退回漫游再恢复**（同上）：听音空间挂载晚一拍、收起有 600ms 退场动画，250ms 轮询 DOM 会跟交接曲线撞车闪出星云；将听音空间开关从硬阻断拆出直传 `ListenDirector`，常驻聆听下底层舞台保持 `k = 1` 原地待命即可零重算无缝往返。
- **漫游聆听 ↔ 听音空间双向转场期间必须停掉后台舞台刷新，且替身单字不挂 `drop-shadow` / 双层 `will-change`**（2026-11-25，#266）：`LyricsLayer` 在听音空间开合与飞行期间（`lsBusy`）仍调 `pokeListenFrame()` 与每帧写根元素 `--sdep / --sopen`，会导致 `.ls-veil`（`backdrop-filter: blur(16px)`）背后的 140 张星云卡片 + 星层画布每帧重绘并被 `getBoundingClientRect()` 强制同步重排；同时漫游聆听三句 30–50+ 个 `.lpm-r .u` 逐字挂双层 `drop-shadow` 与嵌套 `will-change: transform` 会引发 GPU 模糊风暴。非常驻模式下打开听音空间也应统一对所有舞台模式直落（`instant = true`），避免 380ms `--lk` 根变量曲线触发全页重算。
- **色场 `.lp-field-on` 深色副本须同步 `data-flyhide` 且 `LsFly` 启停帧立即刷新**（2026-11-25，#267）：`kit.ts` 的 `syncClone` 必须仅给色场深色副本同步 `data-flyhide`（注意不要套到 `LyricPage` 局部 `morph` 替身），且 `LyricPage` 在 `startLsIn / startLsOut / endLsFly` 同步刷新，否则从听音空间退回版面时色块内深色字会在转场中途提前露出。
- **主舞台画布与 DOM 卡片必须同帧互斥 + 边界双滞回，禁止半透明交叉双画**（2026-11-25，#268 / #269）：画布与 DOM 卡按比例半透明叠加会在鼠标 hover 放大或 `--near-z` 上浮产生屏幕位移时露底成重影；改用视口内优先分配 `MAX_MOUNT = 140` 名额 + 同帧互斥归属，跌出名额的卡片须在 `boundedFrame` 同帧同步设 `visibility: hidden`（不等 React 卸载），新挂卡先挂 `data-pending` 等当帧坐标与图片就绪再与画布同帧切换，拖拽起手调 `clearProximity()` 归位邻近上浮防跨界跳回抖帧。
- **整句歌词 `.ly-main.ly-whole` 须 `width: fit-content` 且替身显式同步实测宽度**（2026-11-25，#270）：无逐字时间轴的整句若撑满 `760px` 栏宽，会让 `placeOf()` 把短词错算成 `2×–4×` 巨字然后落地闪回；且绝对定位 `0px` 宽的 `.lpm-ctx` 内若只写 `maxWidth` 会将自动折行长句压成单字竖排，必须给 `fitWholeCloneBox()` 显式写入 `Math.ceil(src.offsetWidth) + 1` 的 `width`，并让 `.lp-whole` 保持 `display: inline-block` 对齐盒高。
- **版面模式 `roam ↔ page` 切勿逐帧改 `.stage-3d` 模糊半径或在 `stepMorph` 内读写交错**（2026-11-25，#270）：2K 屏逐帧变动 `blur()` 半径会触发重度 GPU 栅格化，应仅在稳态 `data-lk-full`（`k ≥ 0.98`）挂静态 `blur(2.4px)`；过渡期间停止后台 140 卡与星层刷新，`startMorph` / `stepMorph` 严格先全读后全写，且不要给整屏 `.lp-morph` 挂全屏 `drop-shadow`。
- **慢取词到达的入场动画与 `LyricColumn` 落位必须在 `useLayoutEffect` 中同步完成**（2026-11-25，#272）：若写在 `useEffect`，新歌词到达首帧会先以满亮度或第 0 句起位画出 1 帧再突然拉回 `opacity: 0` 或跳句造成明显闪跳；改为在 `useLayoutEffect` 中同步挂 `.is-arrive`（配 `animation-fill-mode: backwards` 与 `onAnimationEnd` 清理）并在 `setLyrics()` 后立即同步调用一次 `eng.frame(...)`。
- **穿行转场与 3D 飞字性能/视觉避坑**（2026-11-27，#311–#315）：
  - `listenMode.ts` 穿行直写通道必须以 `!!this.tw` 判定过渡态（不可用 `0.001 < k < 0.999`），否则 `easeInOut` 首尾几帧会落回根 `.app` 改 `--lk / --lo / --ls` 与 `data-listen`，连发 7 次 1,500+ 节点 `UpdateLayoutTree` 风暴；
  - 穿行 → 漫游退场首帧须立刻移除 `data-lk-full` 并给 `.stage-3d` 设 `0.001` 不可见透明度，同时 `travel-stage.css` 稳态保留 `will-change: opacity`（不可在 `[data-lk-full]` 切回 `will-change: auto`），让 140 卡星云在 `easeInOut` 起步静止期完成 GPU 唤醒，杜绝飞行中段 48–54ms 长卡；并设 `.lyrics-layer { transform: none }` 消除 `--ls: 1.04` 尾帧 4% 缩跳；
  - `LyricsLayer` 仅在非穿行且聆听态写 `:root` `--sdep / --sopen`，穿行模式下固定漫游态排版（`lk = 0`）避免逐帧改 `blur()` 重绘与 16% 缩放漂移，且跳过 `el.offsetHeight` 强制重排；
  - `LsFly` 构造与 `attachBatch` 严格读写分离；穿行与漫游两端均经 `FlySide.place` 走零重排坐标（穿行读 3D 投影、漫游纯 JS 追踪 `srcHost.style.transform` 增量），`syncUnitClone` 用 `__tvRev` 脏戳 O(1) 跳过，穿行 → 漫游解弯直接改起点侧 `--cv` 避免每帧拷贝 40+ `.ch` `cssText`；
  - 3D 飞字切勿在旋转词上用屏幕轴非等比 `scale(sx, sy)`（会斜切），应拆 `.ch` 写 `--cx / --cy / --cr` 沿曲线贴齐，测量宿主 `.tv-fly-slot` 设 `--cv: 0` 免干扰探针；连续气流光带须用共享顶点三角形带（`emitRibbon`）而非逐段独立矩形（避免重叠火柴棍感），3D 三点须用抗锯齿实心圆点（`KIND_DOT`）而非纯高斯大光斑。
- **穿行几何精修、去雾播放条与色带联动避坑**（2026-11-27，#318–#319）：
  - 斜句或错落双行的后句让位与字后封面压暗不可只用单个轴对齐矩形 AABB（会把斜句空旷区背后的远句误压到 10%、并在封面挖出矩形暗洞），须用 `sampleCircles` 沿曲线采 6–10 个屏幕圆（兼容 `ring / star` 招式与飞入预估）；错落双行时 `emitAura` 第一行仅画上方柔雾、第二行仅画下方两股，避免气流丝从两行字之间横穿；
  - 穿行聆听态隐藏 `.bp-haze` 须覆盖 `.app[data-listen-bar='dim'][data-lk]:not([data-listen-pin]) .player-surface > *` 的高权重 `opacity` 与 `backdrop-filter`；给 `.tv-fly-host` 动态写当前色带 `--lc-a` 时，须在 `.tv-fly-host` 上重声明 `--tv-ink / --lc-rest`（原值在父级 `.travel-stage` 求值，否则一镜到底替身拿不到动态色带色）；
  - `pnpm qa` 的 `travelResize` 用固定 `450ms` 等待 `220ms` 防抖重建，若主机短时卡顿导致无头 Chrome 帧数掉到 ~30 帧可能偶现 `rebuilds: 0`（正常跑为 `n=240, rebuilds=1`），遇到时先看 `travelOn.frame.n` 区分环境抖动与真回归。
- 项目已接入 git；远程为 `github.com/violetsnowl/Lyrae`（2026-12-03 改名；旧地址 `violetsnowl/Nebula`、`violetsnowl/nebula` 及旧账号下的地址自动重定向，本地 origin 已更新）；文档随提交维护（docs/）。
- **2026-12-07 洗过一次历史（#412）**：所有提交号都变了。洗之前的克隆（含旧的 `../nebula` 目录）和远端已经分叉，**不要在里面提交或推送**，也不要 `pull`；要用就重新克隆。#412 之前日志里引用的提交号已换成新的；仓库外的文档里如果还记着旧提交号，都已作废。
- **新克隆的换行符**（2026-12-07）：仓库里存的都是 LF，但 Windows 全局 `core.autocrlf=true` 时，新克隆会检出成 CRLF。构建和 QA 不受影响；可是官网仓库的 `sync-engine` 按字节比对主仓文件，会把只差换行符的文件报成「变化」。本仓库本地设了 `core.autocrlf=input`，检出保持 LF、提交时把 CRLF 规整成 LF。新克隆后照做：`git config --local core.autocrlf input`，删掉所有跟踪文件后 `git checkout -- .` 重新检出。另外 `core.longpaths=true` 也要本地设一次（删含 `node_modules` 的目录时会报路径太长）。
- **开发机上装正式版前先看开始菜单**（2026-12-07，#415）：用户在开发机上装 0.9.0 后，任务栏显示 Electron 图标、开始菜单搜不到 Lyrae。原因是 12-03 为了让系统媒体浮窗认出开发版，手动建过一个 `开始菜单\Programs\Electron.lnk`，指向开发版的 electron.exe，带着和安装版一样的应用身份 `top.lyrae.app`。Windows 按应用身份认任务栏图标、在开始菜单里去重，挑中了 Electron 那个。普通用户不会有这个快捷方式。已挪到 `E:\lyrae-backup\machine-leftovers-20261207\`。查法：`Get-StartApps | ? AppID -match lyrae` 只能有一行 `Lyrae`；读 `.lnk` 的 `System.AppUserModel.ID` 用 `Shell.Application` 的 `ExtendedProperty`。
- **NSIS 记得「快捷方式按用户上次的状态保留」**（2026-12-07）：第一次安装后，安装器在 `HKCU\Software\be6a27ed-…` 写 `KeepShortcuts=true`；之后重装或更新时，用户删掉的桌面快捷方式不会被建回来。开发机上测过安装包、又删过桌面快捷方式的，再装正式版就看不到桌面图标，这是安装器的设计，不是缺陷。同一台机器上「卸载程序」里显示的版本若是测试包的号（如 0.9.6），也是测试安装留下的登记；要看新用户第一次安装的样子，得先卸载干净再装。
- **已查清：「卸载程序」里的版本号不跟着更新，只发生在开发机上**（2026-12-07 发现，#418；2026-12-08 结案，#420）：
  - 结论：12-08 用户的朋友在一台从没装过 Lyrae 的电脑上，从 0.9.0 装起，再自动更新到 0.9.1。系统「应用」列表里显示 0.9.1（423 MB），安装、更新、更新后使用都正常。所以这是开发机环境太乱（模拟更新、多次测试安装留下的残局），普通用户不会遇到，不修。下面的排查记录留着，以后开发机上再见到类似现象可以对照。
  - 现象：0.9.0 → 0.9.1 自动更新成功（exe 与卸载程序都是 0.9.1），但 `HKCU\…\Uninstall\be6a27ed-…` 的 `DisplayVersion` 还是 0.9.6。用 `RegQueryInfoKey` 读这个键和 `HKCU\Software\be6a27ed-…` 的最后写入时间，都停在 12-03 10:16（本机模拟更新那次）。也就是说，12-04 的 0.9.6 测试安装、12-07 的 0.9.0 安装与 0.9.1 更新，三次都没写进这两个键。
  - 已排除：
    - 模板问题：`installSection.nsh` 在装完文件后无条件调 `registryAddInstallInfo`，卸载程序已是 0.9.1，说明流程走到了这一步；
    - 安装模式：两种模板在已有 HKCU `InstallLocation` 时都判成当前用户，HKLM 和 VirtualStore 里也都没有这个键；
    - 权限：键的所有者是用户本人，完全控制；
    - 一律拦截未签名程序：自编的最小 NSIS 探针从命令行启动，能写同一类键；
    - 火绒数据目录里搜不到 Lyrae 安装器字样（它的日志可能加密）。
  - 还没试：真正的安装器从资源管理器双击、或由 Lyrae 自动更新拉起时的写入情况（可用 Process Monitor 抓）；换一台干净的机器或新建一个 Windows 账户，从 0.9.0 装起再更新，看是不是只有这台开发机这样。
  - 影响：只是开发机的系统「应用」列表里版本号不对，卸载入口仍指向正确的卸载程序。
- **Edge 下载时提示「可能有危险」**（2026-12-08，朋友在干净的 Windows 上反馈）：只在 Edge 下载这一步报，点「…」→「仍要保留」就能留下；之后双击安装包，安装一路顺畅，没被 SmartScreen 或杀毒软件拦。原因是安装包没有代码签名、下载量又少，SmartScreen 对「没见过的文件」默认起疑。缓解办法是每个版本把安装包提交给微软复查误报（免费，几天出结果）；根治靠代码签名证书（要花钱，正式推广前再定）。
- **安装器窗口截不到时用 PrintWindow**（2026-12-07）：computer-use 的授权要按进程名给（如 `lyrae-setup-0.9.0.exe`），而且 Windows 不让后台进程把窗口抢到前台。只想看页面的话，用 PowerShell 调 `user32!PrintWindow` 直接把安装器窗口画进位图，被挡住也能拍；看完在点「安装」前 `Stop-Process` 结束，不会写注册表和快捷方式。

### 歌词署名行过滤（2026-11-21，#233）

- **三种署名写法都要覆盖**：`标签：名字`（有冒号，旧规则管）→ `标签名字`（紧贴，`CREDIT_BARE` 管，只在正文前生效）→ `标签 名字`（**空格分隔、无冒号，以前全漏**）。第三种是「编曲 n-buna」这类，来源里很常见。
- **别用「像不像人名」判断**：`CREDIT_SPACED` 只要求「行首是制作标签 + 后面有空格再接内容 + 整行很短」，所以「我爱你 中国」「曲终人散」不会中招。按人名猜会误杀正常歌词。
- **改过滤器必须拿真实语料验证误杀率**：本机歌词缓存在 `%APPDATA%\music-nebula\lyric-cache.json`，结构是 `{schema, entries:{...}}`，每条的实际歌词在 `entry.lyric.raw`（不是 `.lrc`），标题在 `entry.title`。拿 175 首 9501 行跑一遍、抽样看被丢弃的行，比构造几个例子可靠得多。

### 搜索去重与前端展开（2026-11-21，#227 / #228）

- **两个「谁先返回谁占位」都要交错，别只修一处**：#224 修了 `searchSongs`，漏了 `searchArtists`——酷狗最快且一次给十几条，直接把名额填满，网易云（1.2 秒）和 QQ 整批被 `slice` 截掉，用户看到的就是「只有酷狗的周杰伦」。凡是「并行多源 + 合并到一个数组 + 截断到 N」，都要先取回全部再交错。
- **QQ 的 `client_search_cp?t=1` 已经废弃**：搜歌手恒定返回 0 条（`data.singer.list` 是空对象，不带报错），单测里用假适配器永远发现不了。可用的是 smartbox：`c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=…`，`data.singer.itemlist[].pic` 直接就是头像。
- **酷狗的两个接口分工**：`search/singer` 只给 `singername` / `singerid`（**没有头像**），头像是在 `singer/info` 的 `imgurl`（`{size}` 占位符）。给搜索结果补头像要限流：前 6 位、并发 3，实测总耗时约 150ms。
- **「没有头像」分两种**：接口失败 vs 对方服务器确实没图。酷狗里「十分想见周杰伦」「情敌周杰伦」这类号 `singer/info` 返回 `status=1` 但 `imgurl` 为空——不是 bug，别去重试。界面显示名字首字（与账号面板同一做法）。
- **名额必须在合并之后算**：搜歌是「各平台并行 → 交错取用 → 截断到 pageSize」。如果在交错阶段就按 pageSize 截断，五个平台同一首歌会先被截成 3 条重复、再合并成 1 条，列表就只剩一条。现在的顺序是：收集全部候选 → 按同一录音合并 → 再按组截断。
- **同一录音判定不能退回字符串比较**：`recordingMatch` 带版本约束（Live / Remix / 伴奏 / 翻唱），字符串相等会把「晴天」和「晴天 (Live)」并成一条。用户实测里同一首歌跨平台时长完全一致（269s），这是能安全合并的依据。
- **按钮里不能再套按钮**：结果行原本是 `<button>`，加了「展开来源」后必须改成 `div` 容器 + 行按钮 + 行尾箭头按钮（两个兄弟按钮），否则是非法 HTML、点击事件还会互相穿透。
- **行底色画在容器上、子按钮要透明**：`.search-item:hover` 和容器 hover 各画一层 `rgba(255,255,255,.05)`，两层叠起来会明显更深。整行一块底色的做法是容器负责底色、行按钮 hover 时 `background: transparent`。
- **要验证「前端实际拿到什么」就绕过 UI 直接问 IPC**：在真实 Electron 里 `page.evaluate(() => window.nebulaAPI.searchArtists(...))`，能直接看到平台分布，比截图判断可靠；Node 里单独跑适配器不一定会复现并发 / 超时下的行为。
- **隐藏窗口截图时 `locator.click()` 会报「element is outside of the viewport」**：`show: false` 的窗口用 `page.setViewportSize({width,height})` 设尺寸，点击改用 `page.evaluate(() => el.click())`；要滚动下拉列表用容器的 `scrollTop`，不要用 `scrollIntoView`（它会滚整个页面，元素截图会截错东西）。
- **`progressSmooth` / `z1Words` 偶发失败不代表有回归**：进度条那项要求「40 帧里至少 60% 在动」，实测抖动时会掉到 36/39 刚好卡在阈值边缘；连续跑 3 次全通过即可排除。判据：改了纯函数（如 `filterCreditLines`）却出现这两个红，先看报出的实际数值，别急着改代码。
- **`stageFlyExtra` 的「底部字幕飞回」偶发上百像素误差**（2026-12-07，#414 抓到；很可能就是 #287 合入后那次没抓到名字的红）：`caption.outErr` 一次报 923（判定线 ≤1.5），其余子项都是 0。这一项是点「退出」后固定等 260ms 取一次替身落点，期间歌词若刚好跨到下一句、目标位置跳走，误差就会成百上千。#414 只改了版本号、脚本和文档，前端产物与 20 分钟前全绿那次是同一份。判据：只有 `caption.outErr` 大、其余子项正常，且 `src/` 没动，就单独重跑 `pnpm qa` 确认；`src/` 动过转场或字幕相关代码时要当真问题查。以后有空可把取样改成「等飞行结束再量」或把 seek 点挪离句子边界。
  - **已根治（2026-12-15，#441；12-15 又报了一次 923）**：真正的原因是底部字幕换句时会**重建这一行的字**（`captionFrame` 里 `buildLineDom`），飞回途中跨句的话落点那批 `.u` 已经脱离页面，探针量的是旧节点的 0 坐标。等飞行结束再量没用；现在点「退出」前先 seek 到 7.8 秒（7.5 秒那句到 11 秒才换），整段飞行都在同一句里。以后写「飞到底部字幕」的用例都照这个做。
- **漫游歌词的坐标是「布局盒中心」（2026-12-15，#441）**：`.flow-lyric` 没写 `transform-origin`，默认绕中心旋转缩放；旧代码把 `sx / sy` 当左上角，按「左上角缩放」算居中和夹边，结果缩得越小的句子越往右偏（偏移 = 自然宽 × (1 − 缩放) / 2），候句平时就偏右 200–300px，字号 150 时长句被推到屏幕外 1900px。现在 `sx / sy` 就是盒中心，写 transform 时减半个布局盒；光源、「正在唱的字别贴边」用量好的字中心（`LineDom.ux / uy`）绕句子中心换算。改漫游歌词的位置逻辑前先用探针量「每句屏幕中心离中线多远」，别只看代码推。
- **调漫游歌词的折行阈值要用真实歌词量比例（2026-12-15，#442）**：#441 的阈值（按副歌最大尺寸比屏宽 66%）看代码觉得合理，实际在 1440 宽窗口折掉 36% 的句子，用户嫌缩手缩脚。做法：把 `%APPDATA%\Lyrae\lyric-cache.json` 复制到草稿目录（只读、用完即删），在无头 Chrome 打开构建好的软件页面（字体已挂上），用一个屏幕外的 `nowrap` span 按 `TYPO` 的字体栈、字号、字重、字距逐句量单行宽度，再按候选阈值统计折行比例（分窗口宽、分语种）。代码里的估宽公式（汉字 1em、拉丁 .56em）只用于句子挂上前的粗估，统计比例用实测宽度。

### 在线搜索补平台（2026-11-21，#224）

- **酷狗的歌手相关接口都在 `mobilecdn.kugou.com`，且只有 http 通**：`https://mobilecdn.kugou.com/api/v3/search/singer` 报 `fetch failed`，同一路径换 `http://` 就有数据。`singer/info`、`singer/album` 同理。别顺手统一改成 https。
- **酷狗没有「按歌手列全曲」的公开接口**：`singer/songs`、`singer/songlist` 都返回 `Access Denied`（HTML，不是 JSON）。歌手页的歌曲只能用「搜歌手名」代用，所以不会是全量。
- **酷狗歌手头像 `imgurl` 带 `{size}` 占位符**（`/softhead/{size}/...`），要替换成 `240` 才是真地址；不换会 404。
- **搜索「谁先返回谁占位」会让快平台吃掉全部名额**：酷狗 / 酷我约 130ms，网易云约 1.2 秒，直接并行 push 的结果是搜「周杰伦」6 条全是酷我 + 酷狗。必须按平台交错（每轮每家一条）再截断。
- **探针改了源码却没生效时，先看打包产物**：`esbuild` 打包的探针会把当时代码内联进去，改完 `src/` 必须重新打包探针才会变；另外 esbuild 会剥掉注释，用注释做「产物里有没有新逻辑」的判据会误判成没构建。

### 跨平台专辑兜底（2026-11-21，#223）

- **QQ 专辑搜索的 type 是 8，不是 10**：`client_search_cp` 传 `t=2`、`t=10` 都不返回专辑（`data.album` 缺失），只有 `t=8` 有。字段是 `albumMID / albumName / singerName / publicTime / song_count`，歌名里带 `<em>` 高亮标签要清。搜索词带歌手名召回更准（「范特西 周杰伦」）。
- **降权乘出来的分数会正好压在阈值上**：旧 `resolveAlbumByTitle` 在歌手对不上时乘 0.4，再 `filter(score > 0.4)`——乘完正好 0.4，一条不剩。实测搜《范特西》+ 周杰伦返回 null 就是这个原因。改打分规则时，降权系数和阈值要一起看，别让「正好等于」变成静默全灭。
- **「有专辑接口」不等于「能用」**：`fetchAlbumDetail` 只在有 `fetchAlbumDetail` 的适配器上生效，酷狗 / 酷我 / 波点 / 汽水都没有；前端却对每个平台都调这个 IPC，所以这些平台的专辑页本来就是空白，不是接口坏了。
- **专辑名带括注会优先撞上豪华版 / 精选集**：网易云搜 `1989` 会把 `1989 (Deluxe)` 排在前面。`albumTitleKey` 去掉括注是为了让「同名不同写法」能对上，代价是同名不同版更容易混淆；目前靠年份 ±1 和曲目数接近兜，仍不完美。

### 前端小坑（2026-11-21，#217–#221）

- **给带裁剪的容器整体缩放会露空**（#217）：`.stage-3d` 自带 `overflow:hidden`，星层画布和挂卡片范围都只有一屏大；整体 CSS `scale(0.86)` 后可见范围跟着缩，四周露空、边缘卡片被切。要「整片后退」就在舞台帧循环里按屏幕坐标算（`lens.applyXf`），和散开 / 退潮同一条路。
- **网格的 auto 列会被长文字撑宽**（#219）：`display:grid` 不写 `grid-template-columns` 时，子元素的 `max-width:100%` 会跟着失效、文字越界。锁成 `minmax(0, 1fr)`。
- **居中的父级会让列表也居中**（#221）：账号详情页 `.rp-detail` 是 `text-align:center`，里面的 `ol` 继承后序号和文字错位。列表、说明要自己写 `text-align:left`。末行只剩一个字用 `text-wrap: pretty`（Electron 支持）。
- **尾韵颜色要往「更亮」走**（#217）：同色系模式唱过 = 白、没唱 = 主色；尾韵若往主色褪，扫白的字会先变回主色再二次变白。
- **播放器里碰 `window` 要判断方法存在**（#220）：`scripts/player-regression.mjs` 用的模拟 window 没有 `addEventListener`，直接调用会让 `qa:backend` 挂掉。**改 `src/lib/audio/` 也要跑 `pnpm qa:backend`**（播放器回归在里面），不只是前端 QA。

### 不碰用户登录的截图 / 实测方法（2026-11-21）

- **看未登录界面的截图**：用户登录着、不方便退出时，仿 `scripts/electron-regression.cjs`：写一个 bootstrap 先 `app.setPath('userData', 空目录)`，再把 `BrowserWindow` 包成 `show:false`、1440×900，用 playwright 的 `_electron.launch` 启动 `electron/main.cjs`，对 `.sd-panel.sd-right` 截图。先 `pnpm build:desktop`（加载的是 `dist/`）。浏览器预览（`pnpm dev`）没有 `window.nebulaAPI`，登录页只显示标题，看不出真实样子。截图放草稿目录、用 SendUserFile 发给用户，**不进仓库**。
- **前端逻辑在真实数据上量化**（#218 长音统计）：把 `%APPDATA%\music-nebula\lyric-cache.json` 复制到草稿目录（最近听过的歌、最终合并后的歌词，最多 500 首），写一个 TS 脚本直接 import `src/lib/lyrics.ts` 的 `normalizeLyricLines` 和 `src/lib/listen/model.ts`，用仓库里的 `node_modules/.bin/esbuild --bundle --platform=node` 打包后跑。不联网、不碰真实配置。缓存样本偏 QQ 和英日文，韩语、小语种很少。

### 前端样式与舞台渲染（2026-11 沉淀）

- **全局元素选择器会污染新组件**：`button:hover` 这类全局规则会层叠到所有按钮上（P1 播放条的"乱发光"就是这样来的）。新组件的状态写在组件自己的类上，不要依赖全局规则兜底。
- **卡片滤镜会让卡片发虚**：只要 `filter` 不是 `none`（哪怕 `blur(0.3px)`），卡片就会先按原尺寸栅格化再放大。焦点圈内必须是 `filter: none`，不能是 `blur(0)`。
- **舞台状态别用 class 做命令式开关**：MusicCard 由 React 渲染，舞台帧循环又会命令式地改 DOM。React 重新渲染时会用自己（可能过期）的计算结果整串覆盖 `className`。景深一类随位置变化的状态，一律写成 CSS 变量（`--card-filter` / `--blur` / `--scale`），由帧循环统一写入。
- **舞台 `.stage-3d` 本身就是层叠上下文**（`position:absolute; z-index:10`）：hover 卡片的 `z-index:10000` 只在舞台内部比较，盖不住播放条。
- **backdrop-filter 嵌套会失效**：带 `backdrop-filter`（以及 filter、opacity<1、mask 等）的元素是它内部元素的"背景采样边界"，嵌在里面的弹层采不到边界外的画面。玻璃材质一律画在 `::before` 上（`.glass-g1::before`），元素本身不带 backdrop-filter。
- **`-webkit-backdrop-filter` 在 Chromium 里是 `backdrop-filter` 的别名**：两者都写时，后写的生效。带 `url(#滤镜)` 的无前缀写法必须放在最后，否则折射会被覆盖掉。
- **`<button>` 不写 `background` 会露出浏览器默认灰底**：旧播放键的"灰色实心圆"就是这样来的。所有自定义按钮都要显式写 `background: none`。
- **渐变填字（`background-clip:text` + `color:transparent`）时，`text-shadow` 画在字形上面**：深色阴影会给字蒙一层灰。中性描边或羽化用父元素的 `filter: drop-shadow()`；`text-shadow` 只留给有意要叠在字上的彩色柔光。
- **收起的面板里，输入框可能还留着焦点**：比如手动导入后左 Dock 收起，`document.activeElement` 仍是那个输入框。判断"用户是否正在打字"时，要同时检查输入框可见（`getClientRects().length > 0`），并且可操作（computed `pointer-events` 不是 `none`）。否则静止检测会被一直挡住。
- **根元素上命令式加的状态用 `data-*`，不用 class**：`.app` 的 `className` 由 React 管理，重新渲染时会被整串覆盖。交接引擎写的是 `data-listen-*` 属性和 `--lk` 这类 CSS 变量。
- **右 Dock 窗口没有高度上限**：原型块只给左 Dock 做了「固定高度 + 窗口内滚动」。设置页内容变高后，在 900px 高的窗口里会超出屏幕。已在文件末尾加覆盖规则（`max-height: calc(100vh - 180px)` 加内部滚动），原型块本身没改。
- **新组件的样式要限定作用域**：`styles.css` 里留着大量历史全局类名（`.row`、`.group`、`.pl-head`、`.dot`…），新面板沿用同名类会被它们层叠污染（例如 `.row` 被设成纵向排列）。侧面板的样式一律写成 `.sd-panel .xxx`，右侧专用类加 `rp-` 前缀。
- **"导入完成"和"歌已经能看"不是一回事**：按 id 导入歌单时，歌曲在请求返回的那一刻就写进曲库，但 `importStatus` 要等星云约 4 秒的卡片揭示结束才变成 done。界面判断"能不能显示歌曲列表"应看当前歌单是否已经切换，不要等导入状态。
- **G3 面板里再套一层毛玻璃不会生效**：侧面板自身带 `backdrop-filter`，里面的元素再写 `backdrop-filter` 时，背景模糊在 Chromium 里不起作用（无论放在滚动区里面还是外面，2026-11-13 实测）。G3 的材质不能像 G1 那样挪到 `::before` 上解决：播放队列弹层自己是滚动容器，伪元素会跟着内容滚走。面板里需要「浮在内容上的栏」时，栏直接落在面板玻璃上，把下面的内容用 `mask-image` 淡出（歌单详情紧凑栏的做法），不要做毛玻璃底条。
- **订阅外部状态时，订阅后要立即同步一次**（2026-11-14，#106）：`PlaybackProvider` 在自己的 useEffect 里订阅 `audioPlayer`，而子组件的副作用先于它运行，会话恢复里 `audioPlayer.restore()` 发出的通知就丢了。App 因此一直以为没有当前歌，启动时把会话里的当前歌抹掉，下次启动只能从第一首开始。`useSyncExternalStore` 或「订阅后 sync 一次」都能避免。
- **CSS 自定义属性会继承**（#106）：`--glass-filter` 写在播放条上，嵌在里面的 G3 弹层 `backdrop-filter: … var(--glass-filter) …` 就用上了播放条的折射贴图。给容器写自定义属性时，要想到所有后代都会拿到它。
- **曲目 id 就是曲库下标**（#106）：换了曲库之后，旧的 id 指向的是新曲库里同一位置的另一首歌。播放器里留着旧歌（载入新歌单不打断播放、插播歌）时，用 `FOREIGN_SONG_ID`（-1），别让星云把不相干的卡片标成「正在播放」。
- **两段斜着的字压没压住，别拿外接框比**（2026-12-22，#469）：长句斜几度，外接框就高出一大截，没压住也算重叠；反过来只按行高留空，字号大时一头又会真的搭上。`qa.cjs` 的 `z1Geometry` 以前偶尔会红，就是这两件事混在一起，被当成纯误报放过。摆位置用 `lib/listen/tiltClear.ts`，写检查按转过的四个角量；带随机的检查固定种子，失败才能原样重现。
- **量版面一行有多宽，别直接量 `.lp-line` 的盒子**（2026-12-22，#467）：盒子里带着译文和句尾空格，居中的句子盒子和画幅一样宽，量出来都偏大。先把译文藏起来，居中句子用 Range 量字；字的上下沿也要选中文字节点来量，唱得久的词拆成一个个字母，外面的盒子带着上色留白。写检查用 `__nebulaLyricPage.classicFit()`，它按字本身量。
- **别在跑 `qa.cjs` 时开真机或打包**（2026-12-22）：里面有不少按时间取样的动画判定，机器一忙会成串误报（穿行、转场、几何一起红）。
- **换歌那一刻别碰的几件事**（2026-12-24，#475，穿行切歌卡顿查出来的）：
  - 封面别用 `<img>` + 画布倒手：解码占主线程，每缩一次还要在显卡上新建一块小图，几十张一起来能把显卡进程占满两百多毫秒，而主线程看着很闲。一律走 `lib/coverBitmap.ts`（`fetch → blob → createImageBitmap(blob, { resize })`，全程后台线程）。
  - 每帧的循环里别读 `clientWidth` / `getBoundingClientRect`：同一帧里别处刚写过样式，浏览器只好当场重算整页。尺寸在 `resize` 时量一次存着。
  - 看不见的东西也要停：穿行盖着主舞台时，主舞台的动画照样每帧重画、照样占显卡。
  - 查这类问题，录时间线看「主线程 / 显卡进程各忙多少」，再用注入样式逐项关掉、新旧交替跑来定责；只看主线程会得出「不忙」的错误结论。
- **背景滤镜（`backdrop-filter`）里别放位图**（2026-12-24，#476）：`feImage` 引用的 PNG 每帧都会重传给显卡，小图账面几 KB、实占至少 64KB，浏览器迟迟不清，放着不动显存能涨到 4GB。要贴图就用 SVG 画（`lib/glass/displacement.ts`），渐变每条不超过 8 段（再多浏览器可能又改用小贴图）。`feImage` 直接引用页面里的图形在 `filter` 里有效，在 `backdrop-filter` 里整个滤镜失效且不报错，所以改玻璃一定要拿真画面比，不能只看内存。量法：`app.getAppMetrics()` 里 GPU 进程的 `privateBytes`，放着不动每秒记一次，看它走不走平。
- **YouTube 没有的封面档位不会报错**（2026-12-24，#482）：状态码是 404，但带着一张 120×90 的灰图，`<img>` 照样触发 `onload`，只有 `fetch` 看得出来。`hqdefault`、`sddefault` 是 4:3，横屏视频上下带黑边；`mqdefault`（320×180）没有黑边，每个视频都有。
- **酷狗封面的 0 档不都是原图**（2026-12-24，#481）：专辑图、歌单图的 0 档是原图；歌手头像（`softhead`，没有专辑图的歌用它）的 0 档只有 52 像素，1000 才最大。
- **浏览器同时只肯挂十来张图**（2026-12-24，#480）：Chromium 一个页面里低优先级的图片总共约 10 个位子、每家 6 个（用 HTTP/2 的图床大多不受限）。实测两家不回话的图床各挂 6 张，正常那家一张都取不到。在代码里「让出名额」没用，请求还占着浏览器的位子；要么限制同时挂几张，要么真的取消。
- **造断断续续的网络别用整齐的周期**（2026-12-24，#480）：断网周期正好和重试间隔合拍时，每次重试都落在断开的那段，看着像卡死。
- **图片失败一次就是永远失败**（2026-12-24，#479）：`<img>`、CSS 背景图、`new Image()` 失败后浏览器都不会再取；自己写的缓存如果把「没取到」和「本来就没有」记成一样，会一直错到退出，存盘的话重启也不好。写这类缓存先想清楚失败要不要记、什么时候忘掉。
- **界面回归别一次开太多页面**（2026-12-24，#479）：`ui-races-regression.cjs` 一批十个左右没事，加到十四个后每次随机红一条等超时的，拆成两批就稳了。要用网络替身的，在打开页面之前装好（`before`），不然第一次会真去查假域名，偶尔卡满 30 秒。
- **性能套件的历史数字不能直接当基线**（2026-12-22，#470）：换一份歌单资料、换一天，结果就不同。这天穿行切歌（`travel-switch`）P95 21–25ms、过不了线，改动前后互有高低，Electron 43 和 45 也一样；12-01 那版（cdfedde）当时是 8.4ms，这天重跑也要 16.8ms。要判断是不是自己改慢的，就同一天、同一份资料、新旧两版交替各跑两遍以上再比；单跑一遍有 ±20% 的起伏，有人在用电脑、或者开着远程桌面（刷新率会变）时量的都不算。还分不清就别量时间，数送给显卡的东西：无头浏览器里给 `texSubImage2D`、`drawArraysInstanced` 包一层计数，同一批歌两版各放一遍，次数和面积一样就不是自己加的。
- **给玻璃滤镜加步骤，要在真机上开面板看帧数**（2026-12-22，#470）：`backdrop-filter` 里的 SVG 滤镜每多一步，整块面板就多算一遍，无头检查测不出来。薄玻璃第一版步骤太多，真机打开左面板后一帧都不出；现在只折射一遍、过一条色调曲线，开着左面板来回拖星云，平均每帧 5ms 上下，和原来的玻璃差不多。
- **播放队列和曲库共用同一个数组**（2026-12-22）：`playSong(track, songs)` 直接持有传入的数组。队列要增删时整份换新，不能 `push` / `splice`，否则曲库跟着变，所有编号错位。队列下标和曲目 id 也可能不同，跨会话只能记曲目 id。
- **点播先取链、再交给播放器会丢掉「后点的取消先点的」**（2026-12-22）：先后顺序由 `AudioPlayer` 的代次保证，界面层不要自己 `await resolveSong`。换歌单同理，用 `usePlaylistImport` 的载入序号。
- **模拟断网要拦到「写数据」那一层**（2026-12-22）：只拦新连接或 DNS 不够，已建好的长连接还能取到播放地址，音频却下不来，看着像断网修复没生效。空闲的长连接不在 `process._getActiveHandles()` 里，要在主进程里同时拦 `net.Socket.prototype.connect` 和 `_writeGeneric`，放行本机回环。
- **同一个会话的 `webRequest`，每种监听只认最后注册的那个**（2026-12-24，#474）：再注册一次就把前一个顶掉，不报错。汽水登录里原来注册了两次 `onBeforeRequest`，把 bdms.js 换成本地文件的那次从来没生效过，注释却一直说「离线可用」。要管几类地址，写在一个监听里分支。`electron/main.cjs` 里网易云、QQ、酷狗的来源头也是这样从没生效过，#477 删掉了，只留酷我。
- **只让某个登录分区断网**（2026-12-24，#474）：`session.enableNetworkEmulation({ offline: true })` 在 Electron 45 上没拦住页面，也没拦住 `session.fetch`。改用 `session.setProxy` 指到一个不存在的代理、放行 127.0.0.1，再 `closeAllConnections()`；只断某个域名用启动参数 `host-resolver-rules`。
- **`webContents.executeJavaScript` 会等整页加载完**（2026-12-24，#474）：页面里有一条请求卡着不回来，`await loadURL` 和它就一起等（Chromium 约 30 秒才放弃没握上手的连接，握上手的能一直等）。要在加载中就问页面，等 `dom-ready` 之后用 `webContents.mainFrame.executeJavaScript`。
- **曲目里不能放大块数据**（2026-12-22）：曲目随会话整份写进 localStorage，每次换歌都重写一遍。本地封面以前编码在曲目里，24 首就让每次切歌卡 0.28 秒。图片存成文件，曲目里只放地址。
- **`Uint8Array` 没有 `toString('base64')`**（2026-12-22）：music-metadata 11 起图片是 `Uint8Array` 不是 `Buffer`，照旧调用不报错，得到的是「255,216,…」。要编码先 `Buffer.from(...)`。
- **真实数据才会暴露的问题**（#106）：真实搜索接口会把命中词包成 `<em>…</em>`，QQ 评论里有 `[em]e400835[/em]` 表情代码，真实队列有七八百首。用户已允许用真实数据测试：复制一份用户数据目录到临时目录，用包装脚本 `app.setPath('userData', 副本)` 启动，不碰真实目录。
- **QA 里只打印、不断言的步骤等于没测**（2026-11-13，#105）：底部进度条从来没挂上 ref、点了不跳转，而 `qa.cjs` 的 seek 步骤只打印 currentTime，一直显示「通过」。新增或改动 QA 步骤时，每一步都要进 `failed` 条件。网络音频刚缓冲时浏览器不允许远距离跳转，所以进度条的断言看的是 `seek` 的调用参数，不是 currentTime。
- **`AudioPlayer` 里 `pos` 是播放顺序 `order` 的下标，不是队列下标**（#105）：`order[pos]` 才是队列下标。`insertNext` 曾误写成 `order.indexOf(pos)`，只有顺序模式、没插过队时才碰巧对。
- **遮罩下面的弹窗不要挂折射滤镜**（2026-11-13，#103）：给评论弹窗加了 G3 边缘折射后，用户桌面上一打开评论就整窗黑屏，重开依旧。本机用同一份构建、复制过来的用户设置、同一首 QQ 歌和真实评论，真实屏幕截图都正常，没能复现。弹窗下面是全窗口的遮罩（`backdrop-filter: blur + brightness`），弹窗的 SVG 折射滤镜要叠在它的结果上，这是和侧面板唯一不同的地方，于是撤掉弹窗的折射。如果以后又出现，先看是不是叠了两层背景滤镜。
- **带内边距的滚动区里，`position: sticky; top: 0` 停在内边距以内**：`.sd-scroll` 顶部有 16px 内边距，sticky 元素停在离顶边 16px 处，不是贴边。需要贴边的浮层放到滚动区外面。
- **QA 的帧耗时受本机负载影响很大**：同一个构建，不同时间跑可能从 4ms 变成 9ms。判断某个改动有没有拖慢性能，要在同一时间段把改动前后的构建各跑一遍对比。
- **舞台卡片不要带 backdrop-filter**：旧卡片每张都有 `backdrop-filter: blur(14px)`，几十张同时渲染开销很大。P2 去掉后，空闲帧耗时从 6.6ms 降到 4.4ms。需要玻璃的只有 hover 时那颗播放球，而且只在 hover 时注册折射滤镜。
- **测试数据里的歌曲直链会过期**（网易云直链有效期约数小时，过期返回 403），真实数据截图前要先重新取数据。
- **`--ly-a` / `--acc` 不一定是封面色**（2026-12-02，#375）：它们由 `applyEnvironment` 按「当前背景媒体」写入，用户用壁纸 / 自定义图片时就是壁纸取色。新做一个盖住主舞台背景的场景（星流这类）时，歌词和强调色要读 `applyCoverStats` 写的 `--cover-ly-a` / `--cover-ly-b` / `--cover-acc`（始终按当前封面算），在场景根节点上把 `--ly-a` 等改指过去即可：#376 起统一写在 `styles.css` 的聆听场景规则（`.ls-root, .lyric-page, .travel-stage, .flow-stage`），新场景把根类名加进去；脚本里直接读根节点颜色的（如版面套印 `bold-e.ts` 的 `plateColors`）要读 `--cover-*`。测试时记得切到壁纸背景看一眼，环境光模式下两组同值，看不出区别。

### 舞台卡片的 DOM 成本（2026-11-16，#133 方向原型）

- 一张卡片（article + 封面 + 标题 + 播放球，约 8 个节点）每帧改 CSS 变量 / transform，样式重算约 50µs。几百张同时变动（缩小看一大片时）拖动每帧 40ms 以上。
- 对照实验排除了：封面阴影、will-change、透明度、`transform-style: preserve-3d`、逐帧改 z-index，都不是原因。
- 做法：屏幕上 56px 以下的卡片不挂 DOM，改在画布上画圆角缩略图（drawImage 很便宜）；同帧互斥归属 + 视口内优先 + 边界双滞回（#268 / #269 已取消 56–72px 半透明交叉双画）。DOM 卡片上限 140 张。
- 卡片组件在 pan / zoom 变化时不必重渲染（位置由帧循环写）；React 初始样式里不要写由帧循环管理的值（比如透明度），否则每次重渲染都会被打回初始值。

### 听音空间：混合模式与背景模糊（2026-11-16，Player P2）
- **`mix-blend-mode`（环境透色）和 `backdrop-filter`（遮罩）都只在「同一个合成组」里起作用**。任何建立层叠上下文的祖先（`position: fixed`、带 `z-index` 的定位元素、`opacity<1`、`transform`、`filter`、`mask`）都会把子树隔离成一组：组里的混合只和组内已画的东西混；组里一旦有混合，这个组还会变成单独的渲染面，组内 `backdrop-filter` 就采不到组外的画面（遮罩等于没模糊）。
- 实际踩到的：听音空间根层最初是 `position: fixed; z-index: 45`，歌词一开始混合，遮罩就失效——背后的星云清清楚楚、歌词读不了；打开右栏详情时歌词隐藏、没有混合，遮罩又正常了。
- 现在的做法：根层 `position: absolute`、不设 z-index，和舞台同在 `.app`（fixed，整页一组）里；听音空间存在期间用 `.app:has(.ls-root) .stage-3d { z-index: 0 }` 把舞台从 10 降到 0，按 DOM 顺序叠在下面。需要盖过播放条的飞行大封面单独一层（fixed、z 55），它不参与混合。
- 星云上的漫游歌词带聆听模式逐帧写的内联透明度，样式表要 `!important` 才压得住。

### 歌词字体回退（2026-11-16）
- 字体栈里拉丁字体必须排在中日韩字体前面。Newsreader / Inter 没装时，如果下一个就是思源宋体，弯引号 ’ 会用中文字体的全角字形，`I’m` 中间出现一大段空。现在回退到系统的 Georgia / Segoe UI。
- 逐字歌词解析时 text 会 trim，英文靠 `LyricWordUI.space`（原文这个词后面有没有空格）还原词间空格；没有这个信息时才对照整行文本推断。「stronger.」这类带标点的英文词以前会被判成非拉丁，空格全丢。

### 打包字体（2026-11-16）
- 单文件构建会把 import 进来的 CSS 里的 `url()` 资源全部内联成 base64，字体不能这样放（6MB 会塞进 index.html）。现在字体文件和 `fonts.css` 放在 `public/fonts/`，由 `lib/fonts.ts` 在运行时插 `<link>`，Vite 不处理。
- 用 Python 补丁写正则时，「两个反斜杠加 b」在传递中会被收成一个，Python 再把它当成退格符（0x08）写进文件，正则静默失效。改完正则要查一下文件里有没有 0x08。



- **共享 `.git`**（两工作区时期的记录；2026-11-16 起只剩一个工作区）：main 与 UI 服务两个工作区属于同一个仓库，在任一处 `git checkout` 会改变另一处的分支状态。现象：切了分支后另一个目录"像被回退到旧版本"。规避：两个目录各自固定在自己的分支上。
- **工作树目录改名 → 注册失效**：`git worktree list` 显示 `prunable`，旧路径下的 git 操作异常。解决：`git worktree repair <改名后的路径>`。
- **Windows 长路径导致工作树删不掉**：`git worktree remove --force` 删除含 `node_modules` 的工作树时报 `Filename too long`。解决顺序：① `git config core.longpaths true` 后重试；② 仍失败则用 `robocopy <空目录> <目标> /MIR /NFL /NDL /NJH /NJS /NP /R:0 /W:0` 清空（robocopy 原生支持超长路径），再用非递归方式删除空壳。注意 `Remove-Item -Recurse -Force` 在受管环境可能被安全策略拦截，可改用 `[System.IO.Directory]::Delete($path, $true)`。
- **删除前先确认远端有备份**：移除工作树或目录前，用 `git ls-remote --heads origin <branch>` 确认分支已推送；本地 `node_modules`、`dist` 都可再生。

### QA 脚本的本机依赖（换机器必改）

- `scripts/qa.cjs` 已改为经 `scripts/qa-env.cjs` 找依赖（后端整修 #B1）：可用环境变量 `NEBULA_QA_MODULES`（playwright-core / pngjs 所在的 node_modules）和 `NEBULA_CHROME`（Chrome 路径）覆盖，默认仍指向本机。**2026-11-29 发现默认路径（Codex 运行时的 `dependencies/node/node_modules`）已被清掉**，不设环境变量时 `pnpm qa` 直接报「QA 缺少 playwright-core」。#331 起按用户要求把两者装成了项目 devDependencies，`pnpm install` 后直接可跑，默认路径已从 `qa-env.cjs` 删除；`NEBULA_QA_MODULES` 仍可覆盖。`scripts/desktop-play-smoke.mjs` 是否同步未核对。outputs 目录已于 2026-11 改为相对路径 `../lyrae-build/web`（与 `vite.config.ts` 的 `outDir` 保持一致，改一处须同步另两处）。

### 平台登录

- QQ 扫码（ptlogin2）为实验性实现，可能随 QQ 风控变化失效。
- QQ“我的歌单”必须走 musicu.fcg POST（music.musicasset.PlaylistBaseRead/GetPlaylistByUin，备用 UserSonglistService）；旧的 fcg_user_created_diss 登录态下已返回空列表。
- QQ 退出登录需同时清空 `persist:qq-music-login` 分区（cookies+localstorage），否则官方登录窗口会残留旧账号自动登回。
- Spotify（#165 起）：默认用 Spotify 桌面客户端的公开 Client ID（开源播放器 librespot 等都用它），不用注册；设了 `SPOTIFY_CLIENT_ID` 环境变量则用自己的。回调地址必须是 `http://127.0.0.1:5588/login`。**Spotify 在用户登录之后才检查回调地址**，不登录无法验证它接不接受。旧代码续期读的是那个从没配过的环境变量，登上一小时后必失效（#165 已修）。
- 酷狗登录（#164 起）：改为手机端扫码。网页登录窗口拿到的是网页票据，「我的歌单」接口（`v7/get_all_list`，云歌单服务）只认手机端票据，网页票据一律返回 20017。旧代码把错误吞掉返回空列表，登录状态又只看本地有没有 Cookie，所以长期「已登录但歌单是空的」。签名排查口诀：签名错误返回 20006，签名对了但票据不认返回 20017。手机端签名是参数按 key 排序后直接拼接，**不加 &**；取链第四路 `fetchGateway` 的旧 `androidSign` 用了 &，大概率一直失败，没改。扫码成功后的路径要用户扫一次才能验证。
- 汽水登录：已完成（签名引擎 + 扫码 + 凭证捕获；曾遇 2046 二次验证，现正常；#230 补过期核验；#474 起字节跳动的两个签名脚本登录时现取，**不要放回仓库**）。汽水网页 / PC 取链曾因服务端按出口 IP 风控放弃，#212–#216 已按车机协议落地：抖音扫码授权后本平台出声（标准音质）、歌词免授权，详见上方「汽水车机协议」。

### YouTube Music（2026-11-18，#185）

- **OAuth 只认电视端身份**：自建 Google Cloud 客户端、YouTube Music 网页端身份带 OAuth 令牌一律 400（ytmusicapi、yt-dlp 都因此放弃了 OAuth）。电视端身份 + 设备码能用，用户在默认浏览器的 google.com/device 输入代码，复用浏览器里的 Google 登录。
- **电视端读得到 / 读不到**：资料库（`FEplaylist_aggregation`）、YouTube Music 资料库（`FEmusic_liked_playlists`，返回的是二级导航里的「播放列表」页签）、赞过的视频 `VLLL`、普通歌单 `VLPL…` 都能读；「赞过的音乐」`VLLM` 只有头部，正文是「此播放列表中尚无视频」，换播放队列（`next` + playlistId LM）也是空的。自动合辑 `RD…` 打开报错。资料库的 continuation 返回同一批，不用翻页。
- **赞过的视频混着普通视频**：用户实测里有播客、几个小时的游戏实况，既不是歌也找不到音源，所以 LL 丢掉超过 15 分钟的视频。
- **跨平台兜底的边界**：副本抽查里真正的歌都命中了 QQ；找不到的是翻唱合唱、现场版、YouTube 上用罗马音写的日文歌名（如「Ame Wo Matsu」= 「雨を待つ」）。
- **令牌**：访问令牌实测约 23 小时有效（expires_in 约 83000 秒），仍按 50 分钟提前续；续期响应不带新 refresh_token。无效 access_token → youtubei HTTP 401；无效 refresh_token → HTTP 400 `invalid_grant`；轮询等待中是 HTTP 200 + `authorization_pending`。
- **封面**：`i.ytimg.com`、`yt3.ggpht.com`、`yt3.googleusercontent.com` 都带 `Access-Control-Allow-Origin: *`，不用补跨域头；视频缩略图是 16:9。

### 歌词判定按语种、日语补罗马音（2026-11-19，#197）

- **「够好」不能一刀切要求翻译**：中文歌本来没有翻译，以前也被判「不够好」，每首都去三家搜一遍、只能缓存 6 小时。现在按正文语种判（`lyricComplete`）：中文只看逐字；外语还要翻译；日语还要罗马音。
- **日语罗马音按「要注音的行」算**：日语歌里常夹英文句，英文句本来就没有罗马音，按全部行算八成会把这类歌永远判成不够好（试跑时发现）。只算含假名 / 汉字的行。
- **复制正在运行的软件的配置**：软件开着时，Chromium 的 Cookies 数据库（主分区、`Partitions\applemusic-login`、汽水验证分区）被独占锁住，任何方式都读不出来；robocopy 默认对锁住的文件无限重试（每次等 30 秒），看起来像卡死。复制时加 `/R:0 /W:0`；要 Apple 的登录就得等用户关掉软件再补这几个文件。
- **Spotify 的访问令牌只有 1 小时**：副本里去掉续期令牌后，访问令牌一过期就读不了 Spotify 歌单。要用 Spotify 歌单时，趁令牌还新先把曲目列表存到本地，后面的实测只用这份列表（兜底播放、歌词都不需要 Spotify 令牌）。

### 批量实测打到真实账号的限流（2026-11-19，#203）

- **不要批量取播放地址**：按 app 真实流程（先解析播放地址）跑 1472 首 QQ 歌单、并发 2，约 600 次后 QQ 取链接口返回 `req_0.code 104009`（我们报 UPSTREAM_ERROR），QQ 搜索、歌词补丁也跟着停了；用户真实 app 用同一张票据，一起受影响，约 45 分钟后自己恢复。批量统计歌词时，实际出声那首按匹配推断（`searchKeyword` + `recordingMatch` + `matchScore≥.55`，网易云优先），不取地址。
- **跑之前先告诉用户要请求多少次**；脚本带看门狗：每 40 首探一次网易云和 QQ 搜索，不通停 10 分钟，再不通就整轮停。抽样（每平台 300 首）足够看出缺口，压力只有全量的四分之一。
- **实测期间别让 QA 改掉实测用的包**：`qa:backend` 会重新打 `dist-main/index.cjs`，后台实测每换一个平台重新加载它；实测前先复制一份（放在 `dist-main/` 里，已被忽略）专门给实测用，用完删。
- 网易云搜索第一次请求冷启动要近 2 秒；脚本里先调 `primeNcmApi()`，探测失败重试一次再判不通。

- **真取地址的实测可以做，但要慢**（#212）：9 平台各 30 首、并发 1、每首间隔 3 秒、看门狗盯 QQ 104009，全程没触发限流。副本里删掉 Spotify 续期令牌、不建 QQ 自动续期服务（在副本上续期会顶掉用户真实 app 的票据）；只想用 Spotify 访问令牌探接口时，把记录里的 `token`（续期令牌）清空即可，副本就没法续期。

### 收尾轮的经验（2026-11-20，#206–#216）

- **先逐首看失败原因，再改**：酷狗 7 首放不了，查下来是酷狗歌名带着「歌手、歌手 - 」（整个歌单 34% 的歌），修一处找回 5 首；网易云逐字缺口逐行分类后才发现「拆句」「对方一行里的一段」「局部偏移」三类能补、「版本不同」不能补。
- **改了合并规则要看上一层有没有用到**：#214 的逐行补配在固定偏移那条路上根本没被调用（整份换只要比现在多就直接用），单测过了、实际不生效；要拿真实歌逐步复现到最终结果。
- **放宽匹配看「人数」这类结构特征**：#211 放开英文歌名的不同文字歌手名，认错的两首都是两边歌手人数不同，加这一条就挡住了。
- QQ、酷狗、酷我对很多歌给的是同一份歌词（同一个歌词供应方），多一个来源不一定多一份数据。
- **汽水车机协议**（#212–#216）：
  - 音频 CDN 见到 `Referer: https://www.qishui.com/` 就回 403（不带头、只带 Origin / UA 都是 206）。取音频一律走 `http.mediaHeaders`，不要直接用 `PLATFORM_HEADERS`；这个问题回归测不出来，只有扫码后真取地址才看得到。
  - 汽水网页 SEO 歌词接口（`seo_track`）现在只回 `status_info`，没有歌词；歌词在车机 `/media/mget/` 的 `display_info.lyric_info` 里，**匿名就能取**（随机设备 id、不带 user_id）。
  - 取播放信息的 `vod-luna.douyin.com` 偶尔连接被重置（5 秒超时），隔一会儿就好；失败返回 null 交给兜底。
  - 拿用户真实授权测时：只拷 `qishui-car` 一条、先看离过期还有多久（到期前 1 小时内才会续期，续期会换票据），用完删副本。
- **agent 改文件别在 shell 里内联代码**：在 bash heredoc / `node -e` / python 里写含 `\b`、`\d`、`\n`、反引号的替换内容，反斜杠和反引号多次被吃掉或被当成命令替换（正则失效、字符串里换行断开、组件文件被写坏），而且类型检查不一定能发现（`/^d{1,30}$/` 照样合法）。要么用编辑工具，要么把脚本写进文件再运行。

### 逐字被自己的规则丢掉（2026-11-19，#196）

- **网易云的普通歌词和逐字歌词开头不一样**：同一首歌两份正文相同，但每行开头常差几百毫秒（实测 44 首 2471 行里 1330 行文字一样、只是差超过 250ms，中位 430ms，九成在 1.1 秒内），逐字那份更准。以前前后端都要求 250ms 内才挂逐字，网易云自带逐字的歌有一半以上的行显示不出逐字。现在后端统一把行时间校准到逐字（1.2 秒窗口、正文相同、顺序一致）。
- **跨平台分句不同很常见**：不同平台同一首歌通常只有 55%～75% 的行正文完全一样，以前「整首八成对上才采用」导致整首放弃；现在逐行补。剩下补不上的多是两边歌词版本真的不同（如某首网易云 62 行只有 24 行能在 QQ 找到）。
- **对比脚本的坑**：在草稿目录里打包的旧后端，运行时依赖（网易云接口模块）找不到，网易云请求全部失败但不报错——会把「改动前」测得很怪（全部 4 秒超时、只剩 QQ）。Electron 主进程也不认 `NODE_PATH`。旧包要放进仓库的 `dist-main/`（已被忽略）里跑，用完删掉；两份后端不要放在同一个进程里跑。

### 歌词新来源（2026-11-19，#195）

- **AMLL 接口**：`api.amll.dev/v1/lyrics/get` 支持 `ncmMusicId`、`qqMusicId`（只认数字 songid，songmid 返回 404）、`appleMusicId`、`spotifyId`、`isrc`；没收录是 HTTP 404；`/v1/lyrics/search?q=` 能按文字搜，记录里同时带各平台 id。约 0.5 秒。根路径 404 是正常的。
- **AMLL 覆盖**：用户网易云歌单抽 150 首命中 24 首（16%），命中的全是逐字、17 首带翻译——覆盖不广但质量高（社区手工打轴，有背景人声、对唱标记）。真实文件实测：日文歌带翻译 + 罗马音、英文歌带翻译都能完整解析；背景人声里的翻译随背景人声一起丢掉（如某首 82 条翻译、63 行正文）。
- **Apple 逐字歌词覆盖**：用户 Apple 资料库 60 首 59 首有歌词（37 逐字、22 只有逐行），13 首有背景人声，多数带演唱者标记；带 `l=zh-Hans-CN&extend=ttmlLocalizations` 时约一半附中文翻译；约 0.8 秒一首。用网易云的歌按「歌名 + 第一个歌手」去 Apple 目录搜，40 首配上 33 首、21 首拿到逐字（中日韩歌 24 首里 9 首）。没订阅的号读不了（同资料库）。
- **测 Apple 要连 Cookie 加密密钥一起复制**：Electron 的 Cookie 用配置根目录 `Local State` 里的密钥加密，只复制 `Partitions\applemusic-login` 读不出登录。
- **参考项目的 TTML 解析库 `@applemusic-like-lyrics/ttml` 是 AGPL**，只能借思路。

### Apple Music（2026-11-19，#191）

- **Electron 里能用**：官方 Electron 不带 Widevine，但 music.apple.com 照样加载、MusicKit 照样初始化（版本 `playback/AppleMusic-2646.4.0-external`），只是不能出声；只有 `mk.api.music`，没有 `mk.api.v3`。Apple ID 在页面里直接登录（不弹新窗口，Apple 没拦），分区持久化后重启仍登录。UA 要去掉 Electron 片段。
- **没有订阅读不了资料库**：`/v1/me/library/*` 一律 400 + `40015`（`privilege: CloudLibrary`），最近播放是 `ListeningHistory`；`/v1/me/account?meta=subscription` 的 `meta.subscription.active` 能直接看订阅状态。这不是掉登录。用户第一个测试号就是这种情况。
- **资料库曲目没有 isrc**：要在 tracks 请求上加 `include=catalog`，从 `relationships.catalog.data[0].attributes.isrc` 拿。资料库曲目 id 有 `i.`、`a.` 两种开头；`catalogId` 在 `playParams` 里，自己上传、匹配不上目录的歌没有，而且歌手、专辑、封面基本是空的（只有歌名），跨平台很难找到。
- **歌单列表不给曲目数**（attributes 里没有 trackCount）。逐张读 `tracks?limit=1` 的 `meta.total` 能拿到（实测 12 张全对，单个约 1–1.5 秒），在页面里并行读 12 张只多约 0.4 秒（#192）。`meta.total` 把歌单里重复的歌也算进去（如 646），导入后去重是 644。
- **分页**：`next` 是相对地址（如 `/v1/me/library/playlists/{id}/tracks?offset=100`），每页 100 首约 1 秒；644 首歌单约 10 秒。
- **社交资料常为空**：`/v1/me/social-profile` 200 但 data 为空数组，昵称只能回退「Apple Music 用户」。
- **测试**：真实账号测试用实验时的空配置（独立 userData），登录只在那份配置的分区里，不碰用户的真实配置。

### 酷我 / 波点头像、空封面歌单、登录页宽度（2026-11-18，#184）

- **酷我 Cookie 值带双引号**：官网写的 `pic3`（头像）是 URL 编码后再包一层 `"…"`，以前按「以 http 开头」判断，整条被丢掉。昵称在 `uname3`，不是 `username`。第三方登录（`t3=weixin` / qq）时头像是 `thirdwx.qlogo.cn` / `thirdqq.qlogo.cn`，末段 `/132` 是缩略图，换 `/0` 取原图，可升 https；酷我自己的图床仍保持 http。
- **波点 `users/login` 不能用来读资料**：GET（签名与否）一律 HTTP 500 `Service error`，只有扫码换凭证（POST + authType 10）能用。`/api/ucenter/users/info`、`profile`、`detail` 等猜测路径同样 500 / 404。资料改从 `playlist/userCreate` 读：每个歌单带 `author { id, name, icon, isVip }` 和平铺的 `creatorId / creatorName / creatorIcon`，取作者是本人的那一条。没有自建歌单时没有头像，昵称回退到登录时存的。
- **没封面的歌单**：酷我「我喜欢听」的 `pic` 为空。`nebula:login:playlists` 对空封面的歌单（最多 8 张）补第一首的封面，进程内缓存；适配器有 `fetchPlaylistFirstCover` 就用（酷我只取 5 首），没有就退回整份 `fetchPlaylist`。歌单详情 / 导入同样兜底。
- **内嵌登录页按宽度适配**：官网首页按桌面宽度排版（QQ、酷我约 1000–1050 CSS 像素），弹窗正文区装不下时只露左上角。`embeddedSheet.cjs` 的 `createWidthFitter` 量 `scrollWidth` 与 `clientWidth`，溢出就整页缩小（下限 0.5），弹窗变宽回到 100% 重量。不能沿用记下的最大宽度：酷我页面宽度跟着视口走，缩放过程中一瞬间的溢出会被记成排版宽度，之后放不大回去。登录弹窗宽度同时从 900 放到 1100（与壁纸库一致）；1440×900 窗口下两家都是 100% 无溢出，最小窗口（1024）下约 0.87。

### 汽水封面（2026-11-18，#183）

- **图床不认不带尺寸后缀的地址**：`p3-luna.douyinpic.com/img/<uri>` 直接请求返回 400 JSON；`~c5_宽x高.jpg` 正常（超过原图时给原图），`~tplv-obj.image` / `~noop.image` 给原图。以前歌曲封面没补后缀，导致歌曲和借用首歌封面的歌单全都空白。现在歌曲补 500、歌单补 300，大封面原图候选用 `~tplv-obj.image`。
- **图床不带跨域头**：星云小封面、取色按跨域方式加载（`crossOrigin='anonymous'`），没有 `Access-Control-Allow-Origin` 会整张加载失败。主进程给 `*.douyinpic.com` 的响应补跨域头。

### Spotify 续期（2026-11-18，#181）

- **refresh_token 是一次性的**：每续一次换一张新的，旧的作废；拿作废的去续返回 `400 invalid_grant / Refresh token revoked`。所以续期必须全局只有一个在进行：启动时账号页、兜底排序会同时查 Spotify，以前并发的几个 401 各自续期，第二个拿旧令牌去续就会失败，甚至把整组登录吊销。现在 `refreshToken` 单飞，401 时先看令牌是否已被别的请求换掉，是就直接重试。
- 访问令牌 1 小时有效；写入超过 55 分钟就在请求前先续。

### 酷我（2026-11-18，#180）

- **取链返回 200 也可能是提示音**：无版权、会员或不存在的歌，`antiserver.kuwo.cn/anti.s?type=convert_url3` 照样回 `code:200` 和地址，地址指向同一个约 11 秒的提示音文件（`…/588957081.mp3`）。适配器先按文件名拒绝，再用 1 字节 Range 读总长，比「时长 × 128k × 0.4」小就当成不完整，交给跨平台兜底。
- **匿名只有 128k**：320kmp3、2000kflac 匿名返回提示音，`format=flac` 直接拒绝。登录后能不能拿到高音质待真实账号核验。
- **网页版没有「我的歌单」和登录核验接口**：官网登录后只写 `userid`、`sid`、`websid` 等 Cookie。「我的歌单」用歌单服务 `nplserver.kuwo.cn/pl.svc?op=getuserlist&uid=…`，只给 uid 也能读到公开歌单；列表里混有无标题的系统占位项（PC_DEFAULT / RADIO / ORDER），要过滤。
- 打开 `https://www.kuwo.cn/?login=open` 会自动弹出登录框。
- 封面和头像保留 http：酷我多级 CDN 的 https 证书不匹配。专辑图 `/albumcover/120/` 改 `/500/`、歌单图 `_150.jpg` 改 `_500.jpg` 都可用。

### QQ 登录续期（2026-11-18，#178）

- **官方网页不给 QQ 号登录续期**：y.qq.com 前端脚本里只有读 Cookie、过期就登出，以及微信登录换 access_token 的 `login_get_musickey.fcg`。所以「后台开官方网页让它自己续」走不通，只能直接调 `music.login.LoginServer/Login`。
- **网页登录没有 refresh_key 也能续**：传 openid（psrf_qqopenid）、access_token、refresh_token、musickey、musicid、expired_in（psrf_access_token_expiresAt）、loginMode=2，comm 里 tmeLoginType=2。返回新 musickey、musickeyCreateTime、keyExpiresIn=259200（3 天）、expired_at（授权到期，不变）。续完后旧票据仍然有效（实测）。
- **两套登录类型编号**：Cookie 的 `login_type` 1 = QQ、2 = 微信；TME 接口的 `tmeLoginType` 2 = QQ、1 = 微信，Cookie 里也带着 `tmeLoginType`。`qqComm` 现在把 login_type 原样当 tmeLoginType 发（QQ 号发成 1），播放、核验、会员查询都正常，没改；续期请求单独写成 2。
- **keyExpiresIn 不是硬期限**：服务器建议 3 天，但旧票据实际能用几周。续期按「用满 2 天」提前续，不靠它判断过期；过期以 GetLoginUserInfo 的 1000 / 104400 / 104401 为准。
- 实测脚本只在会话草稿目录：先复制配置，只打印返回码、字段名、长度、是否和旧值相同、时间戳。

### 跨平台歌词与内容（2026-11-17，#163）

- **两平台歌词时间轴不是固定偏移**：网易云和 QQ 是两套人工打的时间轴，同一句开头常差几百毫秒，而且每句差得不一样。原来的固定偏移对齐要求 95% 的行误差 ≤180ms，所以几乎全部失败：网易云来源的歌只有 15% 有逐字，补全也救不回来。现在固定偏移失败后再按正文逐行配对（`retimeByText`）。
- **署名行写法五花八门**：「制作人: X」「音乐设计/监制: X」「Lyrics by：X」，以及没有冒号的「编曲정준일」。它们会拉低配对比例、虚增分母，正文行要把「短标签 + 冒号」的行排除。没有冒号的那种由前端在正文开始前过滤（#167）。
- **QQ 登录过期时整库 QQ 歌停在「请重新登录」**，不兜底、不跳歌。这是按第二轮任务书故意这么做的；#178 起 QQ 号登录会自动续期，只有续不上时才会走到这里。
- **QQ 歌词的罗马音只给部分行**：韩语歌只有约两成完整；QQ 自带的罗马音是「一个音节一段」的写法。后端补的是按词的写法，前端按原文逐字对齐拼回（#167）。

### 真实数据测试的做法（2026-11-17）

- **副本里必须去掉 Spotify 的令牌**（2026-11-18 教训，#181）：Spotify 的 refresh_token 用一次就换新、旧的立即作废。副本里的软件一续期，用户真实配置里的那张就被吊销，用户那边显示「登录已过期」、只能重新授权。除非专门测 Spotify 且已告知用户，复制配置后先删掉 `cookies.json` 里的 `spotify` 一项。QQ 续期实测过旧票据仍有效，不受此限。
- **Apple Music 的登录不在 `cookies.json` 里**（2026-11-19，#191）：`cookies.json` 只有一条不含凭据的标记，真正的登录在官方页面的分区 `Partitions\applemusic-login`。测 Apple 时要连这个分区一起复制（可跳过其中的 Cache / Code Cache / GPUCache）；只复制 `cookies.json` 的话，软件会认为已登录但页面里没登录，读资料库会报过期。用户 2026-11-19 定：以后开发直接用他当前登录着的账号（真实配置的副本）测试，不再单独开实验配置登录。
- **非壁纸专项的桌面副本必须断开 Wallpaper Engine**（#351）：改 `userData` 不能隔离 WE 的命令行。`closeStale()` 会读取复制来的 `wallpaper-live/active.json` 并向本机 WE 发关闭命令；渲染端恢复 `music-nebula.bg` 时也会经 `nebula:wallpaper:set` 进入 `setBackground`，再把静音场景包交给本机 WE。副本排除整个 `wallpaper-live`；在 `require(electron/main.cjs)` 前，用只在测试进程里生效的空实现替换 `WallpaperEngineLive`，同时拒绝 `nebula:wallpaper:*` IPC。启动后断言替换生效、壁纸 IPC 未进真实 handler；不能只把窗口藏起来或事后切省电背景。
- 只用账号配置的副本（`%APPDATA%\music-nebula` 复制到草稿目录），绝不碰真实目录。脚本 `require('dist-main/index.cjs')` 后先 `setCookieDataDir(副本)`，并把 console 全部屏蔽，只输出统计数字，不打印 Cookie、票据或带签名的地址。
- 全库统计跑得很快：1442 首歌词约 3.4 分钟（并发 3），没有遇到限流。这类脚本交给便宜的子代理就能完成。
- 临时目录（`%TEMP%`）里的工作树或 node_modules 可能被系统清理掉一部分（缺 rollup、react 开发版文件）。构建报「找不到模块」时，先删 node_modules 重装。

### 系统推荐歌单的扩展来源（对照 Folia，2026-12-02）

- **参考 Folia 的许可**：chthollyphile/folia-major 是 AGPL-3.0，只借接口地址、参数和返回形状，代码自己写；它依赖的 QQ（`@yakult-green-tea/qq-music-api`）、网易云、酷狗（KuGouMusicApi）是 MIT，波点（`bodian-music-api`）也是 AGPL，读源码只取路径与参数。
- **网易云 `login_status` 的正文没有顶层 `code`**：身份在 `body.data.profile`；套用「code===200」的通用检查会把它判成不可用（`readNeteaseRecommendation` 不能用在它身上）。`personalized`（带 Cookie）和 `recommend_resource` 前 30 张完全一致，不要重复接。
- **QQ 首页 feed 里 `500/10014/0` 的私荐歌单卡每次请求都不同**（6 张随机），Folia 也没收；稳定的个性化歌单来自歌单广场 `PlaylistSquare/GetRecommendFeed`（一次最多 60，翻页无效）。每日 30 首的两条路（feed 510 → `CgiGetDiss`、`aiDissInfo` dirid 202）是同一份。
- **酷狗推荐卡歌曲的顶层 `hash` 不是歌曲文件**（点评条目的文件），歌曲本体在 `audio_info`；`3014 喜欢这首歌的 TA 也喜欢` 有时整张为空，按空卡跳过。听歌排行的 `p` 是 RSA（无填充，明文右补零）加密 `{clienttime, token}` 的大写 hex，副本账号没有收听记录，行字段没见过真数据。
- **Spotify 访问令牌每小时轮换**（`cookies.set` 触发 `onChange`）：推荐快照的账号键对 Spotify 用常量、轮换不清快照，只有登出才清；代价是不登出直接换授权另一个账号时，旧快照最长留到下一个 06:00 刷新点。
- **推荐快照里的「读一遍」是全有或全无**：多请求来源（酷狗 6 卡、网易云 2 页、QQ 两榜）有任何一次传输失败就整体算暂不可用，不缓存残缺的一份，因为快照在刷新周期内不会再读；某一项合法为空则跳过。
- **本机 Node 能不能直连 YouTube 看当时的网络**：#378 时续期请求失败（要代理），#380 时又能直连并实测了 YouTube Music 星流。连不上时 YouTube Music 只能在桌面应用里复测。

### 星流接入更多平台（对照 Folia，2026-12-02）

- **汽水推荐流用公共读取，不需要有效票据**：`/feed/song-tab/` 只要客户端令牌 + 账号 `user_id`（`common_params`），副本里车机授权的 `expiresAt` 早已过期也照读；包（qishui-music-api）里的 `queue: 'fm' | 'explore'` 只是它本地给请求计数分桶的键，接口是同一个。`count` 可调（10 给 10，20 给 20）。曲目在 `entity.media.track_entity`（`base_info` / `related_info` / `display_info.cover_url`），`player_info` 不碰。汽水星流的登录记录是 `qishui-car`，PC 扫码登录（`qishui`）不代表能读。
- **酷狗私人 FM 是读写混用的接口**：`/v2/personal_recommend` 的 `action` 默认 `play`，另有 `login`（首次拉取）、`garbage`、`click_red`、`black_singer`、`download` 等；Folia 的取批不带任何参数（只有默认 `play`）。请求体里的 `clienttime` 是毫秒、`key = md5(appid + 盐 + clientver + 毫秒时间)`，查询串里的 `clienttime` 是秒，签名要覆盖 JSON 请求体原文。歌曲行没有 `sizable_cover`，封面在 `trans_param.union_cover`（带 `{size}`）；行字段其余与日推同形，复用日推映射。`remain_songcnt` 大于 4 接口不返回歌，我们恒传 0。
- **Spotify 电台的权限风险**：Folia 用 librespot 那一长串授权范围登录，我们的授权范围窄（只有歌单 / 资料库读取）；pathfinder 查询用窄令牌验证过可用，但 spclient 的 `inspiredby-mix/v2/seed_to_playlist` 没人验证过。被拒时星流表现为「暂不可用」，需重新授权才可能好——改授权范围是产品决定，没动。
- **YouTube Music 电台是访客读取**：`next` 以 `WEB_REMIX` 访客身份读 `RDAMVM` + videoId 的队列，不带令牌；登录只用在种子上（电视端令牌读 `VLLL`「赞过的视频」第一页）。电视端读不了「赞过的音乐」`LM`，所以种子里会混进普通视频，超过 15 分钟的丢掉。`next` 的队列项是 `playlistPanelVideoRenderer`（可能包在 `playlistPanelVideoWrapperRenderer.primaryRenderer` 里），歌手 / 专辑看署名行里 run 的 `browseEndpoint…pageType`。本机 Node 对 YouTube 的直连时好时坏（早先记过连不上，2026-12-02 能通），测不通就当没测。
- **令牌轮换 / 票据续期的来源不能拿登录记录当账号**：Spotify / YouTube Music 的访问令牌每小时换，汽水车机票据续期会换整串 JSON。`flowAccountKey` 对前两者用常量、对汽水用票据里的 `userId`，登录记录变化只要仍登录且账号没变，既不关会话也不清历史；登出才清。
- **有状态来源要在新会话前清空**：种子、读到一半的电台、没交完的批次都在提供者闭包里，`FlowProvider.reset` 在开新会话时调用；读取开始后被重置的请求回来要丢弃（`createBufferedFeed` / `createSeedRadio` 里用代数判断）。单次 `pull` 最多交 8 首：会话队列上限 12、低于 3 首才补货，一次给太多会被丢掉且上游不会重发。

### 星流「模式 / 场景」选择器（2026-12-02）

- **网易云 `personal_fm_mode` 是同一个接口**（`/api/v1/radio/get`，多带 `mode` / `submode`），每批仍是 3 首；`limit` 传了也被上游忽略。默认流继续走原来的 `personal_fm`，不改成带 `mode=DEFAULT`（零变化）。`submode` 只在 `SCENE_RCMD` 下有意义。场景 id（`FOCUS`、`RAP` 等 42 个）是网易云自己的参数，清单内置在 `src/lib/recommendation/flowModes.ts`，没有读场景的接口。
- **汽水场景目录只有一组**：副本的 `/feed/mode/`（`feed_mode_block`）只回一个 `场景音乐` 块、45 个场景，不是预想的多组；前端按平台给的分组名原样排，没名字的并进「场景」。场景与偏好（熟悉 / 探索）在请求体里互斥；`scene_mode_select_time` 应在同一场景内保持不变（我们在新会话第一次请求时记一次）。目录按车机账号缓存 10 分钟，读不到只隐藏「场景」。
- **会话换模式要等旧读取结束**：同一平台同一时间只有一次读取（`RecommendationFlow.pulls` 单飞），新会话的第一次读取排在旧会话在途读取之后；旧读取结果因会话已换而丢弃。汽水的请求计数在提供者里，`reset` 后迟到的旧读取不能再给新会话的计数加一（用代际号挡）。测试里别在「旧读取卡住」时 `await` 新会话的 `open`，会死等。
- **全局空格会吃掉弹层里按钮的空格**：`usePlaybackShortcuts` 对原生按钮的空格在 keydown 与 keyup 都 `preventDefault`（避免「切一次 + 按钮再点一次」抵消）。弹层里要让空格选中某项，按钮自己在 `onKeyDown` 里处理空格并 `preventDefault`（全局钩子见到 `defaultPrevented` 的 keydown 就跳过），keyup 由全局钩子拦掉、不会再多点一次。星流来源弹层里原有的来源行（`.flow-source-item`）没做这个处理，空格仍是切播放 / 暂停。
- **河流键要稳**：`FlowRiver` 以 `view.riverKey` 作 React `key`，会话 id 变化会让整条河流重挂。换模式新开的会话沿用旧会话的河流键（`Session.riverKey`），否则换模式会闪一下。
- **前端选择偏好只存模式 id + 场景名**（`music-nebula.flow-modes`）：汽水场景名来自平台目录，不在内置清单里，存下名字才能在目录还没读到时给胶囊写「汽水私人 FM · 驾车」。

### 网易云接口库 4.41 与 xeapi 通道（#383，2026-12-02）

- `@neteasecloudmusicapienhanced/api` 4.41 起部分新接口（风格日推 `recommend_category_songs` 等）走 xeapi 通道，请求前要有系统临时目录里的 `xeapi_public_key`（库的 `generateConfig` 领取，接口 `/api/bsr/sk/get`）。我们的 `ncmApi.ts` 为了省启动时间，`anonymous_token` 不到 24 小时就跳过初始化——现在跳过条件还要求 `xeapi_public_key` 存在，否则新装或清过临时目录的机器会报「xeapi public key is missing」。
- 升级时用资料副本抽查了登录状态、我的歌单、歌单曲目、逐字歌词、评论、歌曲详情、搜索、日推、私人 FM、FM 熟悉模式、风格日推共 11 项，全部正常；没调取播放地址。

### Wallpaper Engine 实时场景（2026-11-29，#335–#337）

- **WE 命令行不接受负坐标**：`-playInWindow` 时 `-x / -y` 给负数，窗口会被放到 (0, 0)。要放到屏幕外，只能等窗口出来后自己 `SetWindowPos`。完全移出屏幕可能被 WE 判为不可见而停渲染，所以只留 1 像素（#336）。
- **Electron 的窗口采集一定带鼠标**：只要鼠标在被采集窗口的范围内，哪怕窗口被别的窗口完全挡住，系统也会把指针画进画面。`getDisplayMedia({ video: { cursor: 'never' } })` 在 Electron 43 里不生效，读回来的设置仍是 `always`，画面与旧式采集完全相同。实测脚本思路：采帧同时读 `screen.getCursorScreenPoint()`，存整帧看对应位置。
- **WE 的鼠标视差只认真实鼠标**：往场景的输入子窗口（`WPEDesktopDX11Window` / `WPELiveWallpaper`）`PostMessage(WM_MOUSEMOVE)` 没有效果，隔离实验里整体位移为 0。Mineradio 的文档也写明它靠「WE 源窗在下面保持真实鼠标视差」，画面用透明主窗口加 DWM 缩略图层显示。结论：视差与「无双鼠标」在采集方案下只能二选一，用户定不做（#337）。
- 实测都在隔离配置 `--user-data-dir=<草稿目录>` 下用 `playwright-core` 的 `_electron` 驱动真实桌面版。用户机器上 WE 主进程常驻，测试只开、关带 `NebulaWE-` 前缀的窗口，不动它的主进程和桌面壁纸。

## 待办 / 后续方向

- [ ] 网易云 eapi 未来若被风控，接入 weapi 自动降级（weapi 通道已实测可用，代码已内置 `buildWeapiRequest`）。
- [x] 登录 Cookie 加密存储（Electron `safeStorage` 替代明文 JSON，已于 #490 落地并保留旧明文原地无缝迁移）。
- [x] 歌词面板上下分区与高亮联动（NowPlayingPanel 已实现上下分区、当前行双高亮、翻译跟随）。
- [x] ~~收藏/喜欢状态持久化与“我喜欢”歌单联动~~ → **已废弃**（2026-08-30 用户决定彻底删除收藏功能：不做平台写回，也不做播放器内部收藏；随 Player P2 重写 NowPlayingPanel 时清除 `liked` 接线）。
- [x] 播放列表队列 UI（UI 分支 Player P1 已完成：常显入口 + 当前项/即将播放、点击跳播、仅即将播放可移除、「下一首播放」FIFO）。
- [x] 评论弹窗/面板渲染（已完成：底部条评论入口 → 评论页；后端 `fetchComments` 已就绪）。
- [x] 左右 Dock 重构（小球 → 胶囊 → 窗口已完成并整合主项目，见 `docs/design/UI_SPEC.md` §5.7）。
- [x] Nebula Player 重构（`docs/design/PLAYER_IMPL_PLAN.md` §3）：P2 听音空间、P5 歌词阅读栏已完成（#118–#131），P3 Music Orb 取消，P4 并入星云漫游歌词，P6 / P8 基本完成，P7 氛围暂缓（节奏光列为加分项）。播放模式循环顺序「顺序→随机→单曲」（2026-11-13）。
- [x] 「液态玻璃」主题：默认主题（`docs/design/NEBULA_UI_SYSTEM.md` §3，磨砂 / 液态为同一模型两组参数），已随材质主题全局化落地并验收。
- [x] **全局 UI 重构**：真源 `docs/design/NEBULA_UI_SYSTEM.md` v1.0（2026-11-09 冻结），§13 的 P0–P4 全部落地并通过桌面验收。GPT 母稿已归档（`docs/design/archive/`，非真源）。
- [x] `README.md` 正式版与 CI/CD 发布流程（#400、#401 起）。
- [x] **平台功能缺口（已完成批，明细见 `PLATFORM_MATRIX.md`）**：
  - 酷我 / 波点 / YouTube Music / Apple Music 九平台收齐（#180–#192）；
  - AMLL / Apple 逐字歌词接入与对齐补全（#195 / #196 / #209 / #214）、汽水车机取链与免授权歌词（#212 / #215 / #216）、酷狗 / 汽水会员识别与酷狗第四路签名修正（#208）、专辑页兜底（#223 / #226）、汽水公开搜索与 Apple 目录搜索（#231 / #232）。
- [ ] **平台功能缺口（仍未做或待真实账号核验，明细与优先级见 `PLATFORM_MATRIX.md` 与 `CONTEXT_SNAPSHOT.md`）**：
  - QQ 微信登录续期；各家本平台专辑页；
  - 需会员 / 订阅 / 真实账号核验项（酷狗超级 VIP、酷我高音质、Spotify / Apple / 汽水搜索等）；
  - 可选 / 暂不排：YouTube 本平台音频（可选优化，暂不调研）、Apple Music 本平台出声（DRM 要原生宿主，暂不排）。
- [x] ~~待用户实测：酷狗扫码登录后能否读到歌单（#164）；Spotify 授权后能否读到歌单（#165）~~ → 酷狗 2026-11-17、Spotify 2026-11-18（#171）用户验收通过。

> 已废弃（不再排期）：Z1 大字号左→右长句「提前检测 + 提前入场」方案（旧第 9/10 点，2026-08-19 用户确认不需要，详见 `docs/design/LYRICS_SYSTEM.md` §8）。


## 后端整修 #B6：线上复测和封面

### 第二轮 #B10：显示归一化必须早于身份拆分

- `<em>`/`</em>` 必须先去掉再按 `/` 拆艺术家，否则闭合标签会造出假歌手。适配器映射与录音门禁两层都清理，不能依赖UI的stripMarkup。
- 标题译名/Explicit和艺术家读音括注不是录音版本。只用明确版本词建立版本约束；不得为单首歌曲再加专用匹配分支。合作歌手 #205 起允许一方只写主唱（排在完全一致的后面），但写得全那边的主唱必须在另一边。

### #B8 交付复测口径

- 安全的后端失败文案不能在渲染端转换为无原因的 null；现有错误位置应保留登录/权限/连接原因，同时保持有限失败出口。
- 音源耗时是取得通过签名探测的地址，Chrome ended→playing 是媒体事件；两者都不能写成声卡出声/静音时间。成功和失败分开统计，并同时报告成功样本数。
- 逐字必须区分原始字段存在和正文时间对齐后可用。对原版用当前测量器重算时应明确口径，不能冒充原版 UI 观测。
- 公开曲单权限字段 fee、st、pl、dl 是当次接口返回，不自动等于法律版权结论。无账号结果不代替会员验收。完整步骤与脱敏原始统计见 `BACKEND_OVERHAUL.md`。

### #B7 补充

- 完整 512 字节 Range 也调用 destroy 会破坏 keep-alive；现在有明确完整长度时等 end，超量或未知长度才截断。真实 3 次探测的新增连接数≤1。
- 初始短预算能误杀已取到 URL 但尚在探测的歌曲；阶段预算按实测修订，总预算仍 6 秒。失败耗时与成功耗时必须分别报告，不能靠减少成功样本美化分位数。
- 网易云 lyric_new/lyric 原先串行，后一个慢请求可使整阶段丢弃前一个成功结果；改为并发独立限时，并添加一方永久挂起的回归。
- Spotify 官方现行字段是 `items.items[].item`，旧 `tracks.items[].track` 已弃用；兼容两者和 next 分页。官方 [Get Playlist](https://developer.spotify.com/documentation/web-api/reference/get-playlist) 与 [Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items) 说明条目访问受拥有/协作权限限制。无条目权限不返回假空歌单；100 页/5000 首、60 秒上限，超限明确报错。本机没有 OAuth 授权，线上行为待复测。

- 取链阶段超时不能作为整个平台失效的证据；主源点播总要获得恢复机会。只有非取消/非超时异常计入兜底平台 30 秒熔断。
- 网易云库 generateConfig 串行注册匿名身份和更新公钥，首次请求原先会等待它；复用 24 小时内的匿名文件，桌面启动预热。不存在/过期时仍有 5 秒初始化上限与播放总预算，不能硬编码匿名令牌。
- coverInfo 字段 `{url,width?,height?,verified}`；像素通过受限 GET 读取 PNG/JPEG/WebP/GIF 头确认，最大 64 KiB、总预算 5 秒、4 个并发、500 项/24 小时缓存。URL 中的 800/1000 不算实际尺寸；失败只返回 unverified，前端不能展示虚构像素。
- 登录日志只保留事件类型；不输出原始错误对象、Cookie 前缀、响应体、签名直链或页面调试内容。QQ 评论未知 `[em]...[/em]` 显示「［表情］」，真实 emoji 保留。

## 后端整修 #B4：平台接口与匹配

- QQ 旧 express_mobile3 不再调用；musicu 的取链参数必须有 filename，文件 ID 优先 file.media_mid，不能把所有 songmid 当 media_mid。登录播放票据放 comm.authst，与 uin/Cookie 配套。只借鉴 Mineradio 的协议参数，无复制实现。
- QQ 无 purl 时区分 LOGIN_REQUIRED / RIGHTS_OR_UNAVAILABLE / NETWORK；不能将没有 purl 一律视为版权缺失，也不能用匿名结果确认会员能力。
- 网易云旧 search/get/web 在本机返回空结果，成熟库 cloudsearch 返回候选；取流与查询都继承 RequestScope。
- 酷狗不同档位对应不同 hash，不能无视 quality 总选最高 hash；bitRate 同时兼容 bit/s 与 kbit/s。
- 兜底采用“宁缺毋滥”：recordingMatch 拒绝歌手对不上、版本不一致、时长差超过 max(2s,min(6s,2%)) 的结果；无时长还需同专辑。歌词补全必须复用该门禁。
- （#205，用户 2026-11-19 定）「宁缺毋滥」放宽了一档：歌手子集（主唱相同）、频道名开头相同、不同文字的歌手名（时长相同）也认，排在完全一致的后面。放宽前先在真实候选上量化：261 首里原样放宽「中日韩歌名 + 时长 ≤1 秒」会认错 5–7 首（翻唱、卡拉 OK），所以加了「歌手名不同文字 + 时长相同」两道限制。以后再放宽也要先这样量化、人工核对配对。


## 后端整修 #B5：歌词格式与来源

- 网易云 `lyric_new` 常把 JSON 制作信息与普通 LRC 混在一起。检测到任何 JSON 后只解析 JSON 会丢掉正文，连带导致翻译无法附着。现在逐行分别解析。
- QQ `qrc` 返回值可能是数字标志，真正加密文本位于 `lyric`。需要 songID、qrc=1、trans=1、roma=1；QQ 使用非标准 DES，Node 标准 3DES 无法解开。使用独立 MIT 依赖 `qrc-decoder@1.0.2`，上游 https://github.com/apoint123/qrc-decoder ，其来源 https://github.com/SuJiKiNen/LyricDecoder 亦为 MIT；传递依赖 pako@2.2.0（MIT/Zlib）。许可证已逐一读取，没有复制 Mineradio/Folia 的 GPL/AGPL 实现。
- QQ QRC 毫秒与翻译 LRC 十毫秒截断的差异实测为 0–9ms；同源允许 80ms 最近邻，不能据此放松跨源版本与正文锚点验证。
- 酷狗原路径下载 fmt=lrc，任务书“已有 KRC”线索被实际代码推翻；现用 fmt=krc，经 krc1/XOR/zlib 解码，并提取 language 标签的翻译/罗马音。KRC 相对时间与 QRC 绝对时间分别转换，禁止启发式混用。
- 新增字段 `Lyric.identity/provenance/coverage/incomplete/krc`；统一 yrc 为绝对毫秒，前端只补空格，不改变逐字节奏。无真实时间的行没有 words。
- 新歌词缓存 schema=3（#197 起；2 是 #B5 那版，现行已演进至 schema=6）；旧缓存只失效，不修改用户原文件的历史副本。开发/评估应使用独立 profile。
