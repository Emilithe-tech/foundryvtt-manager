const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fvm', {
  platform: process.platform,
  call: (action, ...args) => ipcRenderer.invoke('fvm', action, args),
  onState: (fn) => { ipcRenderer.on('state', (_event, state) => fn(state)); },
  onNotice: (fn) => { ipcRenderer.on('notice', (_event, text) => fn(text)); }
});
