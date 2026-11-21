// Shared Job Board policy. Import only from the trusted workbench installation,
// never a task checkout. Settings are read and validated for every start.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateConfig, resolveRole, effectiveModel, engineClass, routeLine } from './engine-roles.mjs';
import { looksStudent } from '../chat/jobs.mjs';

const SAVED = fileURLToPath(new URL('../../data/engine-roles.json', import.meta.url));
const DEFAULTS = fileURLToPath(new URL('../../data/engine-roles.defaults.json', import.meta.url));

export function readBoardRoles({ rolesFile = SAVED, defaultsFile = DEFAULTS } = {}) {
  const file = existsSync(rolesFile) ? rolesFile : defaultsFile;
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('Board role settings are missing or unreadable; no worker was started. Check Settings > Engine roles.'); }
  const checked = validateConfig(raw);
  if (!checked.ok) throw new Error('Board role settings are invalid; no worker was started. Check Settings > Engine roles.');
  return checked.config;
}

export function resolveBoardTask(task, { project = {}, config, rolesFile, defaultsFile } = {}) {
  config ??= readBoardRoles({ rolesFile, defaultsFile });
  const checked = validateConfig(config);
  if (!checked.ok) throw new Error('Board role settings are invalid; no worker was started.');
  config = checked.config;
  const text = [task.title ?? '', task.description ?? ''].join('\n');
  if (looksStudent(text)) {
    if (task.agentType !== 'opencode' || engineClass('opencode', task.model) !== 'local')
      throw new Error('Student-data cards require an explicit private run on the local model; no cloud worker was started.');
    const model = effectiveModel('opencode', task.model);
    return { agentType: 'opencode', model, role: 'private run', reason: 'student data stays private',
      message: routeLine({ role: 'private run', engine: 'opencode', model, reason: 'student data stays private' }),
      instructions: 'Private student-data task. Keep all data local; never send it to cloud tools, memory, vault, or external messages.' };
  }
  // The user, 2026-11-20: an agent picked on the card wins (a card whose agent differs from the project default was picked, by the user or by the shell's card gate,
  // which applies the same rules first); otherwise the role decides, and a role never puts a card on the local model (resolveRole). The local model owns a card only when picked.
  const def = project.defaultAgent || 'claude'; // the Board calls this with the task only; its own default agent is claude
  const picked = task.agentType && task.agentType !== def ? task.agentType : null;
  const d = picked ? { engine: 'auto', role: 'card pick', reason: `agent picked on the card: ${picked}` } : resolveRole({ surface: 'card', text, config });
  const agentType = d.engine === 'auto' ? (task.agentType || project.defaultAgent || 'claude') : d.engine;
  const model = effectiveModel(agentType, d.engine === 'auto' ? task.model : d.model);
  const local = engineClass(agentType, model) === 'local';
  const instructions = local
    ? 'You are the local worker the user picked for this card. Perform only the bounded task on this card and verify your output. Stop and report scope that requires broader judgment. Return work for review; do not accept, merge, deploy, push, or apply it to production. Acceptance belongs to the orchestrator and the user.'
    : 'You own this card (' + d.role + '). Delegate the bounded grunt coding to the local model instead of writing it yourself: boilerplate, test scaffolding, renames, format conversions, first drafts of a function from a spec you write. '
      + 'Run it from the card folder as: ask-local -j "<short job name>" -s "<rules: language, style, output only the code>" -m 4000 "<exact spec: signatures, behaviour, test oracles>" FILE... (files must be inside this card\'s folder; one bounded task per call, one call at a time; it prints its answer, usually in 1-3 minutes). '
      + 'Treat its output as untrusted: read it, diff it and run the tests before anything is written; send it back with a concrete defect list rather than hand-patching. Keep design, correctness-critical and security work, and every accept/merge decision. '
      + 'If ask-local is refused or fails, do the work yourself and say so. In your summary, say which parts the local model wrote. Return this card for review. Production deployment or push requires the user\'s explicit request.';
  return { agentType, model, role: d.role, reason: d.reason,
    message: routeLine({ role: d.role, engine: agentType, model, reason: d.reason }), instructions };
}
