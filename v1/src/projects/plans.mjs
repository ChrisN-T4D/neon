import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';

export const PLAN_STATUSES = ['draft', 'approved', 'building', 'attention', 'paused', 'done'];
export const STEP_STATUSES = ['pending', 'in_progress', 'done', 'skipped'];

function normalizeStep(raw, idx) {
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    return { id: `step-${idx + 1}`, text, status: 'pending', done: false };
  }
  if (!raw || typeof raw !== 'object') return null;
  const text = String(raw.text ?? raw.title ?? '').trim();
  if (!text) return null;
  let status = STEP_STATUSES.includes(raw.status) ? raw.status : null;
  if (!status) status = raw.done ? 'done' : 'pending';
  const done = status === 'done';
  return {
    id: String(raw.id || `step-${idx + 1}`),
    text,
    status,
    done,
  };
}

function normalizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  const out = [];
  for (const s of steps) {
    const norm = normalizeStep(s, out.length);
    if (norm) out.push(norm);
  }
  return out;
}

function normalizeQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  return questions
    .map((q) => String(q ?? '').trim())
    .filter(Boolean)
    .slice(0, 20);
}

export class PlanStore extends EventEmitter {
  constructor({ dataDir = DATA_DIR } = {}) {
    super();
    this.dir = ensureDir(path.join(dataDir, 'plans'));
  }

  #safeId(projectId) {
    return String(projectId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  #file(projectId) {
    return path.join(this.dir, `${this.#safeId(projectId)}.json`);
  }

  #read(projectId) {
    const raw = readJson(this.#file(projectId), null);
    if (!raw || typeof raw !== 'object') return { current: null, archive: [] };
    return {
      current: raw.current && typeof raw.current === 'object' ? raw.current : null,
      archive: Array.isArray(raw.archive) ? raw.archive : [],
    };
  }

  #write(projectId, doc) {
    const clean = {
      current: doc.current || null,
      archive: Array.isArray(doc.archive) ? doc.archive.slice(0, 20) : [],
    };
    writeJsonAtomic(this.#file(projectId), clean);
    this.emit('plan', {
      projectId,
      plan: clean.current,
      archiveCount: clean.archive.length,
    });
    return clean;
  }

  get(projectId) {
    return this.#read(projectId);
  }

  getCurrent(projectId) {
    return this.#read(projectId).current;
  }

  summaryFor(projectId) {
    const cur = this.getCurrent(projectId);
    if (!cur) return null;
    const steps = Array.isArray(cur.steps) ? cur.steps : [];
    const stepsDone = steps.filter((s) => s.done || s.status === 'done').length;
    return {
      id: cur.id,
      title: cur.title,
      status: cur.status,
      stepsDone,
      stepsTotal: steps.length,
      openQuestions: Array.isArray(cur.openQuestions) ? cur.openQuestions.length : 0,
      updatedAt: cur.updatedAt,
    };
  }

