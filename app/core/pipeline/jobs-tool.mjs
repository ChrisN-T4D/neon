// pipeline_jobs: the main chat's engine can see Neon's build-pipeline jobs and steer one that is stuck or ended unfinished.
// It can't run, approve or ship anything: a re-plan or a restart goes to the orchestrator, and the new plan waits on a plan
// card that only the user's tap approves. A job that touches student data is shown (id and state only) and steered by a
// local engine only.
import { stateText } from './chat.mjs';

export const JOBS_TOOL = {
  name: 'pipeline_jobs',
  description: 'See and steer Neon\'s build-pipeline jobs and quick fixes (what /job, /fix and hand_off start). action "list": recent jobs with their state and what stopped them. "get" (job): one job\'s request, plan, steps, where it is stuck, its open card and its last events. "quotas": live 5-hour and weekly quota usage, reset countdowns, weekly pace ratio, safe daily remaining allowance, reserve ceilings and active cooldowns across cloud engines (use this when the user asks about quota status or how to pace jobs). "resend_card" (job): re-post a job\'s currently open waiting card (plan, permissions, blocked, ship, etc.) to the chat without running any model. "retry" (job): retry a blocked job whose open card offers Retry (for example after quota resets or an external issue is fixed; never triggers shipping). "replan" (job, note): a job that is stuck (blocked) has its plan adjusted by the orchestrator around what went wrong and your note (inside what the user approved; anything more comes to them as a card), and a plan still waiting on its card goes back with your note. "restart" (job, note): a job or quick fix that ended unfinished (failed, stopped, cancelled) starts again as a new job, planned with what ended it. Either way the user approves any new plan on a card before anything runs. Use these actions when the user wants a job checked, retried, fixed, adjusted or redone; don\'t do the job\'s work yourself instead.',
  inputSchema: { type: 'object', properties: {
    action: { type: 'string', enum: ['list', 'get', 'quotas', 'replan', 'restart', 'resend_card', 'retry'] },
    job: { type: 'string', description: 'The job id, with or without "job-" (for example c8707b1688). Needed for get, replan, restart, resend_card and retry.' },
    note: { type: 'string', description: 'For replan and restart: what should change, from the user and from what you found. Up to 2000 characters.' } }, required: ['action'] },
};

