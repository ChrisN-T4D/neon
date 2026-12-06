// The user's edits to the gateway walls (Settings > Gateway rules). The walls themselves are data (gateway/wall-lists.mjs: every list with its built-in default);
// this store keeps what he CHANGED, as a delta per list (`add`: lines he added, `remove`: built-in lines he took out), applies it at once to the policy
// (policy.mjs setExtraRules) and re-reads the file every few seconds, so a hand edit applies too and no restart is needed.
//
// Why a delta and not the whole list: a built-in rule added to the code later still reaches them unless they removed that line, and "Reset to built-in" is
// just an empty delta. A list he never touched stays the built-in list.
//
//   file = { version: 2, lists: { secretPaths: { add: ['~/Documents/taxes'], remove: ['.aws'] }, commandAsk: { add: ['git push'] }, ... } }
//   (a version 1 file, { secretPaths: [...], ... }, is read as additions)
//
// The file lives in the shell's own config folder (mode 600, ~/.config/neon/gateway-rules.json), which the secret wall hides from every assistant by
// default, so an assistant cannot rewrite its own rules. Only the signed-in person reaches the routes that save it (session/server.mjs). A file that fails
// validation is reported and NOT used: the built-in walls apply until he saves a good one.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
import { setExtraRules } from './policy.mjs';
import { LIST_KEYS, REMOVED_LIST_KEYS, SPEC, SECTIONS, GUARDS, SPEC_BY_KEY, DEFAULTS, MAX_ITEMS, cleanLines, toDelta, applyDelta, compileLists, compilePathPattern, compileNamePattern, compileRegexLine, parsePrefix } from './wall-lists.mjs';

export { LIST_KEYS, SPEC, SECTIONS, GUARDS, DEFAULTS, MAX_ITEMS, compilePathPattern, compileNamePattern, compileRegexLine, parsePrefix };
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

// An input is either { lists: { key: [every line you want in force] } } (what Settings sends: a missing key means the built-in lines) or
// { delta: { key: { add: [...], remove: [...] } } } (the stored form). -> { ok, errors, lists (effective), delta (what is stored), compiled }
export function validateRules(input, { home = homedir() } = {}) {
  const errors = [];
  if (!isObj(input)) return { ok: false, errors: ['The rules must be an object.'], lists: {}, delta: {}, compiled: compileLists({}, { home }).compiled };
  for (const k of Object.keys(input)) if (!['version', 'lists', 'delta'].includes(k)) errors.push(`Unknown field "${k}".`);
  if (input.lists !== undefined && input.delta !== undefined) errors.push('Send "lists" or "delta", not both.');
  const effective = {};
  const src = input.lists ?? null, dsrc = input.delta ?? null;
  for (const [k, v] of Object.entries(src ?? {})) {
    if (!SPEC_BY_KEY[k]) { errors.push(`Unknown list "${k}".`); continue; }
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) { errors.push(`${SPEC_BY_KEY[k].title}: must be a list of text lines.`); continue; }
    effective[k] = cleanLines(v);
  }
  for (const [k, d] of Object.entries(dsrc ?? {})) {
    if (!SPEC_BY_KEY[k]) { errors.push(`Unknown list "${k}".`); continue; }
    if (!isObj(d) || ![d.add, d.remove].every((x) => x === undefined || (Array.isArray(x) && x.every((y) => typeof y === 'string')))) { errors.push(`${SPEC_BY_KEY[k].title}: needs { add: [...], remove: [...] } lists of text lines.`); continue; }
    effective[k] = applyDelta(k, d);
  }
  const c = compileLists(effective, { home }); errors.push(...c.errors);
  const delta = {}; for (const k of LIST_KEYS) if (k in effective) { const d = toDelta(k, effective[k]); if (d.add.length || d.remove.length) delta[k] = d; }
  return { ok: errors.length === 0, errors, lists: effective, delta, compiled: c.compiled };
}

// The effective lists in a saved file (version 2 deltas, or a version 1 file whose arrays are additions).
// Legacy privacy list keys removed from SPEC are silently ignored so older saved files upgrade cleanly.
function effectiveFromFile(parsed) {
  if (!isObj(parsed)) throw new Error('the file is not an object');
  const delta = {};
  if (parsed.version === 2 || isObj(parsed.lists)) { for (const [k, d] of Object.entries(parsed.lists ?? {})) if (!REMOVED_LIST_KEYS.has(k)) delta[k] = d; }
  else for (const k of LIST_KEYS) if (Array.isArray(parsed[k])) delta[k] = { add: parsed[k] };
  return { delta };
}

