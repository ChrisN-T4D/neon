// Neon for Windows: ONE app. A tray icon with quick chat, quick note and the full Neon window, and the PC link: this app runs the
// Neon node (agent.mjs in %USERPROFILE%\neon-node, installed by install-windows.ps1) as its child, with Electron's own Node, and
// starts it again whenever it stops. Neon's address comes from the pairing (~/.neon-node/config.json); see link.js for tray.json.
const { app, BrowserWindow, Tray, Menu, globalShortcut, screen, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync, execFile } = require('child_process');
const { readTrayConfig, parseLinkLine, nextDelay, grow, allowed, FIRST } = require('./link.js');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const HOME = app.getPath('home');
const config = readTrayConfig(HOME, fs, process.env);
const LOG = path.join(HOME, '.neon-node', 'tray.log');
const log = (m) => { try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + m + '\n'); } catch {} };
let tray, chatWin, shellWin, noteWin, quitting = false, iconOn, iconOff;
const hk = (k) => String(k).replace('CommandOrControl', 'Ctrl');

// ---- the PC link (the Neon node) ------------------------------------------------------------------------------------------
const AGENT = path.join(config.nodeDir, 'agent.mjs');
const AGENT_LOG = path.join(HOME, '.neon-node', 'agent.log');
const link = { proc: null, state: config.node === false ? 'off' : 'starting', detail: '', delay: FIRST, startedAt: 0, restartNow: false, timer: null };
const agentLog = (s) => { try { fs.appendFileSync(AGENT_LOG, s); } catch {} };
const stamp = (m) => agentLog(`${new Date().toISOString()} [tray] ${m}\n`);
const LABELS = { off: 'PC link: off (tray.json)', starting: 'PC link: starting', connecting: 'PC link: connecting', connected: 'PC link: connected',
  reconnecting: 'PC link: reconnecting', restarting: 'PC link: restarting', missing: 'PC link: not installed', unpaired: 'PC link: not paired' };
function setLink(state, detail = '') { link.state = state; link.detail = String(detail).slice(0, 80); refreshTray(); }

function killTree(p, wait = false) {
  if (!p || p.exitCode !== null) return;
  if (process.platform === 'win32') {
    const args = ['/T', '/F', '/PID', String(p.pid)];
    if (wait) spawnSync('taskkill', args, { windowsHide: true, timeout: 5000 });
    else spawn('taskkill', args, { windowsHide: true }).on('error', () => {});
  } else { try { p.kill('SIGTERM'); } catch {} }
}

// End any agent left over from the old NeonNode task or an earlier run of this app, so the PC never holds two links.
function endStrayAgents(done) {
  if (process.platform !== 'win32') return done();
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} -and ($_.Name -eq 'node.exe' -or $_.Name -eq 'electron.exe') -and $_.CommandLine -like '*neon-node*agent.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 }, () => done());
}

function startNode() {
  link.timer = null;
  if (config.node === false || link.proc || quitting) return;
  if (!config.paired) { setLink('unpaired', 'run install-windows.ps1 with -NeonUrl and -Code'); stamp('not starting: this PC is not paired'); return; }
  if (!fs.existsSync(AGENT)) { setLink('missing', 'no ' + AGENT); stamp('not starting: ' + AGENT + ' is missing'); return; }
  let p;
  try { p = spawn(process.execPath, [AGENT], { cwd: HOME, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
  catch (e) { stamp('could not start the PC link: ' + e.message); return scheduleRestart('could not start'); }
  link.proc = p; link.startedAt = Date.now(); setLink('connecting');
  stamp(`PC link started (pid ${p.pid})`);
  let buf = '';
  p.stdout.on('data', (d) => {
    const s = d.toString(); agentLog(s); buf += s; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const seen = parseLinkLine(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (seen) setLink(seen.state, seen.detail);
    }
  });
  p.stderr.on('data', (d) => agentLog(d.toString()));
  let ended = false;
  const end = (why) => {
    if (ended) return; ended = true;
    if (link.proc === p) link.proc = null;
    stamp(`PC link ${why}`);
    if (quitting) return;
    link.delay = nextDelay(link.delay, Date.now() - link.startedAt);
    scheduleRestart(why);
  };
  p.on('error', (e) => end('failed: ' + e.message));
  p.on('exit', (code, signal) => end(`exited (code ${code}${signal ? ', signal ' + signal : ''})`));
}

function scheduleRestart(why) {
  if (quitting || link.timer) return;
  const ms = link.restartNow ? 500 : link.delay;
  link.restartNow = false;
  setLink('restarting', `${why}; again in ${Math.round(ms / 1000)} s`);
  link.timer = setTimeout(startNode, ms);
  link.delay = grow(link.delay);
}

function restartNode() {
  if (config.node === false) return;
  stamp('restart asked from the tray menu');
  link.delay = FIRST;
  if (link.proc) { link.restartNow = true; killTree(link.proc); }
  else { if (link.timer) { clearTimeout(link.timer); link.timer = null; } startNode(); }
}

// The tray icon goes grey while the PC link is not connected.
function dimmed(img) {
  try {
    const { width, height } = img.getSize(); const b = Buffer.from(img.toBitmap());
    for (let i = 0; i < b.length; i += 4) { const g = Math.round(0.11 * b[i] + 0.59 * b[i + 1] + 0.3 * b[i + 2]); b[i] = b[i + 1] = b[i + 2] = g; b[i + 3] = Math.round(b[i + 3] * 0.55); }
    return nativeImage.createFromBitmap(b, { width, height });
  } catch { return img; }
}

function refreshTray() {
  if (!tray) return;
  const label = LABELS[link.state] || 'PC link: ' + link.state;
  const web = !!config.url;
  tray.setImage(link.state === 'connected' || link.state === 'off' ? iconOn : iconOff);
  tray.setToolTip(`Neon. ${label}. Chat ${hk(config.hotkey)}, note ${hk(config.noteHotkey)}`.slice(0, 127));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: link.detail ? `${label} (${link.detail})` : label, enabled: false },
    { label: 'Restart PC link', enabled: config.node !== false, click: restartNode },
    { label: 'Open PC link log', click: () => shell.openPath(AGENT_LOG) },
    { type: 'separator' },
    { label: 'Quick chat', enabled: web, click: createChatWindow },
    { label: 'Quick note', enabled: web, click: toggleNote },
    { label: 'Open Neon', enabled: web, click: createShellWindow },
    { type: 'separator' },
    { label: 'Quit (also stops the PC link)', click: () => app.quit() }
  ]));
}

