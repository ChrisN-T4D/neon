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
1. In Neon: Settings > Devices > Pair a device. Give it a name, pick its platform, and make a code (valid 10 minutes, works once).
2. Copy this folder to the device (Node 20 or newer must be installed there).
3. In that folder, run the command Settings shows:
   - Windows: paste the complete PowerShell command shown by **Settings > Devices**; it contains this Neon's real address and the one-time code.
     Clone the repository on the PC (or copy the whole `agents` folder) first, and run the command from `app/devices/agents/node` so
     `../tray` is beside it. Neon installs as ONE tray app, task `NeonTray` at logon, which runs the node and starts it again whenever
     it stops; see `../tray/README.md`. Add `-NodeOnly` for the hidden `NeonNode` task alone.
   - Linux: `sh install-linux.sh https://<Neon's address> <code>` (a systemd user service; turn on lingering to keep it running after logout)
4. The device shows as online in Settings > Devices. To update the node later, copy the new folder and run the installer again without
   the address and code. To remove a device, use Remove in Settings: its token stops working at once.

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
