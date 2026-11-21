import { OWNER } from '../config/index.mjs';
// Neon's "soul": the persona text every engine is given at the top of each turn (chat/persona.md is the built-in one, tracked in git).
// The user can replace it in Settings > Soul. His version is saved in the shell's own config folder (~/.config/neon/persona.md, mode 600), which the
// secret wall hides from every assistant, so Neon cannot rewrite its own soul; the built-in file stays untouched, so "Reset" always has something to go back to.
// The text is re-read when either file changes, so a save applies to the next chat turn with no restart. It is only words: the gateway enforces its walls
// (secrets, student data, approval cards) whatever the soul says, so an edit here can change how Neon behaves but cannot unlock anything.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

export const PERSONA_MIN = 40, PERSONA_MAX = 24000;
const clean = (t) => String(t).replace(/\r\n?/g, '\n');

export function validatePersona(text) {
  if (typeof text !== 'string') return { ok: false, errors: ['The soul must be text.'] };
  const t = clean(text).replace(/\s+$/, '');
  const errors = [];
  if (/\u0000/.test(t)) errors.push('The soul cannot contain a NUL character.');
  if (t.trim().length < PERSONA_MIN) errors.push(`The soul is too short (at least ${PERSONA_MIN} characters). To go back to the built-in one, use Reset.`);
  if (t.length > PERSONA_MAX) errors.push(`The soul is too long (${t.length} characters; the limit is ${PERSONA_MAX}). It goes at the top of every turn, so shorter is cheaper and clearer.`);
  return errors.length ? { ok: false, errors } : { ok: true, text: `${t}\n` };
}

export function createPersonaStore({ defaultFile, file, audit = () => {}, now = () => new Date() }) {
  let cache = null;
  const sig = () => [defaultFile, file].map((f) => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
  function read() {
    const s = sig();
    if (cache?.sig === s) return cache.value;
    const defaultText = readFileSync(defaultFile, 'utf8');
    let text = defaultText, source = 'default', problem = null;
    if (file && existsSync(file)) {
      try {
        const v = validatePersona(readFileSync(file, 'utf8'));
        if (v.ok) { text = v.text; source = 'custom'; } else problem = `Your saved soul was not used (${v.errors.join(' ')}). The built-in one applies until you save again.`;
      } catch (e) { problem = `Your saved soul could not be read (${e.message}). The built-in one applies until you save again.`; }
    }
    const value = { text, defaultText, source, problem, min: PERSONA_MIN, max: PERSONA_MAX };
    cache = { sig: s, value };
    return value;
  }
  const log = (e) => { try { audit({ at: now().toISOString(), tool: 'persona', ...e }); } catch { /* auditing never blocks a save */ } };
  return {
    read,
    text: () => read().text.replaceAll('{{OWNER}}', OWNER), // the built-in soul names the owner from config
    save(text, actor = 'owner') {
      if (!file) throw Object.assign(new Error('this store is read-only'), { status: 500 });
      const v = validatePersona(text);
      if (!v.ok) throw Object.assign(new Error(v.errors.join(' ')), { status: 400, errors: v.errors });
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if (existsSync(file)) copyFileSync(file, `${file}.prev`);
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, v.text, { mode: 0o600 }); renameSync(tmp, file);
      cache = null;
      log({ op: 'save', actor, chars: v.text.length, sha256: createHash('sha256').update(v.text).digest('hex').slice(0, 12) });
      return read();
    },
    reset(actor = 'owner') {
      if (file && existsSync(file)) { copyFileSync(file, `${file}.prev`); rmSync(file); }
      cache = null;
      log({ op: 'reset', actor });
      return read();
    },
  };
}
