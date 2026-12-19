import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isQuotaError } from '../lab/quotas.mjs';

const textOf = (v) => typeof v === 'string' ? v : Array.isArray(v) ? v.filter((c) => c.type === 'text').map((c) => c.text || '').join('') : '';
const toolName = (v) => String(v || 'tool').replace(/^(?!mcp__)([^_]+?)__(.+)$/, 'mcp__$1__$2');

// Translators consume CLI transport events, not model-generated JSON. All three
// feed exactly the same session/UI contract as Claude, Antigravity and OpenCode.
export function createCliTranslator(driver) {
  let text = '', contextTokens = 0, threadId = null, terminal = false;
  const seen = new Set();
  return {
    get state() { return { text, contextTokens, threadId, terminal }; },
    translate(msg) {
      const out = [];
      const say = (value, id) => { if (value) { text += value; out.push({ type: 'text_delta', text: value, blockId: id }); } };
      const session = (id) => { if (id) { threadId = id; out.push({ type: 'session', threadId }); } };
      const error = (value) => {
        const message = typeof value === 'string' ? value : value?.message || 'The CLI could not finish the turn.';
        out.push({ type: 'error', message, rateLimited: isQuotaError(message) });
      };
      if (driver === 'codex') {
        const it = msg.item;
        if (msg.type === 'thread.started') session(msg.thread_id);
        if (['item.started', 'item.completed'].includes(msg.type) && it) {
          const complete = msg.type === 'item.completed';
          const key = `${msg.type}:${it.id}`;
          if (seen.has(key)) return [];
          seen.add(key);
          const name = it.type === 'mcp_tool_call' ? `mcp__${it.server}__${it.tool}` : it.type === 'command_execution' ? 'shell' : it.type === 'file_change' ? 'file_change' : it.type === 'web_search' ? 'web_search' : null;
          if (name) {
            const input = it.type === 'command_execution' ? it.command : it.type === 'file_change' ? it.changes : it.type === 'web_search' ? it.query : it.arguments;
            out.push({ type: 'tool_use', id: it.id, name, input });
            if (complete) out.push({ type: 'tool_result', id: it.id, input, isError: Boolean(it.error) || it.status === 'failed' || (it.exit_code != null && it.exit_code !== 0), output: it.aggregated_output ?? it.result ?? it.error });
          } else if (complete && it.type === 'agent_message') say(it.text, it.id);
          else if (complete && it.type === 'reasoning' && it.text) out.push({ type: 'thinking_delta', blockId: it.id, text: it.text });
        }
        if (msg.type === 'turn.completed') { terminal = true; contextTokens = msg.usage?.input_tokens || 0; }
        if (msg.type === 'turn.failed' || msg.type === 'error') { terminal = true; error(msg.error || msg.message); }
      } else if (driver === 'gemini') {
        if (msg.type === 'init') session(msg.session_id);
        if (msg.type === 'message' && msg.role === 'assistant') say(msg.content);
        if (msg.type === 'tool_use') out.push({ type: 'tool_use', id: msg.tool_id, name: msg.tool_name, input: msg.parameters });
        if (msg.type === 'tool_result') out.push({ type: 'tool_result', id: msg.tool_id, isError: msg.status === 'error', output: msg.output });
        if (msg.type === 'error' && msg.severity !== 'warning') error(msg.message);
        if (msg.type === 'result') {
          terminal = true; contextTokens = msg.stats?.input_tokens || 0;
          if (msg.status === 'error') error(msg.error);
        }
      } else if (driver === 'qwen') {
        if (msg.type === 'system') session(msg.session_id);
        const content = msg.message?.content;
        if (msg.type === 'assistant') {
          if (msg.uuid && seen.has(msg.uuid)) return [];
          if (msg.uuid) seen.add(msg.uuid);
          if (typeof content === 'string') say(content, msg.message?.id);
          for (const [i, c] of (Array.isArray(content) ? content : []).entries()) {
            const blockId = msg.message?.id ? `${msg.message.id}:${i}` : undefined;
            if (c.type === 'text') say(c.text, blockId);
            else if (c.type === 'thinking') out.push({ type: 'thinking_delta', blockId, text: c.thinking || '' });
            else if (c.type === 'tool_use') out.push({ type: 'tool_use', id: c.id, parentId: msg.parent_tool_use_id, name: toolName(c.name), input: c.input });
          }
          contextTokens = (msg.message?.usage?.input_tokens || 0) + (msg.message?.usage?.cache_read_input_tokens || 0) || contextTokens;
        }
        if (msg.type === 'user') for (const c of Array.isArray(content) ? content : []) {
          if (c.type === 'tool_result') out.push({ type: 'tool_result', id: c.tool_use_id, isError: Boolean(c.is_error), output: textOf(c.content) });
        }
        if (msg.type === 'result') {
          terminal = true;
          if (msg.is_error || (msg.subtype && msg.subtype !== 'success')) error(msg.error || msg.result);
          else if (!text) say(msg.result);
        }
      }
      return out;
    },
  };
}

const toml = (v) => Array.isArray(v) ? `[${v.map(toml).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.entries(v).map(([k, val]) => `${JSON.stringify(k)}=${toml(val)}`).join(',')}}` : JSON.stringify(v);

