// The chat's "which assistant answers" pick, kept on the server per user so every device (a desktop browser, the phone app, the PC) shows and sends
// the same one. Before this it lived only in each browser's localStorage, so picking Claude on the desktop left the phone on Neon.
// A pick is { runner, explicit, at }: runner 'auto' = Neon routes each turn; an engine id with explicit=false = "Neon · Private" (the local engine);
// an engine id with explicit=true = that engine by name (Claude, Codex, OpenCode...). Saved in <dir>/chat-pick.json, one entry per user.
// It is only the picker's value: the send still carries the runner, and every data-class wall in chat/manager.mjs applies to it as before.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const ENGINE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

export function createChatPickStore({ file, now = () => new Date() }) {
  let data = null;
  const load = () => {
    if (data) return data;
    try { const d = JSON.parse(readFileSync(file, 'utf8')); data = d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch { data = {}; }
    return data;
  };
  return {
    get(user) {
      const p = Object.hasOwn(load(), user) ? data[user] : null;
      return p && typeof p.runner === 'string' && (p.runner === 'auto' || ENGINE_ID.test(p.runner)) ? { runner: p.runner, explicit: p.runner !== 'auto' && p.explicit === true, at: typeof p.at === 'string' ? p.at : null } : null;
    },
    // known: the engine ids this Neon has (the chat manager's runnerInfo); a pick naming anything else is refused.
    set(user, { runner, explicit } = {}, known = null) {
      if (typeof runner !== 'string' || !(runner === 'auto' || ENGINE_ID.test(runner))) throw bad('runner must be "auto" or an engine id');
      if (runner !== 'auto' && known && !known.includes(runner)) throw bad(`unknown assistant '${runner}'`);
      const pick = { runner, explicit: runner !== 'auto' && explicit === true, at: now().toISOString() };
      const next = { ...load(), [user]: pick };
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 }); renameSync(tmp, file);
      data = next;
      return pick;
    },
  };
}

// The saved pick as a runner for a send that names none (the phone's talk sheet), or undefined (the chat's default) when nothing is saved or the picked
// engine is missing or unavailable right now: the same fallback the web picker makes, so a down engine never turns a spoken question into an error.
export function savedRunner(store, user, runnerInfo = []) {
  const p = store?.get(user);
  if (!p) return undefined;
  if (p.runner === 'auto') return 'auto';
  const info = runnerInfo.find((r) => r.id === p.runner);
  return info && info.ok !== false ? p.runner : undefined;
}
