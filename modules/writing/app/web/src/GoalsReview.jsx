import React, { useEffect, useState } from 'react';
import * as api from './api.js';

export default function GoalsReview({ path, onJump, events = [] }) {
  const [goals, setGoals] = useState('');
  const [template, setTemplate] = useState(null);
  const [record, setRecord] = useState(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    api.goalReview(path).then((r) => { if (live) { setGoals(r.config.goals); setTemplate(r.config.template || null); setRecord(r.record); setRunning(r.running); setLoaded(true); } }).catch((e) => { if (live) setError(e.body?.error || 'Could not load review goals.'); });
    return () => { live = false; };
  }, [path]);
  useEffect(() => {
    if (!running) return;
    let live = true;
    const timer = setInterval(async () => {
      try { const r = await api.goalReview(path); if (live) { setRecord(r.record); setRunning(r.running); if (!r.running && r.error) setError(r.error); } }
      catch { if (live) setError('Could not refresh review status.'); }
    }, 1500);
    return () => { live = false; clearInterval(timer); };
  }, [running, path]);
  const save = async (start) => {
    setBusy(true); setError(''); setSaved('');
    try {
      await api.saveGoalReview(path, { goals, template });
      if (start) { await api.runGoalReview(path); setRunning(true); }
      else setSaved('Goals saved for this paper and the next papers in this folder.');
    } catch (e) { setError(e.body?.error || 'Could not save or start the review.'); }
    finally { setBusy(false); }
  };
  const attachTemplate = async (file) => {
    if (!file) return;
    setBusy(true); setError(''); setSaved('');
    try { const t = await api.extractGoalTemplate(path, file); setTemplate(t); }
    catch (e) { setError(e.body?.error || 'Could not read the template.'); }
    finally { setBusy(false); }
  };
  const lastStart = [...events].reverse().find((e) => e.type === 'grade_started' && e.author === 'Goals critique (local model)');
  const progress = [...events].reverse().find((e) => e.type === 'grade_stage' && e.author === 'Goals critique (local model)' && (!lastStart || e.at >= lastStart.at));
  const changed = record && (record.goals !== goals.trim() || JSON.stringify(record.template || null) !== JSON.stringify(template));
  const feedback = record && [record.summary, 'Strengths:\n' + record.strengths.join('\n'), 'Next steps:\n' + record.next_steps.join('\n')].join('\n\n');
  return <div>
    <h3>Goals-based critique</h3>
    <p>Tell Neon what you want the paper to accomplish. The local model reviews those goals and adds passage comments. This review does not assign a score.</p>
    <label>Review goals<textarea rows={6} maxLength={8000} disabled={!loaded || running || busy} value={goals} onChange={(e) => { setGoals(e.target.value); setSaved(''); }} placeholder="For example: connect theory to the case, support interpretations with evidence, and explain alternative perspectives." /></label>
    <label>Expected template (optional)<input type="file" accept=".docx,.pdf,.txt,.md" disabled={!loaded || running || busy} onChange={(e) => { attachTemplate(e.target.files[0]); e.target.value = ''; }} /></label>
    {template && <div><p>{template.name} · {template.text.length.toLocaleString()} characters extracted</p><details><summary>Preview template text</summary><pre className="fb">{template.text}</pre></details><button disabled={running || busy} onClick={() => { setTemplate(null); setSaved(''); }}>Remove template</button></div>}
    <p className="meta">Template text is reviewed locally alongside your goals. Save goals to reuse both for the next papers in this folder.</p>
    <div className="row"><button disabled={!loaded || busy || running} onClick={() => save(false)}>Save goals</button><button className="go" disabled={!loaded || !goals.trim() || busy || running} onClick={() => save(true)}>{running ? 'Reviewing with local model…' : record ? 'Review again' : 'Review with local model'}</button></div>
    {saved && <p className="meta">{saved}</p>}
    {running && <p role="status">{progress?.summary || 'Starting review…'} Passage comments appear after the full review.</p>}
    {error && <p className="status err" role="alert">{error}</p>}
    {record && <section>
      <div className="meta">Reviewed {new Date(record.reviewed_at).toLocaleString()} · {record.placed} comments in document · {record.words} words · {record.seconds}s</div>
      {changed && <p className="meta">This result uses earlier goals or a different template. Run a new review to use your changes.</p>}
      <details><summary>Goals used for this review</summary><pre className="fb">{record.goals}</pre></details>
      <h3>Overall assessment</h3><p>{record.summary}</p>
      <h3>Strengths</h3><ul>{record.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul>
      <h3>Next steps</h3><ol>{record.next_steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
      <button onClick={() => navigator.clipboard?.writeText(feedback)}>Copy critique</button>
      <h3>Passage comments</h3>
      {record.comments.map((c, i) => <div className="card" key={i}><b>{c.kind === 'strength' ? 'Strength' : 'Revision'}</b>{c.panel_only ? <span className="meta"> · shown here only</span> : <span className="meta"> · {c.threaded ? 'in document thread' : 'in document'}</span>}<button className="quote" onClick={() => onJump(c.paragraph, c.quote)}>“{c.quote}”</button><p>{c.comment}</p></div>)}
      {(record.dropped > 0 || record.missed > 0) && <p className="meta">{record.dropped} comments omitted because their quotes could not be verified; {record.missed} comments shown here only because they could not be placed.</p>}
    </section>}
  </div>;
}
