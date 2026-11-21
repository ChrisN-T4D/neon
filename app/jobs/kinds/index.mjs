// Every task kind Neon's clock knows, by id. A kind is { id, label, about, schedule, settings, available(ctx), run({ settings, state, ctx, now }) };
// `builtin` kinds get one job each, seeded on start (see scheduler.mjs). Add a kind here and it appears in Settings > Schedules.
import { archiveChats, refreshInstructions, indexVault, memoryReview } from './memory.mjs';
import { indexDocuments } from './documents.mjs';
import { distillSessions } from './distill.mjs';
import { dueScan, boardReview } from './board.mjs';
import { health } from './health.mjs';
import { repoSnapshot } from './snapshot.mjs';

export const TASKS = Object.fromEntries([archiveChats, distillSessions, indexVault, indexDocuments, refreshInstructions, memoryReview, dueScan, boardReview, health, repoSnapshot].map((t) => [t.id, t]));
