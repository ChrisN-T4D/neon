import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api.js';
import GoalsReview from './GoalsReview.jsx';

const KIND = (t) => (t.startsWith('Rubric · ') ? 'Rubric' : (t.match(/^(Concern|Question|Point|Needs source|Checked|Summary|Suggestion|Grammar|APA|Clear writing|Analysis):/) || [])[1] || 'Note');
const RUB = (t) => (t.match(/^Rubric · (.+?) \(([\d.]+)\/([\d.]+)\):\s*/s) || null);
const BODY = (t) => (RUB(t) ? t.slice(RUB(t)[0].length) : t.replace(/^[A-Za-z ]+:\s*/, ''));
const ago = (iso) => { const s = (Date.now() - new Date(iso)) / 1000; return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : new Date(iso).toLocaleString(); };

export default function Rail({ onIntegrity, workspace, onOpen, onJump, presence, lastDone, onFocusRev, passList, onUndo, path, notes, revs, events, steer, recap, onSteer, onSeen, onFocus, onChanged }) {
  const [tab, setTab] = useState(workspace === 'grade' ? 'grade' : 'notes');
  useEffect(() => { setTab(workspace === 'grade' ? 'grade' : 'notes'); }, [workspace]);
  const open = events.filter((e) => e.type === 'question').length;
  return (
    <aside className="rail">
      <nav>
        {(workspace === 'grade' ? [['grade', 'Score sheet'], ['integrity', 'Integrity'], ['notes', 'Notes'], ['batch', 'Batch'], ['activity', 'Activity']] : [['notes', 'Notes'], ['chat', 'Chat'], ['outline', 'Outline'], ['activity', 'Activity']]).map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}{k === 'notes' && <i>{notes.filter((n) => !n.resolved).length}</i>}{k === 'activity' && open > 0 && <i className="q">{open}</i>}</button>
        ))}
      </nav>
      {tab === 'integrity' ? <Integrity path={path} onJump={onJump} onNotes={onIntegrity} /> : tab === 'batch' ? <Batch onOpen={onOpen} /> : tab === 'grade' ? <Grade path={path} events={events} onJump={onJump} /> : tab === 'chat' ? <Chat key={path} path={path} events={events} onSteer={onSteer} /> : tab === 'outline' ? <Outline path={path} notes={notes} revs={revs} onJump={onJump} onSteer={onSteer} /> : tab === 'notes' ? <Notes path={path} notes={notes} revs={revs} onFocus={onFocus} onFocusRev={onFocusRev} onChanged={onChanged}  goScore={workspace === 'grade' ? () => setTab('grade') : undefined} /> : <Activity presence={presence} passList={passList} onUndo={onUndo} events={events} steer={steer} recap={recap} onSteer={onSteer} onSeen={onSeen} />}
    </aside>
  );
}

// The "Suggestion: reason" note that goes with a pending change: same paragraph, and its anchored text covers the change.
function reasonFor(g, notes) {
  const cands = notes.filter((n) => KIND(n.text) === 'Suggestion' && !n.resolved && n.paragraph === g.paragraph);
  const key = [g.del, g.ins].filter(Boolean);
  return cands.find((n) => key.every((k) => n.anchor.includes(k))) || cands.find((n) => key.some((k) => n.anchor.includes(k))) || (cands.length === 1 ? cands[0] : null);
}

function Notes({ path, notes, revs, onFocus, onFocusRev, onChanged, goScore }) {
  const [filter, setFilter] = useState('open');
  const [kind, setKind] = useState('all');
  const [replying, setReplying] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const groups = groupRevs(revs).map((g) => ({ ...g, note: reasonFor(g, notes) }));
  const attached = new Set(groups.map((g) => g.note?.id).filter(Boolean));
  const list = notes.filter((n) => !attached.has(n.id)).filter((n) => (filter === 'all' || !n.resolved) && (kind === 'all' || KIND(n.text) === kind));
  const kinds = ['all', ...new Set(notes.map((n) => KIND(n.text)))];
  const doit = async (body) => { setBusy(true); try { await api.act(path, body); await onChanged(); } catch (e) { alert(`Could not do that (${e.status}): ${e.body?.error || ''}`); } setBusy(false); };
  return (
    <div className="scroll">
      {revs.length > 0 && (
        <section>
          <h3>Suggested changes <i>{groupRevs(revs).length}</i></h3>
          {groups.map((g) => (
            <div className="card rev" key={g.ids.join('-')} onClick={() => onFocusRev(g)}>
              <div className="meta"><b>{g.author}</b> · {g.label} · ¶{g.paragraph} · {ago(g.date)}</div>
              {g.del && <div className="quote del">{g.del}</div>}
              {g.ins && <div className="quote ins">{g.ins}</div>}
              {g.note && <div className="text">{g.note.text.replace(/^Suggestion:\s*/, '')}</div>}
              <div className="row" onClick={(e) => e.stopPropagation()}><button disabled={busy} onClick={() => doit({ action: 'accept', ids: g.ids })}>Accept</button>
                <button disabled={busy} onClick={() => doit({ action: 'reject', ids: g.ids })}>Reject</button></div>
            </div>))}
        </section>)}
      <div className="filters"><span className="meta">Show</span>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k}>{k}</option>)}</select>
        <select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="open">open</option><option value="all">all</option></select>
        <span className="count">{list.length} shown</span>
      </div>
      {list.length === 0 && <p className="empty">No notes yet.</p>}
      {list.map((n) => (
        <div key={n.id} className={`card note k-${KIND(n.text).replace(' ', '')} ${n.resolved ? 'done' : ''}`} onClick={() => onFocus(n)}>
          <div className="meta"><span className="kind">{RUB(n.text) ? `Rubric · ${RUB(n.text)[1]} ${RUB(n.text)[2]}/${RUB(n.text)[3]}` : KIND(n.text)}</span> {n.author} · ¶{n.paragraph} · {ago(n.date)}</div>
          {KIND(n.text) !== 'Suggestion' && <div className="quote">“{n.anchor}”</div>}
          <div className="text">{BODY(n.text)}</div>
          {/Suggested deduction/.test(n.text) && <div className="meta" style={{ color: '#b45309' }} onClick={(e) => { e.stopPropagation(); goScore?.(); }}><b>Accept or reject this deduction in the Score sheet →</b></div>}
          {n.replies > 0 && <div className="meta">{n.replies} repl{n.replies > 1 ? 'ies' : 'y'}</div>}
          <div className="row" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => { setReplying(replying === n.id ? null : n.id); setText(''); }}>Reply</button>
            <button disabled={busy} onClick={() => doit({ action: 'resolve', id: n.id, resolved: !n.resolved })}>{n.resolved ? 'Reopen' : 'Resolve'}</button>
          </div>
          {replying === n.id && (
            <div className="reply" onClick={(e) => e.stopPropagation()}>
              <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
              <button disabled={busy || !text.trim()} onClick={async () => { await doit({ action: 'reply', id: n.id, text }); setReplying(null); }}>Send</button>
            </div>)}
        </div>))}
    </div>
  );
}

// A replacement is stored as a deletion followed by an insertion; show it as one card that is decided as one.
function groupRevs(revs) {
  const out = [];
  for (let i = 0; i < revs.length; i++) {
    const a = revs[i], b = revs[i + 1];
    if (a.type === 'Delete' && b && b.type === 'Insert' && b.author === a.author && b.paragraph === a.paragraph) { out.push({ ids: [a.id, b.id], author: a.author, paragraph: a.paragraph, ptext: a.ptext, date: a.date, label: 'replace', del: a.text, ins: b.text }); i++; }
    else if (a.type === 'Delete') out.push({ ids: [a.id], author: a.author, paragraph: a.paragraph, ptext: a.ptext, date: a.date, label: 'delete', del: a.text });
    else out.push({ ids: [a.id], author: a.author, paragraph: a.paragraph, ptext: a.ptext, date: a.date, label: 'insert', ins: a.text.replace(/^\r/, '') });
  }
  return out;
}

const LABEL = { grade_started: '▶ Grading started', grade_stage: 'Step', grade_done: '✓ Grade ready', experts_done: '✓ Experts done', pass_done: '✓ Finished', suggestion_created: 'Suggestion', pass_undone: 'Pass undone', mode_changed: 'Mode', paused: 'You paused', resumed: 'You resumed', human_message: 'You said', human_message_delivered: 'It read your message', blocked: 'Held (paused)', plan: 'Plan', thought_summary: 'Thinking (summary)', reading: 'Reading', tool_call: 'Tool', note_created: 'Comment', question: 'Question', pass_done: 'Pass finished', error: 'Problem', human_saved: 'You saved', human_action: 'You' };

