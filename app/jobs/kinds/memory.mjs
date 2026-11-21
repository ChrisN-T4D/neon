// Jobs for the Memory module: the chat archive, the always-loaded snapshot in the instructions, search re-indexing, and the weekly review reminder.
import { ensureCard, PROJECT_FIELD } from '../card.mjs';

export const archiveChats = {
  id: 'archive-chats', builtin: true, label: 'Archive chats into the vault', schedule: { cron: '0 6,21 * * *' }, needs: 'the Memory module',
  about: 'Writes each conversation into the vault as a note, so search finds what was said. Private and student messages never leave.',
  available: (ctx) => !!ctx.memory,
  async run({ ctx }) {
    const r = await ctx.memory.archiveNow();
    if (r.written) await ctx.reindex?.().catch(() => {});
    return { ok: !r.failed, detail: `${r.written} written, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} failed` : ''}` };
  },
};

export const refreshInstructions = {
  id: 'refresh-instructions', builtin: true, label: 'Refresh the shared instructions', schedule: { cron: '10 * * * *' },
  about: 'Rebuilds the AGENTS.md every CLI reads, so newly kept "always loaded" memory notes reach every engine.',
  available: (ctx) => !!ctx.instructions,
  async run({ ctx }) { const t = await ctx.instructions.compose(); return { ok: true, detail: `rebuilt (${String(t ?? '').length} characters)` }; },
};

export const indexVault = {
  id: 'index-vault', builtin: true, label: 'Re-index the vault', schedule: { cron: '30 3 * * *' }, needs: 'the bundled Memory module',
  about: 'Asks search to re-read the vault and refresh its meaning index. It also re-reads small changes every 10 minutes on its own.',
  available: (ctx) => !!ctx.reindex,
  async run({ ctx }) { return ctx.reindex({ wait: true }); },
};

export const memoryReview = {
  id: 'memory-review', builtin: true, label: 'Memory review reminder', schedule: { cron: '15 8 * * 1' }, needs: 'the Memory module',
  about: 'Once a week: if notes are waiting for review, a reminder (and a Board card, when the Board is on).',
  settings: [PROJECT_FIELD],
  available: (ctx) => !!ctx.memory,
  async run({ settings, ctx, now }) {
    const pending = await ctx.memory.curator.list();
    if (!pending.length) return { ok: true, detail: 'nothing waiting' };
    const text = `${pending.length} memory note${pending.length === 1 ? '' : 's'} waiting for review in Settings > Memory.`;
    if (ctx.board) await ensureCard(ctx.board, settings.project, 'Review memory notes', `${text}\n\n${pending.slice(0, 30).map((p) => `- ${p.title}`).join('\n')}`, 'medium', { now: now() });
    return { ok: true, detail: `${pending.length} waiting`, alert: { text, urgency: 'normal' } };
  },
};
