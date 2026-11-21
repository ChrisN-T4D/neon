import { mcpCall } from '../../home/mcp.mjs';
import { redact } from '../../policy/policy.mjs';
import { bad, trunc } from '../util.mjs';

export function register({ upstreams, tools, approve, log, upToken }) {
  // ---- everything that lives behind another MCP server: same names for every assistant, credentials held here
  // An upstream's token is a string, or a function that returns a fresh one (OAuth, gateway/oauth-upstream.mjs); null means nobody has signed in yet.
  const up = Object.entries(upstreams ?? {});
  for (const [server, cfg] of up) {
    for (const t of cfg.tools) {
      if (tools.has(t.name)) { console.log(`gateway: ${server}: tool ${t.name} skipped, Neon already has a tool by that name`); continue; } // an attached server never replaces one of Neon's own
      tools.set(t.name, { name: t.name, server, tier: t.tier ?? 'read', localOnly: !!t.localOnly, approve: !!t.approveIf, approveIf: t.approveIf, approveNote: t.approveNote, upstreamCfg: cfg, upstreamName: t.upstream ?? t.name, description: `${t.description ?? ''}${t.localOnly ? ' (Private mode only: it reads personal data.)' : ''}${t.approveIf ? ` (${t.approveNote ?? 'Needs the user\'s approval when it touches doors, garage or locks.'})` : ''}`.slice(0, 600), inputSchema: t.inputSchema ?? { type: 'object', properties: {} }, handler: async (a, caller) => {
        if (t.approveIf && new RegExp(t.approveIf, 'i').test(JSON.stringify(a ?? {}))) { const r = await approve(caller, t.name, a ?? {}, null); log(caller, t.name, 'risky', trunc(JSON.stringify(a ?? {}), 160), 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
        if (t.localOnly && caller.class !== 'local') { log(caller, t.name, t.tier ?? 'read', '', 'refused:personal'); bad(`refused: ${t.name} reads personal data from the phone, which only the private (local) model may see by default. Ask the user to switch to Private mode.`); }
        const text = await mcpCall({ url: cfg.url, token: await upToken(cfg, t.name), name: t.upstream ?? t.name, args: a ?? {}, timeoutMs: cfg.timeoutMs ?? 30000, session: !!cfg.session });
        log(caller, t.name, t.tier ?? 'read', trunc(JSON.stringify(a ?? {}), 160), 'ok'); return { text: redact(text).slice(0, 60000) };
      } });
    }
  }


}
