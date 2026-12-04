// Routes: chat. Returns NEXT when the request is not one of these, so the next group is tried.
import { LIMITS as attachmentLimits } from '../../chat/attachments.mjs';
import { parseAuthorize } from '../../policy/admin-code.mjs';
import { join } from 'node:path';
import { NEXT } from './next.mjs';
import { overrideSaid } from '../../policy/overrides.mjs';
import { studentQuestion } from '../../chat/student-ask.mjs';
import { jobsNote } from '../../pipeline/jobs-tool.mjs';

export async function chatRoutes({ chat, chatPick, asks, attachments, elevation, adminCode, cache, send, settleAnswer, chatMgr, managerFor, registerDecision, json, body, grantFor, pipelineChat, pipeline, brainstorm, intakeRouter }, { req, res, url, parts, who }) {
      if (parts[0] === 'chat') {
        if (who.kind !== 'ui') return json(res, 403, { error: 'chat is for the signed-in user only' });
        if (parts[1] === 'answer' && req.method === 'POST') {
          const b = await body(req);
          // A pipeline card (core/pipeline/chat.mjs): its answer goes to the job runner, not to an engine.
          if (pipelineChat?.isCard(b.askId)) { try { const r = await pipelineChat.answer(String(b.askId), { choice: b.choice, text: b.text }, who.user); return json(res, 200, { ok: true, outcome: 'answered', text: r.text, delivered: true }); } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 300) }); } }
          if (!asks) return json(res, 404, { error: 'asks not configured' }); // The user answers a question or decides on a proposal
          try {
            const r = await asks.answer(String(b.askId ?? ''), { choice: b.choice, text: b.text }, who.user, registerDecision(res));
            const delivered = await settleAnswer(r, who.user);
            if(res.writableEnded)return;
            return json(res, 200, { ok: true, outcome: r.event.data.outcome, text: r.event.data.text, result: r.event.data.result ?? null, delivered });
          } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 200) }); }
        }
        if (!chatMgr) return json(res, 404, { error: 'chat not configured' });
        // ?document=<path> on state, upload, recover and cancel (and `document` in the send body) selects that document's own session; without it they are the main chat's.
        // ?project=<id> (and `project` in the send body) selects that project's own conversation the same way (core/projects/sessions.mjs).
        const docPath = url.searchParams.get('document'), projectId = url.searchParams.get('project');
        if (parts[1] === 'state' && req.method === 'GET') { try { return json(res, 200, { ...managerFor(who, docPath, projectId).status, pick: chatPick?.get(who.user) ?? null }); } catch (e) { return json(res, e.status ?? 500, { error: e.message }); } }
        // The picker's value ("Neon", "Neon · Private" or an engine by name), saved per user so every device shows and sends the same one (chat/chat-pick.mjs).
        if (parts[1] === 'pick') {
          if (!chatPick) return json(res, 404, { error: 'chat pick not configured' });
          if (req.method === 'GET') return json(res, 200, { pick: chatPick.get(who.user) });
          if (req.method === 'PUT') { try { const b = await body(req); return json(res, 200, { pick: chatPick.set(who.user, { runner: b?.runner, explicit: b?.explicit }, (chatMgr.runnerInfo ?? []).map((r) => r.id)) }); } catch (e) { return json(res, e.status ?? 500, { error: e.message }); } }
        }
        // The composer's / list: Neon's own commands, and the ones each engine CLI reported it accepts headless (names only; chat/commands.mjs).
        if (parts[1] === 'commands' && req.method === 'GET') return json(res, 200, chatMgr.listCommands?.() ?? { neon: [], engines: {} });
        if (parts[1] === 'send' && req.method === 'POST') {
          const { text, runner, attachments: attIds, clientContext, document, project, canAsk, studentAnswer } = await body(req);
          const inProject = project != null && project !== '';
          if (inProject && document != null) return json(res, 400, { error: 'A message goes to a document chat or a project conversation, not both.' });
          // `/authorize ...` is the user giving the admin code. It is handled HERE and goes no further: never to an engine, a transcript, the archive or a log. A Writing document
          // chat refuses it, and so does a shell with no admin code set (so the words are not forwarded as an ordinary message either).
          const auth = parseAuthorize(text);
          if (auth) {
            if (!elevation) return json(res, 404, { error: 'admin elevation is not configured' });
            if (document != null || inProject) return json(res, 400, { error: 'Admin authorization is only accepted in the main Neon chat, never in a document chat or a project conversation.' });
            if (auth.error) return json(res, 400, { error: auth.error });
            if (!adminCode?.isSet()) return json(res, 400, { error: 'No admin code is set, so there is nothing to authorize with. Set one on neon: node bin/admin-code.mjs set. Until then the Admin button works without a code.' });
            try {
              const st = grantFor({ scopes: [auth.scope], ...(auth.minutes != null ? { minutes: auth.minutes } : {}) }, auth.code, who);
              return json(res, 200, { ok: true, handled: 'authorize', text: `Authorized. Admin elevation is ON for ${Math.max(1, Math.round(st.remainingMs / 60000))} minutes (${st.scopes.join(' + ')}).`, elevation: st });
            } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 300), handled: 'authorize' }); }
          }
          // The user TYPING "override" (and nothing else) settles a private-data block in this conversation without hunting for a button: it answers the
          // waiting override card, or else takes this segment's private mark off. Only the signed-in user reaches this route; no engine's words do.
          const over = document == null && !attIds?.length ? overrideSaid(text) : null;
          if (over) {
            try {
              const mgr = inProject ? managerFor(who, null, project) : managerFor(who, null);
              const card = asks?.privateCard?.(mgr.session);
              if (card) {
                const r = await asks.answer(card.id, { choice: over.always && card.alt ? 'Alt' : 'Approve' }, who.user, registerDecision(res));
                await settleAnswer(r, who.user);
                if (res.writableEnded) return;
                return json(res, 202, { ok: true, handled: 'override', text: over.always && card.alt ? `Override: ${card.alt}.` : 'Override: allowed this once.' });
              }
              const jobCard = pipelineChat?.privateCard?.(mgr.session);
              if (jobCard) {
                await pipelineChat.override(jobCard, over.always, who.user);
                return json(res, 202, { ok: true, handled: 'override', text: over.always ? 'Override: not student data, and remembered for that repo.' : 'Override: not student data for this job.' });
              }
              if (mgr.seg?.student) {
                if (mgr.project?.local) return json(res, 409, { error: `${mgr.project.name} is set to private model only. Turn that off with the switch in its Work pane.`, code: 'student-data' });
                await mgr.studentSegment(false);
                return json(res, 202, { ok: true, handled: 'override', text: 'Override: this conversation is no longer marked as student data. Send your message again.' });
              }
            } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 300) }); }
          }
          // `/job <what>` and `/fix <what>` start pipeline work (core/pipeline/chat.mjs). Main chat only; the message shows in the conversation, and no engine gets it.
          const pl = /^\/(job|fix)\b\s*([\s\S]*)$/i.exec(String(text ?? '').trim());
          if (pl && document == null) {
            if (!pipelineChat) return json(res, 404, { error: 'The build pipeline is not running on this Neon.' });
            try {
              // In a project's conversation the work is in that project's repo: pass projectId + repo directly so the job's cards and Herdr workspace belong there.
              let what = pl[2], cmdOpts = {};
              const local = /direct-local|opencode|private/i.test(String(runner ?? '')) || !!managerFor(who, null)?.isStudent;
              if (inProject) {
                const mgrP = managerFor(who, null, project), p = mgrP.project;
                if (p) {
                  if (String(what).trim()) what = `${String(what).trim()}\n\n(Project ${p.name}: work in the repo ${p.home.path} on ${p.home.device}.)`;
                  cmdOpts = { session: mgrP.session, repo: p.home.path, projectId: p.id, local: local || !!p.local || !!mgrP.isStudent };
                }
              } else {
                cmdOpts = { local };
              }
              const id = await pipelineChat.command(pl[1].toLowerCase(), what, who.user, cmdOpts);
              // What the owner starts is how the intake decision model learns (intake-router.mjs outcome); never from a student or private chat.
              try { intakeRouter?.outcome('started', { lane: pl[1].toLowerCase(), text: pl[2], local: !!cmdOpts.local }); } catch (e) { console.log(`intake: ${e.message}`); }
              return json(res, 202, { ok: true, handled: 'pipeline', job: id });
            }
            catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 300) }); }
          }
          // `/brainstorm <topic>` opens a brainstorm thread (core/pipeline/brainstorm.mjs); while one is open, main-chat messages go to its thinker.
          // A message sent while the chat is on a private or local engine marks the thread as touching student data: local models only from then on.
          if (document == null && !inProject && brainstorm) {
            const said = String(text ?? '').trim(), bs = /^\/brainstorm\b\s*([\s\S]*)$/i.exec(said);
            const local = /direct-local|opencode|private/i.test(String(runner ?? '')) || !!managerFor(who, null)?.isStudent;
            try {
              if (bs) { const job = await brainstorm.start(bs[1], who.user, { local }); try { intakeRouter?.outcome('started', { lane: 'brainstorm', text: bs[1], local }); } catch {} return json(res, 202, { ok: true, handled: 'brainstorm', job }); }
              if (brainstorm.active() && said && (!said.startsWith('/') || brainstorm.handles(said))) return json(res, 202, await brainstorm.message(said, who.user, { local, attachments: Array.isArray(attIds) ? attIds : [] }));
              if (brainstorm.active() && /^\/student(\s+on)?$/i.test(said)) await brainstorm.markLocal(); // and the chat marks its segment, below
            } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 300) }); }
          }
          // `/chat <message>` goes to the chat as it is, and never to the intake decider.
          const direct = document == null && !inProject ? /^\/chat\s+([\s\S]+)$/i.exec(String(text ?? '').trim()) : null, msg = direct ? direct[1] : text;
          try {
            if (document != null && (typeof document !== 'object' || Array.isArray(document))) throw Object.assign(new Error('Invalid Writing document context.'), { status: 400 });
            const mgr = inProject ? managerFor(who, null, project) : managerFor(who, document?.path ?? (document != null ? '\0' : null)); // a document object without a usable path is refused, never sent to the main chat
            // Suggest mode (intake-router.mjs): before the chat answers, the decision model may add a private note for the engine, so it can
            // ask whether to start a job, quick fix or brainstorm. It waits at most a few seconds; the user never sees the note.
            const plain = document == null && !inProject && !direct && typeof text === 'string' && text.trim() && !text.trim().startsWith('/') && !attIds?.length;
            const intakeNote = plain && intakeRouter ? await intakeRouter.noteFor(text, { user: who.user }).catch(() => null) : null;
            // The pipeline's jobs that matter now (running, waiting on a card, or ended in the last few hours): every main-chat turn
            // gets a short private line about them, so the engine knows a job exists and can look at it (pipeline_jobs) when asked.
            let pipeNote = null; if (document == null && !inProject && pipeline?.control) { try { pipeNote = jobsNote(pipeline.control); } catch {} }
            const note = [pipeNote, intakeNote].filter(Boolean).join('\n') || null;
            // Ask instead of lock (chat/student-ask.mjs): the screen shows two buttons and sends the message again with the answer.
            const ids = Array.isArray(attIds) ? attIds : [];
            if (studentAnswer === 'no' || studentAnswer === 'yes') { for (const id of ids) if (attachments?.get(id)?.student !== false) attachments.mark(id, { student: studentAnswer === 'yes' }); }
            else if (canAsk && document == null) {
              const klass = (mgr.runnerInfo ?? []).find((r) => r.id === runner)?.klass ?? null;
              const q = studentQuestion({ text: String(msg ?? ''), runner, klass, files: ids.map((id) => attachments?.get(id)), marked: !!mgr.isStudent });
              if (q) return json(res, 409, { error: q.question, needsAnswer: q.why, ...(q.files ? { files: q.files } : {}) });
            }
            const sent = await mgr.send(msg, { user: who.user, runner, clientContext, ...(document != null ? { document } : {}), ...(note ? { note } : {}), ...(studentAnswer === 'no' ? { notStudent: true } : {}), attachments: ids });
            // The intake decider (core/pipeline/intake-router.mjs) reads a main-chat message after it was sent. Shadow: it only logs its answer (and skips
            // a message going to a local model, so it never competes with that chat for the local model's one slot). Live: it may stop the reply and start a lane.
            if (plain) {
              const localRunner = /direct-local|opencode|private/i.test(String(runner ?? ''));
              if (intakeRouter) intakeRouter.handle(text, { user: who.user, localRunner, local: localRunner || !!mgr.isStudent, cancel: async () => mgr.cancel() }).catch((e) => console.log(`intake: ${e.message}`));
              else if (!localRunner) pipeline?.intake?.shadow(text, { user: who.user });
            }
            return json(res, 202, sent);
          } catch (e) { return json(res, e.status ?? 500, { error: e.message, ...(e.code ? { code: e.code } : {}) }); }
        }
        // Attachments: same sign-in as /chat/send. POST /chat/upload?name=x with the raw file as the body; the file is kept under shell/data/uploads
        // and treated as possibly-student data until marked otherwise. GET shows it back (thumbnails), POST /chat/attachment/<id> {student:false} marks it.
        if (parts[1] === 'upload' && req.method === 'POST') {
          if (!attachments) return json(res, 404, { error: 'attachments not configured' });
          const cap = Math.max(attachmentLimits.image, attachmentLimits.pdf, attachmentLimits.text) + 1024, tooBig = { error: `That file is too large: the most Neon takes is ${Math.round(cap / 1048576)} MB (5 MB for an image).` };
          if (Number(req.headers['content-length'] ?? 0) > cap) { req.resume(); return json(res, 413, tooBig); }
          const chunks = []; let n = 0;
          for await (const c of req) { n += c.length; if (n <= cap) chunks.push(c); } // an over-long body is read and dropped (not buffered), so the answer below reaches the browser
          if (n > cap) return json(res, 413, tooBig);
          try { return json(res, 201, attachments.save({ bytes: Buffer.concat(chunks), name: url.searchParams.get('name') ?? 'file', session: managerFor(who, docPath, projectId).session, user: who.user })); } catch (e) { return json(res, e.status ?? 500, { error: e.message }); } // a file belongs to the session it was attached in
        }
        if (parts[1] === 'attachment' && parts[2]) {
          if (!attachments) return json(res, 404, { error: 'attachments not configured' });
          const m = attachments.get(parts[2]);
          if (!m) return json(res, 404, { error: 'That upload is gone.' });
          if (req.method === 'GET') { // the bytes come back as inert data: never sniffed, never framed, only images inline
            const inline = m.kind === 'image';
            res.writeHead(200, { 'content-type': m.mime === 'text/plain' ? 'text/plain; charset=utf-8' : m.mime, 'content-length': m.size, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${m.name.replace(/"/g, '')}"` });
            return res.end(attachments.read(m));
          }
          try {
            if (req.method === 'POST') { const b = await body(req); return json(res, 200, attachments.mark(m.id, { student: b.student })); }
            if (req.method === 'DELETE') return json(res, 200, { removed: attachments.discard(m.id) });
          } catch (e) { return json(res, e.status ?? 500, { error: e.message }); }
        }
        if (parts[1] === 'recover' && req.method === 'POST') {
          try { return json(res, 200, await managerFor(who, docPath, projectId).recover()); }
          catch (e) { return json(res, e.status ?? 500, { error: e.message }); }
        }
        if (parts[1] === 'cancel' && req.method === 'POST') { try { if (!docPath && !projectId && brainstorm?.cancel()) return json(res, 200, { cancelled: true, brainstorm: true }); return json(res, 200, { cancelled: managerFor(who, docPath, projectId).cancel() }); } catch (e) { return json(res, e.status ?? 500, { error: e.message }); } }
        return json(res, 404, { error: 'not found' });
      }
  return NEXT;
}
