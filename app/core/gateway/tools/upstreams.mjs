import { mcpCall } from '../../home/mcp.mjs';
import { redact } from '../../policy/policy.mjs';
import { bad, trunc } from '../util.mjs';

// One call to an attached server, made after Neon's own rules have let it through. A failure says so, and carries the owner's hint for that
// kind of error (gateway/connections.mjs), so it is never passed on as a bare message an assistant can read as a permission limit.
export async function upstreamCall(t, args, upToken) {
  const cfg = t.upstreamCfg;
  try { return await mcpCall({ url: cfg.url, token: await upToken(cfg, t.name), name: t.upstreamName, args, timeoutMs: cfg.timeoutMs ?? 30000, session: !!cfg.session }); }
  catch (e) {
    const said = String(e?.message ?? e);
    const hints = (cfg.hints ?? []).filter((h) => new RegExp(h.when, 'i').test(said)).map((h) => h.say);
    throw Object.assign(new Error([said, `(This failed at the attached "${t.server}" server, after Neon's rules had let the call through: it is not a Private-mode limit, and switching modes will not change it.)`, ...hints].join('\n')), { tool: true, cause: e });
  }
}

export function register({ upstreams, boardInChats = false, tools, approve, log, upToken }) {
  // ---- everything that lives behind another MCP server: same names for every assistant, credentials held here
  // An upstream's token is a string, or a function that returns a fresh one (OAuth, gateway/oauth-upstream.mjs); null means nobody has signed in yet.
  // The Job Board's tools are not given to chats: a project's checklist took its place (tools/checklist.mjs). Neon's own code still
  // reads the Board directly (Home, plans, pipeline records).
  const up = Object.entries(upstreams ?? {}).filter(([server]) => server !== 'board' || boardInChats);
  for (const [server, cfg] of up) {
    for (const t of cfg.tools) {
      if (tools.has(t.name)) { console.log(`gateway: ${server}: tool ${t.name} skipped, Neon already has a tool by that name`); continue; } // an attached server never replaces one of Neon's own
      tools.set(t.name, { name: t.name, server, tier: t.tier ?? 'read', localOnly: !!t.localOnly, approve: !!t.approveIf, approveIf: t.approveIf, approveNote: t.approveNote, upstreamCfg: cfg, upstreamName: t.upstream ?? t.name, description: `${t.description ?? ''}${t.localOnly ? ' (Private mode only: it reads personal data.)' : ''}${t.approveIf ? ` (${t.approveNote ?? 'Needs the user\'s approval when it touches doors, garage or locks.'})` : ''}`.slice(0, 600), inputSchema: t.inputSchema ?? { type: 'object', properties: {} }, handler: async (a, caller) => {
        if (t.localOnly && caller.class !== 'local') { log(caller, t.name, t.tier ?? 'read', '', 'refused:personal'); bad(`refused: ${t.name} reads personal data from the phone, which only the private (local) model may see by default. Ask the user to switch to Private mode.`); }
        if (t.approveIf && new RegExp(t.approveIf, 'i').test(JSON.stringify(a ?? {}))) { const r = await approve(caller, t.name, a ?? {}, null); log(caller, t.name, 'risky', trunc(JSON.stringify(a ?? {}), 160), 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
        const text = await upstreamCall(tools.get(t.name), a ?? {}, upToken);
        log(caller, t.name, t.tier ?? 'read', trunc(JSON.stringify(a ?? {}), 160), 'ok'); return { text: redact(text).slice(0, 60000) };
      } });
    }
  }


}
