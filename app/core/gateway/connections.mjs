// Connections: extra MCP servers you attach to Neon (a device registry, a finance service, anything that speaks MCP). Written by hand in
// config/modules.json:
//   "connections": { "servers": { "<name>": { "url": "http://host:port/mcp", "token": "<name in Settings > Tokens>", "session": true, "timeoutMs": 60000,
//                                    "tools": { "<tool>": { "as": "<new name>", "tier": "read|safe|confirm", "approveIf": "<regex>", "approveNote": "...", "localOnly": true } } } } }
// Only the tools listed are offered (the list is the wall), each under the same gateway rules as Neon's own: read and safe run, confirm and
// approveIf ask the owner, localOnly keeps it to Private mode. A token is never written here, only the name it was saved under.
const NAME = /^[a-z][a-z0-9-]{1,30}$/, TOOL = /^[A-Za-z0-9_.-]{1,80}$/, AS = /^[a-z][a-z0-9_]{1,60}$/;

// -> { servers: [{ name, cfg, allow }], problems: [] }. `reserved`: upstream names Neon already uses.
export function connectionList(settings = {}, { tokenOf = () => null, reserved = [] } = {}) {
  const servers = [], problems = [];
  for (const [name, c] of Object.entries(settings?.servers ?? {})) {
    const where = `connection ${name}`;
    if (!NAME.test(name) || reserved.includes(name)) { problems.push(`${where}: the name must be lowercase letters, digits and dashes, and not one Neon uses (${reserved.join(', ')})`); continue; }
    let url; try { url = new URL(c?.url); } catch { problems.push(`${where}: url is not a URL`); continue; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) { problems.push(`${where}: url must be http(s) with no credentials in it`); continue; }
    const allow = {};
    for (const [tool, t = {}] of Object.entries(c.tools ?? {})) {
      const bad = !TOOL.test(tool) ? 'bad tool name' : t.as != null && !AS.test(t.as) ? 'as must be lowercase_with_underscores' : !['read', 'safe', 'confirm'].includes(t.tier ?? 'read') ? 'tier is read, safe or confirm' : null;
      if (bad) { problems.push(`${where}: ${tool}: ${bad}`); continue; }
      if (t.approveIf != null) { try { new RegExp(String(t.approveIf)); } catch { problems.push(`${where}: ${tool}: approveIf is not a valid pattern`); continue; } }
      allow[tool] = { ...(t.as ? { as: t.as } : {}), tier: t.tier ?? 'read', ...(t.tier === 'confirm' && t.approveIf == null ? { approveIf: '.' } : {}), ...(t.approveIf != null ? { approveIf: String(t.approveIf) } : {}),
        ...(t.approveNote ? { approveNote: String(t.approveNote).slice(0, 200) } : {}), ...(t.localOnly ? { localOnly: true } : {}) };
    }
    if (!Object.keys(allow).length) { problems.push(`${where}: no tools listed, so nothing would be offered`); continue; }
    const token = c.token ? tokenOf(String(c.token)) : null;
    if (c.token && !token) problems.push(`${where}: no token saved as "${c.token}" yet (Settings > Tokens, then restart); trying without one`);
    servers.push({ name, allow, cfg: { url: url.href, token: token ?? null, session: c.session !== false, timeoutMs: Math.min(Math.max(Number(c.timeoutMs) || 30000, 1000), 300000) } });
  }
  return { servers, problems };
}

/** Names required by configured connections, without accessing their values. */
export function connectionTokenWants(settings = {}) {
  const wants = Object.create(null);
  for (const [name, cfg] of Object.entries(settings?.servers ?? {})) {
    const key = cfg?.token;
    if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(key)) continue;
    (wants[key] ??= []).push(`Connection: ${name}`);
  }
  return wants;
}