const FINAL = ['done', 'failed', 'cancelled', 'stopped'];
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const short = (id) => String(id).replace(/^job-/, '');
const idOf = (s) => { const t = String(s ?? '').trim().replace(/^#/, ''); return t ? (t.startsWith('job-') ? t : `job-${t}`) : ''; };
const why = (j) => (j.state === 'blocked' ? j.blocked?.reason : FINAL.includes(j.state) ? j.outcome?.text : null);

// A short private line per job that matters now (not finished, or ended in the last 3 hours), for the chat engine's prompt.
// It never carries a student-data job's text. Null when there is nothing to say.
export function jobsNote(control, { now = Date.now(), within = 3 * 3600000, max = 4 } = {}) {
  const at = (j) => Date.parse(j.outcome?.at ?? j.updatedAt ?? j.createdAt ?? 0) || 0;
  const live = control.list().filter((j) => j.lane !== 'brainstorm' && j.state !== 'new' && (!FINAL.includes(j.state) || now - at(j) < within)).sort((a, b) => at(b) - at(a)).slice(0, max);
  if (!live.length) return null;
  const line = (j) => `- ${j.lane === 'fix' ? 'Quick fix' : 'Job'} ${short(j.id)} ${j.local ? '(touches student data)' : `"${cut(j.plan?.goal ?? j.request?.text, 120)}"`}: ${stateText(j.state)}${!j.local && why(j) ? ` (${cut(why(j), 200)})` : ''}`;
  return `[Neon pipeline, private. Jobs right now:\n${live.map(line).join('\n')}\nIf the user talks about one of these, look at it with pipeline_jobs (get) before answering. If they want a stuck or unfinished one fixed, adjusted or redone, use pipeline_jobs replan or restart with a note on what should change; don't do the job's work yourself. Otherwise don't mention this note.]`;
}

export async function runJobsTool(control, args = {}, { local = false } = {}) {
  const hidden = (j) => j.local && !local;
  const pick = () => { const id = idOf(args.job); if (!id) throw new Error('Say which job (job).'); const j = control.get(id); if (!j) throw new Error(`There is no job ${short(id)}. pipeline_jobs list shows the recent ones.`); return j; };
  if (args.action === 'quotas') {
    const q = await control.quotas?.();
    if (!q) return 'Live pipeline quota tracking is not configured.';
    return JSON.stringify(q, null, 1);
  }
  if (args.action === 'list') {
    const all = control.list().sort((a, b) => Date.parse(b.updatedAt ?? b.createdAt ?? 0) - Date.parse(a.updatedAt ?? a.createdAt ?? 0)).slice(0, 15);
    if (!all.length) return 'No pipeline jobs yet.';
    return all.map((j) => `${short(j.id)} · ${j.lane} · ${stateText(j.state)} · ${(j.updatedAt ?? j.createdAt ?? '').slice(0, 16).replace('T', ' ')} UTC · ${hidden(j) ? '(touches student data: only the private chat sees it)' : `${cut(j.plan?.goal ?? j.request?.text, 140)}${why(j) ? ` · ${cut(why(j), 240)}` : ''}`}`).join('\n');
  }
  if (args.action === 'get') {
    const j = pick();
    if (hidden(j)) return JSON.stringify({ id: short(j.id), lane: j.lane, state: stateText(j.state), note: 'This job touches student data: only the private (local) chat can see its details.' });
    // The last events, with a block of lines that repeats (a card answered Retry 40 times: answer, state, state, card)
    // folded into one copy and a count.
    const events = [];
    for (const e of control.events(j.id)) {
      events.push({ at: e.at, text: cut(`${e.type}${e.to ? ` -> ${e.to}` : ''}${e.choice ? ` ${e.choice}` : ''}${e.purpose ? ` ${e.purpose}` : ''}${e.reason ? `: ${e.reason}` : ''}${e.why ? `: ${e.why}` : ''}`, 240), reps: 1, len: 1 });
      for (let k = 1; k <= 4; k += 1) {
        const n = events.length; if (n < 2 * k) continue;
        const a = events.slice(n - 2 * k, n - k), b = events.slice(n - k);
        if (b.every((x, i) => x.reps === 1 && x.text === a[i].text)) { events.length = n - k; a[0].reps += 1; a[0].len = k; a[k - 1].at = b[k - 1].at; break; }
      }
    }
    const lastEvents = events.slice(-18).map((e) => `${e.at.slice(11, 19)} ${e.text}${e.reps > 1 ? (e.len > 1 ? ` (this and the next ${e.len - 1} lines happened ${e.reps} times)` : ` (×${e.reps})`) : ''}`);
    const actions = [];
    if (j.card) actions.push('resend_card');
    if (j.state === 'blocked' && j.card?.kind === 'blocked' && (j.card.choices ?? ['retry']).includes('retry') && j.blocked?.resume !== 'ship') actions.push('retry');
    if ((j.state === 'blocked' && !(j.blocked?.transient || /is out of quota\b/i.test(j.blocked?.reason ?? ''))) || j.state === 'awaiting_plan_card' || j.state === 'awaiting_permissions_card') actions.push('replan (with a note)');
    else if (['failed', 'stopped', 'cancelled'].includes(j.state) && j.lane !== 'brainstorm') actions.push('restart (with a note)');
    return JSON.stringify({
      id: short(j.id), lane: j.lane, state: j.state, stateText: stateText(j.state), request: cut(j.request?.text, 1500), repo: j.repo, goal: j.plan?.goal ?? null,
      steps: (j.steps ?? []).map((s) => ({ id: s.id, title: s.title, state: s.state, files: s.files, ...(s.defects?.length && s.state !== 'passed' ? { lastProblem: cut(s.defects[0].what, 400) } : {}) })),
      ...(j.plan ? { planVersion: j.plan.version ?? 1, adjustments: j.counters?.adjustments ?? 0, planHistory: (j.planLog ?? []).slice(-5).map((h) => `v${h.version}: ${h.ops} (because ${h.reason})`) } : {}),
      ...(j.blocked ? { stuckBecause: j.blocked.reason } : {}), ...(j.outcome ? { outcome: j.outcome } : {}), ...(j.redo ? { replannedBecause: j.redo } : {}), ...(j.from ? { picksUp: short(j.from.job) } : {}),
      card: j.card ? { kind: j.card.kind, choices: j.card.choices ?? null } : null, workingCopy: j.worktree ? { device: j.worktree.device, root: j.worktree.root, branch: j.worktree.branch } : null,
      lastEvents,
      youCan: actions.length ? actions.join(', ') : 'nothing: it is running or finished; the user can cancel it on its card',
    }, null, 1);
  }
  if (args.action === 'resend_card') {
    const j = pick();
    if (hidden(j)) throw new Error('This job touches student data: only the private (local) chat can steer it.');
    const r = await control.resendCard(j.id, { by: 'chat' });
    return `Re-sent job ${short(j.id)}'s open ${r.kind} card to the chat. Tell the user in a line.`;
  }
  if (args.action === 'retry') {
    const j = pick();
    if (hidden(j)) throw new Error('This job touches student data: only the private (local) chat can steer it.');
    await control.retry(j.id, { by: 'chat' });
    return `Retried job ${short(j.id)} from where it was blocked. Tell the user in a line, and don't do the work yourself.`;
  }
  if (args.action === 'replan' || args.action === 'restart') {
    const j = pick(), note = String(args.note ?? '').trim().slice(0, 2000);
    if (hidden(j)) throw new Error('This job touches student data: only the private (local) chat can steer it.');
    if (args.action === 'replan') { const r = await control.replan(j.id, { note, by: 'chat' }); return r?.state === 'adapting' ? `Job ${short(j.id)} is having its plan adjusted by the orchestrator${note ? ', with your note' : ''}, inside what the user approved; anything more comes to them as a card. Tell them in a line, and don't do the work yourself.` : `Job ${short(j.id)} went back to the orchestrator${note ? ' with your note' : ''}. The user gets the new plan as a card to approve; nothing runs before that. Tell them in a line, and don't do the work yourself.`; }
    const id = await control.restart(j.id, { note, by: 'chat' });
    return `Started job ${short(id)} to pick up job ${short(j.id)}. The orchestrator plans it with what ended the old one${note ? ' and your note' : ''}; the user gets the plan as a card to approve, and nothing runs before that. Tell them in a line, and don't do the work yourself.`;
  }
  throw new Error('action is list, get, quotas, replan, restart, resend_card or retry.');
}
