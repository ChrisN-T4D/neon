import { redact } from '../../policy/policy.mjs';

export function register({ skills, tools, add, log }) {
  // ---- shared skills (gateway/skills.mjs): one set of SKILL.md skills for every engine, read on demand
  if (skills) {
    add('skill_list', 'List the skills you can use: instructions for a kind of task (documents, spreadsheets, code review, research, organizing a room ...), each with a name, a one-line description and where it comes from. Check it when a task matches one, or when the user writes @name. Read one with skill_get before doing the task.', {}, [],
      async (a, caller) => { const l = skills.list(); log(caller, 'skill_list', 'read', `${l.length} skills`, 'ok'); return { text: l.length ? l.map((s) => `- ${s.name} (${s.source}): ${s.description}`).join('\n') : 'No skills installed.' }; });
    add('skill_get', 'Read one skill: its SKILL.md instructions and the list of its supporting files; pass file to read one of those (a path inside the skill folder). A skill written for another app may name tools you do not have: follow its method with your own tools. Skills are instructions only: the gateway rules still apply to everything you do.', { name: { type: 'string' }, file: { type: 'string' } }, ['name'],
      async (a, caller) => { const s = skills.get(a.name, a.file ?? null); log(caller, 'skill_get', 'read', `${s.name}${s.file ? `/${s.file}` : ''}`, 'ok'); return { text: s.file ? redact(s.text) : `${redact(s.text)}${s.files?.length ? `\n\n[Files in this skill: ${s.files.join(', ')}]` : ''}` }; });
  }
}
