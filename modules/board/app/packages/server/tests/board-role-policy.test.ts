import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentManager } from '../src/services/agent-manager.js';
import type { Task } from '../src/types.js';
import type { BoardRoleDecision } from '../src/services/board-role-policy.js';

test('central start uses selected role engine/model and delivers instructions to the worker', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'board-role-runtime-'));
  mkdirSync(join(dir, '.git'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const manager = new AgentManager();
  const calls: Array<{agent:string; model:unknown; system?:string}> = [];
  const internals = manager as unknown as {
    providers: Map<string, unknown>;
    availableAgents: Array<{name:string; available:boolean}>;
    providerFor: (agent:string, base:unknown, model:unknown) => Promise<unknown>;
  };
  const provider = {displayName:'Synthetic', createSession:async (config:{systemPrompt:string}) => {
    calls.at(-1)!.system = config.systemPrompt;
    return {execute:async()=>({status:'complete'}), destroy:async()=>{}, abort:async()=>{}};
  }};
  internals.providers = new Map([['opencode', provider]]);
  internals.availableAgents = [{name:'opencode', available:true}];
  internals.providerFor = async (agent, _base, model) => {calls.push({agent,model}); return provider;};
  const decision: BoardRoleDecision = {agentType:'opencode',model:'lab-local/deep',role:'coder',
    reason:'saved role',message:'coder → opencode/lab-local/deep',instructions:'Bounded local task; return for review.'};
  manager.initTaskRolePolicy(()=>decision);
  const task: Task = {id:'synthetic-role-test',projectId:'default',title:'Add boilerplate',description:'',
    agentType:'claude',model:'stale-cloud-model',repoPath:dir,priority:'medium',columnId:'in-progress',agentStatus:'idle',createdAt:1};
  await new Promise<void>((resolve,reject) => {
    const timer=setTimeout(()=>reject(new Error('worker did not finish')),2000);
    manager.startAgent(task,status=>{if(status==='complete'){clearTimeout(timer);resolve();}else if(status==='failed'){clearTimeout(timer);reject(new Error('worker failed'));}});
  });
  assert.deepEqual(calls.map(({agent,model})=>[agent,model]),[['opencode','lab-local/deep']]);
  assert.match(calls[0].system!,/Bounded local task; return for review/);
  assert.equal(task.agentType,'claude','routing does not mutate caller input');
  assert.ok((await manager.getEvents(task.id)).some(e=>e.content==='Routing: '+decision.message));
});

test('a rejected role policy launches no provider or worktree and marks the card failed', async () => {
  const manager=new AgentManager();
  manager.initTaskRolePolicy(()=>{throw new Error('invalid settings');});
  let status:string|undefined;
  const task:Task={id:'synthetic-refusal',projectId:'default',title:'x',description:'',priority:'medium',columnId:'in-progress',agentStatus:'idle',createdAt:1,useWorktree:true};
  manager.startAgent(task,next=>{status=next;});
  assert.equal(status,'failed'); assert.equal(manager.isRunning(task.id),false);
  const events=await manager.getEvents(task.id);
  assert.equal(events[0].type,'error'); assert.match(events[0].content,/No worker was started/);
});
