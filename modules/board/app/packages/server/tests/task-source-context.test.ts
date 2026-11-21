import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { prepareTaskSourceContext } from '../src/services/task-source-context.js';
import { AgentManager } from '../src/services/agent-manager.js';
import type { Task } from '../src/types.js';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-source-test-'));
  const repo = path.join(root, 'related');
  const working = path.join(root, 'task');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(working, { recursive: true });
  execFileSync('git', ['init', '--quiet', working]);
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'current.ts'), 'export const current = 2;\n');
  const grantFile = path.join(root, 'grants.json');
  const grant = (files = ['src/current.ts'], extra = {}) => fs.writeFileSync(grantFile, JSON.stringify({
    version: 1, tasks: { card: { expiresAt: '2099-01-01T00:00:00Z', sources: [{ label: 'shell', repoPath: repo, files }], ...extra } }
  }));
  const clean = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, repo, working, grantFile, grant, clean };
}
test('default and undeclared cards get no source scope', () => {
  const f = setup(); try {
    assert.equal(prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), '');
    f.grant();
    assert.equal(prepareTaskSourceContext('undeclared', f.working, f.grantFile, [f.repo]), '');
    assert.equal(fs.readdirSync(f.working).length, 1);
  } finally { f.clean(); }
});
test('explicit current source is copied and hashed without modifying either repo', () => {
  const f = setup(); try {
    f.grant();
    const prompt = prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]);
    const dir = fs.readdirSync(f.working).find(n => n.startsWith('task-source-context-'))!;
    const manifest = JSON.parse(fs.readFileSync(path.join(f.working, dir, 'manifest.json'), 'utf8'));
    assert.match(prompt, /grant no access to original host/);
    assert.equal(execFileSync('git', ['status','--porcelain'], { cwd:f.working, encoding:'utf8' }).trim(), '');
    assert.equal(manifest.files.length, 1);
    assert.match(manifest.files[0].sha256, /^[a-f0-9]{64}$/);
    const copied = path.join(f.working, manifest.files[0].relative);
    assert.equal(fs.readFileSync(copied, 'utf8'), 'export const current = 2;\n');
    fs.writeFileSync(copied, 'edited copy');
    assert.equal(fs.readFileSync(path.join(f.repo, 'src/current.ts'), 'utf8'), 'export const current = 2;\n');
    assert.deepEqual(fs.readdirSync(f.repo).sort(), ['.git', 'src']);
  } finally { f.clean(); }
});
test('traversal, globs, hidden files and private stores are refused before any copy', () => {
  const f = setup(); try {
    for (const entry of ['../outside.ts', '/etc/file.ts', 'src/*.ts', '.env', '.git/config', 'data/a.ts', 'uploads/a.md', 'submissions/a.md', 'src/password.json', 'node_modules/a.ts', 'src/../current.ts']) {
      f.grant(['src/current.ts', entry]);
      assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), undefined, entry);
      assert.deepEqual(fs.readdirSync(f.working), ['.git']);
    }
  } finally { f.clean(); }
});
test('symlink file, parent-directory escape and missing dependencies fail preflight', () => {
  const f = setup(); try {
    const outside = path.join(f.root, 'outside.ts'); fs.writeFileSync(outside, 'outside');
    fs.symlinkSync(outside, path.join(f.repo, 'src/link.ts'));
    fs.symlinkSync(f.root, path.join(f.repo, 'escape'), 'dir');
    for (const entry of ['src/link.ts', 'escape/outside.ts', 'src/missing.ts']) {
      f.grant([entry]);
      assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]));
    }
    assert.deepEqual(fs.readdirSync(f.working), ['.git']);
  } finally { f.clean(); }
});
test('expired scopes, duplicate files, binary files and oversize sources are refused', () => {
  const f = setup(); try {
    f.grant(undefined, { expiresAt: '2000-01-01T00:00:00Z' });
    assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), /expired/);
    f.grant(['src/current.ts', 'src/current.ts']);
    assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), /Duplicate/);
    fs.writeFileSync(path.join(f.repo, 'src/current.ts'), Buffer.from([0,1,2]));
    f.grant(); assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), /binary/);
    fs.writeFileSync(path.join(f.repo, 'src/current.ts'), 'x'.repeat(512*1024+1));
    assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), /large/);
  } finally { f.clean(); }
});
test('manager passes context to each provider and fails before creating sessions for missing sources', async () => {
  const f = setup();
  const prior = process.env.AGENTBOARD_TASK_ACCESS_FILE;
  process.env.AGENTBOARD_TASK_ACCESS_FILE = f.grantFile;
  try {
    for (const engine of ['claude', 'codex', 'opencode'] as const) {
      f.grant();
      let calls = 0, prompt = '';
      const manager = new AgentManager();
      manager.initSourceContextRepositories(async () => [f.repo]);
      const internal = manager as any;
      internal.providers.set(engine, {
        displayName: engine,
        createSession: async (config: any) => {
          calls++; prompt = config.systemPrompt;
          return { execute: async () => ({ status:'complete' }), destroy:async()=>{}, abort:async()=>{} };
        }
      });
      internal.availableAgents = [{ name:engine, available:true }];
      const task: Task = { id:'card', projectId:'default', title:'source context', description:'', priority:'medium', columnId:'in-progress', agentStatus:'idle', agentType:engine, createdAt:1, repoPath:f.working };
      const statuses: string[] = [];
      manager.startAgent(task, status => { statuses.push(status); });
      for(let n=0;n<100&&!statuses.includes('complete');n++) await new Promise(r=>setTimeout(r,5));
      assert.equal(calls,1); assert.ok(statuses.includes('complete')); assert.match(prompt,/Approved task-local source handoff/);
      f.grant(['src/missing.ts']);
      manager.startAgent(task, status => { statuses.push(status); });
      for(let n=0;n<100&&!statuses.includes('failed');n++) await new Promise(r=>setTimeout(r,5));
      assert.equal(calls,1); assert.ok(statuses.includes('failed'));
    }
  } finally {
    if (prior === undefined) delete process.env.AGENTBOARD_TASK_ACCESS_FILE;
    else process.env.AGENTBOARD_TASK_ACCESS_FILE = prior;
    f.clean();
  }
});

