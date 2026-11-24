// The Gmail accounts Neon is signed in to, and what each may be used for. One small file (~/.config/neon/email/accounts.json, mode 600), written atomically:
//   { accounts: { <key>: { label, email, scopes: { organize, send }, allow: { organize, send }, addedAt } } }
// `scopes` is what Google granted (the consent screen lets a person untick a box); `allow` is Neon's own switch, off until the owner turns it on in Settings.
// A capability works only when BOTH are true (see can()). Reading needs neither: an account that is signed in can always be read.
// The refresh tokens themselves are NOT here: they live beside the other grants in ~/.config/neon/oauth/gmail-<key>.json.
import { readFileSync, writeFileSync, renameSync, chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const KEY = /^[a-z0-9][a-z0-9-]{0,29}$/;
export const slug = (label) => String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
const CAPS = ['organize', 'send'];
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createAccounts({ file, now = () => new Date() }) {
  const load = () => { try { const j = JSON.parse(readFileSync(file, 'utf8')); return j && typeof j.accounts === 'object' && j.accounts ? j.accounts : {}; } catch { return {}; } };
  const save = (accounts) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify({ accounts }, null, 1)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file);
  };
  const view = (key, a) => ({ key, label: a.label, email: a.email, scopes: { organize: !!a.scopes?.organize, send: !!a.scopes?.send }, allow: { organize: !!a.allow?.organize, send: !!a.allow?.send }, addedAt: a.addedAt, connectedAt: a.connectedAt ?? a.addedAt });
  return {
    list: () => Object.entries(load()).map(([k, a]) => view(k, a)),
    get: (key) => { const a = load()[key]; return a ? view(key, a) : null; },
    byEmail: (email) => { const e = String(email ?? '').toLowerCase(); const hit = Object.entries(load()).find(([, a]) => String(a.email).toLowerCase() === e); return hit ? view(hit[0], hit[1]) : null; },
    // Adding the same address again (a re-consent) keeps its key and its switches; a new address gets a free key made from its label.
    upsert({ label, email, scopes }) {
      const all = load(), e = String(email ?? '').toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw fail(400, 'Google did not say which address this is');
      let key = Object.entries(all).find(([, a]) => String(a.email).toLowerCase() === e)?.[0];
      if (!key) { const base = slug(label) || slug(e.split('@')[0]) || 'mail'; key = base; for (let i = 2; all[key]; i += 1) key = `${base.slice(0, 27)}-${i}`; }
      const prev = all[key];
      all[key] = { label: String(label ?? prev?.label ?? key).slice(0, 40), email: e, scopes: { organize: !!scopes?.organize, send: !!scopes?.send }, allow: { organize: !!prev?.allow?.organize && !!scopes?.organize, send: !!prev?.allow?.send && !!scopes?.send }, addedAt: prev?.addedAt ?? now().toISOString(), connectedAt: now().toISOString() };
      save(all); return view(key, all[key]);
    },
    // The owner's switches. Turning one on needs Google to have granted it; turning one off always works.
    setAllow(key, patch) {
      const all = load(), a = all[key]; if (!a) throw fail(404, 'no such account');
      for (const c of CAPS) {
        if (patch?.[c] === undefined) continue; const on = patch[c] === true;
        if (on && !a.scopes?.[c]) throw fail(409, `Google did not grant ${c === 'send' ? 'sending' : 'organizing'} for this account. Connect it again and leave every box ticked.`);
        a.allow = { ...(a.allow ?? {}), [c]: on };
      }
      save(all); return view(key, a);
    },
    rename(key, label) { const all = load(); if (!all[key]) throw fail(404, 'no such account'); all[key].label = String(label).trim().slice(0, 40) || all[key].label; save(all); return view(key, all[key]); },
    remove(key) { const all = load(); const had = !!all[key]; delete all[key]; save(all); return had; },
    // Is this capability usable right now? `read` is always true for a signed-in account.
    can(key, cap) { const a = load()[key]; if (!a) return false; return cap === 'read' ? true : !!(a.scopes?.[cap] && a.allow?.[cap]); },
  };
}
