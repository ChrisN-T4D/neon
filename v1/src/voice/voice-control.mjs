// Does what a spoken command asks (commands.mjs says what it is). Three kinds of effect:
//   server   approve/deny a card, start a job, stop a run, switch the engine, read a reply: done here, against the real stores.
//   page     open a tab or project, send, scroll, polish, clear: returned as `ui` for a page to carry out (the phone broadcasts it).
//   confirm  anything that changes something (approve a card, start a job) is read back first and runs only on a spoken "confirm".
// Nothing here calls a model, and nothing keeps what was said: only the one pending confirmation, for 60 seconds.

import { parseCommand, nearMiss, normalize, isConfirm, isDecline, isRunInPlace, VIEWS } from './commands.mjs';

// The line that splits a spoken reply from the rest (the same marker web/ui/pacer.js and the phone's spoken stream use).
export const DETAIL_MARKER = '<<<DETAIL>>>';

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const words = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const JOB_SAY = 'start a job in a project to do something';
const HELP = 'You can say: open chat, open a project by name, use Claude or Codex, new chat, stop, send, read that again, read the rest, scroll down, what is waiting, approve or deny, and start a job in a project to do something.';

/** Projects whose name or id fits what was said: exact first, then starts-with, then a whole-word match. */
export function matchProjects(list, said) {
  const q = words(said).replace(/^(?:the|my)\s+/, '');
  if (!q) return [];
  const rows = (list ?? []).map((p) => ({ p, name: words(p.name), id: words(p.id) }));
  for (const fits of [(r) => r.name === q || r.id === q, (r) => r.name.startsWith(q) || r.id.startsWith(q), (r) => ` ${r.name} `.includes(` ${q} `)]) {
    const hit = rows.filter(fits).map((r) => r.p);
    if (hit.length) return hit;
  }
  return [];
}

