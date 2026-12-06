import { createServer } from 'node:http';
import { HOST_DEVICE } from '../config/host.mjs';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { SessionStore } from './store.mjs';
import { TOOL as OPEN_TOOL, ASK_TOOL, proposeTool, buildOpen } from '../chat/open-tool.mjs';
import { DIAGRAM_TOOL, buildDiagram } from '../chat/diagram-tool.mjs';
import { pausedText, redact, explainPath } from '../policy/policy.mjs';
import { HISTORY_TOOL, readConversation } from '../chat/history-tool.mjs';
import { LIMITS as attachmentLimits } from '../chat/attachments.mjs';
import { ENGINES, ENGINE_LABEL, RUNNER_OF, LOCAL_MODEL, effectiveView, engineStatus } from '../engines/engine-roles.mjs';
import { createDocumentSessions, isDocumentSession } from '../chat/document-sessions.mjs';
import { createProjectSessions, isProjectSession, projectOfSession } from '../projects/sessions.mjs';
import { createProjectRouting } from '../projects/routing.mjs';
import { createProjectPreviews } from '../projects/previews.mjs';
import { documentPath } from '../chat/document-bridge.mjs';
import { createLayoutStore } from '../home/layout-store.mjs';
import { createChatPickStore } from '../chat/chat-pick.mjs';
import { validateGrant } from '../policy/elevation.mjs';
import { parseAuthorize } from '../policy/admin-code.mjs';
import { BoardNotices, noticeRunner, restartNotices, starterFromAudit } from '../chat/board-notices.mjs';
import { TZ } from '../config/index.mjs';
import { NEXT } from './routes/next.mjs';
import { pipelineRoutes } from './routes/pipeline.mjs';
import { projectsRoutes } from './routes/projects.mjs';
import { createPipelineChat } from '../pipeline/chat.mjs';
import { createBrainstorm } from '../pipeline/brainstorm.mjs';
import { createIntakeRouter } from '../pipeline/intake-router.mjs';
import { pagesRoutes } from './routes/pages.mjs';
import { mediaRoutes } from './routes/media.mjs';
import { pairRoutes, devicesRoutes } from './routes/devices.mjs';
import { phoneRoutes } from './routes/phone.mjs';
import { memoryRoutes } from './routes/memory.mjs';
import { instructionsRoutes } from './routes/instructions.mjs';
import { jobsRoutes } from './routes/jobs.mjs';
import { maintenanceRoutes } from './routes/maintenance.mjs';
import { cadRoutes } from './routes/cad.mjs';
import { stageBrowserRoutes } from './routes/stage-browser.mjs';
import { homeRoutes, refreshHome } from './routes/home.mjs';
import { plansRoutes } from './routes/plans.mjs';
import { nodeRoutes } from './routes/node.mjs';
import { mcpRoutes } from './routes/mcp.mjs';
import { actionsRoutes } from './routes/actions.mjs';
import { hooksRoutes } from './routes/hooks.mjs';
import { elevationRoutes } from './routes/elevation.mjs';
import { settingsRoutes } from './routes/settings.mjs';
import { chatRoutes } from './routes/chat.mjs';
import { sessionsRoutes } from './routes/sessions.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(join(here, '../../../contract/events.schema.json'), 'utf8')));


