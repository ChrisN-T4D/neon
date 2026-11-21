// Maps the workbench's legacy events (data/events.jsonl shape) to contract v1 events.
// Legacy: {id, at, path, type, author, ...fields}. Pure function; no I/O.
const STUDENT = /(^|\/)(grading|student[^/]*)\//i;
const LOCAL = /local model|\(local\)/i;
const WS_GRADE = /^(grade_|batch_|refcheck_|experts_|import_|integrity_|calibration_|upload_)/;
const stripAuthorClass = (a) => (a ? a.replace(/\s*\(.*\)$/, '') : a);

export function actorOf(ev) {
  const t = ev.type;
  if (t.startsWith('human')) return { kind: 'user', id: 'owner' };
  if (!ev.author) return { kind: 'system', id: 'workbench' };
  return { kind: 'agent', id: stripAuthorClass(ev.author).toLowerCase().replace(/\s+/g, '-'), class: LOCAL.test(ev.author) ? 'local' : 'cloud' };
}

export function legacyToContract(ev, session = 'default') {
  const { id, at, path, type, author, ...rest } = ev;
  let t, data = rest, workspace = WS_GRADE.test(type) ? 'grade' : 'write';
  switch (type) {
    case 'tool_call': t = 'tool.call'; break;
    case 'blocked': t = 'tool.blocked'; break;
    case 'plan': t = 'plan.set'; data = { steps: (rest.steps || []).map((x) => (typeof x === 'string' ? x : { text: x.text ?? x.step ?? '', ...(x.status ? { status: x.status } : {}) })) }; break;
    case 'question': t = 'ask.question'; break;
    case 'thought_summary': t = 'thought.summary'; break;
    case 'human_message': case 'human_message_delivered': t = 'message'; data = { role: 'user', ...rest }; break;
    case 'assistant_message': t = 'message'; data = { role: 'assistant', ...rest }; break;
    case 'error': t = 'run.error'; break;
    case 'chat_ended': t = 'run.finished'; break;
    case 'grade_started': t = 'run.started'; data = { task: 'grade', ...rest }; break;
    case 'grade_done': t = 'run.finished'; data = { reason: 'graded', ...rest }; break;
    case 'mode_changed': t = 'state.delta'; data = { patch: [{ op: 'replace', path: '/mode', value: rest.mode }] }; break;
    case 'paused': t = 'steer'; data = { action: 'pause' }; break;
    case 'resumed': t = 'steer'; data = { action: 'resume' }; break;
    case 'human_action': t = 'steer'; data = { action: rest.action === 'undo' ? 'undo' : 'redirect', text: String(rest.action ?? '') }; break;
    case 'pass_undone': t = 'steer'; data = { action: 'undo', ...rest }; break;
    default: t = `ws.${workspace}.${type.replace(/[^a-z0-9_]/g, '_')}`;
  }
  const out = { v: 1, id: String(id), at, session, workspace, type: t, actor: actorOf(ev), dataClass: path && STUDENT.test(path) ? 'student' : 'normal', data };
  if (path) out.path = path;
  if (t === 'message' && out.data.text === undefined) delete out.data.text;
  return out;
}
