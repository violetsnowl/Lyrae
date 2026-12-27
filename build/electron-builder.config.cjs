/**
 * electron-builder 配置（Lyrae）。由 scripts/package-app.mjs 调用，工作目录是暂存目录。
 *
 * 用 .cjs 而不是 .yml 的原因：几个值只能在打包时才知道——electronVersion（暂存目录里没有 electron 包，
 * 不显式给就会报 Cannot compute electron version）、输出目录（仓库外的同级目录）、以及「只在本机打 Windows」
 * 时才传的 electronDist（写死进配置，CI 在 Mac 上打双架构时会打错架构）。这些由脚本传进来，其余全在这里。
 *
 * 路径都相对暂存目录（projectDir），暂存目录里的布局与仓库一致，见 package-app.mjs。
 */
const fs = require('node:fs');
const path = require('node:path');

module.exports = function createConfig({ electronVersion, electronDist, outputDir, stagingDir }) {
  const dmgBackground = path.join(stagingDir || process.cwd(), 'build', 'dmg-background.png');
  const hasDmgBackground = fs.existsSync(dmgBackground);

  return {
    appId: 'top.lyrae.app',
    productName: 'Lyrae',
    copyright: 'Copyright © 2026 Lyrae contributors',
    electronVersion,
    // 仅本机打 Windows 时由脚本传入；CI 不传，由 electron-builder 按目标架构下载对应的 Electron。
    ...(electronDist ? { electronDist } : {}),
    directories: { output: outputDir, buildResources: 'build' },
    // 依赖由脚本在暂存目录里 npm ci 装好，不需要 electron-builder 再编译原生模块（我们没有原生依赖）
    npmRebuild: false,
    asar: true,
    // 显式列出运行时要带的东西，别让默认规则把 src/ 排除掉（汽水签名引擎在运行时按 ../src/main/login/qishui-sign-engine 读）
    files: [
      'dist/**',
      'dist-main/**',
      'electron/**',
      'src/main/login/qishui-sign-engine/**',
      'build/icon.*',
      'build/thumbar/*.png', // 任务栏缩略图按钮的图标（electron/thumbar.cjs 运行时读）
      'node_modules/**',
      'package.json',
    ],
    // GPL-3.0 正文与第三方声明（package-app.mjs 写进暂存目录）：放在 asar 外，用户能直接打开看
    extraResources: [
      { from: 'LICENSE.txt', to: 'LICENSE.txt' },
      { from: 'THIRD-PARTY-NOTICES.txt', to: 'THIRD-PARTY-NOTICES.txt' },
    ],
    // 日语罗马音词典：kuromoji 用 path 读 dict 目录，放在 asar 外最稳。
    // Spotify 原生音频模块（@lox-audioserver/node-librespot）：.node 插件必须解包出 asar 才能加载。
    // 网易云接口库是否需要 unpack 以实测为准（它运行时 require 自己的 module/*.js，asar 支持）。
    asarUnpack: [
      'node_modules/kuromoji/dict/**',
      'node_modules/@lox-audioserver/node-librespot/**',
    ],

    // Electron 安全熔断（E9，打包时写进 Lyrae.exe 本体，之后改不了）：
    // - 不能把 Lyrae.exe 当成 Node 解释器用（ELECTRON_RUN_AS_NODE）——不然它就是一个带签名外观的任意脚本执行器；
    // - 不认 NODE_OPTIONS 环境变量、不认 --inspect 一类命令行调试开关；
    // - 只从 app.asar 加载应用代码，并校验 asar 没被改过（Windows 需要 Electron >= 30）。
    // 代价：Playwright 的 _electron.launch 依赖 --inspect，连不上了；scripts/package-smoke.cjs 改用 --remote-debugging-port + CDP。
    // 不动 enableCookieEncryption：改它会让已有的 Cookie 读不出来。grantFileProtocolExtraPrivileges 也不动：界面就是 file:// 加载的。
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      onlyLoadAppFromAsar: true,
      enableEmbeddedAsarIntegrityValidation: true,
    },

    // 应用内更新的地址（写进 resources/app-update.yml，electron-updater 运行时读它）。
    // 打包脚本调 electron-builder 时用 publish: 'never'：只生成 app-update.yml / latest.yml，不上传；发布是 CI 的事。
    // electron/updater.cjs 的 DEFAULT_FEED（Mac 读 latest.json 用）必须与这里一致，回归脚本会核对。
    publish: { provider: 'generic', url: 'https://update.lyrae.top' },

    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: 'build/icon.ico',
      // 不写 publisherName：没签名，写了会让自动更新的签名校验报错
    },
    nsis: {
      artifactName: 'Lyrae-Setup-${version}.${ext}',
      // 向导式安装（#415，用户 2026-12-07 定）：可以改安装目录（国内用户习惯不装 C 盘），装完可勾选「运行 Lyrae」。
      // 0.9.0 是一键安装；从 0.9.0 自动更新上来时安装器静默运行（/S --updated），不弹向导，仍装回原目录。
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      // 只装给当前用户（默认 %LOCALAPPDATA%\Programs\Lyrae）。向导式默认还有一页「为所有用户 / 仅为我」，
      // 由 build/installer.nsh 的 customInstallMode 定死「仅为我」跳过：不提权，自动更新也不用每次提权。
      perMachine: false,
      // 安装器界面跟系统语言：中文系统中文，其他系统英文（en_US 在前，系统语言不在列表里时用它）
      installerLanguages: ['en_US', 'zh_CN'],
      // 完成页 / 卸载欢迎页左侧图（164×314，24 位 BMP）。源文件 outputs/installer/sidebar.html（被忽略），与社交预览图同源
      installerSidebar: 'build/installerSidebar.bmp',
      // 必须显式写出：设成 true 会在卸载时删掉用户的真实资料（%APPDATA%\Lyrae）
      deleteAppDataOnUninstall: false,
      shortcutName: 'Lyrae',
      uninstallDisplayName: 'Lyrae',
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
    },

    mac: {
      // 未买开发者证书公证前，Mac 走 latest.json 引导手工下载 .dmg，不启用 Squirrel.Mac 自动更新；
      // 因此只打 dmg，不再生成未使用的 zip 与 latest-mac.yml（未来接入签名公证后按需加回）。
      target: [
        { target: 'dmg', arch: ['arm64', 'x64'] },
      ],
      icon: 'build/icon.icns',
      category: 'public.app-category.music',
      artifactName: 'Lyrae-${version}-mac-${arch}.${ext}',
      // 不买证书，但要 ad-hoc 签名，否则 Apple 芯片上会直接打不开；不公证
      identity: '-',
      hardenedRuntime: false,
      gatekeeperAssess: false,
    },
    dmg: {
      // 背景图由设计另做，有 build/dmg-background.png 才启用
      ...(hasDmgBackground ? { background: 'build/dmg-background.png' } : {}),
      window: { width: 540, height: 380 },
      contents: [
        { x: 140, y: 190 },
        { x: 400, y: 190, type: 'link', path: '/Applications' },
      ],
    },

    linux: {
      target: [{ target: 'AppImage', arch: ['x64'] }],
      icon: 'build/icon.png',
      category: 'AudioVideo',
      executableName: 'lyrae',
      artifactName: 'Lyrae-${version}-linux-${arch}.${ext}',
    },
  };
};
