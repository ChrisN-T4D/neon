// Scoring is plain code: no model grades another model. Facts are checked as lowercase substrings; "a|b" accepts either.

export function stripThink(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export function satisfied(text, expect) {
  const low = String(text || '').toLowerCase();
  return (expect || []).every((e) => String(e).toLowerCase().split('|').some((alt) => alt.trim() && low.includes(alt.trim())));
}

export function summarize(key, fixture, runs) {
  const n = runs.length;
  const sum = (f) => runs.reduce((s, r) => s + f(r), 0);
  return {
    tool: key,
    fixture: fixture.id,
    runs: n,
    pass: sum((r) => (r.ok ? 1 : 0)) / n,
    clean: sum((r) => (r.ok && r.invalid === 0 && r.toolErrors === 0 ? 1 : 0)) / n,
    calls: Number((sum((r) => r.calls) / n).toFixed(2)),
    tokens: Math.round(sum((r) => r.tokens) / n),
    ms: Math.round(sum((r) => r.ms) / n),
    errors: sum((r) => (r.error ? 1 : 0)),
  };
}

export function report(rows) {
  const by = {};
  for (const r of rows) (by[r.tool] ||= []).push(r);
  const pct = (x) => `${(x * 100).toFixed(0)}%`;
  const lines = [];
  for (const [key, rs] of Object.entries(by)) {
    const avg = (f) => rs.reduce((s, r) => s + f(r), 0) / rs.length;
    const flaky = rs.filter((r) => r.pass > 0 && r.pass < 1).length;
    lines.push(`${key}: ${rs.length} fixtures, pass ${pct(avg((r) => r.pass))}, clean ${pct(avg((r) => r.clean))}, flaky fixtures ${flaky}, calls ${avg((r) => r.calls).toFixed(2)}, tokens ${Math.round(avg((r) => r.tokens))}, ms ${Math.round(avg((r) => r.ms))}, errors ${rs.reduce((s, r) => s + r.errors, 0)}`);
  }
  return lines.join('\n');
}
