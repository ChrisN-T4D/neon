// Desktop control of a paired PC (devices/agents/node/ops/desktop.mjs): look at apps, see the screen through the local vision model, and
// operate apps behind ONE approval card per batch, with the red border and stop key up on the PC while it runs. The private (local) model
// looks without a card; a cloud engine's look is a card, because what is on the screen goes to it. Settings > Connections changes either.
import { OWNER } from '../../config/index.mjs';
import { redact } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

export function register({ tools, add, devices, vision, log, approve, dev }) {
  const D_LOOK = ['list-apps', 'list-windows', 'snapshot', 'find', 'get', 'is', 'screenshot'];
  const D_ACT = ['click', 'double-click', 'right-click', 'type', 'set-value', 'clear', 'focus', 'select', 'toggle', 'check', 'uncheck', 'expand', 'collapse', 'scroll', 'scroll-to', 'press', 'key-down', 'key-up', 'launch', 'hover', 'drag', 'mouse-move', 'mouse-click', 'mouse-wheel', 'triple-click', 'wait'];
  const D_DENY = /bitwarden|keepass|1password|lastpass|dashlane|authy|winauth|windows ?security|credential ?manager|regedit|\bmstsc\b/i;
  const dSteps = (steps, allowed) => { if (!Array.isArray(steps) || !steps.length || steps.length > 10) bad('steps: 1 to 10 commands, each an array of strings'); for (const st of steps) { if (!Array.isArray(st) || !st.length || st.length > 40 || st.some((x) => typeof x !== 'string' || x.length > 400)) bad('each step is an array of 1-40 strings'); if (!allowed.includes(st[0])) bad(`'${st[0]}' is not allowed here. Allowed: ${allowed.join(', ')}`); if (D_DENY.test(st.join(' '))) bad('refused: that names an app the assistant never touches (password managers, authenticators, system security)'); } return steps; };
  const dHas = (device) => { if (!devices.hasCap?.(device, 'desktop')) bad(`${device} has no desktop control`); };
  // A cloud engine never gets the raw picture: `screenshot` is for the local model, and desktop_see sends on a description only.
  const lookStep = (a, caller) => { const [st] = dSteps([a.args], D_LOOK); if (caller.class !== 'local' && st[0] === 'screenshot') bad('use desktop_see for a screenshot: the picture stays on this machine and you get a description of it'); return st; };
  const lookRun = async (a, caller) => { const st = lookStep(a, caller); const r = await devices.desktop(a.device, st); log(caller, 'desktop_look', 'read', `${a.device}: ${st.join(' ')}`, 'ok'); return redact(r); };
  add('desktop_look', `Look at the PC's desktop apps through agent-desktop: args is the command, e.g. ["list-apps"], ["list-windows","--app","KeepStreams64.exe"], ["snapshot","--app","KeepStreams64.exe","-i","--compact"], ["find","--app","X.exe","--name","Save"]. Allowed: ${D_LOOK.join(', ')}. In Private mode it runs directly; from a cloud engine it shows ${OWNER} an approval card first (end your turn and wait). Starting a program does not need this: use run_command. Returns the accessibility tree with @ref ids to use in desktop_act.`,
    { device: dev, args: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' } }, ['device', 'args'],
    async (a, caller) => {
      if (caller.class === 'local' && !caller.forceAsk) return { text: (await lookRun(a, caller)).slice(0, 60000) };
      const st = lookStep(a, caller); dHas(a.device);
      const r = await approve(caller, 'desktop_look', { device: a.device, args: st, reason: a.reason }, null); log(caller, 'desktop_look', 'risky', `${a.device}: ${st.join(' ')}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev };
    });
  // Looking at the screen: the local model may do it directly. A cloud engine gets only the vision model's DESCRIPTION (the image stays here),
  // after the owner's tap on a card.
  const seeRun = async (a, caller) => {
    if (!vision) bad('the local vision model is not configured'); if (!devices.hasCap?.(a.device, 'desktop')) bad(`${a.device} has no desktop control`);
    const argv = ['screenshot', ...(a.app ? ['--app', String(a.app)] : []), ...(a.window_id ? ['--window-id', String(a.window_id)] : []), ...(a.screen ? ['--screen', String(a.screen)] : [])]; dSteps([argv], D_LOOK);
    const raw = await devices.desktop(a.device, argv); const m = /[A-Za-z0-9+\/=]{2000,}/.exec(raw); if (!m) bad(`no image came back: ${raw.slice(0, 200)}`);
    const text = await vision(m[0], String(a.question ?? '').slice(0, 400)); log(caller, 'desktop_see', 'read', `${a.device}${a.app ? ` ${a.app}` : ''}`, 'ok'); return redact(text);
  };
  add('desktop_see', 'Take a screenshot of the PC (the whole screen, or an app/window) and get it DESCRIBED by the local vision model; the image never leaves this machine. Optional: app, window_id, screen (display index), question (what to look for). In Private mode it runs directly; from a cloud engine it shows ' + OWNER + ' an approval card first (end your turn and wait).',
    { device: dev, app: { type: 'string' }, window_id: { type: 'string' }, screen: { type: 'string' }, question: { type: 'string' }, reason: { type: 'string' } }, ['device'],
    async (a, caller) => {
      if (caller.class === 'local' && !caller.forceAsk) return { text: await seeRun(a, caller) };
      if (!vision) bad('the local vision model is not configured'); if (!devices.hasCap?.(a.device, 'desktop')) bad(`${a.device} has no desktop control`);
      const args = { device: a.device, app: a.app, window_id: a.window_id, screen: a.screen, question: a.question, reason: a.reason }; dSteps([['screenshot']], D_LOOK);
      const r = await approve(caller, 'desktop_see', args, null); log(caller, 'desktop_see', 'risky', `${a.device}${a.app ? ` ${a.app}` : ''}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev };
    });
  add('desktop_act', `Operate apps on the PC through agent-desktop. steps is a list of commands (up to 10), e.g. [["click","@s1:e8"],["type","@s1:e9","hello"]]. Allowed: ${D_ACT.join(', ')}. It ALWAYS shows ${OWNER} an approval card listing every step; on Approve the steps run in order and stop at the first failure, and the output comes back to you. To only start a program or open a file, do not use this: use run_command.`,
    { device: dev, steps: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, reason: { type: 'string' } }, ['device', 'steps'],
    async (a, caller) => { dSteps(a.steps, D_ACT); dHas(a.device); const r = await approve(caller, 'desktop_act', { device: a.device, steps: a.steps, reason: a.reason }, null); log(caller, 'desktop_act', 'risky', `${a.device}: ${a.steps.length} step(s)`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; });

  // After the owner approves: the guard goes up for the batch, every step runs in order, and the first failure stops the rest.
  tools.get('desktop_act').approved = async (a, caller) => { dSteps(a.steps, D_ACT); const out = []; await devices.nodeOp(a.device, 'guard_start', { seconds: 60 + 30 * a.steps.length, label: 'Neon is driving this PC' }, 30000); try { for (const [i, st] of a.steps.entries()) { try { out.push(`${i + 1}. ${st.join(' ')}\n${await devices.desktop(a.device, st)}`); } catch (e) { out.push(`${i + 1}. ${st.join(' ')}\nFAILED: ${e.message}\n(stopped here; the remaining steps did not run)`); break; } } } finally { await devices.nodeOp(a.device, 'guard_stop', {}, 15000).catch(() => {}); } log(caller, 'desktop_act', 'approved', `${a.device}: ${a.steps.length} step(s)`, 'ok'); return redact(out.join('\n\n')).slice(0, 6000); };
  tools.get('desktop_act').say = (a) => ({ say: [`Operate apps on ${a.device} (${a.steps.length} step${a.steps.length === 1 ? '' : 's'})`, ...a.steps.map((st, i) => `${i + 1}. agent-desktop ${st.join(' ')}`)] });
  tools.get('desktop_see').approved = (a, caller) => seeRun(a, caller);
  tools.get('desktop_see').say = (a) => ({ say: [`Look at the screen on ${a.device}${a.app ? ` (${a.app})` : ''} and describe it to the cloud assistant`, 'Approve only if what is on that screen may go to a cloud model. The picture stays on this machine; only the description is sent.'] });
  tools.get('desktop_look').approved = async (a, caller) => { dHas(a.device); return (await lookRun(a, caller)).slice(0, 12000); };
  tools.get('desktop_look').say = (a) => ({ say: [`Read the apps on ${a.device}: agent-desktop ${(a.args ?? []).join(' ')}`, 'What it reads goes to the cloud assistant. Approve only if what is on that screen may go to a cloud model.'] });
}
