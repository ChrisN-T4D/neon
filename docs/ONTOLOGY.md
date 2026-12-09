# Neon ontology

This is the canonical entity model for Neon 1.0. It defines what Neon owns across its
five layers, how those entities relate, what boundaries must hold across every engine
and interface, and where the current implementation still diverges.

## One assistant, five layers

| Layer | Owned objects | Core boundary |
| --- | --- | --- |
| **1. Identity and policy** | Principal, soul, data locality, tokens, approvals, autonomy policy | Persona, privacy, and action authority apply consistently across every engine, job, and interface. |
| **2. World** | Projects, documents, paired devices, ops credentials, external services, lab telemetry | Neon keeps stable IDs, policies, and access paths; the host or external system owns live state. |
| **3. Memory** | Transcripts, segment briefs, attachments, curated vault (`memq`), search index (`qmd`), ops audit | Ephemeral artifacts expire; approved knowledge persists; transcripts remain searchable; privacy walls hold. |
| **4. Work** | Topic categories, conversations, segments, turns, runs, engine threads, plans, checklists, branch jobs, schedules, watches, terminals | A conversation holds durable history; a segment bounds one model context; a run or job does work. |
| **5. Interfaces and execution** | Pages, phone/voice gateway, engines, router, MCP servers and relay | A page is a view and tool context, not a conversation identity. Engines and tools are orthogonal plumbing. |

---

## Layer 1: Identity and policy

- **Principal (Owner / Signed-in User):** The human acting on Neon (`cfg.neon.owner`,
  authenticated at the edge by OIDC `shell_session` in `v1/src/auth/oidc.mjs`, or by
  bearer token on the phone gateway). Every user-scoped resource (document sessions,
  attachments, approvals) should bind to the authenticated principal.
- **Soul:** Neon's persona and operating ethos (`v1/data/soul.md`, managed by
  `SoulHomeStore`). Applies to every assistant surface, including branch jobs and local
  workers, not only interactive chats.
- **Data locality (Privacy boundary):** Controls whether content may leave the local
  machine. Nothing is permanently hard-locked to local-only right now (`money` defaults
  to `auto`; Writing and `project.localOnly` provide defaults the owner can override),
  but whenever locality is active, the privacy wall holds strictly across four levels:
  - *Conversation default/toggle:* `state.localOnly` on a Conversation (initialized from
    page/project defaults, toggleable by the owner).
  - *Turn taint:* `private: true` on an event in `events.jsonl` (set when a turn runs
    under `localOnly`, explicitly targets a local engine for privacy, or carries a held
    attachment).
  - *Brief taint:* `seg.brief.private = true` whenever any turn in the closed segment
    was private.
  - *Attachment taint:* `student: true` (or undecided) on an uploaded attachment.
- **Token:** A named secret stored at `v1/data/tokens/<name>.tok` (`TokenStore`, mode
  `0600`). Tokens are referenced by name from MCP specs, Ops Broker credentials,
  schedules, or `project.env`.
- **Action authority:** Three distinct control planes — never conflated:
  1. *Ops Approval (`ApprovalStore`):* Single-use, hash-bound human confirmation for
     `act`-tier brokered commands and API mutations, answerable from Web or Phone.
  2. *Engine Autonomy (`engine.autoApprove`, `nativeTools`):* Whether a CLI engine may
     auto-accept its own local tool prompts and whether it gets host filesystem/shell
     tools (intended for Projects only).
  3. *Session Mode (`plan_first` | `direct_action`):* Conversational posture guiding
     whether Neon proposes a plan before acting.

---

## Layer 2: World

Neon does not duplicate external state; it holds stable IDs, access policies, and live
adapters.

- **Project:** A durable area of work (`v1/config/projects.json`, slug ID) with a
  canonical host directory, policy (`localOnly`), enabled MCPs, env token bindings, and
  optional dev `previewUrl`. Anchor for its own conversation, plan, checklist, branch
  jobs, terminal, and credential allowlists.
- **Document:** A specific file in the Writing Workbench. Identified by the pair
  `(principal, exact normalized document path)` and mapped to an opaque hashed session
  ID (`doc-<24hex>`) so document titles and paths never appear in filenames, session
  directories, or logs. Defaults to `localOnly: true` (owner-overridable).
- **Paired Device (Node):** A remote machine paired with Neon (`v1/data/nodes.json`,
  sanitized slug ID) connected over SSE with a per-node bearer token (`NodeHub`).
  Exposes bounded host/CAD tools (`/mcp/devices`) and can execute device-targeted Ops
  Broker credentials.