test('unregistered and protected source roots cannot be granted', () => {
  const f = setup(); try {
    f.grant();
    assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, []), /registered/);
    const protectedRepo = path.join(f.root, 'student-data');
    fs.renameSync(f.repo, protectedRepo);
    fs.writeFileSync(f.grantFile, JSON.stringify({version:1,tasks:{card:{
      expiresAt:'2099-01-01T00:00:00Z',sources:[{label:'blocked',repoPath:protectedRepo,files:['src/current.ts']}]
    }}}));
    assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [protectedRepo]), /protected/);
  } finally { f.clean(); }
});
test('parent directory replaced between validation and open cannot redirect the handoff', () => {
  const f = setup(); const originalOpen = fs.openSync;
  try {
    f.grant();
    const outside = path.join(f.root, 'outside'); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'current.ts'), 'outside-marker');
    let swapped = false;
    (fs as any).openSync = (file: string, ...args: any[]) => {
      if (!swapped && file === path.join(f.repo, 'src/current.ts')) {
        swapped = true;
        fs.renameSync(path.join(f.repo,'src'),path.join(f.repo,'old-src'));
        fs.symlinkSync(outside,path.join(f.repo,'src'),'dir');
      }
      return (originalOpen as any)(file,...args);
    };
    assert.throws(() => prepareTaskSourceContext('card', f.working, f.grantFile, [f.repo]), /changed|symlink/);
    assert.deepEqual(fs.readdirSync(f.working), ['.git']);
  } finally { fs.openSync = originalOpen; f.clean(); }
});

test('swap before expected stat then restore after open is rejected', () => {
  const f=setup(); const originalStat=fs.statSync, originalOpen=fs.openSync;
  try {
    f.grant();
    const outside=path.join(f.root,'outside');fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside,'current.ts'),'outside-marker');
    let reads=0,swapped=false;
    (fs as any).statSync=(file:string,...args:any[])=>{
      if(file===path.join(f.repo,'src/current.ts') && ++reads===2) {
        fs.renameSync(path.join(f.repo,'src'),path.join(f.repo,'old-src'));
        fs.symlinkSync(outside,path.join(f.repo,'src'),'dir');swapped=true;
      }
      return (originalStat as any)(file,...args);
    };
    (fs as any).openSync=(file:string,...args:any[])=>{
      const fd=(originalOpen as any)(file,...args);
      if(swapped&&file===path.join(f.repo,'src/current.ts')) {
        fs.unlinkSync(path.join(f.repo,'src'));
        fs.renameSync(path.join(f.repo,'old-src'),path.join(f.repo,'src'));swapped=false;
      }
      return fd;
    };
    assert.throws(()=>prepareTaskSourceContext('card',f.working,f.grantFile,[f.repo]),/changed/);
    assert.deepEqual(fs.readdirSync(f.working),['.git']);
  } finally {fs.statSync=originalStat;fs.openSync=originalOpen;f.clean();}
});
