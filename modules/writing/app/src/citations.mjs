// Citation + house-rule checks for a document. Read-only; offline against a library snapshot.
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';

const LIB = process.env.WORKBENCH_LIBRARY || `${homedir()}/assistant-workbench/data/library/zsim.json`;
export const library = () => (existsSync(LIB) ? JSON.parse(readFileSync(LIB, 'utf8')) : { source: 'none', items: [] });

const STOP = new Set(['Section', 'Table', 'Figure', 'Spring', 'Fall', 'Summer', 'Winter', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Proposition', 'Study', 'Phase', 'Version', 'Chapter', 'Page', 'Item', 'Items', 'And', 'The', 'In', 'See', 'Of', 'For', 'DSM', 'ICD', 'Zotero', 'Claude']);
const NAME = "(?:(?:de|van|von|der|la|le|di|du)\\s+)?\\p{Lu}[\\p{L}'’\\-]+";
// "Cecil 2026", "Cecil (2026)", "Cecil et al., 2026", "Rösler & Gamer (2019)", "(Bailey, Dugard, Smith & Porges 2023)"
const RE = new RegExp(`(${NAME}(?:(?:,|\\s+&|\\s+and)\\s+${NAME})*(?:\\s+et al\\.?)?),?\\s*\\(?((?:19|20)\\d{2})[a-z]?\\b`, 'gu');
const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/^(de|van|von|der|la|le|di|du)\s+/, '');

export function extractCitations(paras) {
  const found = new Map();
  for (const p of paras) {
    const seen = new Map(); // needle -> how many times already seen in this paragraph (so the UI can jump to the right one)
    for (const m of p.text.matchAll(RE)) {
      const names = m[1].split(/,|\s&\s|\sand\s|\set al\.?/).map((s) => s.trim()).filter(Boolean);
      const first = names[0];
      if (!first || STOP.has(first) || names.every((n) => STOP.has(n))) continue;
      const year = Number(m[2]);
      if (year < 1900 || year > 2030) continue;
      const needle = m[0].trim();
      const nth = seen.get(needle.toLowerCase()) || 0; seen.set(needle.toLowerCase(), nth + 1);
      const k = `${norm(first)}|${year}`;
      const e = found.get(k) || { first, second: names[1], year, cite: `${first}${names.length > 1 || /et al/.test(m[1]) ? ' et al.' : ''} ${year}`, count: 0, paragraphs: [], occurrences: [] };
      e.count++; if (!e.paragraphs.includes(p.i)) e.paragraphs.push(p.i);
      e.occurrences.push({ paragraph: p.i, needle, nth });
      found.set(k, e);
    }
  }
  return [...found.values()];
}

export function checkCitations(paras) {
  const lib = library();
  const byFirst = new Map();
  for (const it of lib.items) { const f = norm(it.authors[0] || ''); (byFirst.get(f) || byFirst.set(f, []).get(f)).push(it); }
  const zurl = (it) => (it.lib === 'group' ? `zotero://select/groups/${it.lib_id}/items/${it.key}` : `zotero://select/library/items/${it.key}`);
  const cites = extractCitations(paras).map((c) => {
    const cands = byFirst.get(norm(c.first)) || [];
    // same first author + year, and if the text names a second author it must be on the item too (Corr 2016 is not Corr & Cooper 2016)
    const exact = cands.filter((x) => x.year === c.year && (!c.second || STOP.has(c.second) || x.authors.some((a) => norm(a) === norm(c.second))));
    const status = exact.length ? 'in_library' : cands.length ? 'year_mismatch' : 'not_in_library';
    return { ...c, status,
      matches: exact.slice(0, 4).map((x) => ({ key: x.key, title: x.title, authors: x.authors.slice(0, 3).join(', '), zotero_url: zurl(x) })),
      library_years: !exact.length && cands.length ? [...new Set(cands.map((x) => x.year))] : undefined,
      window: c.year < 2016 ? 'before_2016 (background only)' : c.year > 2026 ? 'after_2026' : 'in_window' };
  }).sort((a, b) => a.status.localeCompare(b.status) || b.count - a.count);

  const snippet = (t, i) => t.slice(Math.max(0, i - 50), i + 70).replace(/\s+/g, ' ');
  const rules = [
    { rule: 'polyvagal excluded', re: /polyvagal/gi },
    { rule: 'use "appeasement", not "fawn"', re: /\bfawn(?:ing|s|ed)?\b/gi },
  ];
  const rule_hits = [];
  for (const p of paras) for (const r of rules) { const seen = new Map(); for (const m of p.text.matchAll(r.re)) { const nth = seen.get(m[0].toLowerCase()) || 0; seen.set(m[0].toLowerCase(), nth + 1); rule_hits.push({ rule: r.rule, paragraph: p.i, snippet: snippet(p.text, m.index), needle: m[0], nth }); } }
  const count = (f) => cites.filter(f).length;
  return {
    library: `${lib.source} (${lib.items.length} items)`,
    caveat: 'Author-year pattern matching: expect a few false positives and misses. The library is the snapshot file named by WORKBENCH_LIBRARY (empty when there is none), so "not_in_library" means not in that file, not that the source is wrong.',
    summary: { citations: cites.length, in_library: count((c) => c.status === 'in_library'), not_in_library: count((c) => c.status === 'not_in_library'), year_mismatch: count((c) => c.status === 'year_mismatch'), before_2016: count((c) => c.year < 2016), rule_hits: rule_hits.length },
    citations: cites,
    rule_hits: rule_hits.slice(0, 80),
  };
}