- **Ops Credential / Target:** A brokered secret and command/API allowlist
  (`v1/config/credentials.json`, mode `0600`, slug ID). Declares secret sources
  (`store:`, `file:`, `envfile:`, `railway:`), command tiers (`read` | `act`), project
  allowlists (`projects`), optional `device` target, and optional ephemeral Railway TCP
  tunnel (`v1/data/ops/tunnels.json`). Secrets are scrubbed from outputs before returning
  to engines.
- **External Service / Proxy Target:** Sidecar or external services Neon integrates
  with: Writing Workbench (`/wb/`), Grader, Money Matters, Home Assistant, Lab Registry,
  local LLM endpoint, `memq`, `qmd`, `phone-gateway`, and per-project dev previews
  (`/preview/<projectId>/`).
- **Lab Telemetry & Quotas:** Unpersisted, live read-only snapshots of host resources,
  GPU stats, service health (`v1/src/lab/status.mjs`), and CLI usage quotas
  (`v1/src/lab/quotas.mjs`).

---

## Layer 3: Memory

| Object | Store & lifecycle | Scope & privacy boundary |
| --- | --- | --- |
| **Event Log (Transcript)** | `v1/data/sessions/<scope>/events.jsonl`, append-only, durable | Bound 1:1 to a Conversation. Private turns carry `private: true` and are excluded from cloud catch-up and cloud history reads. |
| **Segment Brief** | `state.json` (`seg.brief`), expires after 30 days | Scoped strictly to its Conversation. Never crosses conversations; hidden from cloud engines if `brief.private` is true. |
| **Attachment** | `v1/data/uploads/<scope>/<id>`, expires after 14 days | Bound to one Conversation and one Principal. If `student` is not explicitly cleared, cloud engines are blocked (HTTP 409). |
| **Curated Vault (`memq`)** | External git-backed service, durable after owner approval | Proposals carry `kind` (`fact`, `rule`, `procedure`, `pointer`, `decision`, `constraint`) and `scope` (`global`, `profile:<id>`, `project:<id>`). Private/local-only content must not enter the shared cloud-searchable vault. |
| **Chat Archives (`_chat-archive/`)** | Per-segment Markdown pushed to `memq` by `archive-chats` | Eligible non-private conversations only. Must not exclude non-private turns solely because they auto-routed to a local engine. |
| **Search Index (`qmd`)** | External read-only semantic/keyword MCP (`memory_read`) over vault + archives | Shared read-only search across approved knowledge and non-private archives. Remains available (read-only) during `localOnly` turns; `memory_write` is stripped while `localOnly` is active. |
| **Continuity Injection** | Request-aware memory summary (`v1/src/sessions/continuity.mjs`) assembled on fresh segments | Holds continuity *across* conversations: queries read-only `qmd` with the incoming request, distills 2–4 relevant bullets via the local model (degrading cleanly on timeout or `NONE`), and skips Document chats. |
| **Ops Audit Log** | `v1/data/ops/audit.jsonl`, append-only (`0600`) | Records every brokered op with timestamp, scope, project, credential, tier, approval ID, and outcome. |

---

## Layer 4: Work

### Conversational hierarchy

- **Topic category:** A user-facing folder for organizing Chat conversations (for
  example, `General`, `Home`, `Research`; ID `general` or `cat-<uuid>` in
  `v1/data/chat-topics.json`). Pure metadata — it is not a Project and grants no tools,
  paths, or access.
- **Conversation:** One durable event history with one privacy boundary, one durable
  `kind` (`chat` | `voice` | `money` | `project` | `document`), and one stable
  registry-backed ID. Each conversation appears as one continuous stream; segment
  rollovers and archiving happen automatically behind the scenes with no manual
  archiving chore:
  - `main` (`kind: 'chat'`) — the legacy General Chat conversation (`Original chat`).
  - `chat-<uuid>` (`kind: 'chat'`) — a Chat conversation belonging to one Topic category.
  - `voice` (`kind: 'voice'`) — dedicated Phone/Voice conversation, separate from
    desktop Chat turns and viewable from the web UI.
  - `money` (`kind: 'money'`) — dedicated Money Matters conversation (defaults to `auto`).
  - `proj-<projectId>` (`kind: 'project'`) — a Project's dedicated conversation.
  - `doc-<24hex>` (`kind: 'document'`) — a Writing Document's dedicated, user-bound
    conversation.
- **Segment:** A bounded model context inside one Conversation (`seg-<ts>` in
  `state.json`). Rolls over automatically on 2h idle, 40 turns, or engine context cap
  (and manually via `/new`). A rollover carries a brief forward inside the same
  Conversation, archives/distills eligible closed segments in the background, and never
  copies raw transcripts across conversations.