function Activity({ presence, passList, onUndo, events, steer, recap, onSteer, onSeen }) {
  const [msg, setMsg] = useState('');
  const plan = [...events].reverse().find((e) => e.type === 'plan');
  const feed = events.filter((e) => e.type !== 'plan' && !(e.type === 'tool_call' && /^doc_(settings|comments)$/.test(e.tool)));
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [events.length]);
  const lastDone = [...events].reverse().find((e) => e.type === 'pass_done');
  const lastDone0 = lastDone;
  return (
    <div className="scroll">
      {presence === 'finished' && lastDone0 && (
        <div className="finished"><b>✓ Finished: the assistant is no longer working</b>
          <div>{lastDone0.summary}</div><div className="meta">{ago(lastDone0.at)}</div></div>)}
      {presence === 'working' && <div className="working"><b>● Working…</b> <span className="meta">use Pause above to stop it at its next step</span></div>}
      {recap.total > 0 && (
        <div className="recap away"><b>While you were away</b>
          <div>{recap.notes} note{recap.notes === 1 ? '' : 's'} added{recap.passes.length ? `, ${recap.passes.length} pass${recap.passes.length === 1 ? '' : 'es'} finished` : ''}{recap.problems ? `, ${recap.problems} problem${recap.problems === 1 ? '' : 's'}` : ''}.</div>
          {recap.questions.map((q) => <div key={q.id} className="ask">Waiting on you: {q.question}</div>)}
          <div className="row"><button onClick={onSeen}>Mark as caught up</button></div></div>)}
      <div className="steer">
        <div className="row">
          {steer.paused ? <button className="go" onClick={() => onSteer('resume')}>Resume</button> : <button onClick={() => onSteer('pause')}>Pause</button>}
          <span className="meta">{steer.paused ? 'Paused: it stops at its next step.' : 'Running'}{steer.pending ? ` · ${steer.pending} message${steer.pending > 1 ? 's' : ''} waiting for it` : ''}</span>
        </div>
        <div className="reply"><textarea rows={2} placeholder="Tell the assistant something (it reads this at its next step)…" value={msg} onChange={(e) => setMsg(e.target.value)} />
          <button disabled={!msg.trim()} onClick={() => { onSteer('message', msg); setMsg(''); }}>Send</button></div>
      </div>
      {passList.length > 0 && (
        <section><h3>Passes</h3>
          {passList.slice(0, 3).map((p, i) => (
            <div className="pass" key={p.id}>
              <div><b>{p.author.replace('Assistant ', '')}</b> <span className="meta">{ago(p.started)} · {Object.entries(p.counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'no writes'}{p.undone ? ' · undone' : p.finished ? '' : ' · running'}</span></div>
              {p.summary && <div className="meta">{p.summary}</div>}
              {i === 0 && !p.undone && <button onClick={() => onUndo(p.id)}>Undo this pass</button>}
            </div>))}
        </section>)}
      {lastDone && presence !== 'finished' && <div className="recap"><b>Where it left off</b><div>{lastDone.summary}</div><div className="meta">{ago(lastDone.at)}</div></div>}
      {plan && (
        <section className="plan"><h3>Plan <span className="meta">{ago(plan.at)}</span></h3>
          <ol>{plan.steps.map((s, i) => <li key={i} className={s.status}><span>{s.status === 'done' ? '✓' : s.status === 'doing' ? '▸' : s.status === 'skipped' ? '–' : '○'}</span> {s.step}</li>)}</ol></section>)}
      <h3>Live</h3>
      {feed.length === 0 && <p className="empty">Nothing yet. Events appear here as the assistant works.</p>}
      {feed.map((e) => (
        <div key={e.id} className={`ev ev-${e.type}`}>
          <span className="t">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
          <b>{LABEL[e.type] || e.type}</b>
          <span> {e.summary || e.question || e.message || e.text || e.mode || (e.type === 'note_created' ? `${e.kind || ''} on ¶${e.paragraph ?? ''} “${(e.anchor || '').slice(0, 50)}”` : '') || (e.type === 'tool_call' ? e.tool : '') || (e.type === 'reading' ? (e.what || `¶${e.from}–${e.to}`) : '')}</span>
        </div>))}
      <div ref={end} />
    </div>
  );
}

// One finding. Clicking jumps to the exact citation (or rule hit); clicking again moves to its next occurrence.
function CheckRow({ c, rules, onJump }) {
  const [n, setN] = useState(0);
  const occ = rules ? [{ paragraph: c.paragraph, needle: c.needle, nth: c.nth }] : c.occurrences;
  const go = () => { const o = occ[n % occ.length]; onJump(o.paragraph, o.needle, o.nth); setN(n + 1); };
  if (rules) return (<div className="card chkrow" onClick={go}><div className="meta">{c.rule} · ¶{c.paragraph}</div><div className="quote">{c.snippet}</div></div>);
  return (
    <div className="card chkrow" onClick={go} title="Click to jump to this citation; click again for the next one">
      <b>{c.cite}</b> <span className="meta">{occ.length > 1 ? `${(n % occ.length) + 1} of ${occ.length} · ` : ''}¶{occ[n % occ.length].paragraph}{c.library_years ? ` · library has ${c.library_years.join(', ')}` : ''}</span>
      {c.matches?.map((m) => (<div className="meta lib" key={m.key} onClick={(e) => e.stopPropagation()}>{m.authors}: {m.title.slice(0, 90)}{m.title.length > 90 ? '…' : ''} <a href={m.zotero_url}>Open in Zotero</a></div>))}
    </div>
  );
}

