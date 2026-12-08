; Lyrae Windows 安装器的自定义脚本（electron-builder 默认读 build/installer.nsh，#415）。
;
; 向导式安装（oneClick: false）默认会多一页「为使用这台电脑的任何人安装 / 仅为我安装」。
; 我们只装给当前用户（默认 %LOCALAPPDATA%\Programs\Lyrae，也可以在下一页改目录）：
; 不弹管理员确认，自动更新也不用每次提权。
; 这里把「仅为我」定死，那一页会被跳过：模板 multiUserUi.nsh 的 PAGE_INSTALL_MODE 在 Pre 里
; 遇到 $isForceCurrentInstall == "1" 直接设为当前用户并 Abort。
; 模板检查时写的是 customInstallmode（m 小写），NSIS 宏名不分大小写，这一份就能被认出（2026-12-07 用 makensis 实测）。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
