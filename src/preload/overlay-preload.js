'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('player', {
  cmd: (c) => ipcRenderer.invoke('player:cmd', c),
  // Caminho no disco de um arquivo solto sobre o vídeo.
  pathOf: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } },
  on: (channel, fn) => {
    const allowed = ['player:prop', 'player:info', 'player:toast', 'player:ended', 'player:loaded', 'player:video', 'player:window', 'player:tune', 'player:prefs'];
    if (!allowed.includes(channel)) return () => {};
    const h = (_e, p) => fn(p);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
