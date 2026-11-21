import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const web = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');

test('the chat scripts still parse', () => {
  for (const f of ['overlay.js', 'shell.js', 'settings.js']) assert.doesNotThrow(() => new vm.Script(web(f), { filename: f }), f);
});

test('one tap on Send sends: buttons in the chat form never take focus (and the keyboard) from the message box', () => {
  const src = web('overlay.js');
  // mousedown is cancelled for buttons inside the form; the click (and so the submit) still fires, the textarea keeps focus
  assert.match(src, /form\.addEventListener\('mousedown',\s*\(e\)\s*=>\s*\{\s*if \(e\.target\.closest\?\.\('button'\)\)\s*e\.preventDefault\(\);\s*\}\)/);
  // not touchstart/pointerdown: cancelling those would swallow the click on a phone
  assert.doesNotMatch(src, /(touchstart|pointerdown)[^\n]*closest\?\.\('button'\)/);
});

test('the keyboard check does not treat focus moving to the chat buttons as the keyboard closing', () => {
  assert.match(web('shell.js'), /addEventListener\('focusout',\s*\(e\)\s*=>\s*\{\s*if \(e\.relatedTarget\?\.closest\?\.\('\.neon-form'\)\)\s*return;/);
});

test('the chat mic is wired up instead of a permanently disabled placeholder', () => {
  const src = web('overlay.js');
  assert.doesNotMatch(src, /Voice arrives with the voice step|not available yet/);
  assert.match(src, /window\.NeonApp\?\.openSheet/);              // in the phone app: the native sheet (gateway Whisper)
  assert.match(src, /webkitSpeechRecognition/);                    // in a browser: dictation
  assert.match(src, /This browser has no speech recognition/);     // otherwise: off, with the reason
});
