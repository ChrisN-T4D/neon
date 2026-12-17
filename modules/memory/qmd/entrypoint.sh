#!/bin/sh
# Serve search over /vault (reviewed notes), its _filed folders (notes filed without review), /vault/_chat-archive (chat logs), and /docs,
# and keep the index fresh: re-index when memq signals a change (a file in /signal), and every 10 minutes.
set -u
mkdir -p "$HOME/.config/qmd"

# Ensure vault ignores _chat-archive/** and **/_filed/**, filed and chat index them apart, and chat is searched only when
# asked for, on both fresh and existing index.yml,
# while preserving documents, models, sessions, sessions-local (and their includeByDefault settings).
sync_collections() {
  node -e '
    const fs = require("fs");
    const path = require("path");
    const YAML = require("/usr/local/lib/node_modules/@tobilu/qmd/node_modules/yaml");
    const cfgPath = path.join(process.env.HOME, ".config", "qmd", "index.yml");
    let raw = "";
    try { raw = fs.readFileSync(cfgPath, "utf8"); } catch {}
    const doc = (raw.trim() ? YAML.parse(raw) : {}) || {};
    if (!doc.collections || typeof doc.collections !== "object") doc.collections = {};

    const vault = doc.collections.vault && typeof doc.collections.vault === "object"
      ? doc.collections.vault
      : { path: "/vault", pattern: "**/*.md" };
    vault.path = vault.path || "/vault";
    vault.pattern = vault.pattern || "**/*.md";
    const ignores = Array.isArray(vault.ignore) ? vault.ignore.slice() : [];
    for (const skip of ["_chat-archive/**", "**/_filed/**"]) if (!ignores.includes(skip)) ignores.push(skip);
    vault.ignore = ignores;
    doc.collections.vault = vault;

    if (!doc.collections.filed) doc.collections.filed = { path: "/vault", pattern: "**/_filed/**/*.md" };
    if (fs.existsSync("/vault/_chat-archive") && !doc.collections.chat) {
      doc.collections.chat = { path: "/vault/_chat-archive", pattern: "**/*.md" };
    }
    if (doc.collections.chat && doc.collections.chat.includeByDefault === undefined) doc.collections.chat.includeByDefault = false;
    if (fs.existsSync("/docs") && !doc.collections.documents) {
      doc.collections.documents = { path: "/docs", pattern: "**/*.md" };
    }

    const next = YAML.stringify(doc);
    if (next !== raw) {
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      const tmp = cfgPath + ".tmp";
      fs.writeFileSync(tmp, next, "utf8");
      fs.renameSync(tmp, cfgPath);
    }
  ' || echo "qmd: could not update index.yml collections"
}

sync_collections
reindex() { sync_collections; qmd update >/dev/null 2>&1; qmd embed >/dev/null 2>&1 || echo "qmd: embedding failed (models download on first use; check the network)"; }
( reindex; n=0
  while :; do sleep 10; n=$((n + 10))
    if [ -e /signal/reindex ] || [ "$n" -ge 600 ]; then rm -f /signal/reindex; n=0; reindex; fi
  done ) &
exec qmd mcp --http --host 0.0.0.0 --port 8995
