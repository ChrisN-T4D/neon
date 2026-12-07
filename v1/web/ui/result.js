'use strict';
// After the user approves an action the shell hands the assistant its outcome as a user message:
//   [Result of the action the user approved ("Run on neon: echo hi")]\nDone.\n<output>      (or "Failed (exit N)." first)
// The assistant gets that whole text untouched. This only reads it so the chat can show the user one line (what ran, Done or Failed, exit code)
// with the full output behind a click. Returns null for any other message.
(function (root) {
  const HEAD = /^\[Result of the action the user approved \("([\s\S]*?)"\)\]\n?([\s\S]*)$/;
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
  function parseApprovalResult(text) {
    const m = HEAD.exec(String(text ?? '')); if (!m) return null;
    const action = m[1].trim(), full = m[2].replace(/\s+$/, ''), first = (full.split('\n', 1)[0] ?? '').trim();
    let ok = null, code = null, status, output = full;
    const failed = /^Failed \(exit (\d+)\)\.?$/.exec(first);
    if (/^Done\.?$/.test(first)) { ok = true; code = 0; status = 'Done'; output = full.slice(full.indexOf('\n') + 1 || full.length).trim(); }
    else if (failed) { ok = false; code = Number(failed[1]); status = 'Failed'; output = full.slice(full.indexOf('\n') + 1 || full.length).trim(); }
    else { status = first ? cut(first, 48) : 'Result'; } // some actions (a to-do, a Board card) answer in one free-form line; a thrown error does too
    return { action, short: cut(action, 64), ok, code, status, summary: code === null ? status : `${status} · exit ${code}`, output, full };
  }
  root.parseApprovalResult = parseApprovalResult; // a plain script in the browser; the tests import it and read it off globalThis
})(typeof window !== 'undefined' ? window : globalThis);
