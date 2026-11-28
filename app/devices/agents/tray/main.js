// Neon for Windows: ONE app. A tray icon with quick chat, quick note and the full Neon window, and the PC link: this app runs the
// Neon node (agent.mjs in %USERPROFILE%\neon-node, installed by install-windows.ps1) as its child, with Electron's own Node, and
// starts it again whenever it stops. Neon's address comes from the pairing (~/.neon-node/config.json); see link.js for tray.json.
const { app, BrowserWindow, Tray, Menu, globalShortcut, screen, shell, nativeImage, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { spawn, spawnSync, execFile } = require('child_process');
const { readTrayConfig, parseLinkLine, nextDelay, grow, allowed, FIRST, signInOrigin, findSignIn, withExtraOrigin, isNewer } = require('./link.js');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const HOME = app.getPath('home');
const config = readTrayConfig(HOME, fs, process.env);
const LOG = path.join(HOME, '.neon-node', 'tray.log');
const log = (m) => { try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + m + '\n'); } catch {} };
let tray, chatWin, shellWin, noteWin, pairWin, quitting = false, iconOn, iconOff;
const hk = (k) => String(k).replace('CommandOrControl', 'Ctrl');

// ---- the sign-in server (Authelia): asked for, never built in ----
// Kept in tray.json's extraOrigins once the person agrees, so its pages load inside Neon's windows (every other site opens in the browser).
const TRAY_JSON = path.join(HOME, '.neon-node', 'tray.json');
let signInGuess = null; // where Neon sends people to sign in, looked up at start; nothing is saved until the person agrees
function saveSignIn(origin) {
  let cur = {};
  if (fs.existsSync(TRAY_JSON)) {
    try { cur = JSON.parse(fs.readFileSync(TRAY_JSON, 'utf8')); } catch { log('tray.json is not valid JSON; sign-in server not saved'); return false; }
  }
  const next = withExtraOrigin(cur, origin);
  if (next !== cur) fs.writeFileSync(TRAY_JSON, JSON.stringify(next, null, 2) + '\n');
  if (!config.allowedOrigins.includes(origin)) config.allowedOrigins.push(origin);
  log('sign-in server allowed in the windows: ' + origin);
  return true;
}
let askingSignIn = false;
async function askSignIn(win, url, origin) {
  if (askingSignIn) return;
  askingSignIn = true;
  try {
    const host = new URL(origin).host, neonHost = config.url ? new URL(config.url).host : 'Neon';
    const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Use it', 'Open in browser', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
      title: 'Sign-in server', message: `Sign in at ${host}?`,
      detail: `Neon is sending you to ${origin} to sign in. Use it inside Neon's windows only if it is the sign-in page (Authelia) of your own Neon at ${neonHost}. It is saved in tray.json (extraOrigins).` });
    if (response === 0) { if (saveSignIn(origin) && !win.isDestroyed()) win.loadURL(url); }
    else if (response === 1) shell.openExternal(url);
  } catch (error) { log('sign-in question failed: ' + (error.message || error)); }
  finally { askingSignIn = false; }
}

