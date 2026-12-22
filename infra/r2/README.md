# Lyrae 发布文件桶（Cloudflare R2，`update.lyrae.top`）

#419 起，`update.lyrae.top` 改为直接绑定 R2 桶 `lyrae-releases`，2026-12-08 已完成换绑（#423，经过见下文「第一次切换」）：客户端读的更新清单、官网下载区读的 `latest.json`、用户下载的安装包，都从这个桶里出。原来做 302 转发的 Worker（`infra/update-worker/`）退为备用，只在回滚时用。

GitHub Release 照常每版都建，它是存档和发布说明页；R2 桶是给客户端和官网用的下载源。两边的文件是同一份。

## 桶里有什么

| 文件 | 谁读 | `Cache-Control` |
|---|---|---|
| `latest.yml` | Windows 客户端（electron-updater） | `public, max-age=300` |
| `latest-linux.yml` | Linux 客户端（electron-updater） | 同上 |
| `latest-mac.yml` | 暂时没人读（Mac 客户端读 `latest.json`），随发布一起传 | 同上 |
| `latest.json` | Mac 客户端、官网下载区（浏览器跨域读，需要 CORS） | 同上；另带 `Content-Type: application/json; charset=utf-8` |
| `Lyrae-Setup-<版本>.exe` 与 `.exe.blockmap` | Windows 安装与自动更新；blockmap 用于差分更新 | `public, max-age=31536000, immutable` |
| `Lyrae-<版本>-mac-(arm64\|x64).dmg` 与 `.dmg.blockmap` | Mac 手动下载 | 同上 |
| `Lyrae-<版本>-mac-(arm64\|x64).zip` 与 `.zip.blockmap` | electron-builder 的 Mac 自动更新格式；客户端目前不用 | 同上 |
| `Lyrae-<版本>-linux-x86_64.AppImage` | Linux 下载与自动更新 | 同上 |

安装包的文件名带版本号，传上去就不会再改，所以缓存一年。`latest*` 每次发布都会被覆盖，只缓存 5 分钟：发新版后最多 5 分钟，所有人都能看到。

## 谁往桶里传

1. **正常发布**：推 `vX.Y.Z` 标签后，Release 流程（`.github/workflows/release.yml`）建好 GitHub Release，最后一步用 `scripts/r2-upload.mjs` 把全部资产传进桶根目录。实际执行的是 GitHub Runner 自带的 `aws s3 cp --endpoint-url "$R2_ENDPOINT"`。
   - 顺序固定：先传安装包和 `.blockmap`，再传 `latest*.yml`，最后传 `latest.json`。清单一换，客户端就会去下新包；包没到位就先换清单，用户会读到新版本号却下载 404。
   - 任何一个文件失败就立即停，后面的不传。所以失败时桶里的清单一定还是上一版，客户端不受影响，只是暂时看不到新版。
2. **手动补货或重传**：GitHub → Actions → **Sync release to R2** → Run workflow → 填标签（如 `v0.9.1`）。它从 GitHub Release 下载这个标签的全部资产，再走同一个脚本上传。
   - 填的是最新发布：传全套，包括清单。
   - 填的是旧标签：只传安装包和 `.blockmap`，不碰 `latest*`，清单不会倒退。

用到的仓库 Secrets（Settings → Secrets and variables → Actions）：

| Secret | 内容 |
|---|---|
| `R2_ENDPOINT` | `https://<账号 ID>.r2.cloudflarestorage.com`（R2 概览页右侧的 S3 API 地址，不带桶名） |
| `R2_BUCKET` | 桶名，例如 `lyrae-releases` |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | R2 → Manage API tokens 建的令牌，权限选 Object Read & Write，只限这个桶 |

粘贴 Secret 时末尾容易带上换行，`aws` 会因此报 `Invalid endpoint`（第一次补货就遇到过）。脚本现在会自动去掉四个值首尾的空白；端点末尾多带了 `/<桶名>` 也会自动去掉。这两种情况都会在运行日志里留一条黄色警告，看到了就去 Settings 里把那个 Secret 重新粘贴一次。

### 更新清单签名（2026-12-22 #466 起）

软件装更新前要核对清单上的签名。签名的私钥不放在桶里，所以桶、域名或上传令牌被人拿到，也推不了假的更新。从带公钥的那一版起，没有签名的更新一律不装。

- 私钥在仓库 Secret `LYRAE_UPDATE_KEY`（`lyrae-update-private.pem` 全文），另外要有一份离线备份。**丢了就没法再给已装的软件推自动更新**，用户只能手动下载。
- 公钥在 `electron/updateSignature.cjs` 的 `UPDATE_PUBLIC_KEYS`。
- 存好或换过私钥后：Actions → **Check update signing key** → Run workflow，绿了就是对的。正式发版时也会先查这一步，不对就停在打包之前。
- 换钥匙（没泄露时）：运行 `node scripts/update-sign.mjs keygen --out <仓库外的文件夹>`，先发一版同时认新旧两把公钥，等大家升上来再换 Secret、去掉旧公钥。
- 私钥泄露时：光有私钥推不了更新，还要能改桶里的文件。先换掉 R2 令牌，再尽快走一遍换钥匙。

## 第一次切换（2026-12-08 已完成，#423）

下面按当时的顺序记录。以后要是重建桶、或者从 Worker 回切过来，照这个顺序再走一遍。

