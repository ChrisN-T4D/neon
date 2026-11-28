const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('neonPair', {
  pair: (url, code, signIn) => ipcRenderer.invoke('neon-pair', url, code, signIn),
  findSignIn: (url) => ipcRenderer.invoke('neon-find-signin', url),
});
