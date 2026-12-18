/* Overhauled Neon 1.0 Settings drawer — 7 clean tabs:
 * Engines · Devices · Memory · MCPs · Tokens · Schedules · Soul & Home
 * Keeps window.neonSettings.register as a no-op so legacy settings-*.js scripts stay silent.
 */
(function () {
  const TABS = [
    { id: 'engines', label: 'Engines' },
    { id: 'devices', label: 'Devices' },
    { id: 'memory', label: 'Memory' },
    { id: 'mcps', label: 'MCPs' },
    { id: 'tokens', label: 'Tokens' },
    { id: 'schedules', label: 'Schedules' },
    { id: 'soul', label: 'Soul & Home' },
  ];

  let activeTab = 'engines';
  let memoryNote = ''; // what the last "Keep all" did, shown once
  let overlay = null;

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

  function injectStyle() {
    if (document.getElementById('neon1-settings-css')) return;
    const style = document.createElement('style');
    style.id = 'neon1-settings-css';
    style.textContent = `
      .n1s-backdrop{position:fixed;inset:0;z-index:120;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:10px}
      .n1s-backdrop[hidden]{display:none}
      .n1s-sheet{width:min(860px,100%);max-height:88dvh;background:var(--panel);color:var(--fg);border:1.5px solid transparent;border-radius:16px;background-image:linear-gradient(var(--panel),var(--panel)),linear-gradient(135deg,var(--g1,var(--accent)),var(--vi,var(--accent)) 55%,var(--g2,var(--accent)));background-origin:border-box;background-clip:padding-box,border-box;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.45)}
      .n1s-head{display:flex;align-items:center;gap:10px;padding:11px 15px;background:var(--panel2);border-bottom:1px solid var(--line);flex-shrink:0}
      .n1s-head h2{margin:0;font-size:1rem;font-weight:700}
      .n1s-tabs{display:flex;align-items:center;gap:6px;padding:8px 12px;min-height:46px;flex-shrink:0;border-bottom:1px solid var(--line);background:var(--panel2);overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch}
      .n1s-tabs::-webkit-scrollbar{display:none}
      .n1s-tab{flex:none;padding:6px 12px;line-height:1.2;border-radius:99px;border:1px solid transparent;background:transparent;color:var(--muted);cursor:pointer;font:600 .8rem var(--sans);white-space:nowrap}
      .n1s-tab.on{background:var(--accent-soft);color:var(--accent);border-color:var(--accent)}
      .n1s-body{flex:1;overflow-y:auto;padding:14px 16px;display:grid;gap:12px;align-content:start}
      .n1s-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:10px;background:var(--panel2);border:1px solid var(--line);flex-wrap:wrap}
      .n1s-form{display:grid;gap:8px;padding:10px 12px;border-radius:10px;background:var(--panel2);border:1px solid var(--line)}
      .n1s-form input,.n1s-form textarea,.n1s-form select{background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:6px 9px;font:inherit;font-size:.84rem;width:100%}
      .n1s-code{padding:10px 12px;border-radius:9px;background:var(--accent-soft);border:1px solid var(--accent);font:600 .8rem var(--mono);word-break:break-word}
      .n1s-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .n1s-h{margin:6px 0 0;font:600 .74rem var(--mono);color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
      .n1s-edot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;vertical-align:middle}
      .n1s-edot.claude{background:#facc15;box-shadow:0 0 6px rgba(250,204,21,.6)}
      .n1s-edot.agy{background:#f8fafc;box-shadow:0 0 6px rgba(248,250,252,.6)}
      .n1s-edot.codex{background:#60a5fa;box-shadow:0 0 6px rgba(96,165,250,.6)}
      .n1s-edot.opencode{background:#4ade80;box-shadow:0 0 6px rgba(74,222,128,.6)}
      .n1s-model-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px;width:100%}
      .n1s-model-row select,.n1s-model-row input{background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:5px 8px;font:500 .8rem var(--sans);min-height:34px}
      .n1s-model-row select{max-width:260px}
      .n1s-model-row input{width:170px;font-family:var(--mono);font-size:.78rem}
    `;
    document.head.appendChild(style);
  }

  function ensureModal() {
    if (overlay) return overlay;
    injectStyle();
    overlay = document.createElement('div');
    overlay.className = 'n1s-backdrop';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="n1s-sheet" role="dialog" aria-label="Neon 1.0 Settings">
        <div class="n1s-head">
          <h2>Settings</h2>
          <span class="chip ok">Neon 1.0</span>
          <span class="sp"></span>
          <button type="button" class="btn" id="n1s-close">Close</button>
        </div>
        <div class="n1s-tabs" id="n1s-tabs"></div>
        <div class="n1s-body" id="n1s-body"></div>
      </div>`;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#n1s-close').addEventListener('click', close);
    document.body.appendChild(overlay);
    return overlay;
  }

  function mapLegacyTab(tab) {
    if (!tab) return activeTab;
    const t = String(tab).toLowerCase();
    if (t.includes('mem')) return 'memory';
    if (t.includes('dev') || t.includes('phone') || t.includes('pc') || t.includes('maint')) return 'devices';
    if (t.includes('tok')) return 'tokens';
    if (t.includes('sch') || t.includes('watch')) return 'schedules';
    if (t.includes('soul') || t.includes('inst') || t.includes('home') || t.includes('layout')) return 'soul';
    if (t.includes('mcp') || t.includes('conn') || t.includes('addon')) return 'mcps';
    return 'engines';
  }

  async function renderTab(tabId) {
    activeTab = tabId;
    const tabsEl = overlay.querySelector('#n1s-tabs');
    const bodyEl = overlay.querySelector('#n1s-body');
    tabsEl.innerHTML = TABS.map((t) => `<button type="button" class="n1s-tab ${t.id === activeTab ? 'on' : ''}" data-t="${t.id}">${t.label}</button>`).join('');
    tabsEl.querySelectorAll('.n1s-tab').forEach((b) => { b.onclick = () => renderTab(b.dataset.t); });
    bodyEl.innerHTML = '<p class="sub">Loading…</p>';

    try {
      if (activeTab === 'engines') {
        const { engines, router, localModel, modelsByEngine = {} } = await api('/api/engines?models=1');
        const rmap = new Map((router || []).map((r) => [r.id, r]));
        const dotClass = (id) => (id === 'claude' ? 'claude' : id === 'agy' ? 'agy' : id === 'codex' ? 'codex' : id === 'opencode' ? 'opencode' : '');
        bodyEl.innerHTML = `
          <div class="n1s-actions">
            <button type="button" class="btn pri" id="n1s-scan">Scan Host CLIs</button>
            <span class="sub">Local model handles grunt/voice tasks first; Frontier handles deep work with quota failover.</span>
          </div>
          ${engines.map((e) => {
            const st = e.status || {};
            const rt = rmap.get(e.id) || {};
            const curModel = e.model || '';
            const opts = Array.isArray(modelsByEngine[e.id]) ? modelsByEngine[e.id] : [];
            const hasCurInOpts = !curModel || opts.some((o) => o.id === curModel);
            return `
              <div class="n1s-row">
                <div style="flex:1;min-width:220px">
                  <span class="n1s-edot ${dotClass(e.id)}"></span><strong>${esc(e.label)}</strong> <span class="sub">(${esc(e.id)} · ${esc(e.tier)})</span>
                  <div class="sub" style="font-family:var(--mono)">${esc(st.bin || e.bin)} ${st.version ? `· ${esc(st.version)}` : ''} · turns: ${rt.turnsUsed || 0}</div>
                  <div class="n1s-model-row">
                    <span class="sub">Default model:</span>
                    <select data-model-sel="${esc(e.id)}">
                      <option value="" ${!curModel ? 'selected' : ''}>CLI default</option>
                      ${opts.map((o) => `<option value="${esc(o.id)}" ${curModel === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
                      ${!hasCurInOpts ? `<option value="${esc(curModel)}" selected>${esc(curModel)}</option>` : ''}
                      <option value="__custom__">Custom…</option>
                    </select>
                    <input data-model-custom="${esc(e.id)}" placeholder="custom model id" value="${esc(curModel)}" style="display:none" />
                    <button type="button" class="btn" data-model-save="${esc(e.id)}" style="display:none">Set</button>
                    <span class="sub" data-model-msg="${esc(e.id)}"></span>
                  </div>
                </div>
                <div class="n1s-actions">
                  <span class="chip ${st.ready ? 'ok' : 'warn'}">${st.ready ? 'Ready' : 'Check'}</span>
                  <label class="sub" title="Runs this engine's CLI with its skip-permissions flag so tool calls are never held for a tap. Applies to the next run."><input type="checkbox" data-appr="${esc(e.id)}" ${e.autoApprove !== false ? 'checked' : ''} /> Approve for me</label>
                  <label class="sub"><input type="checkbox" data-eng="${esc(e.id)}" ${e.enabled !== false ? 'checked' : ''} /> Enabled</label>
                </div>
              </div>`;
          }).join('')}
          <div class="n1s-h">Local Model (OpenAI-compatible)</div>
          <form class="n1s-form" id="n1s-local-form">
            <input id="n1s-local-url" placeholder="Base URL (e.g. http://127.0.0.1:11434/v1)" value="${esc(localModel?.baseUrl || 'http://127.0.0.1:11434/v1')}" />
            <input id="n1s-local-model" placeholder="Model name" value="${esc(localModel?.model || 'default')}" />
            <div class="n1s-actions">
              <button type="submit" class="btn pri">Save Local</button>
              <button type="button" class="btn" id="n1s-local-test">Test Connection</button>
              <span class="sub" id="n1s-local-msg"></span>
            </div>
          </form>`;

        bodyEl.querySelector('#n1s-scan').onclick = async () => {
          await api('/api/engines/scan', { method: 'POST', body: { register: true } });
          renderTab('engines');
        };
        bodyEl.querySelectorAll('[data-eng]').forEach((cb) => {
          cb.onchange = async () => {
            await api(`/api/engines/${encodeURIComponent(cb.dataset.eng)}`, { method: 'PATCH', body: { enabled: cb.checked } });
          };
        });
        bodyEl.querySelectorAll('[data-appr]').forEach((cb) => {
          cb.onchange = async () => {
            try {
              await api(`/api/engines/${encodeURIComponent(cb.dataset.appr)}`, { method: 'PATCH', body: { autoApprove: cb.checked } });
            } catch {
              cb.checked = !cb.checked;
            }
          };
        });
        bodyEl.querySelectorAll('[data-model-sel]').forEach((sel) => {
          const id = sel.dataset.modelSel;
          const customInp = bodyEl.querySelector(`[data-model-custom="${id}"]`);
          const saveBtn = bodyEl.querySelector(`[data-model-save="${id}"]`);
          const msgEl = bodyEl.querySelector(`[data-model-msg="${id}"]`);
          const saveModel = async (val) => {
            msgEl.textContent = 'Saving…';
            await api(`/api/engines/${encodeURIComponent(id)}`, { method: 'PATCH', body: { model: val } });
            msgEl.textContent = val ? `Saved (${val})` : 'Saved (CLI default)';
            setTimeout(() => { if (msgEl.textContent.startsWith('Saved')) msgEl.textContent = ''; }, 2500);
          };
          sel.onchange = async () => {
            if (sel.value === '__custom__') {
              customInp.style.display = '';
              saveBtn.style.display = '';
              customInp.focus();
              return;
            }
            customInp.style.display = 'none';
            saveBtn.style.display = 'none';
            customInp.value = sel.value;
            await saveModel(sel.value);
          };
          saveBtn.onclick = async () => {
            await saveModel(customInp.value.trim());
            renderTab('engines');
          };
        });
        bodyEl.querySelector('#n1s-local-form').onsubmit = async (e) => {
          e.preventDefault();
          await api('/api/engines/local', {
            method: 'PUT',
            body: {
              baseUrl: bodyEl.querySelector('#n1s-local-url').value.trim(),
              model: bodyEl.querySelector('#n1s-local-model').value.trim(),
            },
          });
          bodyEl.querySelector('#n1s-local-msg').textContent = 'Saved.';
        };
        bodyEl.querySelector('#n1s-local-test').onclick = async () => {
          const msg = bodyEl.querySelector('#n1s-local-msg');
          msg.textContent = 'Testing…';
          const res = await api('/api/engines/local-test', { method: 'POST', body: {} });
          msg.textContent = res.ok ? `OK (${(res.models || []).join(', ')})` : `Error: ${res.error}`;
        };
      }

      if (activeTab === 'devices') {
        const [{ devices, neonVersion, maintenanceUrl }, phone, downloads] = await Promise.all([
          api('/api/devices'),
          api('/api/phone/status'),
          api('/api/downloads').catch(() => ({ phone: { available: false }, pc: { available: false } })),
        ]);
        const fmtSize = (b) => (b ? `${(b / (1024 * 1024)).toFixed(1)} MB` : '');
        const verChip = (v) => {
          if (!v) return '<span class="chip warn">version unknown</span>';
          if (!neonVersion || v === neonVersion) return `<span class="chip ok">v${esc(v)}</span>`;
          const age = String(v).localeCompare(neonVersion, undefined, { numeric: true }) < 0 ? 'older' : 'newer';
          return `<span class="chip warn">v${esc(v)} · ${age} than Neon</span>`;
        };
        bodyEl.innerHTML = `
          <div class="n1s-actions">
            <button type="button" class="btn pri" id="n1s-pair-pc">Pair Windows PC</button>
            <button type="button" class="btn" id="n1s-pair-phone">Pair Phone APK</button>
            <span class="chip ${phone.ok ? 'ok' : 'warn'}">Phone GW: ${phone.ok ? 'Connected' : 'Offline'}</span>
          </div>
          <div id="n1s-pair-out" class="n1s-code" hidden></div>
          ${neonVersion ? `<div class="sub">Neon is running <strong>v${esc(neonVersion)}</strong></div>` : ''}
          <div class="n1s-h">App Downloads</div>
          <div class="n1s-row">
            <div>
              <strong>Android App (neon-phone.apk)</strong>
              <div class="sub">${downloads.phone?.available ? `${fmtSize(downloads.phone.size)} · updated ${new Date(downloads.phone.builtAt).toLocaleDateString()}` : 'Not added to downloads/ yet'}</div>
            </div>
            ${downloads.phone?.available ? '<a class="btn pri" href="/downloads/neon-phone.apk" download>Download APK</a>' : '<span class="chip">Unavailable</span>'}
          </div>
          <div class="n1s-row">
            <div>
              <strong>Windows PC Installer (neon-pc-setup.exe)</strong>
              <div class="sub">${downloads.pc?.available ? `${fmtSize(downloads.pc.size)} · updated ${new Date(downloads.pc.builtAt).toLocaleDateString()}` : 'Not added to downloads/ yet'}</div>
            </div>
            ${downloads.pc?.available ? '<a class="btn pri" href="/downloads/neon-pc-setup.exe" download>Download EXE</a>' : '<span class="chip">Unavailable</span>'}
          </div>
          <div class="n1s-h">Paired Computers</div>
          ${devices.length ? devices.map((d) => `
            <div class="n1s-row">
              <div>
                <strong>${esc(d.id)}</strong> <span class="sub">(${esc(d.platform)})</span>
                <div class="sub" style="font-family:var(--mono)">${esc(d.hostname || '')}${d.presence?.app ? ` · ${esc(d.presence.app)}` : ''}</div>
              </div>
              <div class="n1s-actions">
                ${verChip(d.meta?.version)}
                <span class="chip ${d.online ? 'ok' : 'warn'}">${d.online ? 'Online' : 'Offline'}</span>
              </div>
            </div>`).join('') : '<p class="sub">No PC nodes paired yet. Click "Pair Windows PC" to get an 8-digit code for your Windows tray app.</p>'}
          <div class="n1s-h">Phones</div>
          ${phone.phones ? `
            ${phone.phones.map((p) => `
              <div class="n1s-row"><strong>${esc(p.name)}</strong>${verChip(p.version)}</div>`).join('') || '<p class="sub">No phone is connected right now, so its version is not known.</p>'}
            <div class="n1s-row"><strong>Phone gateway</strong>${verChip(phone.gatewayVersion)}</div>`
            : '<p class="sub">The phone gateway did not report any versions.</p>'}
          ${maintenanceUrl ? `
            <div class="n1s-h">Emergency Fallback</div>
            <div class="n1s-row">
              <div><strong>Maintenance Channel</strong><div class="sub">Independent fallback container</div></div>
              <a class="btn" href="${esc(maintenanceUrl)}" target="_blank" rel="noopener">Open ↗</a>
            </div>` : ''}`;

        const outBox = bodyEl.querySelector('#n1s-pair-out');
        bodyEl.querySelector('#n1s-pair-pc').onclick = async () => {
          const name = prompt('PC node name:', 'my-pc');
          if (!name) return;
          const res = await api('/api/devices/pair', { method: 'POST', body: { name, platform: 'windows' } });
          outBox.hidden = false;
          outBox.textContent = `PC Code for "${res.name}": ${res.code} (10m) — Server URL: ${location.origin}`;
        };
        bodyEl.querySelector('#n1s-pair-phone').onclick = async () => {
          try {
            const res = await api('/api/phone/pair', { method: 'POST', body: { name: 'my-phone' } });
            outBox.hidden = false;
            if (window.NeonApp && typeof window.NeonApp.pairGateway === 'function') {
              const urls = [res.url, ...(res.fallback_urls || [])].filter(Boolean);
              window.NeonApp.pairGateway(JSON.stringify({ urls, code: res.code, name: res.name || 'my-phone' }));
              outBox.textContent = `Sent pairing code ${res.code} directly to Neon APK…`;
            } else {
              outBox.textContent = `Phone Code: ${res.code} | Gateway: ${res.url || '11410'} (valid 5m)`;
            }
          } catch (err) {
            outBox.hidden = false;
            outBox.textContent = err.message;
          }
        };
      }

      if (activeTab === 'memory') {
        const health = await api('/api/memory/health');
        const pend = await api('/api/memory/pending').catch(() => ({ data: { items: [] } }));
        const items = pend.data?.items || pend.data?.pending || [];
        bodyEl.innerHTML = `
          <div class="n1s-row">
            <div><strong>memq (proposals)</strong><div class="sub">${esc(health.memq?.url)}</div></div>
            <span class="chip ${health.memq?.ok ? 'ok' : 'bad'}">${health.memq?.ok ? 'Connected' : 'Offline'}</span>
          </div>
          <div class="n1s-row">
            <div><strong>qmd (vault search)</strong><div class="sub">${esc(health.qmd?.url)}</div></div>
            <span class="chip ${health.qmd?.ok ? 'ok' : 'bad'}">${health.qmd?.ok ? 'Connected' : 'Offline'}</span>
          </div>
          <div class="n1s-h">Pending Proposals (${items.length})</div>
          ${items.length ? `<div class="n1s-actions"><button type="button" class="btn pri" id="n1s-mem-all">Keep all ${items.length}</button></div>` : ''}
          <p class="sub" id="n1s-mem-note" role="status">${esc(memoryNote)}</p>
          ${items.length ? items.map((p) => `
            <div class="n1s-row">
              <div><strong>${esc(p.title || p.id)}</strong><div class="sub">${esc([p.scope || '', [p.wing, p.room].filter(Boolean).join('/')].filter(Boolean).join(' · '))}</div></div>
              <div class="n1s-actions">
                <button type="button" class="btn pri" data-mok="${esc(p.id)}">Keep</button>
                <button type="button" class="btn" data-mno="${esc(p.id)}">Drop</button>
              </div>
            </div>`).join('') : '<p class="sub">No pending memory proposals.</p>'}`;

        memoryNote = '';
        const all = bodyEl.querySelector('#n1s-mem-all');
        if (all) {
          all.onclick = async () => {
            if (!confirm(`Keep all ${items.length} waiting notes? They go into memory without reading them one by one.`)) return;
            all.disabled = true;
            all.textContent = 'Keeping…';
            try {
              const { data } = await api('/api/memory/file-all', { method: 'POST' });
              const left = data.left || [];
              memoryNote = `Kept ${data.kept} note(s).${left.length ? ` ${left.length} could not be kept: ${left.slice(0, 3).map((x) => `${x.title} (${x.reason})`).join('; ')}` : ''}`;
            } catch (err) {
              memoryNote = `Keep all failed: ${err.message}`;
            }
            renderTab('memory');
          };
        }
        bodyEl.querySelectorAll('[data-mok]').forEach((b) => {
          b.onclick = async () => { await api('/api/memory/approve', { method: 'POST', body: { id: b.dataset.mok } }); renderTab('memory'); };
        });
        bodyEl.querySelectorAll('[data-mno]').forEach((b) => {
          b.onclick = async () => { await api('/api/memory/reject', { method: 'POST', body: { id: b.dataset.mno } }); renderTab('memory'); };
        });
      }

      if (activeTab === 'mcps') {
        const [{ servers }, { projects }] = await Promise.all([api('/api/mcps'), api('/api/projects')]);
        const optional = servers.filter((s) => !['memory_read', 'memory_write', 'neon_core'].includes(s.id));
        const activeProj = (typeof window.neonActiveProject === 'function' ? window.neonActiveProject()?.id : null) || projects[0]?.id || '';
        bodyEl.innerHTML = `
          <p class="sub">Tools load strictly by active page + per-project MCP checkboxes below.</p>
          <div class="n1s-h">Per-Project MCPs</div>
          <div class="n1s-form">
            <select id="n1s-mcp-proj">
              ${projects.map((p) => `<option value="${esc(p.id)}" ${p.id === activeProj ? 'selected' : ''}>${esc(p.name)} (${esc(p.path)})</option>`).join('')}
            </select>
            <div class="n1s-actions" id="n1s-pmcp-checks"></div>
          </div>
          <div class="n1s-h">Add HTTP MCP Server</div>
          <form class="n1s-form" id="n1s-mcp-form">
            <input id="n1s-mcp-id" placeholder="Short ID (e.g. railway)" required />
            <input id="n1s-mcp-url" placeholder="HTTP MCP URL (e.g. http://127.0.0.1:9000/mcp)" required />
            <input id="n1s-mcp-tok" placeholder="Optional token name from Tokens tab (e.g. railway)" />
            <div class="n1s-actions"><button type="submit" class="btn pri">Add MCP Server</button></div>
          </form>
          <div class="n1s-h">Registered MCP Servers</div>
          ${servers.map((s) => `
            <div class="n1s-row">
              <div><strong>${esc(s.label || s.id)}</strong> <span class="sub">(${esc(s.id)})</span><div class="sub" style="font-family:var(--mono)">${esc(s.url || s.path || s.command || '')}</div></div>
              <span class="chip ${s.hasToken ? 'ok' : ''}">${esc(s.transport)}${s.hasToken ? ' · auth' : ''}</span>
            </div>`).join('')}`;

        const sel = bodyEl.querySelector('#n1s-mcp-proj');
        const checksBox = bodyEl.querySelector('#n1s-pmcp-checks');
        const drawProjMcps = () => {
          const p = projects.find((x) => x.id === sel.value) || projects[0];
          if (!p) return;
          checksBox.innerHTML = optional.map((m) => `
            <label class="chip" style="cursor:pointer">
              <input type="checkbox" data-mid="${esc(m.id)}" ${(p.mcps || []).includes(m.id) ? 'checked' : ''} />
              ${esc(m.label || m.id)}
            </label>`).join('');
          checksBox.querySelectorAll('input').forEach((cb) => {
            cb.onchange = async () => {
              const chosen = [...checksBox.querySelectorAll('input:checked')].map((i) => i.dataset.mid);
              p.mcps = chosen;
              await api(`/api/projects/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: { mcps: chosen } });
            };
          });
        };
        sel.onchange = drawProjMcps;
        drawProjMcps();

        bodyEl.querySelector('#n1s-mcp-form').onsubmit = async (e) => {
          e.preventDefault();
          await api('/api/mcps', {
            method: 'POST',
            body: {
              id: bodyEl.querySelector('#n1s-mcp-id').value.trim(),
              url: bodyEl.querySelector('#n1s-mcp-url').value.trim(),
              tokenName: bodyEl.querySelector('#n1s-mcp-tok').value.trim() || undefined,
            },
          });
          renderTab('mcps');
        };
      }

      if (activeTab === 'tokens') {
        const { tokens } = await api('/api/tokens');
        bodyEl.innerHTML = `
          <p class="sub">Write-only token vault (stored <code>0600</code> in <code>v1/data/tokens/</code>). Values are never shown back in the UI; reference them by name in MCPs.</p>
          <form class="n1s-form" id="n1s-tok-form">
            <input id="n1s-tok-name" placeholder="Token name (e.g. blender-mcp, homeassistant, railway)" required />
            <input id="n1s-tok-val" type="password" autocomplete="new-password" placeholder="Paste secret token value (saved write-only)" required />
            <div class="n1s-actions"><button type="submit" class="btn pri">Save Token</button></div>
          </form>
          <div class="n1s-h">Stored Tokens (${tokens.length})</div>
          ${tokens.length ? tokens.map((t) => `
            <div class="n1s-row">
              <div><strong>${esc(t.name)}</strong><div class="sub">Updated ${new Date(t.updatedAt).toLocaleString()}</div></div>
              <div class="n1s-actions">
                <span class="chip ok">Saved</span>
                <button type="button" class="btn" data-tdel="${esc(t.name)}">Delete</button>
              </div>
            </div>`).join('') : '<p class="sub">No tokens saved yet.</p>'}`;

        bodyEl.querySelector('#n1s-tok-form').onsubmit = async (e) => {
          e.preventDefault();
          await api('/api/tokens', {
            method: 'POST',
            body: {
              name: bodyEl.querySelector('#n1s-tok-name').value.trim(),
              value: bodyEl.querySelector('#n1s-tok-val').value,
            },
          });
          renderTab('tokens');
        };
        bodyEl.querySelectorAll('[data-tdel]').forEach((b) => {
          b.onclick = async () => {
            if (!confirm(`Delete token "${b.dataset.tdel}"?`)) return;
            await api(`/api/tokens/${encodeURIComponent(b.dataset.tdel)}`, { method: 'DELETE' });
            renderTab('tokens');
          };
        });
      }

      if (activeTab === 'schedules') {
        const { schedules } = await api('/api/schedules');
        const stamp = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        bodyEl.innerHTML = `
          <p class="sub">Jobs and watches Neon runs by itself. A prompt you add here runs on your local model unless you pick another engine. A failure goes to your phone.</p>
          <form class="n1s-form" id="n1s-sch-form">
            <input id="n1s-sch-name" placeholder="Schedule name (e.g. Morning status check)" required />
            <textarea id="n1s-sch-prompt" rows="2" placeholder="Prompt to run on schedule…" required></textarea>
            <div class="n1s-actions">
              <label class="sub">Every <input id="n1s-sch-min" type="number" min="5" max="10080" value="360" style="width:90px" /> min</label>
              <select id="n1s-sch-eng" style="width:auto">
                <option value="opencode">Local (opencode)</option>
                <option value="auto">Auto</option>
                <option value="claude">Claude</option>
                <option value="agy">Antigravity</option>
              </select>
              <button type="submit" class="btn pri">Add Schedule</button>
            </div>
          </form>
          <div class="n1s-h">Schedules (${schedules.filter((s) => !s.retired).length})</div>
          ${schedules.length ? [...schedules].sort((a, b) => Boolean(a.retired) - Boolean(b.retired)).map((s) => `
            <div class="n1s-row">
              <div>
                <strong>${esc(s.name)}</strong> <span class="sub">· ${s.retired ? 'retired' : esc(s.when)}${s.paused && !s.retired ? ' · paused' : ''}${['prompt', 'ask'].includes(s.kind) ? ` · ${esc(s.engine)}` : ''}</span>
                ${s.retired ? `<div class="sub">${esc(s.retired)}</div>` : `
                  ${['prompt', 'ask'].includes(s.kind) ? `<div class="sub">${esc((s.prompt || s.target || '').slice(0, 120))}</div>` : ''}
                  ${s.lastRunAt || s.pendingRun ? `<div class="sub" style="font-family:var(--mono)">Last: ${esc(s.lastStatus)}${s.lastRunAt ? ` (${stamp(s.lastRunAt)})` : ''} ${esc(s.lastSnippet || '')}</div>` : ''}
                  ${s.nextRunAt && !['http', 'tcp', 'device'].includes(s.kind) ? `<div class="sub">Next: ${stamp(s.nextRunAt)}</div>` : ''}`}
              </div>
              <div class="n1s-actions">
                ${s.retired ? '' : `<button type="button" class="btn" data-srun="${esc(s.id)}">Run now</button>
                <button type="button" class="btn" data-spause="${esc(s.id)}" data-val="${s.paused ? '0' : '1'}">${s.paused ? 'Resume' : 'Pause'}</button>`}
                <button type="button" class="btn" data-sdel="${esc(s.id)}">Delete</button>
              </div>
            </div>`).join('') : '<p class="sub">No scheduled jobs yet.</p>'}`;

        bodyEl.querySelector('#n1s-sch-form').onsubmit = async (e) => {
          e.preventDefault();
          await api('/api/schedules', {
            method: 'POST',
            body: {
              name: bodyEl.querySelector('#n1s-sch-name').value.trim(),
              prompt: bodyEl.querySelector('#n1s-sch-prompt').value.trim(),
              everyMin: Number(bodyEl.querySelector('#n1s-sch-min').value) || 360,
              engine: bodyEl.querySelector('#n1s-sch-eng').value,
            },
          });
          renderTab('schedules');
        };
        bodyEl.querySelectorAll('[data-srun]').forEach((b) => {
          b.onclick = async () => { b.textContent = 'Running…'; await api(`/api/schedules/${encodeURIComponent(b.dataset.srun)}/run`, { method: 'POST', body: {} }); renderTab('schedules'); };
        });
        bodyEl.querySelectorAll('[data-spause]').forEach((b) => {
          b.onclick = async () => { await api(`/api/schedules/${encodeURIComponent(b.dataset.spause)}`, { method: 'PATCH', body: { paused: b.dataset.val === '1' } }); renderTab('schedules'); };
        });
        bodyEl.querySelectorAll('[data-sdel]').forEach((b) => {
          b.onclick = async () => { await api(`/api/schedules/${encodeURIComponent(b.dataset.sdel)}`, { method: 'DELETE' }); renderTab('schedules'); };
        });
      }

      if (activeTab === 'soul') {
        const { soul, layout } = await api('/api/soul');
        const places = layout?.places || {};
        const cardOpts = [
          ['lab', 'k-dev', 'Lab & Infrastructure'],
          ['need', 'k-need', 'Needs You'],
          ['run', 'k-run', 'Running'],
          ['today', 'k-up', 'Today (Todos / Events)'],
          ['done', 'k-done', 'Done (24h)'],
        ];
        bodyEl.innerHTML = `
          <div class="n1s-h">Neon Soul &amp; Global Instructions</div>
          <form class="n1s-form" id="n1s-soul-form">
            <textarea id="n1s-soul-text" rows="6">${esc(soul)}</textarea>
            <div class="n1s-actions">
              <button type="submit" class="btn pri">Save Soul</button>
              <span class="sub" id="n1s-soul-msg">Applies on next turn (no restart).</span>
            </div>
          </form>
          <div class="n1s-h">Home Cards Visibility</div>
          <div class="n1s-form" id="n1s-home-cards">
            <p class="sub">Uncheck any Home cards you don't look at to keep Home focused.</p>
            <div class="n1s-actions">
              ${cardOpts.map(([place, cid, label]) => `
                <label class="chip" style="cursor:pointer">
                  <input type="checkbox" data-hplace="${place}" data-hcid="${cid}" ${places[place] ? 'checked' : ''} />
                  ${label}
                </label>`).join('')}
            </div>
            <div class="n1s-actions">
              <button type="button" class="btn pri" id="n1s-save-home">Save Home Layout</button>
              <button type="button" class="btn" id="n1s-reset-home">Reset Default</button>
            </div>
          </div>`;

        bodyEl.querySelector('#n1s-soul-form').onsubmit = async (e) => {
          e.preventDefault();
          await api('/api/soul', { method: 'PUT', body: { soul: bodyEl.querySelector('#n1s-soul-text').value } });
          bodyEl.querySelector('#n1s-soul-msg').textContent = 'Saved!';
        };
        bodyEl.querySelector('#n1s-save-home').onclick = async () => {
          const nextPlaces = {};
          bodyEl.querySelectorAll('[data-hplace]').forEach((cb) => {
            nextPlaces[cb.dataset.hplace] = cb.checked ? cb.dataset.hcid : null;
          });
          await api('/home/layout', { method: 'PUT', body: { v: 2, places: nextPlaces } });
          location.reload();
        };
        bodyEl.querySelector('#n1s-reset-home').onclick = async () => {
          await api('/home/layout/reset', { method: 'POST', body: {} });
          location.reload();
        };
      }
    } catch (err) {
      bodyEl.innerHTML = `<p class="sub">Error: ${esc(err.message)}</p>`;
    }
  }

  function open(tab) {
    ensureModal();
    overlay.hidden = false;
    renderTab(mapLegacyTab(tab));
  }

  function close() {
    if (overlay) overlay.hidden = true;
  }

  window.neonSettings = { open, close, register() {} };

  function bindTrigger() {
    document.getElementById('settings-open')?.addEventListener('click', () => open());
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindTrigger);
  else bindTrigger();
})();
