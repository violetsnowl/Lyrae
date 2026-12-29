# 更新记录

写给使用者的版本说明。[English](#english)

<!--
应用内「更新了这些」卡片和发布页同源：更新后第一次打开，Lyrae 会从这里读取当前版本的中文一节，
只挑开头加粗的条目（`- **标题**：说明……`），显示加粗标题和冒号后的第一句。想放进卡片的就加粗，建议 2–4 条；
不加粗的条目只在这里和发布页显示。读取逻辑见 src/lib/whatsNew.ts。
-->

## 0.9.6 — 2026-12-29（预发布）

- **液态玻璃与平台图标焕新**：液态玻璃改用更薄、更收敛的收边羽化，去掉生硬外框；九个音乐平台统一换上克制的单色矢量图标，悬停或选中时才泛出各自淡淡的品牌微色。
- **歌单内一键定位当前播放，歌手与专辑页补齐右键菜单**：在左栏长歌单里，随时可以点「当前播放」或顶栏准星回到正在播的那一首；在歌手页、专辑页和顶部全网搜索里都能右键「下一首播放」或「立即播放」，点播也不会再自动关掉弹窗。
- **整合歌单支持自定义封面与创建后修改**：创建整合歌单或之后点「编辑」，都可以随时改名、上传本地图片作为专属封面（自动居中裁方，随时可恢复四宫格拼贴），还能增删来源歌单而不必推倒重来。
- **逐字歌词、流畅度与安全底座升级**：修补听音空间切歌慢取词或后台补齐逐字时丢失扫字效果、单词独行不扫字的问题；清理长时间运行的内存与缓存占用，账号凭据改由系统钥匙串加密保存，并大幅瘦身安装包。
- 键盘与小屏细节补齐：顶部搜索补全方向键高亮与快捷展开，音量浮层和弹窗内的右键菜单按 Esc 分层收起不误关主弹窗；在较矮窗口下打开听音空间，封面与歌曲信息不再和底部播放条重叠。
- 跨平台与开源声明完善：Linux 托盘补齐原生播放控制菜单，自动更新元数据清单接入签名校验，设置 › 通用 › 关于的开源声明补全音频解码组件署名与 GPL-3.0-only 全文。

## 0.9.5 — 2026-12-27（预发布）

- **主舞台新增「错落」摆法**：设置 › 外观 › 星云 › 封面怎么摆，可以在「均匀」之外切到四档大小错落的画廊摆法，正在播放的封面也会自动放大让位，并可随时「换一批封面大小」重新布展。
- **封面更快、更准、断网也会自动补齐**：酷狗和 Apple 卡片不再拉取原图，YouTube 封面去掉黑边且缩小不压扁，穿行里近处和能连上的图床优先出图；封面偶然加载失败或断网重连后，都会自动重试补上。
- **播放、曲库与流畅度全面修稳**：穿行切歌不再明显卡顿，修掉高刷屏静置时的显存泄漏；断网时停在当前位置等网络恢复不再连跳，连点歌曲或歌单停在最后点的那首，试听片段放完接着放下一首，本地音乐的内嵌封面也能正常显示。
- **更新验签与安全底座升级**：这一版起软件只安装带官方签名的自动更新，本机音频代理加上一次性密钥且不留在线缓存，界面偶然出错时也有可操作的兜底恢复页，内核升至 Electron 45（macOS 需 13 及以上）。
- 歌词与舞台画面细节修补：去掉没有译文时的「//」占位并找回缺失标点；版面译文不再越界压字、竖排长句不再伸进播放条；穿行长句双行不再叠字也不拆词；漫游第一句居中、大字号下三句不再压住，前奏大歌名平时不再垫在封面后面；悬停在封面上滚轮缩放时，这张封面会跟着一起放大缩小。
- 酷狗取链与权限核对修正：歌单歌曲带上高音质信息、用对歌曲编号核对权限、切到酷狗时也会查看免费的专辑版本，付费歌照实提示不再误报「没有音源」。
- 扫码登录收尾：四家扫码过期会明确提示并停止轮询，退出登录或码未返回就离开不再后台残留查询；汽水扫码组件改为登录时从官方地址现取、不再随安装包分发，退出时一并清干净登录分区。
- 队列移除或插播不再打乱原曲库顺序。
- 补全开源许可与署名：安装包附带 GPL-3.0 许可正文与第三方开源声明，设置 › 通用 › 关于新增「开源许可」与「源代码」入口。

## 0.9.4 — 2026-12-17（预发布）

- **可以在设置里直接反馈问题**：设置 › 通用 › 帮助 › 反馈问题，写几句话就能发给我们。默认附上版本、系统和运行日志，方便定位问题；账号、歌单和电脑用户名都会先抹掉，发送前可以展开看一眼。也可以在 GitHub 提 Issue，或发邮件到 feedback@lyrae.top。
- **顶部搜索更好点、更好找**：搜索栏挪到窗口顶边稍下的位置，不再和拖动窗口的区域、macOS 全屏时滑下的菜单栏抢位置；点顶部那道光痕就能直接展开。结果可以就地「展开全部」；搜歌手时歌手排在前面，搜歌名时歌曲排在前面，多个平台都有的原版排得更靠前。
- **漫游歌词的字号和放大真正生效**：调字号、正在唱的一句放大都会按设置显示，大字号下长句不再往右跑出屏幕；一行实在放不下才折成两行。无衬线字体也能加粗了。
- **音质标签照实显示**：酷我、酷狗按实际拿到的文件标音质。以前酷我选 320k 拿到的可能其实是 128k，酷狗的无损有时被标成 320k；现在照实显示，拿不到所选档位时会告诉你。酷狗选 Hi-Res 以前整首放不了，现在能拿到真正的 24 bit 无损。
- 漫游歌词的字号范围定为 20–96。以前设过超出这个范围的，会自动调到最近的边界。
- macOS 安装窗口有了背景图，提示把 Lyrae 拖进「应用程序」；安装说明补上了第一次打开时用指纹或密码放行的步骤。

## 0.9.3 — 2026-12-10（预发布）

- **新手引导**：第一次打开会有一段一分钟左右的引导，从天琴座的六颗星开始，在真实界面上带你认识连平台、歌单和藏在边上的入口。可以随时跳过，之后在 设置 › 通用 里能再看一遍。从 0.9.2 升级上来的也会看到一次。
- **设置多了「通用」页**：关闭窗口时缩到托盘、开机时启动、检查更新、再看一遍引导，从「外观」搬到了新的「通用」页，外观只管界面长什么样。
- **Spotify 登录后会先确认能不能直接播放**：如果 Spotify 拒绝为这个账号发放播放密钥，会马上改从你登录的其他平台找同一首播放，并在账号面板里说清原因。确认期间账号旁会显示「正在确认播放」。
- 波点音乐按实际格式标音质，只列出真正有的档位（以前标「无损」的其实是 320k MP3）。
- 汽水音乐账号详情里「整曲播放」的说明改为如实描述：汽水暂时没有通过这个通道提供音频，期间汽水的歌会从你登录的其他平台找同一首播放。
- 门厅「进入星流 / 进入星云」下面多了一行说明，前三次打开时显示。第一次放歌、第一次进入聆听时，各有一句小提示，照着做了就会收起。
- 更新以后第一次打开，会用一张小卡片说说这一版改了什么。

## 0.9.2 — 2026-12-08（预发布）

- Spotify Premium 会员可以直接在 Lyrae 里播放 Spotify 的整首歌（最高 320 kbps），不用再借道其他平台。以前登录过 Spotify 的，需要在账号面板里退出、重新登录一次。免费账号仍会去你已登录的其他平台寻找同一录音。
- 修正只能试听的歌：进度条显示实际能听的长度，拖不到试听范围外；底部会说明为什么只能试听，并可以一键去连接更多平台。
- 只登录了 Spotify、YouTube Music 或 Apple Music 时，账号面板里会说明这些平台目前主要负责同步歌单和歌词，建议再连一个常用的国内平台来补全音源。

## 0.9.1 — 2026-12-07（预发布）

- Windows 安装程序改成向导式：可以自己选安装位置，装完可以选择是否马上打开；中文系统显示中文界面。已经装了 0.9.0 的，会在后台自动更新到这一版，不会弹出安装界面。
- 第一次点关闭、Lyrae 缩到托盘继续播放时，提示里写清了怎么回到窗口：再打开一次 Lyrae 就行。想点关闭就直接退出，可以在设置 › 外观里关掉「关闭窗口时缩到托盘」。

## 0.9.0 — 2026-12-07（预发布）

第一个公开版本。

### 曲库

- 支持九个平台：网易云音乐、QQ 音乐、酷狗音乐、酷我音乐、波点音乐、汽水音乐、Spotify、YouTube Music、Apple Music。用你自己的账号登录，各平台的歌单汇进同一个曲库，也可以把几张歌单合成一张。
- 某首歌在当前平台放不了，会去你已登录的其他平台寻找同一录音，并标明来源。找不到有权限的完整版本就跳过，不拿试听片段充数。
- 可以导入本地音乐，也可以浏览各平台的每日推荐。

### 封面星云

- 所有歌单铺成一片首尾相接的封面星云，按封面颜色、歌手或随机排列。
- 拖动漫游，滚轮缩放；拉近时，镜头中心的透镜会放大经过正中的封面。
- 搜索一首歌，镜头会飞到它所在的星团。

### 歌词

- 逐字歌词，可以显示翻译、罗马音和日语汉字注音。某个平台缺了逐字时间轴或翻译，就从同一录音的其他平台补齐。
- 鼠标停住几秒进入聆听模式，歌词有三种舞台：漫游、版面、穿行。

### 听音空间

- 整屏的听音空间：大封面在左，逐字歌词在右，歌曲详情、歌手页和评论在原地展开。
- 背景可以是封面取色的环境光、封面的虚影，也可以换成你自己的图片、视频或 Wallpaper Engine 壁纸（Windows）。界面有液态玻璃和磨砂两种材质。

### 桌面

- Windows 版新版本会在应用内自动下载，退出时安装；macOS 版有新版本时会提示你去下载；Linux 版是 AppImage（实验性）。
- 接入系统媒体控制：键盘媒体键、Windows 的媒体浮窗和锁屏、macOS 的控制中心，都能看到并控制正在播放的歌。
- Windows 任务栏缩略图下方有上一首、播放 / 暂停、下一首三个按钮。
- 窗口栏由 Lyrae 自己绘制，星云铺满到窗口顶边。点关闭会缩到系统托盘继续播放，从托盘图标重新打开；托盘菜单可以切歌、显示窗口或退出。设置里可以改成点关闭直接退出，也可以打开「开机时启动」（默认关）。

### 已知限制

- 安装包暂未签名，也没有经过苹果公证，第一次打开会被系统拦下。处理办法见 README 的[下载](README.md#下载)一节。
- Linux 版还没有充分测试。

---

## English

Release notes for people who use Lyrae.

### 0.9.6 — 2026-12-29 (pre-release)

- **Refined liquid glass and monochrome platform icons**: liquid glass surfaces now use thinner, cleaner feathered edges without heavy outlines, and all nine music services share a cohesive monochrome vector icon set that tints subtly on hover or selection.
- **Jump to playing track in playlists & right-click menus everywhere**: jump straight to the currently playing song inside long left-panel playlists with one click; artist pages, album pages, and online search results now share the full context menu (play now, play next, view artist/album with context-aware deduplication, copy link), and clicking a track keeps the modal open.
- **Editable merged playlists & custom covers**: rename merged playlists, upload your own square-cropped local cover art (or revert to the 2×2 collage anytime), and add or remove source playlists even after creation—metadata-only changes apply instantly without reloading the nebula.
- **Word-by-word lyrics, performance and security hardening**: fixed missing word-by-word sweeps after slow lyric loads, background upgrades, and single-word lines; plugged long-session memory leaks, moved saved cookies to OS keychain encryption, and trimmed unused runtime bloat from installers.
- Keyboard and compact-window polish: improved arrow-key navigation in search, layered Esc dismissal for volume popovers and modal context menus, and compact-height Listen Space scaling so metadata no longer collides with the bottom player bar.
- Cross-platform and licensing cleanup: added a native Linux tray menu, signed update manifest checks, and complete GPL-3.0-only / audio decoder notices in Settings › General › About.

### 0.9.5 — 2026-12-27 (pre-release)

- **New "Staggered" cover layout**: under Settings › Appearance › Nebula › Cover sizing, you can switch from Uniform to a four-tier gallery rhythm where the playing track also grows into focus, and re-roll cover sizes anytime without losing your color or artist positions.
- **Faster, cleaner covers that recover on their own**: Kugou and Apple cards no longer download full-size originals, YouTube covers drop their black bars and stay square when zoomed out, and Spatial mode prioritizes nearby covers and reachable hosts; covers that fail to load or drop offline now retry automatically.
- **Steadier playback, library and performance**: switching tracks in Spatial mode is noticeably smoother, and a GPU memory leak while idle on high-refresh displays is fixed; going offline now pauses in place instead of skipping through the queue, rapid clicks always land on the last song or playlist picked, previews advance to the next track when finished, and embedded local covers display cleanly.
- **Signed updates and security hardening**: starting with this release, automatic updates require a valid signature, the local audio proxy uses a per-launch key without caching streamed audio to disk, unexpected UI crashes fall back to a recoverable error screen, and the runtime upgrades to Electron 45 (macOS 13+ required).
- Lyrics and stage polish: stripped stray "//" placeholders from translations and recovered zero-duration punctuation; fixed Editorial translation overflow and vertical lines overlapping the player bar; fixed Spatial two-line wrapping overlap and mid-word splits; centered the first Roaming line, prevented overlap at large sizes, kept the intro title from sitting behind covers while drifting, and kept hovered covers scaling with the zoom wheel.
- Kugou playback and rights fixes: playlist tracks now carry high-quality hashes, rights checks use the proper song ID, free album editions are checked on fallback, and paid tracks report accurately instead of showing "no source".
- QR sign-in cleanup: expired QR codes now report clearly and stop polling, leaving early cancels late polls, Qishui's sign-in helper is fetched live from the official host rather than bundled, and signing out clears its storage partition cleanly.
- Removing or inserting tracks in the queue no longer scrambles the underlying library order.
- Complete open-source notices: installers now include the GPL-3.0 license and third-party notices, with "Open-source licenses" and "Source code" links added under Settings › General › About.

### 0.9.4 — 2026-12-17 (pre-release)

- **Send feedback right from Settings**: Settings › General › Help › Send feedback lets you write a few lines and send them to us. By default it includes the version, system and app log to help track down problems; accounts, playlists and your computer's user name are stripped first, and you can expand it to see exactly what goes out. You can also open a GitHub issue or email feedback@lyrae.top.
- **Top search is easier to reach**: the search bar now sits just below the top edge of the window, so it no longer fights with the window drag area or the menu bar that slides down in macOS full screen. Click the glow at the top to open it directly. Results can be expanded in place with "Show all"; artists come first when you search for an artist, songs come first when you search for a title, and the original recording that several platforms agree on ranks higher.
- **Roaming lyrics respect size and emphasis**: the font size and the enlarged current line now show as set, and long lines no longer drift off the right edge at large sizes; a line wraps onto two only when it really doesn't fit. Bold now works for the sans-serif font too.
- **Quality labels tell the truth**: Kuwo and Kugou now label quality by the file they actually return. Before, choosing 320k on Kuwo could quietly give you 128k, and Kugou lossless was sometimes shown as 320k; now the label is accurate and you're told when the tier you picked isn't available. Choosing Hi-Res on Kugou used to fail the whole track; it now gets genuine 24-bit lossless.
- The roaming lyrics size range is now 20–96. If you had set a size outside that range, it moves to the nearest limit.
- The macOS installer window now has a background that shows you to drag Lyrae into Applications, and the install guide covers approving the first launch with Touch ID or your password.

### 0.9.3 — 2026-12-10 (pre-release)

- **A guided tour**: the first time you open Lyrae, a one-minute tour starts from the six stars of Lyra and walks you through connecting platforms, your playlists and the entrances hidden at the screen edges, right on the real interface. You can skip it anytime and replay it from Settings › General. People upgrading from 0.9.2 will see it once too.
- **A new General page in Settings**: close-to-tray, launch at startup, update checks and the tour replay moved from Appearance to the new General page, so Appearance is only about how things look.
- **Spotify checks whether it can play right after you sign in**: if Spotify refuses to issue playback keys for the account, Lyrae immediately falls back to the same recording on your other signed-in platforms and explains why in the account panel. While checking, the account shows "Checking playback".
- Bodian Music quality labels now follow the actual audio format and list only the tiers that really exist (the old "Lossless" was actually a 320k MP3).
- The full-track playback note in Qishui Music account details now tells it like it is: Qishui isn't serving audio through that channel for now, so Qishui tracks play the same recording from your other signed-in platforms in the meantime.
- The foyer shows a short note under "Enter the stream / Enter the nebula" for your first three launches. The first time you play a song and the first time you enter listening mode, a small tip appears and tucks itself away once you've tried it.
- The first launch after an update shows a small card about what changed in that version.

### 0.9.2 — 2026-12-08 (pre-release)

- Spotify Premium members can now play full Spotify tracks right in Lyrae (up to 320 kbps), with no detour through other platforms. If you signed in to Spotify before, sign out and back in once from the account panel. Free accounts still fall back to the same recording on your other signed-in platforms.
- Preview-only tracks are fixed: the progress bar shows the length you can actually hear and won't seek past it. The player explains why a track is a preview and offers a one-click way to connect more platforms.
- If you've only signed in to Spotify, YouTube Music or Apple Music, the account panel now explains that these mainly sync playlists and lyrics for now, and suggests adding a platform you use for full playback.

### 0.9.1 — 2026-12-07 (pre-release)

- The Windows installer is now a setup wizard: choose where to install, and whether to open Lyrae when it finishes. It follows your system language. If you already have 0.9.0, it updates to this version quietly in the background, without showing the wizard.
- The first time you close the window and Lyrae keeps playing in the tray, the notice now tells you how to get back: just open Lyrae again. To make the close button quit instead, turn off "close to tray" in Settings › Appearance.

### 0.9.0 — 2026-12-07 (pre-release)

The first public version.

**Library**

- Nine services: Spotify, Apple Music, YouTube Music, NetEase Cloud Music, QQ Music, Kugou, Kuwo, Bodian and Qishui. Sign in with your own accounts and their playlists flow into one library; you can also merge several playlists into one.
- When a song won't play on its own service, Lyrae looks for the same recording on your other signed-in services and labels the source. If no full version is available, it skips the song. It never plays a preview clip in its place.
- Import local files, and browse each service's daily recommendations.

**Cover nebula**

- Every playlist unfolds into one seamless, wrap-around nebula of covers, laid out by cover color, by artist or at random.
- Drag to drift and scroll to zoom; zoom in and the lens at the center magnifies the cover passing beneath it.
- Search for a song and the camera flies to its cluster.

**Lyrics**

- Word-by-word lyrics with translations, romanization and furigana for Japanese. Missing timing or translations are filled in from the same recording on another service.
- Leave the cursor still for a few seconds to enter Listening Mode, with three lyric stages: Drift, Editorial and Spatial.

**Listening Space**

- A full-screen Listening Space: the cover on the left, word-by-word lyrics on the right, with track details, artist pages and comments opening in place.
- The backdrop can be ambient light sampled from the cover, a soft ghost of it, or your own image, video or Wallpaper Engine scene (Windows). The interface comes in liquid glass or frosted glass.

**Desktop**

- On Windows, new versions download inside the app and install when you quit; on macOS, the app tells you when a new version is out; Linux gets an AppImage (experimental).
- System media controls: media keys, the Windows media flyout and lock screen, and macOS Control Center all show and control the current song.
- Previous, play / pause and next buttons under the Windows taskbar thumbnail.
- Lyrae draws its own window controls, so the nebula reaches the very top of the window. Closing the window tucks Lyrae into the system tray and keeps the music playing; the tray menu skips tracks, reopens the window or quits. Settings let you make close quit instead, and turn on launch at startup (off by default).

**Known limitations**

- The installers are not code-signed or notarized yet, so the first launch is blocked by the system. See [Download](README.en.md#download) in the README for what to do.
- The Linux build has not been tested much yet.
