/**
 * 生成随安装包分发的第三方声明（THIRD-PARTY-NOTICES.txt）。package-app.mjs 在暂存目录的依赖定型后调用。
 *
 * 收两类东西：
 * - 暂存目录 node_modules 里的全部包（原样进安装包）；
 * - 打进 dist / dist-main 的包：根 package.json 的 dependencies 里没有进暂存目录的那些，连同它们自己的依赖。
 * 另有几样不是 npm 包的（字体、原生音频模块里的 Rust 代码、随仓库的 React 和改自 Mineradio 的代码），在 buildNotices 里手写。
 * 找不到许可正文、又补不出标准正文（见 standardText）的包会让打包失败：宁可停下来补，也不悄悄漏掉。
 *
 * 单独运行：node scripts/third-party-notices.mjs <暂存目录> [输出文件]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readPkg = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
};
const LICENSE_FILE = /^(licen[sc]e|copying|notice|unlicense)([-.].*)?$/i;
const licenseId = (pkg) => {
  const l = pkg.license ?? pkg.licenses;
  if (Array.isArray(l)) return l.map((x) => x?.type ?? x).join(' OR ');
  return typeof l === 'object' && l ? String(l.type) : l ? String(l) : '';
};
const person = (p) => (typeof p === 'object' && p ? p.name : String(p ?? '').replace(/\s*[<(].*$/, '')) || '';
const repoUrl = (pkg) => {
  const raw = (typeof pkg.repository === 'object' ? pkg.repository?.url : pkg.repository) || pkg.homepage || '';
  const url = String(raw).replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^(?:ssh:\/\/)?git@github\.com[:/]/, 'https://github.com/').replace(/\.git$/, '');
  return /^[\w.-]+\/[\w.-]+$/.test(url) ? `https://github.com/${url}` : url;
};

const PERMISSION = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const ISC = `Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

/** 包里没带许可正文时，按它声明的许可证补标准正文（MIT / ISC / Apache-2.0）。 */
function standardText(pkg, apache) {
  const id = licenseId(pkg).replace(/[()]/g, '');
  const holder = person(pkg.author) || person(pkg.maintainers?.[0]) || `${pkg.name} contributors`;
  if (/\bMIT\b/i.test(id)) return `MIT License\n\nCopyright (c) ${holder}\n\n${PERMISSION}`;
  if (/^ISC$/i.test(id)) return `ISC License\n\nCopyright (c) ${holder}\n\n${ISC}`;
  if (/^Apache[- ]?(License )?(Version )?2(\.0)?$/i.test(id)) return `Copyright ${holder}\n\n${apache}`;
  return null;
}

const licenseText = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name))
    .map((e) => fs.readFileSync(path.join(dir, e.name), 'utf8').replace(/\r\n/g, '\n').trim())
    .join('\n\n');

/** 与 Node 的解析一致：从包所在目录逐级往上找 node_modules/<name>（pnpm 的链接先还原成真实路径）。 */
function resolveDep(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const cand = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(cand, 'package.json'))) return fs.realpathSync(cand);
    if (dir === path.dirname(dir)) return null;
  }
}

