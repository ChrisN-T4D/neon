const textOf = (value) => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);

export function formatToolInput(value) {
  let input = value;
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { return input; } }
  if (!input || typeof input !== 'object') return textOf(input);
  if (Array.isArray(input)) return input.map(formatToolInput).join('\n\n');
  return Object.entries(input).map(([key, item]) => {
    const text = item && typeof item === 'object' ? formatToolInput(item) : textOf(item);
    return `${key}:\n${text}`;
  }).join('\n\n');
}

export function recordTool(c, data, nextId, at = Date.now()) {
  c.toolCalls ??= new Map();
  const key = data.id ? `${data.runId || ''}:${data.id}` : null;
  let m = key && c.toolCalls.get(key);
  if (!m && !key && data.status !== 'running') {
    m = [...c.toolCalls.values()].find((item) => item.tool.name === data.tool && item.tool.status === 'running');
  }
  if (!m) {
    m = { id: nextId(), role: 'tool', at, tool: { name: data.tool || 'tool', status: 'running', input: '', output: '' } };
    c.thread.messages.push(m);
    c.toolCalls.set(key || m.id, m);
  }
  if (data.input !== undefined) m.tool.input = formatToolInput(data.input);
  if (data.output !== undefined) m.tool.output = textOf(data.output);
  if (data.parentId !== undefined) m.tool.parentId = data.parentId;
  m.tool.status = data.status || (data.ok === null ? 'incomplete' : data.ok === false ? 'failed' : data.ok === true ? 'completed' : m.tool.status);
  return m;
}

export function finishTools(c) {
  for (const m of c.toolCalls?.values() || []) {
    if (m.tool.status === 'running') m.tool.status = 'incomplete';
  }
}

// A command or its output can run to hundreds of thousands of characters, and laying that out stalls the page. The card
// shows the start of it; "Copy input" still copies all of the input.
export const SHOWN_CHARS = 20000;
export function shownText(text) {
  if (text.length <= SHOWN_CHARS) return text;
  return `${text.slice(0, SHOWN_CHARS)}\n… ${(text.length - SHOWN_CHARS).toLocaleString('en-US')} more characters not shown`;
}

export function toolCard(m, copy) {
  const t = m.tool;
  if (!m.node) {
    const el = document.createElement('details');
    el.className = 'live-tool';
    el.open = true;
    const summary = document.createElement('summary');
    const title = document.createElement('span'); title.className = 'live-tool-title';
    const preview = document.createElement('span'); preview.className = 'live-tool-preview';
    summary.append(title, preview);
    const input = document.createElement('pre'); input.className = 'live-tool-code';
    const inputCode = document.createElement('code'); input.append(inputCode);
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'u-btn sm'; button.textContent = 'Copy input';
    button.onclick = async () => { button.textContent = await copy(m.tool.input) ? 'Copied' : 'Copy failed'; };
    const output = document.createElement('details'); output.className = 'live-tool-output';
    const outputLabel = document.createElement('summary'); outputLabel.textContent = 'Output';
    const outputPre = document.createElement('pre'); outputPre.className = 'live-tool-code';
    const outputCode = document.createElement('code'); outputPre.append(outputCode);
    output.append(outputLabel, outputPre);
    const empty = document.createElement('div'); empty.className = 'live-tool-empty';
    el.append(summary, input, button, output, empty);
    m.node = el; m.view = { title, preview, input, inputCode, button, output, outputCode, empty };
  }
  const v = m.view;
  const status = { running: 'Using', completed: 'Used', failed: 'Failed', incomplete: 'Incomplete' }[t.status] || t.status;
  m.node.dataset.status = t.status;
  v.title.textContent = `${status} ${t.name}`;
  v.preview.textContent = t.input.slice(0, 1000).replace(/\s+/g, ' ').slice(0, 160);
  v.input.hidden = v.button.hidden = !t.input;
  const input = shownText(t.input);
  if (v.inputCode.textContent !== input) v.inputCode.textContent = input;
  v.output.hidden = !t.output;
  const output = shownText(t.output);
  if (v.outputCode.textContent !== output) v.outputCode.textContent = output;
  v.empty.hidden = Boolean(t.input || t.output);
  v.empty.textContent = 'This engine did not provide command or code details.';
  return m.node;
}