function Outline({ path, notes, revs, onJump, onSteer }) {
  const [heads, setHeads] = useState(null);
  const [chk, setChk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState('not_in_library');
  const [queued, setQueued] = useState('');
  useEffect(() => { api.outline(path).then(setHeads).catch(() => setHeads([])); }, [path, notes.length, revs.length]);
  const ask = (h) => {
    const t = prompt(`What should the assistant do with "${h.text}"?`, 'Review this section for gaps, unsupported claims, and house-rule problems; leave notes.');
    if (!t) return;
    onSteer('message', `TASK for section "${h.text}" (paragraphs ${h.i}-${h.end}): ${t}. Use doc_section to read it.`);
    setQueued(h.text);
  };
  const runCheck = async () => { setBusy(true); try { setChk(await api.check(path)); } catch (e) { alert(`Check failed (${e.status})`); } setBusy(false); };
  const rows = !chk ? [] : view === 'rules' ? chk.rule_hits : chk.citations.filter((c) => view === 'before_2016' ? c.year < 2016 : c.status === view);
  return (
    <div className="scroll">
      <h3>Sections</h3>
      {!heads && <p className="empty">Loading…</p>}
      {heads?.map((h) => (
        <div key={h.i} className={`sec lvl${Math.min(h.level, 3)}`}>
          <button className="stitle" onClick={() => onJump(h.i, h.text)} title={`paragraphs ${h.i}-${h.end}`}>{h.text}</button>
          {h.notes > 0 && <i title="open notes in this section">{h.notes}</i>}
          {h.changes > 0 && <i className="chg" title="tracked changes in this section">{h.changes}</i>}
          {h.level > 1 && <button className="ask" onClick={() => ask(h)} title="Give the assistant a task for this section">Ask…</button>}
        </div>))}
      {queued && <p className="meta">Task for "{queued}" queued. The assistant reads it at its next step; if none is running, start one and it will see it.</p>}
      <h3>Checks</h3>
      <button onClick={runCheck} disabled={busy}>{busy ? 'Checking…' : 'Check citations and house rules'}</button>
      {chk && (
        <div className="chk">
          <p className="meta">{chk.summary.citations} citations found · {chk.summary.in_library} in the library snapshot · {chk.summary.rule_hits} house-rule hits. {chk.caveat}</p>
          <div className="filters">
            {[['not_in_library', `Not in library ${chk.summary.not_in_library}`], ['year_mismatch', `Year differs ${chk.summary.year_mismatch}`], ['before_2016', `Before 2016 ${chk.summary.before_2016}`], ['rules', `House rules ${chk.summary.rule_hits}`]].map(([k, l]) => <button key={k} className={view === k ? 'on2' : ''} onClick={() => setView(k)}>{l}</button>)}
          </div>
          {rows.map((c, i) => <CheckRow key={`${view}-${i}`} c={c} rules={view === 'rules'} onJump={onJump} />)}
          {rows.length === 0 && <p className="empty">None.</p>}
        </div>)}
    </div>
  );
}

const ST = { pending: 'waiting for end of chat', dry_run: 'planned (Zotero not connected)', added: 'added to Zotero', exists: 'already in Zotero', failed: 'failed' };

function Chat({ path, events, onSteer }) {
  const [msg, setMsg] = useState('');
  const [sending,setSending] = useState(false);
  const sendMessage = async () => {
    if (sending || busy || !msg.trim()) return;
    const text=msg; setSending(true);setErr('');
    try { const result=await onSteer('message',text); if(result?.ok===false) throw new Error(result.error || 'Could not send'); setMsg(current=>current===text?'':current); }
    catch(e) { setErr(e.message || 'Could not send'); } finally { setSending(false); }
  };
  const [ups, setUps] = useState([]);
  const [zs, setZs] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const fileRef = useRef(null);
  const end = useRef(null);
  const refresh = () => api.uploads(path).then(setUps).catch(() => {});
  useEffect(() => { refresh(); api.zoteroStatus().then(setZs).catch(() => {}); }, [path]);
  const evKey = events.filter((e) => ['upload_received', 'zotero_added', 'zotero_failed', 'zotero_planned', 'chat_ended'].includes(e.type)).length;
  useEffect(() => { refresh(); }, [evKey]);
  const convo = events.filter((e) => ['human_message', 'assistant_message', 'upload_received', 'chat_ended', 'zotero_added', 'zotero_failed', 'zotero_planned'].includes(e.type));
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [convo.length]);
  const attach = async (files) => {
    setErr('');
    for (const f of files) { setBusy(`Uploading ${f.name}…`); try { await api.uploadPdf(path, f); } catch (e) { setErr(`${f.name}: ${e.body?.error || e.status}`); } }
    setBusy(''); refresh();
  };
  const endChat = async () => {
    const pending = ups.filter((u) => ['pending', 'dry_run', 'failed'].includes(u.status)).length;
    if (!confirm(`End this chat? The conversation is saved with your documents${pending ? `, and ${pending} PDF${pending > 1 ? 's are' : ' is'} sent to your Zotero library` : ''}.`)) return;
    setBusy('Ending chat…'); setErr('');
    try { await api.endChat(path); } catch (e) { setErr(`Could not end the chat (${e.status})`); }
    setBusy(''); refresh();
  };
  const who = (e) => (e.type === 'human_message' ? 'You' : (e.author?.match(/\((.*)\)/) || [])[1] || 'Assistant');
  return (
    <div className="chat">
      <div className="scroll">
        {convo.length === 0 && <p className="empty">Say something to the assistant, or attach a PDF. When you end the chat, the conversation is saved with your documents and any attached PDFs go to your Zotero library.</p>}
        {convo.map((e) => e.type === 'human_message' || e.type === 'assistant_message' ? (
          <div key={e.id} className={`bubble ${e.type === 'human_message' ? 'me' : 'it'}`}><div className="meta">{who(e)}</div>{e.text}</div>
        ) : (
          <div key={e.id} className="sysline">{e.type === 'upload_received' ? `Attached: ${e.name}${e.duplicate ? ' (already attached)' : ''}` : e.type === 'chat_ended' ? `Chat ended (${e.reason})${e.transcript ? ` · transcript saved: ${e.transcript.split('/').slice(-2).join('/')}` : ''}${e.transcriptError ? ' · transcript NOT saved' : ''}` : e.type === 'zotero_added' ? `Zotero: ${e.status === 'exists' ? 'already in library' : 'added'} · ${e.title || e.name}` : e.type === 'zotero_planned' ? `Zotero (dry run): would add ${e.name}` : `Zotero failed: ${e.name} · ${e.error}`}</div>
        ))}
        <div ref={end} />
      </div>
      {ups.length > 0 && (
        <div className="ups">
          {ups.map((u) => (<div key={u.id} className={`up ${u.status}`}><b>{u.name}</b><span className="meta">{ST[u.status] || u.status}{u.doi ? ` · ${u.doi}` : ''}{u.error ? ` · ${u.error}` : ''}</span></div>))}
        </div>)}
      {zs && <div className="meta zs">{zs.live ? `Zotero: connected → ${zs.library}, collection "${zs.collection}"` : 'Zotero is not connected yet: ending a chat will only plan the additions (dry run).'}</div>}
      {err && <div className="status err">{err}</div>}
      <div className="compose">
        <textarea rows={2} placeholder="Message the assistant…" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && msg.trim()) { sendMessage(); } }} />
        <div className="row">
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { attach([...e.target.files]); e.target.value = ''; }} />
          <button onClick={() => fileRef.current.click()}>Attach PDF</button>
          <button className="go" disabled={sending || !!busy || !msg.trim()} onClick={sendMessage}>{sending ? 'Sending…' : 'Send'}</button>
          <span className="grow" />
          <button className="end-chat" disabled={!!busy} onClick={endChat}>{busy || 'End chat'}</button>
        </div>
      </div>
    </div>
  );
}

