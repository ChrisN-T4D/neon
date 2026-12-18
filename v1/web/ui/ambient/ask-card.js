// Shared by Ambient and classic chat. Keep form values in the DOM across streaming redraws.
export function buildAskCard(data, send) {
  if (!document.getElementById('neon-input-card-style')) {
    const style = document.createElement('link'); style.id = 'neon-input-card-style'; style.rel = 'stylesheet';
    style.href = new URL('./ask-card.css', import.meta.url).href; document.head.append(style);
  }
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const root = el('form', '', 'msg-card neon-input-card');
  root.setAttribute('aria-label', data.kind === 'approval' ? 'Needs your approval' : 'Question for you');
  root.dataset.askId = data.askId;
  root.append(el('strong', data.kind === 'approval' ? 'Needs your approval' : 'Your answer is needed', 'msg-card-title'));
  root.append(el('p', data.question));
  for (const detail of data.details || []) root.append(el('pre', detail));
  const controls = el('div');
  const status = el('div'); status.setAttribute('role', 'status');
  root.append(controls, status);
  const readers = new Map();
  const fieldsets = [];
  let sending = false, settled = false;
  const submit = async (body) => {
    if (sending || settled) return;
    sending = true; disable(true); status.textContent = 'Sending…';
    try {
      await send(body);
      settle({ outcome: data.kind === 'approval' ? (body.choice === 'Approve' ? 'approved' : 'denied') : body.cancel ? 'cancelled' : 'answered', answer: body.answer });
    } catch (err) {
      sending = false;
      if (!settled) { disable(false); updateVisibility(); status.textContent = `Could not send: ${err.message}`; }
    }
  };
  const disable = (value) => controls.querySelectorAll('button,input,select,textarea').forEach((n) => { n.disabled = value; });
  const button = (label, action) => {
    const b = el('button', label, 'u-btn'); b.type = 'button'; b.onclick = action; controls.append(b); return b;
  };
  function settle(result) {
    settled = true; disable(true); root.classList.add('done');
    const labels = { approved: data.automatic ? 'Approved automatically (Approve for me is on)' : 'Approved for this request', denied: 'Denied', cancelled: 'Cancelled', expired: 'This request has ended' };
    status.textContent = labels[result.outcome] || `Answered${result.answer ? `: ${Object.values(result.answer).map((v) => Array.isArray(v) ? v.join(', ') : String(v)).join(' · ')}` : ''}`;
  }
  function updateVisibility() {
    const values = Object.fromEntries([...readers].map(([k, read]) => [k, read()]));
    for (const [f, box] of fieldsets) {
      box.hidden = !(f.when || []).every((w) => w.op === 'neq' ? values[w.key] !== w.value : values[w.key] === w.value);
      box.querySelectorAll('input,select,textarea').forEach((n) => { n.disabled = box.hidden || settled || sending; });
    }
  }
  if (data.kind === 'approval') {
    button('Approve once', () => submit({ choice: 'Approve' }));
    button('Deny', () => submit({ choice: 'Deny' }));
  } else {
    for (const f of data.fields || []) {
      if (f.hidden) continue;
      const box = el('fieldset'); fieldsets.push([f, box]); controls.append(box);
      box.append(el('legend', f.title || f.key));
      if (f.description) box.append(el('p', f.description));
      if (f.type === 'external') {
        try {
          const url = new URL(f.url);
          if (['https:', 'http:'].includes(url.protocol)) {
            const link = el('a', 'Open authorization page'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; box.append(link);
          }
        } catch {}
        continue;
      }
      let input, read;
      const options = f.options || [];
      if (f.type === 'multiselect') {
        const checks = options.map((o) => {
          const label = el('label'); const check = el('input'); check.type = 'checkbox'; check.value = o.value;
          check.checked = (f.default || []).includes(o.value);
          label.append(check, document.createTextNode(` ${o.label || o.value}${o.description ? ` — ${o.description}` : ''}`)); box.append(label);
          return check;
        });
        let custom;
        if (f.custom) { custom = el('input'); custom.placeholder = 'Another answer'; custom.setAttribute('aria-label', `${f.title || f.key}: another answer`); box.append(custom); }
        read = () => [...checks.filter((n) => n.checked).map((n) => n.value), ...(custom?.value.trim() ? [custom.value.trim()] : [])];
      } else {
        if (options.length && f.custom === false || f.type === 'boolean') {
          input = el('select'); const blank = el('option', 'Choose…'); blank.value = ''; input.append(blank);
          for (const o of f.type === 'boolean' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] : options) {
            const opt = el('option', `${o.label || o.value}${o.description ? ` — ${o.description}` : ''}`); opt.value = o.value; input.append(opt);
          }
        } else {
          input = el('input'); input.type = ['number', 'integer'].includes(f.type) ? 'number' : f.format === 'email' ? 'email' : 'text';
          if (f.type === 'integer') input.step = '1';
          else if (f.type === 'number') input.step = 'any';
          for (const [prop, value] of Object.entries({ min: f.minimum, max: f.maximum, minLength: f.minLength, maxLength: f.maxLength, pattern: f.pattern, placeholder: f.placeholder })) {
            if (value !== undefined) input[prop] = value;
          }
          if (options.length) {
            for (const o of options) {
              const choice = el('button', `${o.label || o.value}${o.description ? ` — ${o.description}` : ''}`, 'u-btn');
              choice.type = 'button'; choice.onclick = () => { input.value = o.value; updateVisibility(); }; box.append(choice);
            }
            const list = el('datalist'); list.id = `ask-options-${Math.random().toString(36).slice(2)}`; input.setAttribute('list', list.id);
            for (const o of options) { const opt = el('option'); opt.value = o.value; opt.label = `${o.label || o.value}${o.description ? ` — ${o.description}` : ''}`; list.append(opt); }
            box.append(list);
          }
        }
        input.setAttribute('aria-label', f.title || f.key);
        input.required = Boolean(f.required);
        if (f.default !== undefined) input.value = String(f.default);
        box.append(input);
        read = () => input.value === '' ? undefined : f.type === 'boolean' ? input.value === 'true' : ['number', 'integer'].includes(f.type) ? Number(input.value) : input.value;
      }
      readers.set(f.key, read);
    }
    const go = button('Send answer', () => { if (root.reportValidity()) root.requestSubmit(); });
    go.classList.add('pri');
    button('Cancel question', () => submit({ cancel: true }));
    root.addEventListener('submit', (e) => {
      e.preventDefault();
      const answer = Object.fromEntries([...readers].filter(([key]) => !fieldsets.find(([f]) => f.key === key)?.[1].hidden).map(([k, read]) => [k, read()]).filter(([, v]) => v !== undefined));
      for (const [f, box] of fieldsets) {
        if (box.hidden || f.type !== 'multiselect') continue;
        const n = answer[f.key]?.length || 0;
        if (n < (f.minItems ?? (f.required ? 1 : 0)) || n > (f.maxItems ?? Infinity)) { status.textContent = `Check the number of choices for ${f.title || f.key}.`; return; }
      }
      void submit({ answer });
    });
    controls.addEventListener('input', updateVisibility);
    controls.addEventListener('change', updateVisibility);
    updateVisibility();
  }
  return { el: root, settle };
}
