// Chat archive: turns Neon's event log (main.jsonl) into one readable markdown note per conversation segment, kept in the memory vault so its search can find
// what was said. PRIVACY: only events whose dataClass is exactly 'normal' are ever written. Student and private (local-engine) events, and anything with
// no class, are dropped (only a count of withheld events is kept). The renderer never copies attachments, file names, or tool arguments: tool calls are a name only.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { OWNER, TZ } from '../core/config/index.mjs';

const day = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso)); // YYYY-MM-DD in Chicago time
const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
const valid = (e) => e && typeof e === 'object' && typeof e.type === 'string' && !Number.isNaN(Date.parse(e.at));

export const keep = (e) => e?.dataClass === 'normal'; // the whole privacy rule: anything else is not exported

function briefBlock(title, brief, reason) {
  if (!brief || typeof brief !== 'object') return '';
  const qs = Array.isArray(brief.openQuestions) ? brief.openQuestions.filter((q) => typeof q === 'string' && q) : [];
  if (typeof brief.text !== 'string' && !qs.length) return '';
  return `## ${title}${reason ? ` (${reason})` : ''}\n\n${typeof brief.text === 'string' ? `${brief.text}\n\n` : ''}${qs.length ? `${qs.map((q) => `- ${q}`).join('\n')}\n\n` : ''}`;
}

// events: already-filtered events of ONE segment. withheld: how many events of the segment were dropped by the privacy filter.
export function renderSegment(events, segmentId, withheld = 0) {
  const sorted = events.filter(valid).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.seq ?? 0) - (b.seq ?? 0));
  if (!sorted.length) return '';
  const date = day(sorted[0].at), runners = [...new Set(sorted.filter((e) => e.type === 'run.started' && typeof e.data?.runner === 'string').map((e) => e.data.runner))];
  let out = `---\nsource: neon-chat\nsegment: ${segmentId}\ndate: ${date}\nevents: ${sorted.length}\n${runners.length ? `engines: ${runners.join(', ')}\n` : ''}${withheld ? `withheld_events: ${withheld}\n` : ''}---\n\n# Chat segment ${segmentId} (${date})\n\n`;
  for (const e of sorted) if (e.type === 'session.segment' && e.data?.action === 'start') out += briefBlock('Carried-in brief', e.data.brief);
  out += '## Conversation\n\n';
  for (const e of sorted) {
    if (e.type === 'message' && typeof e.data?.text === 'string') out += `**${e.data.role === 'user' ? OWNER : 'Neon'}** (${hhmm(e.at)}):\n\n${e.data.text}\n\n`;
    else if (e.type === 'tool.call') out += `- tool: ${typeof (e.data?.name ?? e.data?.tool) === 'string' ? (e.data.name ?? e.data.tool) : 'unknown'}\n`;
  }
  if (out.endsWith('\n') && !out.endsWith('\n\n')) out += '\n';
  for (const e of sorted) if (e.type === 'session.segment' && e.data?.action === 'end') out += briefBlock('Brief at close', e.data.brief, e.data.reason);
  return out;
}

// Reads the whole log and groups it by segment: one { name, md, hash, last } per segment that has at least one message, rendered through the
// privacy filter above. The chat archive and the distill job both start from this, so neither ever sees an event the filter drops.
export function readSegments(src) {
  const bySeg = new Map(), withheld = new Map();
  for (const line of (existsSync(src) ? readFileSync(src, 'utf8') : '').split('\n')) {
    if (!line) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e.segment !== 'string' || !e.segment) continue;
    if (!keep(e)) { withheld.set(e.segment, (withheld.get(e.segment) ?? 0) + 1); continue; }
    (bySeg.get(e.segment) ?? bySeg.set(e.segment, []).get(e.segment)).push(e);
  }
  const out = []; let skipped = 0;
  for (const [seg, evs] of bySeg) {
    if (!evs.some((e) => e.type === 'message')) { skipped++; continue; }
    const md = renderSegment(evs, seg, withheld.get(seg) ?? 0); if (!md) { skipped++; continue; }
    const ats = evs.map((e) => e.at).filter((a) => !Number.isNaN(Date.parse(a))).sort();
    out.push({ name: `${day(ats[0])}-${seg.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 80)}`, md, hash: createHash('sha256').update(md).digest('hex'), last: ats.at(-1) });
  }
  return { segments: out, skipped, total: bySeg.size };
}

// Sends each segment to the memory vault (memq's curator route). A segment is sent again only when its text changed; `stateFile` remembers what
// was sent (hashes only, never text).
export async function exportArchive({ src, curator, stateFile }) {
  const { segments, skipped, total } = readSegments(src);
  let sent = {}; try { sent = JSON.parse(readFileSync(stateFile, 'utf8')); } catch {}
  const res = { written: 0, unchanged: 0, skipped, failed: 0, segments: total };
  for (const { name, md, hash } of segments) {
    if (sent[name] === hash) { res.unchanged++; continue; }
    try { await curator.archive(name, md); sent[name] = hash; res.written++; } catch { res.failed++; }
  }
  writeFileSync(`${stateFile}.tmp`, JSON.stringify(sent)); renameSync(`${stateFile}.tmp`, stateFile);
  return res;
}