function Grade({ path, events, onJump }) {
  const [reviewMode, setReviewMode] = useState('rubric');
  const [info, setInfo] = useState(null);
  const [cfg, setCfg] = useState({ assignment: '', rubric: '', max_points: 100 });
  const [setup, setSetup] = useState(false);
  const [err, setErr] = useState('');
  const [drafts, setDrafts] = useState({});
  const [refBusy, setRefBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const load = () => api.gradeInfo(path).then((i) => { setInfo(i); setCfg(i.config); setDirty(false); if (!i.config.rubric) setSetup(true); }).catch(() => {});
  // the setup is saved as you edit it, so it is there (and inherited) when you move to the next paper
  useEffect(() => { if (!dirty) return; const t = setTimeout(() => { api.saveGradeConfig(path, cfg).then(() => setDirty(false)).catch(() => {}); }, 700); return () => clearTimeout(t); }, [cfg, dirty]);
  const edit = (c) => { setCfg(c); setDirty(true); };
  useEffect(() => { load(); }, [path]);
  const sig = events.filter((e) => ['grade_started', 'grade_done', 'grade_overruled', 'error'].includes(e.type)).length;
  useEffect(() => { if (sig) load(); }, [sig]);
  const lastStart = [...events].reverse().find((e) => e.type === 'grade_started');
  const stages = events.filter((e) => e.type === 'grade_stage' && (!lastStart || e.at >= lastStart.at));
  const running = info?.running;
  const run = async () => { setErr(''); try { await api.saveGradeConfig(path, cfg); await api.runGrade(path); setSetup(false); load(); } catch (e) { setErr(e.body?.error || `Could not start (${e.status})`); } };
  const rec = info?.record;
  const runRefs = async () => { setRefBusy(true); setErr(''); try { const refs = await api.refcheck(path); setInfo({ ...info, refs }); } catch (e) { setErr(e.body?.error || `Reference check failed (${e.status})`); } setRefBusy(false); };
  const decideIt = async (c, decision, reason) => { try { setInfo({ ...info, record: await api.decide(path, { criterion: c.criterion, decision, reason: reason || '' }) }); } catch (e) { alert(e.body?.error || 'Could not save'); } };
  const apply = async (c) => { const d = drafts[c.criterion]; if (!d) return; try { setInfo({ ...info, record: await api.overrule(path, { criterion: c.criterion, points: Number(d.points), reason: d.reason || '' }) }); setDrafts({ ...drafts, [c.criterion]: undefined }); } catch (e) { alert(e.body?.error || `Could not save (${e.status})`); } };
  const modePicker = <label>Review method <select value={reviewMode} onChange={(e) => setReviewMode(e.target.value)}><option value="rubric">Assignment and rubric</option><option value="goals">Goals-based critique</option></select></label>;
  if (reviewMode === 'goals') return <div className="scroll">{modePicker}<GoalsReview key={path} path={path} events={events} onJump={onJump} /></div>;
  const feedback = rec ? [rec.comments_to_student, rec.necessary_revisions.length ? 'Necessary revisions:\n' + rec.necessary_revisions.map((x) => `- ${x}`).join('\n') : '', rec.other_revisions.length ? 'To strengthen:\n' + rec.other_revisions.map((x) => `- ${x}`).join('\n') : ''].filter(Boolean).join('\n\n') : '';
  return (
    <div className="scroll">
      {modePicker}
      {info?.student && <div className="local-note">Student document: processed only by the local model on this network. Nothing is sent to a cloud model.</div>}
      <div className="row"><button className="go" disabled={running} onClick={run}>{running ? 'Grading…' : rec ? 'Grade again' : 'Grade with local model'}</button><button onClick={() => setSetup(!setup)}>{setup ? 'Hide' : 'Assignment and rubric'}</button></div>
      {setup && (
        <div className="gsetup">
          <RubricLoader onLoaded={(rub, f) => edit({ ...cfg, rubric: rub.text, max_points: rub.total, rubric_source: { file: f, name: rub.name, criteria: rub.criteria } })} />
          {cfg.inherited && !dirty && <div className="meta">Using the setup from the other papers in this folder. Change it here and it carries to the next paper.</div>}
          {cfg.rubric_source && <div className="meta"><b>{cfg.rubric_source.name}</b>: {cfg.rubric_source.criteria.length} criteria, loaded from {cfg.rubric_source.file.split('/').pop()}</div>}
          <label>Assignment prompt<textarea rows={3} value={cfg.assignment} onChange={(e) => edit({ ...cfg, assignment: e.target.value })} /></label>
          <label>Rubric (criteria with points)<textarea rows={6} value={cfg.rubric} onChange={(e) => edit({ ...cfg, rubric: e.target.value })} /></label>
          <label>Maximum points <input type="number" value={cfg.max_points} onChange={(e) => edit({ ...cfg, max_points: e.target.value })} /></label>
        </div>)}
      {err && <div className="status err">{err}</div>}
      {running && <Stages current={stages.at(-1)} />}
      {!rec && !running && <p className="empty">No grade yet. Add the rubric, then run the local model. It leaves its rubric notes in the document and fills in the scores here. You can overrule any score.</p>}
      {rec && (<>
        <div className="gtotal"><b>{rec.total} / {rec.max_points}</b>{rec.total !== rec.total_llm && <span className="meta"> model said {rec.total_llm}; you changed it</span>}{rec.pending > 0 ? <span className="meta" style={{ color: '#b45309' }}> · {rec.pending} suggested deduction{rec.pending > 1 ? 's' : ''} to review</span> : <span className="meta"> · all deductions reviewed</span>}<div className="meta">graded {new Date(rec.graded_at).toLocaleString()} · {rec.seconds}s · {rec.words} words{rec.source === 'import' ? ' · imported from the old batch-grader' : rec.source !== 'llm' ? ` · scored by ${rec.source} (the model scorer was unavailable; check these)` : ''}</div></div>
        <h3>Criteria</h3>
        {rec.criteria.map((c) => {
          const d = drafts[c.criterion];
          return (
            <div className={`card crit ${c.override ? 'over' : ''} ${c.max - c.points > 0.001 && !c.override && !c.decision ? 'pend' : ''}`} key={c.criterion}>
              <div className="critHead"><b>{rec.criteria.indexOf(c) + 1}. {c.criterion}</b>
                <span className="pts"><input type="number" step="0.5" min="0" max={c.max} value={d ? d.points : (c.override ? c.override.points : c.points)} onChange={(e) => setDrafts({ ...drafts, [c.criterion]: { ...(d || {}), points: e.target.value } })} /> / {c.max}</span></div>
              {c.max - c.points > 0.001 && !c.override && (<div className="meta" style={{ margin: '4px 0' }}>
                <b>Suggested deduction −{Math.round((c.max - c.points) * 100) / 100}</b>{c.decision === 'accepted' ? ' · accepted' : c.decision === 'rejected' ? ' · rejected (full points restored)' : ' · waiting for your decision'}{' '}
                <button disabled={c.decision === 'accepted'} onClick={() => decideIt(c, 'accepted')}>Accept</button> <button disabled={c.decision === 'rejected'} onClick={() => { const why = window.prompt('Why are you rejecting this deduction? (optional, but it helps the grader learn)', ''); if (why !== null) decideIt(c, 'rejected', why); }}>Reject</button>{c.decision && <> <button onClick={() => decideIt(c, 'suggested')}>Undo</button></>}</div>)}
              {c.second && c.max - c.points > 0.001 && !c.override && (<div className="meta" style={{ margin: '2px 0 4px', padding: '3px 6px', borderLeft: `3px solid ${c.second.verdict === 'disagree' ? '#b45309' : c.second.verdict === 'agree' ? '#15803d' : '#94a3b8'}` }}>
                <b>Second look: {c.second.verdict === 'disagree' ? (c.second.basis === 'note' ? 'disagrees: it conflicts with your scoring note' : 'disagrees with this deduction') : c.second.verdict === 'agree' ? 'agrees' : 'not sure'}.</b> {c.second.reason}
                {c.second.quotes.map((q, k) => <div className="quote" key={k} onClick={() => onJump(0, q.quote.slice(0, 60))} style={{ cursor: 'pointer' }}>“{q.quote.slice(0, 140)}” <span className="meta">¶{q.paragraph}</span></div>)}</div>)}
              {c.override && <div className="meta">Overruled by {c.override.by}: model gave {c.points}. {c.override.reason}</div>}
              {c.decision === 'rejected' && !c.override && (c.credit || Date.now() - new Date(c.decided?.at || 0) < 120000)
                ? (c.credit ? <><div className="text">{c.credit.comment}</div>{c.credit.next_step && <div className="text" style={{ marginTop: 3 }}><b>Next step:</b> {c.credit.next_step}</div>}</> : <div className="meta">Rewriting this comment for full credit…</div>)
                : <><div className="text">{c.comment}</div>
              {c.next_step && <div className="text" style={{ marginTop: 3 }}><b>Next step:</b> {c.next_step}</div>}</>}
              {c.restored_from != null && <div className="meta" style={{ margin: '2px 0 4px', padding: '3px 6px', borderLeft: '3px solid #15803d' }}><b>Deduction withdrawn.</b> The first grader had given {c.restored_from}/{c.max}, but that conflicted with your own scoring note, so full credit stands.</div>}
              {(c.evidence || []).map((ev, k) => <div className="quote" key={k} onClick={() => onJump(0, ev.quote.slice(0, 60))} style={{ cursor: 'pointer' }}>“{ev.quote.slice(0, 140)}” <span className="meta">¶{ev.paragraph}: {ev.note}</span></div>)}
              {c.quote && <div className="quote" onClick={() => onJump(0, c.anchor || c.quote.slice(0, 60))} style={{ cursor: 'pointer' }}>“{c.quote.slice(0, 160)}”{c.anchored ? '' : ' (not found exactly in the paper)'}</div>}
              {d && (<div className="reply"><input placeholder="Why? (kept with the grade)" value={d.reason || ''} onChange={(e) => setDrafts({ ...drafts, [c.criterion]: { ...d, reason: e.target.value } })} /><button onClick={() => apply(c)}>Save</button><button onClick={() => setDrafts({ ...drafts, [c.criterion]: undefined })}>Cancel</button></div>)}
            </div>);
        })}
        <h3>Feedback to the student</h3>
        <pre className="fb">{feedback || '(none)'}</pre>
        <div className="row"><button onClick={() => navigator.clipboard?.writeText(feedback)}>Copy feedback</button></div>
      </>)}
      {rec && <SendPanel path={path} rec={rec} />}
      {rec && <Calibration path={path} rec={rec} />}
      <ExpertsPanel path={path} experts={info?.experts} running={running} onDone={load} />
      <RefCheck refs={info?.refs} busy={refBusy} onRun={runRefs} onJump={onJump} />
      <StyleCheck path={path} />
    </div>
  );
}

const STEPS = [['extract', 'Reading the paper'], ['sections', 'Section checks (APA, grammar, coherence)'], ['integrity', 'Integrity checks'], ['final', 'Final evaluation'], ['rubric', 'Rubric scoring'], ['evidence', 'Finding evidence across the whole paper'], ['second', 'Second look at each deduction'], ['voice', 'Writing comments to the student'], ['expert', 'Expert comments (grammar, APA, clear writing)'], ['notes', 'Writing the notes into the paper']];
// current = { stage, index, of, pass, seconds }. Steps before the current one are done, the current one shows its detail.
function Stages({ current, name }) {
  const at = current ? Math.max(0, STEPS.findIndex(([k]) => k === (current.stage === 'start' ? 'extract' : current.stage))) : 0;
  const detail = current?.stage === 'expert' && current.of ? `${current.pass || ''} · part ${current.index} of ${current.of}` : current?.stage === 'sections' && current.of ? (current.index ? `section ${current.index} of ${current.of}${current.pass ? ` · ${current.pass}` : ''}` : `${current.of} section${current.of > 1 ? 's' : ''} found`) : '';
  return (
    <div className="stages">
      {name && <div className="meta">{name}</div>}
      {STEPS.map(([k, label], i) => (
        <div key={k} className={`step ${i < at ? 'done' : i === at ? 'now' : ''}`}><span className="dot">{i < at ? '✓' : i === at ? '▸' : '○'}</span> {label}{i === at && detail ? <span className="meta"> · {detail}</span> : null}{i === at && current?.seconds != null ? <span className="meta"> · {current.seconds}s in</span> : null}</div>
      ))}
    </div>
  );
}

function Batch({ onOpen }) {
  const [list, setList] = useState([]);
  const [active, setActive] = useState(null);   // batch id being watched
  const [b, setB] = useState(null);
  const [wizard, setWizard] = useState(false);
  const load = () => api.batches().then(setList).catch(() => {});
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const tick = async () => { try { const x = await api.batchGet(active); if (!stop) setB(x); } catch (e) { /* keep last */ } };
    tick(); const t = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [active]);
  if (wizard) return <Wizard onCancel={() => setWizard(false)} onStarted={(id) => { setWizard(false); setActive(id); load(); }} />;
  if (active && b) return <Queue b={b} onBack={() => { setActive(null); setB(null); load(); }} onOpen={onOpen} />;
  return (
    <div className="scroll">
      <div className="local-note">Batch grading runs on the local model only, one paper at a time. Nothing is sent to a cloud model.</div>
      <div className="row"><button className="go" onClick={() => setWizard(true)}>Start batch grading</button></div>
      <h3>Earlier batches</h3>
      {list.length === 0 && <p className="empty">None yet.</p>}
      {list.map((x) => (
        <div key={x.id} className="card" onClick={() => setActive(x.id)}>
          <b>{x.name}</b> <span className="chip">{x.state}</span>
          <div className="meta">{x.counts.done} graded · {x.counts.queued} waiting · {x.counts.failed} failed · {new Date(x.created).toLocaleString()}</div>
        </div>))}
    </div>
  );
}