1. **先补货**：Actions → Sync release to R2 → 填当前最新的标签 → 跑完变绿。到 R2 桶的 Objects 页核对文件。以 0.9.1 为例是 15 个文件，合计约 953 MB：4 个清单（`latest.yml`、`latest-mac.yml`、`latest-linux.yml`、`latest.json`），`Lyrae-Setup-0.9.1.exe` 和它的 `.blockmap`，两个 dmg、两个 zip 和它们各自的 `.blockmap`，再加一个 AppImage。（#422）
   - 不建议在网页上手动拖文件：拖上去的文件不带上面那些缓存头，`latest.json` 的类型也不一定对。
2. **配 CORS**（官网要在浏览器里跨域读 `latest.json`，不配的话官网下载区会一直显示「即将发布」）：桶 → Settings → CORS Policy。桶上现在的策略只放行官网和官网本地开发用的两个端口（官网仓库里 `pnpm dev` 是 8750，`pnpm preview` 是 8751）。浏览器收到的 `Access-Control-Allow-Origin` 是请求方自己的域名，不是 `*`。官网以后换域名或加预览地址，要先加到这里：
   ```json
   [
     {
       "AllowedOrigins": ["https://lyrae.top", "https://www.lyrae.top", "http://127.0.0.1:8750", "http://127.0.0.1:8751"],
       "AllowedMethods": ["GET", "HEAD"]
     }
   ]
   ```
3. **换域名**，两步紧挨着做：
   1. Workers & Pages → `lyrae-update-worker` → Domains → `update.lyrae.top` 右边的「…」→ Remove → 确认。
   2. R2 → 桶 → Settings → Custom Domains → Add → 填 `update.lyrae.top` → Continue（Cloudflare 会加一条 `CNAME update → lyrae-releases`）→ Connect domain。状态先显示 Initializing。
   - 12-08 实际用时：删完到绑完不到 1 分钟；绑完后约 15 秒内请求会返回 `403`，之后就是 `200`。这期间客户端的更新检查只会记一条失败、不弹窗，下个周期照常再查。
4. **验证**（PowerShell 里用 `curl.exe`）：
   ```powershell
   curl.exe -sI https://update.lyrae.top/latest.yml
   ```
   应该是 `200`（不再是 Worker 的 `302`），`cache-control: public, max-age=300`。
   ```powershell
   curl.exe -sI https://update.lyrae.top/Lyrae-Setup-0.9.1.exe
   ```
   应该是 `200`，`content-length: 149828224`，`cache-control: public, max-age=31536000, immutable`。
   ```powershell
   curl.exe -s -D - -o NUL -H "Origin: https://lyrae.top" https://update.lyrae.top/latest.json
   ```
   应该带 `access-control-allow-origin: https://lyrae.top` 和 `content-type: application/json; charset=utf-8`。最后打开官网，下载区的版本号和四个下载链接应该都是 0.9.1。
   - 12-08 实测以上全部符合；分段下载（`Range`）返回 `206`；桶里没有的文件（如 `Lyrae-Setup-0.9.0.exe`）和根目录返回 `404`。

## 回滚到 Worker

Worker 的代码和 `GITHUB_TOKEN` Secret 都还在，反过来做就行：桶 → Custom Domains → `update.lyrae.top` → Disconnect；Worker → Domains & Routes → Add → Custom domain → `update.lyrae.top`。Worker 从 GitHub Release 取文件，而 GitHub Release 每版都照常建，所以回滚后什么都不缺。部署说明见 `infra/update-worker/README.md`。

## 容量与清理

R2 免费额度是每月 10 GB 存储，下载流量不收费。每版六个大文件合计约 1 GB（以 0.9.1 为例：exe 150 MB、两个 dmg 约 340 MB、两个 zip 约 330 MB、AppImage 175 MB），所以桶里大约能放 10 个版本，之后要清理。

清理时：

- **只删旧版本的大文件**：`.exe`、`.dmg`、`.zip`、`.AppImage`。
- **`latest*` 一个都别删**：它们每次发布都被覆盖，永远只有一份，删了客户端和官网就找不到新版。
- **`.blockmap` 全部留着**：每个只有一两百 KB。Windows 差分更新要拿「用户手上那一版」的 `.exe.blockmap` 和新版对比，删了不会坏，只是退回整包下载。
- **至少留最近两版的安装包**：刚发版的 5 分钟里，有人可能还拿着旧清单，会去下旧版本的包。
- 删掉的版本在 GitHub Release 上一直都在，不会丢。

想省空间还有一个办法：Mac 客户端目前只提示用户去下 dmg，不用 zip。如果以后桶满得快，可以在 `scripts/r2-upload.mjs` 里不传 Mac 的 `.zip` 和 `.zip.blockmap`，每版省约 330 MB。等 Mac 版做自动更新时再传回来。

> 0.9.0 的文件没有传进桶。手上还是 0.9.0 的用户会直接更新到桶里的新版，但找不到 `Lyrae-Setup-0.9.0.exe.blockmap`，会退回整包下载（约 150 MB）。想让他们也走差分更新，就用 Sync release to R2 补传 `v0.9.0`（旧标签只传包，不碰清单），传完再把 0.9.0 的大文件删掉、只留 `.blockmap`。
