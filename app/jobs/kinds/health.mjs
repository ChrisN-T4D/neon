// Neon's own health: every part it depends on (engines, memory, search, Board, devices, disk), from the probes the server registers. Only looks.
// A problem is sent to you once when it appears; the job shows as failing until everything is back.
import { ensureCard, PROJECT_FIELD } from '../card.mjs';

export const health = {
  id: 'health', builtin: true, label: 'Health check', schedule: { cron: '0 */6 * * *' },
  about: 'Every six hours: checks the engines, memory and search, the Board, paired devices and free disk space. New problems are sent to you once.',
  settings: [{ key: 'diskPct', label: 'Warn when the disk is fuller than (%)', type: 'number', default: 85, min: 50, max: 99 }, { key: 'card', label: 'Keep a report card on the Board', type: 'boolean', default: false }, PROJECT_FIELD],
  available: (ctx) => !!ctx.health,
  async run({ settings, state, ctx, now }) {
    const results = await ctx.health(settings);
    const probs = results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.detail}`), good = results.filter((r) => r.ok).map((r) => `${r.name}: ${r.detail}`);
    if (settings.card && ctx.board) await ensureCard(ctx.board, settings.project, 'Neon health', probs.length ? `Problems:\n${probs.map((p) => `- ${p}`).join('\n')}\n\nHealthy:\n${good.map((p) => `- ${p}`).join('\n')}` : `Everything checked is healthy.\n\n${good.map((p) => `- ${p}`).join('\n')}`, probs.length ? 'high' : 'low', { now: now() });
    const seen = new Set(state.problems ?? []), fresh = probs.filter((p) => !seen.has(p.split(':')[0]));
    const next = { problems: probs.map((p) => p.split(':')[0]) };
    // a new problem is sent even while the job is already failing (the scheduler's own alert only fires on the first failure)
    const alert = fresh.length && seen.size ? { text: `Health: ${fresh.slice(0, 3).join('; ')}`, urgency: 'high' } : undefined;
    return { ok: !probs.length, detail: probs.length ? `${probs.length} problem${probs.length === 1 ? '' : 's'}: ${probs.slice(0, 3).join('; ')}` : `${good.length} checks healthy`, alert, state: next };
  },
};