function Queue({ b, onBack, onOpen }) {
  const n = b.items.length; const done = b.items.filter((i) => i.status === 'done').length;
  const secs = b.items.filter((i) => i.seconds).map((i) => i.seconds); const avg = secs.length ? secs.reduce((a, c) => a + c, 0) / secs.length : 0;
  const waiting = b.items.filter((i) => i.status === 'queued' || i.status === 'running').length;
  const eta = avg && b.state === 'running' ? Math.round((avg * waiting) / 60) : null;
  const act = (a) => api.batchControl(b.id, a).catch((e) => alert(e.body?.error || e.status));
  const cur = b.current && { stage: b.current.stage, index: b.current.sub, of: b.current.of, pass: b.current.pass, seconds: Math.round((Date.now() - new Date(b.current.started)) / 1000) };
  return (
    <div className="scroll">
      <div className="row"><button onClick={onBack}>← Batches</button><span className="grow" /><span className={`chip ${b.state === 'running' ? 'live' : b.state === 'paused' ? 'warn' : ''}`}>{b.state}</span></div>
      <h3>{b.name}</h3>
      <div className="bar"><div style={{ width: `${(done / n) * 100}%` }} /></div>
      <div className="meta">{done} of {n} graded{eta != null ? ` · about ${eta} min left` : ''}{b.note ? ` · ${b.note}` : ''}</div>
      <div className="row">
        {b.state === 'running' && <button onClick={() => act('pause')}>Pause after this paper</button>}
        {b.state === 'paused' && <button className="go" onClick={() => act('resume')}>Resume</button>}
        {['running', 'paused'].includes(b.state) && <button onClick={() => confirm('Skip everything that has not started?') && act('cancel')}>Cancel the rest</button>}
        {b.items.some((i) => i.status === 'failed') && <button onClick={() => act('retry-failed')}>Retry failed</button>}
      </div>
      {b.state === 'running' && b.current && <Stages current={cur} name={`Now: ${b.current.name}`} />}
      <h3>Papers</h3>
      {b.items.map((i) => (
        <div key={i.path} className={`qrow ${i.status}`}>
          <span className="qs">{{ done: '✓', failed: '✗', running: '▸', queued: '○', skipped: '–' }[i.status]}</span>
          <span className="qn">{i.name.replace(/\.docx$/i, '')}{i.previous ? ' (graded before)' : ''}</span>
          <span className="meta">{i.status === 'done' ? `${i.total}/${i.max}${i.refs && (i.refs.not_found || i.refs.missing) ? ` ⚠ refs ${i.refs.not_found + i.refs.missing}` : ''}` : i.status === 'failed' ? i.error : i.status === 'running' ? 'grading…' : ''}</span>
          {['done', 'failed'].includes(i.status) && <button onClick={() => onOpen(i.path)}>Open</button>}
        </div>))}
    </div>
  );
}

// The setup conversation: the grader asks for the class folder, the assignment and the rubric before anything starts.
function Wizard({ onCancel, onStarted }) {
  const [msgs, setMsgs] = useState([{ from: 'bot', text: 'Let\'s set up this batch. Which folder holds the class\'s papers?' }]);
  const [step, setStep] = useState('folder');
  const [d, setD] = useState({ folder: null, count: 0, assignment: '', rubric: '', max_points: 100, refcheck: false, experts: true, rubric_source: null });
  const [dir, setDir] = useState('Grading'); const [items, setItems] = useState(null);
  const [text, setText] = useState(''); const [saved, setSaved] = useState([]); const [saveAs, setSaveAs] = useState(''); const [busy, setBusy] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length, step]);
  useEffect(() => { if (step === 'folder') { setItems(null); api.ls(dir).then((r) => setItems(r.items)).catch(() => setItems([])); } }, [dir, step]);
  useEffect(() => { if (step === 'rubric') api.rubrics().then(setSaved).catch(() => {}); }, [step]);
  const say = (from, t, next) => { setMsgs((m) => [...m, { from, text: t }]); if (next) setStep(next); };
  const docs = (items || []).filter((i) => !i.dir);
  const guessPoints = (r) => { const n = [...r.matchAll(/\(?\b(\d+(?:\.\d+)?)\s*(?:points?|pts?)\b/gi)].map((m) => Number(m[1])); return n.length ? n.reduce((a, c) => a + c, 0) : 100; };
  const start = async () => { setBusy(true); try { if (saveAs.trim()) await api.saveRubric({ name: saveAs.trim(), rubric: d.rubric, max_points: d.max_points }); const b = await api.batchCreate({ folder: d.folder, name: d.folder.split('/').pop(), config: { assignment: d.assignment, rubric: d.rubric, max_points: d.max_points, refcheck: d.refcheck, experts: d.experts ? ['grammar', 'apa', 'clarity'] : [], rubric_source: d.rubric_source } }); onStarted(b.id); } catch (e) { say('bot', `I could not start it: ${e.body?.error || e.status}`); } setBusy(false); };
  return (
    <div className="chat">
      <div className="scroll">
        {msgs.map((m, i) => <div key={i} className={`bubble ${m.from === 'me' ? 'me' : 'it'}`}>{m.from === 'bot' && <div className="meta">Grader</div>}{m.text}</div>)}
        {step === 'folder' && (<div className="wiz">
          <div className="meta">{dir}</div>
          {dir !== 'Grading' && <button onClick={() => setDir(dir.split('/').slice(0, -1).join('/'))}>← up</button>}
          {!items && <p className="empty">Loading…</p>}
          {(items || []).filter((i) => i.dir).map((i) => <button key={i.path} className="wrow" onClick={() => setDir(i.path)}>▸ {i.name}</button>)}
          {docs.length > 0 && <button className="go" onClick={() => { setD({ ...d, folder: dir, count: docs.length }); say('me', `${dir.split('/').pop()} (${docs.length} papers)`); say('bot', 'What was the assignment? Paste the prompt the students received (or skip).', 'assignment'); }}>Use this folder ({docs.length} papers)</button>}
          {items && docs.length === 0 && <div className="meta">No .docx papers directly in this folder.</div>}
        </div>)}
        {step === 'assignment' && (<div className="wiz"><textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Assignment prompt…" />
          <div className="row"><button className="go" onClick={() => { setD({ ...d, assignment: text }); say('me', text.trim() ? text.slice(0, 300) : '(skipped)'); say('bot', 'Now the rubric. Load the rubric CSV you exported from Canvas (best, so it matches Canvas exactly), or paste it, or pick one you saved.', 'rubric'); setText(''); }}>Next</button></div></div>)}
        {step === 'rubric' && (<div className="wiz">
          <RubricLoader onLoaded={(rub, f) => { setText(rub.text); setD({ ...d, max_points: rub.total, rubric_source: { file: f, name: rub.name, criteria: rub.criteria } }); }} />
          {d.rubric_source && <div className="meta"><b>{d.rubric_source.name}</b>: {d.rubric_source.criteria.length} criteria, {d.max_points} points, loaded from {d.rubric_source.file.split('/').pop()}. You can still edit the text below.</div>}
          {saved.length > 0 && <div className="saved"><span className="meta">Saved rubrics:</span> {saved.map((r) => <button key={r.name} onClick={() => { setText(r.rubric); setD({ ...d, max_points: r.max_points }); }}>{r.name}</button>)}</div>}
          <textarea rows={9} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Content and accuracy (10 points): …" />
          <input placeholder="Save this rubric as… (optional)" value={saveAs} onChange={(e) => setSaveAs(e.target.value)} />
          <div className="row"><button className="go" disabled={!text.trim()} onClick={() => { const mp = d.rubric_source ? d.max_points : d.max_points !== 100 ? d.max_points : guessPoints(text); setD({ ...d, rubric: text, max_points: d.rubric_source ? d.max_points : mp }); say('me', text.slice(0, 300) + (text.length > 300 ? '…' : '')); say('bot', `How many points is the assignment worth? I added up the rubric and got ${mp}.`, 'points'); setText(''); }}>Next</button></div></div>)}
        {step === 'points' && (<div className="wiz"><input type="number" value={d.max_points} onChange={(e) => setD({ ...d, max_points: e.target.value })} />
          <div className="row"><button className="go" onClick={() => { say('me', `${d.max_points} points`); say('bot', `Ready: ${d.count} papers from ${d.folder}, graded one after another by the local model. Each paper gets rubric notes in the margin and a score sheet you can overrule. You can pause any time.`, 'confirm'); }}>Next</button></div></div>)}
        {step === 'confirm' && (<div className="wiz"><label className="chk"><input type="checkbox" checked={d.experts} onChange={(e) => setD({ ...d, experts: e.target.checked })} /> Expert comments in the margin: grammar, APA and clear writing (adds about 1 to 3 minutes per paper)</label><label className="chk"><input type="checkbox" checked={d.refcheck} onChange={(e) => setD({ ...d, refcheck: e.target.checked })} /> Also check each paper's references online (only the reference list entries are sent to Crossref and OpenAlex, never the paper's text)</label><div className="row"><button className="go" disabled={busy} onClick={start}>{busy ? 'Starting…' : `Start grading ${d.count} papers`}</button><button onClick={onCancel}>Cancel</button></div></div>)}
        <div ref={end} />
      </div>
      {step !== 'confirm' && <div className="compose"><div className="row"><span className="grow" /><button onClick={onCancel}>Cancel setup</button></div></div>}
    </div>
  );
}

