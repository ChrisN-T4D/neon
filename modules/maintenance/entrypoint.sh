#!/bin/bash
# The maintenance channel: the Omnigent server, and this container as its one host (Claude Code, Codex, OpenCode).
# Sign-in is Authelia's, in front of Traefik (two-factor, the owner only). Omnigent runs in header mode and trusts the
# Remote-Email header Authelia sets; only Traefik shares this container's network, so nobody else can send that header.
# The host connects over loopback and sends the owner's email itself, so its sessions belong to the owner.
set -euo pipefail
: "${MAINT_OWNER_EMAIL:?MAINT_OWNER_EMAIL is not set (re-run ./neon setup)}"
: "${MAINT_PUBLIC_URL:?MAINT_PUBLIC_URL is not set (re-run ./neon setup)}"

mkdir -p ~/.omnigent ~/.claude ~/.codex ~/.config/opencode ~/workspace
[ -s ~/.omnigent/config.yaml ] || printf 'telemetry: false\n' > ~/.omnigent/config.yaml
printf '%s\n' "$MAINT_OWNER_EMAIL" > ~/.omnigent/admins

# Every CLI here reads the maintenance instructions (a real file someone put there is kept as .bak-<date>).
for f in ~/.claude/CLAUDE.md ~/.codex/AGENTS.md ~/.config/opencode/AGENTS.md; do
  if [ -e "$f" ] && [ ! -L "$f" ]; then mv "$f" "$f.bak-$(date +%Y%m%d%H%M%S)"; fi
  ln -sfn /opt/maintenance/AGENTS.md "$f"
done

export OMNIGENT_AUTH_PROVIDER=header OMNIGENT_AUTH_HEADER=Remote-Email OMNIGENT_LOCAL_SINGLE_USER=0 \
       OMNIGENT_ADMIN_LIST_PATH="$HOME/.omnigent/admins" OMNIGENT_WS_ALLOWED_ORIGINS="$MAINT_PUBLIC_URL"
omnigent server --host 0.0.0.0 --port 6767 --no-open &
server=$!
for _ in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:6767/health && break; sleep 2; done

# The host: reconnects on its own; restarted here if it exits. It never needs a sign-in (see above).
( export OMNIGENT_DATABRICKS_EXTRA_HEADERS="$(jq -cn --arg e "$MAINT_OWNER_EMAIL" '{"Remote-Email": $e}')"
  while kill -0 "$server" 2>/dev/null; do
    omnigent host --server http://127.0.0.1:6767 --no-open --non-interactive || true
    sleep 5
  done ) &

wait "$server" # the server is the container: when it stops, Docker restarts the whole thing
