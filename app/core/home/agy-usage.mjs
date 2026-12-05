// Antigravity plan usage, READ-ONLY: `agy usage --output-format json` prints it, spends no quota and keeps its sign-in to itself. The command
// runs where `run` says (Neon uses the build machine, where Herdr's agy builds run too); an agy too old to have `usage` is reported, not guessed.
// Only percentages and reset times leave this module.
export const AGY_USAGE_COMMAND = 'A="$(command -v agy || printf %s "$HOME/.local/bin/agy")"; if [ -x "$A" ]; then "$A" usage --output-format json </dev/null; else echo NEON_NO_AGY; fi';

const KIND = { '5h': '5h', weekly: 'weekly' };
const resetIso = (v) => { const t = Date.parse(v ?? ''); return Number.isFinite(t) && t > 86400_000 * 365 ? new Date(t).toISOString() : null; }; // 1970 = nothing used yet

// The Gemini group is what Neon's Antigravity runs spend: its buckets are the '5h' and 'weekly' windows. Other groups (the Claude and GPT models
// agy can also run) keep their own kinds, so they are shown but never block a Gemini run. null = not a usage answer.
export function parseAgyUsage(output) {
  const text = String(output ?? '').split('\n[stderr]\n')[0];
  const line = text.split('\n').find((l) => l.trim().startsWith('{'));
  let body; try { body = JSON.parse(line ?? text); } catch { return null; }
  const groups = body?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const windows = [];
  for (const g of groups) {
    const gemini = /gemini/i.test(String(g?.name ?? ''));
    for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
      const kind = KIND[b?.window];
      // A bucket with a reset ahead and no fraction is an empty one: protobuf JSON leaves zero values out.
      const left = Number.isFinite(b?.remaining_fraction) ? b.remaining_fraction : resetIso(b?.reset_time) ? 0 : null;
      if (!kind || left === null) continue;
      const k = gemini ? kind : `${kind}-3p`;
      if (!windows.some((w) => w.kind === k)) windows.push({ kind: k, ...(gemini ? {} : { label: `${kind === 'weekly' ? 'week' : '5 h'}, Claude/GPT` }), percent: Math.round(Math.min(1, Math.max(0, 1 - left)) * 1000) / 10, resetsAt: resetIso(b.reset_time) });
    }
  }
  return windows.length ? { windows } : null;
}

export function agyUsageSource({ run, enabled = () => true, ttlMs = 5 * 60_000, backoffMs = 5 * 60_000 } = {}) {
  let good = null, backoffUntil = 0;
  return async ({ now = new Date() } = {}) => {
    if (!enabled()) return null;
    const t = now.getTime();
    const out = (problem, fresh = false) => {
      const pick = (kind) => { const w = good?.windows.find((x) => x.kind === kind); return w ? { pct: Math.round(w.percent), resetsAt: w.resetsAt } : null; };
      return { plan: null, session: pick('5h'), weekly: pick('weekly'), windows: good?.windows ?? [], stale: !fresh, ageSeconds: good ? Math.max(0, Math.round((t - good.at) / 1000)) : null, problems: problem ? [problem] : [] };
    };
    if (good && t - good.at < ttlMs) return out(null, true);
    if (t < backoffUntil) return out(null);
    const fail = (why) => { backoffUntil = t + backoffMs; return out(`Antigravity usage: ${why}`); };
    let r;
    try { r = await run(AGY_USAGE_COMMAND); } catch (e) { return fail(String(e?.message || e).slice(0, 120)); }
    if (/^NEON_NO_AGY$/m.test(String(r?.output ?? ''))) return null;
    const parsed = parseAgyUsage(r?.output);
    if (!parsed) return fail(r?.ok === false ? 'the usage command failed (is agy signed in there, and new enough to have `usage`?)' : 'the usage command gave no quota groups');
    good = { at: t, windows: parsed.windows };
    return out(null, true);
  };
}
