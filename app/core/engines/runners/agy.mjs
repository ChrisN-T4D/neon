import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { checkPolicy, makeEmitter, EventQueue, withInstructions, modelArgs, keepPlain, exitMessage } from './types.mjs';

const trunc = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Neon gives every engine exactly one MCP server (the shell gateway), and agy's own tools are snake_case too (`run_command`,
// `write_to_file`), so a name's shape cannot tell the two apart. Match the known server names first, the way opencode.mjs does.
const SERVERS = ['shell'];
// agy's own command execution is shown as the `shell` chip, exactly as codex.mjs does for `command_execution`: it runs inside the
// engines container, which is the sandbox, and the chat already has a chip for that.
const BUILTIN_SHELL = new Set(['run_command']);
export function toolName(raw) {
  const s = String(raw ?? 'unknown');
  if (BUILTIN_SHELL.has(s)) return 'shell';
  for (const name of SERVERS) if (s.startsWith(`${name}_`)) return `mcp__${name}__${s.slice(name.length + 1)}`;
  return s;
}

// Pure translator: one `agy -p --output-format stream-json` line -> contract events.
//   {event:'init',init:{conversation_id?,cwd,tools,permission_mode,model}}        -> run.started
//   {event:'step_update',step_update:{step_index,state,step_type,text_delta,...}} -> message / thought.summary / tool.call / tool.result
//   {event:'result',result:{conversation_id,status,response,error,usage}}         -> run.finished | run.error
// Unlike Codex/OpenCode, agy reports a tool step once, when it is DONE, with its output and any error attached: the call and the
// result are emitted together, in that order, so the chat still shows a chip that closes.
// An answer arrives as many text_delta fragments inside one step: they are buffered per step and emitted as one message
// when the step is DONE (or the run ends), so the chat shows a reply instead of thousands of fragments.
// Buffer streamed answer fragments per step so one reply reaches the chat as one message, not one event per fragment.
function flushAnswers(state, emit) {
  const out = [];
  for (const [key, text] of Object.entries(state.answers ?? {})) {
    if (text.trim()) out.push(emit('message', { role: 'assistant', text }));
    delete state.answers[key];
  }
  return out;
}

export function translate(msg, emit, state = { started: false }) {
  const out = [];
  switch (msg?.event) {
    case 'init': {
      if (!state.started) {
        state.started = true;
        const model = msg.init?.model ?? state.model;
        out.push(emit('run.started', { runner: 'agy', ...(model ? { model } : {}), ...(msg.conversation_id ? { thread: msg.conversation_id } : {}) }));
      }
      break;
    }
    case 'step_update': {
      const s = msg.step_update ?? {};
      // user_input steps carry the prompt itself, tool steps their output, thinking steps the thought: only the rest is the answer
      if (s.text_delta && String(s.text_delta).trim() && !['user_input', 'tool', 'thinking', 'checkpoint'].includes(s.step_type)) {
        state.answers = state.answers ?? {};
        const key = String(s.step_index ?? 'answer');
        state.answers[key] = (state.answers[key] ?? '') + s.text_delta;
        if (s.state === 'DONE') out.push(...flushAnswers(state, emit));
      }
      if (s.step_type === 'tool' && s.state === 'DONE') {
        const info = s.tool_info ?? {};
        const tool = toolName(s.tool_name ?? info.name);
        out.push(emit('tool.call', { tool, phase: 'start', summary: trunc(JSON.stringify(info.parameters ?? {})) }));
        out.push(emit('tool.result', { tool, ok: !info.error }));
      }
      if (s.step_type === 'thinking' && s.text_delta && String(s.text_delta).trim()) out.push(emit('thought.summary', { summary: trunc(String(s.text_delta), 6000) }));
      if (s.usage?.total_tokens > 0) state.tokens = s.usage.total_tokens; // the last step's total is the current context size, not a sum
      break;
    }
    case 'result': {
      const r = msg.result ?? {};
      out.push(...flushAnswers(state, emit));
      if (r.status != null && r.status !== 'SUCCESS') out.push(emit('run.error', errorData(String(r.error ?? 'agy run failed'), { source: 'provider', error: r })));
      else {
        const tokens = r.usage?.total_tokens ?? state.tokens;
        out.push(emit('run.finished', { reason: 'done', ...(tokens ? { tokens, usage: { contextTokens: tokens } } : {}) }));
      }
      break;
    }
    default:
      break;
  }
  return out;
}

