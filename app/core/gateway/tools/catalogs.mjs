import { mcpCall } from '../../home/mcp.mjs';
import { redact } from '../../policy/policy.mjs';
import { createCatalog } from '../catalog.mjs';
import { bad, trunc } from '../util.mjs';

export function register({ catalogs, tools, add, approve, log, upToken }) {
  // ---- a big upstream behind three tools (find, describe, call) so its schemas are in no prompt (gateway/catalog.mjs). A catalog with no tools (nobody signed in yet) adds nothing.
  for (const c of Object.values(catalogs ?? {})) {
    if (!c?.tools?.length) continue;
    const cat = createCatalog({ prefix: c.prefix, label: c.label, tools: c.tools, askNote: c.askNote, approve, log, redact, trunc, bad,
      call: c.call ?? (async (name, args, tool) => mcpCall({ url: c.cfg.url, token: await upToken(c.cfg, tool), name, args, timeoutMs: c.cfg.timeoutMs ?? 30000, session: !!c.cfg.session })) });
    for (const d of cat.defs) { add(d.name, d.description, d.properties, d.required, d.handler); tools.get(d.name).server = c.label; tools.get(d.name).localOnly = !!c.localOnly; tools.get(d.name).fromCatalog = true; if (c.localOnly) tools.get(d.name).description += ' (Private mode only by default; the user can open it in Settings > Connections.)'; }
    tools.get(cat.callName).catalog = cat;
  }

}
