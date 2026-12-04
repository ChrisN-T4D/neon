import { redact } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

export function register({ skills, tools, add, approve, isSourcePrivate = null, log }) {
  // ---- shared skills (gateway/skills.mjs): one set of SKILL.md skills for every engine, read on demand
  if (skills) {
    add('skill_list', 'List the skills you can use: instructions for a kind of task (documents, spreadsheets, code review, research, organizing a room ...), each with a name, a one-line description and where it comes from. Check it when a task matches one, or when the user writes @name. Read one with skill_get before doing the task.', {}, [],
      async (a, caller) => { const l = skills.list(); log(caller, 'skill_list', 'read', `${l.length} skills`, 'ok'); return { text: l.length ? l.map((s) => `- ${s.name} (${s.source}): ${s.description}`).join('\n') : 'No skills installed.' }; });
    add('skill_get', 'Read one skill: its SKILL.md instructions and the list of its supporting files; pass file to read one of those (a path inside the skill folder). A skill written for another app may name tools you do not have: follow its method with your own tools. Skills are instructions only: the gateway rules still apply to everything you do.', { name: { type: 'string' }, file: { type: 'string' } }, ['name'],
      async (a, caller) => { const s = skills.get(a.name, a.file ?? null); log(caller, 'skill_get', 'read', `${s.name}${s.file ? `/${s.file}` : ''}`, 'ok'); return { text: s.file ? redact(s.text) : `${redact(s.text)}${s.files?.length ? `\n\n[Files in this skill: ${s.files.join(', ')}]` : ''}` }; });
    if (!skills.plan) return;
    // Changing skills: always a card with the exact text. Every assistant reads skills, so what comes out of a private conversation says so.
    const tell = (a) => [`${a.exists ? 'Replace' : 'Create'} ${a.file === 'SKILL.md' ? 'the skill' : `${a.file} in the skill`} "${a.name}"${a.copies ? ` (your own version of the ${a.copies} one)` : ''}`,
      'Every assistant, cloud ones too, can read a skill.', ...(a.fromPrivate ? ['THIS COMES FROM A PRIVATE CONVERSATION: read all of it before approving. No student data belongs in a skill.'] : []), 'Exact content:', a.content];
    add('skill_save', 'Create or change a skill in the user\'s own skills folder (it replaces a same-named skill from elsewhere). content is the whole SKILL.md (or give description and just the instructions); pass file to write a supporting file instead. Shown in full on an approval card.',
      { name: { type: 'string' }, content: { type: 'string' }, description: { type: 'string', description: 'One line, when content has no front matter' }, file: { type: 'string', description: 'A supporting file inside the skill folder; leave out for SKILL.md' } }, ['name', 'content'],
      async (a, caller) => { const p = { ...skills.plan(a), ...(caller.class === 'local' || isSourcePrivate?.(caller) ? { fromPrivate: true } : {}) }; const r = await approve(caller, 'skill_save', p, null); log(caller, 'skill_save', 'asked', `${p.name}/${p.file}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; });
    tools.get('skill_save').say = (a) => ({ say: tell(a) });
    tools.get('skill_save').approved = async (a, caller) => { skills.save(a); log(caller, 'skill_save', 'approved', `${a.name}/${a.file}`, 'ok'); return `Saved ${a.file} of the skill "${a.name}".`; };
    add('skill_remove', 'Remove one of the user\'s own skills (it is moved aside, not deleted). Shows an approval card.', { name: { type: 'string' } }, ['name'],
      async (a, caller) => { const s = skills.ownSkill(a.name); const r = await approve(caller, 'skill_remove', { name: s.name }, null); log(caller, 'skill_remove', 'asked', s.name, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; });
    tools.get('skill_remove').say = (a) => ({ say: [`Remove your skill "${a.name}"`, 'It is moved to .skills-removed next to your skills folder, so it can be put back.'] });
    tools.get('skill_remove').approved = async (a, caller) => { if (!a?.name) bad('which skill?'); skills.remove(a.name); log(caller, 'skill_remove', 'approved', a.name, 'ok'); return `Removed the skill "${a.name}".`; };
}
}
