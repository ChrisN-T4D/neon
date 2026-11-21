#!/bin/sh
# Installs the Neon node on a Linux machine as a systemd USER service. Run once on that machine, as that user:
#   sh install-linux.sh <Neon address> <pairing code>     (the code from Settings > Devices; leave both out to reinstall or update)
# What it does (and nothing else):
#   1. pairs this machine (first time) and keeps its token in ~/.neon-node/config.json (mode 600); the agent itself in ~/neon-node/
#   2. installs ~/.config/systemd/user/neon-node.service (restarts on failure) and starts it
# The user's services keep running after logout only if lingering is on (check: loginctl show-user $USER -p Linger).
# Undo:  systemctl --user disable --now neon-node; rm -rf ~/.config/systemd/user/neon-node.service ~/neon-node ~/.neon-node
set -e
HERE=$(cd "$(dirname "$0")" && pwd); DEST="$HOME/neon-node"
NODE=$(command -v node) || { echo "node is not installed (Node 20 or newer)"; exit 1; }
if [ ! -f "$HOME/.neon-node/config.json" ]; then
  [ $# -ge 2 ] || { echo "not paired yet: sh install-linux.sh <Neon address> <pairing code>"; exit 1; }
  "$NODE" "$HERE/agent.mjs" pair "$1" "$2"
fi
chmod 700 "$HOME/.neon-node"; chmod 600 "$HOME/.neon-node/config.json"
mkdir -p "$DEST" "$HOME/.config/systemd/user"
[ "$HERE" = "$DEST" ] || { rm -rf "$DEST/lib" "$DEST/ops"; cp -r "$HERE/agent.mjs" "$HERE/lib" "$HERE/ops" "$HERE/sandbox-iso.sh" "$DEST/"; }
cat > "$HOME/.config/systemd/user/neon-node.service" <<EOF
[Unit]
Description=Neon node (dials out to Neon)
After=network-online.target

[Service]
ExecStart=$NODE $DEST/agent.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now neon-node
sleep 3
systemctl --user is-active neon-node && echo "installed: neon-node is running (journalctl --user -u neon-node -n 20)"
