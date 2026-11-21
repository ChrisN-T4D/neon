// Small helpers every gateway file shares.
export const bad = (m) => { throw Object.assign(new Error(m), { tool: true }); };
export const trunc = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));
// A script shown on an approval card, one line per source line. The card collapses whitespace, so indentation becomes non-breaking spaces.
export const scriptLines = (rv) => { const w = String(rv.lines.length).length; return [`Script ${rv.file}, ${rv.lines.length} lines, sha256 ${rv.sha256}. Read all of it before you approve; only these exact bytes can run.`, ...rv.lines.map((l, i) => `${String(i + 1).padStart(w, ' ')}  ${l.replace(/^[ \t]+/, (s) => ' '.repeat(s.replace(/\t/g, '  ').length))}`)]; };
// ONE toolbox for every assistant. All three CLIs connect here with the same tool list; the gateway applies one policy (secrets, student data,
// risk tiers), holds the credentials, writes the audit log, and turns anything risky into an approval card instead of running it.
