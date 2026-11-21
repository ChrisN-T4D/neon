// Canvas rubric CSV (Rubrics > Export) -> a rubric the grader can use. Same file Canvas imports, so criteria and levels match Canvas.
// Columns: Rubric Name, Criteria Name, Criteria Description, Criteria Enable Range, then repeating (Rating Name, Rating Description, Rating Points).

/** Small RFC 4180 reader: quoted cells, doubled quotes, line breaks inside cells. */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false; const t = String(text).replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}
const num = (s) => { const t = String(s ?? '').trim(); if (t === '') return null; const n = Number(t); return Number.isFinite(n) ? n : null; };

/** -> [{ name, criteria: [{ name, description, ratings: [{ name, description, points }], max }], total }] in file order */
export function parseCanvasRubricCsv(text) {
  const rows = parseCsv(text); if (rows.length < 2) throw Object.assign(new Error('That file has no rubric rows.'), { status: 400 });
  const head = rows[0].map((h) => h.trim().toLowerCase());
  if (head[0] !== 'rubric name' || !head.includes('criteria name') || !head.includes('rating points')) throw Object.assign(new Error('This does not look like a Canvas rubric export (expected Rubric Name, Criteria Name, … columns).'), { status: 400 });
  const out = new Map();
  for (const r of rows.slice(1)) {
    const name = (r[0] || '').trim(); if (!name) continue;
    const ratings = [];
    for (let i = 4; i + 2 < r.length + 1; i += 3) { const pts = num(r[i + 2]); if (pts == null && !(r[i] || '').trim()) continue; ratings.push({ name: (r[i] || '').trim(), description: (r[i + 1] || '').trim(), points: pts ?? 0 }); }
    if (!out.has(name)) out.set(name, { name, criteria: [], total: 0 });
    const rub = out.get(name);
    const max = ratings.length ? Math.max(...ratings.map((x) => x.points)) : 0;
    rub.criteria.push({ name: (r[1] || '').trim(), description: (r[2] || '').trim(), ratings: ratings.sort((a, b) => b.points - a.points), max });
    rub.total = Math.round(rub.criteria.reduce((s, c) => s + c.max, 0) * 100) / 100;
  }
  return [...out.values()];
}

/** The text the grader reads: every criterion with its maximum, what it asks for, and what each level looks like. */
export function rubricToText(rub, notes = []) {
  return rub.criteria.map((c, i) => `${c.name} (${c.max} points)${c.description ? `: ${c.description}` : ''}\n` + c.ratings.map((r) => `  - ${r.name || 'Level'} (${r.points} points)${r.description ? `: ${r.description}` : ''}`).join('\n')
    + (String(notes[i] || '').trim() ? `\n  INSTRUCTOR'S SCORING NOTE for this criterion (follow it): ${String(notes[i]).trim()}` : '')).join('\n\n');
}
