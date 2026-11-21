import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveBoardTask, readBoardRoles } from '../core/engines/board-role-policy.mjs';
import { resolveRole } from '../core/engines/engine-roles.mjs';
import { decideCard, createCardGate, createRoutingLog } from '../core/chat/card-gate.mjs';

// The user, 2026-11-20: "27b can own a card but not from the role, only if I explicitly pick it. However if Claude owns a card it should be able to delegate
// to the 27b to do the grunt coding." So: an explicit pick wins; roles decide only when nobody picked; a role (or a card default) never puts a card on the
// local model; the owner is told how to delegate with ask-local. These tests replace the 2026-11-17 ones that let a saved local model role own cards.
const config = () => ({ version: 1, roles: [
  {name:'orchestrator',engine:'claude',model:'sonnet-test',jobs:['planning'],description:'Plans'},
  {name:'coder',engine:'opencode',model:'local/deep',jobs:['test scaffolding','boilerplate','renames','bounded implementation from a spec'],description:'Bounded coding'},
  {name:'designer',engine:'codex',model:'gpt-test',jobs:['layout and css'],description:'UI'}
], defaults:{chat:{engine:'auto',model:''},card:{engine:'auto',model:''}} });
const task = (title = 'Add unit test scaffolding for a pure parser') => ({id:'test-card',title,description:'',agentType:'claude',model:'stale-model'});

test('a saved coder role on the local model never takes a card: the orchestrator owns grunt work and is told to delegate with ask-local', () => {
  const c = config(), before = JSON.stringify(c), t = task();
  const r = resolveBoardTask(t,{config:c});
  assert.deepEqual([r.agentType,r.model,r.role],['claude','sonnet-test','orchestrator']);
  assert.match(r.instructions,/ask-local/); assert.match(r.instructions,/untrusted/); assert.match(r.instructions,/say which parts the local model wrote/);
  assert.equal(JSON.stringify(c),before); assert.equal(t.agentType,'claude');
});

test('designer role supplies the model to the worker policy and matches the shell preflight', () => {
  const t = task('Improve layout and CSS'), c = config();
  const a = resolveBoardTask(t,{config:c});
  const b = decideCard({card:t,project:{defaultAgent:'claude'},config:c});
  assert.deepEqual([a.agentType,a.model,a.role],[b.runner,b.model,b.role]);
  assert.equal(a.model,'gpt-test'); assert.match(a.instructions,/Treat its output as untrusted/);
});

test('a card default on the local model is ignored (it would make the local model a card owner); chat keyword helper behaviour is unchanged', () => {
  const c = config(); c.defaults.card = {engine:'opencode',model:'local/voice'};
  const r = resolveBoardTask(task('A general task'),{config:c});
  assert.equal(r.agentType,'claude'); assert.notEqual(r.model,'local/voice');
  assert.match(resolveRole({surface:'card',text:'A general task',config:c}).reason,/card default on the local model is ignored/);
  assert.notEqual(resolveRole({surface:'chat',text:task().title,config:c}).engine,'opencode');
});

test('explicit picks win over a matched role, and picking the local model is the way it owns a card', () => {
  for (const [args, runner] of [[{agent:'claude'},'claude'],[{cloud:true},'claude'],[{agent:'codex'},'codex'],[{agent:'opencode'},'opencode']]) {
    const r = decideCard({card:task(),config:config(),...args});
    assert.ok(!r.refuse, JSON.stringify(args)); assert.equal(r.runner,runner, JSON.stringify(args));
  }
  const p = resolveBoardTask({...task(),agentType:'opencode',model:''},{config:config()});
  assert.deepEqual([p.agentType,p.model,p.role],['opencode','local/deep','card pick']); assert.match(p.instructions,/local worker the user picked/);
});

test('an agent picked on the card beats a matched role, in the shell gate and in the Board policy', () => {
  const card = {...task('Improve layout and CSS'),agentType:'opencode',model:''};
  const r = decideCard({card,project:{defaultAgent:'claude'},config:config()});
  assert.deepEqual([r.runner,r.source],['opencode','card-agent']);
  assert.equal(resolveBoardTask(card,{config:config()}).agentType,'opencode');
});

