// Fake DOM for testing browser code that builds elements with el(tag, attrs, ...kids). First draft by the local 27B (ask27b-card), reviewed here.
// Node shape: { tag, attrs: {}, kids: [], className: '', value: '', textContent (accessor) }

function el(tag, attrs = {}, ...kids) {
  const node = { tag, attrs: {}, kids: [], className: '', value: '' };
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') {
      node.className = v;
      node.attrs.class = v;
    } else if (k === 'text') {
      node.kids.push({ tag: '#text', text: String(v), kids: [], attrs: {} });
    } else if (typeof v === 'function') {
      node[k] = v;
    } else if (v === null || v === undefined) {
      continue;
    } else {
      node.attrs[k] = String(v);
      if (k === 'value') node.value = String(v);
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined) continue;
    if (typeof kid === 'object' && kid.tag) {
      node.kids.push(kid);
    } else {
      node.kids.push({ tag: '#text', text: String(kid), kids: [], attrs: {} });
    }
  }
  node.setAttribute = function (k, v) {
    this.attrs[k] = String(v);
    if (k === 'class') this.className = String(v);
    if (k === 'value') this.value = String(v);
  };
  node.getAttribute = function (k) {
    return this.attrs[k] ?? null;
  };
  node.append = function (...more) {
    for (const kid of more.flat(Infinity)) {
      if (kid === null || kid === undefined) continue;
      if (typeof kid === 'object' && kid.tag) {
        this.kids.push(kid);
      } else {
        this.kids.push({ tag: '#text', text: String(kid), kids: [], attrs: {} });
      }
    }
  };
  Object.defineProperty(node, 'textContent', {
    get() {
      return textOf(node);
    },
    set(v) {
      const s = String(v);
      if (s === '') {
        node.kids = [];
      } else {
        node.kids = [{ tag: '#text', text: s, kids: [], attrs: {} }];
      }
    }
  });
  return node;
}

function textOf(node) {
  if (node.tag === '#text') return node.text;
  return node.kids.map(textOf).join('');
}

function findAll(node, pred) {
  const out = [];
  if (pred(node)) out.push(node);
  for (const kid of node.kids) {
    out.push(...findAll(kid, pred));
  }
  return out;
}

function bySection(root, key) {
  const found = findAll(root, (n) => n.attrs && n.attrs['data-section'] === key);
  return found.length ? found[0] : null;
}

export { el, textOf, findAll, bySection };
export { textOf as nodeText };
