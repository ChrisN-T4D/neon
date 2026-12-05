// The pipeline in the main chat. Its cards are ordinary question cards (the chat already draws them: a question, detail
// lines, a button per choice, and a box to type your own), but their answers go to the job runner, never to an engine.
// A job's progress shows as a checklist row (plan.set) when its steps change, and short messages from "pipeline" when
// it starts and ends. `/job <what>` and `/fix <what>` start work from the chat; a brainstorm thread is brainstorm.mjs.
import { HOST_DEVICE, HOST_REPO } from '../config/host.mjs';
import { randomBytes } from 'node:crypto';
import { ENGINES, KIND_LABELS } from './config.mjs';
import { disputedItems, itemLine, openItems } from './herdr-report.mjs';

const ACTOR = { kind: 'system', id: 'pipeline' };
const CHOICES = { // the buttons on each kind of card, and the runner's choice each one means
  plan: [['Approve', 'approve'], ['Approve, but ask before shipping', 'approve_ask_ship'], ['Cancel', 'cancel']],
  delta: [['Approve the change', 'approve'], ['Cancel the job', 'cancel']],
  permissions: [['Approve and start', 'approve'], ['Check again', 'recheck'], ['Change the plan', 'change'], ['Cancel the job', 'cancel']], // Approve only when nothing is missing; Check again only when something is
  ship: [['Ship it', 'ship'], ['Merge only: no push or deploy', 'skip_ship'], ['Cancel', 'cancel']],
  blocked: [['Retry', 'retry'], ['Adjust the plan', 'replan'], ['Cancel the job', 'cancel']], // a quick fix's is "Make it a job" (labelsFor)
  adjust: [['Approve the change', 'approve'], ['No, find another way', 'decline'], ['Cancel the job', 'cancel']], // the plan leaves its scope or changes the final checks
  diff: [['Apply and ship', 'apply_ship'], ['Apply only', 'apply'], ['Discard', 'discard'], ['Make it a job', 'make_job']],
  build: [['Build it', 'build'], ['Build it as a job', 'job'], ['Keep brainstorming', 'keep']],
  unmerged: [['Try the merge again', 'retry_merge'], ['Keep it on its branch', 'keep_branch']],
  budget: [['Add more and continue', 'more'], ['Re-plan the rest to fit', 'replan'], ['Stop here', 'stop']], // "Add …" says how much (labelsFor)
  lane: [['Make it a job', 'job'], ['Quick fix', 'fix'], ['Brainstorm it', 'brainstorm'], ['Just chat', 'chat']], // live intake, when the decider isn't sure
  handoff: [['Start it', 'start'], ['Not now', 'not_now']], // hand_off: the chat engine proposes, only this tap starts it
  private: [['Keep it on local models', 'local'], ['No student data: this job', 'once'], ['No student data: always for this repo', 'always'], ['Cancel', 'cancel']],
};
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const short = (id) => String(id).replace(/^job-/, '');
const FINAL = ['done', 'failed', 'cancelled', 'stopped'];
// A Herdr build's report in lines: what is still open comes first (the builder's own account, then what the second check of
// the changes disputes or finds left out), then what was done, what is left for the person, and how far the check reached.
const some = (list, n, line, rest) => [...list.slice(0, n).map(line), ...(list.length > n ? [`…and ${list.length - n} more ${rest}`] : [])];
const checkLines = (review, disputed) => {
  if (!review) return [];
  if (review.status !== 'checked') return [cut(`NOT CHECKED by a second model: ${review.why}`, 500)];
  const open = new Set(disputed.map((u) => u.item)), unsure = review.unverified.filter((u) => !open.has(u.item));
  return [`Second check: ${review.by.label} read the request and the changes against this report. It is a model's judgement, not proof.`,
    ...(unsure.length ? [cut(`It could not confirm from the changes alone: ${unsure.slice(0, 6).map((u) => u.item).join(' · ')}${unsure.length > 6 ? ` · and ${unsure.length - 6} more` : ''}`, 600)] : []),
    ...(review.cut.length ? [cut(`It did not see all of: ${review.cut.slice(0, 6).join(', ')}${review.cut.length > 6 ? ` and ${review.cut.length - 6} more` : ''}`, 500)] : []),
    ...(review.stale ? ['The work changed after this check, so the newest changes were not checked.'] : [])];
};
const reportLines = (r, review = null) => {
  if (!r) return [];
  const open = openItems(r), disputed = disputedItems(review, r), missing = review?.missing ?? [];
  const doubted = new Set(disputed.map((u) => u.item)), done = r.asked.filter((a) => a.status === 'done' && !doubted.has(a.item));
  return [cut(r.summary, 900),
    ...some(open, 8, (a) => cut(`Still open: ${itemLine(a)}`, 400), 'parts still open'),
    ...some(disputed, 8, (u) => cut(`Marked done, but the changes don't show it: ${u.item} (${u.why})`, 500), 'parts marked done that the changes don\'t show'),
    ...some(missing, 5, (m) => cut(`Left out of the report: ${m.what} (you asked: "${m.words}")`, 500), 'parts left out of the report'),
    ...(review?.maybe?.length ? [cut(`The check also wondered about: ${review.maybe.slice(0, 3).join(' · ')}`, 500)] : []),
    ...(done.length ? [cut(`Done: ${done.map((a) => a.item).join(' · ')}`, 600)] : []),
    ...r.you_do.slice(0, 6).map((t) => cut(`You still need to: ${t}`, 300)),
    ...checkLines(review, disputed)];
};
// The file list stays out of the card: how much changed is enough to decide on, and the branch has the rest.
const changeLine = (data) => {
  const files = data.files ?? [], sum = (k) => files.reduce((n, f) => n + (Number(f[k]) || 0), 0), commits = data.commits?.length ?? 0;
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const what = [...(files.length ? [`${count(files.length, 'file')} (+${sum('added')} −${sum('removed')})`] : []), ...(commits ? [count(commits, 'commit')] : []),
    ...(data.dirtyCount ? [`${data.dirtyCount} not yet committed (Neon commits them before merging)`] : [])];
  return what.length ? `Changes: ${what.join(', ')}` : null;
};
// The Ship card of a Herdr build. It says first whether the job is finished, from the builder's report (herdr-report.mjs).
// A card stored before there were reports has neither field, and keeps its old wording.
function herdrShipCard(j, data, choices) {
  const u = data.unfinished, r = data.report, review = data.review, tail = data.hasChanges ? ' Ship what there is?' : ' It changed no files.';
  // A job that reads as finished says so in its first line when the second check did not cover what would ship.
  const unchecked = review?.status === 'not_checked' ? ' (not checked by a second model)' : review?.stale ? ' (changed since the second check)' : '';
  const question = u?.reported ? `Job ${j} is NOT finished: ${u.open} of ${u.total} parts of your request are still open.${tail}`
    : u ? `Job ${j} stopped without saying what it did, so it does not count as finished.${tail}`
      : data.hasChanges ? `Job ${j} finished in Herdr${unchecked}. Review and ship?` : `Job ${j} finished in Herdr with no file changes${unchecked}.`;
  const changes = changeLine(data), note = data.note ?? (data.summary ? `Last output: ${data.summary}` : ''), canFinish = choices?.includes('finish');
  return {
    question,
    details: [
      ...reportLines(r, review),
      ...(r?.checks.length ? [cut(`Checked: ${r.checks.join(' · ')}`, 600)] : []),
      ...(note ? [cut(note, 500)] : []),
      ...(data.screen ? [cut(`Last lines on its screen: ${data.screen}`, 600)] : []),
      ...(data.repo ? [`Repo: ${data.repo}${data.branch ? ` (branch ${data.branch})` : ''}`] : []),
      ...(changes ? [changes] : []),
      ...(data.hasChanges ? [`Ship: ${data.shipText ?? data.ship?.profile ?? 'merge'}`] : []),
      canFinish ? 'Send back to finish gives the live builder the open parts again; or type what it should do instead.' : 'Type feedback here to send it straight back to the live Herdr planner instead.',
    ],
  };
}
// A job's closing message. A Herdr build that merged with parts open (or without a report) is not called done.
const ENDED = { done: 'is done', failed: 'failed', stopped: 'stopped', cancelled: 'was cancelled' };
const closing = (job, to) => {
  const unfinished = job.backend === 'herdr' && to === 'done' && job.unfinished;
  const head = `${job.lane === 'fix' ? 'Fix' : 'Job'} ${short(job.id)} ${unfinished ? 'ended' : ENDED[to]}: ${job.outcome?.text ?? ''}`; // an unfinished outcome opens with NOT FINISHED
  const lines = job.backend === 'herdr' && to === 'done' ? reportLines(job.report, job.review) : [];
  return [head, ...lines].join('\n\n');
};
// The buttons a card shows: its kind's, less any the runner left out (a blocked card whose error came straight back has no
// Retry), with a quick fix's re-plan named for what it does.
const labelsFor = (kind, choices, lane, data = {}) => {
  if (kind === 'repo') {
    const repos = Array.isArray(data.repos) ? data.repos : [];
    const out = repos.map((r) => [r.label && r.label !== r.name ? `${r.label} (${r.name})` : r.name || r.path, r.path]);
    out.push(['Cancel', 'cancel']);
    return out;
  }
  if (kind === 'ship' && data.backend === 'herdr') {
    const anyway = data.unfinished ? ' anyway' : ''; // shipping unfinished work is allowed, but the button says what it is
    const opts = [['Send back to finish', 'finish'], [`Merge & ship${anyway}`, 'ship'], [`Merge only${anyway}: no push or deploy`, 'skip_ship'], ['Discard', 'cancel']];
    return opts.filter(([, v]) => !choices || choices.includes(v));
  }
  return (CHOICES[kind] ?? []).filter(([, v]) => !choices || choices.includes(v)).map(([label, v]) => [kind === 'permissions' && data.step && v === 'approve' ? 'Approve and continue' : kind === 'permissions' && data.step && v === 'change' ? 'No, find another way' : kind === 'blocked' && v === 'retry' && data.asked ? 'Carry on as planned' : kind === 'blocked' && v === 'replan' ? (lane === 'fix' ? 'Make it a job' : data.whole ? 'Re-plan around it' : label) : kind === 'budget' && v === 'more' ? (data.kind === 'hours' ? 'Add an hour and continue' : `Add ${data.add ?? 5} runs and continue`) : label, v]);
};
const STATE_TEXT = { new: 'starting', starting: 'starting in Herdr', awaiting_repo_card: 'waiting for you to pick a repo', awaiting_private_card: 'waiting for you to say whether its repo holds student data', working: 'working in Herdr', planning: 'being planned', awaiting_plan_card: 'waiting for you to approve its plan', awaiting_permissions_card: 'waiting for you to approve its permissions', executing: 'running', replanning: 'having a step re-planned', awaiting_delta_card: 'waiting for you to approve a plan change', awaiting_budget_card: 'waiting for you: it is out of budget', awaiting_merge_card: 'done, waiting for you to clear the way to merge it',
  accepting: 'in final checks and sign-off', awaiting_ship_card: 'waiting for your OK to ship', shipping: 'shipping', blocked: 'stuck, waiting on a card', scoping: 'being sized', fixing: 'being made', fix_checking: 'in checks', fix_reviewing: 'in review',
  awaiting_diff_card: 'waiting for you to look at its diff', done: 'done', failed: 'failed', cancelled: 'cancelled', stopped: 'stopped' };
