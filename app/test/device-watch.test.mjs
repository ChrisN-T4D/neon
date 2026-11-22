import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceStatus } from '../jobs/device-status.mjs';
import { runCheck } from '../jobs/checks.mjs';
const registry={describeTools:()=>[{name:'device_status'}],call:async(name,args)=>{assert.equal(name,'device_status');return {text:JSON.stringify({[args.device]:{overall:'up',probes:[]}})}}};
const nodes=(row)=>({describeTools:()=>[],call:async()=>({text:row})});
test('uses registry probes for existing watches',async()=>assert.deepEqual(await runCheck('device','home-assistant',{deviceStatus:id=>deviceStatus(registry,id)}),{ok:true,detail:'up'}));
test('uses paired node when registry absent',async()=>{assert.equal((await runCheck('device','gpuhost',{deviceStatus:id=>deviceStatus(nodes('gpuhost: control YES | up (paired) | Linux'),id)})).ok,true);assert.equal((await runCheck('device','gpuhost',{deviceStatus:id=>deviceStatus(nodes('gpuhost: NOT ANSWERING (timeout)'),id)})).ok,false);assert.equal((await runCheck('device','gpuhost',{deviceStatus:id=>deviceStatus(nodes('mainhost: control YES | up (paired)'),id)})).ok,false)});
