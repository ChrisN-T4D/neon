import { redact } from '../../policy/policy.mjs';
import { trunc } from '../util.mjs';

// ---- the Room organizer module (gateway/roomorg.mjs): thin tools over modules/roomorg/roomorg.py; how to use them is its room-organizer skill.
// Tools that return inventory text are `gated`: a cloud engine gets an approval card first (the skill: a cloud engine sees only text the owner
// approved); the private model reads directly. Photos never leave the machine: only the local model looks at them (see_photo.py).
export function register({ roomorg, add, tools, approve, log }) {
  if (!roomorg) return;
  for (const rt of roomorg.tools) {
    add(rt.name, rt.description, rt.properties, rt.required, async (a, caller) => {
      const what = trunc(rt.audit?.(a ?? {}) ?? '', 120);
      if (rt.gated && caller.class !== 'local') { const r = await approve(caller, rt.name, a ?? {}, null); log(caller, rt.name, 'risky', what, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
      const out = await rt.run(a ?? {}); log(caller, rt.name, rt.gated ? 'read' : 'safe', what, 'ok');
      return { text: redact(out).slice(0, 60000) };
    });
    if (!rt.gated) continue;
    tools.get(rt.name).approved = async (a, caller) => { const r = await rt.run(a ?? {}); log(caller, rt.name, 'approved', trunc(rt.audit?.(a ?? {}) ?? '', 120), 'ok'); return `Done.\n${redact(r).slice(0, 6000)}`; };
    tools.get(rt.name).say = (a) => ({ say: [`Show the cloud assistant text from the room organizer: ${rt.name === 'roomorg_export' ? `the inventory of "${a.room}"` : 'inventory items'} (${trunc(JSON.stringify(a ?? {}), 200)})`, 'Text only: photos never leave this machine. Approve only if you are comfortable with this text going to a cloud model.'] });
  }
}
