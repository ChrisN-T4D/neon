// What a job leaves in Neon's other places (the owner, 2026-11-29):
// - Its plan, in Plans & objectives: once the owner approves a job's plan it becomes a goal there, one objective per step plus
//   "Final checks and sign-off", kept in step with the job (a passed step is ticked, a re-planned step is swapped, the
//   goal is marked done when the job is). A quick fix has no plan, so it gets none (one that becomes a job does).
// - For a job that ends unfinished (failed, stopped, or cancelled after its plan was approved): one card on the Board,
//   a sticky note with what's left, in the Board project whose folder is the job's repo (else Default), linked to the
//   plan's first unfinished objective. The Board is the owner's sticky notes, not delegation: the card sits in the backlog and
//   starts nothing.
// Everything here is best effort: a failure is logged and never touches the job. The link from job to goal lives in one
// small file, so a restart picks up where it was.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const FINAL = ['done', 'failed', 'cancelled', 'stopped'];
const ACCEPTED = ['awaiting_ship_card', 'shipping', 'done'];
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const short = (id) => String(id).replace(/^job-/, '');

export function createRecords({ goals, board = null, file, log = () => {} }) {
  const load = () => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; } catch { return {}; } };
  const map = load();
  const persist = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(map, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const tails = new Map();
  let projects = null;
  const boardProjects = async () => { if (!projects || Date.now() - projects.at > 300000) projects = { at: Date.now(), list: JSON.parse(await board('board_projects', {})) }; return projects.list; };
  const projectFor = async (repo) => {
    const list = await boardProjects(), r = String(repo ?? '').replace(/\/+$/, '');
    return list.filter((p) => p.repoPath && (r === p.repoPath || r.startsWith(`${p.repoPath}/`))).sort((a, b) => b.repoPath.length - a.repoPath.length)[0]
      ?? list.find((p) => p.id === 'default' || p.name === 'Default') ?? list[0];
  };

  async function leftoverCard(job, rec, goal) {
    if (!board) return;
    const left = job.steps.filter((s) => s.state !== 'passed' && s.state !== 'skipped');
    const unfinished = [...left.map((s) => rec.steps[s.id]), ...(ACCEPTED.includes(job.state) ? [] : [rec.accept])].filter(Boolean);
    const why = job.outcome?.text ?? (job.blocked?.reason ?? 'it ended before finishing');
    const project = await projectFor(job.repo);
    const description = [
      `Left over from Neon pipeline job ${job.id} (${job.state}): ${cut(why, 600)}`,
      '', `Goal: ${job.plan.goal}`, `Repo: ${job.repo}`,
      ...(job.worktree ? [`Partial work: branch ${job.worktree.branch} (working copy ${job.worktree.root} on ${job.worktree.device}). Steps that passed are committed there.`] : []),
      '', 'Done:', ...(job.steps.filter((s) => s.state === 'passed').map((s) => `- ${s.title}`).concat(job.steps.some((s) => s.state === 'passed') ? [] : ['- nothing yet'])),
      '', 'What\'s left:', ...left.map((s) => `- ${s.title}: ${cut(s.spec, 300)}${s.defects?.length ? ` (last problem: ${cut(s.defects[0].what, 200)})` : ''}`),
      ...(ACCEPTED.includes(job.state) ? [] : ['- Final checks and sign-off']),
      '', `This is a note, not a task for an agent. To carry on, start a new /job from it. Its plan is "${goal.title}" in Plans & objectives.`,
    ].join('\n');
    const made = JSON.parse(await board('board_create_card', { project: project.name, title: cut(`Unfinished: ${job.plan.goal}`, 120), description, priority: 'medium', profile: 'Code' }));
    const cardId = String(made.id ?? made.card?.id ?? '');
    rec.card = { projectId: project.id, cardId, project: project.name };
    if (cardId && unfinished[0]) { try { goals.linkCard(rec.goalId, unfinished[0], { projectId: project.id, cardId }); } catch (e) { log(`pipeline records ${job.id}: could not link the card: ${e.message}`); } }
    log(`pipeline records ${job.id}: left a card on the ${project.name} board with what's left`);
    return rec.card;
  }

  async function sync(job) {
    if (job.lane !== 'job' || !job.grant || !job.plan) return; // only an approved job has a plan to record
    if (Array.isArray(job.grant.lift) && !job.grant.permissionsAt) return; // ...and approved means its permissions card too (a job planned before that card had none)
    let rec = map[job.id];
    if (!rec) {
      const objectives = [...job.steps.map((s) => cut(s.title, 160)), 'Final checks and sign-off'];
      const goal = goals.add({ title: cut(job.plan.goal, 120), why: cut(`Neon pipeline job ${job.id} in ${job.repo}. Its steps tick off here as they pass.`, 300), objectives });
      rec = map[job.id] = { goalId: goal.id, steps: Object.fromEntries(job.steps.map((s, i) => [s.id, goal.objectives[i].id])), accept: goal.objectives.at(-1).id, card: null, closed: false };
      persist(); log(`pipeline records ${job.id}: plan added to Plans & objectives`);
    }
    let goal; try { goal = goals.get(rec.goalId); } catch { return; } // deleted by hand: leave it
    // A re-plan swapped steps: drop the objectives of steps that no longer exist (unless done), add the new ones.
    for (const [stepId, objId] of Object.entries(rec.steps)) if (!job.steps.some((s) => s.id === stepId)) {
      const o = goal.objectives.find((x) => x.id === objId);
      if (o && !o.done) { try { goals.removeObjective(rec.goalId, objId); } catch {} }
      delete rec.steps[stepId];
    }
    let added = false;
    for (const s of job.steps) if (!rec.steps[s.id]) { rec.steps[s.id] = goals.addObjective(rec.goalId, cut(s.title, 160)).id; added = true; }
    // New steps go to the end, so move "Final checks and sign-off" back after them (while it isn't done).
    if (added) { const o = goals.get(rec.goalId).objectives.find((x) => x.id === rec.accept); if (o && !o.done) { goals.removeObjective(rec.goalId, rec.accept); rec.accept = goals.addObjective(rec.goalId, 'Final checks and sign-off').id; } }
    goal = goals.get(rec.goalId);
    const want = (objId, done) => { const o = goal.objectives.find((x) => x.id === objId); if (o && o.done !== done) goals.updateObjective(rec.goalId, objId, { done }); };
    for (const s of job.steps) want(rec.steps[s.id], s.state === 'passed' || s.state === 'skipped'); // skipped: the orchestrator found it isn't needed
    want(rec.accept, ACCEPTED.includes(job.state));
    if (job.state === 'done' && !rec.closed) { goals.update(rec.goalId, { status: 'done' }); rec.closed = true; }
    let made = null;
    if (FINAL.includes(job.state) && job.state !== 'done' && !rec.card) made = await leftoverCard(job, rec, goal);
    persist();
    return { goalId: rec.goalId, card: made };
  }

  return {
    // ports.progress: call on every change; one at a time per job, never throws.
    sync: (job) => { const t = (tails.get(job.id) ?? Promise.resolve()).then(() => sync(job)).catch((e) => log(`pipeline records ${job.id}: ${e.message}`)); tails.set(job.id, t); return t; },
    get: (jobId) => map[jobId] ?? null,
  };
}