// tokens: { '<bearer>': { user: 'owner', kind: 'ui' | 'agent', class: 'cloud' | 'local' } }
// ui tokens are the user (may see everything); agent tokens carry a class and cloud agents never see or write private or student-marked events.
export function createSessionServer({ cadFiles = null, maintenance = null, jobs = null, audit = null, instructions = null, memory = null, phonePair = null, phoneStatus = null, phoneNotify = null, pairing = null, dir, tokens, home = null, plans = null, dismissals = null, homeTtlMs = 15000, homeWarmMs = 0, oidc = null, webDir = null, chat = null, proxies = [], actions = null, asks = null, gateway = null, nodes = null, attachments = null, onPublish = null, engineRoles = null, gatewayRules = null, persona = null, autoReview = null, tokenVault = null, documentChat = null, stageBrowser = null, elevation = null, adminCode = null, uiConfig = {}, ssoCheck = null, moneyUp = null, engineControl = null, addonControl = null, apkStore = null, pcInstallerStore = null, moneyMattersSignin = null, googleSignin = null, emailAccounts = null, moduleSetup = null, mockupsDir = null, mediaDir = null, restartDelayMs = 20000, pipeline = null, projects = null, projectChat = null, projectsModeFile = null, projectRouting: givenRouting = null, projectState = null, boardCard = null, projectGrants = null, projectPreviews: givenPreviews = null, checklists = null, checklistKeeper = null, buildDevice = HOST_DEVICE }) {
  // gatewayRules: { store (gateway/rules-store.mjs), logic: () => the read-only notes, tools: () => rows } behind GET/PUT /settings/gateway and POST /settings/gateway/reset.
  // persona: { store (chat/persona-store.mjs) } behind GET/PUT /settings/persona and POST /settings/persona/reset. Both: signed-in person only.
  // engineRoles: { store (chat/engine-roles.mjs createRolesStore), brokerUp?: async () => true | false } behind GET/PUT /settings/roles and POST /settings/roles/reset.
  // tokenVault: { store (gateway/token-store.mjs), wanted: () => { tokenName: [credential names] } } behind GET /settings/tokens, PUT/DELETE /settings/tokens/NAME. Signed-in person only,
  //   write-only: no response ever carries a token value.
  // documentChat: ({ publish, history, session, user, path, dir, mintToken }) => ChatManager bound to that one document. Writing document chats are separate
  // sessions (chat/document-sessions.mjs), one per user and exact document path; the main chat (`chat`) never sees them and they never see it.
  const cache = { home: null }; // Home's last answer: { at, value }
  const store = new SessionStore(dir);
  const layoutStore = createLayoutStore({ dir });
  const chatPick = createChatPickStore({ file: `${dir}/chat-pick.json` }); // the chat picker's value, shared by all of a user's devices (chat/chat-pick.mjs)
  const subs = new Map(); // session -> Set<{res, who}>
  const canSee = (who) => (e) => !((e.dataClass === 'student' || e.dataClass === 'private') && who.kind === 'agent' && who.class !== 'local');
  const send = (res, ev) => res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  const asPrivate = (ev) => ({ ...ev, dataClass: ev.dataClass && ev.dataClass !== 'normal' ? ev.dataClass : 'private' }); // every event of a document session is private (student stays student)
  // How an event is tagged in the session it lands in: main as it is; a document session always private; a project session private only when the user
  // marked the project private (core/projects/registry.mjs `local`), since its own turns are tagged student by its manager.
  const forSession = (session, ev) => (session === 'main' ? ev : isProjectSession(session) ? (projects?.get(projectOfSession(session))?.local ? asPrivate(ev) : ev) : asPrivate(ev));
  const taps = new Set(); // in-process listeners (the phone endpoint follows a turn through these)
  const fan = (session, ev) => { for (const s of subs.get(session) ?? []) if (canSee(s.who)(ev)) send(s.res, ev); for (const t of taps) t(session, ev); };
  // Internal publish (used by the chat manager and runners): validated like an external post, then stored and fanned out.
  const publish = (session, ev) => {
    if (!validate(ev)) { console.error(`dropped invalid ${ev.type} event: ${ajv.errorsText(validate.errors)}`); return null; }
    const stored = store.append(session, ev); fan(session, stored);
    try { onPublish?.(session, stored); } catch (e) { console.error(`onPublish failed: ${e.message}`); } // e.g. the phone's approval notifications; never allowed to break the publish
    return stored;
  };
  // A card was answered (by the user on any screen, or denied for want of an answer): publish it, refresh Home, and give a waiting assistant its follow-up.
  // A card belongs to the session it was raised in (main, or one document session): its answer is published there and its follow-up goes to that session's assistant only.
  const settleAnswer = async (r, user = 'owner') => {
    const session = r.session ?? 'main';
    publish(session, forSession(session, r.event)); cache.home = null; let delivered = null;
    if (r.herdrJob && pipeline?.control?.deliverApproval) {
      if (r.followUp) {
        try { delivered = !!(await pipeline.control.deliverApproval(r.herdrJob, { askId: r.event?.data?.askId ?? null, outcome: r.event?.data?.outcome ?? 'answered', text: r.followUp })); }
        catch { delivered = false; }
      }
      return delivered;
    }
    // A project session is rebuilt from its saved state if it was let go; a document session that isn't loaded keeps the answer for later.
    let target = session === 'main' ? chatMgr : documents?.byId(session) ?? null;
    if (!target && isProjectSession(session)) { try { target = projectSessions?.get(projectOfSession(session)) ?? null; } catch { target = null; } }
    if (r.followUp && !target) delivered = false; // its document session is not loaded (the server restarted): the answer is saved; the user continues from the document chat
    else if (r.followUp) { try { await target.send(r.followUp, { user, runner: r.runner ?? undefined, internal: true }); delivered = true; } catch { delivered = false; } } // the assistant needs a question's answer; if it is busy the answer is still saved
    return delivered;
  };
  const chatMgr = chat ? chat({ publish, history: (session) => store.since(session, 0) }) : null;
  // Session-scoped tool tokens: each document session's engines reach /mcp/shell with a token that names the session (who.docSession), so the shell knows
  // which session a tool call, card or document request belongs to. Minted when that session first starts a run; dropped when the session is let go.
  const scoped = new Map(); // bearer -> { ...the engine's token, docSession }
  const mintToken = (docSession, engine) => {
    const base = Object.values(tokens).find((t) => t.scope === 'mcp-shell' && t.user === engine); if (!base) throw new Error(`no tool token for ${engine}`);
    const bearer = randomBytes(24).toString('base64url'); scoped.set(bearer, { ...base, ...(isProjectSession(docSession) ? { projectSession: docSession } : { docSession }) }); return bearer;
  };
  const revokeTokens = (session) => { for (const [b, t] of scoped) if (t.docSession === session || t.projectSession === session) scoped.delete(b); };
  const documents = documentChat ? createDocumentSessions({ dir,
    make: ({ session, user, path, dir: d }) => documentChat({ publish: (s, ev) => publish(s, s === session ? asPrivate(ev) : ev), history: (s) => store.since(s, 0), session, user, path, dir: d, mintToken: (engine) => mintToken(session, engine) }),
    hasOpenCards: (id) => !!asks?.open().some((c) => c.session === id), onRelease: revokeTokens }) : null;
  // One conversation per project (core/projects/sessions.mjs): its own log, threads, briefs, cards and tool tokens (who.projectSession).
  const projectSessions = projectChat && projects ? createProjectSessions({ dir, registry: projects,
    make: ({ session, project, dir: d }) => projectChat({ publish: (s, ev) => publish(s, s === session ? forSession(s, ev) : ev), history: (s) => store.since(s, 0), session, project, dir: d, mintToken: (engine) => mintToken(session, engine) }),
    hasOpenCards: (id) => !!asks?.open().some((c) => c.session === id), onRelease: revokeTokens }) : null;
  const ticker = chatMgr ? setInterval(() => { chatMgr.tick().catch(() => {}); documents?.tick().catch(() => {}); projectSessions?.tick().catch(() => {}); }, 60000) : null;
  ticker?.unref();
  // A finished or failed job card reports into the main chat. The Board tells us once, so the queue holds each notice until Neon is idle (chat/board-notices.mjs).
  // It goes to the engine that started the card from chat (the audit log says who), else the one the chat used last; the default (the router) only when neither is usable.
  // A restart note (below) goes to the engine it names. A report the chosen engine may not take (a private segment) falls back to the default.
  const sendNotice = async (text, n) => {
    const fixed = n?.kind === 'restart' ? n.runner : null;
    const runner = fixed ?? noticeRunner({ starter: n?.card ? starterFromAudit(`${dir}/audit.jsonl`, n.card) : null, lastRunner: chatMgr.lastRun?.runner ?? chatMgr.seg?.lastRunner ?? null, runners: chatMgr.status.runners ?? [] });
    const opts = { user: n?.from ?? 'board', notice: true };
    try { return await chatMgr.send(text, { ...opts, runner }); }
    catch (e) { if (!fixed && runner && e?.code === 'student-data') return chatMgr.send(text, opts); throw e; }
  };
  const boardNotices = chatMgr ? new BoardNotices({ file: `${dir}/board-notices.json`, send: sendNotice, busy: () => chatMgr.status.running,
    stale: (n) => {
      if (n.kind === 'restart') return chatMgr.lastHumanAt != null && chatMgr.lastHumanAt >= n.at; // the user spoke first after the restart: their message leads now
      // A restarted Board card re-reports its old result each time it moves (four times in a minute on 2026-11-30, each a paid turn). A card
      // that is running again has a new result coming, which reports itself; the old one is dropped. Text can't tell them apart.
      if (n.kind !== 'board' || !n.card || !boardCard) return false;
      return Promise.race([boardCard(n.project ?? null, n.card), new Promise((r) => setTimeout(() => r(null), 6000).unref?.())])
        .then((c) => !!c && (['executing', 'planning', 'queued', 'running'].includes(String(c.agentStatus ?? '')) || c.columnId === 'in-progress'));
    },
    log: (m) => console.log(m), onDrop: (n, why) => console.log(`board notices: dropped "${n.title}" (${n.event}): ${why}`) }) : null;
  // Which manager a request is for: the main chat, or the document session of this user and this exact document path.
  // Or, with a project id, that project's own conversation (core/projects/sessions.mjs): ?project=<id> / `project` in the send body.
  // A finished research job (core/research) reports into the conversation that asked for it (main, a document, or a project), through the same
  // engine that asked, as an internal message: a private engine's answer stays in that private conversation.
  const isSourcePrivate = (caller) => {
    if (caller?.class === 'local') return true;
    const session = caller?.docSession ?? caller?.projectSession ?? 'main';
    if (isProjectSession(session)) return !!projects?.get(projectOfSession(session))?.local || !!projectSessions?.byId(session)?.isStudent;
    return session === 'main' ? !!chatMgr?.isStudent : true;
  };
  // opts.cleared: the user saw the whole text on a card and chose to open it to every assistant (gateway/tools/projects.mjs). Never from an engine's arguments.
  const openProjectFor = (caller, args, opts = {}) => {
    const session = caller?.docSession ?? caller?.projectSession ?? 'main';
    if (session !== 'main' && !isProjectSession(session)) return false;
    const currentProjectId = isProjectSession(session) ? projectOfSession(session) : null;
    const ev = buildOpen(args, { user: caller?.user ?? 'neon', class: caller?.class ?? 'cloud' }, new Date(), { projects, currentProjectId, sourcePrivate: !opts.cleared && isSourcePrivate(caller) });
    return publish(session, forSession(session, ev));
  };
  const deliverResult = async (session, text, runner = null) => {
    let target = session === 'main' ? chatMgr : documents?.byId(session) ?? null;
    if (!target && isProjectSession(session)) { try { target = projectSessions?.get(projectOfSession(session)) ?? null; } catch { target = null; } }
    if (!target) { console.log(`research: no conversation ${session} to deliver to`); return false; }
    try { await target.send(text, { user: 'research', internal: true, ...(runner ? { runner } : {}) }); return true; } catch (e) { console.log(`research: delivering to ${session} failed: ${e.message}`); return false; }
  };
  const managerFor = (who, path, project = null) => {
    if (project != null && project !== '') {
      if (!projectSessions) throw Object.assign(new Error('Project conversations are not enabled.'), { status: 503 });
      return projectSessions.get(String(project)); // 404 for an unknown project, 409 for an archived one
    }
    if (path == null || path === '') return chatMgr;
    if (!documents) throw Object.assign(new Error('Document sessions are not enabled.'), { status: 503 });
    try { return documents.get(who.user, documentPath(path)); } catch (e) { throw Object.assign(new Error(e.message), { status: e.status ?? 400 }); }
  };
  const registerDecision = res => async r => {
    const session=r.session??'main';
    if(!publish(session,forSession(session,r.event)))throw new Error('Approval acknowledgment not saved; action not executed');
    cache.home=null;
    const command=r.type==='gateway_call'&&r.args?.tool==='run_command'?r.args.args?.command??'':'';
    if(/\bneon(?:\.service)?\b/.test(command)&&/\b(restart|stop)\b/.test(command)){
      await new Promise((resolve,reject)=>{
        res.once('finish',resolve);
        res.once('close',()=>{if(!res.writableFinished)reject(new Error('Approval acknowledgment disconnected'));});
        json(res,202,{ok:true,outcome:'approved',text:'Approval saved; restart requested. Check completion after reconnect.'});
      });
    }
  };
  const recovered = asks?.recoverInterrupted?.() ?? [];
  for(const r of recovered)publish(r.session,r.session==='main'?r.event:asPrivate(r.event));
  // Neon restarted while an engine was mid-task (a turn in progress, or an approved action still running): tell that engine where it was and to carry on.
  // Queued first, so it goes as soon as the engine is up; kept on disk until delivered; dropped if the user speaks first or after an hour.
  if (boardNotices) {
    for (const n of restartNotices({ interrupted: chatMgr.takeInterrupted?.() ?? null, actions: recovered.filter((r) => r.session === 'main'), tz: TZ, delayMs: restartDelayMs })) { boardNotices.pushFirst(n); console.log(`restart: queued a "continue" note for ${n.runner}`); }
    boardNotices.start();
  }
  const sweepAsks = () => { if (asks) for (const r of asks.expireDue()) settleAnswer(r).catch(() => {}); }; // approvals nobody answered in time are denied (and every screen, the phone included, is told)
  const expirer = asks ? setInterval(sweepAsks, 15000) : null;
  expirer?.unref();
  const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }); res.end(b); };
  const body = (req, max = 1e6) => new Promise((ok, no) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > max) { no(new Error('too large')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch (e) { no(e); } }); });
  // A timed admin grant for the signed-in person. With an admin code set (gateway/admin-code.mjs) the right code is required, and it is checked only AFTER the request is
  // valid, so a typo in the minutes does not cost a try. Without a code the Admin button works as it always did.
  const grantFor = (input, code, who) => {
    const g = validateGrant(input);
    if (adminCode?.isSet()) {
      const v = adminCode.verify(code);
      if (!v.ok) throw Object.assign(new Error(adminCode.denyText(v)), { status: v.reason === 'locked' ? 429 : 403 });
      return elevation.grant({ ...g, reason: g.reason || 'authorized with the admin code' }, { actor: who.user, via: 'admin code' }); // g carries either minutes or an until deadline (unattended work)
    }
    return elevation.grant(input, { actor: who.user, via: 'ui' });
  };

  // Only the token table's OWN keys are tokens: `tokens['constructor']` / `['__proto__']` / `['toString']` are inherited and must never sign anyone in (audit F01).
  // Pipeline keys (core/pipeline/keys.mjs) come last: one per model run in a job, scoped to that run's tools and fence.
  const tokenFor = (bearer) => (typeof bearer === 'string' ? (Object.hasOwn(tokens, bearer) ? tokens[bearer] : scoped.get(bearer) ?? pipeline?.keys.resolve(bearer)) : undefined);
  // Everything the route groups (routes/*.mjs) share.
  if (home && homeWarmMs > 0) { const kick = () => refreshHome({ cache, home }).catch(() => {}); setTimeout(kick, 4000).unref?.(); setInterval(kick, homeWarmMs).unref?.(); } // keep Home warm (routes/home.mjs)
  // The pipeline's face in the main chat (core/pipeline/chat.mjs): its cards, their answers, the job checklist, /job and /fix.
  // The pipeline's lines in the main chat carry the chat's open segment, so the next engine turn gets them in its catch-up (a
  // line with no segment never reached an engine: "Job x was cancelled" was invisible to the chat that was asked about it).
  // In a project's own conversation (projects routing on) the line takes that project's open segment, and its privacy (forSession).
  const pipelinePublish = (session, ev) => {
    if (session === 'main') return publish(session, ev?.type === 'message' && !ev.segment && chatMgr?.seg?.id ? { ...ev, segment: chatMgr.seg.id } : ev);
    const seg = isProjectSession(session) ? projectSessions?.byId(session)?.seg?.id : null;
    return publish(session, forSession(session, ev?.type === 'message' && !ev.segment && seg ? { ...ev, segment: seg } : ev));
  };
  // Which session a job's events go to (core/projects/routing.mjs): the main chat until projects routing is on; in shadow it logs the moves it would make.
  const projectRouting = givenRouting ?? (projects ? createProjectRouting({ registry: projects, modeFile: projectsModeFile ?? `${dir}/projects-mode.json`, shadowFile: `${dir}/projects-routing-shadow.jsonl`, log: (m) => console.log(m) }) : null);
  // What each project's Preview pane shows (core/projects/previews.mjs): the outline and mockup its own conversation put there last. In DATA, beside the registry.
  const projectPreviews = givenPreviews ?? (projects ? createProjectPreviews({ file: `${dir}/project-previews.json`, log: (m) => console.log(m) }) : null);
  const pipelineChat = pipeline?.control ? createPipelineChat({ publish: pipelinePublish, control: pipeline.control, store: pipeline.store, log: (m) => console.log(m), ...(projectRouting ? { sessionFor: projectRouting.sessionForJob } : {}) }) : null;
  // A brainstorm thread in the main chat (core/pipeline/brainstorm.mjs): /brainstorm, then the thinker answers until /chat.
  const brainstorm = pipelineChat && pipeline?.brainstorm ? createBrainstorm({ publish, control: pipeline.control, store: pipeline.store, cards: pipelineChat, ...pipeline.brainstorm, log: (m) => console.log(m) }) : null;
  // Live intake (core/pipeline/intake-router.mjs): shadow until the owner switches it on in Settings > Intake, past the bar.
  const intakeRouter = pipelineChat && pipeline?.intake && pipeline?.intakeModeFile ? createIntakeRouter({ file: pipeline.intakeModeFile, intake: pipeline.intake, decider: pipeline.decider ?? null, labels: pipeline.intakeLabels ?? null, control: pipeline.control, brainstorm, cards: pipelineChat, recent: () => store.recent('main', 400), log: (m) => console.log(m) }) : null;
  if (intakeRouter) { pipelineChat.setLaneStarter((lane, text, user, local, opts) => intakeRouter.start(lane, text, user, local, opts)); pipelineChat.setOutcome((kind, o) => intakeRouter.outcome(kind, o)); }
  const ctx = { cadFiles, maintenance, jobs, audit, instructions, memory, phonePair, phoneStatus, phoneNotify, pairing, dir, tokens, home, plans, dismissals, homeTtlMs, oidc, webDir, chat, proxies, actions, asks, gateway, nodes, attachments, onPublish, engineRoles, gatewayRules, persona, autoReview, tokenVault, documentChat, stageBrowser, elevation, adminCode, uiConfig, ssoCheck, moneyUp, engineControl, addonControl, apkStore, pcInstallerStore, moneyMattersSignin, googleSignin, emailAccounts, moduleSetup, mockupsDir, mediaDir, here, ajv, validate, cache, store, layoutStore, chatPick, subs, canSee, send, asPrivate, taps, fan, publish, settleAnswer, chatMgr, scoped, mintToken, revokeTokens, documents, ticker, boardNotices, managerFor, registerDecision, sweepAsks, expirer, json, body, grantFor, tokenFor, pipeline, pipelineChat, brainstorm, intakeRouter, projects, projectSessions, forSession, projectRouting, projectState, projectGrants, projectPreviews, checklists, checklistKeeper, buildDevice };
  const handle = async (req, res) => {
    let url; try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'bad request target' }); } // `//[` and the like: refused before anything else, never an exception (audit F02)
    if (oidc && (await oidc.handle(req, res, url))) return;
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    let who = tokenFor(bearer);
    if (!who && nodes && url.pathname.startsWith('/node/')) { const n = nodes.registry.authenticate(bearer); if (n) who = { user: `node:${n.id}`, kind: 'node', scope: 'node', nodeId: n.id }; }
    if (!who && oidc) { // signed-in person via the Authelia session cookie
      const u = oidc.userFrom(req);
      if (u) {
        who = { user: u.user, kind: 'ui', cookie: true };
        if (req.method !== 'GET') { // CSRF: cookie-authenticated writes must come from our own origin
          let ok = false; try { ok = new URL(req.headers.origin ?? '').host === req.headers.host; } catch {}
          if (!ok) return json(res, 403, { error: 'cross-origin request refused' });
        }
      }
    }
    const px = who && proxies.find((x) => x.matches(url.pathname));
    if (!who && proxies.some((x) => x.matches(url.pathname))) { // an embedded app: same sign-in rules as the dashboard
      if (oidc && (req.headers.accept ?? '').includes('text/html')) { res.writeHead(302, { location: `/auth/login?next=${encodeURIComponent(url.pathname)}`, 'cache-control': 'no-store' }); return res.end(); }
      return json(res, 401, { error: 'unauthorized', ...(oidc ? { login: '/auth/login' } : {}) });
    }
    if (px) { if (who.kind !== 'ui') return json(res, 403, { error: 'embedded apps are for the signed-in user only' }); return px.handle(req, res, url, who); }
    { const r = await mediaRoutes(ctx, { req, res, url, who }); if (r !== NEXT) return r; }
    { const r = await pagesRoutes(ctx, { req, res, url, who, px }); if (r !== NEXT) return r; }
    { const r = await pairRoutes(ctx, { req, res, url }); if (r !== NEXT) return r; }
    if (!who) return json(res, 401, { error: 'unauthorized', ...(oidc ? { login: '/auth/login' } : {}) });
    if (who.scope === 'mcp-shell' && !url.pathname.startsWith('/mcp/shell')) return json(res, 403, { error: 'this token can only use the gateway tools' }); // tool-scoped tokens reach nothing else
    if (who.scope === 'phone' && !url.pathname.startsWith('/phone/')) return json(res, 403, { error: 'the phone token can only use /phone/*' });
    if (who.scope === 'node' && !url.pathname.startsWith('/node/')) return json(res, 403, { error: 'a node can only use /node/*' });
    if (who.scope === 'board-hook' && !(req.method === 'POST' && url.pathname === '/hooks/board')) return json(res, 403, { error: 'this token can only post Board notifications' });
    // The pipeline operator key (bin/serve.mjs): only /pipeline/* (and reading /projects), and only from inside the container (loopback), so a copy that leaked out is useless.
    if (who.scope === 'pipeline' && !((url.pathname.startsWith('/pipeline/') || (req.method === 'GET' && (url.pathname === '/projects' || url.pathname.startsWith('/projects/')))) && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress))) return json(res, 403, { error: 'the operator key works only for /pipeline/* (and reading /projects) from inside the container' });
    { const r = await stageBrowserRoutes(ctx, { req, res, url, who }); if (r !== NEXT) return r; }
    const parts = url.pathname.split('/').filter(Boolean); // sessions[/:id[/stream|events|read]]
    try {
    { const r = await homeRoutes(ctx, { req, res, url, parts, who }); if (r !== NEXT) return r; }
    { const r = await plansRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await nodeRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await mcpRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await pipelineRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await projectsRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await actionsRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await hooksRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await elevationRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await phoneRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await devicesRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await memoryRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await instructionsRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await jobsRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await maintenanceRoutes(ctx, { req, res, parts, who }); if (r !== NEXT) return r; }
    { const r = await cadRoutes(ctx, { req, res, url, who }); if (r !== NEXT) return r; }
    { const r = await settingsRoutes(ctx, { req, res, url, parts, who }); if (r !== NEXT) return r; }
    { const r = await chatRoutes(ctx, { req, res, url, parts, who }); if (r !== NEXT) return r; }
    { const r = await sessionsRoutes(ctx, { req, res, url, parts, who }); if (r !== NEXT) return r; }
    } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
  };
  // The request handler never lets an error escape: an exception before the inner try (OIDC, a proxy, a bad header) answers 500 and the service keeps running (audit F02).
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(`request failed: ${req.method} ${String(req.url).slice(0, 120)}: ${e?.message ?? e}`);
      try { if (!res.headersSent) json(res, 500, { error: 'internal error' }); else res.destroy(); } catch { try { res.destroy(); } catch {} }
    });
  });
  // WebSockets (the terminal under /term/): only for an embedded app that offers `upgrade`, only for the signed-in person, and only from a
  // page on our own origin (a browser WebSocket carries the cookie, so without the Origin check any website could open a shell).
  server.on('upgrade', (req, socket, head) => {
    const refuse = (code, msg) => { try { socket.end(`HTTP/1.1 ${code} ${msg}\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${JSON.stringify({ error: msg })}`); } catch { socket.destroy(); } };
    socket.on('error', () => socket.destroy());
    let url; try { url = new URL(req.url, 'http://x'); } catch { return refuse(400, 'bad request target'); } // an uncaught throw here would take the whole service down (audit F02)
    const px = proxies.find((x) => x.upgrade && x.matches(url.pathname));
    if (!px) return refuse(404, 'not found');
    let who = tokenFor((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!who && oidc) { const u = oidc.userFrom(req); if (u) who = { user: u.user, kind: 'ui', cookie: true }; }
    if (!who) return refuse(401, 'unauthorized');
    if (who.kind !== 'ui') return refuse(403, 'embedded apps are for the signed-in user only');
    let ok = false; try { ok = new URL(req.headers.origin ?? '').host === req.headers.host; } catch {}
    if (!ok) return refuse(403, 'cross-origin request refused');
    px.upgrade(req, socket, head, url);
  });
  server.deliverResult = deliverResult;
  server.isSourcePrivate = isSourcePrivate;
  server.openProjectFor = openProjectFor;
  server.pipelineChat = pipelineChat; server.brainstorm = brainstorm; server.intakeRouter = intakeRouter;
  server.store = store; server.chat = chatMgr; server.nodes = nodes; server.documents = documents; server.sweepAsks = sweepAsks; server.on('close', () => { boardNotices?.stop(); if (ticker) clearInterval(ticker); if (expirer) clearInterval(expirer); documents?.closeAll(); });
  return server;
}
