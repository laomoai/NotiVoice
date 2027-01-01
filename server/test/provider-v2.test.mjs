import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {openStore,token} from '../store.mjs'
import {models} from '../model-settings.mjs'
import {preset,availableProviders,requestBudget} from '../providers.mjs'
import {service} from '../http.mjs'
import {channels} from '../channels.mjs'
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
// Reproducible standalone test of the prior four-field SQL writer and AAD.
// For exact old implementation comparison, explicitly point NV_PREVIOUS_SERVER
// at the frozen previous server checkout (no machine-specific default path).
function legacyFixtureModels(db,{storageKey}){
 const url='https://api.openai.com/v1/chat/completions',secret=createHash('sha256').update(storageKey).digest()
 db.exec(`CREATE TABLE IF NOT EXISTS ai_settings(id INTEGER PRIMARY KEY CHECK(id=1),nonce BLOB NOT NULL,tag BLOB NOT NULL,payload BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS ai_settings_epoch(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0));
 INSERT OR IGNORE INTO ai_settings_epoch(id,revision) VALUES(1,0)`)
 for(const op of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TRIGGER IF NOT EXISTS trg_ai_settings_${op.toLowerCase()}_epoch AFTER ${op} ON ai_settings
  BEGIN UPDATE ai_settings_epoch SET revision=revision+1 WHERE id=1;UPDATE apps SET processing_revision=processing_revision+1 WHERE use_ai=1;END`)
 return {
  get ai(){
   const row=db.prepare('SELECT nonce,tag,payload FROM ai_settings WHERE id=1').get()
   if(!row)return {info:null}
   try{const d=createDecipheriv('aes-256-gcm',secret,row.nonce);d.setAAD(Buffer.from(url));d.setAuthTag(row.tag);const v=JSON.parse(Buffer.concat([d.update(row.payload),d.final()]).toString());return {info:{model:v.model,host:new URL(url).hostname}}}catch{return {info:null}}
  },
  save({key,model}){
   const nonce=randomBytes(12),c=createCipheriv('aes-256-gcm',secret,nonce);c.setAAD(Buffer.from(url))
   const encrypted=Buffer.concat([c.update(JSON.stringify({key,model})),c.final()])
   db.prepare('INSERT OR REPLACE INTO ai_settings VALUES(1,?,?,?)').run(nonce,c.getAuthTag(),encrypted);return true
  }
 }
}
const oldModels=process.env.NV_PREVIOUS_SERVER
 ? (await import(pathToFileURL(resolve(process.env.NV_PREVIOUS_SERVER,'model-settings.mjs')).href)).models
 : legacyFixtureModels
// Explicit fail-closed outer network guard: all real fetch is loopback test HTTP only.
const realFetch=globalThis.fetch
globalThis.fetch=async (url,opt)=>{const u=new URL(typeof url==='string'?url:url.url||url.href);assert.equal(u.hostname,'127.0.0.1','external network blocked');return realFetch(url,opt)}
const key='synthetic-lab-key-not-real'
const k2='synthetic-lab-key-alternate'
const storageKey='synthetic-storage-secret-not-real-32+'
const base={kind:'webhook',name:'fixture',prefix:'提醒',slot:1,translate:false,enabled:true,use_ai:true,rule_set_id:''}
const cfg=(provider_id,region,model,keyValue=key)=>({provider_id,region,model,key:keyValue})
const ok=()=>Response.json({choices:[{message:{content:'连接成功'}}]})
function memory(t){const s=openStore(':memory:');t.after(()=>s.db.close());return s}
test('five fixed hosts + exact regions + official sample model budget fields',()=>{
 const p=availableProviders();assert.deepEqual(p.map(x=>x.id),['openai','deepseek','gemini','qwen','kimi']);assert(p.every(x=>x.models.length>0&&x.regions.length>0))
 assert.equal(preset('openai','default').url,'https://api.openai.com/v1/chat/completions')
 assert.equal(preset('deepseek','default').url,'https://api.deepseek.com/chat/completions')
 assert.equal(preset('gemini','default').url,'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')
 assert.equal(preset('qwen','cn').url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
 assert.equal(preset('qwen','intl').url,'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions')
 assert.equal(preset('kimi','cn').url,'https://api.moonshot.cn/v1/chat/completions');assert.equal(preset('kimi','intl').url,'https://api.moonshot.ai/v1/chat/completions')
 assert.equal(preset('qwen','127.0.0.1'),null);assert.equal(preset('openai','cn'),null);assert.equal(preset('custom','default'),null)
 assert.deepEqual(requestBudget('openai','gpt-6-luna',128),{max_completion_tokens:128,reasoning_effort:'none'})
 assert.deepEqual(requestBudget('deepseek','deepseek-flash',128),{max_tokens:128,thinking:{type:'disabled'}})
 assert.deepEqual(requestBudget('gemini','gemini-helium',128),{max_tokens:128,reasoning_effort:'minimal'})
 assert.deepEqual(requestBudget('qwen','qwen3.8-flash',128),{max_tokens:128,reasoning_effort:'none'})
 assert.deepEqual(requestBudget('kimi','kimi-k3.2-flash',128),{max_completion_tokens:128,reasoning_effort:'low'})
})
test('preset save never calls provider, key encrypted + host bound, wrong secret fails local',t=>{
 const {db}=memory(t);let calls=0
 const p=models(db,{storageKey,request:async()=>{calls++;return ok()}})
 assert.equal(p.settings.configured,false);assert.equal(p.settings.test_status,'untested')
 assert.equal(p.save(cfg('deepseek','default','deepseek-flash')),true);assert.equal(calls,0)
 assert.equal(p.settings.provider_id,'deepseek');assert.equal(p.settings.region,'default');assert.equal(p.settings.host,'api.deepseek.com');assert.equal(p.settings.configured,true)
 assert.equal(p.ai.info.model,'deepseek-flash');assert(!JSON.stringify(p.settings).includes(key));assert(!JSON.stringify(p.ai.info).includes(key))
 const row=db.prepare('select * from ai_settings_v2').get();assert(!Buffer.from(row.payload).includes(key));assert.equal(db.prepare('select count(*) n from ai_settings').get().n,0)
 assert.equal(models(db,{storageKey:'wrong-fixture-storage-key-32-chars'}).ai.info,null)
 assert.equal(models(db,{storageKey}).ai.info.model,'deepseek-flash')
 db.prepare('update ai_settings_v2 set provider_id=?').run('openai');assert.equal(p.ai.info,null)
 assert.equal(calls,0)
})
test('host/region changes revoke per-source AI consent, same origin retains explicit consent',t=>{
 const s=memory(t);const p=models(s.db,{storageKey})
 const app=s.save(base);assert.equal(s.find(app.secret).use_ai,1)
 assert(p.save(cfg('deepseek','default','deepseek-flash')));assert.equal(s.find(app.secret).use_ai,0)
 s.save({...base,id:app.id,use_ai:true});assert.equal(s.find(app.secret).use_ai,1)
 assert(p.save(cfg('deepseek','default','deepseek-v4-pro',k2)));assert.equal(s.find(app.secret).use_ai,1)
 assert(p.save(cfg('kimi','cn','kimi-k3.2-flash')));assert.equal(s.find(app.secret).use_ai,0)
 s.save({...base,id:app.id,use_ai:true})
 assert(p.save(cfg('kimi','intl','kimi-k3.1-pro',k2)));assert.equal(s.find(app.secret).use_ai,0)
 assert.equal(s.find(app.secret).rule_set_id,'')
})
test('reject arbitrary URLs, region, unknown provider, credential injection, ambiguous legacy body',t=>{
 const {db}=memory(t);const p=models(db,{storageKey})
 const good=cfg('openai','default','gpt-6-luna')
 for(const bad of [
  {...good,url:'https://127.0.0.1'},
  {...good,baseUrl:'https://attacker.invalid/'},
  {...good,provider_id:'custom'},
  {...good,region:'cn'},
  {...good,key:'short'},
  {...good,key:'a-very-long\nmalformed-key'},
  {...good,model:'\u0000fixture'},
  {...good,remove:true},
  {...good,key:null},
  {provider_id:'openai',model:'gpt-6-luna',key},
 ])assert.equal(p.save(bad),false)
 assert.equal(p.settings.configured,false)
 assert(p.save(good));assert.equal(p.save({key:k2,model:'unexpected'}),false)
 assert.equal(p.settings.provider_id,'openai')
})
test('all presets use exact fixed host, matching key, bounded synthetic probe, no stored notice leakage',async t=>{
 const s=memory(t);const requests=[];let active
 const p=models(s.db,{storageKey,request:async (url,opt)=>{
  requests.push({url,body:JSON.parse(opt.body)})
  assert.equal(url,preset(active.provider_id,active.region).url)
  assert.equal(opt.redirect,'error');assert.equal(opt.headers.Authorization,'Bearer '+active.key)
  assert(opt.signal);const b=JSON.parse(opt.body)
  assert.equal(b.model,active.model)
  assert.equal(b.messages.length,2);assert.equal(b.messages[1].content,JSON.stringify({sample:'连接测试'}))
  assert.equal(b.max_tokens??b.max_completion_tokens,128)
  return ok()
 }})
 const regimes=[
 cfg('openai','default','gpt-6-luna'),cfg('deepseek','default','deepseek-flash'),
 cfg('gemini','default','gemini-helium'),cfg('qwen','cn','qwen3.8-flash'),cfg('qwen','intl','qwen3.7-flash'),
 cfg('kimi','cn','kimi-k3.2-flash'),cfg('kimi','intl','kimi-k3.1-pro')]
 for(const next of regimes){
  active=next;assert(p.save(next));assert.equal(p.settings.test_status,'untested')
  const q=await p.test();assert.equal(q.test_status,'passed');assert(q.checked_at)
  assert.deepEqual(Object.keys(q).sort(),['checked_at','configured','test_elapsed_ms','test_http_status','test_reason','test_status']);assert.equal(q.test_reason,'ok');assert.equal(q.test_http_status,200);assert(Number.isSafeInteger(q.test_elapsed_ms));assert(!JSON.stringify(q).includes(key))
  assert.equal(p.settings.test_status,'passed')
 }
 assert.equal(requests.length,regimes.length)
 assert.equal(s.recent().length,0)
 assert.equal(models(s.db,{storageKey}).settings.test_status,'passed')
})
test('explicit probe status failed on rejection; model save clears old probe',async t=>{
 const {db}=memory(t)
 let success=false
 const p=models(db,{storageKey,request:async()=>success?ok():new Response('synthetic failure',{status:401})})
 assert.equal(await p.test(),null)
 assert(p.save(cfg('openai','default','gpt-6-luna')))
 assert.equal((await p.test()).test_status,'failed');assert.equal(p.settings.test_status,'failed')
 success=true;assert.equal((await p.test()).test_status,'passed')
 assert(p.save(cfg('openai','default','gpt-6-luna',k2)));assert.equal(p.settings.test_status,'untested')
 assert.equal(p.settings.checked_at,null)
})
test('in-flight model probe cannot mark the replacement provider tested',async t=>{
 const s=memory(t);let release,entered
 const start=new Promise(r=>entered=r)
 const a=models(s.db,{storageKey,request:async()=>{entered();await new Promise(r=>release=r);return ok()}})
 assert(a.save(cfg('deepseek','default','deepseek-flash')))
 const inflight=a.test();await start
 assert.equal(await a.test(),null)
 assert(a.save(cfg('kimi','cn','kimi-k3.2-flash')))
 release();assert.equal((await inflight).test_status,'untested')
 assert.equal(a.settings.provider_id,'kimi');assert.equal(a.settings.test_status,'untested')
})
test('rollback sees no v2 key, old conflicting writer fails closed on return, owner can reconfigure',t=>{
 const s=memory(t)
 const legacy=oldModels(s.db,{storageKey})
 assert(legacy.save({key,model:'legacy-fixture'}))
 const p=models(s.db,{storageKey});assert.equal(p.ai.info.model,'legacy-fixture')
 assert(p.save(cfg('deepseek','default','deepseek-flash',k2)))
 assert.equal(oldModels(s.db,{storageKey}).ai.info,null)
 assert.equal(s.db.prepare('select count(*) n from ai_settings').get().n,0)
 assert(legacy.save({key,model:'legacy-after-downgrade'}))
 assert.equal(p.ai.info,null);assert.equal(p.settings.configured,false)
 assert(p.save(cfg('gemini','default','gemini-helium',k2)))
 assert.equal(p.settings.provider_id,'gemini');assert.equal(p.settings.configured,true)
 assert(p.save({remove:true}));assert.equal(p.ai.info,null)
 assert.equal(s.db.prepare('select count(*) n from ai_settings').get().n,0)
 assert.equal(s.db.prepare('select count(*) n from ai_settings_v2').get().n,0)
})
async function listen(t,options){
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening')
 const port=probe.address().port;probe.close();await once(probe,'close')
 const origin='http://127.0.0.1:'+port,password=token(),apiToken=token()
 const server=service({origin,email:'owner@example.invalid',password,apiToken,path:':memory:',...options})
 server.listen(port,'127.0.0.1');await once(server,'listening')
 t.after(async()=>{server.close();await once(server,'close')})
 let cookie=''
 const call=async(path,status,body,other={})=>{
  const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...other},body:body===undefined?undefined:JSON.stringify(body)})
  assert.equal(r.status,status,path);if(path==='/web/login'&&r.ok)cookie=r.headers.get('set-cookie').split(';')[0]
  const raw=await r.text();return raw?JSON.parse(raw):null
 }
 return {call,login:()=>call('/web/login',200,{email:'owner@example.invalid',password}),state:()=>call('/web/state',200)}
}
test('HTTP probe requires owner session/strict empty body/CSRF, no raw provider response or notifications',async t=>{
 let calls=0
 const {call,login,state}=await listen(t,{ai:{storageKey,request:async()=>{calls++;return ok()}}})
 await call('/web/model-test',401,{})
 await login()
 const before=await state()
 assert.equal(before.capabilities.mcp.status,'not_published');assert.equal(before.capabilities.email,undefined)
 await call('/web/model-test',400,{})
 await call('/web/model',200,cfg('deepseek','default','deepseek-flash'))
 assert.equal(calls,0)
 await call('/web/model-test',403,{}, {origin:'https://other.invalid'})
 await call('/web/model-test',400,{sample:'would leak user content'})
 assert.equal(calls,0)
 const q=await call('/web/model-test',200,{})
 assert.equal(q.test_status,'passed');assert.equal(calls,1);assert(!JSON.stringify(q).includes('连接成功'));assert(!JSON.stringify(q).includes(key))
 const s=await state();assert.equal(s.modelSettings.test_status,'passed');assert.equal(s.messages.length,0);assert.equal(s.mail.length,0)
 assert(!JSON.stringify(s.modelSettings).includes(key))
})
test('MCP capability declarations truthful, email retired even if old configuration passed',async t=>{
 const secret='whsec_'+Buffer.from(token()).toString('base64')
 const {call,login,state}=await listen(t,{publicCapabilities:{mcp:true,email:true},mail:{domain:'example.invalid',key:token(),secret,request:async()=>{throw Error('must not send')}}})
 await login();const s=await state()
 assert.deepEqual(s.capabilities.mcp,{implemented:true,public_enabled:true,verified:false,status:'ready_unverified'})
 assert.equal(s.capabilities.email,undefined);assert.equal(s.domain,null)
 assert.equal(s.messages.length,0);assert.equal(s.mail.length,0)
 await call('/mcp',405);await call('/api/inbound/resend',404)
 await call('/mcp',401,{jsonrpc:'2.0',id:1,method:'initialize'})
 await call('/api/inbound/resend',404,{type:'email.received'})
 assert.equal((await state()).messages.length,0)
})
test('before-auth public ingress bounded; no malformed request creates notifications',async t=>{
 const {call,login,state}=await listen(t,{})
 for(let i=0;i<120;i++)await call('/mcp',401,{jsonrpc:'2.0',id:i,method:'initialize'})
 await call('/mcp',429,{jsonrpc:'2.0',id:121,method:'initialize'})
 await login();const s=await state();assert.equal(s.messages.length,0);assert.equal(s.mail.length,0)
})

test('MCP verified is operator-controlled and valid only while published',async t=>{
 const good=await listen(t,{publicCapabilities:{mcp:true,mcpVerified:true}});await good.login()
 assert.deepEqual((await good.state()).capabilities.mcp,{implemented:true,public_enabled:true,verified:true,status:'verified'})
 const bad=await listen(t,{publicCapabilities:{mcp:false,mcpVerified:true}});await bad.login()
 assert.deepEqual((await bad.state()).capabilities.mcp,{implemented:true,public_enabled:false,verified:false,status:'not_published'})
})

test('new preset ordinary delivery honours per-source opt-in, rule-first and sensitive guard; no external traffic',async t=>{
 const store=memory(t);let calls=0
 const c=channels(store,{ai:{storageKey,request:async(url,opt)=>{
  calls++;assert.equal(url,preset('deepseek','default').url);assert.equal(opt.redirect,'error')
  return Response.json({choices:[{message:{content:'任务已完成'}}]})
 }}})
 t.after(()=>c.close())
 assert(c.saveModel(cfg('deepseek','default','deepseek-flash')))
 const a=store.save({...base,use_ai:false})
 const send=(app,text,external_id)=>c.accept({p:'/h/'+app.secret,post:true,headers:{},raw:JSON.stringify({text,external_id}),origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
 await send(a,'Task complete','off');assert.equal(calls,0)
 store.save({...base,id:a.id,use_ai:true,rule_set_id:'market-v1'})
 await send(a,'Price crossed above 2 (at 3)','fixed');assert.equal(calls,0)
 await send(a,'验证码 123456','sensitive');assert.equal(calls,0)
 await send(a,'Task complete','on');assert.equal(calls,1)
 assert.equal(store.recent()[0].engine,'ai')
})

test('probe diagnostic categories are bounded and contain no provider text, key or user notice; old receipt stays compatible',async t=>{
 const {db}=memory(t);let response;let calls=0
 const p=models(db,{storageKey,request:async(url,opt)=>{calls++;assert.equal(url,preset('deepseek','default').url);const body=JSON.parse(opt.body);assert.equal(body.max_tokens,128);assert.deepEqual(body.thinking,{type:'disabled'});assert.equal(body.messages[1].content,JSON.stringify({sample:'连接测试'}));return response()}})
 assert(p.save(cfg('deepseek','default','deepseek-flash')))
 const oldTime='2026-12-31T06:15:45.115Z';const rev=db.prepare('SELECT revision FROM ai_settings_epoch').get().revision
 db.prepare('INSERT INTO ai_settings_probe VALUES(1,?,?,?)').run(rev,'failed',oldTime)
 assert.equal(p.settings.test_status,'failed');assert.equal(p.settings.test_reason,null);assert.equal(p.settings.checked_at,oldTime)
 const variants=[...[401,402,403,429,500,400].map((status,i)=>[()=>new Response('must-not-leak '+key,{status}),['authentication','balance','forbidden','rate_limited','provider_unavailable','provider_rejected'][i],status]),[()=>{throw new DOMException('private network details','TimeoutError')},'timeout',null],[()=>{throw Error('raw '+key)},'network',null],[()=>new Response('not valid JSON '+key),'invalid_response',200],[()=>Response.json({choices:[{message:{content:null,reasoning_content:'secret reasoning'}}]}),'empty_content',200],[()=>Response.json({choices:[{message:{content:key}}]}),'private_response',200],[ok,'ok',200]]
 for(const [make,reason,status] of variants){response=make;const result=await p.test();assert.equal(result.test_reason,reason);assert.equal(result.test_http_status,status);assert.equal(result.test_status,reason==='ok'?'passed':'failed');assert(Number.isSafeInteger(result.test_elapsed_ms));assert(!JSON.stringify(result).includes(key));assert(!JSON.stringify(result).includes('must-not-leak'));assert.equal(models(db,{storageKey}).settings.test_reason,reason)}
 assert.equal(calls,variants.length);assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,0)
 // Exact old writer can overwrite its four-field receipt without old diagnostics leaking.
 db.prepare('UPDATE ai_settings_probe SET checked_at=?').run('2026-12-31T06:16:00Z');assert.equal(p.settings.test_reason,null)
 assert(p.save(cfg('deepseek','default','deepseek-flash',k2)));assert.equal(p.settings.test_reason,null);assert.equal(db.prepare('SELECT count(*) n FROM ai_settings_probe_detail').get().n,0)
})
