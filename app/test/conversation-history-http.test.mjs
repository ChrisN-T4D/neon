import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';

test('history MCP discovery, privacy, session isolation, pagination and approval pauses', async (t) => {
 const dir=mkdtempSync(join(tmpdir(),'history-http-'));
 let paused=false;
 const srv=createSessionServer({dir,tokens:{
 cloud:{user:'cloud',kind:'agent',class:'cloud',scope:'mcp-shell'},
 local:{user:'local',kind:'agent',class:'local',scope:'mcp-shell'},
 doc:{user:'local',kind:'agent',class:'local',scope:'mcp-shell',docSession:'doc-test'}
 },asks:{checkPaused:()=>paused?{kind:'approval'}:null}});
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));
 t.after(()=>{srv.closeAllConnections();srv.close();rmSync(dir,{recursive:true,force:true});});
 const rpc=async(token,method,params={})=>{
 const r=await fetch('http://127.0.0.1:'+srv.address().port+'/mcp/shell',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 assert.equal(r.status,200);return (await r.json()).result;
 };
 const add=(session,seq,dataClass,text,type='message')=>srv.store.append(session,{v:1,id:'event-'+session+'-'+seq,at:new Date().toISOString(),segment:'segment-'+seq,type,dataClass,actor:{kind:'system',id:'test'},data:{text}});
 const full='review-body-'+ 'z'.repeat(25000);
 add('main',1,'normal',full,'tool.result');
 add('main',2,'private','protected-review');
 add('main',3,'student','protected-review');
 add('main',4,undefined,'unclassified-review');
 add('doc-test',1,'private','document-only');
 const listed=await rpc('cloud','tools/list');
 assert.ok(listed.tools.some(x=>x.name==='conversation_history'));
 const call=async(token,args={})=>rpc(token,'tools/call',{name:'conversation_history',arguments:args});
 let args={maxChars:1000}, reconstructed='';
 do{const r=await call('cloud',args);assert.equal(r.isError,false);const page=JSON.parse(r.content[0].text);reconstructed+=page.chunks.map(c=>c.text).join('');args=page.next&&{...page.next,maxChars:1000};}while(args);
 assert.equal(JSON.parse(reconstructed).data.text,full);
 const protectedPage=JSON.parse((await call('cloud',{query:'protected-review'})).content[0].text);
 assert.equal(protectedPage.chunks.length,0);
 assert.equal(JSON.parse((await call('local',{query:'protected-review'})).content[0].text).chunks.length,2);
 const docPage=JSON.parse((await call('doc')).content[0].text);
 assert.equal(docPage.chunks.length,1);assert.match(docPage.chunks[0].text,/document-only/);
 assert.equal(JSON.parse((await call('doc',{query:'review',session:'main'})).content[0].text).chunks.length,0);
 paused=true;assert.equal((await call('cloud')).isError,true);
});
