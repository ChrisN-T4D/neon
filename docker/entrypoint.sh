#!/bin/sh
# One image, several roles (NEON_ROLE). Every role runs as the unprivileged user `neon` under Docker's default seccomp, AppArmor and /proc masking.
#   server     Neon itself: config, tokens, chat history, the gateway, Claude Code
#   engines    Codex and OpenCode, started per chat turn by the engine agent; holds only their sign-ins
#   workspace  the device: your files, run_command, the terminal (ttyd + tmux); holds none of Neon's secrets
#   sandbox    a scratch container for sandbox_run (no network for `sandbox`, network for `sandbox-net`)
#   browser    a headless Chromium Neon drives; holds nothing
#   ocr        reads scanned PDFs and pictures (Poppler + Tesseract); holds nothing but the token it shares with Neon
set -e
umask 077
APP=/opt/neon/app
case "${NEON_ROLE:-server}" in
  server)
    mkdir -p "$NEON_CONFIG" "$NEON_DATA" "$HOME/.claude"
    chmod 700 "$NEON_CONFIG" "$NEON_DATA"
    # neon.json is written by ./neon setup on the host and mounted read-only; copy it in so the config folder stays the one place Neon reads.
    if [ -f /run/neon/neon.json ]; then cp /run/neon/neon.json "$NEON_CONFIG/neon.json"; chmod 600 "$NEON_CONFIG/neon.json"; fi
    if [ -f /run/neon/modules.json ]; then cp /run/neon/modules.json "$NEON_CONFIG/modules.json"; chmod 600 "$NEON_CONFIG/modules.json"; fi
    sh /usr/local/bin/neon-link-instructions
    exec node "$APP/bin/serve.mjs" ;;
  engines)
    mkdir -p "$HOME/.codex" "$HOME/.config/opencode" "$HOME/.local/share/opencode" "$HOME/.qwen" "$HOME/.gemini/config"
    # agy (Antigravity) keeps its sign-in in the Secret Service over D-Bus, and a container has neither: start a private session bus at a FIXED
    # address (so `./neon login agy`, a docker exec, finds it too) and gnome-keyring, unlocked with a random password kept in this volume.
    # The sign-in is therefore as safe as Codex's auth.json next to it: owner-only files in the engines home, which holds nothing else.
    if command -v dbus-daemon >/dev/null 2>&1 && command -v gnome-keyring-daemon >/dev/null 2>&1; then
      export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/neon-dbus/bus XDG_RUNTIME_DIR=/tmp/neon-dbus
      mkdir -p -m 700 /tmp/neon-dbus && rm -f /tmp/neon-dbus/bus
      dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --fork --nopidfile >/dev/null
      kp="$HOME/.config/neon-keyring/pass"
      if [ ! -s "$kp" ]; then mkdir -p -m 700 "$HOME/.config/neon-keyring"; (umask 077; head -c 24 /dev/urandom | base64 > "$kp"); fi
      gnome-keyring-daemon --replace --unlock --components=secrets --daemonize < "$kp" >/dev/null 2>&1 || echo "engines: the keyring did not start, so agy cannot keep a sign-in" >&2
    fi
    sh /usr/local/bin/neon-link-instructions
    exec node "$APP/core/engines/agent.mjs" ;;
  workspace)
    mkdir -p "$HOME/workspace" "$HOME/.neon-node"
    sh /usr/local/bin/neon-link-instructions
    if [ -n "$NEON_TERM_SOCKET" ]; then
      # The Coding tab's terminal: ttyd on a UNIX socket in a volume only Neon shares; tmux keeps the session when the tab closes.
      ( while :; do rm -f "$NEON_TERM_SOCKET"
          ttyd -W -i "$NEON_TERM_SOCKET" -t fontSize=14 -t cursorBlink=true -t 'theme={"background":"#0b0f14"}' -w "$HOME/workspace" tmux new-session -A -s coding || true
          sleep 2; done ) &
    fi
    NEON_NODE_MODE=device exec node "$APP/devices/agents/node/agent.mjs" ;;
  sandbox)
    mkdir -p "${NEON_SANDBOX_DIR:-/sandbox}"
    NEON_NODE_MODE=sandbox exec node "$APP/devices/agents/node/agent.mjs" ;;
  browser)
    exec node "$APP/core/browser/server.mjs" ;;
  ocr)
    exec node "$APP/bin/ocr-server.mjs" ;;
  *)
    exec "$@" ;;
esac
