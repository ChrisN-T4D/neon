# Neon for Windows (the tray app)

One app on the PC. A tray icon gives quick chat (Ctrl+Alt+N), a quick note (Ctrl+Alt+J) and the full Neon window, and the app also
runs the Neon node (`../node/agent.mjs`, the PC link) as its child, with Electron's own Node, starting it again whenever it stops
(2 s, doubling to a minute; back to 2 s after a run of five minutes). The icon is grey while the link is not connected; its menu
shows the link's state, restarts it, and opens its log. Quitting the app stops the link.

## Install
Download `neon-pc-setup.exe` from Neon **Settings > Devices** and run it. The packaged Electron app carries the node, copies it to
`%USERPROFILE%\neon-node`, then asks for Neon's address and the one-time code from **Pair a device**. It saves the pairing in
`%USERPROFILE%\.neon-node\config.json` and starts at Windows sign-in. A later installer updates the app and bundled node without
re-pairing. On a PC with the older PowerShell install, the packaged app removes the old `NeonTray` or `NeonNode` startup task and stops
the old tray so only one node connects. To build the installer on Windows, run `npm ci` and `npm run dist:win` in this folder, then put
`dist/neon-pc-setup.exe` in the Neon server's `downloads/` folder. The installer is not committed to Git.

The older source-based installer is `../node/install-windows.ps1`. It requires Node.js on the PC and the `node` and `tray` folders
beside each other; `-NodeOnly` installs the hidden node without the tray.

## Config
Neon's address comes from the pairing (`%USERPROFILE%\.neon-node\config.json`); the app never copies the device token. An optional
`tray.json` beside it can set `hotkey`, `noteHotkey`, `"node": false` (windows only, no link), `nodeDir`, `url`, and `extraOrigins`
(another origin allowed inside the windows, such as a sign-in page). The windows load only those exact origins; any other link opens
in the browser. The sign-in server (Authelia) is never built in: pairing asks Neon where it signs people in (its `/auth/login` redirect,
read, not followed), shows it in the pairing window to keep or correct, and adds it to `extraOrigins`. An already paired PC looks it up at
start and asks (Use it / Open in browser) the first time a sign-in page tries to continue in the window.

## Files
- `main.js`: the tray, the windows, and running the node.
- `link.js`: the parts a test checks without Electron (config, the node's log lines, backoff, origins); `app/test/tray-link.test.mjs`.
- Logs: `%USERPROFILE%\.neon-node\agent.log` (the node, plus `[tray]` lines for starts and exits) and `tray.log`.