// ---- the PC link (the Neon node) ------------------------------------------------------------------------------------------
const AGENT = path.join(config.nodeDir, 'agent.mjs');
const AGENT_LOG = path.join(HOME, '.neon-node', 'agent.log');
// The packaged installer carries the node. Keep its code outside the app archive so Electron's Node can execute it;
// the pairing token stays in ~/.neon-node/config.json and is never copied into the installer.
function installBundledNode() {
  if (!app.isPackaged) return;
  const source = path.join(process.resourcesPath, 'neon-node');
  if (!fs.existsSync(path.join(source, 'agent.mjs'))) throw new Error('The installer is missing the Neon PC node.');
  fs.mkdirSync(config.nodeDir, { recursive: true });
  fs.cpSync(source, config.nodeDir, { recursive: true, force: true });
}
function retireLegacyInstall() {
  if (!app.isPackaged || process.platform !== 'win32' || !config.paired) return;
  // The source-based installer registered these tasks. The packaged app now owns the same link and signs itself in at logon.
  for (const name of ['NeonTray', 'NeonNode']) {
    const found = spawnSync('schtasks.exe', ['/Query', '/TN', name], { windowsHide: true, stdio: 'ignore' });
    if (found.status !== 0) continue;
    spawnSync('schtasks.exe', ['/End', '/TN', name], { windowsHide: true, stdio: 'ignore' });
    const removed = spawnSync('schtasks.exe', ['/Delete', '/TN', name, '/F'], { windowsHide: true, stdio: 'ignore' });
    if (removed.status !== 0) log(`could not remove old ${name} startup task`);
  }
  const oldExe = path.join(HOME, 'neon-tray', 'node_modules', 'electron', 'dist', 'electron.exe');
  if (fs.existsSync(oldExe)) {
    const command = 'Get-CimInstance Win32_Process -Filter "name=\'electron.exe\'" | Where-Object { $_.ExecutablePath -eq $env:NEON_LEGACY_TRAY_EXE } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 20000, env: { ...process.env, NEON_LEGACY_TRAY_EXE: oldExe } });
  }
}
function showPairing() {
  if (pairWin) { pairWin.show(); pairWin.focus(); return; }
  pairWin = new BrowserWindow({ width: 540, height: 640, resizable: false, title: 'Connect this PC to Neon',
    icon: path.join(__dirname, 'icon.png'), backgroundColor: '#14161a', webPreferences: {
      preload: path.join(__dirname, 'pair-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
    } });
  pairWin.removeMenu(); pairWin.loadFile(path.join(__dirname, 'pair.html'));
  pairWin.on('closed', () => { pairWin = null; });
}
// The pairing window asks Neon where it signs people in, and shows the answer for the person to keep or correct.
ipcMain.handle('neon-find-signin', async (event, address) => {
  if (!pairWin || event.sender !== pairWin.webContents) return { origin: null };
  let url; try { url = new URL(String(address).trim()); } catch { return { origin: null }; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return { origin: null };
  return { origin: await findSignIn(url.origin, fetch) };
});
ipcMain.handle('neon-pair', async (event, address, code, signIn) => {
  if (!pairWin || event.sender !== pairWin.webContents) return { ok: false, error: 'Pairing window is closed.' };
  try {
    const url = new URL(String(address).trim());
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      throw new Error('Enter the base address of Neon, such as https://neon.example.com.');
    if (!/^\d{4}[-\s]?\d{4}$/.test(String(code).trim())) throw new Error('Enter the eight-digit code from Settings > Devices.');
    const typedSignIn = String(signIn ?? '').trim(), signInAt = typedSignIn ? signInOrigin(typedSignIn) : null;
    if (typedSignIn && (!signInAt || signInAt === url.origin))
      throw new Error('Enter the sign-in server as an HTTPS address other than Neon\'s, such as https://auth.example.com, or leave it empty.');
    const privateDir = path.join(HOME, '.neon-node');
    fs.mkdirSync(privateDir, { recursive: true });
    if (process.platform === 'win32') {
      const user = process.env.USERNAME;
      if (!user) throw new Error('Windows could not identify this user for the pairing file.');
      const acl = spawnSync('icacls.exe', [privateDir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], { windowsHide: true });
      if (acl.status !== 0) throw new Error('Windows could not protect the pairing file.');
    }
    if (!fs.existsSync(AGENT)) throw new Error('The Neon PC node is missing from this installer.');
    const { pair } = await import(pathToFileURL(AGENT).href);
    await pair(url.origin, String(code).trim());
    if (signInAt) saveSignIn(signInAt);
    setTimeout(() => { app.relaunch(); app.quit(); }, 300);
    return { ok: true };
  } catch (error) { return { ok: false, error: String(error.message || error).slice(0, 240) }; }
});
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
  if (!config.paired) { setLink('unpaired', 'use Connect this PC in the tray menu'); stamp('not starting: this PC is not paired'); return; }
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
      if (seen?.neonVersion) { if (link.neonVersion !== seen.neonVersion) { link.neonVersion = seen.neonVersion; refreshTray(); } }
      else if (seen) setLink(seen.state, seen.detail);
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
  const mine = app.getVersion(), update = isNewer(link.neonVersion, mine);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Neon for Windows ${mine}`, enabled: false },
    ...(update ? [{ label: `Update available: Neon is ${link.neonVersion}. Download it`, click: downloadUpdate }] : []),
    { label: link.detail ? `${label} (${link.detail})` : label, enabled: false },
    ...(!config.paired ? [{ label: 'Connect this PC to Neon', click: showPairing }] : []),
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

// Neon, its phone app and this PC share one version. When Neon is newer, fetch its installer with this app's own sign-in (the browser might
// not be signed in); Electron asks where to save it. Running the new installer keeps the pairing.
function downloadUpdate() {
  if (!config.url) return;
  createShellWindow();
  if (shellWin) shellWin.webContents.downloadURL(config.url + '/downloads/neon-pc-setup.exe');
}

// ---- windows onto Neon: only Neon's own origin (and any extraOrigins) load inside; every other link opens in the browser ----
const WEB_PREFS = { partition: 'persist:neon', contextIsolation: true, nodeIntegration: false, sandbox: true };
// A sign-in page Neon redirected to loads without passing here (Electron does not fence server redirects), but its next step is a page
// navigation. When that goes to Neon's sign-in server (looked up at start, or the very page now on screen), ask instead of opening a browser.
function fence(win) {
  win.webContents.on('will-navigate', (e, url) => {
    if (allowed(config.allowedOrigins, url)) return;
    e.preventDefault();
    let to = null, here = null;
    try { to = new URL(url).origin; } catch {}
    try { here = new URL(win.webContents.getURL()).origin; } catch {}
    if (to && url.startsWith('https:') && (to === signInGuess || to === here)) askSignIn(win, url, to);
    else shell.openExternal(url);
  });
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
  let bundleReady = true;
  try { installBundledNode(); } catch (error) { bundleReady = false; log(String(error.message || error)); }
  if (bundleReady) retireLegacyInstall();
  if (app.isPackaged && process.platform === 'win32' && config.paired && !app.getLoginItemSettings().openAtLogin)
    app.setLoginItemSettings({ openAtLogin: true });
  try { iconOn = nativeImage.createFromPath(path.join(__dirname, 'icon.png')); } catch { iconOn = nativeImage.createEmpty(); }
  iconOff = dimmed(iconOn);
  tray = new Tray(iconOff);
  tray.on('click', createChatWindow);
  refreshTray();
  log(`started; Neon ${config.url ?? '(not paired)'}; node ${config.node === false ? 'off' : AGENT}`);
  if (!config.paired && app.isPackaged) showPairing();
  if (config.url) findSignIn(config.url, fetch).then((o) => { signInGuess = o; if (o) log('Neon signs people in at ' + o + (config.allowedOrigins.includes(o) ? ' (allowed)' : ' (asked on first use)')); }).catch(() => {});
  if (!bundleReady) setLink('missing', 'installer is missing the PC node');
  else if (config.node !== false) endStrayAgents(startNode);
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
