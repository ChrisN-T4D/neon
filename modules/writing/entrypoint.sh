#!/bin/sh
# Writes the workbench's token file (hashes only) from the secret ./neon setup made, then runs the workbench on :8790.
# One identity: ui-<owner>-shell, the credential Neon's /wb/ proxy and document chats use (edits show as the owner).
set -e
umask 077
CONF="$HOME/.config/workbench"; DATA="$HOME/.local/share/workbench"; mkdir -p "$CONF" "$DATA" "$HOME/workspace/Documents"
OWNER="${WB_OWNER:-owner}"; TOKEN=$(cat /run/secrets/writing/token)
HASH=$(printf '%s' "$TOKEN" | sha256sum | cut -d' ' -f1)
printf '{ "ui-%s-shell": { "hash": "%s", "class": "cloud" } }\n' "$OWNER" "$HASH" > "$CONF/agents.json"
export WORKBENCH_CONF="$CONF" WORKBENCH_DATA="$DATA" WORKBENCH_BIND=0.0.0.0 WORKBENCH_PORT=8790 WB_NEON_AGENT="ui-$OWNER-shell" WB_NEON_NETWORK=1 WB_ROOT="$HOME/workspace"
exec node /opt/writing/src/server.mjs