export function cliInvocation(driver, spec, { prompt, systemPrompt, resume, model, mcpConfig = {}, attachments = [], nativeTools = true, webSearch = true }, tmpDir) {
  // Keep the existing task/policy prompt, with no presentation requirements.
  const input = systemPrompt ? `${systemPrompt}\n\n---\n\n${prompt}` : prompt;
  const chosen = model || spec.model;
  if (driver === 'codex') {
    const servers = Object.fromEntries(Object.entries(mcpConfig).map(([name, cfg]) => [name,
      cfg.transport === 'http' ? { url: cfg.url, ...(cfg.headers ? { http_headers: cfg.headers } : {}) }
        : { command: cfg.command, args: cfg.args || [], ...(cfg.env ? { env: cfg.env } : {}) }]));
    const args = ['exec', ...(resume ? ['resume', resume] : []), '--json', '--skip-git-repo-check',
      ...(chosen ? ['-m', chosen] : []), '-c', `mcp_servers=${toml(servers)}`,
      ...(!nativeTools ? ['-c', 'features.shell_tool=false', '-c', 'features.multi_agent=false', '-c', 'sandbox_mode="read-only"'] : []),
      ...(!webSearch ? ['-c', 'web_search="disabled"'] : []),
      ...attachments.filter((a) => a.kind === 'image' && a.path).flatMap((a) => ['-i', a.path]), '-'];
    return { args, input, env: {} };
  }
  const servers = Object.fromEntries(Object.entries(mcpConfig).map(([name, cfg]) => [name,
    cfg.transport === 'http' ? { httpUrl: cfg.url, ...(cfg.headers ? { headers: cfg.headers } : {}) }
      : { command: cfg.command, args: cfg.args || [], ...(cfg.env ? { env: cfg.env } : {}) }]));
  const args = ['--output-format', 'stream-json', ...(chosen ? ['-m', chosen] : []), ...(resume ? ['--resume', resume] : [])];
  const file = path.join(tmpDir, 'settings.json');
  if (driver === 'qwen') {
    fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
    args.push('--mcp-config', file);
    const excluded = [...(!nativeTools ? ['run_shell_command', 'read_file', 'read_many_files', 'write_file', 'edit', 'replace', 'glob', 'grep_search', 'list_directory', 'task', 'agent'] : []), ...(!webSearch ? ['web_search', 'web_fetch'] : [])];
    if (excluded.length) args.push('--exclude-tools', excluded.join(','));
    return { args: [...args, '-p', input], input: null, env: {} };
  }
  // Overlay system settings for this child only; retain administrator policies.
  const source = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || '/etc/gemini-cli/settings.json';
  let base = {};
  try { base = JSON.parse(fs.readFileSync(source, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const exclude = [...(base.tools?.exclude || []),
    ...(!nativeTools ? ['run_shell_command', 'read_file', 'read_many_files', 'write_file', 'replace', 'glob', 'grep_search', 'list_directory', 'delegate_to_agent'] : []),
    ...(!webSearch ? ['google_web_search', 'web_fetch'] : [])];
  fs.writeFileSync(file, JSON.stringify({ ...base, mcpServers: servers, tools: { ...base.tools, exclude: [...new Set(exclude)] } }), { mode: 0o600 });
  return { args: [...args, '-p', input], input: null, env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: file } };
}

export function createStructuredCliRunner(spec, driver) {
  return {
    id: spec.id, label: spec.label, tier: spec.tier || 'frontier', contextCap: spec.contextCap || 125000, supportsSteer: false,
    start(options) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-cli-'));
      let invocation;
      try { invocation = cliInvocation(driver, spec, options, tmpDir); }
      catch (err) { fs.rmSync(tmpDir, { recursive: true, force: true }); throw err; }
      const child = spawn(spec.bin, invocation.args, { cwd: options.cwd || process.cwd(), stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...options.env, ...invocation.env } });
      let stderr = '', spawnError = null, stopped = false;
      const exited = new Promise((resolve) => {
        child.on('error', (err) => { spawnError = err; });
        child.on('close', (code) => resolve(code));
      });
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
      child.stdin.on('error', () => {});
      child.stdin.end(invocation.input ?? undefined);
      const events = (async function* () {
        const translator = createCliTranslator(driver);
        let protocol = false, hadError = false;
        try {
          for await (const line of readline.createInterface({ input: child.stdout, crlfDelay: Infinity })) {
            if (!line.trim()) continue;
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            protocol = true;
            for (const ev of translator.translate(msg)) { if (ev.type === 'error') hadError = true; yield ev; }
          }
          const code = await exited;
          if (stopped || spawnError || code !== 0 || !protocol || !translator.state.terminal) {
            const message = stopped ? 'Stopped.' : spawnError?.message || stderr.trim() || `${driver} exited without a complete structured answer. Check the CLI version or select the generic text driver.`;
            if (!hadError) yield { type: 'error', message, rateLimited: isQuotaError(message) };
          }
          yield { type: 'done', ...translator.state, status: stopped ? 'cancelled' : undefined };
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      })();
      return { events, steer: () => false, cancel() { stopped = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3000).unref(); } };
    },
  };
}
