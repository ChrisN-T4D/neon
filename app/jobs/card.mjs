// One Board card per report, kept up to date in place: a job finds the card with its exact title on the chosen board (any column but done) and
// rewrites it, or creates it in the backlog. The board is created the first time it is needed. `board(name, args)` is the Board's MCP call (text reply).
const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };
const listOf = (t) => { const v = parse(t); return Array.isArray(v) ? v : v?.cards ?? []; };

export async function allCards(board, project, { descriptionChars = 200 } = {}) {
  const out = [];
  for (let offset = 0, i = 0; i < 20; i++) {
    const page = listOf(await board('board_list_cards', { project, limit: 200, offset, descriptionChars }));
    const more = page.find((c) => c?.more); out.push(...page.filter((c) => c && !c.more));
    if (!more) break; offset = more.nextOffset;
  }
  return out;
}

export async function projects(board) { return parse(await board('board_projects', {})) ?? []; }

export async function ensureCard(board, project, title, text, priority = 'medium', { now = new Date() } = {}) {
  let found = (await projects(board)).find((p) => p.name === project);
  if (!found) { await board('board_create_project', { name: project }); found = (await projects(board)).find((p) => p.name === project); }
  // By id: a project name that is part of another's ("Neon" / "Neon workbench", alias "neon") is ambiguous to the Board.
  const ref = found?.id ?? project;
  const description = `${text}\n\n_Updated ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC by Neon's schedule._`;
  const card = (await allCards(board, ref)).find((c) => c.title === title && c.columnId !== 'done');
  if (card) { await board('board_update_card', { card: card.id, description, priority }); return 'updated'; }
  await board('board_create_card', { project: ref, title, description, priority, profile: 'Ops' });
  return 'created';
}

// The settings field every reporting job shares.
export const PROJECT_FIELD = { key: 'project', label: 'Board for the report card', type: 'text', default: 'Neon', maxLength: 80 };
