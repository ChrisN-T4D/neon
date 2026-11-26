const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('neonPair', {
  pair: (url, code) => ipcRenderer.invoke('neon-pair', url, code),
});
