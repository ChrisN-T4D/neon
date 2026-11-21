import type { Task, TaskGroup } from './types.js';

/**
 * Optional outbound notification: when a card (or group) first reaches Review or its agent fails,
 * POST a short message to BOARD_NOTIFY_URL with `Authorization: Bearer $BOARD_NOTIFY_TOKEN`.
 * Disabled unless both are set. Fire-and-forget: a failure is logged, never thrown.
 */
const seen = new Map<string, string>();

export function notifyOnTransition(kind: 'card' | 'group', item: Task | TaskGroup): void {
  const url = process.env.BOARD_NOTIFY_URL?.trim();
  const token = process.env.BOARD_NOTIFY_TOKEN?.trim();
  if (!url || !token) return;
  const agentStatus = (item as Task).agentStatus;
  const state = `${item.columnId}/${agentStatus ?? ''}`;
  const key = `${kind}:${item.id}`;
  if (seen.get(key) === state) return;
  seen.set(key, state);
  if (seen.size > 5000) seen.delete(seen.keys().next().value as string);
  let event: string | null = null;
  let message = '';
  if (agentStatus === 'failed') { event = 'failed'; message = 'failed (agent error)'; }
  else if (item.columnId === 'review') { event = 'review'; message = 'moved to Review'; }
  if (!event) return;
  const projectId = (item as { projectId?: string }).projectId;
  const base = process.env.BOARD_PUBLIC_URL?.trim().replace(/\/$/, '');
  const link = base && projectId && kind === 'card' ? `${base}/projects/${projectId}/tasks/${item.id}` : undefined;
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ event, title: item.title, project: projectId, message, url: link }),
    signal: AbortSignal.timeout(5000),
  }).then((r) => { if (!r.ok) console.warn(`board notify: ${r.status}`); })
    .catch((e) => console.warn(`board notify failed: ${e instanceof Error ? e.message : e}`));
}
