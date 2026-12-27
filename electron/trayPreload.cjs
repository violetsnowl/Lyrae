const { contextBridge, ipcRenderer } = require('electron');

const shellConfig = (() => {
  try {
    return ipcRenderer.sendSync('nebula:shell-config') || { nativeShell: false, platform: process.platform };
  } catch {
    return { nativeShell: false, platform: process.platform };
  }
})();

const sub = (channel, callback) => {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

/** 托盘菜单小窗专用极简桥：只暴露托盘播放状态与操作，绝不暴露曲库、账号或系统接口。 */
contextBridge.exposeInMainWorld('nebulaAPI', {
  nativeShell: shellConfig.nativeShell === true,
  platform: typeof shellConfig.platform === 'string' ? shellConfig.platform : process.platform,
  trayGetState: () => ipcRenderer.invoke('nebula:tray:get-state'),
  onTrayState: (cb) => sub('nebula:tray:state', cb),
  onTrayVisibility: (cb) => sub('nebula:tray:visibility', cb),
  trayAction: (action) => ipcRenderer.send('nebula:tray:action', action),
  trayResize: (height) => ipcRenderer.send('nebula:tray:resize', height),
});
