/**
 * 从根目录 CHANGELOG.md 摘出某个版本的发布说明（中文一节 + English 一节），给 GitHub Release 正文用。
 *
 * 用法：
 *   node scripts/release-notes.mjs --version <x.y.z|vX.Y.Z> [--changelog CHANGELOG.md]
 *                                  [--repo owner/name --ref vX.Y.Z] [--out notes.md]
 *
 * - 不给 --out 时只做检查：找不到这个版本的中文或英文一节、或正文为空就报错退出。
 *   CI 在 preflight 里这样用，免得三平台都打完包才发现忘了写说明。
 * - 给了 --repo 和 --ref 时，正文里指向仓库内文件的相对链接（如 README.md#下载）改成
 *   https://github.com/<repo>/blob/<ref>/… 的绝对地址：Release 页面上相对链接是坏的。
 *
 * CHANGELOG.md 的约定写法（见文件本身）：
 *   ## 0.9.1 — 日期            ← 中文，新版本在上
 *   ## 0.9.0 — 日期（预发布）
 *   ---
 *   ## English
 *   ### 0.9.1 — date          ← 英文，同样新版本在上；英文小节用加粗而不是标题
 *   ### 0.9.0 — date (pre-release)
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const REF_RE = /^[\w./-]+$/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function sliceUntil(lines, headingAt, isEnd) {
  const body = [];
  for (let i = headingAt + 1; i < lines.length; i++) {
    if (isEnd(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join('\n').trim();
}

/** 把指向仓库内文件的相对链接改成 GitHub 上该版本的绝对地址；http(s)、站内锚点、mailto 不动。 */
export function absolutizeLinks(markdown, repo, ref) {
  if (!repo || !ref) return markdown;
  if (!REPO_RE.test(repo)) throw new Error(`repo 必须是 owner/name，收到「${repo}」`);
  if (!REF_RE.test(ref)) throw new Error(`ref 含非法字符，收到「${ref}」`);
  return markdown.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
    if (/^(https?:|mailto:|#)/i.test(target)) return whole;
    const clean = target.replace(/^\.\//, '');
    return `](https://github.com/${repo}/blob/${ref}/${clean})`;
  });
}

/**
 * 摘出 version 的中英文说明，拼成一份 Release 正文（中文在前，分隔线后接英文）。
 * 缺任何一节或正文为空都抛错。
 */
export function extractReleaseNotes(text, version, { repo, ref } = {}) {
  if (!VERSION_RE.test(version || '')) throw new Error(`版本号必须是 x.y.z，收到「${version}」`);
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const v = escapeRe(version);

  const englishAt = lines.findIndex((l) => /^##\s+English\s*$/i.test(l));
  const zhLimit = englishAt < 0 ? lines.length : englishAt;

  const zhHead = new RegExp(`^##\\s+${v}(\\s|$)`);
  const zhAt = lines.findIndex((l, i) => i < zhLimit && zhHead.test(l));
  if (zhAt < 0) throw new Error(`CHANGELOG 里没有中文的「## ${version}」一节`);
  const zh = sliceUntil(lines, zhAt, (l) => /^#{1,2}\s/.test(l) || /^---\s*$/.test(l));
  if (!zh) throw new Error(`CHANGELOG 里「## ${version}」一节是空的`);

  if (englishAt < 0) throw new Error('CHANGELOG 里没有「## English」部分');
  const enHead = new RegExp(`^###\\s+${v}(\\s|$)`);
  const enAt = lines.findIndex((l, i) => i > englishAt && enHead.test(l));
  if (enAt < 0) throw new Error(`CHANGELOG 的 English 部分没有「### ${version}」一节`);
  const en = sliceUntil(lines, enAt, (l) => /^#{1,2}\s/.test(l) || /^###\s+\d+\.\d+\.\d+/.test(l) || /^---\s*$/.test(l));
  if (!en) throw new Error(`CHANGELOG 的 English 部分「### ${version}」一节是空的`);

  return absolutizeLinks(`${zh}\n\n---\n\n**English**\n\n${en}\n`, repo, ref);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const argv = process.argv.slice(2);
  const val = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
  };
  const version = String(val('--version') || '').replace(/^v/, '');
  const changelog = path.resolve(val('--changelog') || 'CHANGELOG.md');
  const notes = extractReleaseNotes(fs.readFileSync(changelog, 'utf8'), version, {
    repo: val('--repo'),
    ref: val('--ref'),
  });
  const out = val('--out');
  if (out) {
    fs.writeFileSync(path.resolve(out), notes, 'utf8');
    console.log(`[release-notes] 已写出 ${version} 的发布说明（${notes.length} 字）：${out}`);
  } else {
    console.log(`[release-notes] CHANGELOG 里有 ${version} 的中英文说明（${notes.length} 字）`);
  }
}