const RST = { verified: ['✓', 'found'], likely: ['✓', 'probably found'], check: ['?', 'close match, details differ'], not_found: ['✗', 'not found'], web: ['·', 'web page, not looked up'], lookup_failed: ['!', 'lookup failed, try again'] };
function RefCheck({ refs, busy, onRun, onJump }) {
  const s = refs?.summary;
  const bad = refs?.references?.filter((x) => ['not_found', 'check', 'lookup_failed'].includes(x.status)) || [];
  return (
    <div className="refcheck">
      <h3>Reference check</h3>
      <div className="meta">Looks up each entry in the reference list online (Crossref, OpenAlex). Only the reference entries are sent, never the paper's text.</div>
      <div className="row"><button disabled={busy} onClick={onRun}>{busy ? 'Checking…' : refs ? 'Check again' : 'Check references'}</button></div>
      {refs && !refs.found && <p className="empty">No reference list found in this paper (no "References" heading).</p>}
      {s?.total > 0 && (<>
        <div className="refsum"><b>{s.verified + s.likely}</b> of {s.total} found{s.not_found ? <> · <b className="bad">{s.not_found} not found</b></> : null}{s.check ? <> · <b className="warn">{s.check} to check</b></> : null}{s.cited_but_not_listed ? <> · <b className="bad">{s.cited_but_not_listed} cited but not listed</b></> : null}{s.uncited ? <> · {s.uncited} listed, never cited</> : null}</div>
        <div className="meta">{refs.caveat}</div>
        {bad.map((x) => (
          <div key={x.paragraph} className={`card refrow ${x.status}`} onClick={() => onJump(x.paragraph, x.text.slice(0, 60))}>
            <div><span className="rs">{RST[x.status][0]}</span> <b>{x.parsed.authors.slice(0, 60)} ({x.parsed.year || 'n.d.'})</b> <span className="meta">{RST[x.status][1]}</span></div>
            <div className="quote">{x.text.slice(0, 200)}</div>
            {(x.match || x.closest) && <div className="meta">{x.match ? 'Matches' : 'Closest found'}: {(x.match || x.closest).title}{(x.match || x.closest).year ? ` (${(x.match || x.closest).year})` : ''}{(x.match || x.closest).doi ? <> · <a href={`https://doi.org/${(x.match || x.closest).doi}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>doi</a></> : null}</div>}
          </div>))}
        {refs.intext.filter((c) => !c.in_references).map((c) => (
          <div key={c.cite} className="card refrow not_found" onClick={() => onJump(c.paragraphs[0], c.needle || c.cite)}>
            <span className="rs">✗</span> <b>{c.cite}</b> <span className="meta">cited in the text but not in the reference list</span>
          </div>))}
        {bad.length === 0 && refs.intext.every((c) => c.in_references) && <p className="meta">Every reference was found, and every citation in the text has an entry in the list.</p>}
      </>)}
    </div>
  );
}

function StyleCheck({ path }) {
  const [rep, setRep] = useState(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { setRep(null); setErr(''); }, [path]);
  const run = async () => { setBusy(true); setErr(''); try { setRep(await api.styleCompare(path)); } catch (e) { setErr(e.body?.error || `Could not compare (${e.status})`); } setBusy(false); };
  const fmt = (x) => (typeof x === 'number' ? Math.round(x * 10) / 10 : x);
  return (
    <div className="refcheck">
      <h3>Writing style vs their baseline</h3>
      <div className="meta">Compares this paper with the student's own baseline document (in a <b>_baselines</b> folder next to the papers) and with the class's baselines. Everything stays on this machine. A prompt for a conversation, never evidence of misconduct.</div>
      <div className="row"><button disabled={busy} onClick={run}>{busy ? 'Comparing…' : rep ? 'Compare again' : 'Compare with baseline'}</button></div>
      {err && <div className="status err">{err}</div>}
      {rep && (<>
        <div className={`stylebox ${rep.reading.level}`}><b>{rep.reading.text}</b>
          <div className="meta">Distance to own baseline {rep.own_distance}; the typical other student's baseline is {rep.median_other_distance} away. Baseline file: {rep.baseline_file}.{rep.closest_other ? ` Closest baseline belongs to "${rep.closest_other.id}".` : ''}</div></div>
        {rep.differences.length > 0 && <><h3>Biggest differences</h3>{rep.differences.map((d) => <div key={d.k} className="diffrow"><b>{d.label}</b>: {fmt(d.paper)} here vs {fmt(d.baseline)} in the baseline {d.unit && <span className="meta">({d.unit})</span>}</div>)}</>}
        {rep.function_word_differences.length > 0 && <div className="meta" style={{ marginTop: 6 }}>Everyday words used very differently: {rep.function_word_differences.map((x) => `"${x.word}" ${fmt(x.paper)} vs ${fmt(x.baseline)} per 100 words`).join('; ')}.</div>}
        {rep.differences.length === 0 && <p className="meta">No single measure stands out against their baseline.</p>}
        <div className="meta">Words compared: {rep.words.paper} in the paper, {rep.words.baseline} in the baseline.</div>
        {rep.warnings.map((w, i) => <div key={i} className="meta warnb">• {w}</div>)}
      </>)}
    </div>
  );
}

const ICAT = { peer_match: ['Shared wording', '#dc2626'], source_match: ['Matches a source', '#9333ea'], paste_format: ['Formatting', '#d97706'], document: ['Document', '#7c3aed'], vague_claim: ['No source named', '#2563eb'], reference: ['Reference', '#be185d'], wording: ['Wording patterns', '#64748b'] };
function Integrity({ path, onJump, onNotes }) {
  const [rep, setRep] = useState(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [off, setOff] = useState({}); const [facts, setFacts] = useState(false);
  const [cfg, setCfg] = useState({ extra_folders: [] }); const [src, setSrc] = useState(null); const [pick, setPick] = useState(null); const [settings, setSettings] = useState(false);
  const loadSettings = () => { api.integrityConfig(path).then(setCfg).catch(() => {}); api.sourcesInfo().then(setSrc).catch(() => {}); };
  useEffect(() => { loadSettings(); }, [path]);
  useEffect(() => { if (!src?.job?.running) return; const t = setInterval(() => api.sourcesInfo().then(setSrc), 2000); return () => clearInterval(t); }, [src?.job?.running]);
  const saveExtra = async (folders) => { setCfg(await api.integrityConfig(path, folders)); };
  const saveSrcFolders = async (folders) => { await api.sourcesFolders(folders); loadSettings(); };
  const run = async () => { setBusy(true); setErr(''); try { const r = await api.integrity(path); setRep(r); onNotes?.(r.notes); } catch (e) { setErr(e.body?.error || `Could not run (${e.status})`); } setBusy(false); };
  useEffect(() => { setRep(null); onNotes?.([]); run(); }, [path]);
  const shown = rep?.notes.filter((n) => !off[n.category]) || [];
  const cats = rep ? [...new Set(rep.notes.map((n) => n.category))] : [];
  const f = rep?.facts; const dt = (x) => (x ? new Date(x).toLocaleString() : 'not recorded');
  return (
    <div className="scroll">
      <div className="local-note">Places that deserve a human look, with a comment on each. No score and no verdict: you decide what matters. Everything is checked on this machine{rep ? `, including against ${rep.compared_with} other paper${rep.compared_with === 1 ? '' : 's'} in this folder` : ''}.</div>
      <div className="row"><button disabled={busy} onClick={run}>{busy ? 'Checking…' : 'Check again'}</button><span className="meta">{rep ? `${rep.count} note${rep.count === 1 ? '' : 's'}` : ''}</span></div>
      {err && <div className="status err">{err}</div>}
      <h3 onClick={() => setSettings(!settings)} style={{ cursor: 'pointer' }}>What it compares against {settings ? '▾' : '▸'}</h3>
      <div className="meta">{rep ? `This folder, ${cfg.extra_folders.length} other folder${cfg.extra_folders.length === 1 ? '' : 's'}, and ${rep.sources_used || 0} source file${rep.sources_used === 1 ? '' : 's'}.` : ''}</div>
      {settings && (<div className="isettings">
        <b>Other folders of papers</b> <span className="meta">(earlier terms, other sections)</span>
        {cfg.extra_folders.map((f) => <div key={f} className="frow"><span>{f}</span><button onClick={() => saveExtra(cfg.extra_folders.filter((x) => x !== f))}>Remove</button></div>)}
        <div className="row"><button onClick={() => setPick('peer')}>Add a folder…</button></div>
        <b>Textbooks and readings</b> <span className="meta">(PDF, EPUB, Word, text; page numbers for PDFs)</span>
        {(src?.folders || []).map((f) => <div key={f} className="frow"><span>{f}</span><button onClick={() => saveSrcFolders(src.folders.filter((x) => x !== f))}>Remove</button></div>)}
        <div className="row"><button onClick={() => setPick('src')}>Add a folder…</button><button disabled={!src?.folders?.length || src?.job?.running} onClick={async () => { await api.sourcesBuild(); loadSettings(); }}>{src?.job?.running ? `Indexing ${src.job.done}/${src.job.total}…` : 'Index now'}</button></div>
        {src?.job?.running && <div className="meta">Reading {src.job.current}</div>}
        {src?.job?.errors?.length > 0 && <div className="meta warnb">{src.job.errors.slice(0, 3).join(' · ')}</div>}
        {src?.sources?.length > 0 && <div className="meta">{src.sources.length} indexed: {src.sources.slice(0, 6).map((x) => `${x.title} (${x.words.toLocaleString()} words)`).join('; ')}{src.sources.length > 6 ? '…' : ''}</div>}
        {pick && <FolderPick onCancel={() => setPick(null)} onPick={(f) => { if (pick === 'peer') saveExtra([...new Set([...cfg.extra_folders, f])]); else saveSrcFolders([...new Set([...(src?.folders || []), f])]); setPick(null); }} />}
      </div>)}
      {rep && cats.length > 0 && <div className="filters">{cats.map((c) => <label key={c} className="chk"><input type="checkbox" checked={!off[c]} onChange={() => setOff({ ...off, [c]: !off[c] })} /><i className="dotc" style={{ background: ICAT[c][1] }} /> {ICAT[c][0]}</label>)}</div>}
      {rep && rep.count === 0 && <p className="empty">Nothing stood out. That does not prove anything; it only means these particular checks found nothing to flag.</p>}
      {shown.map((n) => (
        <div key={n.id} className="card inote" style={{ borderLeftColor: ICAT[n.category][1] }} onClick={() => n.anchor && onJump(0, n.anchor)}>
          <div className="meta"><b className="num" style={{ background: ICAT[n.category][1] }}>{n.id}</b> {ICAT[n.category][0]}{n.words ? ` · ${n.words} words` : ''}</div>
          <div className="itext"><b>{n.title}</b></div>
          {n.anchor && <div className="quote">{n.anchor}</div>}
          <div className="text">{n.comment}</div>
        </div>))}
      {f && (<><h3 onClick={() => setFacts(!facts)} style={{ cursor: 'pointer' }}>Document facts {facts ? '▾' : '▸'}</h3>
        {facts && <table className="facts"><tbody>
          <tr><td>Author field</td><td>{f.author || 'not recorded'}</td></tr><tr><td>Last saved by</td><td>{f.last_saved_by || 'not recorded'}</td></tr>
          <tr><td>Created</td><td>{dt(f.created)}</td></tr><tr><td>Last saved</td><td>{dt(f.modified)}</td></tr>
          <tr><td>Editing time</td><td>{f.editing_minutes != null ? `${f.editing_minutes} min` : 'not recorded'}</td></tr><tr><td>Revisions</td><td>{f.revision ?? 'not recorded'}</td></tr>
          <tr><td>Application</td><td>{f.application || 'not recorded'}</td></tr><tr><td>Main font</td><td>{f.major_font === 'default' ? 'default' : f.major_font}{f.major_size && f.major_size !== 'default' ? `, ${Number(f.major_size) / 2} pt` : ''}</td></tr>
          <tr><td>Tracked changes / comments</td><td>{f.tracked_changes} / {f.comments}</td></tr></tbody></table>}</>)}
    </div>
  );
}

function FolderPick({ onPick, onCancel, exts, onFile, start }) {
  const [dir, setDir] = useState(start || ''); const [items, setItems] = useState(null);
  useEffect(() => { setItems(null); (dir ? api.ls(dir, exts) : Promise.all(['Documents', 'Grading'].map((d) => api.ls(d).then(() => ({ name: d, dir: true, path: d })).catch(() => null))).then((x) => ({ items: x.filter(Boolean) }))).then((r) => setItems(r.items)).catch(() => setItems([])); }, [dir]);
  return (
    <div className="modal"><div className="picker">
      <div className="ph"><h2>Choose a folder</h2><button onClick={onCancel}>Cancel</button></div>
      <div className="crumbs meta">{dir || 'Documents'}</div>
      {dir && <button onClick={() => setDir(dir.split('/').slice(0, -1).join('/'))}>← up</button>}
      {dir && !onFile && <div className="row"><button className="go" onClick={() => onPick(dir)}>Use this folder</button></div>}
      <ul>{(items || []).filter((i) => (onFile ? true : i.dir)).map((i) => <li key={i.path}><button onClick={() => (i.dir ? setDir(i.path) : onFile(i.path))}><span>{i.dir ? '▸ ' : ''}{i.name}</span></button></li>)}</ul>
      {items && items.length === 0 && <p className="empty">{onFile ? 'No folders or files of that kind here.' : 'No subfolders here.'}</p>}
    </div></div>
  );
}

/** "Load from a Canvas rubric file": pick the rubric CSV exported from Canvas, choose a rubric if the file has several, hand back the grader text and point total. */
const rubricText = (criteria, notes) => criteria.map((c, i) => `${c.name} (${c.max} points)${c.description ? `: ${c.description}` : ''}\n` + c.ratings.map((r) => `  - ${r.name || 'Level'} (${r.points} points)${r.description ? `: ${r.description}` : ''}`).join('\n') + ((notes[i] || '').trim() ? `\n  INSTRUCTOR'S SCORING NOTE for this criterion (follow it): ${notes[i].trim()}` : '')).join('\n\n');
function RubricLoader({ onLoaded }) {
  const [loaded, setLoaded] = useState(null); const [notes, setNotes] = useState([]); const [showNotes, setShowNotes] = useState(false);
  const apply = (rub, f, n) => { setLoaded({ rub, f }); onLoaded({ ...rub, text: rubricText(rub.criteria, n), notes: n }, f); };
  const [pick, setPick] = useState(false); const [list, setList] = useState(null); const [err, setErr] = useState(''); const [file, setFile] = useState('');
  const load = async (f) => { setPick(false); setErr(''); try { const r = await api.rubricCsv(f); setFile(f); if (r.rubrics.length === 1) { setNotes([]); apply(r.rubrics[0], f, []); setList(null); } else setList(r.rubrics); } catch (e) { setErr(e.body?.error || `Could not read it (${e.status})`); } };
  return (
    <div className="rloader">
      <div className="row"><button onClick={() => setPick(true)}>Load from a Canvas rubric file…</button><button onClick={() => load('Grading/rubrics_export.csv')} title="Grading/rubrics_export.csv">Use rubrics_export.csv</button></div>
      <div className="meta">The rubric CSV exported from Canvas (Rubrics → Export). Criteria, levels and points come straight from it.</div>
      {err && <div className="status err">{err}</div>}
      {list && <div className="saved"><span className="meta">Which rubric?</span>{list.map((x) => <button key={x.name} onClick={() => { setNotes([]); apply(x, file, []); setList(null); }}>{x.name} ({x.criteria.length} criteria, {x.total} pts)</button>)}</div>}
      {loaded && <div className="meta"><button onClick={() => setShowNotes(!showNotes)}>{showNotes ? 'Hide' : 'Add'} scoring notes per criterion</button> <span>(your own instructions to the grader, e.g. how strict to be on formatting)</span></div>}
      {loaded && showNotes && loaded.rub.criteria.map((c, i) => (
        <label key={i} className="gsetup" style={{ marginTop: 4 }}><span className="meta"><b>{c.name.slice(0, 70)}</b> ({c.max} pts)</span>
          <textarea rows={2} value={notes[i] || ''} placeholder={/format/i.test(c.name) ? 'e.g. Full credit unless formatting seriously gets in the way of reading or the word limit is exceeded; isolated slips get a comment only.' : 'Optional: how strict or lenient to be on this criterion'} onChange={(e) => { const n = [...notes]; n[i] = e.target.value; setNotes(n); apply(loaded.rub, loaded.f, n); }} /></label>))}
      {pick && <FolderPick start="Grading" exts="csv" onFile={load} onCancel={() => setPick(false)} />}
    </div>
  );
}

const EX = [['grammar', 'Grammar'], ['apa', 'APA (text)'], ['apa_format', 'APA (document format)'], ['clarity', 'Clear writing'], ['analysis', 'Analysis & critical thinking']];
function ExpertsPanel({ path, experts, running, onDone }) {
  const [cfg, setCfg] = useState(null); const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { api.expertsConfig().then(setCfg).catch(() => {}); }, []);
  const save = async (next) => { setCfg(next); try { setCfg(await api.expertsConfig(next)); } catch { /* keep local */ } };
  const run = async () => { setBusy(true); setErr(''); const which = EX.map(([k]) => k).filter((k) => cfg?.enabled?.[k]); try { await api.runExperts(path, which); } catch (e) { setErr(e.body?.error || `Could not start (${e.status})`); } setBusy(false); setTimeout(onDone, 1500); };
  if (!cfg) return null;
  return (
    <div className="refcheck">
      <h3>Expert comments</h3>
      <div className="meta">Five reviewers (four use the local model; the APA document-format check measures the .docx directly) leave comments in the paper, each on a quoted passage. They run with grading; use this to re-run them or to change what they look at.</div>
      <div className="filters">{EX.map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={!!cfg.enabled[k]} onChange={() => save({ ...cfg, enabled: { ...cfg.enabled, [k]: !cfg.enabled[k] } })} /> {l}</label>)}</div>
      {experts?.stats && experts.placed === 0 && <div className="meta warnb">{experts.stats.unreadable ? `The model's answer could not be read in ${experts.stats.unreadable} of ${experts.stats.passes} passes, so nothing was placed. Run it again.` : `No comments: the model looked at the paper in ${experts.stats.passes} passes and found nothing worth flagging.`}</div>}
      {experts && <div className="meta">Last run: {EX.map(([k, l]) => `${l} ${experts.counts?.[k] || 0}`).join(' · ')}{Object.values(experts.dropped || {}).some(Boolean) ? ` · ${Object.values(experts.dropped).reduce((a, c) => a + c, 0)} dropped because their quote was not in the paper` : ''}</div>}
      <div className="row"><button disabled={busy || running} onClick={run}>{running || busy ? 'Working…' : 'Run experts only'}</button><button onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Instructions'}</button></div>
      {err && <div className="status err">{err}</div>}
      {open && EX.map(([k, l]) => <label key={k} className="gsetup" style={{ marginTop: 4 }}><span className="meta">Extra guidance for the {l} expert</span><textarea rows={2} value={cfg.guidance[k] || ''} onChange={(e) => setCfg({ ...cfg, guidance: { ...cfg.guidance, [k]: e.target.value } })} onBlur={() => save(cfg)} placeholder={k === 'grammar' ? 'e.g. Ignore sentence fragments in headings.' : k === 'apa' ? 'e.g. This class uses APA 7 student-paper format.' : 'e.g. Be gentle with first-year writers.'} /></label>)}
    </div>
  );
}

function SendPanel({ path, rec }) {
  const [name, setName] = useState(''); const [busy, setBusy] = useState(false); const [out, setOut] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { api.graderPolicy().then((p) => setName(p.instructor_name || 'Instructor')).catch(() => {}); }, []);
  const go = async (force) => {
    setBusy(true); setErr(''); setOut(null);
    try { await api.graderPolicy({ instructor_name: name }); setOut(await api.exportFeedback(path, force)); }
    catch (e) { if (e.status === 409 && window.confirm(`${e.body?.error || 'Some deductions are undecided.'} Send anyway? Undecided deductions count as accepted.`)) return go(true); setErr(e.body?.error || `Could not export (${e.status})`); }
    setBusy(false);
  };
  return (
    <div className="refcheck">
      <h3>Send to the student</h3>
      <div className="meta">Makes two Word files in a Feedback folder next to the paper: the paper with every comment under your name, and a score sheet that explains each criterion, with your summary. Uses your decisions only: rejected deductions and comments you resolved are left out. The original paper is not changed.</div>
      <div className="row"><label className="chk">Comments appear as <input value={name} onChange={(e) => setName(e.target.value)} style={{ width: 150 }} /></label><button className="go" disabled={busy} onClick={() => go(false)}>{busy ? 'Writing…' : 'Make student files'}</button></div>
      {rec.pending > 0 && <div className="meta" style={{ color: '#b45309' }}>{rec.pending} suggested deduction{rec.pending > 1 ? 's are' : ' is'} not decided yet.</div>}
      {err && <div className="status err">{err}</div>}
      {out && <div className="status ok">Done: {out.comments} comments in the returned paper{out.left_out ? `, ${out.left_out} left out` : ''}.<br /><span className="meta">{out.dir}</span></div>}
    </div>
  );
}

function Calibration({ path, rec }) {
  const [d, setD] = useState(null); const [open, setOpen] = useState(false); const [drafts, setDrafts] = useState({}); const [busy, setBusy] = useState(null); const [note, setNote] = useState({});
  const load = () => api.calibration(path).then(setD).catch(() => {});
  useEffect(() => { load(); }, [path, rec.graded_at, rec.total]);
  const items = (d?.items || []).filter((x) => x.entries.some((e) => e.type !== 'accepted') || x.rule);
  const propose = async (idx) => { setBusy(idx); setNote({ ...note, [idx]: '' }); try { const r = await api.proposeRule(path, idx); setDrafts({ ...drafts, [idx]: r.rule }); if (!r.rule) setNote({ ...note, [idx]: r.note || 'The model could not find a general pattern in these reasons.' }); } catch (e) { setNote({ ...note, [idx]: e.body?.error || 'The local model did not answer.' }); } setBusy(null); };
  const save = async (idx, text) => { await api.saveRule(path, idx, text); setDrafts({ ...drafts, [idx]: undefined }); load(); };
  if (!items.length) return null;
  return (
    <div className="refcheck">
      <h3 onClick={() => setOpen(!open)} style={{ cursor: 'pointer' }}>Teach the grader from your decisions {open ? '▾' : '▸'}</h3>
      <div className="meta">{items.reduce((n, x) => n + x.entries.filter((e) => e.type !== 'accepted').length, 0)} corrections so far{items.some((x) => x.rule) ? ' · some rules active' : ''}. The grader never changes itself: it suggests a rule, you approve it, and it is added to this rubric for future grading.</div>
      {open && items.map((x) => (
        <div className="card" key={x.idx}>
          <b>{x.idx + 1}. {x.criterion}</b>
          {x.entries.filter((e) => e.type !== 'accepted').slice(-5).map((e, i) => <div className="meta" key={i}>{e.type === 'rejected' ? 'Rejected deduction' : `Changed ${e.model} → ${e.final}`} (of {e.max}){e.reason ? `: ${e.reason}` : ''}</div>)}
          {x.rule && drafts[x.idx] === undefined && <div className="text"><b>Active rule:</b> {x.rule} <button onClick={() => save(x.idx, '')}>Remove</button></div>}
          {drafts[x.idx] !== undefined && drafts[x.idx] !== '' && (<div className="reply"><textarea rows={3} value={drafts[x.idx]} onChange={(e) => setDrafts({ ...drafts, [x.idx]: e.target.value })} /><button className="go" onClick={() => save(x.idx, drafts[x.idx])}>Approve rule</button><button onClick={() => setDrafts({ ...drafts, [x.idx]: undefined })}>Discard</button></div>)}
          {note[x.idx] && <div className="meta">{note[x.idx]}</div>}
          <div className="row"><button disabled={busy === x.idx} onClick={() => propose(x.idx)}>{busy === x.idx ? 'Thinking…' : x.rule ? 'Suggest a better rule' : 'Suggest a rule'}</button></div>
        </div>))}
    </div>
  );
}