- **Turn & Active Run:** One user message and its assistant response inside a Segment.
  A Conversation has at most one active run at a time, supporting mid-turn `steer` or
  `queue` (and crash recovery via `state.interrupted`).
- **Engine Thread:** An engine-specific resume handle (`seg.threads[engineId]`) inside
  one Segment, allowing multiple engines to participate in the same Segment with bounded
  catch-up of unseen turns.

### Project & background work

- **Project Plan:** Structured work spec (`v1/data/plans/<projectId>.json`,
  `plan-<ts>-<rand>`) with lifecycle `draft -> approved -> building -> done`, ordered
  steps, open questions, and archive history.
- **Project Checklist:** Lightweight persistent task list (`v1/data/checklists/<projectId>.json`,
  `chk-*`) injected into project prompts.
- **Branch Job:** An autonomous coding run (`v1/data/jobs/<projectId>.json`, `job-<ts>`)
  on a `neon/<slug>` git branch (or in-place). At most one running job per Project;
  lifecycle summaries post into `proj-<projectId>`.
- **Schedule & Watch:** Recurring automation (`v1/data/schedules.json`):
  - *Watches (`w-*`):* `http`, `tcp`, or `device` liveness probes with miss counting and
    phone alerting.
  - *Schedules (`sch-*`):* `prompt`, `ask`, `brief` (Morning Brief), or housekeeping
    (`archive-chats`, `distill-sessions`, `index-vault`, `memory-review`, `health`).
- **Terminal:** A persistent host `tmux` session (`neon1-main` or `neon1-<projectId>`)
  exposed via ephemeral loopback `ttyd` (`TerminalManager`).

---

## Layer 5: Interfaces and execution

- **Page / Surface:** The active interface (`home`, `chat`, `projects`, `writing`,
  `money`, `voice`) defined in `v1/config/pages.json`. A Page supplies presentation,
  default mode, and MCP tool context per turn — it is decoupled from a Conversation's
  durable `kind` and identity. Opening a page selects its default conversation when one
  is bound (`projects` -> `proj-<id>`, `writing` -> `doc-<24hex>`, `money` -> `money`,
  `voice` -> `voice`) without moving or mixing history.
- **Engine & Router:** Registered execution backends (`v1/config/engines.json`: `claude`,
  `agy`, `opencode`, `generic`) classified as `frontier` or `local`. `EngineRouter`
  selects an engine from locality policy, page/prompt heuristics, user override,
  availability, and quota balance, with single-retry failover on rate limits.
- **MCP Server & Relay:** Tool providers (`v1/config/mcps.json`) resolved from
  `pages[page].mcps ∪ project.mcps`, filtered by the conversation's locality policy.
  Built-in MCPs (`/mcp/core`, `/mcp/ops`, `/mcp/devices`) receive execution context;
  external HTTP MCPs with `forceArgs` (and ideally all bearer-authenticated HTTP MCPs)
  route through `/mcp/relay/:id` so upstream tokens stay server-side.

---

## Canonical relationships

```mermaid
flowchart TD
  Principal["Principal (User / Owner)"] --> Policy["Policy: Soul, Locality, Approvals"]
  Category["Topic Category"] --> ChatConv["Chat Conversation (main, chat-uuid)"]
  VoiceConv["Voice Conversation (voice)"]
  MoneyConv["Money Conversation (money)"]
  Project["Project (slug)"] --> ProjConv["Project Conversation (proj-id)"]
  Project --> ProjWork["Plan, Checklist, Branch Jobs, Terminal, Preview"]
  Document["Document (user, path)"] --> DocConv["Document Conversation (doc-24hex)"]

  ChatConv --> Segment["Segment (auto rollover + brief)"]
  VoiceConv --> Segment
  MoneyConv --> Segment
  ProjConv --> Segment
  DocConv --> Segment
  Segment --> Turn["Turn / Active Run"]
  Turn --> Thread["Engine Thread (per engine)"]

  Page["Page / Surface (per-turn mode + tools)"] -. "view + tool context" .-> Turn
  Engine["Engine + Router (orthogonal)"] -. "executes" .-> Turn
  MCP["MCP Servers + Ops Broker (orthogonal)"] -. "tools for" .-> Turn
  Memory["Memory Vault + Index (cross-session continuity)"] -. "request-aware summary / archive" .-> Turn
```

---

## Cross-cutting invariants

### Chat and session boundaries

1. **`main` stays intact:** `main` remains the legacy General conversation; history is
   never silently migrated, deleted, or mixed with a new conversation.
