// show_diagram: the assistant draws a brainstorm / mind map beside the chat. It publishes a diagram.set event; the shell's chat page renders it
// (web/stage.js). The shape is a tree: one root, every other node names its parent. The shell checks the shape; the drawing is its own.
const bad = (m) => { throw Object.assign(new Error(m), { tool: true }); };
const clean = (t, max) => String(t ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const MAX_NODES = 60, MAX_DEPTH = 7;

export const DIAGRAM_TOOL = {
  name: 'show_diagram',
  description: 'Draw a brainstorm, mind map or outline beside the chat as a tree the user can read at a glance and click. Give one root node (no parent) and every other node with its parent id. Short labels (under 80 characters), at most 60 nodes and 7 levels deep. Calling it again replaces the drawing, so send the whole tree each time. Do not put student names, grades or paper text in it.',
  inputSchema: { type: 'object', properties: {
    title: { type: 'string', description: 'Short title of the drawing' },
    nodes: { type: 'array', maxItems: MAX_NODES, items: { type: 'object', properties: {
      id: { type: 'string', description: 'Letters, digits, - or _, up to 40 characters, unique' },
      label: { type: 'string' }, parent: { type: 'string', description: 'id of the parent; leave out for the root' },
      note: { type: 'string', description: 'Optional one-line detail shown on hover' } }, required: ['id', 'label'] } } }, required: ['nodes'] },
};

export function buildDiagram(args, who, now = new Date()) {
  const raw = args?.nodes; if (!Array.isArray(raw) || !raw.length) bad('nodes must be a non-empty list');
  if (raw.length > MAX_NODES) bad(`at most ${MAX_NODES} nodes`);
  const nodes = [], ids = new Set();
  for (const n of raw) {
    const id = String(n?.id ?? ''); if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) bad(`bad node id "${id.slice(0, 20)}"`);
    if (ids.has(id)) bad(`duplicate node id "${id}"`); ids.add(id);
    const label = clean(n.label, 80); if (!label) bad(`node "${id}" needs a label`);
    const parent = n.parent == null || n.parent === '' ? null : String(n.parent), note = clean(n.note, 200);
    nodes.push({ id, label, parent, ...(note ? { note } : {}) });
  }
  const roots = nodes.filter((n) => n.parent === null); if (roots.length !== 1) bad(`there must be exactly one root (a node without a parent); found ${roots.length}`);
  const by = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    let d = 0, cur = n; const seen = new Set();
    while (cur.parent !== null) { if (!by.has(cur.parent)) bad(`node "${cur.id}" has an unknown parent "${cur.parent}"`); if (seen.has(cur.id)) bad('the tree has a loop'); seen.add(cur.id); cur = by.get(cur.parent); if (++d > MAX_DEPTH) bad(`too deep (more than ${MAX_DEPTH} levels)`); }
  }
  const title = clean(args.title, 80);
  return { v: 1, id: `dia-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at: now.toISOString(), workspace: 'chat', type: 'diagram.set',
    actor: { kind: 'agent', id: who.user, class: who.class }, dataClass: 'normal', data: { ...(title ? { title } : {}), nodes } };
}
