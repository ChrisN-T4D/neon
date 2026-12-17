'use strict';
/* Neon 1.0 Projects Workbench
 * 5 clean tabs (zero dead tabs): Chat · Plan · Tasks · Preview · Terminal
 * - Desktop: browser-style project tabs + split layout (docked Chat + Jobs on left; Plan/Tasks/Preview/Terminal on right)
 * - Mobile (<1000px): compact header with ☰ three-bar left slide-over project sidebar drawer + single-row 5-tab bar
 * - Live SSE updates via /api/events for both project_plan changes and branch jobs
 */
(() => {
  const KEY = 'neon.projects.v2';
  const LEGACY_KEY = 'neon.projects.v1';
  const POLL_MS = 12000;
  const RIGHT_PANES = [
    ['plan', 'Plan'],
    ['tasks', 'Tasks'],
    ['preview', 'Preview'],
    ['terminal', 'Terminal'],
  ];
  const MOBILE_TABS = [
    ['chat', 'Chat'],
    ['plan', 'Plan'],
    ['tasks', 'Tasks'],
    ['preview', 'Preview'],
    ['terminal', 'Terminal'],
  ];
  const STATUS_META = {
    draft: { label: 'Draft — waiting for approval', cls: 'draft' },
    approved: { label: 'Approved', cls: 'approved' },
    building: { label: 'Building', cls: 'building' },
    attention: { label: 'Needs you', cls: 'attention' },
    paused: { label: 'Paused', cls: 'paused' },
    done: { label: 'Done', cls: 'done' },
  };

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;
      else if (typeof v === 'function') n[k] = v;
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) {
      if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  function normPane(k) {
    if (k === 'plan' || k === 'tasks' || k === 'preview' || k === 'terminal') return k;
    if (k === 'next') return 'tasks';
    return 'plan';
  }

  function normSeg(k) {
    if (k === 'chat' || k === 'plan' || k === 'tasks' || k === 'preview' || k === 'terminal') return k;
    if (k === 'next') return 'tasks';
    if (k === 'more') return 'preview';
    return 'chat';
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY) || '{}') || {};
      const paneMap = {};
      if (raw.pane && typeof raw.pane === 'object') {
        for (const [pid, pk] of Object.entries(raw.pane)) paneMap[pid] = normPane(pk);
      }
      return {
        open: Array.isArray(raw.open) ? raw.open : [],
        closed: Array.isArray(raw.closed) ? raw.closed : [],
        active: raw.active ?? null,
        pane: paneMap,
        seg: normSeg(raw.seg),
      };
    } catch {
      return { open: [], closed: [], active: null, pane: {}, seg: 'chat' };
    }
  }

  const st = loadState();
  function saveState() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        open: st.open,
        closed: st.closed.slice(0, 10),
        active: st.active,
        pane: st.pane,
        seg: st.seg,
      }));
    } catch {}
  }

  async function api(url, opts = {}) {
    const r = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      ...opts,
      body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
  }

  function injectStyles() {
    if (document.getElementById('n1-projects-css')) return;
    const style = document.createElement('style');
    style.id = 'n1-projects-css';
    style.textContent = `
      .n1p-term-starting{padding:8px 12px;font-size:.84rem;color:var(--muted)}
      /* Desktop panebar + badge dots */
      .pj-panebar button{display:inline-flex;align-items:center;gap:6px}
      .n1p-bdot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
      .n1p-bdot.draft{background:var(--plan,#38bdf8);box-shadow:0 0 6px color-mix(in srgb,var(--plan,#38bdf8) 70%,transparent)}
      .n1p-bdot.needs{background:var(--agent,#f59e0b);box-shadow:0 0 6px color-mix(in srgb,var(--agent,#f59e0b) 70%,transparent)}
      .n1p-bdot.run{background:var(--ok,#22c55e);animation:n1p-pulse 1.4s infinite}
      .n1p-bdot.paused{background:var(--muted,#8a93a6)}
      @keyframes n1p-pulse{0%{opacity:1}50%{opacity:.4}100%{opacity:1}}

      /* Mobile header + 5-tab bar (replaces old pj-phonebar) */
      .n1p-mob-chrome{display:none}
      @media (max-width:999px){
        .pj-tabs,.pj-phonebar{display:none !important}
        .n1p-mob-chrome{display:flex;flex-direction:column;background:var(--panel2);border-bottom:1px solid var(--line);flex-shrink:0}
        .n1p-mob-head{display:flex;align-items:center;gap:8px;padding:6px 10px 4px;min-height:44px}
        .n1p-burger{position:relative;flex:none;width:40px;height:38px;display:grid;place-items:center;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--fg);cursor:pointer;padding:0}
        .n1p-burger:active{transform:scale(.96)}
        .n1p-burger svg{width:20px;height:20px;stroke:currentColor;stroke-width:2.1;stroke-linecap:round;fill:none}
        .n1p-burger-pip{position:absolute;top:5px;right:5px;width:8px;height:8px;border-radius:50%;background:var(--agent,#f59e0b);border:1.5px solid var(--panel)}
        .n1p-mob-title{flex:1;min-width:0;display:flex;align-items:center;gap:8px;min-height:38px;padding:4px 10px;border:0;border-radius:10px;background:transparent;color:var(--fg);font:inherit;text-align:left;cursor:pointer}
        .n1p-mob-title:active{background:var(--panel)}
        .n1p-mob-name{font-weight:700;font-size:.95rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .n1p-mob-branch{font:500 .72rem var(--mono);color:var(--muted);padding:2px 7px;border-radius:99px;background:var(--panel);border:1px solid var(--line);max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:none}
        .n1p-mob-tabs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;padding:4px 8px 7px}
        .n1p-mtab{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:36px;padding:5px 4px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--muted);font:600 .8rem var(--sans);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .n1p-mtab.on{background:var(--accent-soft);color:var(--accent);border-color:color-mix(in srgb,var(--accent) 45%,transparent)}
        .pj-body[data-seg="chat"] .pj-panes{display:none !important}
        .pj-body:not([data-seg="chat"]) .pj-chat{display:none !important}
        .pj-body .pj-panebar{display:none !important}
      }

      /* Mobile Left Slide-Over Sidebar Drawer */
      .n1p-drawer-wrap{position:fixed;inset:0;z-index:115;pointer-events:none;visibility:hidden;transition:visibility 0s linear .24s}
      .n1p-drawer-wrap.open{pointer-events:auto;visibility:visible;transition:visibility 0s}
      .n1p-drawer-scrim{position:absolute;inset:0;border:0;padding:0;background:rgba(0,0,0,.55);opacity:0;transition:opacity .22s ease;cursor:pointer}
      .n1p-drawer-wrap.open .n1p-drawer-scrim{opacity:1}
      .n1p-drawer{position:absolute;top:0;left:0;bottom:0;width:min(316px,85vw);background:var(--panel);border-right:1px solid var(--line);box-shadow:8px 0 32px rgba(0,0,0,.38);display:flex;flex-direction:column;transform:translateX(-100%);transition:transform .24s cubic-bezier(.22,1,.36,1);padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}
      .n1p-drawer-wrap.open .n1p-drawer{transform:translateX(0)}
      .n1p-drawer-head{display:flex;align-items:center;gap:8px;padding:12px 14px 10px;border-bottom:1px solid var(--line);background:var(--panel2)}
      .n1p-drawer-head h3{margin:0;font-size:1rem;font-weight:700;flex:1}
      .n1p-drawer-close{width:34px;height:34px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--fg);font-size:1.1rem;cursor:pointer;display:grid;place-items:center}
      .n1p-drawer-search{padding:8px 12px;border-bottom:1px solid var(--line)}
      .n1p-drawer-search input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--panel2);color:var(--fg);font:inherit;font-size:.88rem}
      .n1p-drawer-list{flex:1;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:4px;-webkit-overflow-scrolling:touch}
      .n1p-drawer-sec{margin:10px 4px 4px;font:700 .7rem var(--mono);color:var(--muted);text-transform:uppercase;letter-spacing:.06em;display:flex;align-items:center;justify-content:space-between}
      .n1p-drawer-sec:first-child{margin-top:2px}
      .n1p-ditem{display:flex;align-items:center;gap:10px;width:100%;padding:10px 10px;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--fg);font:inherit;text-align:left;cursor:pointer;min-height:48px}
      .n1p-ditem:hover{background:var(--panel2)}
      .n1p-ditem.on{background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 45%,transparent);border-left:3.5px solid var(--accent)}
      .n1p-ditem-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
      .n1p-ditem-name{font-weight:600;font-size:.9rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .n1p-ditem.on .n1p-ditem-name{color:var(--accent)}
      .n1p-ditem-sub{font:.72rem var(--mono);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .n1p-drawer-foot{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--line);background:var(--panel2)}
      .n1p-drawer-foot .pj-btn{flex:1;text-align:center;text-decoration:none;font-size:.84rem;min-height:38px;display:inline-flex;align-items:center;justify-content:center}

      /* Plan Card */
      .n1p-plan-wrap{display:flex;flex-direction:column;gap:12px;min-height:100%}
      .n1p-plan-card{border:1px solid var(--line);border-radius:13px;background:var(--panel2);padding:14px 15px;display:flex;flex-direction:column;gap:12px}
      .n1p-plan-card.draft{border-color:color-mix(in srgb,var(--plan,#38bdf8) 55%,var(--line));box-shadow:0 0 0 1px color-mix(in srgb,var(--plan,#38bdf8) 18%,transparent)}
      .n1p-plan-card.building{border-color:color-mix(in srgb,var(--ok,#22c55e) 50%,var(--line))}
      .n1p-plan-card.attention{border-color:color-mix(in srgb,var(--agent,#f59e0b) 55%,var(--line));box-shadow:0 0 0 1px color-mix(in srgb,var(--agent,#f59e0b) 18%,transparent)}
      .n1p-plan-card.paused{border-color:color-mix(in srgb,var(--muted,#8a93a6) 45%,var(--line))}
      .n1p-plan-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .n1p-status{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:99px;font:700 .74rem var(--sans);letter-spacing:.01em}
      .n1p-status.draft{background:color-mix(in srgb,var(--plan,#38bdf8) 18%,transparent);color:var(--plan,#38bdf8);border:1px solid color-mix(in srgb,var(--plan,#38bdf8) 45%,transparent)}
      .n1p-status.approved{background:var(--accent-soft);color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 45%,transparent)}
      .n1p-status.building{background:color-mix(in srgb,var(--ok,#22c55e) 18%,transparent);color:var(--ok,#22c55e);border:1px solid color-mix(in srgb,var(--ok,#22c55e) 45%,transparent)}
      .n1p-status.attention{background:color-mix(in srgb,var(--agent,#f59e0b) 18%,transparent);color:var(--agent,#f59e0b);border:1px solid color-mix(in srgb,var(--agent,#f59e0b) 45%,transparent)}
      .n1p-status.paused{background:color-mix(in srgb,var(--muted,#8a93a6) 16%,transparent);color:var(--muted,#8a93a6);border:1px solid color-mix(in srgb,var(--muted,#8a93a6) 40%,transparent)}
      .n1p-status.done{background:color-mix(in srgb,var(--ok,#22c55e) 14%,transparent);color:var(--ok,#22c55e);border:1px solid color-mix(in srgb,var(--ok,#22c55e) 35%,transparent)}
      .n1p-plan-title{margin:0;font-size:1.05rem;font-weight:700;line-height:1.3}
      .n1p-plan-summary{margin:0;font-size:.88rem;color:var(--fg);opacity:.9;line-height:1.45;white-space:pre-wrap}
      .n1p-plan-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
      .n1p-plan-step{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border-radius:9px;background:var(--panel);border:1px solid var(--line)}
      .n1p-plan-step.done{opacity:.72}
      .n1p-plan-step.done .n1p-step-txt{text-decoration:line-through;color:var(--muted)}
      .n1p-plan-step.in_progress{border-color:color-mix(in srgb,var(--ok,#22c55e) 55%,var(--line));background:color-mix(in srgb,var(--ok,#22c55e) 6%,var(--panel))}
      .n1p-step-chk{flex:none;width:22px;height:22px;margin-top:1px;border:2px solid var(--muted);border-radius:6px;background:transparent;color:var(--accent);font:700 13px/1 var(--sans);display:grid;place-items:center;cursor:pointer;padding:0}
      .n1p-step-chk[aria-checked="true"]{border-color:var(--ok,#22c55e);background:color-mix(in srgb,var(--ok,#22c55e) 18%,transparent);color:var(--ok,#22c55e)}
      .n1p-step-num{flex:none;font:700 .76rem var(--mono);color:var(--muted);margin-top:3px;min-width:18px}
      .n1p-step-txt{flex:1;min-width:0;font-size:.88rem;line-height:1.4;overflow-wrap:anywhere}
      .n1p-step-tag{flex:none;font:600 .68rem var(--mono);padding:2px 6px;border-radius:99px;background:var(--panel2);color:var(--muted)}
      .n1p-step-tag.in_progress{color:var(--ok,#22c55e);background:color-mix(in srgb,var(--ok,#22c55e) 15%,transparent)}
      .n1p-plan-qs{padding:10px 12px;border-radius:9px;background:color-mix(in srgb,var(--agent,#f59e0b) 10%,var(--panel));border:1px solid color-mix(in srgb,var(--agent,#f59e0b) 35%,var(--line));display:flex;flex-direction:column;gap:5px}
      .n1p-plan-qs h4{margin:0;font-size:.76rem;text-transform:uppercase;letter-spacing:.04em;color:var(--agent,#f59e0b)}
      .n1p-plan-qs ul{margin:0;padding-left:18px;font-size:.84rem;display:flex;flex-direction:column;gap:3px}
      .n1p-plan-acts{display:flex;flex-wrap:wrap;gap:7px;align-items:center}
      .n1p-plan-acts .pj-btn.pri{background:var(--accent);color:#fff;border-color:var(--accent);font-weight:600}
      .n1p-plan-acts .pj-btn.branch{border-color:color-mix(in srgb,var(--ok,#22c55e) 55%,var(--line));color:var(--ok,#22c55e);font-weight:600}
      .n1p-plan-edit{display:flex;flex-direction:column;gap:8px}
      .n1p-plan-edit label{display:flex;flex-direction:column;gap:4px;font-size:.78rem;color:var(--muted);font-weight:600}
      .n1p-plan-edit input,.n1p-plan-edit textarea,.n1p-plan-edit select{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--fg);font:inherit;font-size:.86rem}
      .n1p-plan-empty{border:1px dashed var(--line);border-radius:13px;padding:18px 16px;display:flex;flex-direction:column;gap:10px;align-items:flex-start;background:var(--panel2)}
      .n1p-plan-empty p{margin:0;font-size:.86rem;color:var(--muted);line-height:1.45}

      /* Git status one-liner footer inside Plan pane (replaces Repo tab) */
      .n1p-git-foot{margin-top:auto;padding:9px 12px;border-radius:10px;background:var(--panel2);border:1px solid var(--line);display:flex;flex-direction:column;gap:6px;font-size:.78rem}
      .n1p-git-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .n1p-git-branch{font:700 .78rem var(--mono);color:var(--fg)}
      .n1p-git-dirty{font:600 .74rem var(--mono);padding:2px 7px;border-radius:99px;cursor:pointer;border:1px solid var(--line);background:var(--panel);color:var(--muted)}
      .n1p-git-dirty.has{color:var(--agent,#f59e0b);border-color:color-mix(in srgb,var(--agent,#f59e0b) 45%,var(--line))}
      .n1p-git-dirty.clean{color:var(--ok,#22c55e);border-color:color-mix(in srgb,var(--ok,#22c55e) 40%,var(--line))}
      .n1p-git-commit{color:var(--muted);font:.74rem var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:120px}
      .n1p-git-files{margin:0;padding:8px 10px;border-radius:8px;background:var(--bg,var(--panel));border:1px solid var(--line);font:.73rem var(--mono);white-space:pre-wrap;max-height:160px;overflow:auto}

      /* Tasks pane stable layout wrappers */
      .n1p-tasks-top,.n1p-tasks-bottom{display:flex;flex-direction:column;gap:8px}
      .n1p-tasks-bottom[hidden]{display:none}

      /* Preview bar */
      .n1p-pv-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--line);background:var(--panel2);flex-wrap:wrap;flex:none}
      .n1p-pv-url{flex:1;min-width:140px;font:.78rem var(--mono);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .n1p-pv-input{flex:1;min-width:160px;padding:6px 9px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--fg);font:.8rem var(--mono)}
      .n1p-pv-empty{padding:20px;display:flex;flex-direction:column;gap:10px;max-width:460px}
      .n1p-pv-empty p{margin:0;color:var(--muted);font-size:.86rem;line-height:1.45}
      .n1p-pv-form{display:flex;gap:6px;flex-wrap:wrap}
    `;
    document.head.appendChild(style);
  }

  let projects = [];
  let jobs = [];
  let view = null;
  let root = null;
  let tabsEl = null;
  let mobChromeEl = null;
  let chatCol = null;
  let panesEl = null;
  let panebar = null;
  let paneEl = null;
  let bodyEl = null;
  let picker = null;
  let drawerWrap = null;
  let drawerOpen = false;
  let drawerQuery = '';
  let drawerShowDormant = false;
  let visible = false;
  let timer = null;
  let sseConnected = false;

  const planCache = {}; // projectId -> { plan, archive, git, loaded, editing, showDirty, showArchive, busy, msg }
  const taskCache = {}; // projectId -> { items, loaded, add, sel, editId, editText, busy, msg, showDone }
  const previews = {};  // projectId -> { diagram, show, mockups, blocked, sel, zoom, editingUrl, iframeKey }

  const byId = (id) => projects.find((p) => p.id === id) ?? null;
  const paneOf = (id) => normPane(st.pane[id] ?? 'plan');
  const planState = (id) => planCache[id] ?? (planCache[id] = { plan: null, archive: [], git: null, loaded: false, editing: false, showDirty: false, showArchive: false, busy: false, msg: '' });
  const taskState = (id) => taskCache[id] ?? (taskCache[id] = { items: [], loaded: false, add: '', sel: null, editId: null, editText: '', busy: false, msg: '', showDone: false, seq: 0, shown: '', focus: null });
  const previewState = (id) => previews[id] ?? (previews[id] = { diagram: null, show: null, mockups: [], blocked: {}, sel: null, zoom: { scale: 1 }, editingUrl: false, iframeKey: 0 });

  function projectPlanStatus(p) {
    if (!p) return null;
    const cached = planCache[p.id];
    if (cached?.loaded) return cached.plan?.status || null;
    return p.plan?.status || null;
  }

  function hasRunningJob(p) {
    if (!p) return false;
    if (p.activeJobs > 0) return true;
    return jobs.some((j) => j.projectId === p.id && (j.rawStatus === 'running' || j.state === 'executing'));
  }

  function statusOf(p) {
    if (!p) return { kind: 'idle', badge: '' };
    // A waiting Approve tap is live state and cannot go stale, so it comes first.
    if (p.pendingApprovals > 0) return { kind: 'needs', badge: 'Needs you' };
    if (hasRunningJob(p)) return { kind: 'run', badge: 'Building' };
    const ps = projectPlanStatus(p);
    if (ps === 'attention') return { kind: 'needs', badge: 'Needs you' };
    if (ps === 'paused') return { kind: 'paused', badge: 'Paused' };
    if (ps === 'draft') return { kind: 'plan', badge: 'Plan' };
    if (ps === 'building') return { kind: 'run', badge: 'Building' };
    if (p.local) return { kind: 'idle', badge: 'Local' };
    if (p.status === 'dormant') return { kind: 'idle', badge: 'Dormant' };
    return { kind: 'idle', badge: '' };
  }

  function currentMobileTab() {
    return normSeg(st.seg);
  }

  async function refresh() {
    try {
      const [pRes, jRes] = await Promise.all([
        api('/projects'),
        api('/pipeline/jobs').catch(() => ({ jobs: [] })),
      ]);
      projects = pRes.projects ?? [];
      jobs = jRes.jobs ?? [];
    } catch {
      return;
    }

    st.open = st.open.filter((id) => byId(id));
    let didAutoOpen = false;
    if (!st.open.length && projects.length) {
      st.open = projects.filter((x) => x.status !== 'dormant').slice(0, 4).map((x) => x.id);
      if (!st.open.length) st.open = [projects[0].id];
      st.active = st.open[0];
      didAutoOpen = true;
      saveState();
    }
    if (st.active && !st.open.includes(st.active)) st.active = st.open[0] ?? null;
    if (!st.active && st.open.length) st.active = st.open[0];

    paintTabs();
    paintMobileChrome();
    paintPanebar();
    if (drawerOpen) paintDrawerList();
    if (didAutoOpen && visible && st.active) {
      window.neon?.dock(chatCol);
      paintPane();
    } else if (visible && st.active) {
      const k = activeRightPane();
      if (k === 'plan' && !planState(st.active).editing && !isPaneTyping()) loadPlan(st.active, { silent: true });
      else if (k === 'tasks' && !taskState(st.active).editId && !isPaneTyping()) loadTasks(st.active, { silent: true });
    }
  }

  function isPaneTyping() {
    const ae = document.activeElement;
    return Boolean(ae && paneEl?.contains(ae) && (ae.matches?.('input, textarea, select') || ae.isContentEditable));
  }

  function activeRightPane() {
    if (!st.active) return 'plan';
    if (innerWidth < 1000) {
      const seg = currentMobileTab();
      return seg === 'chat' ? paneOf(st.active) : seg;
    }
    return paneOf(st.active);
  }

  // ---- Desktop tabs
  function paintTabs() {
    if (!tabsEl || !root) return;
    const tabs = st.open.map(byId).filter(Boolean).map((p) => {
      const s = statusOf(p);
      const on = p.id === st.active;
      return el('div', { class: `pj-tab${on ? ' on' : ''}`, role: 'presentation' },
        el('button', {
          class: 'pj-tab-main',
          type: 'button',
          role: 'tab',
          'aria-selected': String(on),
          title: p.home?.path || p.id,
          onclick: () => select(p.id),
        },
        el('span', { class: `pj-dot ${s.kind}`, 'aria-hidden': 'true' }),
        el('span', { class: 'pj-tab-name', text: p.name }),
        s.badge ? el('span', { class: `pj-badge ${s.kind === 'idle' && p.local ? 'local' : s.kind}`, text: s.badge }) : null),
        el('button', {
          class: 'pj-x',
          type: 'button',
          'aria-label': `Close ${p.name}`,
          title: 'Close tab (jobs keep running)',
          text: '×',
          onclick: () => closeTab(p.id),
        }));
    });
    tabsEl.replaceChildren(
      ...tabs,
      el('button', { class: 'pj-add', type: 'button', 'aria-label': 'Open a project', title: 'Open a project', text: '+', onclick: (e) => togglePicker(e.currentTarget) }),
    );
    const empty = !st.open.length;
    root.querySelector('.pj-empty').hidden = !empty;
    bodyEl.hidden = empty;
  }

  // ---- Mobile compact header (☰ + Project Name) + 5-tab bar (Chat · Plan · Tasks · Preview · Terminal)
  function paintMobileChrome() {
    if (!mobChromeEl || !bodyEl) return;
    const p = byId(st.active);
    const s = p ? statusOf(p) : { kind: 'idle', badge: '' };
    const seg = currentMobileTab();
    bodyEl.dataset.seg = seg;

    const otherAttention = projects.some((x) => x.id !== st.active && (hasRunningJob(x) || projectPlanStatus(x) === 'draft'));
    const gitBranch = planCache[p?.id]?.git?.branch || p?.git?.branch || '';
    const gitDirty = planCache[p?.id]?.git?.dirtyCount ?? p?.git?.dirtyCount ?? 0;
    const branchText = gitBranch ? (gitDirty > 0 ? `${gitBranch} · ${gitDirty}` : gitBranch) : '';

    const burger = el('button', {
      class: 'n1p-burger',
      type: 'button',
      'aria-label': 'Open projects sidebar',
      'aria-expanded': String(drawerOpen),
      onclick: () => openDrawer(),
      html: '<svg viewBox="0 0 24 24" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>',
    }, otherAttention ? el('span', { class: 'n1p-burger-pip', title: 'Another project has activity' }) : null);

    const titleBtn = el('button', {
      class: 'n1p-mob-title',
      type: 'button',
      onclick: () => openDrawer(),
      title: 'Switch project',
    },
    el('span', { class: `pj-dot ${s.kind}`, 'aria-hidden': 'true' }),
    el('span', { class: 'n1p-mob-name', text: p ? p.name : 'Select project' }),
    branchText ? el('span', { class: 'n1p-mob-branch', text: branchText }) : null);

    const head = el('div', { class: 'n1p-mob-head' },
      burger,
      titleBtn,
      p?.local ? el('span', { class: 'pj-badge local', text: 'Local' }) : null);

    const planDraft = p ? projectPlanStatus(p) === 'draft' : false;
    const planNeedsYou = p ? (projectPlanStatus(p) === 'attention' || p.pendingApprovals > 0) : false;
    const planPaused = p ? projectPlanStatus(p) === 'paused' : false;
    const jobRunning = p ? hasRunningJob(p) : false;

    const tabBar = el('div', { class: 'n1p-mob-tabs', role: 'tablist', 'aria-label': 'Project sections' },
      MOBILE_TABS.map(([k, label]) => el('button', {
        class: `n1p-mtab${seg === k ? ' on' : ''}`,
        type: 'button',
        role: 'tab',
        'aria-selected': String(seg === k),
        'data-mtab': k,
        onclick: () => selectMobileTab(k),
      },
      el('span', { text: label }),
      k === 'plan' && planDraft ? el('span', { class: 'n1p-bdot draft', title: 'Draft plan waiting for approval' }) : null,
      k === 'plan' && planNeedsYou ? el('span', { class: 'n1p-bdot needs', title: 'Needs you' }) : null,
      k === 'plan' && planPaused ? el('span', { class: 'n1p-bdot paused', title: 'Paused' }) : null,
      k === 'chat' && jobRunning ? el('span', { class: 'n1p-bdot run', title: 'Branch job running' }) : null)));

    mobChromeEl.replaceChildren(head, tabBar);
  }

  function selectMobileTab(k) {
    const next = normSeg(k);
    st.seg = next;
    if (st.active && next !== 'chat') {
      st.pane[st.active] = normPane(next);
    }
    saveState();
    paintMobileChrome();
    paintPanebar();
    if (next !== 'chat') paintPane();
  }

  // ---- Mobile Left Slide-Over Sidebar Drawer
  function ensureDrawer() {
    if (drawerWrap) return drawerWrap;
    drawerWrap = el('div', { class: 'n1p-drawer-wrap', 'aria-hidden': 'true' });
    const scrim = el('button', { class: 'n1p-drawer-scrim', type: 'button', 'aria-label': 'Close projects sidebar', onclick: closeDrawer });
    const searchInput = el('input', {
      type: 'search',
      placeholder: 'Filter projects…',
      'aria-label': 'Filter projects',
      oninput: (e) => { drawerQuery = e.target.value; paintDrawerList(); },
    });
    const listBox = el('div', { class: 'n1p-drawer-list' });
    const drawer = el('aside', { class: 'n1p-drawer', role: 'dialog', 'aria-label': 'Projects' },
      el('div', { class: 'n1p-drawer-head' },
        el('h3', { text: 'Projects' }),
        el('button', { class: 'n1p-drawer-close', type: 'button', 'aria-label': 'Close', text: '×', onclick: closeDrawer })),
      el('div', { class: 'n1p-drawer-search' }, searchInput),
      listBox,
      el('div', { class: 'n1p-drawer-foot' },
        el('a', { class: 'pj-btn', href: '#/chat', text: 'Main Chat', onclick: closeDrawer })));

    // Native-feeling swipe-left to close drawer
    let touchStartX = null;
    let touchStartY = null;
    drawer.addEventListener('touchstart', (e) => {
      const t = e.touches?.[0];
      if (!t) return;
      touchStartX = t.clientX;
      touchStartY = t.clientY;
    }, { passive: true });
    drawer.addEventListener('touchend', (e) => {
      if (touchStartX === null) return;
      const t = e.changedTouches?.[0];
      const dx = t ? t.clientX - touchStartX : 0;
      const dy = t ? Math.abs(t.clientY - touchStartY) : 0;
      touchStartX = null;
      touchStartY = null;
      if (dx < -55 && dy < 70) closeDrawer();
    }, { passive: true });

    drawerWrap.append(scrim, drawer);
    drawerWrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawerOpen) closeDrawer();
    });
    document.body.append(drawerWrap);
    return drawerWrap;
  }

  function openDrawer() {
    ensureDrawer();
    drawerOpen = true;
    drawerQuery = '';
    const inp = drawerWrap.querySelector('.n1p-drawer-search input');
    if (inp) inp.value = '';
    paintDrawerList();
    drawerWrap.classList.add('open');
    drawerWrap.setAttribute('aria-hidden', 'false');
    paintMobileChrome();
  }

  function closeDrawer() {
    if (!drawerWrap) return;
    drawerOpen = false;
    drawerWrap.classList.remove('open');
    drawerWrap.setAttribute('aria-hidden', 'true');
    paintMobileChrome();
  }

  function paintDrawerList() {
    if (!drawerWrap) return;
    const listBox = drawerWrap.querySelector('.n1p-drawer-list');
    if (!listBox) return;

    const q = drawerQuery.trim().toLowerCase();
    const matches = (p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || (p.home?.path || '').toLowerCase().includes(q);
    const activeList = projects.filter((p) => p.status !== 'dormant' && matches(p));
    const dormantList = projects.filter((p) => p.status === 'dormant' && matches(p));

    const makeItem = (p) => {
      const s = statusOf(p);
      const isOn = p.id === st.active;
      const branch = planCache[p.id]?.git?.branch || p.git?.branch || '';
      const dirty = planCache[p.id]?.git?.dirtyCount ?? p.git?.dirtyCount ?? 0;
      const subText = branch
        ? `${branch}${dirty > 0 ? ` · ${dirty} dirty` : ' · clean'}`
        : (p.home?.path || '').replace(/^\/home\/[^/]+/, '~');

      return el('button', {
        class: `n1p-ditem${isOn ? ' on' : ''}`,
        type: 'button',
        onclick: () => {
          closeDrawer();
          select(p.id);
        },
      },
      el('span', { class: `pj-dot ${s.kind}`, 'aria-hidden': 'true' }),
      el('span', { class: 'n1p-ditem-main' },
        el('span', { class: 'n1p-ditem-name', text: p.name }),
        el('span', { class: 'n1p-ditem-sub', text: subText })),
      s.badge ? el('span', { class: `pj-badge ${s.kind === 'idle' && p.local ? 'local' : s.kind}`, text: s.badge }) : null);
    };

    const nodes = [];
    if (activeList.length) {
      nodes.push(el('div', { class: 'n1p-drawer-sec' }, el('span', { text: `Active (${activeList.length})` })));
      nodes.push(...activeList.map(makeItem));
    }
    if (dormantList.length) {
      const expanded = Boolean(q) || drawerShowDormant;
      nodes.push(el('button', {
        class: 'n1p-drawer-sec',
        type: 'button',
        style: 'background:none;border:0;width:100%;cursor:pointer;padding:4px 4px',
        onclick: () => { drawerShowDormant = !drawerShowDormant; paintDrawerList(); },
      },
      el('span', { text: `${expanded ? '▾' : '▸'} Dormant (${dormantList.length})` })));
      if (expanded) nodes.push(...dormantList.map(makeItem));
    }
    if (!activeList.length && !dormantList.length) {
      nodes.push(el('p', { class: 'pj-muted', style: 'padding:12px 6px', text: 'No matching projects.' }));
    }
    listBox.replaceChildren(...nodes);
  }

  // ---- Project select / close / desktop picker
  function select(id) {
    if (!byId(id)) return;
    if (!st.open.includes(id)) st.open.push(id);
    st.closed = st.closed.filter((x) => x !== id);
    st.active = id;
    const pendingDraft = st.pendingDraft && st.pendingDraft.id === id ? st.pendingDraft : null;
    if (pendingDraft) {
      st.pendingDraft = null;
      if (innerWidth < 1000) st.seg = 'chat';
    }
    saveState();
    closePicker();
    paintTabs();
    paintMobileChrome();
    paintPanebar();
    paintPane();
    window.neon?.dock(chatCol);
    window.dispatchEvent(new CustomEvent('neon:project-changed', { detail: { projectId: id } }));
    if (pendingDraft) window.neon?.prefillDraft?.(pendingDraft.text, { send: Boolean(pendingDraft.send) });
  }

  function closeTab(id) {
    const i = st.open.indexOf(id);
    st.open = st.open.filter((x) => x !== id);
    st.closed = [id, ...st.closed.filter((x) => x !== id)];
    if (st.active === id) st.active = st.open[i] ?? st.open[i - 1] ?? null;
    saveState();
    paintTabs();
    paintMobileChrome();
    paintPanebar();
    paintPane();
    if (st.active) window.neon?.dock(chatCol);
  }

  function closePicker() {
    picker?.remove();
    picker = null;
  }

  function togglePicker(anchor) {
    if (picker) return closePicker();
    const q = el('input', { type: 'search', placeholder: 'Find a project', 'aria-label': 'Find a project' });
    const list = el('div', { class: 'pj-list' });
    const fill = () => {
      const t = q.value.trim().toLowerCase();
      const match = (p) => !t || p.name.toLowerCase().includes(t) || p.id.toLowerCase().includes(t) || (p.home?.path || '').toLowerCase().includes(t);
      const closed = st.closed.map(byId).filter((p) => p && !st.open.includes(p.id) && match(p));
      const rest = projects.filter((p) => !st.open.includes(p.id) && !st.closed.includes(p.id) && match(p));
      const pick = (p) => {
        const s = statusOf(p);
        return el('button', { class: 'pj-pick', type: 'button', onclick: () => select(p.id) },
          el('span', { class: `pj-dot ${s.kind}`, 'aria-hidden': 'true' }),
          el('span', { class: 'grow', text: p.name }),
          el('span', { class: 'pj-muted pj-mono', text: (p.home?.path || '').replace(/^\/home\/[^/]+/, '~') }));
      };
      list.replaceChildren(
        ...(closed.length ? [el('h4', { text: 'Recently closed' }), ...closed.map(pick)] : []),
        el('h4', { text: 'Projects' }),
        ...rest.map(pick),
        ...(!rest.length && !closed.length ? [el('p', { class: 'pj-muted', text: 'All projects are open or none match.' })] : []),
      );
    };
    q.addEventListener('input', fill);
    fill();
    picker = el('div', { class: 'pj-picker', role: 'dialog', 'aria-label': 'Open a project' }, el('b', { text: 'Open a project' }), q, list);
    const r = anchor.getBoundingClientRect();
    picker.style.top = `${Math.round(r.bottom + 6)}px`;
    picker.style.left = `${Math.round(Math.max(12, Math.min(r.left, innerWidth - 392)))}px`;
    document.body.append(picker);
    q.focus();
    setTimeout(() => addEventListener('pointerdown', function away(e) {
      if (picker && !picker.contains(e.target) && e.target !== anchor) {
        closePicker();
        removeEventListener('pointerdown', away);
      }
    }), 0);
    picker.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closePicker(); anchor.focus(); }
    });
  }

  // ---- Desktop Right Pane Bar (Plan · Tasks · Preview · Terminal)
  function paintPanebar() {
    if (!panebar) return;
    const p = byId(st.active);
    const cur = paneOf(st.active);
    const planDraft = p ? projectPlanStatus(p) === 'draft' : false;
    const planNeedsYou = p ? (projectPlanStatus(p) === 'attention' || p.pendingApprovals > 0) : false;
    const planPaused = p ? projectPlanStatus(p) === 'paused' : false;

    panebar.replaceChildren(
      ...RIGHT_PANES.map(([k, label]) => el('button', {
        type: 'button',
        'data-k': k,
        'aria-pressed': String(k === cur),
        onclick: () => {
          if (!st.active) return;
          st.pane[st.active] = k;
          saveState();
          paintPanebar();
          paintPane();
        },
      },
      el('span', { text: label }),
      k === 'plan' && planDraft ? el('span', { class: 'n1p-bdot draft', title: 'Draft plan waiting for approval' }) : null,
      k === 'plan' && planNeedsYou ? el('span', { class: 'n1p-bdot needs', title: 'Needs you' }) : null,
      k === 'plan' && planPaused ? el('span', { class: 'n1p-bdot paused', title: 'Paused' }) : null)),
    );
  }

  // =========================================================================
  // PANE: PLAN (First-class Plan Card + Git one-liner footer)
  // =========================================================================
  async function loadPlan(id, { silent = false } = {}) {
    const ps = planState(id);
    try {
      const data = await api(`/api/projects/${encodeURIComponent(id)}/plan`);
      ps.plan = data.plan || null;
      ps.archive = Array.isArray(data.archive) ? data.archive : [];
      ps.git = data.git || null;
      ps.loaded = true;
      // Sync summary on projects array so badges/drawer stay fresh
      const proj = byId(id);
      if (proj) {
        proj.plan = ps.plan ? { status: ps.plan.status, title: ps.plan.title } : null;
        if (ps.git) proj.git = ps.git;
      }
      paintTabs();
      paintMobileChrome();
      paintPanebar();
      if (drawerOpen) paintDrawerList();
      if (st.active === id && activeRightPane() === 'plan' && !ps.editing) drawPlan(id);
    } catch (err) {
      if (!silent) {
        ps.msg = err.message;
        if (st.active === id && activeRightPane() === 'plan') drawPlan(id);
      }
    }
  }

  function renderGitFooter(p, ps) {
    const git = ps.git || p.git || null;
    const branch = git?.isGit ? (git.branch || 'HEAD') : 'not a git repo';
    const dirtyCount = git?.dirtyCount ?? 0;
    const dirtyFiles = Array.isArray(git?.dirtyFiles) ? git.dirtyFiles : [];
    const lastCommit = git?.lastCommit || '';

    const dirtyBtn = git?.isGit
      ? el('button', {
        type: 'button',
        class: `n1p-git-dirty ${dirtyCount > 0 ? 'has' : 'clean'}`,
        text: dirtyCount > 0 ? `${dirtyCount} dirty` : 'clean',
        title: dirtyCount > 0 ? 'Tap to inspect dirty files' : 'Working tree clean',
        onclick: () => { ps.showDirty = !ps.showDirty; drawPlan(p.id); },
      })
      : null;

    const privBtn = el('button', {
      type: 'button',
      class: 'n1p-git-dirty',
      text: p.local ? 'Local only' : 'Cloud OK',
      title: p.local ? 'Only local model runs in this project (tap to allow cloud)' : 'Cloud + local allowed (tap to restrict to local)',
      onclick: async () => {
        if (p.local && !confirm(`Allow cloud assistants in ${p.name}?`)) return;
        try {
          await api(`/api/projects/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: { localOnly: !p.local } });
          p.local = !p.local;
          paintTabs();
          paintMobileChrome();
          drawPlan(p.id);
        } catch (err) {
          ps.msg = err.message;
          drawPlan(p.id);
        }
      },
    });

    const refreshBtn = el('button', {
      type: 'button',
      class: 'n1p-git-dirty',
      text: '↻',
      title: 'Refresh git status & plan',
      onclick: () => loadPlan(p.id),
    });

    return el('div', { class: 'n1p-git-foot' },
      el('div', { class: 'n1p-git-row' },
        el('span', { class: 'n1p-git-branch', text: `⎇ ${branch}` }),
        dirtyBtn,
        lastCommit ? el('span', { class: 'n1p-git-commit', text: lastCommit, title: lastCommit }) : null,
        privBtn,
        refreshBtn),
      ps.showDirty && dirtyFiles.length
        ? el('pre', { class: 'n1p-git-files', text: dirtyFiles.join('\n') })
        : null);
  }

  function renderPlanEditor(p, ps) {
    const cur = ps.plan;
    const titleInput = el('input', { type: 'text', value: cur?.title || '', placeholder: 'Plan title (e.g., Redesign mobile project switcher)', required: true });
    const statusSel = el('select', {},
      ['draft', 'approved', 'building', 'attention', 'paused', 'done'].map((s) => el('option', { value: s, selected: (cur?.status || 'draft') === s, text: STATUS_META[s].label })));
    const summaryArea = el('textarea', { rows: 3, placeholder: 'Short summary of the approach…', text: cur?.summary || '' });
    summaryArea.value = cur?.summary || '';
    const stepsText = (cur?.steps || []).map((s) => `${s.done || s.status === 'done' ? '[x] ' : ''}${s.text}`).join('\n');
    const stepsArea = el('textarea', { rows: 6, placeholder: 'One step per line (prefix with [x] for done)…' });
    stepsArea.value = stepsText;
    const qsArea = el('textarea', { rows: 2, placeholder: 'Optional open questions (one per line)…' });
    qsArea.value = (cur?.openQuestions || []).join('\n');

    const form = el('form', {
      class: 'n1p-plan-card n1p-plan-edit',
      onsubmit: async (e) => {
        e.preventDefault();
        const title = titleInput.value.trim();
        if (!title) return;
        const steps = stepsArea.value.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
          const m = line.match(/^\[([xX~-])\]\s*(.+)$/);
          if (m) {
            const flag = m[1].toLowerCase();
            return { text: m[2].trim(), status: flag === 'x' ? 'done' : flag === '~' ? 'in_progress' : 'skipped' };
          }
          return { text: line.replace(/^\d+[.)]\s*/, ''), status: 'pending' };
        });
        const openQuestions = qsArea.value.split('\n').map((l) => l.trim()).filter(Boolean);
        ps.busy = true;
        ps.msg = '';
        drawPlan(p.id, { force: true });
        try {
          const method = cur ? 'PATCH' : 'PUT';
          const out = await api(`/api/projects/${encodeURIComponent(p.id)}/plan`, {
            method,
            body: { title, summary: summaryArea.value.trim(), status: statusSel.value, steps, openQuestions },
          });
          ps.plan = out.plan;
          ps.editing = false;
          ps.msg = 'Plan saved.';
        } catch (err) {
          ps.msg = err.message;
        }
        ps.busy = false;
        drawPlan(p.id, { force: true });
        loadPlan(p.id, { silent: true });
      },
    },
    el('label', {}, 'Title', titleInput),
    el('label', {}, 'Status', statusSel),
    el('label', {}, 'Summary', summaryArea),
    el('label', {}, 'Steps (one per line)', stepsArea),
    el('label', {}, 'Open questions (one per line)', qsArea),
    el('div', { class: 'n1p-plan-acts' },
      el('button', { class: 'pj-btn pri', type: 'submit', disabled: ps.busy, text: ps.busy ? 'Saving…' : 'Save Plan' }),
      el('button', { class: 'pj-btn', type: 'button', text: 'Cancel', onclick: () => { ps.editing = false; drawPlan(p.id, { force: true }); } })));

    return form;
  }

  function drawPlan(id, { force = false } = {}) {
    if (st.active !== id || activeRightPane() !== 'plan' || !paneEl) return;
    const existingWrap = paneEl.querySelector(':scope > .n1p-plan-wrap');
    const samePlan = Boolean(existingWrap && existingWrap.dataset.projectId === id);
    if (!force && samePlan && isPaneTyping()) return;
    const p = byId(id);
    if (!p) return;
    const ps = planState(id);
    const prevScrollTop = samePlan ? paneEl.scrollTop : 0;
    paneEl.classList.remove('frame');

    const parts = [];
    if (ps.msg) {
      parts.push(el('p', { class: 'pj-msg', role: 'status', text: ps.msg }));
    }

    if (!ps.loaded) {
      parts.push(el('p', { class: 'pj-muted', text: 'Loading project plan…' }));
    } else if (ps.editing) {
      parts.push(renderPlanEditor(p, ps));
    } else if (!ps.plan) {
      parts.push(el('div', { class: 'n1p-plan-empty' },
        el('strong', { text: 'No active plan' }),
        el('p', { text: 'When Claude, Antigravity, Codex, or OpenCode proposes a plan in Plan-First mode, it populates this card automatically. You can also draft one here.' }),
        el('button', { class: 'pj-btn primary', type: 'button', text: '+ New Plan', onclick: () => { ps.editing = true; ps.msg = ''; drawPlan(id); } })));
    } else {
      const plan = ps.plan;
      const sm = STATUS_META[plan.status] || STATUS_META.draft;
      const steps = Array.isArray(plan.steps) ? plan.steps : [];
      const doneCount = steps.filter((s) => s.done || s.status === 'done').length;

      const stepItems = steps.map((step, idx) => {
        const isDone = Boolean(step.done || step.status === 'done');
        const stepStatus = step.status || (isDone ? 'done' : 'pending');
        return el('li', { class: `n1p-plan-step ${stepStatus}` },
          el('button', {
            class: 'n1p-step-chk',
            type: 'button',
            role: 'checkbox',
            'aria-checked': String(isDone),
            'aria-label': `${isDone ? 'Uncheck' : 'Complete'} step ${idx + 1}`,
            disabled: ps.busy,
            text: isDone ? '✓' : '',
            onclick: async () => {
              try {
                const out = await api(`/api/projects/${encodeURIComponent(id)}/plan`, {
                  method: 'PATCH',
                  body: { stepId: step.id, index: idx, done: !isDone },
                });
                ps.plan = out.plan;
                drawPlan(id);
                paintTabs();
                paintMobileChrome();
                paintPanebar();
              } catch (err) {
                ps.msg = err.message;
                drawPlan(id);
              }
            },
          }),
          el('span', { class: 'n1p-step-num', text: `${idx + 1}.` }),
          el('span', { class: 'n1p-step-txt', text: step.text }),
          stepStatus !== 'pending'
            ? el('span', { class: `n1p-step-tag ${stepStatus}`, text: stepStatus.replace('_', ' ') })
            : null);
      });

      const canApprove = plan.status === 'draft' || plan.status === 'approved';
      const approveChat = async () => {
        ps.busy = true;
        ps.msg = '';
        drawPlan(id);
        try {
          const out = await api(`/api/projects/${encodeURIComponent(id)}/plan/approve`, {
            method: 'POST',
            body: { mode: 'chat' },
          });
          ps.plan = out.plan;
          ps.msg = 'Approved — sent to Project Chat.';
          if (innerWidth < 1000) {
            st.seg = 'chat';
            saveState();
            paintMobileChrome();
          }
          window.neon?.dock(chatCol);
          if (out.chatPrompt) {
            window.neon?.prefillDraft?.(out.chatPrompt, { send: true });
          }
        } catch (err) {
          ps.msg = err.message;
        }
        ps.busy = false;
        paintTabs();
        paintMobileChrome();
        paintPanebar();
        drawPlan(id);
      };

      const approveBranch = async () => {
        ps.busy = true;
        ps.msg = '';
        drawPlan(id);
        try {
          const out = await api(`/api/projects/${encodeURIComponent(id)}/plan/approve`, {
            method: 'POST',
            body: { mode: 'branch', engine: 'auto' },
          });
          ps.plan = out.plan;
          ps.msg = `Started branch job on ${out.job?.branch || 'neon/*'}. Watch live progress in Chat.`;
          if (innerWidth < 1000) {
            st.seg = 'chat';
            saveState();
            paintMobileChrome();
          }
          refresh();
        } catch (err) {
          ps.msg = err.message;
        }
        ps.busy = false;
        paintTabs();
        paintMobileChrome();
        paintPanebar();
        drawPlan(id);
      };

      const archivePlan = async () => {
        if (!confirm('Archive and clear the current plan?')) return;
        ps.busy = true;
        drawPlan(id);
        try {
          const out = await api(`/api/projects/${encodeURIComponent(id)}/plan/archive`, { method: 'POST', body: {} });
          ps.plan = out.plan;
          ps.archive = out.archive || [];
          ps.msg = 'Plan archived.';
        } catch (err) {
          ps.msg = err.message;
        }
        ps.busy = false;
        paintTabs();
        paintMobileChrome();
        paintPanebar();
        drawPlan(id);
      };

      parts.push(el('div', { class: `n1p-plan-card ${plan.status}` },
        el('div', { class: 'n1p-plan-top' },
          el('span', { class: `n1p-status ${sm.cls}`, text: sm.label }),
          steps.length ? el('span', { class: 'pj-muted', text: `${doneCount}/${steps.length} steps` }) : null,
          plan.updatedBy ? el('span', { class: 'pj-muted', style: 'margin-left:auto;font-size:12px', text: `by ${plan.updatedBy}` }) : null),
        el('h3', { class: 'n1p-plan-title', text: plan.title }),
        plan.summary ? el('p', { class: 'n1p-plan-summary', text: plan.summary }) : null,
        steps.length ? el('ol', { class: 'n1p-plan-steps' }, stepItems) : null,
        plan.openQuestions?.length
          ? el('div', { class: 'n1p-plan-qs' },
            el('h4', { text: 'Open Questions' }),
            el('ul', {}, plan.openQuestions.map((q) => el('li', { text: q }))))
          : null,
        el('div', { class: 'n1p-plan-acts' },
          canApprove ? el('button', { class: 'pj-btn pri', type: 'button', disabled: ps.busy, text: 'Approve & Build', onclick: approveChat }) : null,
          canApprove ? el('button', { class: 'pj-btn branch', type: 'button', disabled: ps.busy, text: 'Build on Branch', title: 'Runs on a neon/<slug> git branch', onclick: approveBranch }) : null,
          el('button', { class: 'pj-btn', type: 'button', disabled: ps.busy, text: 'Edit', onclick: () => { ps.editing = true; ps.msg = ''; drawPlan(id); } }),
          el('button', { class: 'pj-btn', type: 'button', disabled: ps.busy, text: 'Archive / Clear', onclick: archivePlan }))));
    }

    if (ps.archive.length) {
      parts.push(el('section', { class: 'pj-fold' },
        el('button', {
          class: 'pj-fold-head',
          type: 'button',
          'aria-expanded': String(ps.showArchive),
          onclick: () => { ps.showArchive = !ps.showArchive; drawPlan(id); },
        },
        el('span', { class: 'pj-chev', text: ps.showArchive ? '▾' : '▸' }),
        el('span', { text: `Archived plans (${ps.archive.length})` })),
        ps.showArchive
          ? el('div', { class: 'pj-list' }, ps.archive.map((ap) => el('div', { class: 'pj-row' },
            el('span', { class: 'grow' },
              el('strong', { style: 'font-size:13px', text: ap.title }),
              el('span', { class: 'pj-muted', style: 'margin-left:8px', text: ap.status || '' })),
            el('button', {
              class: 'pj-btn',
              type: 'button',
              text: 'Restore',
              onclick: async () => {
                try {
                  const out = await api(`/api/projects/${encodeURIComponent(id)}/plan/restore`, { method: 'POST', body: { planId: ap.id } });
                  ps.plan = out.plan;
                  ps.showArchive = false;
                  loadPlan(id);
                } catch (err) {
                  ps.msg = err.message;
                  drawPlan(id);
                }
              },
            }))))
          : null));
    }

    parts.push(renderGitFooter(p, ps));
    paneEl.replaceChildren(el('div', { class: 'n1p-plan-wrap', 'data-project-id': id }, ...parts));
    if (prevScrollTop) paneEl.scrollTop = prevScrollTop;
  }

  // =========================================================================
  // PANE: TASKS (renamed from Next — quick project checklist)
  // =========================================================================
  async function loadTasks(id, { silent = false, force = false } = {}) {
    const ts = taskState(id);
    const seq = ++ts.seq;
    try {
      const out = await api(`/api/projects/${encodeURIComponent(id)}/checklist`);
      if (seq !== ts.seq) return;
      ts.items = Array.isArray(out.items) ? out.items : [];
      ts.loaded = true;
      if (st.active === id && activeRightPane() === 'tasks') drawTasks(id, { force });
    } catch (err) {
      if (seq !== ts.seq) return;
      if (!silent) {
        ts.msg = err.message;
        if (st.active === id && activeRightPane() === 'tasks') drawTasks(id, { force });
      }
    }
  }

  function drawTasks(id, { force = false } = {}) {
    if (st.active !== id || activeRightPane() !== 'tasks' || !paneEl) return;
    const ts = taskState(id);
    let box = paneEl.querySelector(':scope > .pj-next');
    const sameBox = Boolean(box && box.dataset.projectId === id);
    if (!force && sameBox && isPaneTyping()) return;
    const sig = JSON.stringify([id, ts.loaded, ts.items, ts.sel, ts.editId, ts.busy, ts.msg, ts.showDone]);
    if (!force && sameBox && sig === ts.shown) return;
    ts.shown = sig;

    const prevScrollTop = sameBox ? paneEl.scrollTop : 0;
    paneEl.classList.remove('frame');

    const openItems = ts.items.filter((i) => !i.done);
    const doneItems = ts.items.filter((i) => i.done);

    let topBox;
    let bottomBox;
    let addInput;
    let addBtn;

    if (!sameBox) {
      topBox = el('div', { class: 'n1p-tasks-top' });
      bottomBox = el('div', { class: 'n1p-tasks-bottom', hidden: true });
      const doAdd = async () => {
        const text = ts.add.trim();
        if (!text || ts.busy) return;
        ts.busy = true;
        ts.msg = '';
        ts.add = '';
        ts.seq += 1;
        addInput.value = '';
        addBtn.disabled = true;
        try {
          await api(`/api/projects/${encodeURIComponent(id)}/checklist`, { method: 'POST', body: { text } });
        } catch (err) {
          ts.msg = err.message;
          if (!ts.add) {
            ts.add = text;
            addInput.value = text;
          }
        }
        ts.busy = false;
        addBtn.disabled = false;
        await loadTasks(id, { force: true });
        if (paneEl.contains(addInput) && document.activeElement !== addInput) {
          addInput.focus({ preventScroll: true });
        }
      };
      addInput = el('input', {
        type: 'text',
        class: 'pj-input',
        value: ts.add,
        placeholder: 'Add a quick task…',
        'aria-label': 'Add a task',
        'data-focus': 'add',
        enterkeyhint: 'done',
        oninput: (e) => { ts.add = e.target.value; },
        onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doAdd(); } },
      });
      addBtn = el('button', {
        class: 'pj-btn',
        type: 'button',
        disabled: ts.busy,
        text: 'Add',
        onmousedown: (e) => e.preventDefault(),
        onclick: doAdd,
      });
      const addLine = el('div', { class: 'pj-editline pj-addline' }, addInput, addBtn);
      box = el('section', { class: 'pj-next', 'aria-label': 'Tasks', 'data-project-id': id }, topBox, addLine, bottomBox);
      paneEl.replaceChildren(box);
    } else {
      topBox = box.querySelector(':scope > .n1p-tasks-top');
      bottomBox = box.querySelector(':scope > .n1p-tasks-bottom');
      addInput = box.querySelector('.pj-addline input');
      addBtn = box.querySelector('.pj-addline button');
      if (addBtn) addBtn.disabled = ts.busy;
      if (addInput && document.activeElement !== addInput && addInput.value !== ts.add) {
        addInput.value = ts.add;
      }
    }

    const renderRow = (item) => {
      if (ts.editId === item.id) {
        const editInp = el('input', {
          type: 'text',
          class: 'pj-input',
          value: ts.editText,
          'data-focus': 'edit',
          oninput: (e) => { ts.editText = e.target.value; },
          onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveEdit(); } else if (e.key === 'Escape') { ts.editId = null; drawTasks(id, { force: true }); } },
        });
        const saveEdit = async () => {
          const text = ts.editText.trim();
          if (!text) return;
          ts.seq += 1;
          try {
            await api(`/api/projects/${encodeURIComponent(id)}/checklist/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { text } });
            ts.editId = null;
            loadTasks(id, { force: true });
          } catch (err) {
            ts.msg = err.message;
            drawTasks(id, { force: true });
          }
        };
        return el('li', { class: 'pj-task editing' },
          el('div', { class: 'pj-editline' },
            editInp,
            el('button', { class: 'pj-btn primary', type: 'button', text: 'Save', onclick: saveEdit }),
            el('button', { class: 'pj-btn', type: 'button', text: 'Cancel', onclick: () => { ts.editId = null; drawTasks(id, { force: true }); } })));
      }

      const expanded = ts.sel === item.id;
      return el('li', { class: `pj-task${item.done ? ' done' : ''}${expanded ? ' open' : ''}` },
        el('div', { class: 'pj-taskline' },
          el('button', {
            class: 'pj-check',
            type: 'button',
            role: 'checkbox',
            'aria-checked': String(item.done),
            onclick: async () => {
              ts.seq += 1;
              try {
                await api(`/api/projects/${encodeURIComponent(id)}/checklist/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { done: !item.done } });
                loadTasks(id, { force: true });
              } catch (err) {
                ts.msg = err.message;
                drawTasks(id, { force: true });
              }
            },
          }, el('span', { text: item.done ? '✓' : '' })),
          el('button', {
            class: 'pj-tasktext',
            type: 'button',
            onclick: () => { ts.sel = expanded ? null : item.id; drawTasks(id, { force: true }); },
          }, el('span', { text: item.text })),
          !item.done
            ? el('button', {
              class: 'pj-btn pj-go',
              type: 'button',
              text: 'Build',
              title: 'Start a branch job for this task',
              onclick: async () => {
                ts.msg = '';
                try {
                  const out = await api(`/api/projects/${encodeURIComponent(id)}/jobs`, {
                    method: 'POST',
                    body: { title: item.text, prompt: item.text, engine: 'auto' },
                  });
                  ts.msg = `Started branch job on ${out.job?.branch || 'neon/*'}. Check Chat for live progress.`;
                  refresh();
                  if (innerWidth < 1000) {
                    st.seg = 'chat';
                    saveState();
                    paintMobileChrome();
                  }
                } catch (err) {
                  ts.msg = err.message;
                }
                drawTasks(id, { force: true });
              },
            })
            : null),
        expanded
          ? el('div', { class: 'pj-taskacts' },
            !item.done ? el('button', { class: 'pj-btn', type: 'button', text: 'Edit', onclick: () => { ts.editId = item.id; ts.editText = item.text; ts.sel = null; ts.focus = 'edit'; drawTasks(id, { force: true }); } }) : null,
            el('button', {
              class: 'pj-btn danger',
              type: 'button',
              text: 'Remove',
              onclick: async () => {
                ts.seq += 1;
                try {
                  await api(`/api/projects/${encodeURIComponent(id)}/checklist/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                  ts.sel = null;
                  loadTasks(id, { force: true });
                } catch (err) {
                  ts.msg = err.message;
                  drawTasks(id, { force: true });
                }
              },
            }))
          : null);
    };

    const topParts = [
      ts.msg ? el('p', { class: 'pj-msg', role: 'status', text: ts.msg }) : null,
      el('h4', { text: openItems.length ? `Tasks · ${openItems.length}` : 'Tasks' }),
      !ts.loaded
        ? el('p', { class: 'pj-muted', text: 'Loading tasks…' })
        : (openItems.length
          ? el('ul', { class: 'pj-tasks' }, openItems.map(renderRow))
          : el('p', { class: 'pj-muted', text: 'No open tasks yet. Add one below.' })),
    ].filter(Boolean);

    topBox.replaceChildren(...topParts);

    if (doneItems.length) {
      bottomBox.hidden = false;
      bottomBox.replaceChildren(
        el('section', { class: 'pj-fold' },
          el('button', {
            class: 'pj-fold-head',
            type: 'button',
            'aria-expanded': String(ts.showDone),
            onclick: () => { ts.showDone = !ts.showDone; drawTasks(id, { force: true }); },
          },
          el('span', { class: 'pj-chev', text: ts.showDone ? '▾' : '▸' }),
          el('span', { text: `Done (${doneItems.length})` })),
          ts.showDone ? el('ul', { class: 'pj-tasks' }, [...doneItems].reverse().map(renderRow)) : null),
      );
    } else {
      bottomBox.hidden = true;
      bottomBox.replaceChildren();
    }

    if (sameBox) paneEl.scrollTop = prevScrollTop;

    if (ts.focus === 'edit') {
      ts.focus = null;
      const editEl = topBox.querySelector('input[data-focus="edit"]');
      if (editEl) {
        editEl.focus({ preventScroll: true });
        try { editEl.setSelectionRange(editEl.value.length, editEl.value.length); } catch {}
      }
    }
  }

  // =========================================================================
  // PANE: PREVIEW (Live dev URL + agent diagrams/mockups)
  // =========================================================================
  function drawPreview(p) {
    if (!paneEl || st.active !== p.id || activeRightPane() !== 'preview') return;
    const pv = previewState(p.id);
    const items = [];
    const mockupNames = new Set(pv.mockups);
    if (p.id === 'neon') mockupNames.add('ui-schemes.html');
    for (const m of mockupNames) {
      items.push({ kind: 'mockup', name: m, label: m === 'ui-schemes.html' ? 'Ambient UI' : m.replace(/\.html$/, '') });
    }
    if (p.previewUrl) items.push({ kind: 'url', url: p.previewUrl, label: 'Dev URL' });
    if (pv.diagram) items.push({ kind: 'diagram', label: pv.diagram.title ? `Outline: ${pv.diagram.title}` : 'Outline' });

    const saveUrl = async (val) => {
      const clean = String(val || '').trim();
      try {
        await api(`/api/projects/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: { previewUrl: clean } });
        p.previewUrl = clean;
        pv.editingUrl = false;
        if (clean) pv.sel = { kind: 'url' };
        drawPreview(p);
      } catch (err) {
        alert(err.message);
      }
    };

    if (!items.length || pv.editingUrl) {
      paneEl.classList.remove('frame');
      const inp = el('input', {
        type: 'url',
        class: 'n1p-pv-input',
        value: p.previewUrl || '',
        placeholder: 'http://localhost:5173',
        'aria-label': 'Project preview URL',
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); saveUrl(inp.value); } },
      });
      paneEl.replaceChildren(el('div', { class: 'n1p-pv-empty' },
        el('strong', { text: p.previewUrl ? 'Edit Preview URL' : 'Set a Preview URL' }),
        el('p', { text: `Configure the dev server URL for ${p.name} to preview it live here or open it in one tap.` }),
        el('div', { class: 'n1p-pv-form' },
          inp,
          el('button', { class: 'pj-btn primary', type: 'button', text: 'Save', onclick: () => saveUrl(inp.value) }),
          pv.editingUrl ? el('button', { class: 'pj-btn', type: 'button', text: 'Cancel', onclick: () => { pv.editingUrl = false; drawPreview(p); } }) : null)));
      return;
    }

    const samePick = (a, b) => Boolean(a && b && a.kind === b.kind && (a.kind !== 'mockup' || a.name === b.name));
    const sel = items.find((it) => samePick(it, pv.sel)) || items.find((it) => samePick(it, pv.show)) || items[0];

    const head = el('div', { class: 'n1p-pv-head' },
      items.length > 1
        ? items.map((it) => el('button', {
          class: 'pj-pv-pick',
          type: 'button',
          'aria-pressed': String(it === sel),
          text: it.label,
          onclick: () => { pv.sel = { kind: it.kind, ...(it.name ? { name: it.name } : {}) }; drawPreview(p); },
        }))
        : null,
      sel.kind === 'url' ? el('span', { class: 'n1p-pv-url', text: sel.url, title: sel.url }) : null,
      sel.kind === 'url' ? el('button', { class: 'pj-btn', type: 'button', text: 'Reload', onclick: () => { pv.iframeKey += 1; drawPreview(p); } }) : null,
      sel.kind === 'url' ? el('button', { class: 'pj-btn', type: 'button', text: 'Edit URL', onclick: () => { pv.editingUrl = true; drawPreview(p); } }) : null,
      (sel.kind === 'url' || sel.kind === 'mockup')
        ? el('a', {
          class: 'pj-btn',
          href: sel.kind === 'url' ? sel.url : `/mockups/${encodeURIComponent(sel.name)}`,
          target: '_blank',
          rel: 'noopener',
          text: 'Open ↗',
        })
        : null);

    let body;
    if (sel.kind === 'url') {
      const proxySrc = `/preview/${encodeURIComponent(p.id)}/${pv.iframeKey ? `?_pv=${pv.iframeKey}` : ''}`;
      body = el('iframe', {
        class: 'pj-pv-frame',
        src: proxySrc,
        'data-pv-key': String(pv.iframeKey),
        title: `${p.name} Preview`,
      });
    } else if (sel.kind === 'mockup') {
      body = el('iframe', {
        class: 'pj-pv-frame',
        src: `/mockups/${encodeURIComponent(sel.name)}`,
        title: `${p.name}: ${sel.label}`,
      });
    } else {
      body = el('div', { class: 'pj-pv-dia' });
      if (window.neonStage?.renderDiagram) window.neonStage.renderDiagram(body, pv.diagram, pv.zoom);
    }

    paneEl.classList.add('frame');
    paneEl.replaceChildren(head, body);
  }

  // =========================================================================
  // PANE: TERMINAL (Per-project persistent mobile-first terminal)
  // =========================================================================
  function drawTerminal(p) {
    if (!paneEl) return;
    paneEl.classList.add('frame');
    const targetSrc = `/term/${encodeURIComponent(p.id)}/`;
    const existing = paneEl.querySelector('iframe.n1p-term-frame');
    if (existing && existing.getAttribute('src') === targetSrc) return;
    // The first open starts the shell on the server, which can take a few seconds; the frame is blank until then.
    const starting = el('div', { class: 'n1p-term-starting', role: 'status', text: 'Starting the terminal…' });
    const frame = el('iframe', { class: 'n1p-term-frame', src: targetSrc, title: `${p.name} Terminal` });
    frame.addEventListener('load', () => starting.remove());
    paneEl.replaceChildren(starting, frame);
  }

  // ---- Main pane dispatcher
  function paintPane() {
    if (!paneEl) return;
    const p = byId(st.active);
    if (!p) {
      paneEl.classList.remove('frame');
      paneEl.replaceChildren();
      return;
    }
    const k = activeRightPane();
    if (k === 'plan') {
      drawPlan(p.id);
      loadPlan(p.id, { silent: planState(p.id).loaded });
    } else if (k === 'tasks') {
      drawTasks(p.id);
      loadTasks(p.id, { silent: taskState(p.id).loaded });
    } else if (k === 'preview') {
      drawPreview(p);
    } else if (k === 'terminal') {
      drawTerminal(p);
    }
  }

  // ---- Live SSE updates for plans & jobs
  function connectSse() {
    if (sseConnected) return;
    sseConnected = true;
    try {
      const es = new EventSource('/api/events');
      es.addEventListener('plan', (e) => {
        const data = JSON.parse(e.data || '{}');
        const pid = data.projectId;
        if (!pid) return;
        const ps = planState(pid);
        ps.plan = data.plan || null;
        ps.loaded = true;
        const proj = byId(pid);
        if (proj) proj.plan = ps.plan ? { status: ps.plan.status, title: ps.plan.title } : null;
        paintTabs();
        paintMobileChrome();
        paintPanebar();
        if (drawerOpen) paintDrawerList();
        if (visible && st.active === pid && activeRightPane() === 'plan' && !ps.editing) {
          drawPlan(pid);
        }
      });
      es.addEventListener('job', (e) => {
        const job = JSON.parse(e.data || '{}');
        if (!job.projectId) return;
        refresh();
      });
      es.addEventListener('ops_approval', () => { refresh(); });
    } catch {}
  }

  // Listen for live agent diagram/mockup previews from overlay.js
  document.addEventListener('neon:project-preview', (e) => {
    const { project, ev } = e.detail ?? {};
    if (!project || !ev) return;
    const pv = previewState(project);
    if (ev.type === 'diagram.set') {
      pv.diagram = ev.data;
      pv.show = { kind: 'diagram' };
      pv.sel = { kind: 'diagram' };
      pv.zoom = { scale: 1 };
    } else if (ev.type === 'workspace.open' && ev.data?.workspace === 'mockup') {
      const name = String(ev.data.link ?? '').replace(/^\/mockups\//, '');
      if (!pv.mockups.includes(name)) pv.mockups = [...pv.mockups, name];
      pv.show = { kind: 'mockup', name };
      pv.sel = { kind: 'mockup', name };
    } else {
      return;
    }
    if (!visible || st.active !== project) return;
    if (innerWidth >= 1000 && paneOf(project) !== 'preview') {
      st.pane[project] = 'preview';
      saveState();
      paintPanebar();
    }
    if (activeRightPane() === 'preview') paintPane();
  });

  function showPreview(id, pick) {
    const target = id || st.active;
    if (!target || !byId(target)) return;
    const pv = previewState(target);
    if (pick) pv.sel = pick;
    st.pane[target] = 'preview';
    if (innerWidth < 1000) st.seg = 'preview';
    saveState();
    if (st.active !== target) { select(target); return; }
    paintMobileChrome();
    paintPanebar();
    paintPane();
  }

  function showTerminal(id) {
    const target = id || st.active;
    if (!target) { location.hash = '#/coding'; return; }
    st.pane[target] = 'terminal';
    if (innerWidth < 1000) st.seg = 'terminal';
    saveState();
    if (!visible) { window.neonProjects.open(target); return; }
    if (st.active !== target) { select(target); return; }
    paintMobileChrome();
    paintPanebar();
    paintPane();
  }

  function showPlan(id) {
    const target = id || st.active;
    if (!target || !byId(target)) return;
    st.pane[target] = 'plan';
    if (innerWidth < 1000) st.seg = 'plan';
    saveState();
    if (!visible) { window.neonProjects.open(target); return; }
    if (st.active !== target) { select(target); return; }
    paintMobileChrome();
    paintPanebar();
    paintPane();
  }

  function build(viewEl) {
    injectStyles();
    view = viewEl;
    tabsEl = el('div', { class: 'pj-tabs', role: 'tablist', 'aria-label': 'Open projects' });
    mobChromeEl = el('div', { class: 'n1p-mob-chrome' });
    chatCol = el('div', { class: 'pj-chat' });
    panebar = el('div', { class: 'pj-panebar', role: 'group', 'aria-label': 'Project panes' });
    paneEl = el('div', { class: 'pj-pane' });
    panesEl = el('div', { class: 'pj-panes' }, panebar, paneEl);
    bodyEl = el('div', { class: 'pj-body', 'data-seg': currentMobileTab() }, chatCol, panesEl);
    root = el('div', { class: 'pj-root', style: 'display:contents' },
      tabsEl,
      mobChromeEl,
      el('div', { class: 'pj-empty', hidden: true },
        el('h3', { text: 'No projects open' }),
        el('p', { class: 'pj-muted', text: 'Tap + (or ☰ on mobile) to open a project.' })),
      bodyEl);
    view.replaceChildren(root);
    connectSse();
  }

  window.neonProjects = {
    show(viewEl, params) {
      if (!view) build(viewEl);
      visible = true;
      const want = params?.get?.('p');
      if (want) st.pendingOpen = want;
      refresh().then(() => {
        if (st.pendingOpen) {
          const id = st.pendingOpen;
          st.pendingOpen = null;
          select(id);
        } else {
          paintTabs();
          paintMobileChrome();
          paintPanebar();
          paintPane();
        }
      });
      if (st.active) window.neon?.dock(chatCol);
      clearInterval(timer);
      timer = setInterval(refresh, POLL_MS);
    },
    hide() {
      visible = false;
      closePicker();
      closeDrawer();
      clearInterval(timer);
      timer = setInterval(refresh, POLL_MS * 5);
    },
    open(id, { draft = null, send = false } = {}) {
      if (!id) return;
      st.pendingOpen = id;
      if (draft) st.pendingDraft = { id, text: String(draft), send: Boolean(send) };
      const wantHash = `#/projects?p=${encodeURIComponent(id)}`;
      if (visible) {
        if (location.hash !== wantHash) history.replaceState(null, '', wantHash);
        refresh().then(() => {
          if (st.pendingOpen) {
            const w = st.pendingOpen;
            st.pendingOpen = null;
            select(w);
          }
        });
      } else {
        location.hash = wantHash;
      }
    },
    showPreview,
    showTerminal,
    showPlan,
  };

  window.neonActiveProject = () => {
    const p = visible ? byId(st.active) : null;
    return p ? { id: p.id, name: p.name, home: p.home?.path || '' } : null;
  };

  // Re-sync only when crossing the 1000px mobile/desktop breakpoint (never on keyboard/viewport height resizes)
  let lastNarrow = innerWidth < 1000;
  addEventListener('resize', () => {
    if (!visible) return;
    const narrow = innerWidth < 1000;
    if (narrow === lastNarrow) return;
    lastNarrow = narrow;
    paintMobileChrome();
    paintPanebar();
    if (!isPaneTyping()) paintPane();
  });

  refresh();
  timer = setInterval(refresh, POLL_MS * 5);
})();
