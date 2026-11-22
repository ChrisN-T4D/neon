# Neon for Windows (the tray app)

One app on the PC. A tray icon gives quick chat (Ctrl+Alt+N), a quick note (Ctrl+Alt+J) and the full Neon window, and the app also
runs the Neon node (`../node/agent.mjs`, the PC link) as its child, with Electron's own Node, starting it again whenever it stops
(2 s, doubling to a minute; back to 2 s after a run of five minutes). The icon is grey while the link is not connected; its menu
shows the link's state, restarts it, and opens its log. Quitting the app stops the link.

## Install
The node's installer sets it up: `install-windows.ps1` in `../node` (see its header). It pairs the PC, puts the node in
`%USERPROFILE%\neon-node`, this app in `%USERPROFILE%\neon-tray` (with `npm install` for Electron), and registers the `NeonTray` task at
logon in place of the old `NeonNode` task. `-NodeOnly` installs the node alone, as before.

## Config
Neon's address comes from the pairing (`%USERPROFILE%\.neon-node\config.json`); the app never copies the device token. An optional
`tray.json` beside it can set `hotkey`, `noteHotkey`, `"node": false` (windows only, no link), `nodeDir`, `url`, and `extraOrigins`
(another origin allowed inside the windows, such as a sign-in page). The windows load only those exact origins; any other link opens
in the browser.

## Files
- `main.js`: the tray, the windows, and running the node.
- `link.js`: the parts a test checks without Electron (config, the node's log lines, backoff, origins); `app/test/tray-link.test.mjs`.
- Logs: `%USERPROFILE%\.neon-node\agent.log` (the node, plus `[tray]` lines for starts and exits) and `tray.log`.
