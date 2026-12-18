/* Neon spoken commands, page side. src/voice/commands.mjs decides what was said (in code, never a model) and src/voice/voice-control.mjs does the
   server part; this file carries out what belongs to the page: open a tab or project, switch the engine, send, stop, scroll, read a reply aloud.
   Two ways in:
     - the web mic: window.NeonVoiceControl.finishDictation() asks /api/voice/command first, then /api/voice/clean for the text;
     - the phone: a command spoken to the phone arrives as an SSE "ui.command" event. Only pages inside the Neon app act on it, so a spoken
       "send" or "clear" on the phone never touches a draft sitting in a desktop tab. (localStorage neon.voice.listen = "all" lifts that.) */
(function (root) {
  'use strict';

  const doc = () => root.document;
  const visible = (e) => !!e && (!!e.offsetParent || (typeof e.getClientRects === 'function' && e.getClientRects().length > 0));
  const all = (sel) => Array.from(doc().querySelectorAll(sel));
  const first = (sel) => { const list = all(sel); return list.find(visible) || list[0] || null; };
  const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
  const later = (fn, ms) => root.setTimeout(fn, ms);

  const input = () => first('textarea.neon-ta');
  const setText = (ta, value) => { ta.value = value; ta.dispatchEvent(new root.Event('input', { bubbles: true })); };
  const logEl = () => first('.neon-log');

  async function postJson(path, body) {
    const r = await root.fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path} ${r.status}`);
    return r.json();
  }

  // ----- speaking (read that again, read the rest, read-backs that wait for "confirm") -----
  let audio = null;
  let audioUrl = null;
  // Release the clip's blob URL whichever way it stops (finished, cut off by a new reply, or refused by the browser).
  function releaseAudio() {
    if (audioUrl) { try { root.URL.revokeObjectURL(audioUrl); } catch { /* already gone */ } audioUrl = null; }
    audio = null;
  }
  async function speak(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    try { if (audio) audio.pause(); } catch { /* nothing to stop */ }
    releaseAudio();
    try {
      const r = await root.fetch('/api/voice/speak', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t.slice(0, 4000) }) });
      if (r.ok && /^audio\//.test(r.headers.get('content-type') || '')) {
        const url = root.URL.createObjectURL(await r.blob());
        const clip = new root.Audio(url);
        audio = clip; audioUrl = url;
        // Only release if this clip is still the current one; a newer reply may already own the slot.
        clip.addEventListener('ended', () => { if (audio === clip) releaseAudio(); else { try { root.URL.revokeObjectURL(url); } catch { /* gone */ } } });
        try { await clip.play(); } catch (e) { if (audio === clip) releaseAudio(); else { try { root.URL.revokeObjectURL(url); } catch { /* gone */ } } throw e; }
        return true;
      }
    } catch { /* fall through to the browser voice */ }
    if (root.speechSynthesis && root.SpeechSynthesisUtterance) {
      root.speechSynthesis.cancel();
      root.speechSynthesis.speak(new root.SpeechSynthesisUtterance(t));
      return true;
    }
    return false;
  }

  // ----- what is on screen -----
  function lastReply() {
    const log = logEl();
    const blocks = log ? Array.from(log.querySelectorAll('.neon-mw')) : [];
    const last = blocks[blocks.length - 1];
    if (!last) return { head: '', rest: '' };
    const head = (last.querySelector('.neon-m')?.textContent || '').trim();
    // A finished reply shows its detail above the fold and keeps its words on `data-say`; a streaming one still has it in the block.
    const rest = (last.querySelector('.neon-cards')?.dataset?.say || last.querySelector('.neon-detail-body')?.textContent || '').trim();
    return { head, rest };
  }

  function scroller() {
    const log = logEl();
    return log && log.scrollHeight > log.clientHeight ? log : (doc().scrollingElement || doc().documentElement);
  }

  // The message box keeps its draft while a "/new" goes through the normal send path.
  function newChat() {
    const ta = input();
    const form = ta && ta.closest('form');
    if (!ta || !form) return false;
    const draft = ta.value;
    setText(ta, '/new');
    form.requestSubmit();
    if (draft) {
      let tries = 0;
      // The send path clears the box when "/new" is accepted; the draft goes back once it has (or after 3 s, if it was refused).
      const restore = () => { if (ta.value === '' || tries >= 30) setText(ta, draft); else { tries += 1; later(restore, 100); } };
      later(restore, 100);
    }
    return true;
  }

  async function polish() {
    const ta = input();
    if (!ta || !ta.value.trim()) return false;
    const before = ta.value;
    const out = await postJson('/api/voice/clean', { text: before, polish: true });
    if (out?.text && ta.value === before) setText(ta, out.text); // never over what was typed meanwhile
    return Boolean(out?.polished);
  }

  // ----- the commands -----
  /** Carries out one page action from voice-control.mjs. Returns true when it did something. */
  async function run(cmd) {
    if (!cmd || typeof cmd !== 'object') return false;
    switch (cmd.action) {
      case 'nav':
        if (!/^[a-z]+$/.test(String(cmd.view || ''))) return false;
        root.location.hash = `#/${cmd.view}`;
        return true;
      case 'project':
        if (!cmd.id) return false;
        root.location.hash = `#/projects?p=${encodeURIComponent(cmd.id)}`;
        return true;
      case 'pick': {
        const sel = first('select.neon-pick');
        if (!sel) return false;
        const value = cmd.runner === 'auto' ? 'auto' : cmd.explicit ? `engine:${cmd.runner}` : String(cmd.runner);
        const opt = Array.from(sel.options || []).find((o) => o.value === value && !o.disabled);
        if (!opt) return false;
        sel.value = value;
        sel.dispatchEvent(new root.Event('change', { bubbles: true }));
        return true;
      }
      case 'send': {
        const ta = input();
        const form = ta && ta.closest('form');
        if (!ta || !form || !ta.value.trim()) return false;
        form.requestSubmit();
        return true;
      }
      case 'clear': {
        const ta = input();
        if (!ta) return false;
        setText(ta, '');
        return true;
      }
      case 'cancel': {
        const btn = first('button.neon-stop');
        if (!btn || btn.hidden) return false;
        btn.click();
        return true;
      }
      case 'new_chat':
        return newChat();
      case 'polish':
        return polish();
      case 'scroll': {
        const el = scroller();
        if (!el) return false;
        const page = Math.max(120, Math.round((el.clientHeight || 600) * 0.8));
        if (cmd.dir === 'top') el.scrollTo({ top: 0, behavior: 'smooth' });
        else if (cmd.dir === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        else el.scrollBy({ top: cmd.dir === 'up' ? -page : page, behavior: 'smooth' });
        return true;
      }
      case 'read_last': {
        const { head } = lastReply();
        return head ? speak(head) : false;
      }
      case 'read_rest': {
        const { rest } = lastReply();
        return rest ? speak(rest) : false;
      }
      default:
        return false;
    }
  }

  /** The web mic's first question: is this a command? Returns the server's answer; the page was already acted on when handled. */
  async function command(text, { scopeId } = {}) {
    const out = await postJson('/api/voice/command', { text, ...(scopeId ? { scopeId } : {}) });
    // Not a command, but it looked like an attempt at one: the server says what the right form is (the words stay where they are).
    if (!out?.handled) return { handled: false, ...(out?.hint ? { hint: String(out.hint) } : {}) };
    let acted = true;
    if (out.ui) acted = await run(out.ui);
    if (out.ask || (acted === false && out.ui && /^read_/.test(out.ui.action))) {
      // A read-back that waits for "confirm" must be heard; so must "there is nothing to read".
      await speak(out.ask ? out.reply : 'There is nothing to read yet.');
    }
    return { handled: true, reply: out.reply, quiet: Boolean(out.quiet), acted: Boolean(acted) };
  }

  // Off unless switched on (localStorage 'neon.dictation.polish' = 'on'): the grammar pass shares the one local model, so it can take seconds
  // or time out while that model is busy. The rules pass (punctuation, capitals, fillers) is always on and instant.
  const polishWanted = () => { try { return root.localStorage.getItem('neon.dictation.polish') === 'on'; } catch { return false; } };

  /** Called by the mic when it stops. `base` is what was in the box before; `heard` is the recogniser's words. */
  async function finishDictation({ ta, base = '', heard = '', note = () => {}, grow = () => {}, minPolishWords = 12 } = {}) {
    const said = String(heard || '').trim();
    if (!ta || !said) return { handled: false };
    const stillHeard = () => ta.value === base + said;
    let hint = '';
    try {
      const c = await command(said);
      if (c.handled) {
        if (stillHeard()) { ta.value = base; grow(); }
        if (c.reply && !c.quiet) note(c.reply);
        return c;
      }
      hint = c.hint || '';
      if (hint) note(hint);
    } catch { /* the server is away: fall through and keep the words */ }
    try {
      const wantPolish = polishWanted() && words(said) >= minPolishWords;
      const out = await postJson('/api/voice/clean', { text: said });
      if (out?.text && stillHeard()) { ta.value = base + out.text; grow(); }
      if (wantPolish && out?.text) {
        const rulesValue = base + out.text;
        note('Checking the grammar on your own GPU…');
        const p = await postJson('/api/voice/clean', { text: said, polish: true });
        if (p?.polished && p.text && ta.value === rulesValue) { ta.value = base + p.text; grow(); note('Grammar checked on your own GPU.'); }
        else note('');
        if (hint) note(hint);
      }
      return { handled: false, text: out?.text, ...(hint ? { hint } : {}) };
    } catch {
      return { handled: false };
    }
  }

  // ----- the phone's page actions -----
  let es = null;
  function listen() {
    if (es || typeof root.EventSource !== 'function') return;
    let everywhere = false;
    try { everywhere = root.localStorage.getItem('neon.voice.listen') === 'all'; } catch { /* default */ }
    if (!root.NeonApp && !everywhere) return;
    es = new root.EventSource('/api/events');
    es.addEventListener('ui.command', (ev) => {
      let cmd = null;
      try { cmd = JSON.parse(ev.data); } catch { return; }
      run(cmd).catch(() => {});
    });
  }

  const api = { run, command, finishDictation, speak, lastReply, listen, words };
  root.NeonVoiceControl = api;
  if (root.document && root.document.readyState !== 'loading') listen();
  else if (root.document) root.document.addEventListener('DOMContentLoaded', listen);
})(typeof window !== 'undefined' ? window : globalThis);
