// Desktop control of a paired PC (devices/agents/node/ops/desktop.mjs): look at apps, see the screen through the local vision model, and
// operate apps behind ONE approval card per batch, with the red border and stop key up on the PC while it runs.
import { OWNER } from '../../config/index.mjs';
import { redact } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

export function register({ tools, add, devices, vision, log, approve, dev }) {
  const D_LOOK = ['list-apps', 'list-windows', 'snapshot', 'find', 'get', 'is', 'screenshot'];
  const D_ACT = ['click', 'double-click', 'right-click', 'type', 'set-value', 'clear', 'focus', 'select', 'toggle', 'check', 'uncheck', 'expand', 'collapse', 'scroll', 'scroll-to', 'press', 'key-down', 'key-up', 'launch', 'hover', 'drag', 'mouse-move', 'mouse-click', 'mouse-wheel', 'triple-click', 'wait'];
  const D_DENY = /bitwarden|keepass|1password|lastpass|dashlane|authy|winauth|windows ?security|credential ?manager|regedit|\bmstsc\b/i;
  const dSteps = (steps, allowed) => { if (!Array.isArray(steps) || !steps.length || steps.length > 10) bad('steps: 1 to 10 commands, each an array of strings'); for (const st of steps) { if (!Array.isArray(st) || !st.length || st.length > 40 || st.some((x) => typeof x !== 'string' || x.length > 400)) bad('each step is an array of 1-40 strings'); if (!allowed.includes(st[0])) bad(`'${st[0]}' is not allowed here. Allowed: ${allowed.join(', ')}`); if (D_DENY.test(st.join(' '))) bad('refused: that names an app the assistant never touches (password managers, authenticators, system security)'); } return steps; };
  const dLocal = (caller) => { if (caller.class !== 'local') bad('refused: this reads or drives what is on the PC screen, which only the private (local) model may do by default (a screen can show student work). The limit is the screen only: to start a program or open a file on the PC use run_command (it shows an approval card), and tools a program itself offers through Neon follow their own rules. Ask ' + OWNER + ' to switch to Private mode only if you really need to see or click the screen.'); };
  add('desktop_look', `Look at the PC's desktop apps through agent-desktop: args is the command, e.g. ["list-apps"], ["list-windows","--app","KeepStreams64.exe"], ["snapshot","--app","KeepStreams64.exe","-i","--compact"], ["find","--app","X.exe","--name","Save"]. Allowed: ${D_LOOK.join(', ')}. Private model only (starting a program needs neither this nor Private mode: use run_command). Returns the accessibility tree with @ref ids to use in desktop_act.`,
    { device: dev, args: { type: 'array', items: { type: 'string' } } }, ['device', 'args'],
    async (a, caller) => { dLocal(caller); const [st] = dSteps([a.args], D_LOOK); const r = await devices.desktop(a.device, st); log(caller, 'desktop_look', 'read', `${a.device}: ${st.join(' ')}`, 'ok'); return { text: redact(r).slice(0, 60000) }; });
  // Looking at the screen: the local model may do it directly. A cloud engine gets only the vision model's DESCRIPTION (the image stays here),
  // but that text could still carry student work, so it needs the owner's confirmation on a card that no student data is on screen.
  const seeRun = async (a, caller) => {
    if (!vision) bad('the local vision model is not configured'); if (!devices.hasCap?.(a.device, 'desktop')) bad(`${a.device} has no desktop control`);
    const argv = ['screenshot', ...(a.app ? ['--app', String(a.app)] : []), ...(a.window_id ? ['--window-id', String(a.window_id)] : []), ...(a.screen ? ['--screen', String(a.screen)] : [])]; dSteps([argv], D_LOOK);
    const raw = await devices.desktop(a.device, argv); const m = /[A-Za-z0-9+\/=]{2000,}/.exec(raw); if (!m) bad(`no image came back: ${raw.slice(0, 200)}`);
    const text = await vision(m[0], String(a.question ?? '').slice(0, 400)); log(caller, 'desktop_see', 'read', `${a.device}${a.app ? ` ${a.app}` : ''}`, 'ok'); return redact(text);
  };
  add('desktop_see', 'Take a screenshot of the PC (the whole screen, or an app/window) and get it DESCRIBED by the local vision model; the image never leaves this machine. Optional: app, window_id, screen (display index), question (what to look for). In Private mode it runs directly; from a cloud engine it shows ' + OWNER + ' a card to confirm no student data is on the screen first (end your turn and wait).',
    { device: dev, app: { type: 'string' }, window_id: { type: 'string' }, screen: { type: 'string' }, question: { type: 'string' }, reason: { type: 'string' } }, ['device'],
    async (a, caller) => {
      if (caller.class === 'local') return { text: await seeRun(a, caller) };
      if (!vision) bad('the local vision model is not configured'); if (!devices.hasCap?.(a.device, 'desktop')) bad(`${a.device} has no desktop control`);
      const args = { device: a.device, app: a.app, window_id: a.window_id, screen: a.screen, question: a.question, reason: a.reason }; dSteps([['screenshot']], D_LOOK);
      const r = await approve(caller, 'desktop_see', args, null); log(caller, 'desktop_see', 'risky', `${a.device}${a.app ? ` ${a.app}` : ''}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev };
    });
  add('desktop_act', `Operate apps on the PC through agent-desktop. steps is a list of commands (up to 10), e.g. [["click","@s1:e8"],["type","@s1:e9","hello"]]. Allowed: ${D_ACT.join(', ')}. It ALWAYS shows ${OWNER} an approval card listing every step; on Approve the steps run in order and stop at the first failure, and the output comes back to you. Private model only. To only start a program or open a file, do not use this and do not ask for Private mode: use run_command, which shows an approval card.`,
    { device: dev, steps: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, reason: { type: 'string' } }, ['device', 'steps'],
    async (a, caller) => { dLocal(caller); dSteps(a.steps, D_ACT); if (!devices.hasCap?.(a.device, 'desktop')) bad(`${a.device} has no desktop control`); const r = await approve(caller, 'desktop_act', { device: a.device, steps: a.steps, reason: a.reason }, null); log(caller, 'desktop_act', 'risky', `${a.device}: ${a.steps.length} step(s)`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; });

  // After the owner approves: the guard goes up for the batch, every step runs in order, and the first failure stops the rest.
  tools.get('desktop_act').approved = async (a, caller) => { dLocal(caller); dSteps(a.steps, D_ACT); const out = []; await devices.nodeOp(a.device, 'guard_start', { seconds: 60 + 30 * a.steps.length, label: 'Neon is driving this PC' }, 30000); try { for (const [i, st] of a.steps.entries()) { try { out.push(`${i + 1}. ${st.join(' ')}\n${await devices.desktop(a.device, st)}`); } catch (e) { out.push(`${i + 1}. ${st.join(' ')}\nFAILED: ${e.message}\n(stopped here; the remaining steps did not run)`); break; } } } finally { await devices.nodeOp(a.device, 'guard_stop', {}, 15000).catch(() => {}); } log(caller, 'desktop_act', 'approved', `${a.device}: ${a.steps.length} step(s)`, 'ok'); return redact(out.join('\n\n')).slice(0, 6000); };
  tools.get('desktop_act').say = (a) => ({ say: [`Operate apps on ${a.device} (${a.steps.length} step${a.steps.length === 1 ? '' : 's'})`, ...a.steps.map((st, i) => `${i + 1}. agent-desktop ${st.join(' ')}`)] });
  tools.get('desktop_see').approved = (a, caller) => seeRun(a, caller);
  tools.get('desktop_see').say = (a) => ({ say: [`Look at the screen on ${a.device}${a.app ? ` (${a.app})` : ''} and describe it to the cloud assistant`, 'Approve ONLY if no student names, papers or grades are visible. The picture stays on this machine; only the description is sent.'] });
}
