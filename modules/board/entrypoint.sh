#!/bin/bash
# Starts the three parts of the Job Board and stops the container if any of them dies (compose restarts it):
#   the board server (127.0.0.1:8080, SQLite in ~/.agentboard), the web client (vite preview on :8081, proxies /api and /ws to the server),
#   and the MCP bridge Neon uses (board_mcp.py on :8952, its own bearer token; the board API key never leaves this container).
set -euo pipefail
umask 077
B=/opt/board
mkdir -p "$HOME/.agentboard/data/uploads" "$HOME/workspace/board-projects"
sh /usr/local/bin/neon-link-instructions # the board's agents read the same instructions as Neon's
API_KEY=$(cat /run/secrets/board/api_key)
printf 'API_KEY=%s\n' "$API_KEY" > "$HOME/.agentboard/key.env"
printf '{ "cloneRoot": "%s" }\n' "$HOME/workspace/board-projects" > "$HOME/.agentboard/config.json"
# Card agents on OpenCode use the local model (the local-model add-on) as provider `local`, unless you wrote your own opencode.json here.
OC="$HOME/.config/opencode/opencode.json"
if [ -n "${NEON_LOCAL_MODEL_URL:-}" ] && [ -n "${NEON_LOCAL_MODEL:-}" ] && { [ ! -f "$OC" ] || [ -f "$OC.neon-managed" ]; }; then
  mkdir -p "$(dirname "$OC")"
  printf '{ "$schema": "https://opencode.ai/config.json", "model": "local/%s", "provider": { "local": { "npm": "@ai-sdk/openai-compatible", "name": "Local model", "options": { "baseURL": "%s" }, "models": { "%s": { "name": "%s" } } } } }\n' \
    "$NEON_LOCAL_MODEL" "$NEON_LOCAL_MODEL_URL" "$NEON_LOCAL_MODEL" "$NEON_LOCAL_MODEL" > "$OC"; : > "$OC.neon-managed"
fi
# The client reads its key and Neon's address from here at load time (the page itself is behind Authelia).
umask 022
printf 'window.__BOARD__ = { apiKey: %s, neonUrl: %s };\n' "\"$API_KEY\"" "\"${NEON_PUBLIC_URL:-https://neon.localhost}\"" > "$B/packages/client/dist/board-config.js"
umask 077
export AGENTBOARD_HOME="$HOME/.agentboard" API_KEY PORT=8080 HOST=127.0.0.1 DB_PATH="$HOME/.agentboard/data/agentboard.db" \
  ALLOWED_ORIGINS="${BOARD_PUBLIC_URL:-https://board.localhost}" ALLOWED_HOSTS="${BOARD_HOST:-board.localhost},127.0.0.1,localhost" \
  ALLOWED_REPO_ROOTS="$HOME/workspace" BOARD_NOTIFY_URL="${BOARD_NOTIFY_URL:-http://neon:8791/hooks/board}" \
  BOARD_NOTIFY_TOKEN="$(cat /run/secrets/board/notify_token 2>/dev/null || true)" BOARD_PUBLIC_URL="${BOARD_PUBLIC_URL:-https://board.localhost}"
cd "$B/packages/server" && node dist/index.js &
cd "$B/packages/client" && API_URL=http://127.0.0.1:8080 VITE_ALLOWED_HOSTS="${BOARD_HOST:-board.localhost}" HOST=0.0.0.0 npx vite preview --host 0.0.0.0 --port 8081 --strictPort &
BOARD_URL=http://127.0.0.1:8080 BOARD_KEY_FILE="$HOME/.agentboard/key.env" BOARD_MCP_TOKEN_FILE=/run/secrets/board/mcp_token BOARD_MCP_HOST=0.0.0.0 BOARD_MCP_PORT=8952 python3 "$B/board_mcp.py" &
wait -n
echo "board: a part stopped; exiting so the container restarts" >&2
exit 1
