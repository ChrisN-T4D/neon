// Pipeline keys: one gateway token per model run in a job, minted when the run starts and revoked as soon as it hands
// its result in (or the job ends). A key carries its run's scope: the short tool list for what the run is for, its
// submit_* tool, and for a run that edits, the fence (device, worktree root, the step's files, the plan's commands).
// /mcp/shell lists and allows only those tools, and the gateway checks the fence on every call (fence.mjs).
// Keys live in memory: a restart kills every run, and the runner re-dispatches with new keys.
import { randomBytes } from 'node:crypto';

// Gateway tools any pipeline run may use to look things up. Names that a gateway doesn't have are simply absent.
export const READ_TOOLS = Object.freeze(['read_file', 'list_dir', 'find_files', 'search_files', 'git_info', 'list_nodes', 'lab_map', 'web_search', 'web_fetch', 'skill_list', 'skill_get', 'vault_query', 'vault_get']);
export const EDIT_TOOLS = Object.freeze(['write_file', 'edit_file', 'delete_file', 'run_command']);
// What each kind of run may use. A planner, reviewer or thinker can read but never write, so the work has to be handed off.
export const TOOLSETS = Object.freeze({
  plan: [...READ_TOOLS, 'submit_plan'],
  accept: [...READ_TOOLS, 'submit_acceptance'],
  work: [...READ_TOOLS, ...EDIT_TOOLS, 'submit_result'],
  review: [...READ_TOOLS, 'submit_review'],
  adapt: [...READ_TOOLS, 'submit_adjust'], // the orchestrator adjusting a running job's plan: it reads, it never writes
  scope: [...READ_TOOLS, 'submit_scope'],
  fix: [...READ_TOOLS, ...EDIT_TOOLS, 'submit_result'],
  think: [...READ_TOOLS, 'submit_brief'],
  consult: [...READ_TOOLS], // a panel member or a model named in a brainstorm: one read-only answer
  judge: [], // checking a Herdr build's report (herdr-review.mjs): everything it needs is in its prompt, so it gets no gateway tool
});
const EDITS = new Set(['work', 'fix']);

export function createKeyring({ random = () => randomBytes(24).toString('base64url') } = {}) {
  const keys = new Map(); // bearer -> the token record /mcp/shell sees
  return {
    // engine: the gateway user it acts as (claude, codex, opencode, ...); cls: 'cloud' | 'local' (decides which walls apply).
    // worktree: { root, repo } when the job has a working copy, so the walls see a path in it as the repo path it stands for (fence.mjs).
    // lift: { root, paths } the job's permissions card let past the device's name rule (devices pass it to the node).
    // credentials: { name: [exact commands] } the card approved; only a run that edits may use them (fence.mjs).
    mint({ job, run, step = null, purpose, engine, cls, fence = null, worktree = null, lift = null, credentials = null }) {
      const tools = TOOLSETS[purpose]; if (!tools) throw new Error(`no tool set for a ${purpose} run`);
      if (EDITS.has(purpose) !== !!fence) throw new Error(EDITS.has(purpose) ? `a ${purpose} run needs a fence` : `a ${purpose} run may not edit`);
      if (fence && !(fence.device && typeof fence.root === 'string' && fence.root.startsWith('/') && Array.isArray(fence.files))) throw new Error('a fence needs a device, an absolute root and a file list');
      const scope = Object.freeze({
        job, run, step, purpose, cls, tools: Object.freeze([...tools]), submit: Object.freeze(tools.filter((t) => t.startsWith('submit_'))),
        worktree: worktree && typeof worktree.root === 'string' && typeof worktree.repo === 'string' ? Object.freeze({ root: worktree.root.replace(/\/+$/, ''), repo: worktree.repo.replace(/\/+$/, '') }) : null,
        lift: lift && typeof lift.root === 'string' && Array.isArray(lift.paths) && lift.paths.length ? Object.freeze({ root: lift.root.replace(/\/+$/, ''), paths: Object.freeze([...lift.paths]) }) : null,
        credentials: EDITS.has(purpose) && credentials && Object.keys(credentials).length ? Object.freeze(Object.fromEntries(Object.entries(credentials).map(([n, c]) => [n, Object.freeze([...c])]))) : null,
        fence: fence ? Object.freeze({ device: fence.device, root: fence.root.replace(/\/+$/, ''), files: Object.freeze([...fence.files]), commands: Object.freeze([...(fence.commands ?? [])]), symlinks: Object.freeze([...(fence.symlinks ?? [])]) }) : null,
      });
      const bearer = random();
      // docSession keeps a job's runs apart from the main chat: a card open there never pauses a worker here, and the other way round.
      keys.set(bearer, Object.freeze({ user: engine, kind: 'agent', class: cls, scope: 'mcp-shell', docSession: `job:${job}`, pipeline: scope }));
      return bearer;
    },
    // Herdr job key: gives a Herdr lead the same gateway tools, credentials, and approval-card rules as Neon chat,
    // without exposing any raw upstream token. Revoked as soon as the Herdr workspace closes or the job ends.
    mintHerdr({ job, engine, cls = 'cloud', session = 'main', projectSession = null, leadName = null }) {
      if (!job || !engine) throw new Error('mintHerdr needs job and engine');
      const bearer = random();
      const targetSession = projectSession || session || 'main';
      keys.set(bearer, Object.freeze({
        user: engine,
        kind: 'agent',
        class: cls,
        scope: 'mcp-shell',
        ...(projectSession ? { projectSession } : {}),
        herdrJob: Object.freeze({ job, engine, cls, session: targetSession, leadName: leadName ?? null }),
      }));
      return bearer;
    },
    resolve: (bearer) => (typeof bearer === 'string' ? keys.get(bearer) : undefined),
    revoke: (bearer) => keys.delete(bearer),
    revokeRun: (run) => { for (const [b, t] of keys) if (t.pipeline?.run === run) keys.delete(b); },
    revokeJob: (job) => { for (const [b, t] of keys) if (t.pipeline?.job === job || t.herdrJob?.job === job) keys.delete(b); },
    get size() { return keys.size; },
  };
}
