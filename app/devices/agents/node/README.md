# Neon node

A small program (Node 20+, no dependencies) that runs on a device, **dials out** to Neon, and does what Neon asks inside the device's own
rules. Neon holds no credentials for the device; the device keeps its own token, and Neon only its hash.

One program, three modes:

| Mode | Where | What it offers |
|---|---|---|
| `paired` | your PC or a Linux machine | commands, files (a backup before every write, so it can be undone), a sandbox (Linux namespaces, or WSL2 on Windows), and on Windows desktop control (with a red border and a stop key while it acts) and presence (how long since you touched it, and the name of the app in front) |
| `device` | Neon's workspace container | commands, files, credential runs |
| `sandbox` | Neon's sandbox containers | throwaway workspaces only |

## Pair a PC or a Linux machine
1. In Neon: **Settings > Devices > Pair a device**. Give it a name, pick its platform, and make a code (valid 10 minutes, works once).
2. On Windows, download `neon-pc-setup.exe` from **Settings > Devices** and run it. Enter Neon's address and the code in the app's pairing window. The installer includes the Electron tray and node; Git and Node.js are not needed on the PC. A newer installer updates an already paired PC without a new code.
3. On Linux, copy this `node/` folder to the machine (Node 20 or newer is needed), then run the command Settings shows: `sh install-linux.sh https://<Neon's address> <code>`. It installs a systemd user service; turn on lingering to keep it running after logout. For an update, copy the new folder and rerun the installer without the address and code.
4. The device shows as online in **Settings > Devices**. To remove it, use **Remove** there; its token stops working at once.

If this Neon has no Windows installer download yet, clone the repository on the PC (or copy the whole `agents/` folder), then paste the PowerShell command shown by Settings > Devices from `app/devices/agents/node` so `../tray` is beside it. Add `-NodeOnly` to that command for the hidden node without the tray.

## The device's own wall
Whatever Neon asks, the node refuses protected paths (ssh and GPG keys, `.env` files, token and credential files, browser password stores,
its own `.neon-node` folder) and redacts secrets from what it returns. Desktop control never touches password managers, authenticators or
system security, and acts only while the guard (border and stop key) is up.

## Files
- `agent.mjs`: config, pairing, the operations per mode, the connection to Neon.
- `lib/base.mjs`: the protected-path list, redaction, running a program with a hard timeout.
- `ops/`: files, the two sandboxes, desktop control and the guard, presence.
- `sandbox-iso.sh` (must stay identical to `app/core/engines/runners/sandbox-iso.sh`; a test checks it), `neon-guard.ps1`, the installers.

Protocol: `POST /node/pair` (once, with the code), then `POST /node/hello`, `GET /node/stream` (server-sent events: `call {id, op, args}`),
`POST /node/result {id, ok, data|error}`, `POST /node/event` (presence, and `{type: 'models', models: [...]}`).

Model slots: a paired node reports the models it serves every 15 s and at each connect: one entry per model on each local engine
(Ollama, LM Studio, llama.cpp) that is running AND offered in the PC's settings and inside its open hours
(`{id, engine, endpoint, concurrency, running, loaded, vram?}`; `vram` comes from `nvidia-smi` when there is one). Neon turns each
into a slot (`app/core/engines/slots.mjs`); when the node disconnects its slots stay listed as `unknown`. An engine that is not offered is not reported.
