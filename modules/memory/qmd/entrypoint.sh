#!/bin/sh
# Serve search over /vault (and /docs), and keep the index fresh: re-index when memq signals a change (a file in /signal), and every 10 minutes.
set -u
mkdir -p "$HOME"
qmd collection list 2>/dev/null | grep -q '^vault ' || qmd collection add /vault --name vault --mask '**/*.md' || echo "qmd: could not add the vault collection"
# the documents collection: workspace folders Neon copied into /docs (Settings > Schedules > Index documents); empty until you choose some
[ -d /docs ] && { qmd collection list 2>/dev/null | grep -q '^documents ' || qmd collection add /docs --name documents --mask '**/*.md' || echo "qmd: could not add the documents collection"; }
reindex() { qmd update >/dev/null 2>&1; qmd embed >/dev/null 2>&1 || echo "qmd: embedding failed (models download on first use; check the network)"; }
( reindex; n=0
  while :; do sleep 10; n=$((n + 10))
    if [ -e /signal/reindex ] || [ "$n" -ge 600 ]; then rm -f /signal/reindex; n=0; reindex; fi
  done ) &
exec qmd mcp --http --host 0.0.0.0 --port 8995
