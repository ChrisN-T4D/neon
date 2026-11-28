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

test('phone radial menu turns as a wheel past six workbenches and remembers a reordered list', () => {
  // More than six items would run off the bottom of the screen (Plans made seven): the extras wait past the ends.
  assert.match(js, /SLOTS = 6/);
  assert.match(js, /const isWheel = order\.length > SLOTS/);
  assert.match(js, /pastEnd\(s\) \/ 0\.75/);
  // Swiping and dragging need every touch move: the scrim and items opt out of browser panning.
  assert.match(css, /\.phone-radial\.fan-open \.phone-radial-scrim\{[^}]*touch-action:none/);
  assert.match(css, /\.phone-radial-item\{[^}]*touch-action:none/);
  // Hidden items cannot be hit or tabbed to; arrows only exist on the wheel.
  assert.match(css, /\.phone-radial\.fan-open \.phone-radial-item\.off\{pointer-events:none\}/);
  assert.match(css, /\.phone-radial-step\{display:none\}/);
  // Hold an item to lift it; the order is kept on the phone.
  assert.match(js, /setTimeout\(\(\) => lift\(item\), 450\)/);
  assert.match(js, /ORDER_KEY = 'neon-radial-order'/);
  // A drag never also counts as a tap (no accidental navigation or closing).
  assert.match(js, /radial\.addEventListener\('click', \(event\) => \{\s*if \(!swallowClick\) return;/);
});
