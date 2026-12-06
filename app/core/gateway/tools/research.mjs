// research_folder (docs/NEON-PROJECTS-PLAN.md, phase 5c): one card for a whole lookup. The assistant names a folder and a question; the user's
// tap lets the local model (Strata) read that folder, read-only (core/research/research.mjs). The work runs in the background and its answer
// arrives as its own message in the conversation that asked. Walls: a secret folder is refused; a folder the owner marked private can be researched only
// from a local conversation (Neon Private, a project marked local), because the answer is built from it and goes back to whoever asked.
import { HOST_DEVICE, HOST_HOME } from '../../config/host.mjs';
import { isSecretPath, isStudentPath } from '../../policy/policy.mjs';
import { isNcStudent } from '../nextcloud-policy.mjs';
import { researchText } from '../../research/research.mjs';
import { bad } from '../util.mjs';

export function register({ research = null, deliverResearch = null, devices, add, approve, log, tools }) {
  if (!research) return;
  const studentOf = (source) => (source === 'nextcloud' ? (p) => isNcStudent(p) : (p) => isStudentPath(p));
  const check = (a, caller) => {
    // The device is `machine`, not `device`: the gateway makes every tool with a `device` argument require one, and a Nextcloud lookup has none.
    const source = a.source === 'device' || (a.machine && a.source !== 'nextcloud') ? 'device' : 'nextcloud';
    const folder = String(a.folder ?? '').trim(), question = String(a.question ?? '').trim();
    if (!folder || !folder.startsWith('/') && !folder.startsWith('~/')) bad(`folder must be a full path (a Nextcloud path like /School Work, or a device path like ${HOST_HOME}/notes)`);
    if (folder.split('/').includes('..')) bad('no .. in the folder');
    if (question.length < 8 || question.length > 1000) bad('question: say what to find out, 8 to 1000 characters');
    const device = source === 'device' ? (a.machine ?? null) : null;
    if (source === 'device') { if (!device || !devices.known().includes(device)) bad(`say which device (${devices.known().join(', ')})`); if (isSecretPath(folder)) bad('refused: that folder is behind the secrets wall'); }
    const student = studentOf(source)(folder);
    if (student && caller.class !== 'local') bad(`${folder} is marked as private. The answer would be built from it and come back here, to a cloud engine, so it can only be researched from a local conversation: Neon Private, or a project marked local. (One file or folder in there can be marked "not private" with mark_not_student_data.)`);
    return { source, device, folder, question, student };
  };
  add('research_folder', 'Answer a question from the files in ONE folder (Nextcloud, or a device) with a single approval card, instead of listing and reading file by file. The local model (Strata) reads the folder read-only: Neon picks the passages that match the question from its text files and PDFs, and Strata answers from those with numbered sources. It runs in the background; the answer arrives as its own message. A folder the user marked private can be researched only from a local conversation.',
    { folder: { type: 'string', description: `A Nextcloud path like /School Work, or a device path like ${HOST_HOME}/research_notes` }, question: { type: 'string' }, source: { type: 'string', enum: ['nextcloud', 'device'], description: 'Default nextcloud; device when a machine is given' }, machine: { type: 'string', description: `For source device: which device (see list_nodes), e.g. ${HOST_DEVICE}` } }, ['folder', 'question'],
    async (a, caller) => {
      const c = check(a, caller);
      const r = await approve(caller, 'research_folder', { folder: c.folder, question: c.question, source: c.source, ...(c.device ? { machine: c.device } : {}) }, null);
      log(caller, 'research_folder', 'asked', `${c.source}:${c.folder}`, 'asked', { askId: r.ev.id });
      return { text: r.text, ev: r.ev };
    });
  tools.get('research_folder').say = (a) => ({ say: [`Let Strata (the local model) research ${a.source === 'device' ? `${a.machine}:` : 'Nextcloud '}${a.folder}, read-only, to answer:`, String(a.question ?? '').slice(0, 600),
    'Neon reads the text files and PDFs there, picks the passages that match, and Strata answers from those only, with sources. Nothing is changed.',
    ...(studentOf(a.source)(a.folder) ? ['This folder is marked as private: the answer goes only to this private conversation.'] : [])] });
  // Approved: checked again (an approval never widens the walls), then run in the background; the answer is delivered to the conversation that asked.
  tools.get('research_folder').approved = async (a, caller) => {
    const c = check(a, caller), studentFile = studentOf(c.source);
    const allow = (p) => (c.source === 'device' && isSecretPath(p) ? false : caller.class === 'local' || !studentFile(p));
    log(caller, 'research_folder', 'approved', `${c.source}:${c.folder}`, 'started');
    research.run({ source: c.source, device: c.device, folder: c.folder, question: c.question, allow })
      .then((r) => { log(caller, 'research_folder', 'done', `${c.source}:${c.folder}`, `${r.files} files, ${r.passages} passages`); return deliverResearch?.(caller, researchText(c, r)); })
      .catch((e) => deliverResearch?.(caller, `[Research for ${c.folder} failed: ${String(e.message).slice(0, 300)}]`));
    return `Research started in ${c.folder}: Strata is reading the files now. The answer arrives as its own message, usually within a few minutes. End your turn; don't read the folder yourself meanwhile.`;
  };
}
