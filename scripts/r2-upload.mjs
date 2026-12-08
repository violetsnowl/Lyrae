/**
 * 把一次发布的资产上传到 Cloudflare R2 桶根目录。update.lyrae.top 直接绑这个桶，客户端和官网都从这里取文件。
 *
 * 用法：
 *   node scripts/r2-upload.mjs --dir <资产目录> --version <x.y.z|vX.Y.Z> [--no-manifests] [--dry-run]
 *
 * 环境变量（--dry-run 时可以不给）：
 *   R2_ENDPOINT                          https://<账号 ID>.r2.cloudflarestorage.com
 *   R2_BUCKET                            桶名
 *   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
 *                                        R2 API 令牌；CI 从仓库 Secrets 的 R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY 映射过来
 *
 * 顺序是这个脚本存在的理由：
 *   1. 先传带版本号的安装包和 .blockmap。文件名带版本号、传上去就不会再改，所以给一年的 immutable 缓存。
 *   2. 最后才传 latest*.yml，最后一个传 latest.json，都只缓存 5 分钟。
 *   清单一换，客户端就会去下新安装包。如果包还没到位就先换了清单，用户会读到新版本号却下载 404。
 *   任何一个文件上传失败都立即退出，后面的不再传，所以失败时桶里的清单一定还是上一版。
 *
 * --no-manifests：只传安装包和 .blockmap，不碰 latest*。给旧标签补货时用，免得把清单倒退回旧版本。
 *
 * 实际上传调用的是 GitHub Runner 自带的 `aws s3 cp --endpoint-url "$R2_ENDPOINT"`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
export const CACHE_MANIFEST = 'public, max-age=300';
export const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const ASSET_RE = /^Lyrae-.+\.(?:exe|dmg|zip|AppImage)(?:\.blockmap)?$/;
const MANIFEST_YML_RE = /^latest(?:-[a-z0-9]+)?\.yml$/;
const LATEST_JSON = 'latest.json';

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 排出上传顺序。只认三类文件：本版本的安装包与 .blockmap、latest*.yml、latest.json；
 * 其它文件、或者别的版本的安装包混进来都直接报错，免得把不该公开的东西传上桶。
 *
 * @returns {{ uploads: Array<{ name: string, cacheControl: string, contentType?: string }>, skipped: string[] }}
 */
export function planR2Upload(fileNames, { version, manifests = true } = {}) {
  if (!VERSION_RE.test(String(version || ''))) {
    throw new Error(`版本号必须是 x.y.z，收到「${version}」`);
  }
  const assets = [];
  const ymls = [];
  let hasJson = false;
  for (const name of fileNames) {
    if (name === LATEST_JSON) {
      hasJson = true;
    } else if (MANIFEST_YML_RE.test(name)) {
      ymls.push(name);
    } else if (ASSET_RE.test(name)) {
      if (!name.includes(`-${version}.`) && !name.includes(`-${version}-`)) {
        throw new Error(`「${name}」不是 ${version} 的文件，目录里混进了别的版本`);
      }
      assets.push(name);
    } else {
      throw new Error(`认不出「${name}」：只上传安装包、.blockmap、latest*.yml 和 latest.json`);
    }
  }
  if (!assets.some((name) => !name.endsWith('.blockmap'))) {
    throw new Error(`目录里没有安装包（${version}）`);
  }

  const uploads = assets.sort(byName).map((name) => ({ name, cacheControl: CACHE_IMMUTABLE }));
  const manifestNames = [...ymls.sort(byName), ...(hasJson ? [LATEST_JSON] : [])];
  if (!manifests) {
    return { uploads, skipped: manifestNames };
  }
  for (const required of ['latest.yml', LATEST_JSON]) {
    if (!manifestNames.includes(required)) {
      throw new Error(`缺少 ${required}：清单不全时不上传，免得客户端读到半套清单`);
    }
  }
  for (const name of manifestNames) {
    uploads.push(
      name === LATEST_JSON
        ? { name, cacheControl: CACHE_MANIFEST, contentType: JSON_CONTENT_TYPE }
        : { name, cacheControl: CACHE_MANIFEST },
    );
  }
  return { uploads, skipped: [] };
}

const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/**
 * 把仓库 Secrets 里的端点和桶名整理成 aws cli 能用的样子。两种常见的粘贴失误在这里兜住：
 * - 前后带了空格或换行：aws 会报「Invalid endpoint」（2026-12-08 第一次补货就栽在这里），去掉即可；
 * - 端点抄成了桶设置页上带桶名的 S3 地址（…r2.cloudflarestorage.com/<桶名>）：不去掉的话，
 *   文件会被传进桶里一个和桶同名的子目录，update.lyrae.top 根目录下找不到，所以去掉这一段。
 * 其它路径、非 https、桶名不合法都直接报错。
 *
 * @returns {{ endpoint: string, bucket: string, notes: string[] }} notes 是要提醒用户去改 Secret 的话
 */