  listSummaries() {
    const out = {};
    if (!fs.existsSync(this.dir)) return out;
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue;
      const raw = readJson(path.join(this.dir, file), null);
      const cur = raw?.current;
      if (!cur) continue;
      const pid = cur.projectId || file.slice(0, -5);
      const steps = Array.isArray(cur.steps) ? cur.steps : [];
      out[pid] = {
        id: cur.id,
        title: cur.title,
        status: cur.status,
        stepsDone: steps.filter((s) => s.done || s.status === 'done').length,
        stepsTotal: steps.length,
        openQuestions: Array.isArray(cur.openQuestions) ? cur.openQuestions.length : 0,
        updatedAt: cur.updatedAt,
      };
    }
    return out;
  }

  set(projectId, { title, summary = '', steps = [], openQuestions = [], status = 'draft', engine = 'auto', updatedBy = 'user' } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Plan title is required');
    const cleanStatus = PLAN_STATUSES.includes(status) ? status : 'draft';
    const doc = this.#read(projectId);
    const now = new Date().toISOString();

    const plan = {
      id: `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      projectId,
      title: cleanTitle.slice(0, 180),
      summary: String(summary || '').trim().slice(0, 2000),
      status: cleanStatus,
      engine: String(engine || 'auto'),
      steps: normalizeSteps(steps),
      openQuestions: normalizeQuestions(openQuestions),
      createdAt: now,
      updatedAt: now,
      updatedBy: String(updatedBy || 'user'),
    };

    // If replacing a completed/approved plan with a totally new draft, keep the old one in archive
    if (doc.current && doc.current.title !== plan.title && (doc.current.status === 'done' || doc.current.steps?.length)) {
      doc.archive.unshift({ ...doc.current, archivedAt: now });
    }
    doc.current = plan;
    this.#write(projectId, doc);
    return plan;
  }

  patch(projectId, changes = {}) {
    const doc = this.#read(projectId);
    if (!doc.current) {
      if (changes.title) return this.set(projectId, changes);
      throw new Error(`No active plan for project: ${projectId}`);
    }
    const cur = { ...doc.current };
    if (typeof changes.title === 'string' && changes.title.trim()) {
      cur.title = changes.title.trim().slice(0, 180);
    }
    if (typeof changes.engine === 'string') cur.engine = changes.engine || 'auto';
    if (typeof changes.summary === 'string') {
      cur.summary = changes.summary.trim().slice(0, 2000);
    }
    if (Array.isArray(changes.steps)) {
      cur.steps = normalizeSteps(changes.steps);
    }
    if (Array.isArray(changes.openQuestions)) {
      cur.openQuestions = normalizeQuestions(changes.openQuestions);
    }
    if (changes.status && PLAN_STATUSES.includes(changes.status)) {
      cur.status = changes.status;
    }
    if (changes.updatedBy) {
      cur.updatedBy = String(changes.updatedBy);
    }
    cur.updatedAt = new Date().toISOString();
    doc.current = cur;
    this.#write(projectId, doc);
    return cur;
  }

  setStatus(projectId, status, updatedBy = null) {
    if (!PLAN_STATUSES.includes(status)) {
      throw new Error(`Invalid plan status: ${status} (expected ${PLAN_STATUSES.join(', ')})`);
    }
    return this.patch(projectId, { status, ...(updatedBy ? { updatedBy } : {}) });
  }

  updateStep(projectId, { stepId = null, stepNumber = null, index = null, status = null, done = null, text = null, updatedBy = null } = {}) {
    const doc = this.#read(projectId);
    if (!doc.current) throw new Error(`No active plan for project: ${projectId}`);
    const steps = Array.isArray(doc.current.steps) ? [...doc.current.steps] : [];

    let idx = -1;
    if (stepId) {
      idx = steps.findIndex((s) => s.id === stepId);
    }
    if (idx < 0 && stepNumber != null) {
      const n = Number(stepNumber);
      if (Number.isInteger(n) && n >= 1 && n <= steps.length) idx = n - 1;
    }
    if (idx < 0 && index != null) {
      const n = Number(index);
      if (Number.isInteger(n) && n >= 0 && n < steps.length) idx = n;
    }
    if (idx < 0 || idx >= steps.length) {
      throw new Error('Plan step not found');
    }

    const step = { ...steps[idx] };
    if (typeof text === 'string' && text.trim()) {
      step.text = text.trim();
    }
    if (status && STEP_STATUSES.includes(status)) {
      step.status = status;
      step.done = status === 'done';
    } else if (typeof done === 'boolean') {
      step.done = done;
      step.status = done ? 'done' : 'pending';
    }
    steps[idx] = step;

    const cur = {
      ...doc.current,
      steps,
      updatedAt: new Date().toISOString(),
      ...(updatedBy ? { updatedBy: String(updatedBy) } : {}),
    };

    // Auto-advance status cleanly when steps move forward
    if (step.status === 'in_progress' && (cur.status === 'approved' || cur.status === 'draft')) {
      cur.status = 'building';
    }
    if (steps.length > 0 && steps.every((s) => s.status === 'done' || s.status === 'skipped') && cur.status === 'building') {
      cur.status = 'done';
    }

    doc.current = cur;
    this.#write(projectId, doc);
    return cur;
  }

  archive(projectId) {
    const doc = this.#read(projectId);
    if (doc.current) {
      doc.archive.unshift({ ...doc.current, archivedAt: new Date().toISOString() });
      doc.current = null;
      this.#write(projectId, doc);
    }
    return doc;
  }

  restore(projectId, planId) {
    const doc = this.#read(projectId);
    const idx = doc.archive.findIndex((p) => p.id === planId);
    if (idx < 0) throw new Error(`Archived plan not found: ${planId}`);
    const [picked] = doc.archive.splice(idx, 1);
    if (doc.current) {
      doc.archive.unshift({ ...doc.current, archivedAt: new Date().toISOString() });
    }
    const { archivedAt, ...restored } = picked;
    doc.current = { ...restored, updatedAt: new Date().toISOString() };
    this.#write(projectId, doc);
    return doc.current;
  }

  formatForPrompt(projectId) {
    const cur = this.getCurrent(projectId);
    if (!cur) return '';
    const lines = [
      `Title: ${cur.title} [${cur.status}]`,
    ];
    if (cur.summary) lines.push(`Summary: ${cur.summary}`);
    if (cur.steps?.length) {
      lines.push('Steps:');
      cur.steps.forEach((s, i) => {
        const mark = s.status === 'done' ? 'x' : s.status === 'in_progress' ? '~' : s.status === 'skipped' ? '-' : ' ';
        lines.push(`${i + 1}. [${mark}] ${s.text}`);
      });
    }
    if (cur.openQuestions?.length) {
      lines.push('Open questions:');
      for (const q of cur.openQuestions) lines.push(`- ${q}`);
    }
    return lines.join('\n');
  }

  formatForBuildPrompt(plan) {
    if (!plan) return '';
    const lines = [
      `Plan approved! Please implement: ${plan.title}`,
    ];
    if (plan.summary) lines.push('', plan.summary);
    if (plan.steps?.length) {
      lines.push('', 'Steps:');
      plan.steps.forEach((s, i) => {
        if (s.status !== 'done' && s.status !== 'skipped') {
          lines.push(`${i + 1}. ${s.text}`);
        }
      });
    }
    lines.push('', 'Update step progress via project_plan as you work, and mark the plan done when finished.');
    return lines.join('\n');
  }
}