2. **Continuous chats, automatic background archiving:** Every conversation presents as
   one continuous stream; segment rollovers and archival into Memory happen behind the
   scenes without manual archiving chores. Starting a **new conversation** creates an
   empty event history under the chosen Topic category; cross-session continuity comes
   from Memory providing request-aware context, not from copying raw transcripts between
   conversations.
3. **New segment = bounded rollover:** Closing a segment (`/new`) affects only the
   current conversation and carries its brief forward inside that conversation. UI
   controls must distinguish *New conversation* from *New segment*.
4. **Category is pure metadata:** Moving or renaming a Topic category never changes a
   conversation's stable ID, event log, tool access, or privacy policy.
5. **Registry-enforced scope resolution:** Every session, stream, attachment, and
   approval endpoint must validate its target scope against the appropriate registry
   (`TopicStore`, `ProjectRegistry`, built-in `voice`/`money`, or hashed
   `(principal, documentPath)`). Arbitrary query or path parameters must never create
   orphan scopes or cross into a Project or Document conversation.
6. **Per-conversation UI state:** Each conversation owns its own draft, pending
   attachments, streaming state, Stop action, engine pick, and read cursor. Visible
   category is never inferred from the current page or message text alone.
7. **Dedicated Voice and Money conversations:** Phone/Voice defaults to its own
   continuous `voice` conversation (viewable in the web UI, optionally accepting an
   explicit `conversation` override) with `voice` page mode/tools. Opening `#/money`
   selects the dedicated `money` conversation with `money` page mode/tools.

### Privacy and data locality

8. **Defaults without hard locks (for now):** Nothing is permanently hard-locked to
   `localOnly` right now (`money` defaults to `auto`; Writing and `project.localOnly`
   supply defaults the owner may override). Updating `project.localOnly` in config syncs
   the live session's default.
9. **Taint propagates strictly downward and never leaks upward:** Whenever `localOnly`
   is active, a turn is marked `private`, or a `student` attachment is held local, the
   Segment brief (`brief.private = true`) and rollover record inherit the taint. Cloud
   engines never receive private turns, private briefs, or private conversation history.
10. **Local-only turns stay off shared memory writes:** When `localOnly` is active,
    `memory_write` and external cloud MCPs are excluded so private content cannot enter
    the shared cloud-searchable `memq` vault. `memory_read` stays available read-only.
11. **No credential or session bleed across proxies:** `/wb/*` and `/preview/<id>/*` must
    strip Neon's `shell_session` cookie before forwarding upstream.

### Authority and execution isolation

12. **Principal binding:** Authenticated OIDC user identity flows into document session
    hashing, attachment ownership, and approval audit records.
13. **Tool & project isolation across engines:** Every engine driver must honor
    `nativeTools` (restricting host shell/file tools outside Projects) and isolate its
    per-run MCP configuration so concurrent runs never inherit another scope's MCPs or
    tokens.
14. **Single-scope MCP authority:** Built-in MCP tools (`conversation_history`,
    `project_plan`, `ops`) derive scope/project from the authenticated run context, never
    from caller-supplied override arguments (`args.projectId`) or unverified query
    parameters.
15. **Secrets stay behind the broker:** Prefer `credentials.json` (with `read`/`act`
    tiers, approval cards, audit log, and output scrubbing) over raw `project.env`
    injection whenever a secret does not strictly need to live in a build tool's process
    environment.

### Memory and retention

16. **Archival tracks privacy, not engine tier:** `archive-chats` and `distill-sessions`
    skip `localOnly` scopes, Document conversations, and `private: true` turns — they
    must **not** drop normal non-private turns simply because the router chose a local
    engine for a short message.

---

## Current implementation and gaps

### Session and surface boundaries
- **Chat topics & management (implemented):** `v1/src/sessions/topics.mjs` provides
  `TopicStore` (`General` + `main` as `Original chat`, `chat-<uuid>` conversations,
  category create/rename/remove moving chats back to `General`, conversation rename/move)
  and local advisory `suggestTopic()` surfaced via an inline suggestion card in
  `v1/web/overlay-v1.js`.
- **Writing, Voice, Money & scope validation (implemented):** `v1/src/sessions/scopes.mjs`
  provides hashed per-`(principal, documentPath)` `doc-<24hex>` scopes, durable `kind`
  decoupled from per-turn `page` in `SessionManager`, dedicated `voice` and `money`
  conversations, per-conversation `/chat/pick`, attachment scope/user checks, and
  registry validation across `/chat/*`, `/sessions/*`, `/api/sessions/*`, `/phone/ask`,
  and `/api/terminal/*`.
