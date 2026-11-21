# Neon in Docker: plan (round 2)

Asked: turn Docker's protections back on (default seccomp, AppArmor and /proc masking for every container), make the Job Board a
built-in part of Neon, and make the other workbenches modules: Writing, Grading (separate), Money Matters.

## Phase 1: isolation by containers, not namespaces
No container gets seccomp/apparmor/systempaths "unconfined". The sandbox the shell used to build with `unshare` is replaced by
separate containers, each holding only what it needs. One image (`neon:local`), a different command per service.

| service | holds | network | role |
|---|---|---|---|
| neon | config, tokens, chat history, Claude sign-in | default | server, gateway, Claude Code (no tools of its own) |
| engines | Codex and OpenCode sign-ins only | default | runs Codex/OpenCode on request (engine agent, token) |
| workspace | the user's files (./workspace) | default | THE device: run_command, files, terminal (node agent dials neon) |
| sandbox | a scratch volume | internal only (reaches neon, nothing else) | sandbox_run without network |
| sandbox-net | the same scratch volume | default | sandbox_run after an approved network card |
| browser | nothing | default | headless Chromium server; neon connects and guards every request |

- Node agent (`app/node/agent.mjs`, from the original node agent): workspace and the two sandboxes dial out to `http://neon:8791/node/*`
  with tokens made by `./neon setup`; the hub (`app/nodes/hub.mjs`) is restored. Sandbox nodes run commands directly (the container is the sandbox).
- Engine agent (`app/engines/agent.mjs`): `POST /spawn` streams a CLI's stdout/stderr; stdin, kill; allowlisted programs and paths.
  `app/runner/remote-spawn.mjs` gives the runners a child-process lookalike, so the runners themselves do not change.
- Terminal: ttyd runs in the workspace container on a UNIX socket in a volume shared with neon.
- Credentials (`run_command` with `credential`): the argv and its env go to the workspace node for that one run (`run_argv`).

## Phase 2: modules
`app/modules/<id>/module.json` (+ code): tab (label, route, frame/proxy), compose services (profile), gateway upstream (MCP),
settings and secrets it needs. The selector (`./neon addons`) lists modules beside the add-ons; `config/neon.json` `modules`.

## Phase 3: Job Board (core, always on)
ai-agent-board pinned commit + the local patches (profile-pointers, open-in-chat, per-card model picker) built into its own image,
the board MCP bridge, and the shell pieces that were removed: card gate, Board notices hook, Board tools and Home sources, Job Board tab.

## Phase 4: Writing module
The workbench server (`src/` of assistant-workbench) and its web UI, with a storage backend: local folder (default, `~/workspace/Documents`)
or Nextcloud WebDAV. Document chats in Neon come back (they were left dormant).

## Phase 5: Grading module
The grading half of the workbench (rubrics, batch, Canvas import, feedback export), behind its own switch; needs the local model.

## Phase 6: Money Matters module
The official MoneyMatter images (AGPL-3.0, pinned), a fresh empty database, sign-in with Authelia (OIDC), framed by Neon; its MCP tools through the gateway (OAuth, ./neon login moneymatters).

## Status (2026-11-20)
All six phases built. Verified on a loopback smoke stack: default Docker protections on every container; sign-in; gateway walls in the
workspace container; sandbox without network; web search; browser in its own container; an OpenCode chat turn through the engines container;
the Job Board behind forward-auth, a card started by the card gate and run by the board's OpenCode, the review notice back in chat; Writing
through /wb/ with a document chat; Grading of a test paper through the streaming engine endpoint; Money Matters up, framed by Neon, its OIDC
discovery and Neon's OAuth client registration working.
Not verified (need real accounts or a browser): Claude and Codex turns, Board cards on Claude/Codex, the Money Matters browser sign-in and
Neon's Money Matters approval, Let's Encrypt, Ollama, Home Assistant, Nextcloud, two-factor enrollment.
