#!/bin/sh
# One set of instructions for every CLI (Claude Code, Codex, OpenCode), wherever it runs: each CLI's global instruction file is a link
# to the file Neon writes (Settings > Instructions). A real file found in its place is kept as <name>.bak-<date>, never deleted.
SRC=/run/neon-instructions/AGENTS.md
if [ -d /run/neon-instructions ]; then
  for T in "$HOME/.claude/CLAUDE.md" "$HOME/.codex/AGENTS.md" "$HOME/.config/opencode/AGENTS.md"; do
    mkdir -p "$(dirname "$T")"
    [ "$(readlink "$T" 2>/dev/null)" = "$SRC" ] && continue
    if [ -e "$T" ] || [ -L "$T" ]; then mv "$T" "$T.bak-$(date +%Y%m%d-%H%M%S)"; fi
    ln -s "$SRC" "$T"
  done
fi

# Built-in skills (the coding-practices pack, ...) in each CLI's own skills folder, so they also reach the Job Board's agents, which run the CLIs
# directly. Claude Code and OpenCode read ~/.claude/skills, Codex reads ~/.codex/skills. A skill folder you made yourself with the same name wins:
# only a missing entry or one of our own links is (re)placed.
SKILLS="${NEON_SKILLS_DIR:-/opt/neon/app/skills}"
[ -d "$SKILLS" ] || exit 0
for D in "$HOME/.claude/skills" "$HOME/.codex/skills"; do
  mkdir -p "$D"
  for S in "$SKILLS"/*/; do
    N="$(basename "$S")"; T="$D/$N"
    if [ -L "$T" ]; then case "$(readlink "$T")" in "$SKILLS"/*) ;; *) continue ;; esac
    elif [ -e "$T" ]; then continue; fi
    ln -sfn "${S%/}" "$T"
  done
done
