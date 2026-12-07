# Neon 1.0 (Lean Host-Native Core)

Host-native personal AI workbench and project orchestrator running on Node.js 20+ (zero external npm dependencies).

## Quick Start (New Machine)

```bash
cd v1
node bin/neon1.mjs setup --owner "YourName" --local-url "http://127.0.0.1:11434/v1" --local-model "qwen3:8b"
node bin/neon1.mjs start
```

Open **`http://localhost:8900`** (or your LAN / Tailscale IP on port `8900`).

### Run persistently with systemd (Linux)
```bash
cp systemd/neon1.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now neon1
```

## CLI Commands
- `node bin/neon1.mjs setup [--owner Name] [--local-url URL] [--local-model MODEL]`
- `node bin/neon1.mjs start [--port 8900] [--host 0.0.0.0]`
- `node bin/neon1.mjs status`
- `node bin/smoke.mjs`
- `node bin/neon1.mjs engines scan [--register]`
- `node bin/neon1.mjs engines add <id> [--bin <path>] [--driver claude|agy|opencode|generic] [--tier frontier|local] [--model <m>]`
- `node bin/neon1.mjs projects list`
- `node bin/neon1.mjs projects add <id> <canonical-repo-path> [--name <n>] [--preview <url>] [--mcps pc_node,cadquery]`

## Architecture Highlights
- **Pluggable CLI Engines:** Auto-detects installed CLIs (`claude`, `agy`, `opencode`, `codex`, `gemini`, `qwen`, etc.) + any OpenAI-compatible local model server.
- **Local-First 2-Tier Auto-Routing:** Mechanical/grunt tasks, voice, schedules, and private mode route to your local model first; Frontier handles deep work with quota failover and a `local_worker` MCP tool.
- **Plan-First Alignment, Few Approval Cards:** Chat & Projects default to *Plan First*; once approved, CLIs execute in native auto mode. Voice (`/phone/ask`) runs in *Direct Action* mode. The only taps are the ops broker's, for production-changing actions (below).
- **Page-Scoped + Per-Project MCP Loading:** Tools load strictly by active tab + per-project checkboxes (`config/pages.json`, `config/projects.json`, `config/mcps.json`).
- **Token Vault:** Secrets are stored `0600` in `data/tokens/` (gitignored) and never returned in UI responses.
- **Ops broker (`/mcp/ops`):** sessions use saved tokens without ever holding them. `config/credentials.json` (pointers only, mode 600; copy `credentials.example.json`) lists each credential, the projects that may use it and the exact commands it allows. Tools: `list_credentials`, `run_command` (one allow-listed command; the broker injects the secret and blanks it from the output) and `railway_api` (GraphQL; anything that can return a secret is refused). Reads run directly; changes on a `confirm` credential (e.g. `railway up`, `git push`, the live database) wait for one Approve tap in the web UI, bound to that exact action and single use. A `tunnel` credential opens a temporary Railway TCP proxy for one command and closes it. Every run is audited in `data/ops/audit.jsonl`. Sessions run as the same OS user, so this guards against accidents and leaks into transcripts; it is not a hard sandbox.
- **Canonical Projects + Branch-Only Jobs + Mobile Terminal:** Each project lives in one canonical repo with `neon/<slug>` branch jobs (Diff / Merge / Discard) and its own persistent mobile-first `tmux`+`ttyd` terminal (`/term/<projectId>/`).
