// Live adapter for the Ambient Projects page (Phase 2).
//
// Wires /api/projects, /api/projects/:id/state, /api/projects/:id/plan (+ approve, archive, restore),
// /api/projects/:id/checklist, /api/projects/:id/jobs (+ cancel, diff, merge, discard),
// /api/ops/pending (+ approve, deny), and per-project chats (proj-<id> via /chat/* and /sessions/proj-<id>/*).

import { dataFingerprint, sameData } from './live-quiet.js';

const POLL_VISIBLE_MS = 30_000;
const POLL_HIDDEN_MS = 90_000;

function relativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

function formatBranchLine(git) {
  if (!git) return 'repo';
  if (git.exists === false) return 'path missing';
  if (git.isGit === false) return 'not a git repo';
  const br = git.branch || 'HEAD';
  const dirty = Number(git.dirtyCount) || 0;
  return dirty > 0 ? `${br} · ${dirty} uncommitted` : `${br} · clean`;
}

function deriveProjectStatus({ pendingApprovals = 0, activeJobs = 0, plan = null, archiveCount = 0 }) {
  if (pendingApprovals > 0) return { status: 'needs', statusLabel: 'Needs you' };
  if (activeJobs > 0 || plan?.status === 'building') return { status: 'building', statusLabel: 'Building' };
  if (plan?.status === 'attention') return { status: 'needs', statusLabel: 'Needs you' };
  if (plan?.status === 'approved') return { status: 'building', statusLabel: 'Approved' };
  if (plan?.status === 'paused') return { status: 'paused', statusLabel: 'Paused' };
  if (plan?.status === 'done') return { status: 'plan', statusLabel: 'Done' };
  if (plan?.status === 'draft') return { status: 'plan', statusLabel: 'Plan' };
  if (archiveCount > 0) return { status: 'paused', statusLabel: 'Archived' };
  return { status: 'plan', statusLabel: 'Ready' };
}

function mapPlanSteps(plan) {
  if (!plan || !Array.isArray(plan.steps)) return [];
  return plan.steps.map((s, idx) => {
    const status = s.status || (s.done ? 'done' : 'pending');
    return {
      id: s.id || `step-${idx + 1}`,
      text: String(s.text || ''),
      status,
      done: status === 'done' || s.done === true,
      active: status === 'in_progress',
    };
  });
}

function mapJobToUi(raw, prev = null) {
  if (!raw) return null;
  const uiStatus = raw.status === 'completed' ? 'ready' : (raw.status || 'running');
  const logSteps = Array.isArray(raw.log) && raw.log.length
    ? raw.log.slice(-10).map((entry) => ({
        text: String(entry.text || '').trim(),
        done: uiStatus !== 'running',
      }))
    : (raw.currentStep ? [{ text: raw.currentStep, done: uiStatus !== 'running' }] : []);
  const files = Array.isArray(raw.filesChanged) ? raw.filesChanged : [];
  return {
    id: raw.id,
    title: raw.title || 'Branch job',
    prompt: raw.prompt || '',
    branch: raw.branch || 'main',
    base: raw.baseBranch || 'main',
    inPlace: Boolean(raw.inPlace),
    engineId: raw.engineId || raw.requestedEngine || 'auto',
    rawStatus: raw.status || 'running',
    status: uiStatus,
    currentStep: raw.currentStep || '',
    startedAt: raw.startedAt || '',
    finishedAt: raw.finishedAt || '',
    startedAgo: relativeTime(raw.startedAt) || 'just now',
    filesChanged: files.length,
    filesList: files,
    insertions: prev?.id === raw.id ? (prev.insertions || 0) : 0,
    deletions: prev?.id === raw.id ? (prev.deletions || 0) : 0,
    steps: logSteps,
    summary: raw.summary || '',
    error: raw.error || '',
    streamText: prev?.id === raw.id ? (prev.streamText || '') : '',
    diff: prev?.id === raw.id ? (prev.diff || '') : '',
    diffLoaded: prev?.id === raw.id ? Boolean(prev.diffLoaded) : false,
    diffLoading: prev?.id === raw.id ? Boolean(prev.diffLoading) : false,
  };
}

function countDiffLines(diffText) {
  let insertions = 0;
  let deletions = 0;
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) insertions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { insertions, deletions };
}

export function formatPlanStepsText(steps) {
  return (steps || []).map((s) => {
    const mark = s.status === 'done' || s.done ? '[x] ' : s.status === 'in_progress' ? '[~] ' : s.status === 'skipped' ? '[-] ' : '';
    return `${mark}${s.text || ''}`;
  }).join('\n');
}

