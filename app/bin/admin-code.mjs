#!/usr/bin/env node
// The user's command for the admin authorization code (gateway/admin-code.mjs). Run it on neon; the code is never set or changed through the web or a chat.
//   node bin/admin-code.mjs set      asks for the code twice (hidden), or reads one line from a pipe:  read -rs C; printf %s "$C" | node bin/admin-code.mjs set
//   node bin/admin-code.mjs clear    removes it (the Admin button then works without a code again)
//   node bin/admin-code.mjs status   says whether a code is set and whether it is locked
// A running shell notices the change at once; no restart. SHELL_CFG overrides the config folder (default ~/.config/neon).
import { homedir } from 'node:os';
import { createAdminCode, CODE_MIN } from '../core/policy/admin-code.mjs';

const CFG = process.env.SHELL_CFG || `${homedir()}/.config/neon`;
const ac = createAdminCode({ file: `${CFG}/admin-code.json` });
const say = (m) => process.stdout.write(`${m}\n`);

// One hidden line from the terminal (no echo), or the first line of a pipe.
function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    const inn = process.stdin;
    if (!inn.isTTY) { let b = ''; inn.setEncoding('utf8'); inn.on('data', (d) => { b += d; }); inn.on('end', () => resolve(b.split(/\r?\n/)[0] ?? '')); inn.on('error', reject); return; }
    process.stdout.write(prompt); inn.setRawMode(true); inn.resume(); inn.setEncoding('utf8'); let v = '';
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\u0003') { inn.setRawMode(false); process.stdout.write('\n'); process.exit(130); }
        if (c === '\r' || c === '\n') { inn.setRawMode(false); inn.pause(); inn.off('data', onData); process.stdout.write('\n'); return resolve(v); }
        if (c === '\u007f' || c === '\b') v = v.slice(0, -1); else v += c;
      }
    };
    inn.on('data', onData);
  });
}

const cmd = process.argv[2];
if (cmd === 'status') { const v = ac.view(); say(v.set ? (v.locked ? `A code is set and LOCKED for another ${Math.ceil(v.retryInSec / 60)} minutes.` : 'A code is set.') : 'No code is set: the Admin button grants without one.'); }
else if (cmd === 'clear') { ac.clear(); say('Admin code removed. The Admin button works without a code again.'); }
else if (cmd === 'set') {
  const first = await readSecret(`New admin code (a phrase of several words, at least ${CODE_MIN} characters; not shown): `);
  if (process.stdin.isTTY) { const again = await readSecret('Type it again: '); if (again !== first) { say('The two did not match. Nothing was changed.'); process.exit(1); } }
  try { ac.set(first); say('Admin code set. Give it with the Admin button, or in the main Neon chat: /authorize [minutes=30] [scope=code|secrets] <your code>'); }
  catch (e) { say(`Not set: ${e.message}`); process.exit(1); }
} else { say('Usage: node bin/admin-code.mjs set | clear | status'); process.exit(cmd ? 1 : 0); }