- **Remaining in-memory cursor state (minor gap):** `readCursors` in `legacy-ui-api.mjs`
  covers all active Chat/Voice/Money conversations, but still lives in memory rather than
  on disk.

### Privacy and policy leaks
- **`localOnly` defaults, MCP filtering, proxies, and archival (implemented):** Writing
  and `project.localOnly` act as owner-overridable defaults (synced on
  `PATCH /api/projects/:id`); `McpResolver.resolveFor()` strips `memory_write` and
  non-loopback external HTTP MCPs when `localOnly` is active (keeping `memory_read`
  read-only); `segment_rollover` events and bridged branch-job summaries inherit
  `private: true`; `readTranscripts()` excludes `doc-<24hex>` scopes and tracks privacy
  (`!localOnly && !e.private`) rather than engine tier; `/wb/*` and `/preview/*` proxies
  strip `shell_session` and `shell_login` cookies before forwarding upstream.
- **Remaining minor privacy/policy gap:** `previewUrl` does not restrict target host
  ranges beyond `http://`/`https://`.

### Execution, authority, and durability
- **Scope binding, soul, jobs & engine isolation (implemented):** `core-server.mjs`
  `project_plan` rejects cross-project `args.projectId` overrides; `soul.md` is injected
  into branch jobs (`jobs.mjs`) and `local_worker` (`core-server.mjs`); `JobManager`
  reconciles persisted `running` jobs on startup; `agy.mjs` serializes its startup
  window per `mcp_config.json` so concurrent runs never bleed MCP servers/tokens across
  scopes; `agy.mjs` and `opencode.mjs` honor `nativeTools: false` outside Projects;
  OIDC `authUser` flows into document hashing and uploads, and `SessionManager` receives
  `ownerName`.
- **Remaining operational gaps:**
  - `EngineRouter.isAvailable()` checks `installed` and cooldown, not CLI sign-in status
    or local endpoint health.
  - `ApprovalStore`, `readCursors`, `pausedBuiltins`, and router cooldowns live only in
    memory.
  - `NodeHub.pair()` `attempts` check is unreachable dead code.

---

## Migration order

1. **Done:** Add `TopicStore` with virtual `General` category for `main`, opaque
   `chat-<uuid>` IDs, Chat conversation picker / creation, `/new` kept as segment
   rollover, and local category suggestion with owner confirmation.
2. **Done:** Audit Chat topic changes against invariants 1–6 (per-conversation engine
   pick, draft/attachments/streaming isolation, attachment scope/user checks,
   `openMainChat` selection sync, accurate `New segment` wording, skip redundant
   category suggestions).
3. **Done:** Writing, Voice, Money & scope boundaries:
   - Decoupled durable conversation `kind` from per-turn `page` in `SessionManager`.
   - Restored hashed per-`(principal, documentPath)` `doc-<24hex>` scopes for Writing
     (`v1/src/sessions/scopes.mjs`), bound to authenticated user identity and defaulting
     to `localOnly: true` (owner-overridable).
   - Moved `/phone/ask` to its dedicated continuous `voice` conversation (viewable in
     the web UI under Phone -> Voice, optional validated `conversation` override).
   - Wired `#/money` to its dedicated `money` conversation (default `auto`).
   - Enforced registry validation across `/chat/*`, `/sessions/*`, `/api/sessions/*`,
     `/phone/ask`, and `/api/terminal/*`.
   - Filtered `memory_write` and non-loopback external MCPs under `localOnly`; switched
     `readTranscripts()` to follow privacy (`!localOnly && !e.private`) and exclude
     `doc-<24hex>`; tagged private `segment_rollover` events; synced `project.localOnly`
     on `PATCH /api/projects/:id`.
4. **Done:** Category management & UX — added category rename/remove (moving chats
   safely back to `General`), conversation rename/move, and replaced `window.confirm` /
   `window.prompt` with an inline suggestion card and inline topic manager drawer.
5. **Done:** Cross-layer hardening & Memory continuity:
   - Added request-aware Memory continuity injection (`v1/src/sessions/continuity.mjs`,
     `MemoryClient.search()`) on fresh segments, distilling relevant `qmd` hits via the
     local model (with graceful timeout/`NONE`/fallback handling).
   - Stripped `shell_session` and `shell_login` cookies in `/wb/*` and `/preview/*`
     proxies; tagged bridged branch-job messages with `private: true` on local-only
     projects.
   - Bound `project_plan` strictly to caller scope; reconciled orphaned `running` jobs
     on startup; isolated concurrent `agy` MCP configs and enforced `nativeTools: false`
     in `agy.mjs` and `opencode.mjs`; injected `soul.md` into branch jobs and
     `local_worker`.
