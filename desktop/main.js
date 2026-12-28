'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session } = require('electron');
const path = require('path'), fs = require('fs'), http = require('http');
const lib = require('./lib');

const PORT = 47831, ORIGIN = `http://localhost:${PORT}`;
const indexPath = [path.join(__dirname, 'app', 'index.html'), path.join(__dirname, '..', 'index.html')].find(p => fs.existsSync(p));
let win = null, pendingAuth = null, prefs = { recents: [], trusted: {}, confirmAll: false };
const roots = new Set(), okHosts = new Set(['localhost', '127.0.0.1']);
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
const savePrefs = () => { try { fs.writeFileSync(prefsFile(), JSON.stringify(prefs)); } catch {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---- local server: serves the app and receives the Google sign-in redirect ---- */
const CALLBACK_HTML = `<!doctype html><meta charset="utf-8"><title>Agent Router</title><body style="font:16px system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p id="m">Finishing sign-in...</p><script>
fetch('/oauth-token',{method:'POST',headers:{'Content-Type':'text/plain'},body:location.hash.slice(1)}).then(()=>{document.getElementById('m').textContent='Signed in. You can close this tab and return to Agent Router.';history.replaceState(null,'','/oauth-callback')}).catch(()=>{document.getElementById('m').textContent='Sign-in failed. Return to Agent Router and try again.'})
<\/script></body>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, ORIGIN);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return fs.createReadStream(indexPath).pipe(res); }
  if (req.method === 'GET' && u.pathname === '/oauth-callback') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(CALLBACK_HTML); }
  if (req.method === 'POST' && u.pathname === '/oauth-token') {
    let b = ''; req.on('data', d => { b += d; if (b.length > 8000) req.destroy(); });
    req.on('end', () => {
      res.writeHead(204); res.end();
      if (!pendingAuth) return;
      const p = new URLSearchParams(b);
      if (p.get('state') !== pendingAuth.state) return;
      const a = pendingAuth; pendingAuth = null; clearTimeout(a.timer);
      a.resolve({ access_token: p.get('access_token'), expires_in: p.get('expires_in'), error: p.get('error') });
      if (win) { win.show(); win.focus(); }
    });
    return;
  }
  res.writeHead(404); res.end();
});

/* ---- helpers ---- */
const guard = root => { if (!roots.has(root)) throw new Error('This folder is not authorized. Open it from the workspace picker.'); return root; };
function addRecent(root) { prefs.recents = [root, ...prefs.recents.filter(r => r !== root)].slice(0, 12); savePrefs(); }
const confirmCmd = async (level, command, root, docker) => {
  const r = await dialog.showMessageBox(win, { type: level === 'danger' ? 'warning' : 'question', buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0, message: level === 'danger' ? 'Run a potentially destructive command?' : 'Run this command?', detail: `Folder: ${root}${docker ? `\nDocker image: ${docker}` : ''}\n\n${command}` });
  return r.response === 1;
};
const policyCtx = (root, docker, onChunk) => ({ trusted: !!prefs.trusted[root], confirmAll: prefs.confirmAll, confirm: (l, c) => confirmCmd(l, c, root, docker), onChunk });

/* ---- IPC: workspace + files ---- */
ipcMain.handle('ws:pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const root = fs.realpathSync(r.filePaths[0]); roots.add(root);
  if (!(root in prefs.trusted)) {
    const t = await dialog.showMessageBox(win, { type: 'question', buttons: ['Trust folder', 'Do not trust'], defaultId: 1, cancelId: 1, message: `Trust "${path.basename(root)}"?`, detail: 'The agent can run this project\'s tests and build scripts, which execute code from the folder. If you do not trust it, every command will ask for approval first.' });
    prefs.trusted[root] = t.response === 0;
  }
  addRecent(root); return { root, name: path.basename(root) };
});
ipcMain.handle('ws:recents', () => prefs.recents.filter(r => fs.existsSync(r)).map(r => ({ root: r, name: path.basename(r) })));
ipcMain.handle('ws:open', (_e, root) => { if (!prefs.recents.includes(root) || !fs.existsSync(root)) throw new Error('Unknown folder. Choose it again.'); roots.add(root); addRecent(root); return { root, name: path.basename(root) }; });
ipcMain.handle('fs:list', (_e, root) => lib.walk(guard(root)));
ipcMain.handle('fs:read', (_e, root, rel) => lib.readFile(guard(root), rel));
ipcMain.handle('fs:write', (_e, root, rel, content) => lib.writeFile(guard(root), rel, content));
ipcMain.handle('fs:remove', (_e, root, rel) => lib.removeFile(guard(root), rel));

/* ---- IPC: commands + git ---- */
ipcMain.handle('cmd:run', (e, o) => { guard(o.root); return lib.runPolicy(o, policyCtx(o.root, o.docker, text => e.sender.send('cmd:chunk', { callId: o.callId, text }))); });
ipcMain.handle('cmd:bgstart', (_e, o) => { guard(o.root); return lib.bgStart(o, policyCtx(o.root, o.docker)); });
ipcMain.handle('cmd:bgout', (_e, id) => lib.bgOut(id));
ipcMain.handle('cmd:bgstop', (_e, id) => lib.bgStop(id));
ipcMain.handle('git', (_e, root, args) => lib.gitRun(guard(root), args));

/* ---- IPC: headless browser ---- */
let bw = null, bwLog = [];
function ensureBrowser() {
  if (bw && !bw.isDestroyed()) return bw;
  bwLog = [];
  bw = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'agent-browser' } });
  bw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  bw.webContents.on('console-message', (e, level, message) => { const m = typeof level === 'object' ? level : { level, message }; bwLog.push(`[${['verbose', 'info', 'warning', 'error'][m.level] || m.level}] ${String(m.message).slice(0, 400)}`); if (bwLog.length > 200) bwLog.shift(); });
  bw.webContents.on('did-fail-load', (_e, code, desc, url) => bwLog.push(`[load failed] ${desc} ${url}`));
  bw.webContents.on('render-process-gone', () => bwLog.push('[crashed] page process exited'));
  session.fromPartition('agent-browser').setPermissionRequestHandler((_w, _p, cb) => cb(false));
  return bw;
}
ipcMain.handle('browser', async (_e, a) => {
  const act = a.action;
  if (act === 'close') { if (bw && !bw.isDestroyed()) bw.destroy(); bw = null; return { text: 'Browser closed.' }; }
  if (act === 'open') {
    let u; try { u = new URL(String(a.url)); } catch { throw new Error('Invalid URL'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) URLs are allowed.');
    if (!okHosts.has(u.hostname)) {
      const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0, message: `Let the agent open ${u.hostname}?`, detail: u.href });
      if (r.response !== 1) return { text: 'The user denied opening this site.' }; okHosts.add(u.hostname);
    }
    const w = ensureBrowser(); bwLog = [];
    try { await Promise.race([w.loadURL(u.href), sleep(20000).then(() => { throw new Error('Timed out loading the page.'); })]); } catch (er) { if (!/ERR_ABORTED/.test(er.message)) return { text: 'Could not load the page: ' + er.message + '\n' + bwLog.join('\n') }; }
    await sleep(Math.min(a.wait_ms || 800, 10000));
    return { text: `Loaded "${w.webContents.getTitle()}" at ${w.webContents.getURL()}\nConsole:\n${bwLog.join('\n') || '(empty)'}` };
  }
  if (!bw || bw.isDestroyed()) throw new Error('No page is open. Use action "open" first.');
  const wc = bw.webContents, js = code => wc.executeJavaScript(code, true);
  if (act === 'console') return { text: bwLog.join('\n') || '(empty)' };
  if (act === 'text') return { text: String(await js('document.body ? document.body.innerText : ""')).slice(0, 12000) };
  if (act === 'screenshot') {
    let img = await wc.capturePage(); const s = img.getSize(); if (s.width > 1280) img = img.resize({ width: 1280 });
    const pageText = String(await js('document.body ? document.body.innerText : ""')).slice(0, 6000);
    return { text: `Screenshot of ${wc.getURL()}`, image: 'data:image/jpeg;base64,' + img.toJPEG(80).toString('base64'), pageText };
  }
  if (act === 'click') return { text: await js(`(()=>{const e=document.querySelector(${JSON.stringify(String(a.selector))});if(!e)return 'No element matches that selector.';e.click();return 'Clicked.'})()`) };
  if (act === 'type') return { text: await js(`(()=>{const e=document.querySelector(${JSON.stringify(String(a.selector))});if(!e)return 'No element matches that selector.';e.focus();const d=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value');d&&d.set?d.set.call(e,${JSON.stringify(String(a.text || ''))}):(e.value=${JSON.stringify(String(a.text || ''))});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return 'Typed.'})()`) };
  if (act === 'eval') { const r = await js(String(a.code || '')); return { text: String(typeof r === 'string' ? r : JSON.stringify(r)).slice(0, 8000) }; }
  throw new Error('Unknown browser action: ' + act);
});

/* ---- IPC: Google sign-in through the system browser ---- */
ipcMain.handle('google:auth', (_e, { url, state }) => {
  if (!String(url).startsWith('https://accounts.google.com/o/oauth2/v2/auth?') || !String(url).includes(encodeURIComponent(ORIGIN + '/oauth-callback'))) throw new Error('Invalid sign-in request.');
  if (pendingAuth) { clearTimeout(pendingAuth.timer); pendingAuth.reject(new Error('Replaced by a newer sign-in.')); }
  return new Promise((resolve, reject) => {
    pendingAuth = { state, resolve, reject, timer: setTimeout(() => { pendingAuth = null; reject(new Error('Sign-in timed out.')); }, 180000) };
    shell.openExternal(url).catch(() => { if (pendingAuth) { clearTimeout(pendingAuth.timer); pendingAuth = null; } reject(new Error('Could not open your web browser for sign-in.')); });
  });
});

/* ---- window + menu ---- */
function createWindow() {
  win = new BrowserWindow({ width: 1320, height: 880, minWidth: 760, minHeight: 540, title: 'Agent Router', backgroundColor: '#f6f6f3', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.loadURL(ORIGIN + '/');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
  win.on('closed', () => { win = null; });
}
function buildMenu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Agent', submenu: [
      { label: 'Run safe commands automatically', type: 'radio', checked: !prefs.confirmAll, click: () => { prefs.confirmAll = false; savePrefs(); } },
      { label: 'Ask before every command', type: 'radio', checked: prefs.confirmAll, click: () => { prefs.confirmAll = true; savePrefs(); } },
      { type: 'separator' },
      { label: 'Forget trusted folders and websites', click: () => { prefs.trusted = {}; okHosts.clear(); okHosts.add('localhost'); okHosts.add('127.0.0.1'); savePrefs(); } },
      { label: 'Clear headless browser data', click: () => session.fromPartition('agent-browser').clearStorageData() }
    ] },
    { role: 'windowMenu' }
  ]));
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    try { prefs = { ...prefs, ...JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) }; } catch {}
    server.on('error', e => { dialog.showErrorBox('Agent Router', e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other program using it and relaunch.` : String(e)); app.quit(); });
    server.listen(PORT, '127.0.0.1', () => { buildMenu(); createWindow(); });
  });
  app.on('activate', () => { if (!win && server.listening) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { lib.stopAll(); if (bw && !bw.isDestroyed()) bw.destroy(); });
}
