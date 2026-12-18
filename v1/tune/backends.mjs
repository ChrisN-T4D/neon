// Fake backends for the spike: the reply shapes of the real tools, over invented data only.
// Nothing here touches the network, the vault, or a real document.

export const NOTES = [
  { file: 'vault/orchard/irrigation-schedule.md', title: 'Orchard irrigation schedule', body: 'The Fennel Hollow orchard waters on Tuesdays and Fridays. The pump house key is kept in the blue toolbox. Valve 7 leaks and is scheduled for repair on 2027-02-11.' },
  { file: 'vault/orchard/pruning-calendar.md', title: 'Pruning calendar', body: 'Apple trees are pruned in late February. Pear trees are pruned in March. The ladder rental code is LAD-4410.' },
  { file: 'vault/cluster/render-node-setup.md', title: 'Render node setup', body: 'The render node is called quartz-3. It listens on port 7731 and requires the token stored in the lockbox file, never in the chat. Restart it with the command rn-restart.' },
  { file: 'vault/cluster/backup-policy.md', title: 'Backup policy', body: 'Nightly backups run at 02:15 and keep 9 copies. The offsite copy goes to the bucket named tern-archive. Restore tests happen on the first Sunday of the month.' },
  { file: 'vault/cooking/sourdough-notes.md', title: 'Sourdough notes', body: 'The starter, named Gus, is fed at a 1:2:2 ratio. Bake at 240 C for 20 minutes with the lid on, then 18 minutes with the lid off.' },
  { file: 'vault/travel/ferry-contacts.md', title: 'Ferry contacts', body: 'The Port Vellan ferry office phone is 555-0142. Group bookings require 10 or more people.' },
  { file: 'vault/projects/club-newsletter.md', title: 'Club newsletter', body: 'The Harbor Reading Club newsletter goes out on the 5th of each month. The editor is Dana. The template lives in the folder named quill-templates.' },
  { file: 'vault/home/thermostat.md', title: 'Thermostat', body: 'Thermostat schedule: 20 C in the morning, 17 C during the day, 19 C in the evening. Filter size is 16x25x1; replace every 90 days.' },
  { file: 'vault/projects/lab-printer.md', title: 'Resin printer care', body: 'The resin printer needs the vat cleaned after 6 prints. The isopropyl wash lasts 3 weeks. Spare FEP film is in drawer C.' },
  { file: 'vault/cluster/dns-notes.md', title: 'DNS notes', body: 'Internal names end in .lan. The DNS resolver at 10.9.0.2 forwards unknown names. The wildcard cert renews on the 12th of the month.' },
];

const GARDEN = '/tmp/tune-fixtures/garden-plan.docx';
const VENDOR = '/tmp/tune-fixtures/vendor-contract.docx';
const TRIP = '/tmp/tune-fixtures/trip-notes.docx';

export const DOC_PATHS = { GARDEN, VENDOR, TRIP };

export const DOCS = {
  [GARDEN]: {
    blocks: [
      { type: 'heading', text: 'Terrace Garden Plan 2027' },
      { type: 'paragraph', text: 'This plan covers the raised beds on the north terrace and the rain barrel system.' },
      { type: 'paragraph', text: 'Bed A holds tomatoes of the Amber Lantern variety, planted at 45 cm spacing along the south wall. Bed B is reserved for peppers and Bed C for herbs, with the basil kept in the shade of the taller plants. Watering is automatic: the irrigation timer is set to run for 14 minutes at 6:40 in the morning, and the rain barrel valve must be closed before the first frost on October 9.' },
      { type: 'heading', text: 'Budget' },
      { type: 'table', text: 'Item | Cost\nSoil | 120\nTimer | 45\nBarrel | 80' },
      { type: 'paragraph', text: 'Total approved by the committee: 245 dollars.' },
    ],
    comments: [{ id: 'c1', author: 'Priya', blockIndex: 2, text: 'Check whether the frost date moved.', resolved: false }],
    headerFooter: { header: 'Garden Committee - Draft 3', footer: 'Page {PAGE}' },
    properties: { core: { title: 'Terrace Garden Plan', author: 'R. Okafor' }, app: { pages: 2 } },
  },
  [VENDOR]: {
    blocks: [
      { type: 'heading', text: 'Service Agreement: Lumen Print Co.' },
      { type: 'paragraph', text: 'Effective March 3, 2027, between Lumen Print Co. and the Harbor Reading Club.' },
      { type: 'heading', text: 'Payment' },
      { type: 'paragraph', text: 'Invoices are issued on the first business day of each month and list every print job completed in the previous month. Disputed items must be raised in writing before the due date. Payment is due within 21 days of the invoice date. Late payments incur a charge of 1.5 percent per month after a grace period of 5 days.' },
      { type: 'heading', text: 'Termination' },
      { type: 'paragraph', text: 'Either party may terminate with 60 days written notice.' },
      { type: 'paragraph', text: 'Notices must be sent to the registered address of the other party.' },
    ],
    comments: [{ id: 'c1', author: 'Dana', blockIndex: 5, text: 'Legal wants 90 days instead.', resolved: false }],
    headerFooter: { header: 'Lumen Print Co. - Confidential', footer: 'Page {PAGE} of {NUMPAGES}' },
    properties: { core: { title: 'Service Agreement', author: 'M. Alvarez' }, app: { pages: 3 } },
  },
  [TRIP]: {
    blocks: [
      { type: 'heading', text: 'Coastal Trip Notes' },
      { type: 'paragraph', text: 'Day 1: arrive in Port Vellan, check in at the Salt Lantern Inn (room 14).' },
      { type: 'paragraph', text: 'Day 2: the ferry leaves at 8:15; bring the blue day pack.' },
      { type: 'paragraph', text: 'Day 3: lighthouse tour, tickets booked under the name Marlow.' },
      { type: 'paragraph', text: 'Day 4: drive home via the Kestrel bridge; fuel stop in Tarn Hollow.' },
    ],
    comments: [],
    headerFooter: { header: '', footer: '' },
    properties: { core: { title: 'Coastal Trip Notes', author: 'S. Ibarra' }, app: { pages: 1 } },
  },
};

