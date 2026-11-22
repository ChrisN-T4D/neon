// Routes: settings. Returns NEXT when the request is not one of these, so the next group is tried.
import { ENGINES, ENGINE_LABEL, RUNNER_OF, LOCAL_MODEL, effectiveView, engineStatus } from '../../engines/engine-roles.mjs';
import { explainPath } from '../../policy/policy.mjs';
import { NEXT } from './next.mjs';

export async function settingsRoutes({ tokens, gateway, engineRoles, gatewayRules, persona, autoReview, tokenVault, store, chatMgr, engineControl, json, body }, { req, res, url, parts, who }) {
      if (parts[0] === 'settings' && parts[1] === 'engines') {
        if (!engineControl) return json(res, 404, { error: 'engine controls are not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
        try {
          if (!parts[2] && req.method === 'GET') return json(res, 200, await engineControl.status());
          if (parts[2] === 'login' && parts[3] === 'start' && req.method === 'POST') return json(res, 202, await engineControl.startLogin(await body(req, 10000)) ?? { error: 'engine is not answering' });
          if (parts[2] === 'login' && parts[3] === 'cancel' && req.method === 'POST') return json(res, 200, await engineControl.cancelLogin(parts[4]) ?? { cancelled: false });
          if (parts[2] === 'login' && parts[3] === 'events' && req.method === 'GET') {
            const upstream = await engineControl.events(parts[4]); if (!upstream) return json(res, 404, { error: 'login is not available' });
            res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' }); for await (const chunk of upstream.body) res.write(chunk); return res.end();
          }
          if (parts[2] === 'helper' && req.method === 'POST') return json(res, 200, await engineControl.helper(await body(req, 1000)) ?? { ok: false, error: 'host helper is not running' });
          if (parts[2] === 'local-test' && req.method === 'POST') return json(res, 200, await engineControl.testLocal());
          if (parts[2] === 'local' && req.method === 'PUT') return json(res, 200, await engineControl.saveLocalModel(await body(req, 10000)));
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
