import { TZ } from '../config/index.mjs';
// Home data service: one object for the dashboard. Every source runs independently with a timeout; a failure
// becomes an entry in `problems` and an empty section, never a failed page.
import { summarizeDone } from './done.mjs';
const withTimeout = (p, ms, name) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${name} timed out after ${ms} ms`)), ms))]);

export function partOfDay(now, tz = TZ) {
  const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: tz }).format(now)) % 24;
  return h < 5 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}

// onTimings(msBySource, totalMs): how long each source took, so a slow Home can be traced to the source that made it slow.
export async function buildHome({ now = new Date(), sources, timeoutMs = 10000, dismissed = null, onTimings = null }) {
  const problems = [], timings = {}, started = Date.now();
  const run = async (name, fn, fallback) => {
    if (!fn) return fallback;
    const t0 = Date.now();
    try { return await withTimeout(Promise.resolve(fn({ now })), timeoutMs, name); } catch (e) { problems.push({ source: name, error: String(e.message || e) }); return fallback; } finally { timings[name] = Date.now() - t0; }
  };
  const [wb, board, memory, upcoming, devices, access, chat, asks, others, watches, gpu, claude, codex, doneRaw, quotas, slots, addons, goals, money] = await Promise.all([
    run('workbench', sources.workbench, { whereWasI: [], questions: [], running: [], lastSpokeAt: null }),
    run('board', sources.board, { needs: [], working: [], inProgress: [] }),
    run('memory', sources.memory, { count: 0, titles: [] }),
    run('upcoming', sources.upcoming, { items: [], problems: [], overdue: 0 }),
    run('devices', sources.devices, []),
    run('access', sources.access, []),
    run('chat', sources.chat, []),
    run('asks', sources.asks, []),
    run('sessions', sources.sessions, { items: [], counts: {}, problems: [] }),
    run('watches', sources.watches, []),
    run('gpu', sources.gpu, null),
    run('claude', sources.claude, null),
    run('codex', sources.codex, null),
    run('done', sources.done, null),
    run('quotas', sources.quotas, null),
    run('slots', sources.slots, []), // model slots (core/engines/slots.mjs): one per discovered model, counts and phases only; [] on a clean install
    run('addons', sources.addons, []), // [{ id, label, on, note }] from config.mjs, for the Lab card
    run('goals', sources.goals, null), // Plans and goals card (goals-store.mjs): { items, problems } or null when not wired
    run('money', sources.money, null), // Money card: read-only glance from Money Matters, or null when it is not connected
  ]);
  try { onTimings?.(timings, Date.now() - started); } catch { /* a logger must never break Home */ }
  // installed CLIs and their quota windows (core/quotas/quotas.mjs); null = the source is not wired
  for (const p of quotas?.problems ?? []) problems.push({ source: 'quotas', error: p });
  for (const p of doneRaw?.problems ?? []) problems.push({ source: 'done', error: p });
  for (const p of goals?.problems ?? []) problems.push({ source: 'goals', error: p });
  for (const p of upcoming.problems ?? []) problems.push({ source: 'upcoming', error: p });
  for (const p of others.problems ?? []) problems.push({ source: 'sessions', error: p });
  for (const p of gpu?.problems ?? []) problems.push({ source: 'gpu', error: p });
  for (const p of claude?.problems ?? []) problems.push({ source: 'claude', error: p });
  for (const p of codex?.problems ?? []) problems.push({ source: 'codex', error: p });
  const gapSeconds = wb.lastSpokeAt ? Math.max(0, Math.round((now - Date.parse(wb.lastSpokeAt)) / 1000)) : null;
  // Dismissed rows (see dismissed.mjs) are left out of "needs you" and "where was I"; every row that can be dismissed says how, in `dismiss`.
  // A memory review is never dismissable. A row that changed (new `at`) no longer matches, so it comes back.
  const live = (list, kindOf = (x) => x.kind, titleOf = (x) => x.title) => list.filter((x) => kindOf(x) === 'memory' || !dismissed?.has(kindOf(x), titleOf(x), x.at))
    .map((x) => (kindOf(x) === 'memory' ? x : { ...x, dismiss: { kind: kindOf(x), title: titleOf(x), at: x.at ?? null } }));
  const needsYou = live([
    ...others.items.filter((s) => s.activity === 'needs-you').map((s) => ({ kind: 'session', title: `${{ claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }[s.engine] ?? s.engine} is waiting for you`, project: s.label, at: s.at })),
    ...watches.filter((w) => w.status === 'failing' && !w.paused).map((w) => ({ kind: 'watch', title: `${w.name} is failing`, project: w.lastDetail, at: w.since })),
    ...asks.map((a) => ({ kind: 'ask', title: a.question, askKind: a.kind, at: new Date(a.at).toISOString() })), ...wb.questions, ...board.needs,
    ...(memory.count ? [{ kind: 'memory', title: `${memory.count} memory note${memory.count === 1 ? '' : 's'} waiting for approval`, count: memory.count }] : []),
  ]);
  return {
    generatedAt: now.toISOString(),
    greeting: { partOfDay: partOfDay(now), lastSpokeAt: wb.lastSpokeAt, gapSeconds },
    whereWasI: live(wb.whereWasI, () => 'where', (w) => w.label),
    needsYou,
    upcoming: { items: upcoming.items, overdue: upcoming.overdue },
    running: [...chat, ...wb.running, ...board.working], // work that is actually happening right now
    inProgress: board.inProgress, // Board cards sitting in the In progress column with no agent attached
    otherSessions: { items: others.items, counts: others.counts }, // coding CLIs started outside the shell; recency only
    watches: watches.filter((w) => !w.settings).map((w) => ({ id: w.id, name: w.name, kind: w.kind, target: w.target ?? null, status: w.paused ? 'paused' : w.status, paused: !!w.paused, builtin: !!w.builtin, detail: w.lastDetail ?? null, lastRun: w.lastRun ?? null, next: w.next })),
    gpu: gpu ? { queue: gpu.queue, vram: gpu.vram } : null, // legacy field: only present when a `gpu` source is wired (none is); the Lab card reads VRAM and queue depth from the slots list
    claude: claude ? { plan: claude.plan, session: claude.session, weekly: claude.weekly, sonnet: claude.sonnet, stale: claude.stale, ageSeconds: claude.ageSeconds } : null, // plan usage percentages only, read-only (see claude-usage.mjs)
    codex: codex ? { plan: codex.plan, session: codex.session, weekly: codex.weekly, stale: codex.stale, ageSeconds: codex.ageSeconds } : null, // Codex plan usage percentages only, read-only (see codex-usage.mjs)
    quotas: quotas ? { clis: quotas.clis } : null, // detected CLIs, each with its quota windows (5 h / week / month / custom), reset times and trend; percentages only
    done: doneRaw ? summarizeDone({ items: doneRaw.items, boardDone: board.done ?? [], now }) : null, // what got finished, from dated records only (see done.mjs); counts and board card titles, nothing from student work
    slots: Array.isArray(slots) ? slots : [], // model slots, see core/engines/slots.mjs
    goals: goals ? { items: goals.items } : null, // active goals with their objectives; no student data goes here
    money: money ?? null, // amounts only, drawn hidden until the person taps Show; never logged
    devices, access, addons, problems,
  };
}
