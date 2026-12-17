// Proves the measuring setup before any model is involved: every fixture is solvable through the fake backend with a
// schema-valid call, and the validator rejects what it should. Run: node tune/selfcheck.mjs

import { FIXTURES } from './fixtures.mjs';
import { TOOLS } from './tools.mjs';
import { runBackend } from './backends.mjs';
import { validate } from './lib/validate.mjs';
import { satisfied } from './lib/score.mjs';

let bad = 0;
for (const [key, list] of Object.entries(FIXTURES)) {
  const tool = TOOLS[key];
  for (const f of list) {
    const texts = [];
    for (const args of f.oracle) {
      const problems = validate(tool.parameters, args);
      if (problems.length) { console.log(`FAIL ${key}/${f.id}: oracle args invalid: ${problems.join('; ')}`); bad++; }
      texts.push(runBackend(key, args, f).text);
    }
    if (!satisfied(texts.join('\n'), f.expect)) { console.log(`FAIL ${key}/${f.id}: backend text does not hold the expected facts`); bad++; }
  }
  console.log(`${key}: ${list.length} fixtures checked`);
}

const must = [
  [TOOLS.query.parameters, { searches: [{ type: 'grep', query: 'x' }] }, 'bad enum'],
  [TOOLS.query.parameters, { searches: [{ type: 'lex' }] }, 'missing query'],
  [TOOLS.query.parameters, { limit: 'ten' }, 'wrong type'],
  [TOOLS.docs_read.parameters, {}, 'missing file'],
  [TOOLS.control.parameters, { colour: 'red' }, 'unknown property'],
];
for (const [schema, value, label] of must) {
  if (validate(schema, value).length === 0) { console.log(`FAIL validator accepted: ${label}`); bad++; }
}
if (validate(TOOLS.query.parameters, { query: 'x', limit: 3 }).length) { console.log('FAIL validator rejected a good call'); bad++; }
if (validate(TOOLS.query.parameters, { searches: [{ type: 'lex', query: 'x' }, { type: 'vec', query: 'y' }] }).length) { console.log('FAIL validator rejected a good searches call'); bad++; }

console.log(bad ? `${bad} problem(s)` : 'selfcheck ok');
process.exit(bad ? 1 : 0);
