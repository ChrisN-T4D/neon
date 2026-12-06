import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { policyHits, classify } from '../core/policy/classify.mjs';
import { errorData, makeDiagnostic, saveDiagnostic } from '../core/engines/runners/diagnostics.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { secretMarksForFile } from './user-marks.mjs';

// Secret path/name/text rules are opt-in: apply the classic secret list for these classification checks.
secretMarksForFile();

test('search text is distinct from resources in development source', () => {
  for (const cmd of [
    "grep -R -n -E 'student data|safety systems' /home/neon/workspace/app/gateway",
    "rg -n student /home/neon/webapp/src",
    "grep -e student -e grading /home/neon/webapp/src",
    "rg --regexp=student /home/neon/webapp/src",
    "grep -estudent /home/neon/webapp/src",
    "grep -m 2 student /home/neon/webapp/src",
    "grep -- student /home/neon/webapp/src",
    "grep -e .env -e id_ed25519 /home/neon/webapp/src",
    "grep .env /tmp",
  ]) assert.equal(policyHits(classify(cmd).segs, 'cloud'), null, cmd);
});
test('protected secret resources remain blocked, including pattern files and chains; path-only privacy walls are removed', () => {
  for (const cmd of [
    "grep hello /home/neon/.ssh/config",
    "rg -e hello /home/neon/.aws/credentials",
    "grep -f /home/neon/.env /home/neon/webapp/src",
    "grep --file=/home/neon/.env /home/neon/webapp/src",
    "grep -f/home/neon/.env /home/neon/webapp/src",
    "grep hello /home/neon/webapp/src && cat /home/neon/.ssh/id_ed25519",
  ]) assert.equal(policyHits(classify(cmd).segs, 'cloud')?.kind, 'secret', cmd);
  for (const cmd of [
    "grep student /home/neon/workspace/private/grades",
    "rg -e hello /srv/students/files",
    "docker logs nextcloud",
    "rg hello /home/neon",
  ]) assert.equal(policyHits(classify(cmd).segs, 'cloud'), null, cmd);
  assert.equal(policyHits(classify("cat /srv/students/paper").segs, 'local'), null);
  assert.equal(policyHits(classify("cat /home/neon/.ssh/id_ed25519").segs, 'local')?.kind, 'secret');
});
test('unknown search flags keep conservative classification', () => {
  assert.equal(policyHits(classify("grep --unknown .env /tmp").segs, 'cloud')?.kind, 'secret');
});
test('reports preserve operational metadata without arbitrary error content', () => {
  const text = 'This request was blocked by our safety systems. Reason: Potentially unintended activity. confidential-marker ' + 'x'.repeat(500);
  const data = errorData(text, { source:'provider', error: {code:'request_blocked',request_id:'req_12345678',status:403, prompt:'private-marker'} });
  const report = makeDiagnostic(data, {runner:'codex'});
  assert.equal(report.kind,'safety_block'); assert.equal(report.source,'provider');
  assert.equal(report.requestId,'req_12345678'); assert.equal(report.status,403);
  assert.equal(report.providerReason,'Potentially unintended activity');
  assert.ok(!JSON.stringify(report).includes('confidential-marker'));
  assert.ok(!JSON.stringify(report).includes('private-marker'));
  const dir = mkdtempSync(join(tmpdir(),'neon-report-'));
  assert.equal(saveDiagnostic(dir,report),true);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'last-error.json'),'utf8')),report);
  assert.equal(makeDiagnostic({message:'unexplained'},{}).kind,'unknown');
  assert.equal(makeDiagnostic({diagnosticHint:{kind:'hacked',source:'hacked',code:'private-marker',requestId:'private-marker'}},{}).requestId,null);
});
function setup(errorAsMessage = false) {
  const log = [], starts = []; let seq=0;
  const publish = (_s,ev) => { const out={...ev,seq:++seq};log.push(out);return out; };
  const factory = () => ({
    id:'codex',klass:'cloud',supportsSteer:false,
    start(opts) { starts.push(opts); return {cancel(){},events:(async function*(){
      yield {v:1,id:'started',at:new Date().toISOString(),type:'run.started',data:{runner:'codex',thread:'old-thread'}};
      if(starts.length===1) yield {
        v:1,id:'blocked',at:new Date().toISOString(),
        type:errorAsMessage?'message':'run.error',
        data:errorAsMessage?{role:'assistant',text:'This request was blocked by our safety systems. Reason: Potentially unintended activity.'}
          :errorData('This request was blocked by our safety systems. Reason: Potentially unintended activity.',{source:'provider'})
      };
      else yield {v:1,type:'run.finished',data:{reason:'done'}};
    })()}; }
  });
  const dir=mkdtempSync(join(tmpdir(),'neon-recover-'));
  const mgr=new ChatManager({publish,history:()=>log,runnerFactories:{codex:factory},runnerInfo:[{id:'codex',klass:'cloud'}],persona:'persona',dir,cwd:'/tmp',brief:async()=>{throw new Error('Recovery must not generate a brief');}});
  const settle=async()=>{for(let i=0;i<100&&mgr.run;i++)await new Promise(r=>setTimeout(r,2));assert.equal(mgr.run,null);};
  return {mgr,starts,log,settle,dir};
}
for(const asMessage of [false,true]) test('fresh recovery excludes blocked context; message refusal='+asMessage,async()=>{
  const {mgr,starts,log,settle,dir}=setup(asMessage);
  await mgr.send('old confidential context');await settle();
  assert.equal(log.find(e=>e.type==='run.error')?.data.diagnostic.kind,'safety_block');
  assert.ok(readFileSync(join(dir,'diagnostics','last-error.json'),'utf8'));
  const first=mgr.status.segment;
  await mgr.recover();
  assert.notEqual(mgr.status.segment,first);
  await mgr.send('continue safely');await settle();
  assert.equal(starts[1].resume,undefined);
  assert.ok(!starts[1].prompt.includes('old confidential context'));
  assert.ok(!starts[1].systemPrompt.includes('old confidential context'));
  assert.equal(mgr.seg.brief,null); assert.equal(mgr.seg.previous,null);
  assert.ok(log.some(e=>e.type==='message'&&e.data.text==='old confidential context'));
});
test('recovery refuses while a run is active',async()=>{
  const {mgr}=setup();mgr.run={cancel(){}};
  await assert.rejects(()=>mgr.recover(),/Stop the current reply/);
});
