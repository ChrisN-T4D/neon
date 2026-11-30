// "Test connection" for the add-ons that connect Neon to something outside it. Each probe answers { ok, detail } in plain words and never returns, logs or
// echoes a token. They read the SAVED settings (the overlay included), so a test right after Connect tells the truth before Neon has restarted.

const ok = (detail) => ({ ok: true, detail });
const no = (detail) => ({ ok: false, detail });
const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u).slice(0, 80); } };
// The words for a failed request: what a person can act on, not an error code.
export const why = (e) => {
  const c = String(e?.cause?.code ?? e?.code ?? '');
  if (e?.name === 'TimeoutError' || /TIMEOUT|ETIMEDOUT/.test(c)) return 'it did not answer in time';
  if (/ENOTFOUND|EAI_AGAIN/.test(c)) return 'that name was not found (check the spelling, and that Neon can reach that network)';
  if (c === 'ECONNREFUSED') return 'nothing is listening at that address and port';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(c)) return 'its certificate is not trusted by Neon';
  return 'it could not be reached';
};

export function createProbes({ effective, tokenGet, fetchImpl = fetch, devices = null, railwayCredential = null, phone = null, moneyMatters = null, memory = null, writing = null, gmail = null, timeoutMs = 8000 } = {}) {
  const get = (url, init = {}) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });

  async function homeAssistant() {
    const url = String(effective().homeAssistant?.url ?? '').replace(/\/$/, '');
    if (!url) return no('No address saved yet. Do step 1 and save.');
    const token = tokenGet('homeassistant');
    if (!token) return no('No token saved yet. Do the token step and save it.');
    let r; try { r = await get(`${url}/api/config`, { headers: { authorization: `Bearer ${token}` } }); } catch (e) { return no(`Could not reach ${hostOf(url)}: ${why(e)}.`); }
    if (r.status === 401 || r.status === 403) return no('Home Assistant answered but refused the token. Create a new long-lived token and save it again.');
    if (r.status >= 300 && r.status < 400) return no(`${hostOf(url)} sent the request somewhere else. Use the address you reach Home Assistant at directly (include http:// or https:// and the port, usually :8123).`);
    if (r.status === 404) return no(`${hostOf(url)} answered, but it does not look like Home Assistant (no /api/config). Check the address and port.`);
    if (!r.ok) return no(`Home Assistant answered HTTP ${r.status}.`);
    const j = await r.json().catch(() => ({}));
    return ok(`Connected to ${j.location_name ? `"${String(j.location_name).slice(0, 60)}"` : hostOf(url)}${j.version ? ` (Home Assistant ${String(j.version).slice(0, 20)})` : ''}.`);
  }

  async function nextcloud() {
    const e = effective().nextcloud ?? {}, url = String(e.url ?? '');
    if (!url || !e.user) return no('No address or user name saved yet. Do step 1 and save.');
    const pass = tokenGet('nextcloud');
    if (!pass) return no('No app password saved yet. Do the app password step and save it.');
    let r; try { r = await get(url, { method: 'PROPFIND', headers: { authorization: `Basic ${Buffer.from(`${e.user}:${pass}`).toString('base64')}`, depth: '0' } }); } catch (x) { return no(`Could not reach ${hostOf(url)}: ${why(x)}.`); }
    if (r.status === 401 || r.status === 403) return no('Nextcloud refused the user name or app password. Make a new app password (not your normal password) and save it again.');
    if (r.status === 404) return no('Nextcloud answered, but not at that address. The WebDAV address ends with /remote.php/dav/files/<your user name>/ .');
    if (r.status >= 300 && r.status < 400) return no(`${hostOf(url)} sent the request somewhere else. Use the exact WebDAV address from Nextcloud's Files settings.`);
    if (r.status !== 207 && !r.ok) return no(`Nextcloud answered HTTP ${r.status}.`);
    return ok(`Signed in to ${hostOf(url)} as ${String(e.user).slice(0, 60)}.`);
  }

  async function railway() {
    const token = tokenGet('railway');
    if (!token) return no('No token saved yet. Do the token step and save it.');
    const ask = async (query) => { const r = await get('https://backboard.railway.com/graphql/v2', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
    let a; try { a = await ask('query { me { name email } }'); } catch (e) { return no(`Could not reach Railway: ${why(e)}.`); }
    let line = null;
    if (a.status === 200 && a.body?.data?.me) line = `Connected to Railway as ${String(a.body.data.me.name || 'your account').slice(0, 60)}.`;
    else { // a project token cannot ask who "me" is, but it can say which project it belongs to
      let b; try { b = await ask('query { projectToken { projectId environmentId } }'); } catch (e) { return no(`Could not reach Railway: ${why(e)}.`); }
      if (b.body?.data?.projectToken) line = 'Connected to Railway with a project token (it can see that one project).';
      else { // a workspace token (the usual one for a team: every project in the workspace) cannot ask who "me" is either, but it can list projects
        let c; try { c = await ask('query { projects { edges { node { id } } } }'); } catch (e) { return no(`Could not reach Railway: ${why(e)}.`); }
        const edges = c.body?.data?.projects?.edges;
        if (Array.isArray(edges)) line = `Connected to Railway with a workspace token (it can see ${edges.length} project${edges.length === 1 ? '' : 's'}).`; // a count: project names are not this page's business
      }
    }
    if (!line) return no(a.status === 401 || a.status === 200 ? 'Railway refused the token. Make a new one (Account settings, Tokens) and save it again.' : `Railway answered HTTP ${a.status}.`);
    if (railwayCredential && !railwayCredential.exists()) return no(`${line} But the railway-api credential is not set up yet: press Connect.`);
    return ok(line);
  }

  // The Decision model add-on (modules/decision): ask it one tiny question, the way Neon does (decider-s1.mjs).
  async function decision() {
    const c = effective().modules?.decision ?? {};
    if (!c.url) return no('No address saved yet. Install it on a machine with a GPU (modules/decision/host/README.md), then save its address in config/modules.json.');
    const t0 = Date.now(), body = JSON.stringify({ state: 'turn off the living room lights', questions: { q: { type: 'choice', instructions: 'Which fits?', criteria: { chat: 'a reply or a one-off action', job: 'a build over several steps' } } } });
    let r; try { r = await get(`${String(c.url).replace(/\/+$/, '')}/v1/systemone`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }); } catch (e) { return no(`${hostOf(c.url)} did not answer: ${why(e)}. Is decision-model.service running there?`); }
    if (!r.ok) return no(`${hostOf(c.url)} answered HTTP ${r.status}${r.status === 404 ? ': that llama.cpp has no /v1/systemone (it needs build b12375 or later)' : ''}.`);
    const j = await r.json().catch(() => ({}));
    if (!j?.answers?.q?.choice) return no(`${hostOf(c.url)} answered, but not with a decision.`);
    return ok(`${c.model ?? j.model ?? 'The decision model'} answers at ${hostOf(c.url)} (${((Date.now() - t0) / 1000).toFixed(1)} s).`);
  }
  async function cad() {
    const c = effective().modules?.cad ?? {};
    if (!c.device || !c.dir) return no('No PC or folder saved yet. Do step 1 and save.');
    if (!devices) return no('Devices are not available here.');
    if (!devices.known().includes(c.device)) return no(`${c.device} is not paired. Pair the PC in Settings > Devices first.`);
    if (!devices.online(c.device)) return no(`${c.device} is paired but not online. Start Neon's node on the PC (it starts with Windows once installed) and try again.`);
    const q = (s) => `'${s}'`, cmd = `& ${q(`${c.dir}\\.venv\\Scripts\\python.exe`)} -c ${q('import cadquery; print(cadquery.__version__)')}`;
    let r; try { r = await devices.nodeOp(c.device, 'run', { cmd, cwd: c.dir, timeout: 30 }, 45000); } catch (e) { return no(`${c.device} did not answer: ${String(e.message || e).slice(0, 160)}`); }
    const out = String(r?.stdout ?? '').trim();
    if (r?.code === 0 && out) return ok(`${c.device} is online and CadQuery ${out.split('\n').pop().slice(0, 30)} works in ${c.dir}.`);
    return no(`${c.device} is online, but CadQuery did not start in ${c.dir}. Check that the folder has .venv with cadquery installed (step 1, the last two commands).`);
  }

  async function moneyMatters_() {
    const url = String(effective().modules?.moneyMatters?.url ?? moneyMatters?.defaultUrl?.() ?? '');
    if (!url) return no('No address yet. Start it with Neon, or enter the address of the one you run.');
    let r; try { r = await get(url); } catch (e) { return no(`Could not reach ${hostOf(url)}: ${why(e)}.`); }
    if (r.status >= 500) return no(`${hostOf(url)} answered HTTP ${r.status}.`);
    const parts = [`${hostOf(url)} answers`];
    if (!moneyMatters?.signedIn?.()) return no(`${parts[0]}, but Neon is not signed in to it yet. Press "Sign Neon in to Money Matters" in step 2 (or run ./neon login moneymatters on the Neon machine).`);
    const n = moneyMatters.tools?.() ?? 0;
    return n ? ok(`${parts[0]} and Neon is signed in (${n} tools available).`) : no(`${parts[0]} and the sign-in is saved, but Neon has not loaded its tools yet. Restart Neon.`);
  }

  // Gmail: the client id and secret are saved, at least one account is connected, and Gmail answers for every connected account.
  async function gmail_() {
    if (!gmail?.configured?.()) return no('The Google client id and secret are not saved yet. Do steps 1 and 2.');
    const list = gmail.accounts?.() ?? []; if (!list.length) return no('No Gmail account is connected yet. Press "Connect a Gmail account" in step 2.');
    const out = await Promise.all(list.map(async (a) => { try { await gmail.profile(a.key); return { a }; } catch (e) { return { a, why: String(e.message ?? e).slice(0, 140) }; } }));
    const down = out.filter((x) => x.why); if (down.length) return no(down.map((x) => `${x.a.email}: ${x.why}`).join(' | '));
    return ok(`Connected to ${list.length} Gmail account${list.length === 1 ? '' : 's'} (${list.map((a) => a.email).join(', ')}).`);
  }

  async function phone_() {
    const base = String(effective().modules?.phone?.url ?? phone?.defaultUrl?.() ?? '').replace(/\/(mcp)?\/?$/, '');
    if (!base) return no('No gateway address yet. Start it with Neon, or enter the address of the one you run.');
    let r; try { r = await get(base); } catch (e) { return no(`Could not reach the phone gateway at ${hostOf(base)}: ${why(e)}.`); }
    if (r.status >= 502) return no(`The phone gateway answered HTTP ${r.status}.`);
    const n = phone?.tools?.() ?? 0;
    return n ? ok(`The gateway answers and Neon is connected to it (${n} phone tools). Pair the phone to finish.`)
      : no('The gateway answers, but Neon is not connected to it yet. It needs the gateway\'s three tokens (saved in Settings > Tokens, or mounted by ./neon setup) and a restart of Neon.');
  }

  async function memory_() {
    if (!memory?.configured?.()) return no('Neon is not connected to a vault yet. Build one with Neon (step 2), or connect yours with its two addresses and tokens.');
    let st; try { st = await memory.status(); } catch (e) { return no(`Neon has the vault's tokens, but the vault did not answer: ${String(e.message || e).slice(0, 160)}`); }
    const tools = memory.tools?.() ?? 0, line = `The vault answers: ${st.notes ?? 0} note${st.notes === 1 ? '' : 's'}, ${st.pending ?? 0} waiting for review.`;
    return tools ? ok(`${line} Search is connected.`) : no(`${line} Search (qmd) is not connected yet. It may still be starting: wait a minute, then restart Neon and test again.`);
  }

  // The workbench: the same call the assistants' document tools make (the list of document tools), so one answer proves the address, the token and the bridge.
  async function writing_() {
    if (!writing?.connected?.()) return no('Neon is not connected to a workbench yet. Enter its address and save its token (Settings > Tokens, "writing-workbench"), then restart Neon.');
    let tools; try { tools = await writing.listTools(); } catch (e) { return no(`The workbench did not accept Neon's request: ${String(e?.message ?? e).slice(0, 160)}`); }
    return tools.length ? ok(`The workbench answers and its document tools are available (${tools.length}).`) : no('The workbench answers but offers no document tools. It may need its assistant bridge update.');
  }

  return { homeAssistant, nextcloud, railway, cad, decision, moneyMatters: moneyMatters_, phone: phone_, memory: memory_, writing: writing_, gmail: gmail_ };
}
