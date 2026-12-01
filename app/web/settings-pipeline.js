// Settings > Pipeline: Neon's build pipeline as boxes you can drag (Map) or as one top-to-bottom flow (List, the default on
// a phone). Click a box to change its model or its rules. What it saves IS the pipeline the job runner uses
// (core/pipeline/config.mjs, via /pipeline/config); every edit is checked by the runner's own validator on the server, so
// nothing the runner would refuse can be saved. Each save is a new version: running jobs finish on theirs. Box positions
// are only layout, kept in this browser. Built from the clickable mockup the owner approved (docs/NEON-PIPELINE-PLAN.md).
(() => {
  const NS = window.neonSettings; if (!NS) return;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const LOCK = svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>');
  const CHEV = svg('<polyline points="9 18 15 12 9 6"/>');
  const SWITCH = svg('<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>');
  const LOOP = svg('<polyline points="1 4 1 10 7 10"/><path d="M3.5 15a9 9 0 1 0 2.1-9.4L1 10"/>');
  const ICON = {
    msg: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
    intake: svg('<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>'),
    front: svg('<path d="M21 11.5a8.4 8.4 0 0 1-9 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7A8.4 8.4 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5z"/>'),
    plan: svg('<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>'),
    card: svg('<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
    exec: svg('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>'),
    checks: svg('<path d="M22 11.1V12a10 10 0 1 1-5.9-9.1"/><polyline points="22 4 12 14 9 11"/>'),
    review: svg('<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'),
    accept: svg('<polyline points="20 6 9 17 4 12"/>'),
    ship: svg('<polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.4 18.4A5 5 0 0 0 18 9h-1.3A8 8 0 1 0 3 16.3"/>'),
    bulb: svg('<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z"/>'),
    panel: svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>'),
    scope: svg('<path d="M21.3 8.7 8.7 21.3a1 1 0 0 1-1.4 0l-4.6-4.6a1 1 0 0 1 0-1.4L15.3 2.7a1 1 0 0 1 1.4 0l4.6 4.6a1 1 0 0 1 0 1.4z"/><path d="m7.5 10.5 2 2"/><path d="m10.5 7.5 2 2"/><path d="m13.5 4.5 2 2"/><path d="m4.5 13.5 2 2"/>'),
    diff: svg('<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M11 18H8a2 2 0 0 1-2-2V9"/>'),
    worker: svg('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9l-3.8 3.8z"/>'),
  };
  const SHORT = { local: 'Local', opencode: 'OpenCode', claude: 'Claude', codex: 'Codex', qwen: 'Qwen', agy: 'Gemini' };
  const MODEL = { strata: 'Strata (fast)', 'strata:low': 'Strata (low effort)', 'strata:medium': 'Strata (medium effort)', 'strata:high': 'Strata (high effort)', 'local/strata': 'Strata', 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-fable-5-2': 'Fable 5.2', 'claude-haiku-5-5': 'Haiku 5.5', default: 'account default' };
  const KIND_SHORT = { code1: 'one-file code', codeN: 'multi-file code', boiler: 'boilerplate', tests: 'tests', tables: 'tables', docs: 'docs', ui: 'UI and CSS', writing: 'writing', research: 'research' };
  const ABOUT = {
    decider: 'Reads each message and answers one question: chat, brainstorm, quick fix or job? (In shadow for now: it decides, nothing acts on it yet.)',
    front: 'Answers everyday chat, and can hand a request off as a job.',
    orchestrator: 'Writes the plan, re-plans a step that keeps failing, and signs off at the end.',
    reviewer: 'Reads the spec, the diff and the check results, then answers pass or fail with a list of defects.',
    thinker: 'Brainstorms with you: options, trade-offs and questions back. It reads, but never changes anything.',
    fixer: 'Sizes a small change first, then makes it in a scratch copy of the repo.',
  };
  const STAGE_ROLE_NODE = { decider: 'intake', front: 'front', orchestrator: 'plan', reviewer: 'review', thinker: 'brain', fixer: 'fixer' };
  const AREA = { routes: 'exec', exec: 'exec', checks: 'checks', card: 'card', scope: 'scope', fchecks: 'fchecks', panel: 'panel', reviewer: 'review' };
  const REVIEW_MODE = { auto: 'Review: only when the repo has no tests', always: 'Review: every fix', never: 'Review: never' };
  const STAGES = [
    { id: 'msg', type: 'trigger', icon: 'msg', title: 'Chat message', sub: 'Anything you send Neon', x: 20, y: 330 },
    { id: 'intake', type: 'stage', icon: 'intake', title: 'Intake', sub: 'Which lane?', role: 'decider', x: 260, y: 330 },
    { id: 'front', type: 'stage', icon: 'front', title: 'Front chat', sub: 'Everyday answers', role: 'front', x: 560, y: 0 },
    { id: 'brain', type: 'stage', icon: 'bulb', title: 'Brainstorm', sub: 'Thinks it through with you, read-only', role: 'thinker', x: 560, y: 150 },
    { id: 'panel', type: 'panel', icon: 'panel', title: 'Panel', sub: 'Other models, only when you ask', x: 800, y: 150 },
    { id: 'scope', type: 'gate', icon: 'scope', title: 'Scope check', sub: 'Sized before any edit', x: 560, y: 420 },
    { id: 'fixer', type: 'stage', icon: 'worker', title: 'Fixer', sub: 'Edits a scratch copy', role: 'fixer', x: 800, y: 420 },
    { id: 'fchecks', type: 'gate', icon: 'checks', title: 'Checks', sub: 'Neon runs tests and scope', x: 1040, y: 420 },
    { id: 'fcard', type: 'gate', icon: 'diff', title: 'Diff card', sub: 'You approve what it did', x: 1280, y: 420 },
    { id: 'plan', type: 'stage', icon: 'plan', title: 'Plan', sub: 'Steps, files, checks and ship', role: 'orchestrator', x: 560, y: 690 },
    { id: 'card', type: 'gate', icon: 'card', title: 'Plan card', sub: 'You approve the job once', x: 800, y: 690 },
    { id: 'exec', type: 'gate', icon: 'exec', title: 'Execute', sub: 'Hands each step to its role', x: 1040, y: 690 },
    { id: 'checks', type: 'gate', icon: 'checks', title: 'Checks', sub: 'Neon runs tests and scope', x: 1320, y: 690 },
    { id: 'review', type: 'stage', icon: 'review', title: 'Review', sub: 'Second opinion on each diff', role: 'reviewer', x: 1560, y: 690 },
    { id: 'accept', type: 'stage', icon: 'accept', title: 'Accept', sub: 'Full checks, then sign-off', role: 'orchestrator', x: 1800, y: 690 },
    { id: 'ship', type: 'gate', icon: 'ship', title: 'Ship', sub: 'Backup, push, deploy, verify', x: 2060, y: 570 },
  ];
  const WORKER_POS = { coder: [760, 970], designer: [1020, 970], stratahigh: [1280, 970], codexcoder: [1540, 970], researcher: [1800, 970] };
  const LAYOUT_KEY = 'neon.pipeline.layout.v1', VIEW_KEY = 'neon.pipeline.view.v1';
  const store = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
  const marker = (id) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z"/></marker>`;
  const line = (stroke, dash = '') => `<svg viewBox="0 0 30 10"><line x1="0" y1="5" x2="30" y2="5" stroke="${stroke}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/></svg>`;
  const MARKUP = `
    <header class="bar">
      <div class="crumbs"><h1>Pipeline</h1><span class="pl-chip ok" id="pl-ver">Loading…</span><span class="pl-chip dirty" id="pl-dirty" hidden>Unsaved changes</span></div>
      <div class="actions">
        <div class="seg" role="group" aria-label="View"><button type="button" data-v="map" aria-pressed="true">Map</button><button type="button" data-v="list" aria-pressed="false">List</button></div>
        <button id="pl-add" type="button">+ Add role</button>
        <div class="zoom" role="group" aria-label="Zoom"><button id="pl-zout" type="button" aria-label="Zoom out">−</button><button id="pl-fit" type="button">Zoom to fit</button><button id="pl-zin" type="button" aria-label="Zoom in">+</button></div>
        <button id="pl-reset" type="button">Reset to default</button>
        <button id="pl-save" type="button" class="primary" disabled>Saved</button>
      </div>
    </header>
    <p class="lede">How Neon handles a message: chat, a brainstorm, a quick fix, or a full job that ships. <span id="pl-how"></span> Grey boxes with a lock are safety steps: you can tune them but not remove them. The student-data and secrets walls aren't here: they aren't settings.</p>
    <div class="work">
      <section class="canvas-wrap" aria-label="Pipeline">
        <div class="canvas" id="pl-canvas" tabindex="0" aria-label="Pipeline canvas. Arrow keys move the selected box.">
          <div class="world" id="pl-world">
            <svg id="pl-edges" width="4000" height="3000" aria-hidden="true"><defs>${['ar-flow', 'ar-route', 'ar-fallback', 'ar-back', 'ar-switch', 'ar-consult', 'ar-hot'].map(marker).join('')}</defs><g id="pl-eg"></g></svg>
            <div id="pl-labels"></div><div id="pl-nodes"></div>
          </div>
        </div>
        <div class="list" id="pl-list" aria-label="Pipeline, top to bottom"></div>
        <div class="legend">
          <span class="maponly">${line('var(--muted)')}Flow</span><span class="maponly">${line('var(--agent)')}Hand-off to a worker</span><span class="maponly">${line('var(--agent)', '6 4')}Fallback</span>
          <span class="maponly">${line('var(--bad)', '4 4')}Failed step goes back</span><span class="maponly">${line('var(--accent)', '6 4')}Switches lane</span><span class="maponly">${line('var(--muted)', '2 4')}Only when you ask</span>
          <span><span class="where local">Local</span>may see student data</span><span><span class="where cloud">Cloud</span>never sees it</span>
        </div>
      </section>
      <aside class="side"><div class="panel issues" id="pl-issues" aria-live="polite"></div><div class="panel" id="pl-insp"></div></aside>
    </div>
    <div class="scrim" id="pl-scrim" hidden></div>
    <div class="pl-toast" id="pl-toast" role="status" hidden></div>`;

  NS.register({ id: 'pipeline', label: 'Pipeline', mount });

  function mount(host) {
    const root = document.createElement('div'); root.className = 'pled'; root.innerHTML = MARKUP; host.replaceChildren(root);
    const $ = (s) => root.querySelector(s);
    const canvas = $('#pl-canvas'), world = $('#pl-world'), nodesEl = $('#pl-nodes'), insp = $('#pl-insp');
    const view = { x: 0, y: 0, s: 1 }, narrow = matchMedia('(max-width: 960px)'), phone = matchMedia('(max-width: 720px)');
    let S = null, ENGINES = {}, KINDS = [], KMAP = {}, MEMBERS = [], DEFAULTS = null, version = 0, saved = '', issues = [], checkTimer = null, checkSeq = 0, ready = false;
    let viewMode = store.get(VIEW_KEY) ?? (phone.matches ? 'list' : 'map');

    // ---- the pipeline <-> what the page edits
    const layout = () => store.get(LAYOUT_KEY) ?? {};
    function fromConfig(cfg) {
      const pos = layout(), at = (id, x, y) => ({ x: pos[id]?.x ?? x, y: pos[id]?.y ?? y });
      const workers = Object.keys(cfg.roles).filter((id) => cfg.roles[id].worker);
      let extra = 0;
      return { roles: clone(cfg.roles), routes: { ...cfg.routes }, review: [...cfg.review], replans: cfg.replans, budget: { ...cfg.budget }, quota: { fiveHour: cfg.quota?.fiveHour ?? 85, weekly: cfg.quota?.weekly ?? 90 }, shipDefault: cfg.shipDefault, fix: { ...cfg.fix }, panel: [...(cfg.panel ?? [])], sel: null,
        nodes: [...STAGES.map((n) => ({ ...n, ...at(n.id, n.x, n.y) })),
          ...workers.map((rid) => { const d = WORKER_POS[rid] ?? [1800 + 260 * extra++, 970]; return { id: `w-${rid}`, type: 'worker', icon: 'worker', role: rid, ...at(`w-${rid}`, d[0], d[1]) }; })] };
    }
    const toConfig = () => ({
      roles: Object.fromEntries(Object.entries(S.roles).map(([id, r]) => [id, { name: r.name, engine: r.engine, model: r.model, ...(r.standin ? { standin: r.standin } : {}), ...('fallback' in r ? { fallback: r.fallback ?? '' } : {}), ...(r.retries !== undefined ? { retries: r.retries } : {}), ...(r.worker ? { worker: true } : {}) }])),
      routes: S.routes, review: [...S.review].sort(), replans: S.replans, budget: S.budget, quota: S.quota, shipDefault: S.shipDefault, fix: S.fix, panel: S.panel,
    });
    const cfgKey = () => JSON.stringify(toConfig());
    const saveLayout = () => store.set(LAYOUT_KEY, Object.fromEntries(S.nodes.map((n) => [n.id, { x: n.x, y: n.y }])));

    // ---- lookups
    const byId = (id) => S.nodes.find((n) => n.id === id);
    const isWorker = (rid) => !!S.roles[rid]?.worker;
    const workerRoles = () => Object.keys(S.roles).filter(isWorker);
    const kindsOf = (rid) => KINDS.filter((k) => S.routes[k.id] === rid).map((k) => k.id);
    const nodeOfRole = (rid) => STAGE_ROLE_NODE[rid] || (S.roles[rid]?.worker ? `w-${rid}` : 'exec');
    const nodeFor = (key) => AREA[key] ?? nodeOfRole(key);
    const modelName = (m) => MODEL[m] || m;
    const chipText = (r) => (r.engine === 'local' ? modelName(r.model) : `${SHORT[r.engine] ?? r.engine} · ${modelName(r.model)}`);
    const levelOf = (id) => { const l = issues.filter((i) => nodeFor(i.role) === id).map((i) => i.level); return l.includes('error') ? 'error' : l.includes('warn') ? 'warn' : ''; };

    // ---- the runner's own validator, on the server (debounced while you edit)
    function check() {
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        const seq = ++checkSeq;
        try { const r = await fetch('/pipeline/config/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config: toConfig() }) }); const j = await r.json(); if (seq !== checkSeq || !root.isConnected) return; if (!r.ok) throw new Error(j.error || r.status); issues = j.issues; }
        catch (e) { if (seq !== checkSeq) return; issues = [{ level: 'error', text: `Could not check the pipeline: ${e.message}` }]; }
        renderNodes(); drawEdges(); renderList(); renderIssues(); updateBar();
      }, 250);
    }

    // ---- one node's content, shared by the map boxes and the list cards
    const titleOf = (n) => (n.type === 'worker' ? S.roles[n.role].name : n.title);
    const isLocked = (n) => n.type === 'gate' || n.type === 'trigger';
    const memberChip = (m) => { const [k, mod] = m.split(':'), e = ENGINES[k] ?? { cls: 'cloud' }; return `<div class="rchip"><span class="where ${e.cls}">${e.cls}</span><span class="rtext"><b>${esc(modelName(mod))}</b><span>${esc((SHORT[k] ?? k) + (e.down ? ` · ${e.down}` : ''))}</span></span></div>`; };
    const nodeClass = (n, base) => { const lv = levelOf(n.id); return `${base} t-${n.type}${isLocked(n) ? ' locked' : ''}${S.sel === n.id ? ' sel' : ''}${lv ? ` lv-${lv}` : ''}`; };
    function nodeInner(n, chev = false) {
      const r = n.role ? S.roles[n.role] : null, locked = isLocked(n), lv = levelOf(n.id);
      let body = n.type === 'worker' ? '' : `<div class="nsub">${esc(n.sub)}</div>`;
      if (r) { const e = ENGINES[r.engine] ?? { cls: 'cloud', kind: 'agent' }; body += `<div class="rchip"><span class="where ${e.cls}">${e.cls}</span><span class="rtext"><b>${esc(modelName(r.model))}</b><span>${esc(`${SHORT[r.engine] ?? r.engine} · ${n.type === 'worker' ? (e.kind === 'text' ? 'text worker' : 'agent') : r.name.toLowerCase()}`)}</span></span></div>`; }
      if (n.type === 'panel') body += S.panel.length ? `<div class="members">${S.panel.map(memberChip).join('')}</div>` : '<div class="kinds none">Nobody on it yet</div>';
      if (n.id === 'scope') body += `<div class="fb">Up to ${S.fix.files} files and ${S.fix.lines} lines · ${S.fix.minutes} min</div>`;
      if (n.id === 'fchecks') body += `<div class="fb">${REVIEW_MODE[S.fix.review] ?? ''}</div>`;
      if (n.id === 'fixer') { const fb = r?.fallback && S.roles[r.fallback]; body += `<div class="fb">${fb ? `Fallback: ${esc(fb.name)}, then a job` : 'No fallback: it becomes a job'}</div>`; }
      if (n.type === 'worker') {
        const ks = kindsOf(n.role), fb = r.fallback && S.roles[r.fallback];
        body += ks.length ? `<div class="kinds">${ks.map((k) => `<span>${esc(KIND_SHORT[k] ?? k)}</span>`).join('')}</div>` : '<div class="kinds none">No step kinds yet</div>';
        body += `<div class="fb">${fb ? `Fallback: ${esc(fb.name)}` : 'No fallback: the orchestrator re-plans'}</div>`;
      }
      return `<div class="nhead"><span class="ico">${ICON[n.icon]}</span><span class="ntitle">${esc(titleOf(n))}</span>${locked ? `<span class="lock" title="Safety step: you can tune it, not remove it">${LOCK}</span>` : ''}${lv ? `<span class="flag ${lv}" title="${lv === 'error' ? 'Has an error' : 'Has a warning'}">!</span>` : ''}${chev ? `<span class="go">${CHEV}</span>` : ''}</div>${body}`;
    }
    const nodeHTML = (n) => `<div class="${nodeClass(n, 'node')}" data-id="${n.id}" tabindex="0" role="button" aria-label="${esc(titleOf(n))}" style="left:${n.x}px;top:${n.y}px">${nodeInner(n)}</div>`;
    const cardHTML = (n) => `<div class="${nodeClass(n, 'lnode')}" data-id="${n.id}" tabindex="0" role="button" aria-label="${esc(titleOf(n))}">${nodeInner(n, true)}</div>`;

    // ---- list view: the fixed order of the pipeline, top to bottom
    function renderList() {
      const N = (id) => cardHTML(byId(id));
      const conn = (label = '') => `<div class="conn" aria-hidden="true">${label ? `<span class="pill">${esc(label)}</span>` : ''}</div>`;
      const loop = (cls, icon, text, pill) => `<div class="conn tall"><div class="loopnote ${cls}">${icon}<span>${text}</span></div><span class="pill">${pill}</span></div>`;
      const lane = (name, body) => `<section class="lane"><h3 class="lanehead">${name}</h3>${body}</section>`;
      const workers = S.nodes.filter((n) => n.type === 'worker');
      $('#pl-list').innerHTML = N('msg') + conn() + N('intake') + '<div class="lanes">'
        + lane('Chat', N('front'))
        + lane('Brainstorm', N('brain') + `<div class="branch consult"><div class="blabel">Only when you ask</div>${N('panel')}</div>`
          + `<div class="lnote">${SWITCH}<span>Say “build it” or “let’s do it” and Neon asks before switching. Build it goes to the scope check below.</span></div>`)
        + lane('Quick fix', N('scope') + loop('switch', SWITCH, 'Too big: it becomes a job before anything is edited.', 'Fits')
          + N('fixer') + conn() + N('fchecks') + loop('', LOOP, 'A failed check goes back to the fixer: a retry, then the fallback, then it becomes a job.', 'Passed') + N('fcard'))
        + lane('Job', N('plan') + conn() + N('card') + conn('Approved') + N('exec')
          + `<div class="branch route"><div class="blabel">Hands each step to</div>${workers.map(cardHTML).join('')}<button type="button" class="addrole" data-add>+ Add role</button></div>`
          + conn('Step results') + N('checks') + loop('', LOOP, 'A failed step goes back to Execute: a retry, then the fallback, then a re-plan.', 'Passed')
          + N('review') + conn() + N('accept'))
        + '</div>' + conn('Approved fixes and accepted jobs') + N('ship');
    }

    // ---- the map
    function renderNodes() {
      nodesEl.innerHTML = S.nodes.map(nodeHTML).join('');
      for (const el of nodesEl.children) { const n = byId(el.dataset.id); n.w = el.offsetWidth; n.h = el.offsetHeight; }
    }
    function edgeList() {
      const E = [['msg', 'intake'],
        ['intake', 'front', { label: 'chat', h: true }], ['intake', 'brain', { label: 'brainstorm', h: true }], ['intake', 'scope', { label: 'quick fix', h: true }], ['intake', 'plan', { label: 'job', h: true }],
        ['brain', 'panel', { cls: 'consult' }], ['brain', 'scope', { cls: 'switch', label: 'build it (you confirm)' }],
        ['scope', 'fixer'], ['fixer', 'fchecks'], ['fchecks', 'fixer', { cls: 'back', arc: true, label: 'fails: retry, fallback, then a job' }], ['fchecks', 'fcard'], ['fcard', 'ship', { h: true, label: 'approved' }],
        ['scope', 'plan', { cls: 'switch', label: 'too big: becomes a job' }],
        ['plan', 'card'], ['card', 'exec'], ['exec', 'checks'], ['checks', 'exec', { cls: 'back', arc: true, label: 'fails: retry, fallback, re-plan' }],
        ['checks', 'review'], ['review', 'accept'], ['accept', 'ship', { h: true }]];
      for (const n of S.nodes) if (n.type === 'worker') E.push(['exec', n.id, { cls: 'route' }]);
      for (const n of S.nodes) if (n.type === 'worker') { const f = S.roles[n.role].fallback, t = S.nodes.find((m) => m.type === 'worker' && m.role === f); if (t && t !== n) E.push([n.id, t.id, { cls: 'fallback', label: 'fallback' }]); }
      return E;
    }
    function pathFor(a, b, o = {}) {
      if (o.arc) { const x1 = a.x + a.w / 2, y1 = a.y, x2 = b.x + b.w / 2, y2 = b.y, top = Math.min(y1, y2) - 56; return { d: `M${x1},${y1} C${x1},${top} ${x2},${top} ${x2},${y2}`, x1, y1, mx: (x1 + x2) / 2, my: (y1 + 6 * top + y2) / 8 }; }
      let x1, y1, x2, y2, v = true;
      if (!o.h && b.y >= a.y + a.h + 16) { x1 = a.x + a.w / 2; y1 = a.y + a.h; x2 = b.x + b.w / 2; y2 = b.y; }
      else if (!o.h && b.y + b.h + 16 <= a.y) { x1 = a.x + a.w / 2; y1 = a.y; x2 = b.x + b.w / 2; y2 = b.y + b.h; }
      else if (b.x >= a.x + a.w / 2) { v = false; x1 = a.x + a.w; y1 = a.y + a.h / 2; x2 = b.x; y2 = b.y + b.h / 2; }
      else { v = false; x1 = a.x; y1 = a.y + a.h / 2; x2 = b.x + b.w; y2 = b.y + b.h / 2; }
      let c1x, c1y, c2x, c2y;
      if (v) { const d = Math.max(30, Math.abs(y2 - y1) / 2) * (y2 >= y1 ? 1 : -1); c1x = x1; c1y = y1 + d; c2x = x2; c2y = y2 - d; }
      else { const d = Math.max(40, Math.abs(x2 - x1) / 2) * (x2 >= x1 ? 1 : -1); c1x = x1 + d; c1y = y1; c2x = x2 - d; c2y = y2; }
      return { d: `M${x1},${y1} C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2}`, x1, y1, mx: (x1 + 3 * c1x + 3 * c2x + x2) / 8, my: (y1 + 3 * c1y + 3 * c2y + y2) / 8 };
    }
    function drawEdges() {
      let ph = '', lh = '';
      for (const [a, b, o = {}] of edgeList()) {
        const A = byId(a), B = byId(b); if (!A?.w || !B?.w) continue;
        const p = pathFor(A, B, o), c = o.cls || 'flow', hot = S.sel && (S.sel === a || S.sel === b);
        ph += `<path class="edge ${c}${hot ? ' hot' : ''}" d="${p.d}" marker-end="url(#ar-${hot ? 'hot' : c})"/><circle class="pin ${c}" cx="${p.x1}" cy="${p.y1}" r="3.2"/>`;
        if (o.label) lh += `<div class="elabel ${c}" style="left:${p.mx}px;top:${p.my}px">${esc(o.label)}</div>`;
      }
      $('#pl-eg').innerHTML = ph; $('#pl-labels').innerHTML = lh;
    }
    function applyView() { world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.s})`; canvas.style.backgroundSize = `${20 * view.s}px ${20 * view.s}px`; canvas.style.backgroundPosition = `${view.x}px ${view.y}px`; }
    function bounds() { const xs = S.nodes.map((n) => n.x), ys = S.nodes.map((n) => n.y), x2 = S.nodes.map((n) => n.x + (n.w || 196)), y2 = S.nodes.map((n) => n.y + (n.h || 120)); const x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...x2) - x, h: Math.max(...y2) - y }; }
    function fit() { const cw = canvas.clientWidth, ch = canvas.clientHeight; if (!cw || !ch) return false; const b = bounds(), pad = 28, s = clamp(Math.min((cw - pad * 2) / b.w, (ch - pad * 2) / b.h), 0.15, 1.1); view.s = s; view.x = (cw - b.w * s) / 2 - b.x * s; view.y = (ch - b.h * s) / 2 - b.y * s; applyView(); return true; }
    function startView() { if (!phone.matches) return fit(); const cw = canvas.clientWidth, ch = canvas.clientHeight; if (!cw || !ch) return false; const n = byId('intake'), s = 0.62; view.s = s; view.x = 16 - n.x * s; view.y = ch / 2 - (n.y + (n.h || 120) / 2) * s; applyView(); return true; }
    function zoomAt(f, cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2) { const s = clamp(view.s * f, 0.15, 1.6), k = s / view.s; view.x = cx - (cx - view.x) * k; view.y = cy - (cy - view.y) * k; view.s = s; applyView(); }
    function centerOn(id) { const n = byId(id); if (!n) return; if (view.s < 0.7) view.s = 0.85; view.x = canvas.clientWidth / 2 - (n.x + (n.w || 196) / 2) * view.s; view.y = canvas.clientHeight / 2 - (n.y + (n.h || 120) / 2) * view.s; applyView(); }

    // ---- the inspector
    const field = (id, label, control, help = '') => `<label class="field" for="${id}"><span>${label}</span>${control}${help ? `<small>${help}</small>` : ''}</label>`;
    const dropdown = (id, opts, val, attrs = '') => `<select id="${id}"${attrs}>${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const lockline = (t) => `<div class="lockline">${LOCK}<span>${t}</span></div>`;
    function roleFields(rid) {
      const r = S.roles[rid], e = ENGINES[r.engine] ?? { cls: 'cloud', kind: 'agent', models: [r.model] };
      let h = `<p class="about">${esc(ABOUT[rid] ?? (r.worker ? 'A worker role: Execute hands it the step kinds ticked below.' : ''))}</p>`;
      if (isWorker(rid)) h += field('f-name', 'Name', `<input type="text" id="f-name" value="${esc(r.name)}" maxlength="40">`);
      h += field('f-engine', 'Engine', dropdown('f-engine', Object.entries(ENGINES).map(([k, v]) => [k, v.label + (v.down ? ` (${v.down})` : '')]), r.engine),
        `${e.cls === 'local' ? 'Runs on this machine and may see student data.' : 'A cloud service. Student data never goes to it.'} ${e.kind === 'text' ? 'Works as a text worker: it returns files and Neon writes them.' : 'Works as an agent with fenced tools.'}`);
      h += field('f-model', 'Model', dropdown('f-model', e.models.map((m) => [m, modelName(m)]), r.model));
      if (e.models.length > 1) h += field('f-standin', 'When this model is out of quota, use', dropdown('f-standin', [['', 'No stand-in: wait'], ...e.models.filter((m) => m !== r.model).map((m) => [m, modelName(m)])], r.standin || ''));
      if (isWorker(rid) || rid === 'fixer') {
        const fixer = rid === 'fixer';
        h += field('f-fallback', fixer ? 'If its fix keeps failing the checks, hand it to' : 'If its work keeps failing the checks, hand it to', dropdown('f-fallback', [['', fixer ? 'No fallback: it becomes a job' : 'No fallback: the orchestrator re-plans'], ...Object.entries(S.roles).filter(([k]) => k !== rid).map(([k, v]) => [k, v.name])], r.fallback || ''));
        h += field('f-retries', 'Retries before the fallback', dropdown('f-retries', [['0', 'None'], ['1', 'One retry'], ['2', 'Two retries']], String(r.retries ?? 1)));
      } else if (rid === 'orchestrator' || rid === 'reviewer') {
        h += field('f-fallback', 'If its engine is out of quota, hand it to', dropdown('f-fallback', [['', 'No fallback: wait for quota'], ...Object.entries(S.roles).filter(([k, v]) => k !== rid && v.engine !== r.engine).map(([k, v]) => [k, v.name])], r.fallback || ''));
      }
      if (isWorker(rid)) {
        h += `<fieldset><legend>Step kinds it does</legend>${KINDS.map((k) => { const now = S.routes[k.id], other = now && now !== rid && S.roles[now]; return `<label class="check"><input type="checkbox" id="k-${k.id}" name="kind" value="${k.id}"${now === rid ? ' checked' : ''}><span>${esc(k.label)}${other ? ` <small>(now ${esc(other.name)})</small>` : ''}</span></label>`; }).join('')}</fieldset>`;
        h += '<button type="button" id="f-remove" class="warnbtn">Remove this role</button>';
      }
      return h;
    }
    function overviewHTML() {
      const rows = Object.entries(S.roles).map(([id, r]) => { const e = ENGINES[r.engine] ?? { cls: 'cloud' }; return `<tr><td><button type="button" class="link" data-goto="${nodeOfRole(id)}">${esc(r.name)}</button></td><td><span class="where ${e.cls}">${e.cls}</span></td><td class="mono">${esc(chipText(r))}</td></tr>`; }).join('');
      return `<div class="ihead"><h2>Who does what</h2></div><p class="about">Click a box, or a role below, to change it.</p><table>${rows}</table>
        <p class="hint">Drag a box to move it. Drag empty space to pan. Zoom with the buttons or ctrl + scroll. With a box selected, the arrow keys nudge it.</p>`;
    }
    function inspectorHTML(n) {
      const head = (t, locked) => `<div class="ihead"><span class="ico" aria-hidden="true">${ICON[n.icon]}</span><h2 id="pl-insp-title">${esc(t)}</h2>${locked ? '<span class="pl-chip">Safety step</span>' : ''}<button type="button" class="close" data-close>Done</button></div>`;
      switch (n.id) {
        case 'msg': return head('Chat message', true) + '<p class="about">Anything you send Neon starts here.</p>' + lockline('<code>/job</code> and <code>/fix</code> skip the decider: you pick the lane.') + lockline('Messages that touch student data stay on local roles the whole way through.');
        case 'intake': return head('Intake') + roleFields('decider') + lockline('It answers from a fixed menu: chat, brainstorm, quick fix, job, or not sure. Between a fix and a job it picks the fix, because the scope check turns a big one into a job.') + lockline('It runs in shadow for now: it decides, but nothing acts on it until it has proved accurate on your own messages.');
        case 'brain': return head('Brainstorm') + roleFields('thinker') + lockline('Read-only: it can read repos, the vault and the web, but it can’t change files or run commands.') + lockline('Say “build it” or “let’s do it” and Neon asks first: Build it (sized at the scope check), Build it as a job, or Keep brainstorming. It never switches on its own.');
        case 'panel': return head('Panel') + '<p class="about">Other models that answer the same question side by side, only when you ask.</p>'
          + `<fieldset><legend>On the panel</legend>${MEMBERS.map((m) => { const [k, mod] = m.split(':'), e = ENGINES[k]; return `<label class="check"><input type="checkbox" id="pm-${k}-${mod.replace(/[^a-z0-9]/gi, '')}" name="pm" value="${m}"${S.panel.includes(m) ? ' checked' : ''}><span>${esc(e.label)} · ${esc(modelName(mod))}${e.down ? ` <small>(${esc(e.down)})</small>` : ''}</span></label>`; }).join('')}</fieldset>`
          + lockline('Name a model in your message (“ask Claude what it thinks”) and that one question goes to it alone, on the panel or not.');
        case 'scope': return head('Scope check', true) + lockline('Before any edit, the fixer declares the files it will change, about how many lines, and whether it needs a new package or a migration. Neon checks that against these limits.')
          + `<div class="grid3">${field('f-fixfiles', 'Most files', `<input type="number" id="f-fixfiles" min="1" max="20" value="${S.fix.files}">`)}${field('f-fixlines', 'Most lines', `<input type="number" id="f-fixlines" min="5" max="500" value="${S.fix.lines}">`)}${field('f-fixmin', 'Minutes', `<input type="number" id="f-fixmin" min="5" max="120" value="${S.fix.minutes}">`)}</div>`
          + lockline('Too big: it becomes a job before anything is edited. The limits are checked again on the real diff.');
        case 'fixer': return head('Fixer') + roleFields('fixer') + lockline('Works in a scratch copy of the repo. Its key can only write the files the scope check approved.');
        case 'fchecks': return head('Checks', true) + lockline('The same checks as a job: the repo’s tests or build, and nothing changed outside the approved files.')
          + field('f-fixreview', 'Second opinion from the reviewer', dropdown('f-fixreview', [['auto', 'Only when the repo has no tests'], ['always', 'Every fix'], ['never', 'Never']], S.fix.review), 'Without tests the checks prove little, so a review stands in for them.');
        case 'fcard': return head('Diff card', true) + '<p class="about">One card, after the work: the diff, the check results and the ship steps.</p><div class="field"><span>Your choices</span><ol class="steps"><li>Apply and ship</li><li>Apply only</li><li>Discard</li><li>Make it a job</li></ol></div>' + lockline('Nothing reaches the real repo until you approve.');
        case 'front': return head('Front chat') + roleFields('front') + lockline('The front isn’t switched over yet: today’s chat still uses Settings > Engine roles.');
        case 'plan': return head('Plan') + roleFields('orchestrator') + lockline('The orchestrator can read but cannot write files, so every change goes to a worker. Its plan must list each step’s files and checks, and how the work ships.');
        case 'card': return head('Plan card', true) + lockline('Every job shows you its steps, files, commands and ship plan once, in the chat. Approving it covers all of that; anything off-plan gets a small card of its own.')
          + field('f-shipdefault', 'After you approve a job', dropdown('f-shipdefault', [['auto', 'Ship it when everything passes'], ['ask', 'Ask me again before shipping']], S.shipDefault), 'You can still pick the other option on each card.');
        case 'exec': {
          const opts = [['', 'Nobody (error)'], ...workerRoles().map((id) => [id, S.roles[id].name])];
          const rows = KINDS.map((k) => `<tr><td><label for="r-${k.id}">${esc(k.label)}</label></td><td>${dropdown(`r-${k.id}`, opts, S.routes[k.id] || '', ` data-kind="${k.id}"`)}</td></tr>`).join('');
          return head('Execute', true) + '<p class="about">The plan gives each step a kind. This table decides which role does each kind.</p>' + `<table>${rows}</table>`
            + `<div class="grid3">${field('f-steps', 'Most steps', `<input type="number" id="f-steps" min="1" max="40" value="${S.budget.steps}">`)}${field('f-cloud', 'Cloud runs', `<input type="number" id="f-cloud" min="1" max="100" value="${S.budget.cloud}">`)}${field('f-hours', 'Hours', `<input type="number" id="f-hours" min="1" max="12" value="${S.budget.hours}">`)}</div>`
            + `<div class="grid3">${field('f-q5h', '5h reserve %', `<input type="number" id="f-q5h" min="50" max="100" value="${S.quota.fiveHour}">`, 'Spill over to fallback above this.')}${field('f-qwk', 'Weekly reserve %', `<input type="number" id="f-qwk" min="50" max="100" value="${S.quota.weekly}">`, 'Protects weekly chat headroom.')}</div>`
            + '<p class="hint">Limits for one job (hours count working time, not time waiting for you). A job that reaches one stops and tells you where it got to.</p>' + lockline('Each worker gets its own key, which only reaches the files its step lists.');
        }
        case 'checks': {
          const per = workerRoles().map((id) => `${S.roles[id].name} ${S.roles[id].retries ?? 1}`).join(', ');
          return head('Checks', true) + lockline('Neon runs these itself: the plan’s test commands, and a check that nothing outside the step’s files changed. A worker can’t mark its own work as passed.')
            + `<div class="field"><span>When a step fails</span><ol class="steps"><li>Retry with the same role, giving it the exact errors. <span class="muted">Set on each role: ${esc(per)}.</span></li><li>Hand it to the role’s fallback.</li><li>${field('f-replans', 'The orchestrator re-plans the step', dropdown('f-replans', [['0', 'Never'], ['1', 'Once'], ['2', 'Up to twice']], String(S.replans)))}</li><li>Pause the job and ask you.</li></ol></div>`;
        }
        case 'review': return head('Review') + roleFields('reviewer')
          + `<fieldset><legend>Review these step kinds</legend>${KINDS.map((k) => `<label class="check"><input type="checkbox" id="rk-${k.id}" name="rk" value="${k.id}"${S.review.includes(k.id) ? ' checked' : ''}><span>${esc(k.label)}</span></label>`).join('')}</fieldset>`
          + lockline('A reviewer never reviews work from its own engine. Those steps go to the orchestrator’s engine instead.');
        case 'accept': return head('Accept') + `<p class="about">Uses the Orchestrator (${esc(chipText(S.roles.orchestrator))}).</p><button type="button" class="link" data-goto="plan">Change the orchestrator</button>` + lockline('Runs the plan’s final checks first. Sign-off can’t overrule a failed check.');
        case 'ship': return head('Ship', true) + '<div class="field"><span>Every plan includes these, in order</span><ol class="steps"><li>Back up the database if the change migrates it.</li><li>Wait until Neon’s chat is idle (Neon itself only).</li><li>Push.</li><li>Deploy.</li><li>Check it’s healthy.</li><li>Roll back if it isn’t.</li></ol></div>'
          + '<p class="hint">Shipping is the next stage to be built: until then a finished job ends committed on its own branch.</p>' + lockline('Only this step can push or deploy. No model’s key can.');
        default: return head(S.roles[n.role].name) + roleFields(n.role);
      }
    }
    function renderInspector() {
      const keep = document.activeElement?.id && insp.contains(document.activeElement) ? document.activeElement.id : null;
      const n = S.sel && byId(S.sel);
      insp.dataset.role = n ? n.role || '' : '';
      insp.innerHTML = n ? `${inspectorHTML(n)}<button type="button" class="close wide" data-close>Done</button>` : overviewHTML();
      if (n) insp.setAttribute('aria-labelledby', 'pl-insp-title'); else insp.removeAttribute('aria-labelledby');
      if (keep) document.getElementById(keep)?.focus();
    }
    function syncSheet(prev) {
      const open = !!S.sel;
      insp.classList.toggle('open', open); document.body.classList.toggle('pled-sheet', open && narrow.matches); $('#pl-scrim').hidden = !open;
      if (!narrow.matches) return;
      if (open) insp.querySelector('[data-close]')?.focus({ preventScroll: true });
      else if (prev) root.querySelector(`${viewMode === 'list' ? '#pl-list' : '#pl-nodes'} [data-id="${prev}"]`)?.focus({ preventScroll: true });
    }
    function renderIssues() {
      const c = (l) => issues.filter((i) => i.level === l).length;
      const counts = [['error', 'error'], ['warn', 'warning'], ['info', 'note']].filter(([l]) => c(l)).map(([l, w]) => `<span class="pl-chip ${l === 'error' ? 'pl-bad' : ''}">${c(l)} ${w}${c(l) > 1 ? 's' : ''}</span>`).join('');
      $('#pl-issues').innerHTML = `<div class="ihead"><h2>Pipeline check</h2><span class="counts">${counts}</span></div>`
        + (issues.length ? `<ul>${issues.map((i, k) => `<li><button type="button" class="issue ${i.level}" data-issue="${k}"><span class="pl-dot"></span><span>${esc(i.text)}</span></button></li>`).join('')}</ul>` : '<p class="allgood">No problems found. Neon can run this pipeline.</p>');
    }
    function updateBar() {
      const dirty = cfgKey() !== saved, errs = issues.filter((i) => i.level === 'error').length, b = $('#pl-save');
      $('#pl-ver').textContent = `Version ${version} · in use`; $('#pl-dirty').hidden = !dirty;
      b.disabled = !dirty || errs > 0;
      b.textContent = errs ? `Fix ${errs} error${errs > 1 ? 's' : ''} to save` : dirty ? `Save as version ${version + 1}` : 'Saved';
      b.classList.toggle('show', dirty || errs > 0);
    }
    function renderAll() { renderNodes(); drawEdges(); renderList(); renderIssues(); renderInspector(); updateBar(); check(); }
    function select(id) {
      if (S.sel === id) return;
      const prev = S.sel; S.sel = id;
      for (const el of root.querySelectorAll('.node, .lnode')) el.classList.toggle('sel', el.dataset.id === id);
      drawEdges(); renderInspector(); syncSheet(prev);
    }
    function reveal(id) {
      if (viewMode === 'map') centerOn(id);
      else if (!narrow.matches) root.querySelector(`#pl-list [data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    function setView(m, remember = true) {
      viewMode = m; root.dataset.view = m;
      for (const b of root.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.v === m));
      const touch = matchMedia('(pointer: coarse)').matches;
      $('#pl-how').textContent = m === 'list' ? `${touch ? 'Tap' : 'Click'} a step to change its model or its rules. Switch to Map to arrange the boxes.`
        : touch ? 'Drag the boxes to arrange them, pinch to zoom, and tap one to change its model or its rules.' : 'Drag the boxes to arrange them, and click one to change its model or its rules.';
      if (remember) store.set(VIEW_KEY, m);
      if (m === 'map' && S) { renderNodes(); drawEdges(); startView(); }
    }
    let toastTimer;
    const toast = (t) => { const el = $('#pl-toast'); el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 5000); };

    // ---- edits
    const int = (v, a, b, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? clamp(n, a, b) : d; };
    insp.addEventListener('change', (ev) => {
      const t = ev.target, rid = insp.dataset.role, r = rid && S.roles[rid];
      switch (t.id) {
        case 'f-engine': r.engine = t.value; r.model = ENGINES[t.value].models[0]; delete r.standin; break;
        case 'f-model': r.model = t.value; if (r.standin === t.value) delete r.standin; break;
        case 'f-standin': if (t.value) r.standin = t.value; else delete r.standin; break;
        case 'f-name': r.name = t.value.trim() || r.name; break;
        case 'f-fallback': r.fallback = t.value; break;
        case 'f-retries': r.retries = int(t.value, 0, 2, 1); break;
        case 'f-replans': S.replans = int(t.value, 0, 2, 1); break;
        case 'f-steps': S.budget.steps = int(t.value, 1, 40, 12); break;
        case 'f-cloud': S.budget.cloud = int(t.value, 1, 100, 20); break;
        case 'f-hours': S.budget.hours = int(t.value, 1, 12, 2); break;
        case 'f-q5h': S.quota.fiveHour = int(t.value, 50, 100, 85); break;
        case 'f-qwk': S.quota.weekly = int(t.value, 50, 100, 90); break;
        case 'f-shipdefault': S.shipDefault = t.value; break;
        case 'f-fixfiles': S.fix.files = int(t.value, 1, 20, 3); break;
        case 'f-fixlines': S.fix.lines = int(t.value, 5, 500, 60); break;
        case 'f-fixmin': S.fix.minutes = int(t.value, 5, 120, 15); break;
        case 'f-fixreview': S.fix.review = t.value; break;
        default:
          if (t.name === 'kind') { if (t.checked) S.routes[t.value] = rid; else if (S.routes[t.value] === rid) delete S.routes[t.value]; }
          else if (t.name === 'pm') S.panel = MEMBERS.filter((m) => (m === t.value ? t.checked : S.panel.includes(m)));
          else if (t.name === 'rk') S.review = t.checked ? [...new Set([...S.review, t.value])] : S.review.filter((k) => k !== t.value);
          else if (t.dataset.kind) { if (t.value) S.routes[t.dataset.kind] = t.value; else delete S.routes[t.dataset.kind]; }
          else return;
      }
      renderAll();
    });
    let removeArmed = null;
    insp.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-close]')) { select(null); return; }
      const go = ev.target.closest('[data-goto]'); if (go) { select(go.dataset.goto); reveal(go.dataset.goto); return; }
      if (ev.target.id === 'f-remove') {
        const rid = insp.dataset.role;
        if (removeArmed !== rid) { removeArmed = rid; ev.target.textContent = 'Click again to remove'; setTimeout(() => { if (removeArmed === rid) { removeArmed = null; const b = root.querySelector('#f-remove'); if (b) b.textContent = 'Remove this role'; } }, 3000); return; }
        removeArmed = null; const name = S.roles[rid].name;
        delete S.roles[rid]; S.nodes = S.nodes.filter((n) => !(n.type === 'worker' && n.role === rid));
        for (const k of Object.keys(S.routes)) if (S.routes[k] === rid) delete S.routes[k];
        for (const r of Object.values(S.roles)) if (r.fallback === rid) r.fallback = '';
        S.sel = null; renderAll(); syncSheet(); toast(`Removed ${name}. Its step kinds need a new role.`);
      }
    });
    $('#pl-issues').addEventListener('click', (ev) => { const b = ev.target.closest('[data-issue]'); if (!b) return; const id = nodeFor(issues[+b.dataset.issue]?.role); if (id && byId(id)) { select(id); reveal(id); } });
    $('#pl-list').addEventListener('click', (ev) => { if (ev.target.closest('[data-add]')) { addRole(); return; } const c = ev.target.closest('.lnode'); if (c) select(c.dataset.id); });
    $('#pl-list').addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList?.contains('lnode')) { ev.preventDefault(); select(ev.target.dataset.id); } });
    $('#pl-scrim').addEventListener('click', () => select(null));
    const onKey = (ev) => { if (!root.isConnected) { document.removeEventListener('keydown', onKey); return; } if (ev.key === 'Escape' && S?.sel && narrow.matches) select(null); };
    document.addEventListener('keydown', onKey);
    for (const b of root.querySelectorAll('.seg button')) b.addEventListener('click', () => setView(b.dataset.v));
    $('#pl-zin').addEventListener('click', () => zoomAt(1.2));
    $('#pl-zout').addEventListener('click', () => zoomAt(1 / 1.2));
    $('#pl-fit').addEventListener('click', fit);
    function addRole() {
      let i = 1; while (S.roles[`role${i}`]) i++;
      const id = `role${i}`, col = S.nodes.filter((n) => n.type === 'worker' && n.x >= 1780).length;
      S.roles[id] = { name: `New role ${i}`, engine: 'codex', model: ENGINES.codex?.models?.[0] ?? 'gpt-6-sol', fallback: '', retries: 1, worker: true };
      S.nodes.push({ id: `w-${id}`, type: 'worker', icon: 'worker', role: id, x: 1800 + col * 260, y: 970 });
      S.sel = null; renderAll(); select(`w-${id}`); reveal(`w-${id}`);
    }
    $('#pl-add').addEventListener('click', addRole);
    let resetArmed = false;
    $('#pl-reset').addEventListener('click', (ev) => {
      if (!resetArmed) { resetArmed = true; ev.target.textContent = 'Click again to reset'; setTimeout(() => { resetArmed = false; $('#pl-reset').textContent = 'Reset to default'; }, 3000); return; }
      resetArmed = false; ev.target.textContent = 'Reset to default'; store.set(LAYOUT_KEY, {});
      S = fromConfig(clone(DEFAULTS)); renderAll(); syncSheet(); startView(); toast('Back to Neon’s default pipeline. Save to use it.');
    });
    $('#pl-save').addEventListener('click', async () => {
      const b = $('#pl-save'); b.disabled = true; b.textContent = 'Saving…';
      try {
        const r = await fetch('/pipeline/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version, config: toConfig() }) }); const j = await r.json();
        if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
        version = j.version; saved = cfgKey(); issues = j.issues ?? issues; renderIssues(); updateBar();
        toast(`Saved as version ${version}. Jobs already running finish on version ${version - 1}; new jobs use version ${version}.`);
      } catch (e) { toast(`Not saved: ${e.message}`); updateBar(); }
    });

    // ---- dragging, panning, zooming (two fingers pinch to zoom)
    let drag = null, pinch = null; const pts = new Map();
    const pinchState = () => { const [a, b] = [...pts.values()], r = canvas.getBoundingClientRect(); return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top }; };
    canvas.addEventListener('pointerdown', (ev) => {
      if (!S || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY }); canvas.setPointerCapture(ev.pointerId);
      if (pts.size === 2) {
        if (drag?.kind === 'node') { drag.n.x = drag.nx; drag.n.y = drag.ny; drag.el.style.left = `${drag.n.x}px`; drag.el.style.top = `${drag.n.y}px`; drag.el.classList.remove('dragging'); drawEdges(); }
        drag = null; canvas.classList.remove('panning'); pinch = { ...pinchState(), s: view.s, vx: view.x, vy: view.y }; return;
      }
      if (pts.size > 2 || pinch) return;
      const el = ev.target.closest('.node'), base = { px: ev.clientX, py: ev.clientY, moved: false };
      if (el) { const n = byId(el.dataset.id), tap = narrow.matches; if (!tap) select(n.id); drag = { kind: 'node', n, el, nx: n.x, ny: n.y, tap, ...base }; el.classList.add('dragging'); }
      else { drag = { kind: 'pan', vx: view.x, vy: view.y, ...base }; canvas.classList.add('panning'); }
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (pts.has(ev.pointerId)) pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pinch) { if (pts.size < 2) return; const p = pinchState(), s = clamp(pinch.s * p.d / pinch.d, 0.15, 1.6); view.x = p.mx - ((pinch.mx - pinch.vx) / pinch.s) * s; view.y = p.my - ((pinch.my - pinch.vy) / pinch.s) * s; view.s = s; applyView(); return; }
      if (!drag) return;
      const dx = ev.clientX - drag.px, dy = ev.clientY - drag.py; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.kind === 'node') { drag.n.x = Math.round((drag.nx + dx / view.s) / 10) * 10; drag.n.y = Math.round((drag.ny + dy / view.s) / 10) * 10; drag.el.style.left = `${drag.n.x}px`; drag.el.style.top = `${drag.n.y}px`; drawEdges(); }
      else { view.x = drag.vx + dx; view.y = drag.vy + dy; applyView(); }
    });
    const endDrag = (ev) => {
      pts.delete(ev.pointerId);
      if (pinch) { if (!pts.size) pinch = null; return; }
      if (!drag) return;
      if (!drag.moved) { if (drag.kind === 'pan') select(null); else if (drag.tap) select(drag.n.id); }
      if (drag.kind === 'node' && drag.moved) saveLayout();
      drag.el?.classList.remove('dragging'); canvas.classList.remove('panning'); drag = null;
    };
    canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('touchend', (ev) => { if (ev.cancelable) ev.preventDefault(); }, { passive: false }); // no ghost click on the sheet that a tap just opened
    canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); const r = canvas.getBoundingClientRect(); if (ev.ctrlKey || ev.metaKey) zoomAt(Math.exp(-ev.deltaY * 0.0025), ev.clientX - r.left, ev.clientY - r.top); else { view.x -= ev.deltaX; view.y -= ev.deltaY; applyView(); } }, { passive: false });
    canvas.addEventListener('keydown', (ev) => {
      if (!S) return;
      if (ev.key === 'Escape') { select(null); return; }
      if (ev.key === 'Enter' && ev.target.classList?.contains('node')) { select(ev.target.dataset.id); return; }
      const n = S.sel && byId(S.sel), step = ev.shiftKey ? 50 : 10, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
      if (n && d) { ev.preventDefault(); n.x += d[0]; n.y += d[1]; const el = nodesEl.querySelector(`[data-id="${n.id}"]`); el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; drawEdges(); saveLayout(); }
    });

    // ---- load
    setView(viewMode, false);
    (async () => {
      try {
        const r = await fetch('/pipeline/config'); const j = await r.json(); if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
        ENGINES = j.engines; KINDS = j.kinds; KMAP = Object.fromEntries(KINDS.map((k) => [k.id, k])); void KMAP;
        MEMBERS = Object.entries(ENGINES).flatMap(([k, e]) => e.models.map((m) => `${k}:${m}`));
        DEFAULTS = j.defaults; version = j.version; issues = j.issues;
        S = fromConfig(j.config); saved = cfgKey(); ready = true;
        renderNodes(); drawEdges(); renderList(); renderIssues(); renderInspector(); updateBar(); setView(viewMode, false);
        if (!startView() && 'ResizeObserver' in window) { const ro = new ResizeObserver(() => { if (startView()) { renderNodes(); drawEdges(); ro.disconnect(); } }); ro.observe(canvas); }
      } catch (e) { root.querySelector('.work').replaceChildren(Object.assign(document.createElement('div'), { className: 'panel', role: 'alert', textContent: `Could not load the pipeline: ${e.message}` })); }
    })();
    return { dirty: () => ready && cfgKey() !== saved };
  }
})();
