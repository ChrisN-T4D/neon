// Writing-style comparison against a student's own baseline document. Local only; a description of differences, never a verdict.
// Calibration is the class itself: how close is a paper to its own author's baseline compared with every other student's baseline?

const FW = 'the of and to a in that is was it for as with on be by at this are from or an but not have has had they their we our which can will would there been were also more other these than such who when what if so all about one into only because while do does may could should them he she his her its just very really like my you your i me'.split(' ');
const TRANS = ['however', 'moreover', 'furthermore', 'additionally', 'consequently', 'therefore', 'thus', 'in conclusion', 'overall', 'in addition', 'notably', 'in summary'];

/** The student's own words: no reference list, no citations, no quoted material, no links. */
export function ownText(raw) {
  let t = String(raw || '');
  const at = t.search(/^\s*(references?|bibliography|works cited|reference list)\s*:?\s*$/im);
  if (at > 200) t = t.slice(0, at);
  t = t.replace(/https?:\/\/\S+|10\.\d{4,9}\/\S+/g, ' ')
    .replace(/\([^()]*\b(?:19|20)\d{2}[a-z]?\b[^()]*\)/g, ' ')    // (Smith, 2019) style citations
    .replace(/"[^"]{3,}"|“[^”]{3,}”/g, ' ');                        // direct quotes
  return t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
const wordsOf = (t) => (t.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) || []);
const per100 = (n, w) => (w ? (n / w) * 100 : 0);
const sd = (a) => { if (a.length < 2) return 0; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };

