import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConversation } from '../core/chat/history-tool.mjs';
test('full review survives pagination across segment and engine changes', () => {
 const review = 'REVIEW ' + 'x'.repeat(30000);
 const events = [{seq:1,segment:'old',actor:{id:'claude'},dataClass:'normal',type:'message',data:{text:review}},
 {seq:2,segment:'new',actor:{id:'codex'},dataClass:'normal',type:'ask.question',data:{text:'review card'}}];
 let args={maxChars:1000}, texts=new Map(), pages=0;
 do {const r=readConversation(events,args,{class:'cloud'});for(const c of r.chunks)texts.set(c.seq,(texts.get(c.seq)??'')+c.text); args=r.next&&{...r.next,maxChars:1000};assert.ok(++pages<100);} while(args);
 assert.deepEqual([...texts.values()],events.map(JSON.stringify));
});
test('cloud never searches or returns private, student, or unclassified events',()=>{
 const events=['normal','private','student',undefined].map((dataClass,i)=>({seq:i+1,dataClass,data:{text:'needle'}}));
 assert.equal(readConversation(events,{query:'needle'},{class:'cloud'}).chunks.length,1);
 assert.equal(readConversation(events,{query:'needle'},{class:'local'}).chunks.length,4);
});
test('search returns full matched tool result and redacts before searching',()=>{
 const events=[{seq:1,dataClass:'normal',type:'tool.result',data:{text:'review needle SECRET'}}];
 const redact=s=>s.replaceAll('SECRET','[redacted]');
 assert.equal(readConversation(events,{query:'SECRET'},{class:'cloud'},redact).chunks.length,0);
 assert.match(readConversation(events,{query:'needle'},{class:'cloud'},redact).chunks[0].text,/redacted/);
});
test('rejects invalid pagination and treats offset only as belonging to its event',()=>{
 assert.throws(()=>readConversation([],{fromSeq:-1}));
 const events=[{seq:2,dataClass:'normal',data:{text:'hello'}}];
 assert.equal(readConversation(events,{fromSeq:1,offset:99},{class:'cloud'}).chunks[0].offset,0);
 assert.throws(()=>readConversation(events,{fromSeq:2,offset:999},{class:'cloud'}));
});
