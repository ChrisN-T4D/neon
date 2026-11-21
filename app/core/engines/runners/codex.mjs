import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { checkPolicy, makeEmitter, EventQueue, withInstructions, modelArgs, keepPlain, exitMessage } from './types.mjs';

const trunc = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Pure translator: one `codex exec --json` line -> contract events. `state` maps item ids to tool names.
export function translate(msg, emit, state = { tools: new Map() }) {
  const out = [];
  const it = msg.item;
  switch (msg.type) {
    case 'thread.started': out.push(emit('run.started', { runner: 'codex', ...(state.model ? { model: state.model } : {}), thread: msg.thread_id })); break;
    case 'item.started':
      if (it?.type === 'mcp_tool_call') {
        const tool = `mcp__${it.server}__${it.tool}`; state.tools.set(it.id, tool);
        out.push(emit('tool.call', { tool, phase: 'start' }));
      } else if (it?.type === 'command_execution') {
        state.tools.set(it.id, 'shell'); out.push(emit('tool.call', { tool: 'shell', phase: 'start', summary: trunc(String(it.command ?? '')) }));
      }
      break;
    case 'item.completed':
      if (it?.type === 'agent_message' && it.text?.trim()) out.push(emit('message', { role: 'assistant', text: it.text }));
      else if (it?.type === 'mcp_tool_call') out.push(emit('tool.result', { tool: state.tools.get(it.id) ?? `mcp__${it.server}__${it.tool}`, ok: !it.error && it.status !== 'failed' }));
      else if (it?.type === 'command_execution') out.push(emit('tool.result', { tool: 'shell', ok: it.exit_code === 0 || it.status === 'completed' }));
      else if (it?.type === 'reasoning' && it.text) out.push(emit('thought.summary', { summary: trunc(it.text, 6000) }));
      else if (it?.type === 'todo_list' && Array.isArray(it.items)) out.push(emit('plan.set', { steps: it.items.map((x) => ({ text: x.text ?? '', status: x.completed ? 'done' : 'todo' })) }));
      break;
    case 'turn.completed': out.push(emit('run.finished', { reason: 'done', ...(msg.usage ? { tokens: (msg.usage.input_tokens ?? 0) + (msg.usage.output_tokens ?? 0) } : {}) })); break;
    case 'turn.failed': case 'error': out.push(emit('run.error', errorData(String(msg.error?.message ?? msg.message ?? 'codex error'), { source: 'provider', error: msg.error ?? {} }))); break;
  }
  return out;
}

// Codex exec is one-shot: steer is not supported mid-run (it would need `codex app-server`). Steering restarts with resume.
export class CodexRunner {
  id = 'codex';
  klass = 'cloud';
  supportsSteer = false;
  // launch(bin, args) -> { bin, args, env? } lets a caller wrap the process (e.g. in runner/sandbox.sh).
  // model: '' (the default) passes no flag, so Codex uses its own default (~/.codex/config.toml, which the shell cannot read); start({ model }) overrides it for one run.
  constructor({ bin = 'codex', extraArgs = [], launch = null, env = null, model = '' } = {}) { this.bin = bin; this.extraArgs = extraArgs; this.launch = launch; this.env = env; this.model = model; }

  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', sandbox = 'read-only', systemPrompt, resume, persist = false, attachments = [], model, spawnImpl = spawn }) {
    checkPolicy(this, { dataClass });
    const chosen = (model ?? this.model) || '', flags = modelArgs('-m', chosen); // -m is an option of `codex exec` itself, so it goes right after `exec` (before `resume`), where a fresh and a resumed run both accept it
    const emit = makeEmitter({ runnerId: this.id, klass: this.klass, session, workspace, dataClass });
    const common = ['--json', '--skip-git-repo-check', ...this.extraArgs];
    // Images are shown to the model with -i, placed first: it takes a list, so a later flag has to end it. Every attachment's path also goes
    // to launch() so a sandbox can mount exactly those files read-only (other files are read by the model through that path).
    const imgs = attachments.filter((a) => a.kind === 'image').flatMap((a) => ['-i', a.path]);
    const args = resume
      ? ['exec', ...flags, 'resume', resume, ...imgs, ...common, '-']
      : ['exec', ...flags, ...imgs, ...common, ...(persist ? [] : ['--ephemeral']), '-s', sandbox, '-C', cwd, '-'];
    if (!resume) prompt = withInstructions(systemPrompt, prompt);
    const L = this.launch ? this.launch(this.bin, args, { files: attachments.map((a) => a.path) }) : { bin: this.bin, args };
    const child = spawnImpl(L.bin, L.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], ...((L.env ?? this.env) ? { env: L.env ?? this.env } : {}) });
    const q = new EventQueue();
    const state = { tools: new Map(), ...(chosen ? { model: chosen } : {}) };
    let buf = '', finished = false, cancelled = false, stderr = '', sawTerminal = false; const plain = []; // plain: the last non-JSON stdout lines, for the error text (audit F19)
    const finish = (ev) => { if (!finished) { finished = true; if (ev) q.push(ev); q.end(); } };
    child.stdout.on('data', (d) => {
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
      if (buf.trim()) keepPlain(plain, buf); // a last line with no newline
      if (cancelled) finish(emit('run.finished', { reason: 'cancelled' }));
      else if (sawTerminal) finish();
      else if (code) finish(emit('run.error', errorData(exitMessage(code, stderr, plain), { source: 'runner', exitCode: code })));
      // No turn.completed and no error: a quiet exit 0, or a signal we did not send. Say so, or every screen keeps showing "working" (audit F17).
      else finish(emit('run.error', errorData(code == null ? exitMessage(null, stderr, plain, { signal }) : 'codex exited without finishing its answer (exit 0)', { source: 'runner' })));
    });
    child.stdin.on('error', () => {}); // a CLI that exits before reading its prompt must not crash the shell with an unhandled EPIPE (audit F28)
    child.stdin.end(prompt);
    return {
      id: `${this.id}-${Date.now().toString(36)}`, events: q,
      steer: () => { throw new Error('codex runner cannot be steered mid-run; cancel and restart with resume'); },
      cancel: () => { cancelled = true; stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) }); },
    };
  }
}
