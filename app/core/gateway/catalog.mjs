// A large upstream MCP server (Money Matters offers 236 tools, about 74k tokens of schemas) behind THREE gateway tools, so the list sits in no prompt:
//   <prefix>_find({query})      names and one-line descriptions, each marked read or ask
//   <prefix>_describe({tool})   one tool's full description and input schema
//   <prefix>_call({tool, args, reason})
// The server's own annotations decide how a tool is treated: readOnlyHint (and not destructive) runs directly; anything else, including a tool with no
// annotations, raises an approval card showing the tool and its arguments, and runs only after the user approves; a tool that deletes (destructiveHint, or "delete" in its
// name) is never callable, whatever the card says. Same rules for every engine. The upstream credential stays in the gateway.
const DELETEY = /(^|_)delete(_|$)/i;
export const kindOf = (t) => {
  const a = t.annotations ?? {};
  if (a.destructiveHint === true || DELETEY.test(t.name)) return 'blocked';
  return a.readOnlyHint === true ? 'read' : 'ask';
};
const first = (s, n) => String(s ?? '').split('\n')[0].trim().slice(0, n);

export function createCatalog({ prefix, label, tools, askNote, call, approve, log, redact, trunc, bad }) {
  const index = new Map(tools.map((t) => [t.name, { name: t.name, description: t.description ?? '', inputSchema: t.inputSchema ?? { type: 'object', properties: {} }, kind: kindOf(t) }]));
  const visible = [...index.values()].filter((t) => t.kind !== 'blocked');
  const callName = `${prefix}_call`;
  const lookup = (name) => {
    const t = typeof name === 'string' ? index.get(name) : null;
    if (!t) bad(`${label} has no tool "${String(name).slice(0, 60)}". Use ${prefix}_find to look for one.`);
    if (t.kind === 'blocked') bad(`${label}'s "${t.name}" deletes data, and Neon is not allowed to run it. The user does that themselves in the app.`);
    return t;
  };
  const needObj = (a) => { if (a != null && (typeof a !== 'object' || Array.isArray(a))) bad('args must be an object'); return a ?? {}; };

  const defs = [
    { name: `${prefix}_find`, description: `Find ${label} tools by words in their name or description (e.g. "transactions search", "budget plan", "net worth"). Each line says whether the tool only reads (runs at once) or changes data (waits for the user's approval). With no query it lists every tool name. Then ${prefix}_describe for the arguments and ${prefix}_call to run one.`,
      properties: { query: { type: 'string' } }, required: [],
      handler: async (a) => {
        const words = String(a?.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) { const g = (k) => visible.filter((t) => t.kind === k).map((t) => t.name).join(' '); return { text: `${visible.length} tools.\nREAD (run at once): ${g('read')}\nASK (need the user's approval): ${g('ask')}` }; }
        const hit = visible.filter((t) => words.every((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)));
        return { text: hit.length ? `${hit.slice(0, 25).map((t) => `${t.name} [${t.kind}] ${first(t.description, 110)}`).join('\n')}${hit.length > 25 ? `\n(${hit.length - 25} more; narrow the query)` : ''}` : `No ${label} tool matches "${a.query}". Try fewer or different words, or ${prefix}_find with no query.` };
      } },
    { name: `${prefix}_describe`, description: `The full description and input schema of one ${label} tool, from ${prefix}_find.`,
      properties: { tool: { type: 'string' } }, required: ['tool'],
      handler: async (a) => { const t = lookup(a?.tool); return { text: trunc(JSON.stringify({ name: t.name, kind: t.kind === 'read' ? 'read (runs at once)' : 'changes data (needs the user\'s approval)', description: t.description, inputSchema: t.inputSchema }, null, 1), 9000) }; } },
    { name: callName, description: `Run a ${label} tool by name with its arguments (see ${prefix}_describe). A tool that only reads runs at once; one that changes data raises an approval card and does nothing until the user approves, so end your turn after asking. Give a short "reason" for a change so the card explains it. Deleting is not available.`,
      properties: { tool: { type: 'string' }, args: { type: 'object' }, reason: { type: 'string', description: 'why, shown on the approval card for a change' } }, required: ['tool'],
      handler: async (a, caller) => {
        const t = lookup(a?.tool), args = needObj(a?.args);
        if (t.kind === 'ask') { const r = await approve(caller, callName, { tool: t.name, args, reason: typeof a.reason === 'string' ? a.reason.slice(0, 200) : undefined }, null); log(caller, callName, 'risky', trunc(`${t.name} ${JSON.stringify(args)}`, 160), 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
        const text = await call(t.name, args, callName);
        log(caller, callName, 'read', trunc(`${t.name} ${JSON.stringify(args)}`, 160), 'ok'); return { text: redact(text).slice(0, 60000) };
      } },
  ];
  return {
    defs, callName, size: index.size,
    // 'read', 'ask' or 'blocked' (Settings > Connections decides read and change permissions per tool from this)
    kind: (name) => index.get(name)?.kind,
    // the card's words
    say(a) { const t = index.get(a?.tool); return [`${label}: ${a?.tool}(${trunc(JSON.stringify(a?.args ?? {}), 300)})`, ...(t ? [first(t.description, 160)] : []), askNote]; },
    // after the user approved: validated again, so an approval never reaches a deleting tool or a name that is not offered
    // opts.auto: no card was shown ("don't ask" in Settings > Connections), so the result is as long as a direct call's
    async runApproved(a, caller, opts = {}) {
      const t = lookup(a?.tool), args = needObj(a?.args);
      const text = await call(t.name, args, callName); log(caller, callName, 'approved', trunc(`${t.name} ${JSON.stringify(args)}`, 160), 'ok');
      return `Done.\n${redact(text).slice(0, opts.auto ? 60000 : 4000)}`;
    },
  };
}