export function createVoiceControl({ projects, runners, approvals, jobs, getSession, now = Date.now, confirmTtlMs = 60_000 } = {}) {
  let pending = null; // { kind: 'approve'|'deny'|'job', ..., expires }

  const open = () => (pending && pending.expires > now() ? pending : (pending = null));
  const hold = (p) => { pending = { ...p, expires: now() + confirmTtlMs }; return pending; };
  const waiting = () => (approvals?.list?.({ pendingOnly: true }) ?? []).filter((a) => a.status === 'pending').sort((a, b) => a.createdAt - b.createdAt);
  const describe = (a) => clip(`${a.credential ? `${a.credential}: ` : ''}${a.summary || a.kind}`, 240);
  const done = (reply, extra = {}) => ({ handled: true, reply, ...extra });

  function lastReply(scopeId) {
    const session = getSession?.(scopeId);
    const events = session?.recentEvents?.(80) ?? [];
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (e?.type === 'assistant' && String(e.text ?? '').trim() && !e.error) return String(e.text);
    }
    return '';
  }
  const headOf = (text) => { const i = text.indexOf(DETAIL_MARKER); return (i < 0 ? text : text.slice(0, i)).trim(); };
  const restOf = (text) => { const i = text.indexOf(DETAIL_MARKER); return i < 0 ? '' : text.slice(i + DETAIL_MARKER.length).trim(); };

  function resolveEngine(want) {
    const list = runners?.() ?? [];
    if (want === 'auto') return { id: 'auto', label: 'Neon' };
    if (want === 'private') {
      const r = list.find((x) => x.klass === 'local');
      return r ? { ...r, private: true } : { missing: 'private' };
    }
    const r = list.find((x) => words(x.id) === want || words(x.label) === want || words(x.id).startsWith(want) || words(x.label).startsWith(want));
    return r ?? { missing: want };
  }

  async function runPending(p, { inPlace = false } = {}) {
    if (p.kind === 'approve' || p.kind === 'deny') {
      const now1 = approvals?.get?.(p.id);
      if (!now1 || now1.status !== 'pending') return done('That one is not waiting any more.');
      const item = p.kind === 'approve' ? approvals.approve(p.id) : approvals.deny(p.id);
      if (!item) return done('That one is not waiting any more.');
      return done(`${p.kind === 'approve' ? 'Approved' : 'Denied'}. ${clip(p.what, 120)}`);
    }
    if (p.kind === 'job') {
      try {
        const job = jobs.start({ projectId: p.projectId, title: clip(p.prompt, 90), prompt: p.prompt, engine: p.engine || 'auto', inPlace: Boolean(inPlace || p.inPlace) });
        return done(`Started. The job is running in ${p.projectName}.`, { jobId: job?.id });
      } catch (err) {
        const msg = String(err?.message ?? err);
        if (/uncommitted changes/i.test(msg) && !inPlace && !p.inPlace) {
          hold({ ...p, awaitingInPlace: true });
          return done(`${p.projectName} has uncommitted changes. Say run in place to start on the current branch, or cancel.`, { ask: true });
        }
        if (/already has a running job/i.test(msg)) return done(`${p.projectName} already has a job running. Wait for it or cancel it first.`);
        return done(`Could not start the job: ${clip(msg.split('\n')[0], 160)}`);
      }
    }
    return done('Nothing to confirm.');
  }

  const SAY = {
    scroll: 'To scroll, say: scroll up, scroll down, go to the top, or go to the bottom.',
    pick: 'To pick an engine, say: use Claude, use Codex, use OpenCode, use private, or use auto.',
    approval: 'To answer a card that is waiting, say approve or deny. I read it back, then you say confirm.',
    confirm: 'After I read something back, say confirm to go ahead, or cancel.',
  };

  /**
   * A line that looks like a command attempt but is not in the right form: say the right form. On the web mic the dictated text is kept and
   * cleaned as usual and the page shows the reminder next to it ({handled:false, hint}); nothing is lost if the guess was wrong. On the phone only
   * a clear failed command is answered (a wrong guess would swallow a real request), anything less goes on to the assistant untouched.
   */
  function reminder(text, { phone, hadPending }) {
    const said = normalize(text);
    let nm = nearMiss(text);
    // Right after a read-back, a line of one or two words is a confirm that was not heard properly.
    if (!nm && hadPending && said && said.split(' ').length <= 2) nm = { family: 'confirm', level: 'high' };
    if (!nm) return { handled: false };
    const list = projects?.list?.() ?? [];
    const example = list[0]?.name;
    let level = nm.level;
    let say = SAY[nm.family];
    switch (nm.family) {
      case 'approval':
        if (!waiting().length) return { handled: false }; // with no card waiting, "approve the plan" is just a message
        level = 'high';
        break;
      case 'job':
        say = `To start a job, say: start a job in ${example || 'a project'} to ${example ? 'fix the tab bar' : 'do something'}.`;
        break;
      case 'nav': {
        const hits = nm.object ? matchProjects(list, nm.object) : [];
        if (nm.level === 'maybe') {
          if (phone || hits.length !== 1) return { handled: false };
          level = 'web';
        }
        say = hits.length === 1
          ? `To open a project, say: open the ${hits[0].name} project.`
          : `To open a tab, say: open chat, open home, open projects, open money, open plans, open writing, or open office. To open a project, say: open the ${example || 'project name'} project.`;
        break;
      }
      default:
        break;
    }
    if (!say) return { handled: false };
    const hint = `${phone ? `I heard "${clip(text, 60)}". ` : ''}That did not match a command. ${say}`;
    if (!phone) return { handled: false, hint, sure: level === 'high' };
    return level === 'high' ? done(hint, { hint: true }) : { handled: false };
  }

  /** @returns {Promise<{handled:boolean, reply?:string, ui?:object, type?:string, hint?:string}>} */
  async function handle(text, { source = 'web', scopeId = 'voice' } = {}) {
    const phone = source === 'phone';

    // A spoken confirmation only means something right after a read-back. Anything else drops it, so a stray "yes" later does nothing.
    const p = open();
    if (p) {
      if (p.awaitingInPlace && isRunInPlace(text)) { pending = null; return runPending(p, { inPlace: true }); }
      // "Approve" confirms an approval or a job, never a pending refusal: that is a new request.
      const asksApprove = /^approve/.test(normalize(text));
      if (isConfirm(text) && !p.awaitingInPlace && !(p.kind === 'deny' && asksApprove)) { pending = null; return runPending(p); }
      pending = null;
      if (isDecline(text)) return done('Okay, I left it alone.');
    }

    const cmd = parseCommand(text);
    if (!cmd) return reminder(text, { phone, hadPending: Boolean(p) });

    switch (cmd.type) {
      case 'help':
        return done(HELP);

      case 'nav':
        return done(`Opening ${VIEWS[cmd.view].label}.`, { ui: { action: 'nav', view: cmd.view } });

      case 'open_project': {
        const hits = matchProjects(projects?.list?.(), cmd.name);
        if (!hits.length) return done(`I do not have a project called ${clip(cmd.name, 60)}.`);
        if (hits.length > 1) return done(`Which one: ${hits.slice(0, 3).map((x) => x.name).join(', or ')}?`);
        return done(`Opening ${hits[0].name}.`, { ui: { action: 'project', id: hits[0].id, name: hits[0].name } });
      }

      case 'pick': {
        const e = resolveEngine(cmd.engine);
        if (e.missing) return done(e.missing === 'private' ? 'There is no private model set up.' : `I do not see an engine called ${e.missing}.`);
        if (e.ok === false) return done(`${e.label} is not available right now${e.reason ? `: ${clip(e.reason, 80)}` : ''}.`);
        if (phone) getSession?.(scopeId)?.setPreferences?.({ preferredEngine: e.id });
        const said = e.id === 'auto' ? 'Neon will choose the engine.' : e.private ? 'Private mode, on your own GPU.' : `Using ${e.label}.`;
        return done(said, { ui: { action: 'pick', runner: e.id, explicit: e.id !== 'auto' && !e.private, private: Boolean(e.private) } });
      }

      case 'send':
        return done('Sending.', { ui: { action: 'send' }, quiet: true });
      case 'clear':
        return done('Cleared.', { ui: { action: 'clear' } });
      case 'polish':
        return done('Polishing.', { ui: { action: 'polish' }, quiet: true });
      case 'scroll':
        return done('Scrolling.', { ui: { action: 'scroll', dir: cmd.dir }, quiet: true });

      case 'cancel': {
        const stopped = phone ? Boolean(getSession?.(scopeId)?.cancelActive?.()) : false;
        // The phone stops its own conversation here; a page's Stop button would stop whichever conversation that page shows.
        return phone ? done(stopped ? 'Stopped.' : 'Nothing was running here.') : done('Stopped.', { ui: { action: 'cancel' } });
      }

      case 'new_chat': {
        if (phone) {
          try { await getSession?.(scopeId)?.send?.('/new', { pageOverride: 'voice' }); } catch { return done('I could not start a fresh chat.'); }
          return done('Fresh chat.');
        }
        return done('Fresh chat.', { ui: { action: 'new_chat' } });
      }

      case 'read_last':
      case 'read_rest': {
        if (!phone) return done('', { ui: { action: cmd.type }, quiet: true });
        const text1 = lastReply(scopeId);
        if (!text1) return done('There is no reply to read yet.');
        if (cmd.type === 'read_last') return done(headOf(text1));
        const rest = restOf(text1);
        return done(rest || 'There is nothing more in that reply.');
      }

      case 'pending': {
        const list = waiting();
        if (!list.length) return done('Nothing is waiting for approval.');
        return done(`${list.length === 1 ? 'One approval is' : `${list.length} approvals are`} waiting. ${list.length > 1 ? 'The oldest: ' : ''}${describe(list[0])}. Say approve or deny.`);
      }

      case 'approve':
      case 'deny': {
        const list = waiting();
        if (!list.length) return done('Nothing is waiting for approval.');
        const a = list[0];
        // A refusal changes nothing, so one clear card is denied at once. Approving always reads back and waits for "confirm".
        if (cmd.type === 'deny' && list.length === 1) return runPending({ kind: 'deny', id: a.id, what: describe(a) });
        hold({ kind: cmd.type, id: a.id, what: describe(a) });
        const lead = list.length > 1 ? `${list.length} are waiting. The oldest: ` : '';
        return done(`${lead}${describe(a)}. Say confirm to ${cmd.type} it, or cancel.`, { ask: true });
      }

      case 'job': {
        const list = projects?.list?.() ?? [];
        if (!cmd.candidates.length) return done(`What should the job do? Say: ${JOB_SAY}.`);
        let found = null;
        let ambiguous = null;
        for (const c of cmd.candidates) {
          const hits = matchProjects(list, c.name);
          if (hits.length === 1) { found = { project: hits[0], prompt: c.prompt }; break; }
          if (hits.length > 1 && !ambiguous) ambiguous = hits;
        }
        if (!found) {
          if (ambiguous) return done(`Which project: ${ambiguous.slice(0, 3).map((x) => x.name).join(', or ')}?`);
          return done(`I do not have a project called ${clip(cmd.candidates[0].name, 60)}.`);
        }
        let engine = 'auto';
        if (cmd.engine && cmd.engine !== 'auto') {
          const e = resolveEngine(cmd.engine);
          if (e.missing || e.ok === false) return done(`I cannot use that engine for a job right now.`);
          engine = e.id;
        }
        hold({ kind: 'job', projectId: found.project.id, projectName: found.project.name, prompt: found.prompt, engine });
        return done(`Start a job in ${found.project.name}: ${clip(found.prompt, 200)}. Say confirm to start it, or cancel.`, { ask: true });
      }

      default:
        return { handled: false };
    }
  }

  return { handle, hasPending: () => Boolean(open()), normalize };
}
