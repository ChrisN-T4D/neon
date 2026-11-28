import type { Task } from '@/types';

// Neon's own address, set when the board image is built (VITE_NEON_URL from ./neon setup).
const NEON = (((globalThis as { __BOARD__?: { neonUrl?: string } }).__BOARD__?.neonUrl) || (import.meta.env.VITE_NEON_URL as string | undefined) || 'https://neon.localhost').replace(/\/+$/, '');
export const NEON_ORIGIN = new URL(NEON).origin;
const NEON_ORIGINS = new Set([NEON_ORIGIN]);

/** A card reference, without its description or execution instructions. Nothing is sent automatically. */
export function chatUrlForTask(task: Task): string {
  const params = new URLSearchParams({
    card: task.id, project: task.projectId, title: task.title.slice(0, 500),
  });
  return `${NEON}/#/chat?${params}`;
}

export function openTaskInChat(task: Task): void {
  if (window.parent !== window) {
    try {
      const origin = new URL(document.referrer).origin;
      if (NEON_ORIGINS.has(origin)) {
        window.parent.postMessage({
          type: 'neon:board-card',
          card: { id: task.id, projectId: task.projectId, title: task.title.slice(0, 500) },
        }, origin);
        return;
      }
    } catch { /* A standalone or unrecognized embedding opens the canonical Neon link. */ }
  }
  window.open(chatUrlForTask(task), '_blank', 'noopener');
}
