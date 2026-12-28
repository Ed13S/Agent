'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a).catch(e => { throw new Error(String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); });
contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  pickFolder: () => call('ws:pick'),
  recents: () => call('ws:recents'),
  openRecent: root => call('ws:open', root),
  list: root => call('fs:list', root),
  read: (root, rel) => call('fs:read', root, rel),
  write: (root, rel, content) => call('fs:write', root, rel, content),
  remove: (root, rel) => call('fs:remove', root, rel),
  run: o => call('cmd:run', o),
  bgStart: o => call('cmd:bgstart', o),
  bgOut: id => call('cmd:bgout', id),
  bgStop: id => call('cmd:bgstop', id),
  onChunk: cb => ipcRenderer.on('cmd:chunk', (_e, d) => cb(d)),
  git: (root, args) => call('git', root, args),
  browser: a => call('browser', a),
  googleAuth: (url, state) => call('google:auth', { url, state })
});