export const stateText = (s) => STATE_TEXT[s] ?? String(s).replace(/_/g, ' ');

// sessionFor(job): the session a job's cards, checklist and lines go to (core/projects/routing.mjs: main, or that project's own conversation
// once projects routing is on). Cards that aren't about a job (hand-off, lane) always stay in the main chat.
export function createPipelineChat({ publish, control, store, now = () => Date.now(), log = () => {}, sessionFor = () => 'main' }) {
  const open = new Map(); // askId -> { job, kind }
  const lastRow = new Map(); // job id -> the checklist last shown, so an unchanged one isn't posted again
  const iso = () => new Date(now()).toISOString(), newId = (p) => `${p}-${now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const ev = (type, data, { id = newId('pl'), actor = ACTOR, dataClass = 'normal' } = {}) => ({ v: 1, id, at: iso(), workspace: 'chat', type, actor, dataClass, data });
  const sayAs = (text, { local = false, job = null } = {}) => publish(job ? sessionFor(job) : 'main', ev('message', { role: 'assistant', text }, { dataClass: local ? 'student' : 'normal' })), say = sayAs;
  const classOf = (c) => (c?.local || (c?.job && control.get(c.job)?.local) ? 'student' : 'normal'); // an open card's data class
  let laneStarter = null; // set by the intake router: (lane, text, user, local) => starts that lane
  let onOutcome = () => {}; // set by the intake router: what the user did with a hand-off card (it learns from that)
  const roleText = (job, roleId) => {
    const cfg = store.at(job.pipelineVersion) ?? store.get().config, r = cfg.roles[roleId];
    return r ? `${r.name} (${ENGINES[r.engine]?.label ?? r.engine}${r.model && r.model !== 'default' ? ` ${r.model}` : ''})` : roleId;
  };

  // The permissions card (permissions.mjs): what the job needs that only the user can give, and what is missing. The first one comes
  // after the plan card; a later one (data.step) asks for what one step or the final checks gained.
  function permissionsCard(j, data) {
    const what = data.step === 'final' ? 'its final checks need' : data.step ? `step ${data.step} needs` : 'needs';
    const lift = (data.lift ?? []).map((l) => cut(`Allow ${l.path} (${l.why}). The device refuses files with token, secret, credential or password in the name; this lets only this path through, in this job's working copy.`, 400));
    const creds = (data.credentials ?? []).map((c) => cut(c.ok ? `Credential ${c.name}: ready. The worker may run only: ${c.commands.join(' | ')}. ${c.why}` : `Credential ${c.name}: NOT READY: ${c.missing.join('; ')}. Fix that (Settings > Tokens for a saved token), then Check again.`, 500));
    const push = data.push ? [cut(data.push.ok ? `Push: ${data.push.text}.` : `Push: NOT READY: ${data.push.text}. Fix the login on that machine and Check again, or Change the plan so it doesn't push.`, 400)] : [];
    const none = !lift.length && !creds.length ? [data.step ? 'Nothing else.' : 'Nothing special: no protected file names, and no credentials. Every file and command in the plan passes the walls.'] : [];
    return {
      question: cut(data.ready === false ? `Job ${j} can't start yet: something it ${what} is missing.` : `Permissions for job ${j}${data.step ? '' : `: ${data.goal ?? ''}`}. It ${what}:`, 400),
      details: [...lift, ...creds, ...push, ...none, data.step ? 'Approve lets it go on; No sends it back to find another way (or type what it should do instead).'
        : 'Keys, .env files, .ssh and credential stores stay walled whatever this card says. Approve starts the work; Change the plan sends it back (or type what should change).'] };
  }

  // The question and the detail lines a card shows.
  function describe(job, kind, data, choices) {
    const j = short(job.id);
    switch (kind) {
      case 'plan': return {
        question: cut(`Plan for job ${j}: ${data.goal}`, 400),
        details: [...(data.from ? [`Picks up job ${short(data.from)}, which ended unfinished.`] : []), ...(data.redo ? [cut(`New plan because: ${data.redo.why}${data.redo.note ? ` Note: ${data.redo.note}` : ''}`, 500)] : []),
          `Repo: ${data.repo}${data.local ? ' (touches student data: local models only)' : ''}`,
          ...data.steps.map((s, i) => cut(`${i + 1}. ${s.title} — ${roleText(job, s.role)}, ${KIND_LABELS[s.kind] ?? s.kind}${s.files?.length ? `; files: ${s.files.join(', ')}` : ''}; checks: ${s.checks.map((c) => (c.type === 'command' ? c.run : c.type)).join(', ')}${s.review ? '; reviewed' : ''}`, 500)),
          ...(data.final_checks?.length ? [cut(`Done means: ${data.final_checks.map((c) => c.run).join(', ')}`, 600)] : []),
          ...(data.scope?.length ? [cut(`Works in: ${data.scope.join(', ')}`, 400)] : []),
          `Ship: ${data.shipText ?? data.ship?.profile ?? 'none'}`,
          ...(data.budget ? [`Budget: up to ${data.budget.cloud} cloud runs and ${data.budget.hours} hours of work; if it runs out, it asks you here instead of stopping.`] : []),
          ...(data.pacing?.lines?.length ? data.pacing.lines.map((l) => cut(`Quota: ${l}`, 400)) : []),
          ...(data.pacing?.warnings?.length ? data.pacing.warnings.map((w) => cut(`Pacing warning: ${w}`, 400)) : []),
          'Approving lets Neon adjust the steps as the job goes, inside where it works and with the programs this plan already runs; each change shows here. Going further, or changing what "done" means, asks you again. To change the plan now, type what should change.'] };
      case 'permissions': return permissionsCard(j, data);
      case 'private': return { question: cut(`Is there student data in ${data.repo}? Job ${j} is waiting.`, 400),
        details: [cut(`What: ${data.goal ?? job.request.text}`, 400), `The repo's path matches your private-data rules, which is only a guess from the name.`,
          'Keep it on local models: nothing goes to a cloud model. No student data: the job runs as usual; "always" also stops asking for this repo (take it back in Settings > Gateway rules).'] };
      case 'adjust': return { question: cut(`Job ${j} wants to change its plan: ${data.reason ?? ''}`, 400),
        details: [...(data.why ?? []).map((w) => cut(w, 300)), ...(data.ops ? [cut(`Then: ${data.ops}`, 300)] : []),
          ...(data.paths?.length ? [cut(`Would also work in: ${data.paths.join(', ')}`, 300)] : []), ...(data.commands?.length ? [cut(`Would also run: ${data.commands.join(' | ')}`, 400)] : []),
          ...(data.finalChecks ? [cut(`"Done" would mean: ${data.finalChecks.map((c) => c.run).join(', ') || 'no final checks'}`, 500)] : []),
          ...(data.checkChanges?.length ? data.checkChanges.map((c) => cut(`Step ${c.step} checks: ${c.before.join(' | ')} → ${c.after.join(' | ')}`, 400)) : []),
          'No sends it back to find another way; or type what it should do instead.'] };
      case 'delta': return { question: cut(`Job ${j} wants to change its plan: step ${data.replaced} kept failing and is being replaced.`, 400),
        details: [...(data.steps ?? []).map((s) => cut(`New step ${s.id}: ${s.title}${s.files?.length ? `; files: ${s.files.join(', ')}` : ''}`, 400)),
          ...(data.files?.length ? [`New files: ${data.files.join(', ')}`] : []), ...(data.commands?.length ? [`New commands: ${data.commands.join(', ')}`] : [])] };
      case 'repo': return {
        question: cut(`Which repo should job ${j} work in? ${data.goal ?? ''}`, 400),
        details: [...(data.error ? [cut(`Note: ${data.error}`, 300)] : []), `Pick a repo below, or type its full path on ${HOST_DEVICE} (for example ${HOST_REPO}). Neon will make an isolated git worktree and open it in Herdr.`] };
      case 'ship':
        if (data.backend === 'herdr') return herdrShipCard(j, data, choices);
        return { question: `Job ${j} is finished and signed off. Ship it?`, details: [`Ship: ${data.shipText ?? data.ship?.profile ?? 'none'}`, 'Merge only puts the work in the checkout and stops there. Cancel leaves it on the job\'s branch.'] };
      case 'blocked': {
        const fix = (data.lane ?? job.lane) === 'fix', replan = fix ? 'Make it a job plans it properly, with this error in hand.' : data.whole ? 'Re-plan sends the error to the orchestrator for a new plan; you approve that plan before anything runs.' : 'Adjust the plan gives the orchestrator the error to work around, inside what you approved.';
        return { question: cut(`${fix ? 'Fix' : 'Job'} ${j} is stuck: ${data.reason ?? ''}`, 400),
          details: data.transient ? ['Retry picks it up where it stopped once the quota resets.', 'Nothing else was lost while waiting.']
            : data.repeat ? [data.after === 'retry' ? 'Retry already ran this again and it ended the same way, so it\'s off.' : `Retry gave the same error straight away${data.repeat > 1 ? ` (${data.repeat + 1} times)` : ''}, so it's off: retrying can't fix this.`, replan, 'Or type what should change.']
            : ['Retry picks it up where it stopped (for something that may pass now: a quota, a lock, a service that was down).', replan, 'Or type what should change.'] };
      }
      case 'diff': return { question: cut(`Quick fix ready: ${data.change ?? job.request.text}`, 400),
        details: [`Repo: ${data.repo}`, ...(data.diff ?? []).map((d) => `${d.path}: +${d.added} −${d.removed}`), data.checks?.length ? `Checks passed: ${data.checks.join(', ')}` : 'No tests to run in this repo; a reviewer checked it.', ...(data.shipText ? [`Apply and ship: ${data.shipText}`] : [])] };
      case 'unmerged': return { question: cut(`${job.lane === 'fix' ? 'Fix' : 'Job'} ${j} is finished, but not merged: ${data.why ?? 'the checkout could not take it'}.`, 400),
        details: [`The work is on branch ${data.branch ?? '?'} in ${data.repo ?? '?'}.`, 'Commit or put away those edits (or switch the checkout back), then Try the merge again: it lands, then pushes and deploys as planned.', 'Keep it on its branch ends the job there; merge it yourself later.'] };
      case 'budget': return {
        question: cut(`${job.lane === 'fix' ? 'Fix' : 'Job'} ${j} ${data.kind === 'hours' ? `ran past its ${data.budget} hours` : `used its ${data.budget} cloud runs`} with ${data.left} of ${data.total} steps left.`, 400),
        details: ['Same job, same branch: nothing is lost, and nothing goes to the Board.', `Add continues exactly where it stopped${data.kind === 'hours' ? ' (one more hour)' : ` (${data.add} more cloud runs: about 3 per step left)`}.`,
          ...(data.left ? ['Re-plan asks the orchestrator to finish the rest in fewer cloud runs (local models where the work allows); a change outside the plan still asks you.'] : []),
          `Stop ends it here; the finished steps stay committed${data.branch ? ` on ${data.branch}` : ''}.`] };
      case 'build': return { question: cut(`Build this? ${data.brief?.goal ?? ''}`, 400),
        details: [...(data.brief?.decided ?? []).map((d) => `Decided: ${d}`), ...(data.brief?.open ?? []).map((d) => `Open: ${d}`), `Looks like: ${data.brief?.suggest === 'job' ? 'a job' : 'a quick fix'}`] };
      default: return { question: `Job ${j}: ${kind}`, details: [] };
    }
  }

  // The checklist row for a job: one chip per step (or per phase of a quick fix).
  function row(job) {
    if (job.lane === 'fix') {
      const at = { scoping: 0, fixing: 1, fix_checking: 2, fix_reviewing: 2, awaiting_diff_card: 3, shipping: 3, done: 4 }[job.state] ?? 0;
      return ['Size the fix', 'Make the change', 'Checks', 'Your OK'].map((text, i) => ({ text: i === 0 ? `Fix ${short(job.id)}: ${text}` : text, status: i < at ? 'done' : i === at ? 'doing' : 'todo' }));
    }
    const status = (s) => (s.state === 'passed' || s.state === 'skipped' ? 'done' : ['running', 'checking', 'reviewing', 'committing'].includes(s.state) ? 'doing' : 'todo');
    const cfg = store.at(job.pipelineVersion) ?? store.get().config;
    const open = job.state === 'done' && !!job.unfinished; // a Herdr build that ended with parts open is not ticked
    return [{ text: `Job ${short(job.id)}${open ? ' · not finished' : ''}`, status: open ? 'todo' : FINAL.includes(job.state) ? 'done' : 'doing' },
      ...job.steps.map((s) => ({ text: `${s.title} · ${s.state === 'skipped' ? 'skipped' : cfg.roles[s.currentRole]?.name ?? s.currentRole}${s.state === 'reviewing' ? ' (in review)' : s.state === 'checking' ? ' (checks)' : s.state === 'committing' ? ' (committing)' : ''}`, status: status(s) })),
      ...(job.steps.length ? [{ text: 'Final checks and sign-off', status: job.state === 'accepting' ? 'doing' : ['awaiting_ship_card', 'shipping', 'done'].includes(job.state) ? 'done' : 'todo' }] : [])];
  }
  const showRow = (job) => {
    const r = row(job), key = JSON.stringify(r);
    if (lastRow.get(job.id) === key) return; lastRow.set(job.id, key);
    publish(sessionFor(job), ev('plan.set', { steps: r }, { dataClass: job.local ? 'student' : 'normal' })); // step titles can quote a student-data job
  };

  return {
    // ports.card: put a job's card in the chat.
    card({ id, job, kind, data, choices }) {
      const { question, details } = describe(job, kind, data, choices), options = labelsFor(kind, choices, job.lane, data);
      const session = sessionFor(job);
      open.set(id, { job: job.id, kind, options, whole: !!data?.whole, session });
      publish(session, ev('ask.question', { askId: id, kind: 'question', question, options: options.map(([label]) => label), details }, { id, dataClass: job.local ? 'student' : 'normal' })); // a student-data job's cards never reach a cloud engine
    },
    // An answer from the chat (or the phone) to a pipeline card. Typed words on a plan card mean "change it like this".
    async answer(askId, { choice, text } = {}, user = 'owner') {
      const c = open.get(askId); if (!c) throw Object.assign(new Error('That card is no longer current.'), { status: 409 });
      if (c.kind === 'handoff') { // the chat engine's hand_off: Start begins it, Not now leaves it
        const pick = CHOICES.handoff.find(([label]) => label === choice)?.[1]; if (!pick) throw Object.assign(new Error('Pick one of the buttons.'), { status: 400 });
        open.delete(askId);
        publish(c.session ?? 'main', ev('ask.answer', { askId, text: choice, choice, outcome: 'answered' }, { id: `ans-${askId}`, actor: { kind: 'user', id: user }, dataClass: c.local ? 'student' : 'normal' }));
        if (pick === 'not_now') { try { onOutcome('declined', { lane: c.lane, local: c.local }); } catch {} return { ok: true, text: choice }; }
        Promise.resolve().then(() => laneStarter(c.lane, c.text, user, c.local, { ...(c.repo ? { repo: c.repo } : {}), ...(c.projectId ? { projectId: c.projectId } : {}), ...(c.task ? { task: c.task } : {}) })).then(() => { try { onOutcome('started', { lane: c.lane, local: c.local }); } catch {} })
          .catch((e) => { log(`hand_off: starting ${c.lane} failed: ${e.message}`); say(`That didn't start: ${e.message}`, { local: c.local }); });
        return { ok: true, text: choice };
      }
      if (c.kind === 'lane') { // not a job yet: the answer picks what to do with the message
        const pick = CHOICES.lane.find(([label]) => label === choice)?.[1]; if (!pick) throw Object.assign(new Error('Pick one of the buttons.'), { status: 400 });
        open.delete(askId);
        publish('main', ev('ask.answer', { askId, text: choice, choice, outcome: 'answered' }, { id: `ans-${askId}`, actor: { kind: 'user', id: user }, dataClass: c.local ? 'student' : 'normal' }));
        if (pick !== 'chat') Promise.resolve().then(() => laneStarter(pick, c.text, c.user ?? user, c.local)).catch((e) => { log(`intake: starting ${pick} failed: ${e.message}`); say(`That didn't start: ${e.message}`, { local: c.local }); });
        return { ok: true, text: choice };
      }
      const job = control.get(c.job);
      if (!job || job.card?.id !== askId) { open.delete(askId); throw Object.assign(new Error('That card is no longer current.'), { status: 409 }); }
      let pick = null, note = '';
      const opts = c.options ?? CHOICES[c.kind];
      if (choice != null) { pick = opts.find(([label]) => label === choice)?.[1]; if (!pick) throw Object.assign(new Error('That is not one of the choices.'), { status: 400 }); }
      else if ((c.kind === 'plan' || c.kind === 'permissions') && String(text ?? '').trim()) { pick = 'change'; note = String(text).trim().slice(0, 2000); }
      else if (c.kind === 'repo' && String(text ?? '').trim()) { pick = 'custom'; note = String(text).trim().slice(0, 500); }
      else if (c.kind === 'ship' && job.backend === 'herdr' && String(text ?? '').trim()) { pick = 'change'; note = String(text).trim().slice(0, 2000); }
      else if (c.kind === 'adjust' && String(text ?? '').trim()) { pick = 'decline'; note = String(text).trim().slice(0, 2000); } // typed words on a change card: not that, this
      else if (c.kind === 'blocked' && (opts.some(([, v]) => v === 'replan') || job.backend === 'herdr') && String(text ?? '').trim()) { pick = job.backend === 'herdr' ? 'retry' : 'replan'; note = String(text).trim().slice(0, 2000); } // typed words on a stuck job: re-plan or steer
      else throw Object.assign(new Error('Pick one of the buttons.'), { status: 400 });
      open.delete(askId);
      const label = pick === 'custom' ? note : pick === 'change' && note ? (job.backend === 'herdr' ? `Follow-up: ${note}` : `Change: ${note}`) : pick === 'decline' && note ? `Instead: ${note}` : note ? `${c.whole ? 'Re-plan' : 'Adjust'}: ${note}` : choice;
      publish(c.session ?? 'main', ev('ask.answer', { askId, text: label, choice: label, outcome: 'answered' }, { id: `ans-${askId}`, actor: { kind: 'user', id: user }, dataClass: classOf(c) }));
      // The runner may take a while (a commit, a ship); the answer is in, so the chat doesn't wait for it.
      control.answer(c.job, askId, pick, { note }).catch((e) => { log(`pipeline ${c.job}: answer failed: ${e.message}`); say(`Job ${short(c.job)}: that answer didn't go through (${e.message}).`, { job: control.get(c.job) }); });
      return { ok: true, text: label };
    },
    // A plain line from the pipeline in the chat (for example: a leftover card was made). local: it's about a student-data message.
    note: (text, opts) => say(text, opts),
    setLaneStarter: (fn) => { laneStarter = fn; },
    setOutcome: (fn) => { onOutcome = fn; },
    // hand_off (routes/mcp.mjs): the chat engine proposes starting the request as a job, quick fix or brainstorm. This card is the
    // only way it starts: nothing begins without the user's tap.
    handoffCard({ lane, request, repo = null, projectId = null, task = null, session = 'main', by = 'the chat', local = false }) {
      const askId = newId('pcard-handoff'), what = { job: 'a job', fix: 'a quick fix', brainstorm: 'a brainstorm' }[lane];
      const after = { job: 'Neon opens an isolated worktree in Herdr and lets the builder run; you approve before anything merges or ships.', fix: 'Runs in an isolated worktree in Herdr; you approve before anything merges or ships.', brainstorm: 'Your messages go to the thinker until you send /chat.' }[lane];
      open.set(askId, { kind: 'handoff', lane, text: request, ...(repo ? { repo } : {}), ...(projectId ? { projectId } : {}), ...(task ? { task } : {}), session, local });
      publish(session, ev('ask.question', { askId, kind: 'question', question: `Start this as ${what}?`, options: CHOICES.handoff.map(([label]) => label),
        details: [cut(`What: ${request}`, 600), ...(repo ? [`Repo: ${repo}`] : []), ...(task ? [cut(`Checklist task: ${task}`, 340)] : []), `Suggested by ${by}.`, after] }, { id: askId, dataClass: local ? 'student' : 'normal' }));
      return askId;
    },
    // Live intake wasn't sure what a message is: offer the lanes under it. The message was already shown in the chat.
    laneCard({ text, user = 'owner', local = false, suggest = 'ask' }) {
      const askId = newId('pcard-lane');
      open.set(askId, { kind: 'lane', text, user, local });
      publish('main', ev('ask.question', { askId, kind: 'question', question: 'Should this be more than a chat reply?', options: CHOICES.lane.map(([label]) => label),
        details: [cut(`Your message: ${text}`, 240), ['job', 'fix', 'brainstorm'].includes(suggest) ? `The decider leans to ${({ job: 'a job', fix: 'a quick fix', brainstorm: 'a brainstorm' })[suggest]}, but isn't sure.` : 'The decider isn\'t sure.', 'The chat answers either way; pick one to start it as well.'] }, { id: askId, dataClass: local ? 'student' : 'normal' }));
      return askId;
    },
    isCard: (askId) => open.has(askId) || /^pcard-/.test(String(askId)),
    // The newest "is there student data in this repo?" card of one conversation, and the owner TYPING the override for it (server/routes/chat.mjs).
    privateCard: (session = 'main') => [...open].reverse().find(([, c]) => c.kind === 'private' && (c.session ?? 'main') === session)?.[0] ?? null,
    override(askId, always, user) { return this.answer(askId, { choice: CHOICES.private[always ? 2 : 1][0] }, user); },
    // A card answered somewhere else (/pipeline/jobs): close it in the chat too, showing what was chosen.
    answered(askId, pick, user = 'owner') { const c = open.get(askId); if (!c) return; open.delete(askId); const label = (c.options ?? CHOICES[c.kind]).find(([, v]) => v === pick)?.[0] ?? pick; publish(c?.session ?? 'main', ev('ask.answer', { askId, text: label, choice: label, outcome: 'answered' }, { id: `ans-${askId}`, actor: { kind: 'user', id: user }, dataClass: classOf(c) })); },
    // A card nobody needs any more (its job ended, or a restart showed it again): close it so its buttons don't linger.
    retire(askId, why) { if (!open.has(askId) && !/^pcard-/.test(String(askId))) return; const c = open.get(askId); open.delete(askId); publish(c?.session ?? 'main', ev('ask.answer', { askId, text: why, outcome: 'answered' }, { id: `ans-${askId}`, dataClass: classOf(c) })); },
    // ports.progress: a job changed. { type: 'state', from, to } | { type: 'promoted', reason } | { type: 'step' }.
    progress(job, change) {
      const j = short(job.id), say = (text) => sayAs(text, { local: !!job.local, job }); // a student-data job's lines stay marked; they go where the job's cards go
      if (change.type === 'herdr-blocked') { say(`Job ${j} needs attention in Herdr (${change.pane?.agent ?? 'agent'} is blocked). Open the project's Terminal pane to answer, or tell me here what to send.${!job.local && change.snippet ? `\n${cut(change.snippet, 360)}` : ''}`); return; }
      if (change.type === 'card-retired') { this.retire(change.card, change.why ?? 'Shown again below (Neon restarted).'); return; }
      if (change.type === 'amended') { showRow(job); say(cut(`Job ${j}, plan v${change.version}: ${change.ops}, because ${change.reason}`, 700)); return; }
      if (change.type === 'lead-switched') { say(`${job.lane === 'fix' ? 'Fix' : 'Job'} ${j}: ${change.from} isn't leading this build (${cut(change.why, 300)}), so ${change.to} leads it.`); return; }
      if (change.type === 'went-local') { say(`${job.lane === 'fix' ? 'Fix' : 'Job'} ${j} works in ${change.repo}, which is behind the student-data wall, so it now runs on local models only: they plan, do and check it. Nothing goes to a cloud model.`); return; }
      if (change.type === 'promoted') { say(`Fix ${j} is bigger than a quick fix (${change.reason}), so it becomes a job. Planning it with ${roleText(job, 'orchestrator')}.`); return; }
      if (change.type === 'step') { showRow(job); return; }
      if (change.type === 'report-checking') { say(`${job.lane === 'fix' ? 'Fix' : 'Job'} ${j}: the builder has reported. A second model is checking that against the changes; the Ship card opens when it's done.`); return; }
      const { from, to } = change;
      // A brainstorm thread talks for itself (core/pipeline/brainstorm.mjs); here only its cards are closed when it ends.
      if (job.lane === 'brainstorm') { if (FINAL.includes(to)) for (const [askId, c] of open) if (c.job === job.id) this.retire(askId, 'No longer needed: the brainstorm ended.'); return; }
      if (from === 'awaiting_build_card' && to === 'scoping') { say(`Building it as a quick fix (fix ${j}): sizing the change with ${roleText(job, 'fixer')} first. The brainstorm is over, so your messages go to the chat again.`); return; }
      if (from === 'awaiting_build_card' && to === 'planning') { say(`Building it as a job (job ${j}): planning with ${roleText(job, 'orchestrator')}. You'll get the plan to approve. The brainstorm is over, so your messages go to the chat again.`); return; }
      if (from === 'starting' && to === 'working' && job.backend === 'herdr') { say(`${job.lane === 'fix' ? 'Fix' : 'Job'} ${j} started in Herdr (${job.repo}, branch ${job.worktree?.branch ?? `job/${j}`}; lead: ${job.herdr?.leadKind ?? 'agent'}${job.local ? ', local only' : ''}). Open the Terminal pane to watch live, or ask me anytime to check on or steer it.`); return; }
      if (from === 'new' && to === 'planning') say(job.from ? `Job ${j} picks up job ${short(job.from.job)}: planning again with ${roleText(job, 'orchestrator')}, with what stopped it. You'll get the new plan to approve.` : `Job ${j}: planning with ${roleText(job, 'orchestrator')}. You'll get the plan to approve.`);
      if (to === 'planning' && job.redo && ['blocked', 'executing'].includes(from)) say(`Job ${j}: re-planning with ${roleText(job, 'orchestrator')} because ${cut(job.redo.why, 300)}${job.redo.by === 'neon' ? ' (Neon did this on its own: retrying would fail the same way)' : ''}. You'll get the new plan to approve.`);
      if (from === 'new' && to === 'scoping') say(`Fix ${j}: sizing the change with ${roleText(job, 'fixer')} before anything is edited.`);
      if (FINAL.includes(to)) { for (const [askId, c] of open) if (c.job === job.id) this.retire(askId, 'No longer needed: the job ended.');
        showRow(job); lastRow.delete(job.id); say(closing(job, to)); return; }
      if (['executing', 'accepting', 'fixing', 'fix_checking', 'fix_reviewing', 'awaiting_diff_card', 'shipping'].includes(to)) showRow(job);
    },
    // `/job <what>` and `/fix <what>` from the chat. The message itself shows in the conversation like any other.
    async command(lane, text, user, { session = 'main', repo = null, projectId = null, local = false, task = null } = {}) {
      const what = String(text ?? '').trim();
      if (!what) throw Object.assign(new Error(`Say what to do: /${lane === 'job' ? 'job' : 'fix'} <what you want done>`), { status: 400 });
      publish(session, ev('message', { role: 'user', text: `/${lane} ${what}` }, { actor: { kind: 'user', id: user }, dataClass: local ? 'student' : 'normal' }));
      const id = await control.start({ lane, request: { text: what, from: user, ...(repo ? { repo } : {}), ...(task ? { task } : {}) }, local, ...(projectId ? { projectId } : {}) });
      return id;
    },
  };
}
