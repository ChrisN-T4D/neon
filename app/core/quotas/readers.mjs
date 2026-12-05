// Readers: how a CLI's quota is found. A reader is { id, source, read({ now }) } and read resolves to null (nothing to report) or
//   { plan?, windows: [{ kind, label?, used?, limit?, percent?, resetsAt?, source? }], stale?, ageSeconds?, problems?: [string] }
// A CLI can have several readers (an API, a status command, local usage logs); quotas.mjs merges what they find, the first reader to report a kind wins.
// A CLI with no reader, or whose readers found nothing, is shown as "not reported". To teach Neon a new CLI, add its definition to detect.mjs and a
// reader for it to the `readers` map given to createQuotas (see bin/serve.mjs); nothing here knows which plans anyone has.

// The existing Claude/Codex usage sources (core/home/*-usage.mjs) already return `windows`; older shapes (session/weekly only) still work.
function fromUsageSource(id, source, fn, legacy) {
  return {
    id, source,
    async read(ctx) {
      const r = await fn(ctx);
      if (!r) return null;
      const windows = Array.isArray(r.windows) ? r.windows : legacy(r);
      return { plan: r.plan ?? null, windows, stale: !!r.stale, ageSeconds: r.ageSeconds ?? null, problems: r.problems ?? [] };
    },
  };
}
const pctWindow = (kind, w, extra = {}) => (w ? [{ kind, percent: w.pct, resetsAt: w.resetsAt, ...extra }] : []);

export const claudeReader = (fn) => fromUsageSource('claude-oauth-usage', 'Claude usage endpoint', fn,
  (r) => [...pctWindow('5h', r.session), ...pctWindow('weekly', r.weekly), ...pctWindow('weekly-sonnet', r.sonnet, { label: 'Sonnet week' })]);
export const codexReader = (fn) => fromUsageSource('codex-wham-usage', 'Codex usage endpoint', fn,
  (r) => [...pctWindow('5h', r.session), ...pctWindow('weekly', r.weekly)]);
export const agyReader = (fn) => fromUsageSource('agy-usage', 'agy usage command', fn,
  (r) => [...pctWindow('5h', r.session), ...pctWindow('weekly', r.weekly)]);
