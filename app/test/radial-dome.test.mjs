import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../web/app.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../web/shell.js', import.meta.url), 'utf8');

test('phone radial dome remains a touch target inside its non-interactive layer', () => {
  assert.match(css, /\.phone-radial\{[^}]*pointer-events:none/);
  assert.match(css, /\.phone-radial-key\{[^}]*height:62px[^}]*pointer-events:auto/);
  assert.match(js, /key\.addEventListener\('pointerdown'/);
  assert.match(js, /key\.addEventListener\('pointerup'/);
});
