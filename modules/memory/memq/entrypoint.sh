#!/bin/sh
# A new vault is an empty git repository with the folders memq uses. An existing one (yours) is left exactly as it is.
set -eu
cd /vault
if [ ! -d .git ]; then
  git init -q -b main
  mkdir -p _global _profiles .inbox .rejected .archive _chat-archive
  printf '# Memory vault\n\nNotes Neon and its assistants keep, one fact per file. Proposals wait in .inbox until you approve them.\n' > README.md
  git add README.md && git -c user.name="Neon memory" -c user.email=memory@neon.invalid commit -q -m "memory vault: start"
fi
git config user.name >/dev/null 2>&1 || git config user.name "Neon memory"
git config user.email >/dev/null 2>&1 || git config user.email memory@neon.invalid
exec python /app/memq_mcp.py
