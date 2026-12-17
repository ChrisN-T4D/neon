/* Neon 1.0 lightweight enhancements layered cleanly onto the shared Neon UI:
 * - Inline composer row ([📎] [textarea] [■] [↑]) on desktop, mobile web, and Android radial-dome layout
 * - Unified "Neon · Plan ▾" control pill & popover (combines Mode + Engine + /new + MCPs — zero top mode banner!)
 * - Compact collapsible action groups (.neon-act-group) between split assistant bubbles
 * - Inline "+ Job" launcher + Pinned Live Branch Job Banner (Cancel / Diff / Merge / Discard) inside Project Chat
 * - Real-time SSE updates via /api/events + per-engine color coding
 * - One-tap Approve / Deny banner for ops actions that wait on the owner (/api/ops/pending)
 */
(function () {
  function activeProject() {
    const p = typeof window.neonActiveProject === 'function' ? window.neonActiveProject() : null;
    return p && p.id ? p : null;
  }

  function activeScope() {
    if (typeof window.neonVisibleChatScope === 'function') return window.neonVisibleChatScope();
    const p = activeProject();
    if (p) return `proj-${p.id}`;
    if (location.hash.replace(/^#\/?/, '').split('?')[0] === 'money') return 'money';
    return window.neonActiveConversation?.() || 'main';
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      ...opts,
      body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function engineDotColor(val) {
    const v = String(val || '').toLowerCase();
    if (v.includes('claude')) return '#facc15';
    if (v.includes('agy') || v.includes('antigravity')) return '#f8fafc';
    if (v.includes('codex')) return '#60a5fa';
    if (v.includes('opencode') || v.includes('private') || v.includes('local')) return '#4ade80';
    return 'var(--accent, #6366f1)';
  }

  function injectStyle() {
    if (document.getElementById('n1-ctrl-css')) return;
    const s = document.createElement('style');
    s.id = 'n1-ctrl-css';
    s.textContent = `
      .plans-entry{display:none !important}

      /* Inline composer row: [📎] [auto-grow textarea] [■ stop] [↑ send] */
      .neon-input-row{display:flex;align-items:flex-end;gap:5px;padding:4px 5px;border:1px solid var(--line);border-radius:13px;background:var(--panel);transition:border-color .15s}
      .neon-input-row:focus-within{border-color:var(--accent)}
      .neon-input-row .neon-ta{flex:1 1 auto;min-width:0;border:0 !important;background:transparent !important;padding:6px 4px !important;min-height:34px !important;max-height:132px;line-height:1.38;outline:none !important;box-shadow:none !important}
      .neon-input-row .neon-attach{flex:0 0 34px !important;width:34px !important;min-width:34px !important;height:34px !important;min-height:34px !important;padding:0 !important;border:0 !important;border-radius:9px !important;background:transparent !important;color:var(--muted);font-size:1.05rem;display:grid;place-items:center}
      .neon-input-row .neon-attach:hover{background:var(--panel2) !important;color:var(--fg)}
      .neon-input-row .neon-send,.neon-input-row .neon-stop{flex:0 0 34px !important;width:34px !important;min-width:34px !important;height:34px !important;min-height:34px !important;padding:0 !important;border-radius:9px !important;font-size:1rem;font-weight:700;display:grid;place-items:center}
      .neon-input-row .neon-stop{background:color-mix(in srgb,var(--bad,#ef4444) 16%,var(--panel));border-color:color-mix(in srgb,var(--bad,#ef4444) 55%,var(--line));color:var(--bad,#ef4444)}
      .neon-input-row .neon-stop[hidden]{display:none !important}
      .neon-input-row .neon-delivery{flex:0 0 auto;height:34px !important;min-height:34px !important;min-width:0 !important;padding:0 8px !important;border-radius:9px !important;font-size:.78rem;font-weight:600;color:var(--muted)}
      .neon-input-row .neon-delivery[hidden]{display:none !important}

      /* Unified footer bar: [Neon · Plan ▾] ... [+ Job / /new] */
      .neon-btns .neon-pick{display:none !important}
      .n1-combo-btn{display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:5px 11px;border-radius:99px;border:1px solid color-mix(in srgb,var(--vi,var(--line)) 40%,var(--line));background:var(--panel2);color:var(--fg);font:600 .78rem var(--sans);cursor:pointer;white-space:nowrap;max-width:100%;overflow:hidden}
      .n1-combo-btn:hover{border-color:var(--accent)}
      .n1-combo-dot{width:8px;height:8px;border-radius:50%;flex:none}
      .n1-combo-lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .n1-combo-voice{display:inline-flex;align-items:center;color:var(--accent);flex:none}
      .n1-combo-chev{color:var(--muted);font-size:.7rem;flex:none}
      .n1-foot-act{min-height:34px;padding:5px 11px;border-radius:99px;font-size:.78rem;white-space:nowrap}
      .n1-foot-act[hidden]{display:none !important}

      /* Android radial dome: keep unified pill on left of dome and + Job / /new on right of dome,
         and keep .neon-form BELOW .phone-radial (z-index 44) so the dome is never weirdly covered when typing/scrolling */
      @media (max-width:720px){
        .radial-phone-ready.phone-shell-compact:is(.phone-chat-route,.phone-coding-route,.phone-projects-route) .neon-panel.docked .neon-form{z-index:35 !important}
        .radial-phone-ready.phone-shell-compact .phone-radial{z-index:44 !important}
        .radial-phone-ready.phone-shell-compact .neon-input-row .neon-ta{max-height:108px}
        .radial-phone-ready.phone-shell-compact:is(.phone-chat-route,.phone-coding-route,.phone-projects-route) .neon-panel.docked .neon-btns{align-items:center}
        .radial-phone-ready.phone-shell-compact:is(.phone-chat-route,.phone-coding-route,.phone-projects-route) .neon-panel.docked .neon-btns .n1-combo-btn{max-width:calc(50vw - 64px);min-height:38px;padding:5px 10px;font-size:.76rem}
        .radial-phone-ready.phone-shell-compact:is(.phone-chat-route,.phone-coding-route,.phone-projects-route) .neon-panel.docked .neon-btns .n1-foot-act{flex:0 0 auto !important;width:auto !important;min-width:0;max-width:calc(50vw - 64px);min-height:38px;padding:5px 11px;font-size:.76rem}
      }

      /* Unified Control Popover */
      .n1-pop-backdrop{position:fixed;inset:0;z-index:125;background:rgba(0,0,0,.28)}
      .n1-pop-backdrop[hidden]{display:none}
      .n1-pop{position:fixed;z-index:126;width:min(330px,calc(100vw - 20px));max-height:calc(100dvh - 24px);overflow-y:auto;background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:14px;box-shadow:0 14px 40px rgba(0,0,0,.42);padding:12px;display:flex;flex-direction:column;gap:11px}
      .n1-pop[hidden]{display:none}
      .n1-pop-sec{display:flex;flex-direction:column;gap:6px}
      .n1-pop-h{font:700 .68rem var(--mono);color:var(--muted);text-transform:uppercase;letter-spacing:.06em;display:flex;align-items:center;justify-content:space-between}
      .n1-seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:3px;border-radius:10px;background:var(--panel2);border:1px solid var(--line)}
      .n1-seg-voice{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:1fr}
      .n1-seg button{min-height:34px;border:0;border-radius:7px;background:transparent;color:var(--muted);font:600 .8rem var(--sans);cursor:pointer;padding:4px 8px}
      .n1-seg button.on{background:var(--accent-soft);color:var(--accent)}
      .n1-voice-speed-row{display:flex;align-items:center;gap:8px;font-size:.78rem;color:var(--muted)}
      .n1-voice-speed{flex:1;min-width:80px;accent-color:var(--accent)}
      .n1-voice-speed-v{font-family:var(--mono);font-size:.72rem;color:var(--muted);min-width:86px;text-align:right}
      .n1-eng-list{display:flex;flex-wrap:wrap;gap:5px}
      .n1-eng-opt{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:4px 10px;border-radius:99px;border:1px solid var(--line);background:var(--panel2);color:var(--fg);font:600 .78rem var(--sans);cursor:pointer}
      .n1-eng-opt.on{border-color:var(--accent);background:var(--accent-soft);color:var(--accent)}
      .n1-eng-opt:disabled{opacity:.45;cursor:not-allowed}
      .n1-pop-acts{display:flex;gap:6px;flex-wrap:wrap}
      .n1-pop-acts .btn{flex:1 1 auto;min-height:34px;font-size:.8rem;border-radius:9px}
      .n1-pop-mcps{display:flex;gap:4px;flex-wrap:wrap}
      .n1-pop-mcps .chip{font-size:.68rem;padding:2px 7px}

      /* Compact collapsible tool-action groups between split bubbles */
      .neon-act-group{margin:2px 0 2px 58px;max-width:calc(100% - 62px);border:1px solid var(--line);border-left:2.5px solid var(--agent,#f59e0b);border-radius:9px;background:color-mix(in srgb,var(--panel) 78%,var(--panel2));font:.75rem var(--mono);color:var(--muted)}
      .neon-act-group.ok{border-left-color:var(--ok,#22c55e)}
      .neon-act-group.bad{border-left-color:var(--bad,#ef4444)}
      .neon-act-group.live{border-left-color:var(--agent,#f59e0b)}
      .neon-act-group summary{list-style:none;display:flex;align-items:center;gap:6px;padding:5px 9px;cursor:pointer;user-select:none}
      .neon-act-group summary::-webkit-details-marker{display:none}
      .neon-act-group[open] .nag-chev{transform:rotate(90deg)}
      .nag-chev{display:inline-block;transition:transform .15s ease;font-size:.7rem;flex:none}
      .nag-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .nag-count{flex:none;padding:1px 6px;border-radius:99px;background:var(--panel2);font-size:.68rem}
      .nag-list{padding:4px 9px 7px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:3px}
      .nag-list .neon-act{padding:1px 0 1px 7px;font-size:.72rem}
      @media (max-width:640px){.neon-act-group{margin-left:0;max-width:100%}}

      /* Pinned Live Branch Job Banner & inline form */
      .n1-job-strip{display:flex;flex-direction:column;gap:5px;padding:7px 10px;background:linear-gradient(135deg,color-mix(in srgb,var(--h-up,var(--accent)) 18%,var(--panel)),var(--panel));border-bottom:1px solid color-mix(in srgb,var(--h-up,var(--accent)) 45%,var(--line));font-size:.76rem}
      .n1-job-strip.running{background:linear-gradient(135deg,color-mix(in srgb,var(--h-need,var(--agent)) 20%,var(--panel)),var(--panel));border-bottom-color:var(--h-need,var(--agent))}
      .n1-job-strip.failed{background:linear-gradient(135deg,color-mix(in srgb,var(--bad) 18%,var(--panel)),var(--panel));border-bottom-color:var(--bad)}
      .n1-job-strip[hidden]{display:none}
      .n1-job-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .n1-job-meta{font:600 .72rem var(--mono);color:var(--fg)}
      .n1-job-step{font-size:.76rem;color:var(--muted)}
      .n1-job-form{display:grid;gap:6px;padding:8px 10px;background:var(--panel2);border-bottom:1px solid var(--line)}
      .n1-job-form[hidden]{display:none}
      .n1-job-form input,.n1-job-form textarea,.n1-job-form select{background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:5px 8px;font:inherit;font-size:.82rem}
      .n1-modal{position:fixed;inset:0;z-index:130;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:12px}
      .n1-modal[hidden]{display:none}
      .n1-modal-card{width:min(900px,100%);max-height:86dvh;background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;padding:12px;gap:8px}
      .n1-diff{flex:1;overflow:auto;margin:0;padding:10px;background:var(--bg);border:1px solid var(--line);border-radius:8px;font:.76rem var(--mono);white-space:pre-wrap;word-break:break-word}

      /* Per-engine color coding: Yellow = Claude, White = Antigravity, Blue = Codex, Green = OpenCode */
      .neon-m:not(.me)[title^="Answered by Claude" i]{border-color:rgba(250,204,21,.55) !important;border-left:3.5px solid #facc15 !important;background:color-mix(in srgb,#facc15 8%,var(--panel)) !important}
      .neon-m:not(.me)[title^="Answered by Antigravity" i],.neon-m:not(.me)[title^="Answered by agy" i]{border-color:rgba(248,250,252,.55) !important;border-left:3.5px solid #f8fafc !important;background:color-mix(in srgb,#f8fafc 8%,var(--panel)) !important}
      .neon-m:not(.me)[title^="Answered by Codex" i]{border-color:rgba(96,165,250,.55) !important;border-left:3.5px solid #60a5fa !important;background:color-mix(in srgb,#60a5fa 9%,var(--panel)) !important}
      .neon-m:not(.me)[title^="Answered by OpenCode" i]{border-color:rgba(74,222,128,.55) !important;border-left:3.5px solid #4ade80 !important;background:color-mix(in srgb,#4ade80 8%,var(--panel)) !important}
      .chip[title^="Answered by Claude" i]{color:#fde047 !important;border-color:#facc15 !important;background:rgba(250,204,21,.13) !important}
      .chip[title^="Answered by Antigravity" i],.chip[title^="Answered by agy" i]{color:#ffffff !important;border-color:#f8fafc !important;background:rgba(248,250,252,.14) !important}
      .chip[title^="Answered by Codex" i]{color:#93c5fd !important;border-color:#60a5fa !important;background:rgba(96,165,250,.14) !important}
      .chip[title^="Answered by OpenCode" i]{color:#86efac !important;border-color:#4ade80 !important;background:rgba(74,222,128,.13) !important}
    `;
    document.head.appendChild(s);
  }

  let comboBtnEl = null;
  let jobFootBtnEl = null;
  let newFootBtnEl = null;
  let popBackdropEl = null;
  let popEl = null;
  let jobFormEl = null;
  let jobStripEl = null;
  let diffModalEl = null;
  let lastScope = null;
  let currentMode = 'plan_first';
  let currentMcps = [];
  let enginesCache = [];
  let voiceSubscribed = false;

  function formatVoiceSpeed(p) {
    return `${p.speed.toFixed(2).replace(/\.?0+$/, '')}× (${p.wpm} wpm)`;
  }

  function bindVoicePrefs() {
    if (voiceSubscribed) return;
    const vp = window.neonVoicePrefs;
    if (!vp || typeof vp.subscribe !== 'function') return;
    voiceSubscribed = true;
    vp.subscribe(() => {
      updateComboLabel();
      if (popEl && !popEl.hidden && document.activeElement?.id !== 'n1-pop-speed') {
        renderPopover();
      }
    });
  }

  function ensureDiffModal() {
    if (diffModalEl) return diffModalEl;
    diffModalEl = document.createElement('div');
    diffModalEl.className = 'n1-modal';
    diffModalEl.hidden = true;
    diffModalEl.innerHTML = `
      <div class="n1-modal-card">
        <div class="n1-job-row">
          <strong id="n1-diff-title">Branch Diff</strong>
          <button type="button" class="btn" id="n1-diff-close">Close</button>
        </div>
        <pre class="n1-diff" id="n1-diff-body"></pre>
      </div>`;
    diffModalEl.addEventListener('click', (e) => { if (e.target === diffModalEl) diffModalEl.hidden = true; });
    diffModalEl.querySelector('#n1-diff-close').onclick = () => { diffModalEl.hidden = true; };
    document.body.appendChild(diffModalEl);
    return diffModalEl;
  }

  function closePopover() {
    if (popBackdropEl) popBackdropEl.hidden = true;
    if (popEl) popEl.hidden = true;
    if (comboBtnEl) comboBtnEl.setAttribute('aria-expanded', 'false');
  }

  function ensurePopover() {
    if (popEl) return popEl;
    popBackdropEl = document.createElement('div');
    popBackdropEl.className = 'n1-pop-backdrop';
    popBackdropEl.hidden = true;
    popBackdropEl.onclick = closePopover;

    popEl = document.createElement('div');
    popEl.className = 'n1-pop';
    popEl.setAttribute('role', 'dialog');
    popEl.setAttribute('aria-label', 'Chat mode and engine controls');
    popEl.hidden = true;

    document.body.appendChild(popBackdropEl);
    document.body.appendChild(popEl);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popEl && !popEl.hidden) closePopover();
    });
    return popEl;
  }

  function updateComboLabel() {
    if (!comboBtnEl) return;
    const pickSel = document.querySelector('.neon-pick');
    const opt = pickSel?.selectedOptions?.[0];
    const engineLabel = (opt?.textContent || 'Neon').replace(/^Neon · Private$/i, 'Private');
    const modeShort = currentMode === 'direct_action' ? 'Direct' : 'Plan';
    const dotColor = engineDotColor(pickSel?.value || engineLabel);
    const voiceOn = !!window.neonVoicePrefs?.shouldSpeak();
    const voiceGlyph = voiceOn
      ? '<span class="n1-combo-voice" aria-label="Voice on" title="Read aloud active"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></span>'
      : '';

    comboBtnEl.innerHTML = `
      <span class="n1-combo-dot" style="background:${dotColor}"></span>
      <span class="n1-combo-lbl">${esc(engineLabel)} · ${esc(modeShort)}</span>
      ${voiceGlyph}
      <span class="n1-combo-chev" aria-hidden="true">▾</span>`;
    comboBtnEl.title = `${engineLabel} · ${currentMode === 'direct_action' ? 'Direct Action' : 'Plan First'}${voiceOn ? ' · Voice On' : ''} (tap to switch)`;
  }

  function renderPopover() {
    ensurePopover();
    bindVoicePrefs();
    const pickSel = document.querySelector('.neon-pick');
    const options = pickSel ? [...pickSel.querySelectorAll('option')] : [];
    const curVal = pickSel?.value || 'auto';
    const proj = activeProject();
    const vp = window.neonVoicePrefs;
    const vpState = vp ? vp.get() : null;
    const voiceLabels = { off: 'Off', headphones: 'Headphones', always: 'Always' };
    const voiceStatus = !vpState
      ? ''
      : vpState.mode === 'always'
        ? 'Reads replies aloud'
        : vpState.mode === 'headphones'
          ? (vpState.outputRoute === 'headphones' ? 'Headphones connected' : 'Waiting for headphones')
          : 'Off';
    const voiceSection = vpState ? `
      <div class="n1-pop-sec">
        <div class="n1-pop-h"><span>Voice</span><span>${esc(voiceStatus)}</span></div>
        <div class="n1-seg n1-seg-voice">
          ${vpState.availableModes.map((m) => `
            <button type="button" data-n1voice="${esc(m)}" class="${vpState.mode === m ? 'on' : ''}">${esc(voiceLabels[m] || m)}</button>`).join('')}
        </div>
        <label class="n1-voice-speed-row">
          <span>Speed</span>
          <input type="range" class="n1-voice-speed" id="n1-pop-speed" min="0.75" max="1.5" step="0.05" value="${esc(vpState.speed)}" aria-label="Reading and voice speed" />
          <span class="n1-voice-speed-v" id="n1-pop-speed-v">${esc(formatVoiceSpeed(vpState))}</span>
        </label>
      </div>` : '';

    popEl.innerHTML = `
      <div class="n1-pop-sec">
        <div class="n1-pop-h"><span>Mode</span><span>${currentMode === 'direct_action' ? 'Acts directly' : 'Plans first'}</span></div>
        <div class="n1-seg">
          <button type="button" data-n1mode="plan_first" class="${currentMode === 'plan_first' ? 'on' : ''}">Plan First</button>
          <button type="button" data-n1mode="direct_action" class="${currentMode === 'direct_action' ? 'on' : ''}">Direct Action</button>
        </div>
      </div>
      <div class="n1-pop-sec">
        <div class="n1-pop-h"><span>Engine</span></div>
        <div class="n1-eng-list">
          ${options.map((o) => `
            <button type="button" class="n1-eng-opt ${o.value === curVal ? 'on' : ''}" data-n1eng="${esc(o.value)}" ${o.disabled ? 'disabled' : ''}>
              <span class="n1-combo-dot" style="background:${engineDotColor(o.value || o.textContent)}"></span>
              <span>${esc(o.textContent)}</span>
            </button>`).join('')}
        </div>
      </div>
      ${voiceSection}
      <div class="n1-pop-sec">
        <div class="n1-pop-h"><span>Session & Tools</span>${currentMcps.length ? `<span>${currentMcps.length} MCP${currentMcps.length === 1 ? '' : 's'}</span>` : ''}</div>
        <div class="n1-pop-acts">
          <button type="button" class="btn" id="n1-pop-new">/new segment</button>
          <button type="button" class="btn" id="n1-pop-mcps">MCPs</button>
          ${proj ? '<button type="button" class="btn pri" id="n1-pop-job">+ Job</button>' : ''}
        </div>
        ${currentMcps.length ? `<div class="n1-pop-mcps">${currentMcps.map((m) => `<span class="chip">${esc(m)}</span>`).join('')}</div>` : ''}
      </div>`;

    popEl.querySelectorAll('[data-n1mode]').forEach((b) => {
      b.onclick = async () => {
        const nextMode = b.dataset.n1mode;
        currentMode = nextMode;
        updateComboLabel();
        renderPopover();
        try {
          await api(`/api/sessions/${encodeURIComponent(activeScope())}/prefs`, { method: 'POST', body: { mode: nextMode } });
        } catch {}
      };
    });

    popEl.querySelectorAll('[data-n1eng]').forEach((b) => {
      b.onclick = () => {
        if (!pickSel) return;
        pickSel.value = b.dataset.n1eng;
        pickSel.dispatchEvent(new Event('change', { bubbles: true }));
        updateComboLabel();
        renderPopover();
      };
    });

    if (vp) {
      popEl.querySelectorAll('[data-n1voice]').forEach((b) => {
        b.onclick = () => {
          vp.setMode(b.dataset.n1voice);
          updateComboLabel();
          renderPopover();
        };
      });
      const speedInp = popEl.querySelector('#n1-pop-speed');
      const speedLbl = popEl.querySelector('#n1-pop-speed-v');
      if (speedInp) {
        speedInp.oninput = () => {
          const next = vp.setSpeed(Number(speedInp.value));
          if (speedLbl) speedLbl.textContent = formatVoiceSpeed(next);
        };
      }
    }

    popEl.querySelector('#n1-pop-new').onclick = async () => {
      closePopover();
      try {
        await api(`/api/sessions/${encodeURIComponent(activeScope())}/new`, { method: 'POST', body: {} });
        syncBar();
      } catch (err) {
        alert(err.message);
      }
    };

    popEl.querySelector('#n1-pop-mcps').onclick = () => {
      closePopover();
      window.neonSettings?.open('mcps');
    };

    const popJob = popEl.querySelector('#n1-pop-job');
    if (popJob) {
      popJob.onclick = () => {
        closePopover();
        toggleJobForm();
      };
    }
  }

  function openPopover() {
    if (!comboBtnEl) return;
    ensurePopover();
    if (!popEl.hidden) {
      closePopover();
      return;
    }
    renderPopover();
    popBackdropEl.hidden = false;
    popEl.hidden = false;
    comboBtnEl.setAttribute('aria-expanded', 'true');

    const r = comboBtnEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const left = Math.max(10, Math.min(r.left, window.innerWidth - popRect.width - 10));
    const top = Math.max(10, r.top - popRect.height - 8);
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
  }

  function toggleJobForm() {
    if (!jobFormEl) return;
    jobFormEl.hidden = !jobFormEl.hidden;
    if (!jobFormEl.hidden) loadEnginesForJobForm();
  }

  async function loadEnginesForJobForm() {
    if (!jobFormEl) return;
    try {
      const { engines } = await api('/api/engines');
      enginesCache = engines || [];
      const sel = jobFormEl.querySelector('#n1-job-engine');
      if (!sel) return;
      sel.innerHTML = [
        '<option value="auto">Auto (Local-First)</option>',
        ...enginesCache.filter((e) => e.enabled !== false).map((e) => `<option value="${esc(e.id)}">${esc(e.label)}</option>`),
      ].join('');
    } catch {}
  }

  async function refreshJobStrip() {
    if (!jobStripEl) return;
    const proj = activeProject();
    if (!proj) {
      jobStripEl.hidden = true;
      return;
    }
    try {
      const { jobs } = await api(`/api/projects/${encodeURIComponent(proj.id)}/jobs`);
      const target = (jobs || []).find((j) => j.status === 'running')
        || (jobs || []).find((j) => j.status === 'completed' || j.status === 'failed');

      if (!target) {
        jobStripEl.hidden = true;
        return;
      }

      jobStripEl.hidden = false;
      jobStripEl.className = `n1-job-strip ${target.status === 'running' ? 'running' : target.status === 'failed' ? 'failed' : ''}`;
      const toolsCount = Array.isArray(target.toolsUsed) ? target.toolsUsed.length : 0;
      const canReview = target.status === 'completed' || target.status === 'failed';

      jobStripEl.innerHTML = `
        <div class="n1-job-row">
          <span class="n1-job-meta">[${esc(target.status.toUpperCase())}] ${esc(target.engineId)} · ${esc(target.branch)}</span>
          <div style="display:flex;gap:5px;flex-wrap:wrap">
            ${target.status === 'running' ? `<button type="button" class="btn" data-n1j="cancel">Cancel</button>` : ''}
            ${canReview ? `<button type="button" class="btn" data-n1j="diff">Diff</button>` : ''}
            ${canReview ? `<button type="button" class="btn pri" data-n1j="merge">Merge → ${esc(target.baseBranch)}</button>` : ''}
            ${canReview && !target.inPlace ? `<button type="button" class="btn" data-n1j="discard">Discard</button>` : ''}
          </div>
        </div>
        <div class="n1-job-step">${esc(target.title)} — ${esc(target.currentStep || '')}${toolsCount ? ` (${toolsCount} tool${toolsCount === 1 ? '' : 's'})` : ''}</div>`;

      jobStripEl.querySelectorAll('[data-n1j]').forEach((btn) => {
        btn.onclick = async () => {
          const act = btn.dataset.n1j;
          const base = `/api/projects/${encodeURIComponent(proj.id)}/jobs/${encodeURIComponent(target.id)}`;
          try {
            if (act === 'cancel') {
              await api(`${base}/cancel`, { method: 'POST', body: {} });
              refreshJobStrip();
            } else if (act === 'diff') {
              const d = await api(`${base}/diff`);
              const m = ensureDiffModal();
              m.querySelector('#n1-diff-title').textContent = `Diff: ${d.branch} vs ${d.baseBranch}`;
              m.querySelector('#n1-diff-body').textContent = ((d.status || []).join('\n') + '\n\n' + (d.diff || '')).trim() || '(no changes)';
              m.hidden = false;
            } else if (act === 'merge') {
              if (!confirm(`Commit & merge ${target.branch} into ${target.baseBranch}?`)) return;
              await api(`${base}/merge`, { method: 'POST', body: {} });
              refreshJobStrip();
            } else if (act === 'discard') {
              if (!confirm(`Discard branch ${target.branch} and revert changes?`)) return;
              await api(`${base}/discard`, { method: 'POST', body: {} });
              refreshJobStrip();
            }
          } catch (err) {
            alert(err.message);
          }
        };
      });
    } catch {
      jobStripEl.hidden = true;
    }
  }

  async function syncBar() {
    const scope = activeScope();
    const proj = activeProject();
    lastScope = scope;

    if (jobFootBtnEl) jobFootBtnEl.hidden = !proj;
    if (newFootBtnEl) newFootBtnEl.hidden = Boolean(proj);
    if (!proj && jobFormEl) jobFormEl.hidden = true;

    try {
      const data = await api(`/api/sessions/${encodeURIComponent(scope)}`);
      if (data.state?.mode) currentMode = data.state.mode;
      currentMcps = Array.isArray(data.mcps) ? data.mcps : [];
    } catch {}

    updateComboLabel();
    if (popEl && !popEl.hidden) renderPopover();
    refreshJobStrip();
  }

  function attachChatControls() {
    const logEl = document.querySelector('.neon-log');
    const chatPanel = logEl?.parentElement;
    const btnsBar = document.querySelector('.neon-btns');
    if (!chatPanel || !btnsBar) return;
    injectStyle();

    if (!chatPanel.querySelector('.n1-job-form')) {
      jobFormEl = document.createElement('form');
      jobFormEl.className = 'n1-job-form';
      jobFormEl.hidden = true;
      jobFormEl.innerHTML = `
        <input id="n1-job-title" placeholder="Short job title (runs on neon/<slug> inside canonical repo)" required />
        <textarea id="n1-job-prompt" rows="2" placeholder="Approved build task for async CLI run…" required></textarea>
        <div class="n1-job-row">
          <select id="n1-job-engine"><option value="auto">Auto (Local-First)</option></select>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:.76rem;color:var(--muted)">
            <input type="checkbox" id="n1-job-inplace" /> Current branch
          </label>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn" id="n1-job-close">Cancel</button>
            <button type="submit" class="btn pri">Run Branch Job</button>
          </div>
        </div>`;

      jobStripEl = document.createElement('div');
      jobStripEl.className = 'n1-job-strip';
      jobStripEl.hidden = true;

      chatPanel.insertBefore(jobFormEl, logEl);
      chatPanel.insertBefore(jobStripEl, logEl);

      jobFormEl.querySelector('#n1-job-close').onclick = () => { jobFormEl.hidden = true; };
      jobFormEl.onsubmit = async (e) => {
        e.preventDefault();
        const proj = activeProject();
        if (!proj) return;
        try {
          await api(`/api/projects/${encodeURIComponent(proj.id)}/jobs`, {
            method: 'POST',
            body: {
              title: jobFormEl.querySelector('#n1-job-title').value.trim(),
              prompt: jobFormEl.querySelector('#n1-job-prompt').value.trim(),
              engine: jobFormEl.querySelector('#n1-job-engine').value,
              inPlace: jobFormEl.querySelector('#n1-job-inplace').checked,
            },
          });
          jobFormEl.querySelector('#n1-job-title').value = '';
          jobFormEl.querySelector('#n1-job-prompt').value = '';
          jobFormEl.hidden = true;
          refreshJobStrip();
        } catch (err) {
          alert(err.message);
        }
      };
    }

    if (!btnsBar.querySelector('#n1-combo-btn')) {
      comboBtnEl = document.createElement('button');
      comboBtnEl.type = 'button';
      comboBtnEl.id = 'n1-combo-btn';
      comboBtnEl.className = 'n1-combo-btn';
      comboBtnEl.setAttribute('aria-haspopup', 'dialog');
      comboBtnEl.setAttribute('aria-expanded', 'false');
      comboBtnEl.onclick = openPopover;

      jobFootBtnEl = document.createElement('button');
      jobFootBtnEl.type = 'button';
      jobFootBtnEl.id = 'n1-foot-job';
      jobFootBtnEl.className = 'btn pri n1-foot-act';
      jobFootBtnEl.textContent = '+ Job';
      jobFootBtnEl.hidden = true;
      jobFootBtnEl.onclick = toggleJobForm;

      newFootBtnEl = document.createElement('button');
      newFootBtnEl.type = 'button';
      newFootBtnEl.id = 'n1-foot-new';
      newFootBtnEl.className = 'btn n1-foot-act';
      newFootBtnEl.textContent = '/new';
      newFootBtnEl.title = 'Start a fresh segment (keeps rolling brief)';
      newFootBtnEl.onclick = async () => {
        try {
          await api(`/api/sessions/${encodeURIComponent(activeScope())}/new`, { method: 'POST', body: {} });
          syncBar();
        } catch (err) {
          alert(err.message);
        }
      };

      const pickSel = btnsBar.querySelector('.neon-pick');
      if (pickSel) btnsBar.insertBefore(comboBtnEl, pickSel);
      else btnsBar.prepend(comboBtnEl);
      btnsBar.appendChild(jobFootBtnEl);
      btnsBar.appendChild(newFootBtnEl);

      bindVoicePrefs();
      syncBar();
    }
  }

  function connectJobEvents() {
    try {
      const es = new EventSource('/api/events');
      es.addEventListener('job', (e) => {
        const job = JSON.parse(e.data);
        const proj = activeProject();
        if (proj && job.projectId === proj.id) refreshJobStrip();
      });
    } catch {}
  }

  // One-tap Approve / Deny for ops actions that change something (deploy, push, live-database commands).
  // The session is waiting on this; it sees the answer on its next call. Values and tokens are never shown here.
  function connectOpsApprovals() {
    const items = new Map();
    let box = null;
    function render() {
      if (!items.size) { if (box) { box.remove(); box = null; } return; }
      if (!box) {
        box = document.createElement('div');
        box.id = 'neon-ops-approvals';
        box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483000;display:flex;flex-direction:column;gap:8px;max-width:560px;margin:0 auto;font:14px system-ui,sans-serif';
        document.body.appendChild(box);
      }
      box.innerHTML = [...items.values()].map((it) => `
        <div data-id="${esc(it.id)}" style="background:#1e1e2a;color:#f1f1f5;border:2px solid #6366f1;border-radius:12px;padding:12px;box-shadow:0 6px 24px rgba(0,0,0,.45)">
          <div style="font-weight:600;margin-bottom:4px">A session is waiting for your OK${it.project ? ` · ${esc(it.project)}` : ''}</div>
          <div style="word-break:break-word;margin-bottom:${it.note ? 4 : 10}px">${esc(it.summary)}</div>
          ${it.note ? `<div style="opacity:.75;font-size:12.5px;margin-bottom:10px">${esc(it.note)}</div>` : ''}
          <div style="display:flex;gap:8px">
            <button data-act="approve" style="flex:1;padding:10px;border:0;border-radius:8px;background:var(--accent,#6366f1);color:#fff;font-weight:600;cursor:pointer">Approve</button>
            <button data-act="deny" style="flex:1;padding:10px;border:1px solid var(--border,#555);border-radius:8px;background:transparent;color:inherit;cursor:pointer">Deny</button>
          </div>
        </div>`).join('');
    }
    // The speaking voice turns calm while something here waits for a tap.
    window.neonApprovals = { waiting: (project) => [...items.values()].some((it) => (it.project || null) === (project || null)) };
    function take(it) {
      if (it.status === 'pending') items.set(it.id, it); else items.delete(it.id);
      render();
    }
    document.addEventListener('click', async (e) => {
      const btn = e.target.closest && e.target.closest('#neon-ops-approvals button[data-act]');
      if (!btn) return;
      const id = btn.closest('[data-id]').dataset.id;
      btn.disabled = true;
      try { await api(`/api/ops/${encodeURIComponent(id)}/${btn.dataset.act}`, { method: 'POST' }); } catch {}
      items.delete(id); render();
    });
    // A phone that slept or dropped its connection misses the live event, so also ask again every few seconds.
    function check() {
      api('/api/ops/pending').then((d) => {
        const pending = d.pending || [];
        if (pending.length === items.size && pending.every((it) => items.has(it.id))) return; // no redraw under a finger
        items.clear();
        pending.forEach((it) => items.set(it.id, it));
        render();
      }).catch(() => {});
    }
    check();
    setInterval(() => { if (!document.hidden) check(); }, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    try {
      const es = new EventSource('/api/events');
      es.addEventListener('ops_approval', (e) => { try { take(JSON.parse(e.data)); } catch {} });
    } catch {}
  }

  const obs = new MutationObserver(() => {
    attachChatControls();
    const cur = activeScope();
    if (comboBtnEl && cur !== lastScope) syncBar();
  });

  function start() {
    attachChatControls();
    connectJobEvents();
    connectOpsApprovals();
    obs.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', () => setTimeout(() => { closePopover(); syncBar(); }, 150));
    window.addEventListener('neon:project-changed', () => { closePopover(); syncBar(); });
    window.addEventListener('neon:conversation-changed', () => { closePopover(); syncBar(); });
    window.addEventListener('neon:pick-updated', () => {
      updateComboLabel();
      if (popEl && !popEl.hidden) renderPopover();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
