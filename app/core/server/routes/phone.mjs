// Routes: the phone assistant (modules/phone). The phone gateway asks Neon questions (/phone/ask, the reply streams back as lines of JSON)
// and forwards the owner's taps on approval cards (/phone/answer). Only the phone gateway's own token (kind 'phone') reaches these.
import { NEXT } from './next.mjs';
import { savedRunner } from '../../chat/chat-pick.mjs';
import { overrideSaid } from '../../policy/overrides.mjs';

const READS = new Set(['read_file', 'list_dir', 'find_files', 'search_files', 'git_info', 'nc_ls', 'nc_cat']);

export async function phoneRoutes({ asks, json, body, chatMgr, chatPick, taps, settleAnswer, registerDecision }, { req, res, parts, who }) {
      if (parts[0] === 'phone') { // the phone assistant's questions: same Neon, same conversation; the reply streams back as lines of JSON
        if (who.kind !== 'phone') return json(res, 403, { error: 'for the phone assistant only' });
        // The owner's decision on an approval card, from a phone notification (`notification`) or the card the notification opens (`overlay`).
        // The shell trusts nothing in the request beyond the ids and the two words: it re-reads the stored card. A notification may only
        // Approve a `quick` card (the card text is short and plain); a `details` card must be approved on its own screen. Deny is always allowed.
        if (parts[1] === 'answer' && req.method === 'POST') {
          if (!asks) return json(res, 404, { error: 'asks not configured' });
          let b; try { b = await body(req, 4096); } catch { return json(res, 400, { error: 'bad request' }); }
          const askId = b?.askId, choice = b?.choice, via = b?.via;
          if (typeof askId !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(askId)) return json(res, 400, { error: 'bad askId' });
          if (choice !== 'Approve' && choice !== 'Deny') return json(res, 400, { error: 'choice must be Approve or Deny' });
          if (via !== 'notification' && via !== 'overlay') return json(res, 400, { error: 'via must be notification or overlay' });
          const card = asks.peek(askId);
          if (!card) return json(res, 404, { error: 'unknown question' });
          if (card.kind !== 'approval') return json(res, 403, { error: 'only approval cards can be answered from the phone' });
          if (choice === 'Approve' && via === 'notification' && card.mode !== 'quick') return json(res, 403, { error: 'this card has to be opened on the phone to approve it' });
          try {
            const r = await asks.answer(askId, { choice }, who.user, registerDecision(res));
            await settleAnswer(r);
            if(res.writableEnded)return;
            return json(res, 200, { ok: true, outcome: r.event.data.outcome, text: r.event.data.text, result: r.event.data.result ?? null });
          } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 200) }); }
        }
        if (!chatMgr) return json(res, 404, { error: 'for the phone assistant only' });
        if (parts[1] === 'ask' && req.method === 'POST') {
          const { text, runner } = await body(req);
          // "Override", said aloud, allows ONCE the newest waiting private-data card that only reads. A command, a change or "always" is answered on
          // a screen, where it can be seen. The reply names what was allowed.
          const over = overrideSaid(text) ? asks?.privateCard?.(chatMgr.session) ?? null : null;
          const say = (words) => { res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' }); res.end(`${JSON.stringify({ type: 'text', text: words })}\n${JSON.stringify({ type: 'done' })}\n`); };
          if (over && !READS.has(over.tool)) return say('That one runs or changes something, so approve it on the screen.');
          let finish; const done = new Promise((r) => { finish = r; }); const out = [];
          const tap = (sess, ev) => {
            if (sess !== chatMgr.session) return;
            if (ev.type === 'message' && ev.data?.role === 'assistant') out.push({ type: 'text', text: String(ev.data.text ?? '') });
            else if (ev.type === 'tool.call' && ev.data?.phase !== 'end') out.push({ type: 'tool', name: String(ev.data?.tool ?? '').slice(0, 60) });
            else if (ev.type === 'run.finished') { out.push({ type: 'done' }); finish(); } else if (ev.type === 'run.error') { out.push({ type: 'error', message: String(ev.data?.message ?? 'failed').slice(0, 200) }); finish(); }
          };
          taps.add(tap);
          // No runner from the gateway: the talk sheet answers with the same assistant the chat picker shows on every device (chat/chat-pick.mjs).
          let sent = {};
          if (over) {
            try {
              const r = await asks.answer(over.id, { choice: 'Approve' }, who.user, registerDecision(res));
              out.push({ type: 'text', text: `Override, allowed once: ${over.question}` });
              if ((await settleAnswer(r, who.user)) !== true) { out.push({ type: 'done' }); finish(); }
            } catch (e) { taps.delete(tap); return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 200) }); }
          } else try { sent = await chatMgr.send(text, { user: who.user, runner: runner ?? savedRunner(chatPick, who.user, chatMgr.runnerInfo), voice: true, clientContext: { surface: 'phone-app', os: 'android' } }); } catch (e) { taps.delete(tap); return json(res, e.status ?? 500, { error: e.message }); }
          res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
          if (sent.steered) { taps.delete(tap); res.write(JSON.stringify({ type: 'text', text: 'Neon is already working on something, so I passed that on to it.' }) + '\n' + JSON.stringify({ type: 'done', steered: true }) + '\n'); return res.end(); }
          const timer = setTimeout(() => { out.push({ type: 'error', message: 'Neon took too long' }); finish(); }, 180000);
          const flush = () => { while (out.length) res.write(JSON.stringify(out.shift()) + '\n'); };
          const iv = setInterval(flush, 150); req.on('close', () => { clearInterval(iv); clearTimeout(timer); taps.delete(tap); finish(); });
          await done; flush(); clearInterval(iv); clearTimeout(timer); taps.delete(tap); return res.end();
        }
        return json(res, 404, { error: 'not found' });
      }
  return NEXT;
}
