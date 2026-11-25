import { MAX_MINUTES, SCOPES, validateGrant } from '../../policy/elevation.mjs';
import { bad } from '../util.mjs';

export function register({ asks, now, elevation, add, CODE_NOTE, approve, codeRequired, elevationText, log }) {
  // ---- admin elevation (gateway/elevation.mjs). An assistant can see it, ASK for it and end it; only the user's tap on the card (or their own sign-in, a route in
  // session/server.mjs) starts one. There is deliberately no tool that grants.
  if (elevation) {
    add('elevation_status', 'Is admin elevation on? The user can lift some walls for a few minutes (code and logs, or secrets as well). Says what is lifted, until when, and what is never lifted.', {}, [], async () => ({ text: elevationText() }));
    add('request_elevation', `Ask the user for timed admin elevation when a wall blocks work they asked for (editing the shell's own code, reading a tool result saved under ~/.claude, ...). It puts an approval card in front of them that says exactly what would be lifted and for how long; only their Approve starts it. Scopes: "code" (code and logs; the narrow one) or "secrets" (also secret files; token values in what you read stay masked). minutes: 1-${MAX_MINUTES}, default 30. Say in "reason" what you need it for. Ask for the narrowest scope and the shortest time that does the job, then end your turn.`,
      { scopes: { type: 'array', items: { type: 'string', enum: Object.keys(SCOPES).filter((s) => s !== 'unattended') } }, minutes: { type: 'integer' }, reason: { type: 'string' } }, ['scopes', 'reason'],
      async (a, caller) => {
        if (a.scopes?.includes('unattended')) bad('Start unattended work yourself with the Admin button; an assistant cannot request it.'); // it has a deadline and only the signed-in owner can set it
        let g; try { g = validateGrant(a); } catch (e) { bad(e.message); }
        if (!g.reason) bad('say in "reason" what the elevation is for');
        if (!asks) bad('approval cards are not available on this shell');
        if (elevation.active(g.scopes[0])) return { text: `Already on. ${elevationText()} If you need longer, tell the user.` };
        if (codeRequired()) return { text: `Admin elevation needs the user's authorization code, so there is no approval card for it. Tell them in a sentence what you need (${g.scopes[0]}, about ${g.minutes} min) and why: ${g.reason}. ${CODE_NOTE} Then stop and wait for their next message.` };
        const r = await approve(caller, 'elevation_grant', g, null); log(caller, 'request_elevation', 'elevation', `${g.scopes.join('+')} ${g.minutes} min: ${g.reason}`, 'asked', { askId: r.ev.id });
        return { text: r.text, ev: r.ev };
      });
    add('end_elevation', 'End admin elevation now. It also ends by itself at its time; end it as soon as the work that needed it is done.', {}, [], async (a, caller) => { elevation.revoke({ actor: caller.user, via: 'assistant' }); return { text: elevationText() }; });
  }

}
