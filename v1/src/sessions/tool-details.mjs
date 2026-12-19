import { redact } from '../schedules/tasks.mjs';

// Keep displayed tool payloads bounded and apply the same credential removal as saved notes.
export function toolDetail(value, tokenStore = null) {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const clean = redact(text, tokenStore);
  const limit = 64000;
  return clean.length > limit ? `${clean.slice(0, limit)}\n[truncated]` : clean;
}
