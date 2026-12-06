// Routes: settings. Returns NEXT when the request is not one of these, so the next group is tried.
import { ENGINES, ENGINE_LABEL, RUNNER_OF, LOCAL_MODEL, effectiveView, engineStatus } from '../../engines/engine-roles.mjs';
import { explainPath } from '../../policy/policy.mjs';
import { ncSafePaths, markNcSafe, unmarkNcSafe, ncStudentFolders, setNcPrivate } from '../../gateway/nextcloud-policy.mjs';
import { NEXT } from './next.mjs';
import { KEY as ACCOUNT_KEY } from '../../email/accounts.mjs';
import { ADDONS, config } from '../../config/index.mjs';

export async function settingsRoutes({ tokens, gateway, engineRoles, gatewayRules, persona, autoReview, tokenVault, store, chatMgr, engineControl, addonControl, apkStore, pcInstallerStore, moneyMattersSignin, googleSignin, emailAccounts, audit, nodes, json, body }, { req, res, url, parts, who }) {
      if (parts[0] === 'downloads' && parts.length === 2 && req.method === 'GET') { // installer files, for the signed-in person only
        const file = parts[1], download = file === 'neon-phone.apk' ? apkStore : file === 'neon-pc-setup.exe' ? pcInstallerStore : null;
        if (!download) return json(res, 404, { error: 'not found' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'downloads are for the signed-in user only' });
        const f = download.open(); if (!f) return json(res, 404, { error: 'the installer file has not been added to this install yet' });
        res.writeHead(200, { 'content-type': file.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream', 'content-length': f.size, 'content-disposition': `attachment; filename="${file}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        await new Promise((resolve) => { f.stream.on('error', () => { res.destroy(); resolve(); }); f.stream.on('end', resolve); res.on('close', () => { f.stream.destroy(); resolve(); }); f.stream.pipe(res); });
        return undefined;
      }
      if (parts[0] === 'settings' && parts[1] === 'addons') {
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        if (!parts[2] && req.method === 'GET') {
          if (addonControl) { try { return json(res, 200, await addonControl.list()); } catch (e) { return json(res, 500, { error: String(e.message || e).slice(0, 300) }); } }
          return json(res, 200, { addons: Object.entries(ADDONS).map(([id, a]) => ({ id, label: a.label, description: a.note, enabled: !!config.addons?.[id], requires: a.requires ?? [] })) });
        }
        // Neon's sign-in to Money Matters, by click: GET status; POST starts it (returns the link to open); DELETE signs Neon out. The browser comes back through
        // /oauth/callback/moneymatter (pages.mjs), which finishes it. Signing in or out restarts Neon, which loads or drops the Money Matters tools only at start.
        if (parts[2] === 'moneyMatters' && parts[3] === 'signin' && !parts[4]) {
          if (!moneyMattersSignin) return json(res, 404, { error: 'the Money Matters sign-in is not available here' });
          try {
            if (req.method === 'GET') return json(res, 200, moneyMattersSignin.status());
            if (req.method === 'POST') {
              const origin = config.publicUrl ? new URL(config.publicUrl).origin : `${String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim()}://${String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim()}`;
              const r = await moneyMattersSignin.begin({ origin });
              audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'addons', op: 'moneymatters-signin-start', summary: 'moneyMatters' });
              return json(res, 200, { url: r.url });
            }
            if (req.method === 'DELETE') {
              const had = moneyMattersSignin.signOut();
              audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'addons', op: 'moneymatters-signout', summary: 'moneyMatters' });
              return json(res, 200, { ok: true, wasSignedIn: had, restart: had && addonControl ? await addonControl.restart() : { started: false, reason: 'nothing to drop' } });
            }
          } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 400) }); }
          return json(res, 404, { error: 'not found' });
        }
        // The Gmail accounts (Email add-on). GET lists them; POST { label } starts connecting one and returns the Google link to open (the browser comes back through
        // /oauth/callback/google, pages.mjs); PATCH /<key> { allow: { organize, send }, label } changes what Neon may do with an account; DELETE /<key> forgets it (and tells Google).
        // Nothing here needs a restart. Turning organizing or sending on or off is written to the audit log.
        if (parts[2] === 'gmail' && parts[3] === 'accounts') {
          if (!googleSignin || !emailAccounts) return json(res, 404, { error: 'email is not available here' });
          const key = parts[4];
          try {
            if (!key && req.method === 'GET') return json(res, 200, googleSignin.status());
            if (!key && req.method === 'POST') {
              const b = await body(req, 2000).catch(() => ({}));
              const origin = config.publicUrl ? new URL(config.publicUrl).origin : `${String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim()}://${String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim()}`;
              const r = await googleSignin.begin({ origin, label: b?.label });
              audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'addons', op: 'gmail-connect-start', summary: 'gmail' });
              return json(res, 200, { url: r.url });
            }
            if (key && !ACCOUNT_KEY.test(key)) return json(res, 400, { error: 'not a valid account name' });
            if (key && req.method === 'PATCH') {
              const b = await body(req, 2000).catch(() => ({})); let a = emailAccounts.get(key); if (!a) return json(res, 404, { error: 'no such account' });
              if (b?.allow && typeof b.allow === 'object') {
                const before = a.allow; a = emailAccounts.setAllow(key, b.allow);
                for (const c of ['organize', 'send']) if (b.allow[c] !== undefined && before[c] !== a.allow[c]) audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'addons', op: `gmail-${c}-${a.allow[c] ? 'on' : 'off'}`, summary: key });
              }
              if (typeof b?.label === 'string' && b.label.trim()) a = emailAccounts.rename(key, b.label);
              return json(res, 200, { account: a });
            }
            if (key && req.method === 'DELETE') {
              const r = await googleSignin.remove(key); audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'addons', op: 'gmail-remove', summary: key });
              return json(res, 200, r);
            }
          } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 400) }); }
          return json(res, 404, { error: 'not found' });
        }
        // POST /settings/addons/health  { force? }  run the live connection tests the list is waiting on (cached for a minute; force tests again), return the list.
        if (addonControl && parts[2] === 'health' && !parts[3] && req.method === 'POST') {
          try { const b = await body(req, 200).catch(() => ({})); return json(res, 200, await addonControl.health({ force: !!b?.force })); }
          catch (e) { return json(res, 500, { error: String(e.message || e).slice(0, 300) }); }
        }
        // POST /settings/addons/<id>/install   { values? }  run it with Neon (its containers), switch on, save the values;
        //      /connect  { values }  point it at a service you already run;   /disable;   all three save, then restart Neon so the switch applies.
        //      /test  check the saved connection (nothing is changed, nothing restarts).
        if (addonControl && parts[2] && ['install', 'connect', 'disable', 'test'].includes(parts[3]) && !parts[4] && req.method === 'POST') {
          try {
            if (parts[3] === 'test') return json(res, 200, await addonControl.test(parts[2]));
            const values = parts[3] === 'disable' ? {} : ((await body(req, 4000))?.values ?? {});
            const done = parts[3] === 'install' ? await addonControl.install(parts[2], values) : parts[3] === 'connect' ? await addonControl.connect(parts[2], values) : await addonControl.disable(parts[2]);
            audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'addons', op: parts[3], summary: parts[2] });
            const restart = await addonControl.restart();
            return json(res, 200, { ...done, restart });
          } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 400), ...(e.code ? { code: e.code } : {}), ...(e.field ? { field: e.field } : {}), ...(e.needs ? { needs: e.needs } : {}) }); }
        }
        return json(res, 404, { error: 'not found' });
      }
      if (parts[0] === 'settings' && parts[1] === 'engines') {
        if (!engineControl) return json(res, 404, { error: 'engine controls are not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        try {
          if (!parts[2] && req.method === 'GET') {
            const status = await engineControl.status(), reports = new Map((nodes?.reports?.() ?? []).map((r) => [r.id, r]));
            const devices = (nodes?.registry?.list?.() ?? []).filter((n) => !['workspace', 'sandbox', 'sandbox-net', 'browser', 'engines'].includes(n.id));
            status.nodes = devices.map((n) => {
              const online = !!nodes.online(n.id), r = reports.get(n.id), fresh = !!r && Date.now() - r.at <= 60000;
              return { id: n.id, online, report: online && fresh ? { available: r.available, unavailableEngines: r.unavailableEngines, models: r.models.map(({ id, engine, running, concurrency }) => ({ id, engine, running, concurrency })) } : null };
            });
            return json(res, 200, status);
          }
          if (parts[2] === 'login' && parts[3] === 'start' && req.method === 'POST') return json(res, 202, await engineControl.startLogin(await body(req, 10000)) ?? { error: 'engine is not answering' });
          if (parts[2] === 'login' && parts[3] === 'cancel' && req.method === 'POST') return json(res, 200, await engineControl.cancelLogin(parts[4]) ?? { cancelled: false });
          if (parts[2] === 'login' && parts[3] === 'events' && req.method === 'GET') {
            const upstream = await engineControl.events(parts[4]); if (!upstream) return json(res, 404, { error: 'login is not available' });
            res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' }); for await (const chunk of upstream.body) res.write(chunk); return res.end();
          }
          if (parts[2] === 'helper' && req.method === 'POST') return json(res, 200, await engineControl.helper(await body(req, 1000)) ?? { ok: false, error: 'host helper is not running' });
          if (parts[2] === 'local-test' && req.method === 'POST') return json(res, 200, await engineControl.testLocal());
          if (parts[2] === 'local' && req.method === 'PUT') return json(res, 200, await engineControl.saveLocalModel(await body(req, 10000)));
          // Qwen on OpenRouter (Settings > Engines > Qwen). The key goes to the engines container once; it is never sent back or written to the audit.
          if (parts[2] === 'qwen' && parts[3] === 'openrouter') {
            if (parts[4] === 'models' && req.method === 'GET') return json(res, 200, { models: await engineControl.openRouterModels() });
            if (!parts[4] && req.method === 'PUT') { const r = await engineControl.connectQwenOpenRouter(await body(req, 10000)); audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'engines', op: 'qwen-openrouter-connect', summary: r.model ?? '' }); return json(res, 200, r); }
            if (!parts[4] && req.method === 'DELETE') { const r = await engineControl.disconnectQwenOpenRouter(); audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'engines', op: 'qwen-openrouter-disconnect', summary: '' }); return json(res, 200, r); }
          }
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 300) }); }
        return json(res, 404, { error: 'not found' });
      }
      if (parts[0] === 'settings' && parts[1] === 'roles') { // Settings > Engine roles: which engine and model does which job. Signed-in person only; a save applies to the next turn or card.
        if (!engineRoles) return json(res, 404, { error: 'engine roles are not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        const view = async () => {
          const r = engineRoles.store.read(); let brokerUp = null; try { brokerUp = engineRoles.brokerUp ? !!(await engineRoles.brokerUp()) : null; } catch { brokerUp = false; }
          const status = { engines: chatMgr?.status.runners ?? [], brokerUp };
          return { source: r.source, problem: r.problem, config: { roles: r.config.roles, defaults: r.config.defaults }, defaults: { roles: r.defaults.roles, defaults: r.defaults.defaults }, knownModels: r.config.knownModels, localModel: LOCAL_MODEL, brokerUp,
            engines: ENGINES.map((e) => ({ id: e, label: ENGINE_LABEL[e], runner: RUNNER_OF[e], ...engineStatus(e, e === 'opencode' ? LOCAL_MODEL : '', status) })), effective: effectiveView(r.config, status) };
        };
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, await view());
          if (!parts[2] && req.method === 'PUT') { engineRoles.store.save(await body(req, 100000)); return json(res, 200, await view()); }
          if (parts[2] === 'reset' && req.method === 'POST') { engineRoles.store.reset(); return json(res, 200, await view()); }
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 1500), ...(e.errors ? { errors: e.errors } : {}) }); }
        return json(res, 404, { error: 'not found' });
      }
      // Settings > Gateway rules: Nextcloud files and folders marked "not private" inside a private folder (a textbook; gateway/nextcloud-policy.mjs).
      // An assistant asks with mark_not_student_data (a card); here the owner sees the list, adds one directly, or removes one. Signed-in owner only.
      if (parts[0] === 'settings' && parts[1] === 'nextcloud-safe') {
        if (who.kind !== 'ui') return json(res, 403, { error: 'for the signed-in user only' });
        try {
          if (req.method === 'GET') return json(res, 200, { items: ncSafePaths() });
          if (req.method === 'POST') { const b = await body(req, 4000); markNcSafe(String(b?.path ?? ''), { why: b?.why, by: who.user }); return json(res, 200, { items: ncSafePaths() }); }
          if (req.method === 'DELETE') { const path = String(new URL(req.url, 'http://neon').searchParams.get('path') ?? ''); const removed = unmarkNcSafe(path); return json(res, removed ? 200 : 404, { removed, items: ncSafePaths() }); }
          return json(res, 405, { error: 'method not allowed' });
        } catch (e) { return json(res, e.status ?? 500, { error: String(e.message).slice(0, 300) }); }
      }
      // Settings > Gateway rules: which Nextcloud folders are private (local model only). Signed-in owner only.
      if (parts[0] === 'settings' && parts[1] === 'nextcloud-private') {
        if (who.kind !== 'ui') return json(res, 403, { error: 'for the signed-in user only' });
        const view = () => ({ folders: ncStudentFolders().map((path) => ({ path })) });
        try {
          if (req.method === 'GET') return json(res, 200, view());
          if (req.method === 'POST') { const b = await body(req, 4000); setNcPrivate(b?.path, true); return json(res, 200, view()); }
          if (req.method === 'DELETE') {
            const path = String(new URL(req.url, 'http://neon').searchParams.get('path') ?? '');
            setNcPrivate(path, false); return json(res, 200, view());
          }
          return json(res, 405, { error: 'method not allowed' });
        } catch (e) { return json(res, e.status ?? 500, { error: String(e.message).slice(0, 300) }); }
      }
      if (parts[0] === 'settings' && parts[1] === 'gateway') { // Settings > Gateway rules: the user's own walls on top of the built-in ones. A save applies to the next tool call.
        if (!gatewayRules) return json(res, 404, { error: 'gateway rules are not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        const view = () => ({ ...gatewayRules.store.view(), logic: gatewayRules.logic(), tools: gatewayRules.tools() });
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, view());
          if (parts[2] === 'check' && req.method === 'GET') { gatewayRules.store.refresh(); const q = String(url.searchParams.get('path') ?? '').trim(); if (!q || q.length > 400) return json(res, 400, { error: 'give a path (up to 400 characters)' }); return json(res, 200, explainPath(q)); } // what the rules, built-in and yours, say about one path
          if (!parts[2] && req.method === 'PUT') { gatewayRules.store.save(await body(req, 100000), who.user); return json(res, 200, view()); }
          if (parts[2] === 'reset' && req.method === 'POST') { gatewayRules.store.reset(who.user); return json(res, 200, view()); }
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 1500), ...(e.errors ? { errors: e.errors } : {}) }); }
        return json(res, 404, { error: 'not found' });
      }
      if (parts[0] === 'settings' && parts[1] === 'connections') { // Settings > Connections: for each connection and kind of permission, who may use it (all engines, the local model only, or off) and whether it asks. A save applies to the next tool call.
        if (!gateway?.connections) return json(res, 404, { error: 'connection settings are not available' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, gateway.connections());
          if (!parts[2] && req.method === 'PUT') { const b = await body(req, 100000); return json(res, 200, gateway.setConnections(b?.changes, who.user)); }
          if (parts[2] === 'reset' && req.method === 'POST') return json(res, 200, gateway.resetConnections(who.user));
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 600) }); }
        return json(res, 404, { error: 'not found' });
      }
      if (parts[0] === 'settings' && parts[1] === 'tokens') { // Settings > Tokens: paste a token once so an assistant can use it through the credential broker without reading it. Write-only.
        if (!tokenVault) return json(res, 404, { error: 'the token store is not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        const view = () => tokenVault.store.view(tokenVault.wanted());
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, view());
          if (parts[2] && parts.length === 3 && req.method === 'PUT') { const b = await body(req, 20000); tokenVault.store.save(parts[2], b.value, b.description, who.user); return json(res, 200, view()); }
          if (parts[2] && parts.length === 3 && req.method === 'DELETE') { tokenVault.store.remove(parts[2], who.user); return json(res, 200, view()); }
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 1500) }); }
        return json(res, 404, { error: 'not found' });
      }
      if (parts[0] === 'settings' && parts[1] === 'auto-review') { // Settings > Auto Review: off / shadow / live. The live switch is the user's alone (config folder, never an assistant).
        if (!autoReview) return json(res, 404, { error: 'auto review is not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, autoReview.status());
          if (!parts[2] && req.method === 'PUT') { const b = await body(req, 2000); return json(res, 200, autoReview.setMode(String(b.mode ?? ''), { actor: who.user, devices: b.devices ?? null })); }
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 500) }); }
        return json(res, 404, { error: 'not found' });
      }
      if (parts[0] === 'settings' && parts[1] === 'persona') { // Settings > Soul: the text every engine is given at the top of each turn. A save applies to the next turn.
        if (!persona) return json(res, 404, { error: 'the soul is not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        const view = () => { const r = persona.store.read(); return { text: r.text, defaultText: r.defaultText, source: r.source, problem: r.problem, min: r.min, max: r.max }; };
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, view());
          if (!parts[2] && req.method === 'PUT') { persona.store.save((await body(req, 200000)).text, who.user); return json(res, 200, view()); }
          if (parts[2] === 'reset' && req.method === 'POST') { persona.store.reset(who.user); return json(res, 200, view()); }
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 1500), ...(e.errors ? { errors: e.errors } : {}) }); }
        return json(res, 404, { error: 'not found' });
      }
  return NEXT;
}