export function createRulesStore({ file, home = homedir(), audit = () => {}, apply = setExtraRules, now = () => new Date() } = {}) {
  let cache = null;
  const sig = () => { try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
  const builtin = () => { const c = compileLists({}, { home }); return { lists: {}, delta: {}, compiled: c.compiled }; };
  function load() {
    if (!file || !existsSync(file)) return { ...builtin(), source: 'none', problem: null };
    try {
      const v = validateRules(effectiveFromFile(JSON.parse(readFileSync(file, 'utf8'))), { home });
      if (v.ok) return { lists: v.lists, delta: v.delta, compiled: v.compiled, source: 'local', problem: null };
      return { ...builtin(), source: 'none', problem: `Your saved gateway rules were not used (${v.errors.join(' ')}). The built-in walls apply; save again to fix it.` };
    } catch (e) { return { ...builtin(), source: 'none', problem: `Your saved gateway rules file could not be read (${e.message}). The built-in walls apply; save again to fix it.` }; }
  }
  // Re-reads the file when it changed and hands the compiled walls to the policy.
  function read() {
    const s = sig();
    if (cache?.sig !== s) { cache = { sig: s, value: load() }; apply(cache.value.compiled); }
    return cache.value;
  }
  const log = (e) => { try { audit({ at: now().toISOString(), ...e }); } catch { /* auditing never blocks a save */ } };
  return {
    read, refresh: read,
    // What Settings draws: every list with its effective lines, the built-in lines, and what differs.
    view() {
      const r = read();
      return { source: r.source, problem: r.problem, sections: SECTIONS, guards: GUARDS.map(({ id, title, words, why }) => ({ id, title, words, why })), lists: SPEC.map((s) => {
        const lines = applyDelta(s.key, r.delta[s.key]), d = toDelta(s.key, lines);
        return { key: s.key, section: s.section, kind: s.kind, title: s.title, help: s.help, exception: !!s.exception, lines, defaults: [...DEFAULTS[s.key]], added: d.add, removed: d.remove };
      }) };
    },
    save(input, actor = 'owner') {
      if (!file) throw Object.assign(new Error('this store is read-only'), { status: 500 });
      const v = validateRules(input, { home });
      if (!v.ok) throw Object.assign(new Error(v.errors.join(' ')), { status: 400, errors: v.errors });
      // A save replaces the whole delta: the lists he did not send go back to the built-in lines. (Settings always sends every list.)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if (existsSync(file)) copyFileSync(file, `${file}.prev`);
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify({ version: 2, lists: v.delta }, null, 2)}\n`, { mode: 0o600 }); renameSync(tmp, file);
      cache = null; read();
      log({ tool: 'gateway_rules', op: 'save', actor, changed: Object.fromEntries(Object.entries(v.delta).map(([k, d]) => [k, { add: d.add.length, remove: d.remove.length }])) });
      return read();
    },
    // One more line on an exceptions list, from the owner's "Always" on a card. The rest of his saved edits stay as they are.
    addException(line, actor = 'owner', key = 'studentExceptions') {
      const r = read();
      if (r.problem) throw Object.assign(new Error('Your saved gateway rules have a problem; fix them in Settings > Gateway rules first.'), { status: 409 });
      const delta = structuredClone(r.delta), cur = delta[key] ?? {}, add = cur.add ?? [];
      if (!add.includes(line)) delta[key] = { ...cur, add: [...add, line] };
      return this.save({ delta }, actor);
    },
    reset(actor = 'owner') {
      if (file && existsSync(file)) { copyFileSync(file, `${file}.prev`); rmSync(file); }
      cache = null; read();
      log({ tool: 'gateway_rules', op: 'reset', actor });
      return read();
    },
  };
}

// For a process that is not the shell (the Claude Code gate, the OpenCode plugin): the compiled walls from the saved file, or the built-in ones when it is missing,
// unreadable or invalid. Never a crash and never a guess.
export function loadCompiledRules({ file = null, home = homedir() } = {}) {
  const f = file ?? `${process.env.SHELL_CFG || `${homedir()}/.config/neon`}/gateway-rules.json`;
  try { if (!existsSync(f)) return compileLists({}, { home }).compiled; const v = validateRules(effectiveFromFile(JSON.parse(readFileSync(f, 'utf8'))), { home }); return v.ok ? v.compiled : compileLists({}, { home }).compiled; }
  catch { return compileLists({}, { home }).compiled; }
}
