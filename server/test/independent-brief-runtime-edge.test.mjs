import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {service} from '../http.mjs'
import {token} from '../store.mjs'
const cfg={provider_id:'deepseek',region:'default',model:'fixture',key:'fixture-current-ai-key-short'}
const answer='合成私有简报内容'
async function fixture(t){
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close')
 const origin='http://127.0.0.1:'+port,password=token(),apiToken=token()
 let entered,release,calls=0;const started=new Promise(r=>entered=r)
 const server=service({origin,email:'owner@example.invalid',password,apiToken,path:':memory:',ai:{storageKey:'synthetic-independent-runtime-storage-key',request:async()=>{calls++;entered();await new Promise(r=>release=r);return Response.json({choices:[{message:{content:answer}}]})}}})
 server.listen(port,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();server.close();await once(server,'close')})
 async function call(path,body,cookie='',override={}){
  const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...override},body:body===undefined?undefined:JSON.stringify(body)})
  return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}
 }
 async function login(){return (await call('/web/login',{email:'owner@example.invalid',password})).cookie}
 async function seed(cookie){
  assert.equal((await call('/web/model',cfg,cookie)).status,200)
  const data={name:'fixture',kind:'webhook',prefix:'提醒',slot:1,translate:false,enabled:true,muted:false,use_ai:false,instruction:'',rule_set_id:''}
  const app=(await call('/web/apps',data,cookie)).body
  assert.equal((await call('/h/'+app.secret,{text:'合成内部通知'})).status,201)
  const auth={...data,id:app.id,use_ai:true}
  assert.equal((await call('/web/apps',auth,cookie)).status,200)
  return auth
 }
 async function begin(cookie,app){const to=new Date(),from=new Date(to.getTime()-3600000);const pre=await call('/web/brief',{mode:'preview',source_ids:[app.id],question:'归纳任务',from:from.toISOString(),to:to.toISOString()},cookie);assert.equal(pre.status,200);assert.equal(pre.body.count,1);return call('/web/brief',{mode:'analyze',ticket:pre.body.ticket},cookie)}
 return {call,login,seed,begin,started,release:()=>release(),calls:()=>calls}
}
test('negative: brief rejects completed provider response after owner logout',async t=>{
 const f=await fixture(t),c=await f.login();const a=await f.seed(c)
 const p=f.begin(c,a);await f.started
 await f.call('/web/logout',{},c);f.release()
 const response=await p;assert.equal(response.status,401);assert.equal(response.body.error,'login_required');assert(!JSON.stringify(response.body).includes(answer));assert.equal(f.calls(),1)
})
test('negative: brief rejects prior provider answer after source AI permission revocation',async t=>{
 const f=await fixture(t),c=await f.login();const a=await f.seed(c)
 const p=f.begin(c,a);await f.started
 await f.call('/web/apps',{...a,use_ai:false},c);f.release()
 const response=await p;assert.equal(response.status,409);assert.equal(response.body.error,'brief_scope_changed');assert(!JSON.stringify(response.body).includes(answer))
})
test('positive: provider epoch change rejects late brief result',async t=>{
 const f=await fixture(t),c=await f.login();const a=await f.seed(c)
 const p=f.begin(c,a);await f.started
 await f.call('/web/model',{...cfg,key:'synthetic-new-key-only'},c);f.release()
 const response=await p;assert.equal(response.status,409);assert.equal(response.body.error,'brief_scope_changed');assert(!JSON.stringify(response.body).includes(answer))
})

test('source authorization revoke-restore ABA rejects pending answer; ordinary state lacks internal receipts',async t=>{
 const f=await fixture(t),c=await f.login();const a=await f.seed(c)
 const before=await f.call('/web/state',undefined,c)
 assert(before.body.messages.every(x=>!Object.hasOwn(x,'brief_app_id')&&!Object.hasOwn(x,'brief_app_revision')))
 const p=f.begin(c,a);await f.started
 await f.call('/web/apps',{...a,use_ai:false},c)
 await f.call('/web/apps',{...a,use_ai:true},c);f.release()
 const r=await p;assert.equal(r.status,409);assert.equal(r.body.error,'brief_scope_changed')
 const after=await f.call('/web/state',undefined,c);assert.deepEqual(after.body.messages,before.body.messages)
})
test('normal brief and unrelated source changes keep exact provider answer',async t=>{
 const f=await fixture(t),c=await f.login();const a=await f.seed(c)
 const unrelated=(await f.call('/web/apps',{...a,id:undefined,name:'unrelated',use_ai:true},c)).body
 const p=f.begin(c,a);await f.started
 await f.call('/web/apps',{...a,id:unrelated.id,name:'unrelated',use_ai:false},c);f.release()
 const r=await p;assert.equal(r.status,200);assert.equal(r.body.engine,'ai');assert.equal(r.body.text,answer)
})
test('source disabled in flight rejects pending answer; not-yet-authorized messages do not bind model response',async t=>{
 const f=await fixture(t),c=await f.login();const a=await f.seed(c)
 const excluded=(await f.call('/web/apps',{...a,id:undefined,name:'excluded-source',use_ai:false},c)).body
 assert.equal((await f.call('/h/'+excluded.secret,{text:'未授权来源合成通知'})).status,201)
 const p=f.begin(c,a);await f.started
 await f.call('/web/apps',{...a,enabled:false},c);f.release()
 const r=await p;assert.equal(r.status,409);assert.equal(r.body.error,'brief_scope_changed')
})