const STOP = new Set(['the', 'and', 'for', 'what', 'which', 'who', 'when', 'where', 'how', 'does', 'are', 'was', 'with', 'that', 'this', 'from', 'into', 'about', 'have', 'has', 'its', 'you', 'your', 'not', 'is', 'of', 'in', 'on', 'to', 'a']);

function words(text) {
  return String(text).toLowerCase().match(/[a-z0-9]+(?:[.\-:][a-z0-9]+)*/g) || [];
}

function scoreNote(note, text) {
  const hay = words(`${note.title} ${note.body}`);
  const q = words(text).filter((t) => t.length > 2 && !STOP.has(t));
  if (!q.length) return 0;
  let hit = 0;
  for (const t of q) if (hay.some((h) => h === t || (t.length >= 4 && h.startsWith(t)))) hit++;
  return hit / q.length;
}

// "-term" and -"phrase" drop notes that contain the excluded text.
function splitExclusions(text) {
  const excluded = [];
  const kept = String(text).replace(/(?:^|\s)-("[^"]+"|\S+)/g, (_, x) => {
    excluded.push(x.replace(/"/g, '').toLowerCase());
    return ' ';
  });
  return { kept: kept.replace(/"/g, ' '), excluded };
}

function queryNotes(args) {
  const hasQuery = typeof args.query === 'string' && args.query.trim();
  const hasSearches = Array.isArray(args.searches) && args.searches.length > 0;
  if (hasQuery && hasSearches) return { error: true, text: "Error: provide either 'query' or 'searches', not both." };
  if (!hasQuery && !hasSearches) return { error: true, text: "Error: provide 'query' or 'searches'." };
  const subs = hasSearches ? args.searches.map((s) => s.query) : [args.query];
  const best = new Map();
  subs.forEach((text, i) => {
    const { kept, excluded } = splitExclusions(text);
    for (const note of NOTES) {
      const low = `${note.title} ${note.body}`.toLowerCase();
      if (excluded.some((x) => x && low.includes(x))) continue;
      const s = scoreNote(note, kept) * (i === 0 ? 1 : 0.8);
      if (s > (best.get(note) || 0)) best.set(note, s);
    }
  });
  const minScore = Number(args.minScore) || 0;
  const limit = Number.isFinite(Number(args.limit)) && Number(args.limit) > 0 ? Number(args.limit) : 10;
  const results = [...best.entries()]
    .filter(([, s]) => s > 0 && s >= minScore)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([n, s]) => ({ file: n.file, title: n.title, score: Number(s.toFixed(2)), line: 1, snippet: n.body }));
  if (!results.length) return { text: JSON.stringify({ results: [], note: 'no matches' }) };
  return { text: JSON.stringify({ results }) };
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)}...(+${text.length - max} chars)` : text;
}

function readDoc(args) {
  const doc = DOCS[args.file];
  if (!doc) return { error: true, text: `Error: file not found: ${args.file}` };
  let from = 0;
  let to = doc.blocks.length - 1;
  if (args.range != null && String(args.range).trim() !== '') {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(String(args.range).trim());
    if (!m) return { error: true, text: `Error: bad range "${args.range}", use "n" or "n-m"` };
    from = Number(m[1]);
    to = m[2] != null ? Number(m[2]) : from;
  }
  const max = Number.isInteger(args.max_chars) ? args.max_chars : 200;
  const blocks = doc.blocks
    .map((b, index) => ({ index, type: b.type, text: args.full ? b.text : clip(b.text, max) }))
    .filter((b) => b.index >= from && b.index <= to);
  const out = { file: args.file, blockCount: doc.blocks.length, blocks };
  if (args.comments) out.comments = doc.comments;
  if (args.header_footer) out.headerFooter = doc.headerFooter;
  if (args.properties) out.properties = doc.properties;
  for (const flag of ['fields', 'notes', 'revisions', 'sections', 'styles']) if (args[flag]) out[flag] = [];
  return { text: JSON.stringify(out) };
}

function battery(args, fixture) {
  const s = fixture.state || { level: 50, charging: false };
  return { text: JSON.stringify({ device: args.device || 'phone', level: s.level, charging: s.charging }) };
}

export function runBackend(key, args, fixture) {
  if (key === 'query') return queryNotes(args);
  if (key === 'docs_read') return readDoc(args);
  if (key === 'control') return battery(args, fixture);
  return { error: true, text: `Error: no backend for ${key}` };
}