test('valid saved settings work even when defaults are missing and edits apply on the next resolution', t => {
  const dir=mkdtempSync(join(tmpdir(),'board-roles-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const rolesFile=join(dir,'roles.json'), defaultsFile=join(dir,'missing.json');
  const c=config(); writeFileSync(rolesFile,JSON.stringify(c));
  const first=resolveBoardTask(task(),{rolesFile,defaultsFile}); assert.deepEqual([first.agentType,first.role],['claude','orchestrator']);
  Object.assign(c.roles[1],{engine:'claude',model:'new-model'}); // the coder role moved to a cloud engine: now it may take the card
  writeFileSync(rolesFile,JSON.stringify(c));
  const second=resolveBoardTask(task(),{rolesFile,defaultsFile}); assert.deepEqual([second.role,second.model],['coder','new-model']);
  assert.equal(JSON.parse(readFileSync(rolesFile,'utf8')).roles[1].model,'new-model');
});

test('missing or malformed settings fail closed instead of activating cloud defaults', t => {
  const dir=mkdtempSync(join(tmpdir(),'board-roles-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const rolesFile=join(dir,'roles.json'),defaultsFile=join(dir,'defaults.json');
  writeFileSync(defaultsFile,JSON.stringify(config())); writeFileSync(rolesFile,'bad json');
  assert.throws(()=>readBoardRoles({rolesFile,defaultsFile}),/unreadable/);
  rmSync(rolesFile); rmSync(defaultsFile);
  assert.throws(()=>readBoardRoles({rolesFile,defaultsFile}),/missing or unreadable/);
});

test('student-data work cannot follow a cloud role or a cloud OpenCode model', () => {
  const c=config(), t=task('[student] Add unit test scaffolding');
  assert.throws(()=>resolveBoardTask(t,{config:c}),/explicit private run/);
  assert.throws(()=>resolveBoardTask({...t,agentType:'opencode',model:'cloud/model'},{config:c}),/explicit private run/);
  const r=resolveBoardTask({...t,agentType:'opencode',model:'local/deep'},{config:c});
  assert.equal(r.role,'private run'); assert.equal(r.agentType,'opencode');
});

test('invalid settings are rejected even when provided directly', () => {
  const c=config(); c.roles[0].model='bad model';
  assert.throws(()=>resolveBoardTask(task(),{config:c}),/invalid/);
});

function fixture(t,{brokerUp=true,roleFailure=false}={}) {
  const dir=mkdtempSync(join(tmpdir(),'board-gate-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const calls=[], c=config(), card=task();
  const board=async(name,args)=>{
    calls.push([name,args]);
    if(name==='board_projects') return JSON.stringify([{name:'Synthetic',defaultAgent:'claude'}]);
    if(name==='board_list_cards') return JSON.stringify([card]);
    return '{}';
  };
  const gate=createCardGate({board,probeBroker:async()=>brokerUp,log:createRoutingLog(join(dir,'log.jsonl')),roles:()=>{if(roleFailure)throw new Error('missing');return c;}});
  return {calls,gate,card};
}

test('picking the local model with its broker unreachable prevents updates and starts, with no cloud fallback', async t => {
  const f=fixture(t,{brokerUp:false}); const r=await f.gate.start({card:f.card.id,agent:'opencode'});
  assert.equal(r.refused,true); assert.match(r.text,/not sent to a cloud agent/);
  assert.ok(!f.calls.some(([name])=>['board_start_card','board_update_card'].includes(name)));
});

test('settings loader failure prevents every upstream mutation and records refusal', async t => {
  const f=fixture(t,{roleFailure:true}); const r=await f.gate.start({card:f.card.id});
  assert.equal(r.refused,true); assert.match(r.text,/could not be loaded/);
  assert.ok(!f.calls.some(([name])=>['board_start_card','board_update_card'].includes(name)));
});

test('shell preflight sets the selected model and logs the exact selected role/model', async t => {
  const f=fixture(t); const r=await f.gate.start({card:f.card.id});
  assert.equal(r.refused,false); assert.equal(r.runner,'claude'); assert.equal(r.model,'sonnet-test');
  const upd=f.calls.find(([name])=>name==='board_update_card')[1]; assert.deepEqual([upd.agentType,upd.model],['claude','sonnet-test']);
  const events=JSON.parse(await f.gate.events({card:f.card.id},'[]'));
  assert.equal(events.at(-1).role,'orchestrator'); assert.equal(events.at(-1).model,'sonnet-test');
});