// ---- windows onto Neon: only Neon's own origin (and any extraOrigins) load inside; every other link opens in the browser ----
const WEB_PREFS = { partition: 'persist:neon', contextIsolation: true, nodeIntegration: false, sandbox: true };
function fence(win) {
  win.webContents.on('will-navigate', (e, url) => { if (!allowed(config.allowedOrigins, url)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (!allowed(config.allowedOrigins, url)) shell.openExternal(url); return { action: 'deny' }; });
}

function createChatWindow() {
  if (!config.url) return;
  if (chatWin) { chatWin.show(); chatWin.focus(); return; }
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(860, wa.width - 80), h = Math.min(700, wa.height - 80);
  chatWin = new BrowserWindow({ width: w, height: h, x: wa.x + Math.round((wa.width - w) / 2), y: wa.y + Math.round((wa.height - h) / 3),
    icon: path.join(__dirname, 'icon.png'), frame: false, alwaysOnTop: true, show: false, backgroundColor: '#14161a', webPreferences: WEB_PREFS });
  chatWin.loadURL(config.url + '/?bare=1#/chat');
  chatWin.on('blur', () => chatWin.hide());
  chatWin.on('close', (e) => { if (!quitting) { e.preventDefault(); chatWin.hide(); } });
  chatWin.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') chatWin.hide(); });
  fence(chatWin);
  chatWin.once('ready-to-show', () => { chatWin.show(); chatWin.focus(); });
}

function toggleNote() {
  if (!config.url) return;
  if (noteWin && noteWin.isVisible()) { noteWin.hide(); return; }
  if (!noteWin) {
    noteWin = new BrowserWindow({ width: 560, height: 84, icon: path.join(__dirname, 'icon.png'), frame: false, alwaysOnTop: true, show: false, resizable: false, skipTaskbar: true,
      backgroundColor: '#14161a', webPreferences: WEB_PREFS });
    noteWin.loadURL(config.url + '/capture.html');
    noteWin.webContents.on('did-fail-load', (e, c, d) => log('note page failed: ' + c + ' ' + d));
    noteWin.on('blur', () => noteWin.hide());
    noteWin.on('close', (e) => { if (!quitting) { e.preventDefault(); noteWin.hide(); } });
    noteWin.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') noteWin.hide(); });
    noteWin.webContents.on('did-navigate', () => { if (noteWin.isVisible()) noteWin.webContents.executeJavaScript("document.getElementById('t')&&document.getElementById('t').focus()").catch(() => {}); });
    fence(noteWin);
  }
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  noteWin.setPosition(wa.x + Math.round((wa.width - 560) / 2), wa.y + 60); noteWin.show(); noteWin.focus();
  noteWin.webContents.executeJavaScript("(()=>{const t=document.getElementById('t'); if(t){t.value='';t.focus();}})()").catch(() => {});
}

function createShellWindow() {
  if (!config.url) return;
  if (shellWin) { shellWin.show(); shellWin.focus(); return; }
  shellWin = new BrowserWindow({ width: 1280, height: 820, icon: path.join(__dirname, 'icon.png'), webPreferences: WEB_PREFS });
  shellWin.loadURL(config.url + '/#/home');
  shellWin.on('close', (e) => { if (!quitting) { e.preventDefault(); shellWin.hide(); } });
  fence(shellWin);
}

app.whenReady().then(() => {
  try { iconOn = nativeImage.createFromPath(path.join(__dirname, 'icon.png')); } catch { iconOn = nativeImage.createEmpty(); }
  iconOff = dimmed(iconOn);
  tray = new Tray(iconOff);
  tray.on('click', createChatWindow);
  refreshTray();
  log(`started; Neon ${config.url ?? '(not paired)'}; node ${config.node === false ? 'off' : AGENT}`);
  if (config.node !== false) endStrayAgents(startNode);
  if (!globalShortcut.register(config.hotkey, () => { if (chatWin && chatWin.isVisible()) chatWin.hide(); else createChatWindow(); }))
    log('hotkey ' + config.hotkey + ' is taken by another app; set "hotkey" in tray.json');
  if (!globalShortcut.register(config.noteHotkey, toggleNote)) log('note hotkey ' + config.noteHotkey + ' is taken by another app; set "noteHotkey" in tray.json');
});

app.on('window-all-closed', () => {});
app.on('before-quit', () => {
  quitting = true; globalShortcut.unregisterAll();
  if (link.timer) { clearTimeout(link.timer); link.timer = null; }
  if (link.proc) { stamp('stopping the PC link (the app is quitting)'); killTree(link.proc, true); }
});