export function normalizeR2Target({ endpoint, bucket }) {
  const notes = [];
  const rawBucket = String(bucket || '');
  const b = rawBucket.trim();
  if (b !== rawBucket) notes.push('R2_BUCKET 前后有空格或换行，已自动去掉');
  if (!BUCKET_RE.test(b)) throw new Error('R2_BUCKET 不是合法的桶名（只能是小写字母、数字和连字符，3–63 个字符）');

  const rawEndpoint = String(endpoint || '');
  const e = rawEndpoint.trim();
  if (e !== rawEndpoint) notes.push('R2_ENDPOINT 前后有空格或换行，已自动去掉');
  let url;
  try {
    url = new URL(e);
  } catch {
    throw new Error('R2_ENDPOINT 不是合法网址，应形如 https://<账号 ID>.r2.cloudflarestorage.com');
  }
  if (url.protocol !== 'https:') throw new Error('R2_ENDPOINT 应该以 https:// 开头');
  if (url.search || url.hash) throw new Error('R2_ENDPOINT 不要带 ? 或 # 后面的部分');
  const pathPart = url.pathname.replace(/\/+$/, '');
  if (pathPart === `/${b}`) {
    notes.push('R2_ENDPOINT 末尾带了桶名，已自动去掉（Secret 里只需填到 .r2.cloudflarestorage.com 为止）');
  } else if (pathPart) {
    throw new Error('R2_ENDPOINT 只填到 .r2.cloudflarestorage.com 为止，不要带路径');
  }
  return { endpoint: url.origin, bucket: b, notes };
}

/** 一个文件对应的 `aws s3 cp` 参数（不含开头的 aws）。 */
export function awsCpArgs(item, { dir, bucket, endpoint }) {
  return [
    's3', 'cp',
    path.join(dir, item.name),
    `s3://${bucket}/${item.name}`,
    '--endpoint-url', endpoint,
    '--cache-control', item.cacheControl,
    ...(item.contentType ? ['--content-type', item.contentType] : []),
    '--only-show-errors',
  ];
}

const formatSize = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const argv = process.argv.slice(2);
  const val = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
  };
  const fail = (msg) => {
    console.error(`[r2-upload] ✘ ${msg}`);
    process.exit(1);
  };

  const dir = path.resolve(val('--dir') || '');
  const version = String(val('--version') || '').replace(/^v/, '');
  const manifests = !argv.includes('--no-manifests');
  const dryRun = argv.includes('--dry-run');
  if (!val('--dir') || !fs.existsSync(dir)) fail(`资产目录不存在：${val('--dir') || '（没给 --dir）'}`);

  const names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  let plan;
  try {
    plan = planR2Upload(names, { version, manifests });
  } catch (err) {
    fail(err.message);
  }

  // Secrets 粘贴时容易带上换行：四个值都先去掉首尾空白再用
  const trimmed = (name) => String(process.env[name] || '').trim();
  let bucket = '';
  let endpoint = '';
  if (!dryRun) {
    const missing = [
      ['R2_ENDPOINT', 'R2_ENDPOINT'],
      ['R2_BUCKET', 'R2_BUCKET'],
      ['AWS_ACCESS_KEY_ID', 'AWS_ACCESS_KEY_ID（仓库 Secret R2_ACCESS_KEY_ID）'],
      ['AWS_SECRET_ACCESS_KEY', 'AWS_SECRET_ACCESS_KEY（仓库 Secret R2_SECRET_ACCESS_KEY）'],
    ].filter(([name]) => !trimmed(name)).map(([, label]) => label);
    if (missing.length) fail(`缺少环境变量：${missing.join('、')}`);
    let target;
    try {
      target = normalizeR2Target({ endpoint: process.env.R2_ENDPOINT, bucket: process.env.R2_BUCKET });
    } catch (err) {
      fail(err.message);
    }
    ({ endpoint, bucket } = target);
    for (const [name, secret] of [['AWS_ACCESS_KEY_ID', 'R2_ACCESS_KEY_ID'], ['AWS_SECRET_ACCESS_KEY', 'R2_SECRET_ACCESS_KEY']]) {
      if (process.env[name] !== trimmed(name)) target.notes.push(`${secret} 前后有空格或换行，已自动去掉`);
    }
    for (const note of target.notes) {
      console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : ''}[r2-upload] ${note}；建议到仓库 Settings → Secrets 里重新粘贴一次`);
    }
  }

  const total = plan.uploads.reduce((sum, item) => sum + fs.statSync(path.join(dir, item.name)).size, 0);
  console.log(`[r2-upload] ${version}：${plan.uploads.length} 个文件，共 ${formatSize(total)}${dryRun ? '（演练，不上传）' : ''}`);
  if (plan.skipped.length) {
    console.log(`[r2-upload] 不动清单（--no-manifests），跳过：${plan.skipped.join('、')}`);
  }

  // R2 的区域固定填 auto；新版 aws cli 默认给每次上传加校验和，R2 不全认，改成只在必需时才算。
  const env = {
    ...process.env,
    AWS_ACCESS_KEY_ID: trimmed('AWS_ACCESS_KEY_ID'),
    AWS_SECRET_ACCESS_KEY: trimmed('AWS_SECRET_ACCESS_KEY'),
    AWS_DEFAULT_REGION: process.env.AWS_DEFAULT_REGION || 'auto',
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
    AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
  };
  for (const item of plan.uploads) {
    const size = formatSize(fs.statSync(path.join(dir, item.name)).size);
    const args = awsCpArgs(item, { dir, bucket: bucket || '<R2_BUCKET>', endpoint: endpoint || '<R2_ENDPOINT>' });
    if (dryRun) {
      console.log(`  aws ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
      continue;
    }
    console.log(`  ↑ ${item.name}（${size}，Cache-Control: ${item.cacheControl}）`);
    const res = spawnSync('aws', args, { stdio: 'inherit', env });
    if (res.error || res.status !== 0) {
      const why = res.error ? res.error.message : `退出码 ${res.status}`;
      fail(`上传 ${item.name} 失败（${why}）。后面的文件都没传，桶里的清单仍是上一版；修好后用「Sync release to R2」工作流重传这个标签。`);
    }
  }
  console.log(dryRun ? '[r2-upload] 演练结束' : `[r2-upload] ✔ ${version} 已全部上传${manifests ? '，清单已切到这一版' : ''}`);
}
