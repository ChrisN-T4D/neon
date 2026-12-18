// Synthetic memory notes, answered in the same shapes the real memory servers use.
const NOTES = [
  { docid: '#4a1f2c', file: 'vault/runbooks/pantry-backup.md', title: 'Pantry database backup',
    text: '# Pantry database backup\n\nThe pantry database is backed up every night to the loft disk.\nBackups are kept for 30 days.\nCheck the free space on the loft disk once a month.\n\n## Restore\n\nStop the pantry service first, then run:\n\n    pantryctl restore --snapshot latest --verify-checksums\n\nStart the service again afterwards.' },
  { docid: '#9c02de', file: 'vault/devices/greenhouse-hub.md', title: 'Greenhouse sensor hub',
    text: '# Greenhouse sensor hub\n\nThe greenhouse sensor hub reads soil and air sensors.\nIts web page listens on port 4718 and it reboots itself on Sundays at 03:00.' },
  { docid: '#b7713a', file: 'vault/devices/loft-disk.md', title: 'Loft disk',
    text: '# Loft disk\n\nA 4 TB disk in the loft used for nightly backups. Replace it when SMART reports reallocated sectors.' },
  { docid: '#1e88f5', file: 'vault/notes/recycling.md', title: 'Recycling pickup',
    text: '# Recycling pickup\n\nRecycling goes out every other Tuesday night.' },
];
const STOP = new Set(['the', 'and', 'for', 'what', 'how', 'with', 'that', 'this', 'from', 'are', 'does']);

const say = (text, extra = {}) => ({ content: [{ type: 'text', text }], ...extra });
const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });
const words = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g) || [];

function find(q, limit) {
  const terms = [...new Set(words(q).filter((w) => w.length > 2 && !STOP.has(w)))];
  return NOTES
    .map((n) => {
      const hay = words(`${n.title} ${n.file} ${n.text}`);
      const hits = terms.filter((t) => hay.some((h) => h === t || (t.length > 3 && (h.startsWith(t) || (h.length > 3 && t.startsWith(h)))))).length;
      return { n, hits };
    })
    .filter((x) => x.hits)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit);
}

function query(args) {
  const q = args.query || (Array.isArray(args.searches) ? args.searches.map((s) => s.query).join(' ') : '');
  if (!q) return fail("Error: provide either 'query' (plain text) or 'searches' (typed sub-queries)");
  const found = find(q, args.limit || 10);
  const results = found.map(({ n, hits }) => ({
    docid: n.docid, file: n.file, title: n.title,
    score: Math.round((hits / found[0].hits) * 100) / 100,
    context: 'vault', line: 1,
    snippet: `@@ -1,3 @@\n${n.text.split('\n').slice(0, 3).join('\n')}`,
  }));
  const lines = results.map((r) => `${r.docid} ${Math.round(r.score * 100)}% ${r.file} - ${r.title}`).join('\n');
  return say(`Found ${results.length} result${results.length === 1 ? '' : 's'} for "${q}":\n\n${lines}`, { structuredContent: { results } });
}

const lookup = (ref) => {
  const key = String(ref).replace(/(:\d+)+$/, '').replace(/^qmd:\/\//, '');
  const id = key.startsWith('#') ? key : `#${key}`;
  return NOTES.find((n) => n.docid === id || n.file === key || n.file === `vault/${key}`);
};
const resource = (n, numbered) => ({
  type: 'resource',
  resource: {
    uri: `qmd://${n.file}`, mimeType: 'text/markdown',
    text: numbered ? n.text.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n') : n.text,
  },
});

export function memoryCall(server, name, args) {
  if (server === 'neon_core') return say('No earlier messages.');
  if (name === 'query') return query(args);
  if (name === 'get') {
    const n = lookup(args.file);
    return n ? { content: [resource(n, args.lineNumbers !== false)] } : fail(`Document not found: ${args.file}`);
  }
  if (name === 'multi_get') {
    const parts = String(args.pattern || '').split(',').map((p) => p.trim().replace(/\*/g, '')).filter(Boolean);
    const hits = NOTES.filter((n) => parts.some((p) => n.file.includes(p) || n.docid === p));
    return hits.length ? { content: hits.map((n) => resource(n, args.lineNumbers !== false)) } : fail(`No files matched pattern: ${args.pattern}`);
  }
  if (name === 'status') {
    const s = { totalDocuments: NOTES.length, needsEmbedding: 0, hasVectorIndex: true, collections: [{ name: 'vault', documents: NOTES.length }] };
    return say(`QMD Index Status:\n  Total documents: ${NOTES.length}\n  Collections: vault`, { structuredContent: s });
  }
  if (name === 'memory_propose') {
    const missing = ['scope', 'title', 'body', 'agent'].filter((k) => !args[k]);
    if (missing.length) return fail(`Error: missing required argument(s): ${missing.join(', ')}`);
    return say(`Proposed (waiting for review): p-0102 "${args.title}"`);
  }
  if (name === 'memory_pending') return say('1 pending proposal:\n- p-0101 [project:home] Move the greenhouse hub to the new shelf');
  return fail(`Tool error: ${name} is not available in this test`);
}