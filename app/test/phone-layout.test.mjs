import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../web/app.css', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../web/shell.js', import.meta.url), 'utf8');
const overlay = readFileSync(new URL('../web/overlay.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

test('phone header uses the existing logo asset and keeps the desktop sprite available', () => {
  assert.match(index, /class="neon-logo" src="\/neon\/logo\.png"/);
  assert.match(css, /\.in-app\.phone-shell-compact \.top \.brand \.neon-logo\{display:block/);
  assert.match(css, /\.in-app\.phone-shell-compact \.top \.brand \.nsprite\{display:none/);
});

test('phone header separates the Chat/Stage segmented switch from settings', () => {
  assert.match(css, /\.in-app\.phone-shell-compact \.top \.split-switch\{[^}]*border:1px solid var\(--line\)/s);
  assert.match(css, /\.in-app\.phone-shell-compact \.top \.phone-gear\{[^}]*margin-left:4px[^}]*border-left:1px solid var\(--line\)/s);
  assert.match(css, /\.in-app\.phone-shell-compact \.top \.split-switch \.btn\.on\{/);
});

test('phone app consolidates live engine and Chat/Stage controls into the compact top bar', () => {
  assert.match(shell, /updatePhoneChrome/);
  assert.match(shell, /top\.insertBefore\(engine, anchor\)/);
  assert.match(shell, /top\.insertBefore\(switcher, anchor\)/);
  assert.match(css, /\.in-app\.phone-shell-compact \.neon-grab\{display:none\}/);
  assert.match(css, /\.in-app\.phone-shell-compact\.phone-chat-route \.top \.split-switch/);
});

test('phone settings keeps app settings, gateway settings, and reload behind one touch target', () => {
  assert.match(shell, /menuButton\('Phone app & pairing'/);
  assert.match(shell, /menuButton\('Neon settings'/);
  assert.match(shell, /menu\.append\(menuButton\('Phone app & pairing'.*reload\)/s);
});

test('phone chat (main, Coding and a project) puts the composer controls beside the dome and shares the send/stop slot', () => {
  assert.match(css, /:is\(\.phone-chat-route,\.phone-coding-route,\.phone-projects-route\) \.neon-panel\.docked \.neon-form/); // one rule for Chat, Coding and a project's chat
  assert.match(css, /:is\(\.phone-chat-route,\.phone-coding-route,\.phone-projects-route\) \.neon-panel\.docked \.neon-btns\{[^}]*position:fixed/s);
  assert.match(css, /:is\(\.phone-chat-route,\.phone-coding-route,\.phone-projects-route\) \.neon-btns \.neon-pick\{[^}]*width:calc\(50vw - 112px\)/s); // the picker scales with the screen (was a fixed 102px)
  assert.match(css, /:is\(\.phone-chat-route,\.phone-coding-route,\.phone-projects-route\) \.neon-btns \.neon-mic\{display:none\}/);
  assert.match(overlay, /class: 'btn pri neon-send'/);
  assert.match(overlay, /class: 'btn neon-stop'/);
});

// 2026-12-01: height:100dvh on the pinned page came out ~50px taller than the area the fixed button row and the dome sit in (Android app
// WebView), so the composer slid under the dome and the 📎 button sat on the textarea. The page takes its height from inset:0 alone.
test('phone fill page is pinned to the screen edges and has no viewport-unit height of its own', () => {
  const rule = css.match(/\n  body\.fill \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /position: fixed;/);
  assert.match(rule, /inset: 0;/);
  assert.match(rule, /height: auto;/);
  assert.doesNotMatch(rule, /\d+d?vh/);
});

// 2026-12-05: In Projects, .pj-chat is display:flex so .neon-panel.docked (inheriting z-index:30) became a stacking context above .top (z-index:5),
// painting the chat card over .phone-settings-menu. Docked panels drop z-index and .top lifts to z-index:70 while the menu is open.
test('phone settings dropdown layers above docked project chat and page chrome', () => {
  assert.match(css, /\.neon-panel\.docked\{[^}]*z-index:auto/);
  assert.match(css, /\.top:has\(\.phone-settings-menu:not\(\[hidden\]\)\)\{z-index:70\}/);
});
