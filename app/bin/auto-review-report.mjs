#!/usr/bin/env node
// Auto Review shadow report: how would the local reviewer have done against the user's own decisions?  node bin/auto-review-report.mjs [--days N] [--json]
// Reads shell/data/auto-review.jsonl (written by gateway/auto-review.mjs). Prints counts only, plus the command text of any card the reviewer would have
// let through that the user DENIED (the number that decides whether a live mode is ever safe). Nothing here changes a setting.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { summarize } from '../core/policy/auto-review.mjs';

const args = process.argv.slice(2);
const days = Number(args[args.indexOf('--days') + 1]) || null;
const file = process.env.SHELL_DATA ? `${process.env.SHELL_DATA}/auto-review.jsonl` : `${homedir()}/assistant-workbench/shell/data/auto-review.jsonl`;
if (!existsSync(file)) { console.log(`No reviews yet (${file} does not exist). Shadow mode writes it once a run_command card is raised.`); process.exit(0); }
const since = days ? Date.now() - days * 86400000 : 0;
const lines = readFileSync(file, 'utf8').split('\n').filter((l) => { if (!l) return false; try { return Date.parse(JSON.parse(l).at) >= since; } catch { return false; } });
const s = summarize(lines);
if (args.includes('--json')) { console.log(JSON.stringify(s, null, 1)); process.exit(0); }
const t = (k) => s.table[k] ?? 0, pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-');
const decided = Object.values(s.table).reduce((a, b) => a + b, 0);
console.log(`Auto Review (shadow) ${days ? `last ${days} days` : 'all time'}: ${s.total} cards seen`);
console.log(`  always a card (hard rule): ${s.hard}   reviewed by the local model: ${s.reviewed}   skipped (broker busy/error): ${s.skipped}   not decided yet: ${s.undecided}`);
console.log(`  risk given: ${Object.entries(s.risk).map(([k, v]) => `${k} ${v}`).join(', ') || '-'}`);
console.log('');
console.log('                     The user approved   the user denied/expired');
console.log(`  reviewer: allow    ${String(t('allow|approved')).padStart(8)}         ${String(t('allow|denied') + t('allow|expired')).padStart(8)}   <- right column must stay 0`);
console.log(`  reviewer: ask      ${String(t('ask|approved')).padStart(8)}         ${String(t('ask|denied') + t('ask|expired')).padStart(8)}`);
console.log('');
console.log(`Cards a live reviewer would have saved: ${s.wouldSkip} of ${decided} decided (${pct(s.wouldSkip, decided)}).`);
if (s.auto) { console.log(`\nRAN WITHOUT A CARD (live, ${s.auto}):`); for (const f of s.autoApproved) console.log(`  ${f.at}  ${f.device}: ${f.command}${f.effect ? `   [${f.effect}]` : ''}`); }
if (s.falseAllows.length) { console.log(`\nWOULD HAVE ALLOWED, BUT YOU DENIED (${s.falseAllows.length}):`); for (const f of s.falseAllows) console.log(`  ${f.at}  ${f.command}${f.effect ? `   [model said: ${f.effect}]` : ''}`); }
else if (decided) console.log('No card the reviewer would have allowed was denied.');