// agy is one-shot in print mode (`-p` answers once and exits), so no mid-run steer. `--conversation <id>` resumes.
// Its credentials come from the CLI's own sign-in (~/.gemini), which is why the engines container holds them and nothing else.
export class AgyRunner {
  id = 'agy';
  supportsSteer = false;
  constructor({ bin = 'agy', model = '', extraArgs = [], launch = null, env = null } = {}) {
    this.bin = bin; this.model = model; this.extraArgs = extraArgs; this.launch = launch; this.env = env;
    this.klass = 'cloud'; // an Antigravity account is a Google cloud account; there is no local-model path here
  }

  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', systemPrompt, resume, model, attachments = [], spawnImpl = spawn }) {
    checkPolicy(this, { dataClass });
    const chosen = model || this.model;
    const emit = makeEmitter({ runnerId: this.id, klass: this.klass, session, workspace, dataClass });
    const files = attachments.map((a) => a.path).filter(Boolean);
    const images = attachments.filter((a) => a.kind === 'image' && a.path);
    // agy has no -i image flag in print mode, so attached files are shipped into the container and agy inspects images via its
    // built-in read_file tool (which natively views images and PDFs).
    const imageNote = images.length
      ? `\n\n[Attached ${images.length === 1 ? 'image file' : 'image files'} on disk — call read_file on ${images.length === 1 ? 'this path' : 'these paths'} to inspect ${images.length === 1 ? 'it' : 'them'} before answering:\n${images.map((a) => `- ${a.name ? `"${a.name}": ` : ''}${a.path}`).join('\n')}]`
      : '';
    // agy has no system-prompt flag, so the instructions travel in front of the message (same rule as Codex/OpenCode), and only on a
    // fresh conversation: a resumed one already carries what it was given.
    const body = `${prompt}${imageNote}`;
    const text = resume ? body : withInstructions(systemPrompt, body);
    const args = ['-p', text, '--output-format', 'stream-json', ...modelArgs('--model', chosen),
      ...(resume ? ['--conversation', resume] : []), ...this.extraArgs];
    const L = this.launch ? this.launch(this.bin, args, { files }) : { bin: this.bin, args };
    const child = spawnImpl(L.bin, L.args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], ...((L.env ?? this.env) ? { env: L.env ?? this.env } : {}) });
    const q = new EventQueue(); const state = { started: false, model: chosen, tokens: null, answers: {} };
    let buf = '', finished = false, cancelled = false, stderr = '', sawTerminal = false; const plain = [];
    const finish = (ev) => { if (!finished) { finished = true; if (ev) q.push(ev); q.end(); } };
    const finishCancelled = () => {
      if (finished) return;
      for (const ev of flushAnswers(state, emit)) q.push(ev);
      finish(emit('run.finished', { reason: 'cancelled' }));
    };
    child.stdout.on('data', (d) => {
      if (cancelled || finished) return;
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { keepPlain(plain, line); continue; }
        for (const ev of translate(msg, emit, state)) { if (ev.type === 'run.finished' || ev.type === 'run.error') sawTerminal = true; q.push(ev); }
      }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish(emit('run.error', { message: `cannot start ${this.bin}: ${e.message}` })));
    child.on('close', (code, signal) => {
      if (buf.trim()) keepPlain(plain, buf);
      if (cancelled) finishCancelled();
      else if (sawTerminal) finish();
      else if (code) finish(emit('run.error', errorData(exitMessage(code, stderr, plain), { source: 'runner', exitCode: code })));
      else finish(emit('run.error', errorData(code == null ? exitMessage(null, stderr, plain, { signal }) : 'agy exited without finishing its answer (exit 0)', { source: 'runner' })));
    });
    return {
      id: `${this.id}-${Date.now().toString(36)}`, events: q,
      steer: () => { throw new Error('agy runner cannot be steered mid-run; cancel and restart with --conversation'); },
      cancel: () => { cancelled = true; stopChild(child, { onForced: finishCancelled }); },
    };
  }
}