export function features(raw) {
  const text = ownText(raw); const w = wordsOf(text); const n = w.length;
  const sents = text.split(/(?<=[.!?])\s+(?=[A-Z"“(])/).map((s) => wordsOf(s).length).filter((x) => x >= 3);
  const f = { _words: n };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  f.sent_len_mean = mean(sents); f.sent_len_sd = sd(sents);
  f.short_sent_share = sents.length ? sents.filter((x) => x < 8).length / sents.length : 0;
  f.long_sent_share = sents.length ? sents.filter((x) => x > 30).length / sents.length : 0;
  f.word_len_mean = mean(w.map((x) => x.length)); f.long_word_rate = per100(w.filter((x) => x.length >= 9).length, n);
  const win = Math.min(100, Math.max(20, Math.floor(n / 3))); let tt = 0, k = 0;     // moving-average type-token ratio: stable across lengths
  for (let i = 0; i + win <= n; i += 5) { tt += new Set(w.slice(i, i + win)).size / win; k++; }
  f.vocab_variety = k ? tt / k : 0;
  const cnt = (re) => (text.match(re) || []).length;
  f.comma = per100(cnt(/,/g), n); f.semicolon = per100(cnt(/;/g), n); f.colon = per100(cnt(/:/g), n);
  f.dash = per100(cnt(/—|--| - /g), n); f.paren = per100(cnt(/\(/g), n); f.excl = per100(cnt(/!/g), n); f.quest = per100(cnt(/\?/g), n);
  f.contraction = per100(w.filter((x) => /'(?:t|s|re|ve|ll|d|m)$/.test(x)).length, n);
  f.first_person = per100(w.filter((x) => ['i', 'me', 'my', 'mine', 'myself'].includes(x)).length, n);
  f.second_person = per100(w.filter((x) => x === 'you' || x === 'your').length, n);
  const low = ` ${text.toLowerCase().replace(/[^a-z' ]+/g, ' ')} `;
  f.transitions = per100(TRANS.reduce((s, t) => s + (low.split(` ${t} `).length - 1), 0), n);
  const bag = new Map(); for (const x of w) bag.set(x, (bag.get(x) || 0) + 1);
  for (const x of FW) f[`fw_${x}`] = per100(bag.get(x) || 0, n);
  return f;
}

const LABEL = {
  sent_len_mean: ['average sentence length', 'words'], sent_len_sd: ['variety in sentence length', ''], short_sent_share: ['share of short sentences', '%'], long_sent_share: ['share of very long sentences', '%'],
  word_len_mean: ['average word length', 'letters'], long_word_rate: ['long words (9+ letters)', 'per 100 words'], vocab_variety: ['vocabulary variety', ''],
  comma: ['commas', 'per 100 words'], semicolon: ['semicolons', 'per 100 words'], colon: ['colons', 'per 100 words'], dash: ['dashes', 'per 100 words'], paren: ['parentheses', 'per 100 words'], excl: ['exclamation marks', 'per 100 words'], quest: ['question marks', 'per 100 words'],
  contraction: ['contractions (don\'t, it\'s)', 'per 100 words'], first_person: ['first person (I, my)', 'per 100 words'], second_person: ['addressing the reader (you)', 'per 100 words'], transitions: ['formal transitions (however, moreover)', 'per 100 words'],
};
const SD_FLOOR = { sent_len_mean: 2, sent_len_sd: 1.5, short_sent_share: 0.04, long_sent_share: 0.03, word_len_mean: 0.15, long_word_rate: 1, vocab_variety: 0.025 };
const isFw = (k) => k.startsWith('fw_'); const names = (f) => Object.keys(f).filter((k) => !k.startsWith('_'));

/** Class-wide mean and spread of every feature, from all the baselines. This is what makes "different" mean something. */
export function classModel(baselines) {
  if (baselines.length < 6) throw Object.assign(new Error(`Need at least 6 baselines in the class to compare against (found ${baselines.length}).`), { status: 400 });
  const model = {};
  for (const k of names(baselines[0].f)) {
    const v = baselines.map((b) => b.f[k]); const m = v.reduce((x, y) => x + y, 0) / v.length;
    model[k] = { mean: m, sd: Math.max(sd(v), SD_FLOOR[k] ?? 0.25) };
  }
  return model;
}
const z = (model, f, k) => (f[k] - model[k].mean) / model[k].sd;
/** Burrows-Delta style distance: mean absolute difference of class-standardised features (function words and style features weighed 60/40). */
export function distance(model, a, b) {
  let fw = 0, nf = 0, st = 0, ns = 0;
  for (const k of Object.keys(model)) { const d = Math.abs(z(model, a, k) - z(model, b, k)); if (isFw(k)) { fw += d; nf++; } else { st += d; ns++; } }
  return 0.6 * (fw / nf) + 0.4 * (st / ns);
}

/** baselines: [{ id, f }]. paper: features of the submitted paper. */
export function compare(paperF, studentId, baselines) {
  const own = baselines.find((b) => b.id === studentId);
  if (!own) throw Object.assign(new Error('No baseline for this student.'), { status: 404 });
  const model = classModel(baselines);
  const ds = baselines.map((b) => ({ id: b.id, d: distance(model, paperF, b.f) }));
  const mine = ds.find((x) => x.id === studentId).d; const others = ds.filter((x) => x.id !== studentId).sort((a, b) => a.d - b.d);
  const rank = 1 + others.filter((x) => x.d < mine).length;
  const diffs = Object.keys(LABEL).map((k) => ({ k, label: LABEL[k][0], unit: LABEL[k][1], paper: paperF[k], baseline: own.f[k], z: z(model, paperF, k) - z(model, own.f, k) }))
    .filter((x) => Math.abs(x.z) >= 1.25).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 6);
  const fwDiffs = FW.map((x) => ({ word: x, z: z(model, paperF, `fw_${x}`) - z(model, own.f, `fw_${x}`), paper: paperF[`fw_${x}`], baseline: own.f[`fw_${x}`] })).filter((x) => Math.abs(x.z) >= 1.5).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 4);
  const strong = Object.keys(LABEL).filter((k) => Math.abs(z(model, paperF, k) - z(model, own.f, k)) >= 2.5).length;
  const medOther = others[Math.floor(others.length / 2)].d;
  const warnings = [];
  if (paperF._words < 400) warnings.push(`The paper has only ${paperF._words} of the student's own words, so its style profile is rough.`);
  if (own.f._words < 250) warnings.push(`The baseline has only ${own.f._words} words; comparisons against short baselines are unreliable.`);
  warnings.push('A different topic, genre, setting (in class versus at home) or an editing tool can change these measures for an honest writer.');
  return { rank, of: baselines.length, own_distance: Math.round(mine * 100) / 100, median_other_distance: Math.round(medOther * 100) / 100, closeness: Math.round((mine / medOther) * 100) / 100, strong_differences: strong, closest_other: others[0].d < mine ? { id: others[0].id, distance: Math.round(others[0].d * 100) / 100 } : null, differences: diffs, function_word_differences: fwDiffs, words: { paper: paperF._words, baseline: own.f._words }, warnings };
}

/** Canvas-style file names start with the student's name run together (smithjohn_LATE_123_...): that first piece is the key. */
export const studentKey = (fileName) => String(fileName).replace(/\.docx$/i, '').split(/[_\s]+/)[0].toLowerCase().replace(/[^a-z0-9]/g, '');

/** Plain-language reading. Rank alone can flatter a paper in a small class, so it also needs to be clearly closer than a typical other baseline, with few large differences. Deliberately not a verdict. */
export function reading(rep) {
  const { rank, of, closeness, strong_differences: strong } = rep;
  const near = rank <= Math.max(3, Math.ceil(of * 0.1));
  if (near && closeness <= 0.8 && strong < 3) return { level: 'consistent', text: `Closest to their own baseline (rank ${rank} of ${of}) and clearly closer than a typical other student's. The style is consistent with how this student wrote their baseline.` };
  if (near) return { level: 'mixed', text: `Closest to their own baseline (rank ${rank} of ${of}), but ${closeness > 0.8 ? 'only slightly closer than a typical other student\'s' : 'with several large differences'}${strong >= 3 ? ` (${strong} measures differ a lot)` : ''}. Look at the differences below.` };
  if (rank / of <= 0.3) return { level: 'mixed', text: `Somewhat close to their own baseline (rank ${rank} of ${of}). Several other students' baselines are as close.` };
  return { level: 'different', text: `Looks more like other students' baselines than their own (rank ${rank} of ${of}). Worth a conversation, not a conclusion.` };
}
