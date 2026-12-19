// Thinking is kept separate from replies and speech, including when opening history.
export function startThinking(c, id, at = Date.now()) {
  if (!c.thinkMsg) {
    c.thinkMsg = { id, at, role: 'thinking', text: '', active: true };
    c.thread.messages.push(c.thinkMsg);
  }
  return c.thinkMsg;
}

export function finishThinking(c) {
  if (!c.thinkMsg) return;
  c.thinkMsg.active = false;
  if (!c.thinkMsg.text.trim()) {
    c.thread.messages = c.thread.messages.filter((m) => m !== c.thinkMsg);
  }
  c.thinkMsg = null;
}

export function thinkingCard(m) {
  if (!m.node) {
    const el = document.createElement('details');
    el.className = 'live-thinking';
    const summary = document.createElement('summary');
    const label = document.createElement('span');
    label.className = 'live-thinking-label';
    const peek = document.createElement('span');
    peek.className = 'live-thinking-peek';
    peek.setAttribute('aria-hidden', 'true');
    const body = document.createElement('div');
    body.className = 'live-thinking-body';
    summary.append(label, peek);
    el.append(summary, body);
    m.node = el;
    m.view = { label, peek, body };
  }
  m.node.dataset.active = String(m.active);
  m.view.label.textContent = m.active ? (m.text ? 'Thinking…' : 'Starting…') : 'Thinking';
  const flat = m.text.replace(/\s+/g, ' ').trim();
  m.view.peek.textContent = flat.length > 160 ? `…${flat.slice(-159)}` : flat;
  const follow = m.view.body.scrollHeight - m.view.body.scrollTop - m.view.body.clientHeight < 40;
  if (m.view.body.textContent !== m.text) m.view.body.textContent = m.text;
  if (follow) m.view.body.scrollTop = m.view.body.scrollHeight;
  return m.node;
}