export function parsePlanStepsText(raw) {
  return String(raw || '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:\d+[.)]\s*|-\s*)/, '').trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^\[(x|X|~|-| )\]\s*(.+)$/);
      if (!m) return { text: line, status: 'pending' };
      const code = m[1].toLowerCase();
      const status = code === 'x' ? 'done' : code === '~' ? 'in_progress' : code === '-' ? 'skipped' : 'pending';
      return { text: m[2].trim(), status };
    });
}

export function createProjectsAdapter(deps) {
  const {
    appState,
    api,
    handleError,
    pushToast,
    renderApp,
    scheduleRender,
    quietRender = scheduleRender,
    setPersonaLine,
    ensureProjectConv,
    openProjectConv,
    sendProjectConv,
    cancelProjectConv,
    isProjectConvRunning,
  } = deps;

  const state = {
    byId: new Map(),
    engines: [],
    pendingOps: [],
    loadingList: false,
    loadedList: false,
    loadedDetail: new Set(),
    loadingDetail: new Set(),
    selectedJobByProj: new Map(),
    pollTimer: null,
    lastActiveProj: null,
    lastTab: null,
    lastListSig: null,
    lastDetailSig: new Map(),
  };

  function getProj(pid) {
    return state.byId.get(pid) || null;
  }

  function syncApprovalsToProjects() {
    for (const proj of state.byId.values()) {
      const mine = state.pendingOps.filter((a) => a.project === proj.id);
      proj.opsApprovals = mine;
      proj.pendingApprovals = mine.length;
      const st = deriveProjectStatus({
        pendingApprovals: proj.pendingApprovals,
        activeJobs: proj.activeJobs,
        plan: proj.plan || proj.planSummary,
        archiveCount: proj.planArchive?.length || 0,
      });
      proj.status = st.status;
      proj.statusLabel = st.statusLabel;
    }
  }

  function applyProjectSummary(raw) {
    let proj = state.byId.get(raw.id);
    const conv = ensureProjectConv(raw.id, raw.name || raw.id);
    if (!proj) {
      proj = {
        id: raw.id,
        name: raw.name || raw.id,
        repoPath: raw.path || '',
        previewUrl: raw.previewUrl || '',
        previewDirect: raw.previewDirect === true,
        localOnly: Boolean(raw.localOnly),
        description: raw.description || '',
        mcps: Array.isArray(raw.mcps) ? raw.mcps : [],
        exists: raw.exists !== false,
        git: raw.git || null,
        branch: formatBranchLine(raw.git),
        activeJobs: Number(raw.activeJobs) || 0,
        pendingApprovals: Number(raw.pendingApprovals) || 0,
        opsApprovals: [],
        planSummary: raw.plan || null,
        plan: null,
        planArchive: [],
        planStatus: raw.plan?.status || 'none',
        planTitle: raw.plan?.title || '',
        planUpdatedBy: '',
        summary: raw.plan?.title || raw.description || (raw.path ? `Repo at ${raw.path}` : ''),
        openQuestions: [],
        steps: [],
        checklist: [],
        jobs: [],
        branchJob: null,
        chatMessages: conv.thread.messages,
        detailLoaded: false,
      };
      state.byId.set(raw.id, proj);
    } else {
      proj.name = raw.name || proj.name;
      proj.repoPath = raw.path ?? proj.repoPath;
      proj.previewUrl = raw.previewUrl ?? proj.previewUrl;
      proj.previewDirect = raw.previewDirect === true;
      proj.localOnly = Boolean(raw.localOnly);
      proj.description = raw.description ?? proj.description;
      if (Array.isArray(raw.mcps)) proj.mcps = raw.mcps;
      if (raw.exists !== undefined) proj.exists = raw.exists !== false;
      if (raw.git) {
        proj.git = raw.git;
        proj.branch = formatBranchLine(raw.git);
      }
      if (raw.activeJobs !== undefined) proj.activeJobs = Number(raw.activeJobs) || 0;
      if (raw.pendingApprovals !== undefined) proj.pendingApprovals = Number(raw.pendingApprovals) || 0;
      if (raw.plan !== undefined) {
        proj.planSummary = raw.plan;
        if (!proj.plan && raw.plan) {
          proj.planStatus = raw.plan.status || 'draft';
          proj.planTitle = raw.plan.title || '';
          if (!proj.detailLoaded) proj.summary = raw.plan.title || proj.summary;
        }
      }
      proj.chatMessages = conv.thread.messages;
    }

    const st = deriveProjectStatus({
      pendingApprovals: proj.pendingApprovals,
      activeJobs: proj.activeJobs,
      plan: proj.plan || proj.planSummary,
      archiveCount: proj.planArchive.length,
    });
    proj.status = st.status;
    proj.statusLabel = st.statusLabel;
    return proj;
  }

  function applyPlanToProject(proj, plan, archive = null) {
    if (!proj) return;
    proj.plan = plan || null;
    if (Array.isArray(archive)) proj.planArchive = archive;
    if (plan) {
      proj.planSummary = {
        id: plan.id,
        title: plan.title,
        status: plan.status,
        stepsDone: (plan.steps || []).filter((s) => s.done || s.status === 'done').length,
        stepsTotal: (plan.steps || []).length,
        openQuestions: (plan.openQuestions || []).length,
        updatedAt: plan.updatedAt,
      };
      proj.planTitle = plan.title || '';
      proj.planStatus = plan.status || 'draft';
      proj.planUpdatedBy = plan.updatedBy || '';
      proj.summary = plan.summary || proj.description || '';
      proj.openQuestions = Array.isArray(plan.openQuestions) ? [...plan.openQuestions] : [];
      proj.steps = mapPlanSteps(plan);
    } else {
      proj.planSummary = null;
      proj.planTitle = '';
      proj.planStatus = proj.planArchive.length ? 'archived' : 'none';
      proj.planUpdatedBy = '';
      proj.summary = proj.description || (proj.repoPath ? `Repo at ${proj.repoPath}` : '');
      proj.openQuestions = [];
      proj.steps = [];
    }
    const st = deriveProjectStatus({
      pendingApprovals: proj.pendingApprovals,
      activeJobs: proj.activeJobs,
      plan: proj.plan,
      archiveCount: proj.planArchive.length,
    });
    proj.status = st.status;
    proj.statusLabel = st.statusLabel;
  }

  function pickSelectedJob(proj) {
    if (!proj) return null;
    const list = proj.jobs || [];
    if (!list.length) {
      proj.branchJob = null;
      return null;
    }
    const wantId = state.selectedJobByProj.get(proj.id);
    const chosen = (wantId && list.find((j) => j.id === wantId))
      || list.find((j) => j.status === 'running')
      || list[0];
    proj.branchJob = chosen || null;
    if (chosen) state.selectedJobByProj.set(proj.id, chosen.id);
    return proj.branchJob;
  }

  function applyJobsToProject(proj, rawJobs) {
    if (!proj || !Array.isArray(rawJobs)) return;
    const prevById = new Map((proj.jobs || []).map((j) => [j.id, j]));
    proj.jobs = rawJobs.map((raw) => mapJobToUi(raw, prevById.get(raw.id)));
    proj.activeJobs = proj.jobs.filter((j) => j.status === 'running').length;
    pickSelectedJob(proj);
    const st = deriveProjectStatus({
      pendingApprovals: proj.pendingApprovals,
      activeJobs: proj.activeJobs,
      plan: proj.plan || proj.planSummary,
      archiveCount: proj.planArchive.length,
    });
    proj.status = st.status;
    proj.statusLabel = st.statusLabel;
  }

  function syncAppStateProjects(orderedIds = null) {
    const list = orderedIds
      ? orderedIds.map((id) => state.byId.get(id)).filter(Boolean)
      : [...state.byId.values()];
    appState.projects = list;
    if (!list.some((p) => p.id === appState.activeProject)) {
      appState.activeProject = list[0]?.id || null;
    }
  }

  // ---------------------------------------------------------------- fetches
  async function refreshList({ silent = false } = {}) {
    if (state.loadingList) return;
    state.loadingList = true;
    try {
      const [projRes, opsRes, engineRes] = await Promise.all([
        api('/api/projects'),
        api('/api/ops/pending').catch(() => ({ pending: [] })),
        api('/api/engines').catch(() => ({ engines: state.engines })),
      ]);
      state.engines = engineRes.engines || [];
      const items = Array.isArray(projRes.projects) ? projRes.projects : [];
      const pending = Array.isArray(opsRes.pending) ? opsRes.pending : [];
      // A background poll only redraws when the data actually changed; a change waits for a pause in typing.
      const sig = dataFingerprint({ projects: items, ops: pending, engines: state.engines });
      const changed = !sameData(sig, state.lastListSig);
      state.lastListSig = sig;
      const seenIds = [];
      for (const raw of items) {
        applyProjectSummary(raw);
        seenIds.push(raw.id);
      }
      for (const id of [...state.byId.keys()]) {
        if (!seenIds.includes(id)) state.byId.delete(id);
      }
      state.pendingOps = pending;
      syncApprovalsToProjects();
      syncAppStateProjects(seenIds);
      state.loadedList = true;
      appState.projectsLoaded = true;
      if (silent) { if (changed) quietRender(); }
      else renderApp();
    } catch (err) {
      if (!silent) handleError(err, 'Could not load projects');
    } finally {
      state.loadingList = false;
    }
  }

  async function refreshOps() {
    try {
      const opsRes = await api('/api/ops/pending');
      state.pendingOps = Array.isArray(opsRes.pending) ? opsRes.pending : [];
      syncApprovalsToProjects();
      scheduleRender();
    } catch { /* ignore background failure */ }
  }

  async function loadProject(pid, { force = false, silent = false } = {}) {
    if (!pid) return;
    if (state.loadingDetail.has(pid)) return;
    if (!force && state.loadedDetail.has(pid)) return;
    state.loadingDetail.add(pid);
    try {
      const [stRes, planRes] = await Promise.all([
        api(`/api/projects/${encodeURIComponent(pid)}/state`),
        api(`/api/projects/${encodeURIComponent(pid)}/plan`),
      ]);
      // A background poll only redraws when the detail actually changed; a change waits for a pause in typing.
      const sig = dataFingerprint({ st: stRes, plan: planRes });
      const changed = !sameData(sig, state.lastDetailSig.get(pid));
      state.lastDetailSig.set(pid, sig);
      const proj = applyProjectSummary({
        ...(stRes.project || planRes.project || { id: pid }),
        git: stRes.git || planRes.git,
      });
      proj.checklist = Array.isArray(stRes.checklist)
        ? stRes.checklist.map((item) => ({ id: item.id, text: item.text, done: Boolean(item.done) }))
        : [];
      applyPlanToProject(proj, planRes.plan ?? stRes.plan ?? null, planRes.archive || []);
      applyJobsToProject(proj, stRes.jobs || []);
      proj.detailLoaded = true;
      state.loadedDetail.add(pid);
      syncApprovalsToProjects();
      if (silent) { if (changed) quietRender(); }
      else renderApp();

      // Fetch real diff for the active job if it has branch changes to inspect
      const curJob = proj.branchJob;
      if (curJob && (curJob.status === 'ready' || curJob.status === 'running' || curJob.status === 'failed') && !curJob.diffLoaded) {
        refreshDiff(pid, curJob.id, { silent: true });
      }
    } catch (err) {
      if (!silent) handleError(err, `Could not load project ${pid}`);
    } finally {
      state.loadingDetail.delete(pid);
    }
  }

  async function refreshDiff(pid, jobId, { silent = false } = {}) {
    const proj = getProj(pid);
    if (!proj || !jobId) return;
    const job = (proj.jobs || []).find((j) => j.id === jobId);
    if (!job || job.diffLoading) return;
    job.diffLoading = true;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/jobs/${encodeURIComponent(jobId)}/diff`);
      job.diff = String(res.diff || '');
      if (Array.isArray(res.status)) {
        job.filesList = res.status;
        if (!job.filesChanged || res.status.length > job.filesChanged) job.filesChanged = res.status.length;
      }
      const counts = countDiffLines(job.diff);
      job.insertions = counts.insertions;
      job.deletions = counts.deletions;
      job.diffLoaded = true;
    } catch (err) {
      if (!silent) handleError(err, 'Could not load branch diff');
    } finally {
      job.diffLoading = false;
      scheduleRender();
    }
  }

  // ---------------------------------------------------------------- plan actions
  async function savePlan(pid, { title, summary, status, steps, openQuestions }) {
    const proj = getProj(pid);
    if (!proj) return false;
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      pushToast({ text: 'Give the plan a title first.', kind: 'need', durationMs: 2600 });
      return false;
    }
    const method = proj.plan ? 'PATCH' : 'PUT';
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan`, {
        method,
        body: { title: cleanTitle, summary, status, steps, openQuestions, updatedBy: 'user' },
      });
      applyPlanToProject(proj, res.plan);
      appState.editingPlanFor = null;
      pushToast({ text: proj.plan ? `Saved plan for ${proj.name}.` : 'Created plan.', kind: 'run', durationMs: 2800 });
      renderApp();
      return true;
    } catch (err) {
      handleError(err, 'Could not save plan');
      return false;
    }
  }

  async function togglePlanStep(pid, step, idx) {
    const proj = getProj(pid);
    if (!proj || !proj.plan || !step) return;
    const nextDone = !step.done;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan`, {
        method: 'PATCH',
        body: { stepId: step.id, index: idx, done: nextDone },
      });
      applyPlanToProject(proj, res.plan);
      pushToast({ text: nextDone ? `Completed: ${step.text}` : `Reopened: ${step.text}`, kind: 'run', durationMs: 2800 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not update plan step');
    }
  }

  async function resolveQuestion(pid, idx) {
    const proj = getProj(pid);
    if (!proj || !proj.plan) return;
    const next = proj.openQuestions.filter((_, i) => i !== idx);
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan`, {
        method: 'PATCH',
        body: { openQuestions: next },
      });
      applyPlanToProject(proj, res.plan);
      pushToast({ text: 'Resolved open question.', kind: 'run', durationMs: 2600 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not resolve question');
    }
  }

  async function replyQuestion(pid, answer) {
    const proj = getProj(pid);
    const clean = String(answer || '').trim();
    if (!proj || !clean) return;
    try {
      if (proj.plan && proj.openQuestions.length) {
        const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan`, {
          method: 'PATCH',
          body: { openQuestions: [] },
        });
        applyPlanToProject(proj, res.plan);
      }
      if (appState.device === 'mobile') appState.projectTab = 'chat';
      await openProjectConv(pid);
      await sendProjectConv(pid, clean);
      pushToast({ text: `Sent answer to ${proj.name} chat.`, kind: 'run', durationMs: 2800 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not send answer');
    }
  }

  async function approvePlan(pid, { mode = 'chat', engine = null, inPlace = false } = {}) {
    const proj = getProj(pid);
    if (!proj || !proj.plan) return;
    engine = engine || proj.plan.engine || 'auto';
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan/approve`, {
        method: 'POST',
        body: { mode, engine, inPlace },
      });
      if (res.plan) applyPlanToProject(proj, res.plan);
      if (mode === 'branch') {
        if (res.job) {
          state.selectedJobByProj.set(pid, res.job.id);
          applyJobsToProject(proj, [res.job, ...(proj.jobs || []).filter((j) => j.id !== res.job.id)]);
        }
        appState.projectTab = 'branch';
        pushToast({ text: `Branch job started on ${res.job?.branch || proj.name}.`, kind: 'run', durationMs: 3600 });
        renderApp();
        return;
      }
      if (appState.device === 'mobile') appState.projectTab = 'chat';
      await openProjectConv(pid);
      const prompt = res.chatPrompt || `Plan approved! Please implement: ${proj.plan.title}`;
      pushToast({ text: `Approved plan — sent to ${proj.name} chat.`, kind: 'run', durationMs: 3200 });
      renderApp();
      await sendProjectConv(pid, prompt, { engine: res.engine || engine });
    } catch (err) {
      handleError(err, mode === 'branch' ? 'Could not start branch build' : 'Could not approve plan');
    }
  }

  async function archivePlan(pid) {
    const proj = getProj(pid);
    if (!proj || !proj.plan) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan/archive`, { method: 'POST', body: {} });
      applyPlanToProject(proj, res.plan || null, res.archive || proj.planArchive);
      appState.editingPlanFor = null;
      pushToast({ text: `Archived plan for ${proj.name}.`, kind: 'info', durationMs: 3200 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not archive plan');
    }
  }

  async function restorePlan(pid, planId) {
    const proj = getProj(pid);
    if (!proj) return;
    const id = planId || proj.planArchive?.[0]?.id;
    if (!id) {
      pushToast({ text: 'No archived plan to restore.', kind: 'info', durationMs: 2600 });
      return;
    }
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/plan/restore`, {
        method: 'POST',
        body: { planId: id },
      });
      const planRes = await api(`/api/projects/${encodeURIComponent(pid)}/plan`).catch(() => null);
      applyPlanToProject(proj, res.plan || planRes?.plan || null, planRes?.archive || proj.planArchive.filter((a) => a.id !== id));
      pushToast({ text: `Restored plan for ${proj.name}.`, kind: 'run', durationMs: 2800 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not restore plan');
    }
  }

  // ---------------------------------------------------------------- checklist actions
  async function addChecklistItem(pid, text) {
    const proj = getProj(pid);
    const clean = String(text || '').trim();
    if (!proj || !clean) return false;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/checklist`, {
        method: 'POST',
        body: { text: clean },
      });
      if (res.item) proj.checklist.push({ id: res.item.id, text: res.item.text, done: Boolean(res.item.done) });
      pushToast({ text: `Added task to ${proj.name}.`, kind: 'run', durationMs: 2400 });
      renderApp();
      return true;
    } catch (err) {
      handleError(err, 'Could not add checklist item');
      return false;
    }
  }

  async function toggleChecklistItem(pid, item) {
    const proj = getProj(pid);
    if (!proj || !item) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/checklist/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: { done: !item.done },
      });
      item.done = res.item ? Boolean(res.item.done) : !item.done;
      renderApp();
    } catch (err) {
      handleError(err, 'Could not update checklist item');
    }
  }

  async function editChecklistItem(pid, item, text) {
    const proj = getProj(pid);
    const clean = String(text || '').trim();
    if (!proj || !item || !clean || clean === item.text) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/checklist/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: { text: clean },
      });
      item.text = res.item?.text || clean;
      renderApp();
    } catch (err) {
      handleError(err, 'Could not rename checklist item');
    }
  }

  async function deleteChecklistItem(pid, item) {
    const proj = getProj(pid);
    if (!proj || !item) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/checklist/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      if (Array.isArray(res.items)) {
        proj.checklist = res.items.map((i) => ({ id: i.id, text: i.text, done: Boolean(i.done) }));
      } else {
        proj.checklist = proj.checklist.filter((i) => i.id !== item.id);
      }
      pushToast({ text: 'Removed checklist item.', kind: 'info', durationMs: 2400 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not remove checklist item');
    }
  }

  async function buildChecklistItem(pid, item) {
    if (!item?.text) return;
    await startJob(pid, { title: item.text, prompt: item.text, engine: 'auto' });
  }

  // ---------------------------------------------------------------- branch job actions
  async function startJob(pid, { title = '', prompt = '', engine = 'auto', inPlace = false } = {}) {
    const proj = getProj(pid);
    if (!proj) return false;
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      if (proj.plan) {
        await approvePlan(pid, { mode: 'branch', engine, inPlace });
        return true;
      }
      pushToast({ text: 'Enter a task prompt for the branch job first.', kind: 'need', durationMs: 3000 });
      return false;
    }
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/jobs`, {
        method: 'POST',
        body: { title: (title || cleanPrompt).slice(0, 90), prompt: cleanPrompt, engine, inPlace: Boolean(inPlace) },
      });
      if (res.job) {
        state.selectedJobByProj.set(pid, res.job.id);
        applyJobsToProject(proj, [res.job, ...(proj.jobs || []).filter((j) => j.id !== res.job.id)]);
      }
      appState.projectTab = 'branch';
      appState.newJobFormFor = null;
      pushToast({ text: `Branch job started on ${res.job?.branch || proj.name}.`, kind: 'run', durationMs: 3400 });
      renderApp();
      return true;
    } catch (err) {
      handleError(err, 'Could not start branch job');
      return false;
    }
  }

  function selectJob(pid, jobId) {
    const proj = getProj(pid);
    if (!proj) return;
    state.selectedJobByProj.set(pid, jobId);
    const chosen = pickSelectedJob(proj);
    renderApp();
    if (chosen && (chosen.status === 'ready' || chosen.status === 'running' || chosen.status === 'failed') && !chosen.diffLoaded) {
      refreshDiff(pid, chosen.id, { silent: true });
    }
  }

  async function cancelJob(pid, jobId) {
    const proj = getProj(pid);
    if (!proj || !jobId) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} });
      if (res.job) applyJobsToProject(proj, (proj.jobs || []).map((j) => (j.id === res.job.id ? res.job : j)));
      pushToast({ text: 'Cancelled branch job.', kind: 'info', durationMs: 3000 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not cancel branch job');
    }
  }

  async function mergeJob(pid, jobId, commitMessage = '') {
    const proj = getProj(pid);
    if (!proj || !jobId) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/jobs/${encodeURIComponent(jobId)}/merge`, {
        method: 'POST',
        body: commitMessage ? { commitMessage } : {},
      });
      if (res.job) applyJobsToProject(proj, (proj.jobs || []).map((j) => (j.id === res.job.id ? res.job : j)));
      pushToast({ text: `Merged ${res.job?.branch || 'branch'} into ${res.job?.baseBranch || 'base'}.`, kind: 'run', durationMs: 3600 });
      await loadProject(pid, { force: true, silent: true });
    } catch (err) {
      handleError(err, 'Could not merge branch');
    }
  }

  async function discardJob(pid, jobId) {
    const proj = getProj(pid);
    if (!proj || !jobId) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}/jobs/${encodeURIComponent(jobId)}/discard`, { method: 'POST', body: {} });
      if (res.job) applyJobsToProject(proj, (proj.jobs || []).map((j) => (j.id === res.job.id ? res.job : j)));
      pushToast({ text: `Discarded branch ${res.job?.branch || ''}.`, kind: 'info', durationMs: 3400 });
      await loadProject(pid, { force: true, silent: true });
    } catch (err) {
      handleError(err, 'Could not discard branch');
    }
  }

  // ---------------------------------------------------------------- project registry & settings
  async function createProject({ name, path: repoPath, previewUrl = '', localOnly = false }) {
    const cleanName = String(name || '').trim();
    const cleanPath = String(repoPath || '').trim();
    if (!cleanName) {
      pushToast({ text: 'Give the project a short name first.', kind: 'need', durationMs: 2600 });
      return false;
    }
    if (!cleanPath) {
      pushToast({ text: 'Enter the canonical repo path first.', kind: 'need', durationMs: 2800 });
      return false;
    }
    try {
      const res = await api('/api/projects', {
        method: 'POST',
        body: { name: cleanName, path: cleanPath, previewUrl: String(previewUrl || '').trim(), localOnly: Boolean(localOnly) },
      });
      const created = res.project;
      appState.newProjectOpen = false;
      appState.projectFilter = 'all';
      appState.projectTab = 'plan';
      await refreshList();
      if (created?.id) {
        appState.activeProject = created.id;
        await loadProject(created.id, { force: true });
      }
      pushToast({ text: `Created project "${cleanName}".`, kind: 'run', durationMs: 3200 });
      return true;
    } catch (err) {
      handleError(err, 'Could not create project');
      return false;
    }
  }

  async function savePreviewUrl(pid, previewUrl, direct) {
    const proj = getProj(pid);
    if (!proj) return;
    const clean = String(previewUrl || '').trim();
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}`, {
        method: 'PATCH',
        body: { previewUrl: clean, ...(typeof direct === 'boolean' ? { previewDirect: direct } : {}) },
      });
      proj.previewUrl = res.project?.previewUrl ?? clean;
      if (typeof direct === 'boolean') proj.previewDirect = res.project ? res.project.previewDirect === true : direct;
      appState.previewUrlInput = proj.previewUrl || appState.previewUrlInput;
      pushToast({ text: `Saved Preview URL for ${proj.name}.`, kind: 'run', durationMs: 2600 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not save Preview URL');
    }
  }

  async function toggleLocalOnly(pid) {
    const proj = getProj(pid);
    if (!proj) return;
    const next = !proj.localOnly;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(pid)}`, {
        method: 'PATCH',
        body: { localOnly: next },
      });
      proj.localOnly = res.project ? Boolean(res.project.localOnly) : next;
      pushToast({ text: `${proj.name}: Local-only ${proj.localOnly ? 'enabled' : 'disabled'}.`, kind: 'info', durationMs: 2800 });
      renderApp();
    } catch (err) {
      handleError(err, 'Could not change Local-only setting');
    }
  }

  // ---------------------------------------------------------------- ops approvals
  async function decideOps(approvalId, decision) {
    if (!approvalId) return;
    const action = decision === 'approve' ? 'approve' : 'deny';
    try {
      await api(`/api/ops/${encodeURIComponent(approvalId)}/${action}`, { method: 'POST', body: {} });
      state.pendingOps = state.pendingOps.filter((a) => a.id !== approvalId);
      syncApprovalsToProjects();
      const line = action === 'approve' ? 'Approved pending action.' : 'Denied pending action.';
      pushToast({ text: line, kind: action === 'approve' ? 'run' : 'info', durationMs: 2800 });
      setPersonaLine(line);
      renderApp();
    } catch (err) {
      handleError(err, `Could not ${action} request`);
    }
  }

  // ---------------------------------------------------------------- per-project chat
  async function sendChat(pid, text, files) {
    const proj = getProj(pid);
    if (!proj) return;
    await openProjectConv(pid);
    await sendProjectConv(pid, text, files);
  }

  async function cancelChat(pid) {
    if (!pid) return;
    await cancelProjectConv(pid);
  }

  function isChatRunning(pid) {
    return pid ? isProjectConvRunning(pid) : false;
  }

  // ---------------------------------------------------------------- live SSE events (/api/events)
  function onPlanEvent(payload) {
    if (!payload?.projectId) return;
    const proj = getProj(payload.projectId);
    if (!proj) {
      refreshList({ silent: true });
      return;
    }
    applyPlanToProject(proj, payload.plan || null);
    if (typeof payload.archiveCount === 'number' && payload.archiveCount !== proj.planArchive.length && proj.detailLoaded) {
      loadProject(proj.id, { force: true, silent: true });
    }
    quietRender(); // the same: a plan changing on the server must not rebuild the page under a typing cursor
  }

  function onJobEvent(job) {
    if (!job?.projectId) return;
    const proj = getProj(job.projectId);
    if (!proj) {
      refreshList({ silent: true });
      return;
    }
    const existing = proj.jobs || [];
    const idx = existing.findIndex((j) => j.id === job.id);
    const prevStatus = idx >= 0 ? existing[idx].rawStatus : null;
    const rawList = existing.map((j) => (j.id === job.id ? job : {
      id: j.id,
      title: j.title,
      prompt: j.prompt,
      branch: j.branch,
      baseBranch: j.base,
      inPlace: j.inPlace,
      engineId: j.engineId,
      status: j.rawStatus,
      currentStep: j.currentStep,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      filesChanged: j.filesList,
      log: j.steps.map((s) => ({ text: s.text })),
      summary: j.summary,
      error: j.error,
    }));
    if (idx < 0) rawList.unshift(job);
    applyJobsToProject(proj, rawList);
    if (job.status === 'completed' && prevStatus !== 'completed') {
      refreshDiff(proj.id, job.id, { silent: true });
      loadProject(proj.id, { force: true, silent: true });
    }
    quietRender(); // a job moved on: draw it, but not while someone is part-way through a sentence
  }

  function onJobDelta(delta) {
    if (!delta?.projectId || !delta?.jobId || !delta?.text) return;
    const proj = getProj(delta.projectId);
    const job = proj?.jobs?.find((j) => j.id === delta.jobId);
    if (!job) return;
    job.streamText = `${job.streamText || ''}${delta.text}`.slice(-4000);
    // The streamed text shows only in that project's Branch tab. Redrawing the whole page for every piece, wherever the
    // person is and whatever they are typing, wiped half-written text and flickered the page while a build ran.
    if (appState.page === 'projects' && appState.activeProject === delta.projectId && appState.projectTab === 'branch') quietRender();
  }

  function onOpsApprovalEvent() {
    refreshOps();
  }

  // ---------------------------------------------------------------- lifecycle
  function onRender() {
    if (appState.page !== 'projects') return;
    if (!state.loadedList && !state.loadingList) {
      refreshList();
      return;
    }
    const pid = appState.activeProject;
    const tab = appState.projectTab || 'plan';
    if (pid && (pid !== state.lastActiveProj || !state.loadedDetail.has(pid))) {
      state.lastActiveProj = pid;
      loadProject(pid);
    }
    // The phone shows the chat as a tab; a desktop or tablet has it on screen all the time.
    if (pid && (tab === 'chat' || appState.device !== 'mobile')) {
      openProjectConv(pid);
    }
    if (pid && tab === 'branch' && state.lastTab !== 'branch') {
      const proj = getProj(pid);
      if (proj?.branchJob && (proj.branchJob.status === 'ready' || proj.branchJob.status === 'running') && !proj.branchJob.diffLoaded) {
        refreshDiff(pid, proj.branchJob.id, { silent: true });
      }
    }
    state.lastTab = tab;
  }

  function startPolling() {
    if (state.pollTimer) return;
    const tick = async () => {
      if (appState.page === 'projects' && !document.hidden) {
        await refreshList({ silent: true });
        if (appState.activeProject) await loadProject(appState.activeProject, { force: true, silent: true });
      } else if (!document.hidden) {
        await refreshList({ silent: true });
      }
      state.pollTimer = setTimeout(tick, document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS);
    };
    state.pollTimer = setTimeout(tick, POLL_VISIBLE_MS);
  }

  async function boot() {
    appState.projects = [];
    appState.activeProject = null;
    appState.projectChatDrafts = appState.projectChatDrafts || {};
    await refreshList({ silent: true });
    if (appState.activeProject) loadProject(appState.activeProject, { silent: true });
    startPolling();
  }

  return {
    boot,
    onRender,
    refreshList,
    loadProject,
    refreshDiff,
    savePlan,
    togglePlanStep,
    resolveQuestion,
    replyQuestion,
    approvePlan,
    engineOptions: (pid) => state.engines.filter((e) => e.enabled !== false && (!getProj(pid)?.localOnly || e.tier === 'local')),
    archivePlan,
    restorePlan,
    addChecklistItem,
    toggleChecklistItem,
    editChecklistItem,
    deleteChecklistItem,
    buildChecklistItem,
    startJob,
    selectJob,
    cancelJob,
    mergeJob,
    discardJob,
    createProject,
    savePreviewUrl,
    toggleLocalOnly,
    refreshOps,
    approveOps: (id) => decideOps(id, 'approve'),
    denyOps: (id) => decideOps(id, 'deny'),
    sendChat,
    cancelChat,
    isChatRunning,
    onPlanEvent,
    onJobEvent,
    onJobDelta,
    onOpsApprovalEvent,
    formatPlanStepsText,
    parsePlanStepsText,
  };
}
