// Join Neon's goals to the Board by stable project/card IDs. Board remains the source of card status.
// The snapshot is for the signed-in person's Plans view; no Board text is copied to goals.json.
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const keyOf = (c) => `${c.projectId}:${c.cardId}`;
async function mapLimited(items, limit, fn) {
  const out = Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

export async function listBoardCards(call) {
  const projects = JSON.parse(await call('board_projects', {}));
  if (!Array.isArray(projects)) throw new Error('Board projects response is unreadable');
  const groups = await mapLimited(projects.filter((p) => p?.id), 4, async (project) => {
    const out = [];
    let offset = 0;
    for (let page = 0; page < 100; page++) {
      const rows = JSON.parse(await call('board_list_cards', { project: project.id, offset, descriptionChars: 1, summaryChars: 1 }));
      if (!Array.isArray(rows)) throw new Error('Board cards response is unreadable');
      const more = rows.find((c) => c?.more === true);
      for (const c of rows) if (c?.id) out.push({ projectId: project.id, cardId: c.id, title: c.title, columnId: c.columnId, agentStatus: c.agentStatus ?? null, project: project.name });
      if (!more) break;
      if (!Number.isSafeInteger(more.nextOffset) || more.nextOffset <= offset) throw new Error('Board cards pagination did not advance');
      offset = more.nextOffset;
      if (page === 99) throw new Error('Board cards pagination exceeded 100 pages');
    }
    return out;
  });
  return groups.flat();
}

// Home needs statuses only for cards already linked to an objective. Avoid scanning every Board page on each Home refresh.
export async function listLinkedBoardCards(call, goals) {
  const refs = [...new Map(goals.flatMap((g) => g.objectives.flatMap((o) => (o.cards ?? []).flatMap((c) => [c, ...(c.children ?? [])]))).map((r) => [keyOf(r), r])).values()];
  if (!refs.length) return [];
  const projects = JSON.parse(await call('board_projects', {}));
  if (!Array.isArray(projects)) throw new Error('Board projects response is unreadable');
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const rows = await mapLimited(refs, 4, async (ref) => {
    if (!names.has(ref.projectId)) return null; // project was removed
    let answer;
    try { answer = JSON.parse(await call('board_list_cards', { project: ref.projectId, card: ref.cardId, descriptionChars: 1, summaryChars: 1 })); }
    catch (e) {
      if (/no card starting|no card .* on that board/i.test(String(e.message || e))) return null;
      throw e;
    }
    const c = Array.isArray(answer) ? answer.find((x) => x.id === ref.cardId) : null;
    return c ? { projectId: ref.projectId, cardId: c.id, title: c.title, columnId: c.columnId, agentStatus: c.agentStatus ?? null, project: names.get(ref.projectId) } : null;
  });
  return rows.filter(Boolean);
}

// One linked card as the Plans view shows it: Board status when known, a placeholder when not. A parent card also carries
// its `children` (each a normal joined card) and the roll-up `progress: { done, total }` (children in Done / children linked).
// A card without children has neither field.
function joinCard(ref, byId, boardAvailable, seen) {
  seen.add(keyOf(ref));
  const card = byId.get(keyOf(ref)) ?? { projectId: ref.projectId, cardId: ref.cardId, title: boardAvailable ? 'Card no longer on Board' : 'Card status unavailable', columnId: null, agentStatus: null, project: ref.projectId, missing: boardAvailable, unavailable: !boardAvailable };
  if (!ref.children?.length) return { ...card };
  const children = ref.children.map((k) => joinCard({ projectId: k.projectId, cardId: k.cardId }, byId, boardAvailable, seen));
  return { ...card, children, progress: { done: children.filter((k) => k.columnId === 'done').length, total: children.length } };
}

export function joinGoalsCards(goals, current, boardAvailable) {
  const byId = new Map(current.map((c) => [keyOf(c), c]));
  const linked = new Set();
  const joined = goals.map((g) => ({ ...g, objectives: g.objectives.map((o) => ({ ...o, cards: (o.cards ?? []).map((ref) => joinCard(ref, byId, boardAvailable, linked)) })) }));
  return { goals: joined, unlinked: current.filter((c) => !linked.has(keyOf(c))), boardAvailable };
}

export function createPlansBoard({ store, board = null, audit = () => {} }) {
  const cards = async () => {
    if (!board) throw bad('Job Board is not connected', 503);
    return listBoardCards(board);
  };
  return {
    async snapshot() {
      const goals = store.list({ status: 'all' });
      let current = [], boardAvailable = false;
      try { current = await cards(); boardAvailable = true; } catch { /* show saved links while the Board is unavailable */ }
      return joinGoalsCards(goals, current, boardAvailable);
    },
    // With parentCardId the card becomes a child of that card (in parentProjectId, default the card's own project),
    // which must already be linked to the objective.
    async link({ goal, objective, projectId, cardId, parentProjectId, parentCardId } = {}, actor = 'owner') {
      const ref = { projectId, cardId };
      const current = await cards();
      if (!current.some((c) => keyOf(c) === keyOf(ref))) throw bad('Board card was not found in that project', 404);
      const parent = parentCardId ? { projectId: parentProjectId ?? projectId, cardId: parentCardId } : null;
      const result = parent ? store.linkChild(goal, objective, parent, ref) : store.linkCard(goal, objective, ref);
      audit({ at: new Date().toISOString(), actor, op: parent ? 'plans.link-child' : 'plans.link', target: `${goal}/${objective}/${parent ? `${keyOf(parent)}/` : ''}${projectId}/${cardId}` });
      return { ok: true, objective: result };
    },
    unlink({ goal, objective, projectId, cardId, parentProjectId, parentCardId } = {}, actor = 'owner') {
      const parent = parentCardId ? { projectId: parentProjectId ?? projectId, cardId: parentCardId } : null;
      const result = parent ? store.unlinkChild(goal, objective, parent, { projectId, cardId }) : store.unlinkCard(goal, objective, { projectId, cardId });
      audit({ at: new Date().toISOString(), actor, op: parent ? 'plans.unlink-child' : 'plans.unlink', target: `${goal}/${objective}/${parent ? `${keyOf(parent)}/` : ''}${projectId}/${cardId}` });
      return { ok: true, objective: result };
    },
    // Child lookup: one parent card of an objective, its child cards joined to Board status, and the x/y roll-up.
    async children({ goal, objective, projectId, cardId } = {}) {
      const kids = store.children(goal, objective, { projectId, cardId });
      let current = [], boardAvailable = false;
      try { current = await cards(); boardAvailable = true; } catch { /* the saved links are still listed */ }
      const joined = joinCard({ projectId, cardId, children: kids }, new Map(current.map((c) => [keyOf(c), c])), boardAvailable, new Set());
      const { children = [], progress = { done: 0, total: 0 }, ...parent } = joined;
      return { parent, children, progress, boardAvailable };
    },
  };
}