/** 收集要写进声明的包：{ name, version, dir, pkg }，按名字去重（同名不同版本都留）。 */
export function collectPackages(stagingDir, repoDir = root) {
  const found = new Map();
  const add = (dir) => {
    const pkg = readPkg(dir);
    if (!pkg?.name || !pkg.version || pkg.version === '0.0.0-lyrae-disabled') return null;
    const key = `${pkg.name}@${pkg.version}`;
    if (found.has(key)) return null;
    found.set(key, { name: pkg.name, version: pkg.version, dir, pkg });
    return pkg;
  };
  const scan = (modules) => {
    if (!fs.existsSync(modules)) return;
    for (const e of fs.readdirSync(modules, { withFileTypes: true })) {
      if (e.name.startsWith('.') || !e.isDirectory()) continue;
      const dirs = e.name.startsWith('@') ? fs.readdirSync(path.join(modules, e.name)).map((n) => path.join(modules, e.name, n)) : [path.join(modules, e.name)];
      for (const dir of dirs) {
        add(dir);
        scan(path.join(dir, 'node_modules'));
      }
    }
  };
  scan(path.join(stagingDir, 'node_modules'));
  const staged = new Set(Object.keys({ ...readPkg(stagingDir)?.dependencies, ...readPkg(stagingDir)?.optionalDependencies }));
  const walk = (fromDir, names) => {
    for (const name of names) {
      const dir = resolveDep(fromDir, name);
      const pkg = dir && add(dir);
      if (pkg) walk(dir, Object.keys(pkg.dependencies ?? {}));
    }
  };
  walk(repoDir, Object.keys(readPkg(repoDir).dependencies ?? {}).filter((n) => !staged.has(n)));
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function buildNotices(stagingDir, repoDir = root) {
  const version = readPkg(stagingDir)?.version ?? readPkg(repoDir).version;
  const apache = fs.readFileSync(path.join(fs.realpathSync(path.join(repoDir, 'node_modules', 'kuromoji')), 'LICENSE-2.0.txt'), 'utf8').replace(/\r\n/g, '\n').trim();
  const missing = [];
  const sections = collectPackages(stagingDir, repoDir).map(({ name, version: v, dir, pkg }) => {
    const text = licenseText(dir) || standardText(pkg, apache);
    if (!text) missing.push(`${name}@${v}（${licenseId(pkg) || '没有声明许可证'}）`);
    return { title: `${name} ${v}`, meta: [licenseId(pkg), repoUrl(pkg)].filter(Boolean).join(' · '), text };
  });
  if (missing.length) throw new Error(`这些依赖找不到许可正文，请在 scripts/third-party-notices.mjs 里补上：\n  ${missing.join('\n  ')}`);

  const fonts = path.join(repoDir, 'public', 'fonts');
  for (const [title, file] of [['Inter', 'OFL-inter.txt'], ['Newsreader', 'OFL-newsreader.txt'], ['Noto Serif KR', 'OFL-notoserifkr.txt']])
    sections.push({ title: `${title}（字体）`, meta: 'OFL-1.1', text: fs.readFileSync(path.join(fonts, file), 'utf8').replace(/\r\n/g, '\n').trim() });

  const lock = path.join(repoDir, 'node_modules', '@lox-audioserver', 'node-librespot', 'Cargo.lock');
  if (fs.existsSync(lock)) {
    const crates = [...fs.readFileSync(lock, 'utf8').matchAll(/\[\[package\]\]\r?\nname = "([^"]+)"\r?\nversion = "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
    const symphonia = crates.filter((c) => /^symphonia\b|^symphonia-/.test(c));
    const ringCrates = crates.filter((c) => /^ring\b|^untrusted\b/.test(c));
    sections.push({
      title: 'librespot（编进 @lox-audioserver/node-librespot 的原生模块）',
      meta: 'MIT · https://github.com/librespot-org/librespot',
      text: [
        `MIT License\n\nCopyright (c) 2015 Paul Lietar\n\n${PERMISSION}`,
        symphonia.length
          ? `其中编入的 Symphonia 音频解码库（${symphonia.join(', ')}）采用 Mozilla Public License 2.0（MPL-2.0）。\n对应版本源代码可在 https://github.com/pdeljanov/Symphonia 与 https://crates.io 获取；本项目未对上述 crate 做任何修改。`
          : '',
        ringCrates.length
          ? `其中编入的加密库（${ringCrates.join(', ')}）采用 ISC / MIT / OpenSSL 复合许可，完整许可与源码见 https://github.com/briansmith/ring 。`
          : '',
        `该原生模块编入的全部 Rust crates（其余主要为 MIT / Apache-2.0 / BSD / ISC，详见 https://crates.io 及 node-librespot 上游源码 https://github.com/lox-audioserver/node-librespot）：\n${crates.join(', ')}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
  }
  const react = fs.readFileSync(path.join(repoDir, 'src', 'main', 'login', 'qishui-sign-engine', 'react.js'), 'utf8');
  sections.push({
    title: `React ${/React v([\d.]+)/.exec(react)[1]}（汽水音乐登录安全页自带的 react.js 和 react-dom.js）`,
    meta: 'MIT · https://github.com/facebook/react',
    text: `MIT License\n\nCopyright (c) Facebook, Inc. and its affiliates.\n\n${PERMISSION}\n\nreact-dom.js 里有一小段来自 Modernizr（MIT，https://github.com/Modernizr/Modernizr）。`,
  });
  sections.push({
    title: 'Mineradio（汽水音乐扫码登录的安全页与流程、酷狗歌单的字段整理）',
    meta: 'GPL-3.0 · https://github.com/XxHuberrr/Mineradio-paused',
    text: 'src/main/login/qishui-sign-engine/security_host.html、src/main/login/qishuiLogin.ts 与 src/main/adapters/kugouAdapter.ts 里有改自 Mineradio 的代码，作者 XxHuberrr，按 GPL-3.0 使用；其中汽水扫码登录由 Mineradio 移植自 Wx2yZx 的 Mineradio-Qishui-QR-Login（GPL-3.0-only，https://github.com/Wx2yZx/Mineradio-Qishui-QR-Login）。改动见各文件开头的说明与本仓库的提交记录。GPL-3.0-only 正文见随包的 LICENSE.txt 及本文末尾附录。',
  });
  const gplPath = path.join(repoDir, 'LICENSE');
  if (fs.existsSync(gplPath)) {
    sections.push({
      title: 'Lyrae 主许可证正文（GNU General Public License v3.0 only）',
      meta: 'GPL-3.0-only · 与安装目录 resources/LICENSE.txt 相同',
      text: fs.readFileSync(gplPath, 'utf8').replace(/\r\n/g, '\n').trim(),
    });
  }

  const line = '='.repeat(78);
  return [
    `Lyrae ${version} · 第三方声明 / Third-Party Notices`,
    '',
    'Lyrae 以 GPL-3.0-only 发布，许可证正文见同一目录的 LICENSE.txt。',
    `这一版的完整源代码：https://github.com/violetsnowl/Lyrae/tree/v${version}`,
    '下面是随 Lyrae 一起分发的第三方代码、字体和数据，以及它们各自的许可证。',
    'Electron 与 Chromium 的许可证见安装目录里的 LICENSE.electron.txt 和 LICENSES.chromium.html。',
    '',
    `Lyrae is released under GPL-3.0-only (see LICENSE.txt). Full source of this version: the URL above.`,
    'The third-party components distributed with it, and their licenses, are listed below.',
    '',
    ...sections.flatMap((s) => [line, s.title, ...(s.meta ? [s.meta] : []), line, '', s.text, '']),
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const staging = path.resolve(process.argv[2] || '');
  const text = buildNotices(staging);
  if (process.argv[3]) fs.writeFileSync(path.resolve(process.argv[3]), text);
  console.log(`第三方声明：${collectPackages(staging).length} 个包，${(text.length / 1024).toFixed(0)} KB`);
}
