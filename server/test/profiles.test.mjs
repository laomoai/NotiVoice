import test from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../store.mjs'
import {models} from '../model-settings.mjs'
import {preset} from '../providers.mjs'
import {channels} from '../channels.mjs'
import {service} from '../http.mjs'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const original=process.env.NV_PROFILE_PREVIOUS_SERVER?await import(pathToFileURL(join(process.env.NV_PROFILE_PREVIOUS_SERVER,'model-settings.mjs')).href):null
const keyA='synthetic-fixture-openai-only-A',keyB='synthetic-fixture-deepseek-only-B',keyC='synthetic-fixture-qwen-cn-C',keyD='synthetic-fixture-qwen-intl-D',keyE='synthetic-fixture-recovery-E',storageKey='synthetic-profile-storage-no-real-key-32'
const all=[keyA,keyB,keyC,keyD,keyE]
const P=(provider_id,region='default')=>({provider_id,region}), A=P('openai'),B=P('deepseek'),C=P('qwen','cn'),D=P('qwen','intl')
const legacy=(p,model,key)=>({...p,model,key}), save=(p,model,key,rev=0)=>({action:'save',...p,model,expected_revision:rev,...(key===undefined?{}:{key})}), action=(a,p,rev)=>({action:a,...p,expected_revision:rev})
const active=(p,q)=>assert.deepEqual(p.settings.active_profile,q)
const item=(p,q)=>p.settings.profiles.find(r=>r.provider_id===q.provider_id&&r.region===q.region)
const ok=()=>Response.json({choices:[{message:{content:'连接成功'}}]})
const noNetwork=globalThis.fetch;globalThis.fetch=async(url,opt)=>{assert.equal(new URL(typeof url==='string'?url:url.url||url.href).hostname,'127.0.0.1','no external network');return noNetwork(url,opt)}
function fixture(t,request=async()=>{throw Error('provider should not run')}){const s=openStore(':memory:');t.after(()=>s.db.close());return {s,p:models(s.db,{storageKey,request})}}
function safe(p){const raw=JSON.stringify(p.settings);for(const key of all)assert(!raw.includes(key));assert(!raw.includes(storageKey))}
function probeView(x){return [x.test_status,x.test_reason,x.test_http_status]}
const source={name:'source',prefix:'',slot:1,translate:false,enabled:true,kind:'webhook',rule_set_id:'',use_ai:true}

test('B exact prior single active migration: ciphertext unchanged, failure bound to only matching epoch, no lost overwritten provider recovery',{skip:!original},async t=>{
 const s=openStore(':memory:');t.after(()=>s.db.close());let calls=0
 const old=original.models(s.db,{storageKey,request:async()=>{calls++;return new Response('private provider error',{status:401})}})
 assert(old.save(legacy(B,'deepseek-flash',keyB)));assert(old.save(legacy(A,'gpt-6-luna',keyA)));const oldResult=await old.test();assert.equal(oldResult.test_status,'failed');assert.equal(calls,1)
 const snap=s.db.prepare('SELECT * FROM ai_settings_v2').get(),epoch=s.db.prepare('SELECT revision FROM ai_settings_epoch').get().revision
 const p=models(s.db,{storageKey});active(p,A);assert.equal(p.settings.profiles.length,1);assert.equal(item(p,B),undefined);assert.deepEqual(probeView(item(p,A)),['failed',oldResult.test_reason??null,oldResult.test_http_status??null]);assert.equal(item(p,A).checked_at,oldResult.checked_at);assert.equal(p.settings.test_status,'failed')
 const after=s.db.prepare('SELECT * FROM ai_settings_v2').get();assert.deepEqual(after,snap);assert.equal(s.db.prepare('SELECT revision FROM ai_settings_epoch').get().revision,epoch)
 const pr=s.db.prepare('SELECT nonce,tag,payload FROM ai_profiles').get();for(const field of ['nonce','tag','payload'])assert.deepEqual(pr[field],snap[field]);safe(p);assert.equal(calls,1)
})
test('B independently save/test two providers and two regions; explicit active, no Key refill, no automatic calls or source-authority change',async t=>{
 const requests=[];const keys=new Map([[preset('openai','default').url,keyA],[preset('deepseek','default').url,keyB],[preset('qwen','cn').url,keyC],[preset('qwen','intl').url,keyD]])
 const {s,p}=fixture(t,async(url,opt)=>{assert.equal(opt.headers.Authorization,'Bearer '+keys.get(url));requests.push([url,JSON.parse(opt.body).model]);return url===preset('deepseek','default').url?new Response('synthetic rejection',{status:402}):ok()})
 assert(p.save(save(A,'gpt-6-luna',keyA)));assert(p.save(save(B,'deepseek-flash',keyB)));assert(p.save(save(C,'qwen3.8-flash',keyC)));assert(p.save(save(D,'qwen3.7-flash',keyD)));assert.equal(requests.length,0);active(p,null);assert.equal(p.settings.configured,false);assert.equal(p.settings.profiles.length,4)
 assert(p.save(action('activate',A,item(p,A).revision)));active(p,A);const app=s.save(source),epoch=s.db.prepare('SELECT revision FROM ai_settings_epoch').get().revision
 const r=await p.test(preset(B.provider_id,B.region),item(p,B).revision);assert.equal(r.provider_id,B.provider_id);assert.deepEqual(probeView(r),['failed','balance',402]);assert.equal(item(p,A).test_status,'untested');assert.equal(item(p,B).test_status,'failed');active(p,A);assert.equal(s.find(app.secret).use_ai,1);assert.equal(s.db.prepare('SELECT revision FROM ai_settings_epoch').get().revision,epoch)
 const r2=await p.test(preset(A.provider_id,A.region),item(p,A).revision);assert.equal(r2.test_status,'passed');assert.equal(p.settings.test_status,'passed');assert.equal(item(p,B).test_status,'failed')
 const revB=item(p,B).revision;assert(p.save(save(B,'deepseek-v4-pro',undefined,revB)));assert.equal(requests.length,2);active(p,A);assert.equal(item(p,B).test_status,'untested');assert.equal(item(p,A).test_status,'passed');assert.equal(s.find(app.secret).use_ai,1)
 assert(p.save(action('activate',B,item(p,B).revision)));active(p,B);assert.equal(p.ai.info.model,'deepseek-v4-pro');assert.equal(s.find(app.secret).use_ai,0);assert.equal(item(p,A).test_status,'passed');assert.equal(requests.length,2)
 await p.test();assert.deepEqual(requests.at(-1),[preset('deepseek','default').url,'deepseek-v4-pro']);assert(p.save(action('activate',A,item(p,A).revision)));assert.equal(p.settings.test_status,'passed');assert.equal(requests.length,3);safe(p)
 const restarted=models(s.db,{storageKey});active(restarted,A);assert.equal(restarted.settings.profiles.length,4);assert.equal(item(restarted,B).test_status,'failed');safe(restarted)
})
test('B active same destination model edit preserves consent, only its test clears, inactive deletion and active removal no fallback',async t=>{
 const {s,p}=fixture(t,async()=>ok());assert(p.save(legacy(A,'gpt-6-luna',keyA)));const app=s.save(source);await p.test();assert.equal(item(p,A).test_status,'passed');assert(p.save(save(B,'deepseek-flash',keyB)));await p.test(preset('deepseek','default'),item(p,B).revision)
 const priorRev=item(p,A).revision;assert(p.save(save(A,'gpt-6-sol',undefined,priorRev)));assert(item(p,A).revision>priorRev);assert.equal(item(p,A).test_status,'untested');assert.equal(item(p,B).test_status,'passed');assert.equal(s.find(app.secret).use_ai,1);active(p,A)
 assert(p.save(action('remove',B,item(p,B).revision)));active(p,A);assert.equal(item(p,B),undefined);assert.equal(s.find(app.secret).use_ai,1)
 assert(p.save(save(C,'qwen3.8-flash',keyC)));assert(p.save(action('remove',A,item(p,A).revision)));active(p,null);assert.equal(p.ai.info,null);assert.equal(s.find(app.secret).use_ai,0);assert.equal(s.db.prepare('SELECT count(*) n FROM ai_settings_v2').get().n,0);assert(item(p,C).configured);assert(!item(p,C).active);safe(p)
})
test('B stale CAS and deletion/recreation ABA cannot overwrite configuration or stale in-flight profile test',async t=>{
 let resume;const pending=new Promise(r=>resume=r),{s,p}=fixture(t,async()=>{await pending;return ok()});assert(p.save(save(A,'gpt-6-luna',keyA)));let rev=item(p,A).revision
 const second=models(s.db,{storageKey});assert(second.save(save(A,'gpt-6-sol',undefined,rev)));assert(!p.save(save(A,'gpt-6-luna',keyB,rev)));assert.equal(item(p,A).model,'gpt-6-sol');rev=item(p,A).revision
 const inFlight=p.test(preset('openai','default'),item(p,A).revision);assert(second.save(action('remove',A,rev)));assert(second.save(save(A,'gpt-6-luna',keyA)));assert(item(second,A).revision>rev);resume();const result=await inFlight;assert.equal(result.error,'model_profile_changed');assert.equal(item(p,A).test_status,'untested');assert.equal(s.db.prepare('SELECT count(*) n FROM ai_profile_probe').get().n,0)
})
test('B actual prior rollback writer cannot silently restore stale Key; explicit recover blocks former active and preserves inactive profile',{skip:!original},async t=>{
 const {s,p}=fixture(t);assert(p.save(legacy(A,'gpt-6-luna',keyA)));assert(p.save(save(B,'deepseek-flash',keyB)));assert(p.save(save(C,'qwen3.8-flash',keyC)));const app=s.save(source)
 const old=original.models(s.db,{storageKey});assert.equal(old.ai.info.model,'gpt-6-luna');assert(old.save(legacy(A,'gpt-6-sol',keyD)));assert.equal(old.ai.info.model,'gpt-6-sol')
 assert.equal(p.settings.profile_conflict,true);assert.equal(p.ai.info,null);assert(!p.save(action('activate',B,item(p,B).revision)));assert(!p.save(save(B,'deepseek-flash',undefined,item(p,B).revision)));assert(!p.save(action('remove',B,item(p,B).revision)));assert.equal(await p.test(preset('deepseek','default'),item(p,B).revision),null)
 const target=item(p,B);assert(p.save({action:'recover',...B,model:'deepseek-flash',key:keyE,expected_revision:target.revision}));assert.equal(p.settings.profile_conflict,false);active(p,B);assert.equal(s.find(app.secret).use_ai,0);assert.equal(item(p,A).requires_key,true);assert.equal(item(p,A).configured,false);assert(item(p,C).configured);assert(!p.save(action('activate',A,item(p,A).revision)));assert(!p.save(save(A,'gpt-6-luna',undefined,item(p,A).revision)));assert(p.save(save(A,'gpt-6-luna',keyA,item(p,A).revision)));assert.equal(item(p,A).configured,true);safe(p)
 const oldAgain=original.models(s.db,{storageKey});assert.equal(oldAgain.ai.info.model,'deepseek-flash');assert.equal(oldAgain.settings.provider_id,'deepseek')
})
test('B inactive saved credentials are protected in all runtime input, no active fallback, bad model IDs not exported',async t=>{
 const s=openStore(':memory:');t.after(()=>s.db.close());let calls=0;const c=channels(s,{ai:{storageKey,request:async()=>{calls++;return ok()}}});t.after(()=>c.close());assert(c.saveModel(legacy(A,'gpt-6-luna',keyA)));assert(c.saveModel(save(B,'deepseek-flash',keyB)));assert(c.ai.containsCredential({text:keyB}));assert(!c.saveModel(save(C,keyB,keyC)))
 const app=s.save({...source,use_ai:true});const send=(status,data)=>({status,data}),raw=JSON.stringify({text:'notice '+keyB,external_id:'test-inactive-secret'});const out=await c.accept({p:'/h/'+app.secret,post:true,headers:{'content-type':'application/json'},raw,origin:'https://fixture.invalid',send,fail:send,limited:()=>false});assert.equal(out.status,422);assert.equal(s.recent().length,0);assert.equal(calls,0)
 const m=c.state().modelSettings;const a=m.profiles.find(x=>x.provider_id==='openai');assert(c.saveModel(action('remove',A,a.revision)));assert.equal(c.ai.info,null);assert(c.ai.containsCredential('x'+keyB));assert.equal(calls,0)
})

test('B owner-only explicit per-profile HTTP contract, stale draft, no Key disclosure, no activation by testing',async t=>{
 let calls=0;const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close');const origin='http://127.0.0.1:'+port,password='synthetic-owner-password-fixture',apiToken='synthetic-api-token-fixture'
 const server=service({origin,email:'owner@example.invalid',password,apiToken,path:':memory:',ai:{storageKey,request:async(url,opt)=>{calls++;assert.equal(url,preset('deepseek','default').url);assert.equal(opt.headers.Authorization,'Bearer '+keyB);assert.equal(JSON.parse(opt.body).messages[1].content,JSON.stringify({sample:'连接测试'}));return ok()}}});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();server.close();await once(server,'close')})
 let cookie='';const call=async(path,status,body,extra={})=>{const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...extra},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(r.status,status,path);if(path==='/web/login'&&r.ok)cookie=r.headers.get('set-cookie').split(';')[0];return await r.json()};const view=async()=>await call('/web/state',200)
 await call('/web/model',401,save(A,'gpt-6-luna',keyA));await call('/web/model-test',401,{...B,expected_revision:1})
 await call('/web/login',200,{email:'owner@example.invalid',password})
 await call('/web/model',403,save(A,'gpt-6-luna',keyA),{origin:'https://other.invalid'})
 await call('/web/model',400,save(B,'deepseek-flash',undefined));await call('/web/model',200,save(A,'gpt-6-luna',keyA));await call('/web/model',200,save(B,'deepseek-flash',keyB));let state=await view();assert.equal(state.modelSettings.active_profile,null);assert.equal(calls,0)
 const a=state.modelSettings.profiles.find(x=>x.provider_id==='openai'),b=state.modelSettings.profiles.find(x=>x.provider_id==='deepseek');assert(a.configured&&b.configured);assert.equal(a.active,false);assert.equal(b.test_status,'untested');for(const key of all)assert(!JSON.stringify(state.modelSettings).includes(key))
 await call('/web/model',200,action('activate',A,a.revision));await call('/web/model',400,{...save(B,'deepseek-v4-pro',undefined,b.revision),expected_revision:0});await call('/web/model-test',400,{provider_id:'deepseek',region:'default',sample:'private'});await call('/web/model-test',400,{provider_id:'custom',region:'default'});await call('/web/model-test',403,{...B,expected_revision:b.revision},{origin:'https://other.invalid'});assert.equal(calls,0)
 await call('/web/model-test',400,B);assert.equal((await call('/web/model-test',409,{...B,expected_revision:b.revision+1})).error,'model_profile_changed');assert.equal(calls,0);const r=await call('/web/model-test',200,{...B,expected_revision:b.revision});assert.equal(r.provider_id,'deepseek');assert.equal(r.region,'default');assert.equal(r.test_status,'passed');assert.equal(calls,1);state=await view();assert.deepEqual(state.modelSettings.active_profile,A);assert.equal(state.modelSettings.profiles.find(x=>x.provider_id==='openai').test_status,'untested');assert.equal(state.modelSettings.profiles.find(x=>x.provider_id==='deepseek').test_status,'passed');assert.equal(state.messages.length,0)
 const refuse=await call('/web/password-change',400,{current:password,newPassword:keyB,confirm:keyB});assert.equal(refuse.error,'password_conflict');for(const key of all)assert(!JSON.stringify(state.modelSettings).includes(key))
})

test('B old target rollback safety: reject every saved profile, allow profile-aware target; no Key output',async t=>{
 const {checkProfileRollback}=await import('../profile-rollback-check.mjs'),folder=mkdtempSync(join(tmpdir(),'nv-profile-rollback-')),path=join(folder,'db');t.after(()=>rmSync(folder,{recursive:true,force:true}))
 const s=openStore(path);t.after(()=>s.db.close());const p=models(s.db,{storageKey});const old=folder,current=new URL('../',import.meta.url).pathname
 assert.deepEqual(checkProfileRollback(path,old),{allowed:true,reason:'no_additional_saved_keys'})
 assert(p.save(legacy(A,'gpt-6-luna',keyA)));assert.deepEqual(checkProfileRollback(path,old),{allowed:false,reason:'target_lacks_saved_profile_key_protection'})
 assert(p.save(save(B,'deepseek-flash',keyB)));assert.deepEqual(checkProfileRollback(path,old),{allowed:false,reason:'target_lacks_saved_profile_key_protection'});assert.equal(checkProfileRollback(path,current).allowed,true)
 assert(p.save(action('remove',A,item(p,A).revision)));assert.deepEqual(checkProfileRollback(path,old),{allowed:false,reason:'target_lacks_saved_profile_key_protection'});assert(p.save(action('activate',B,item(p,B).revision)));assert.equal(checkProfileRollback(path,old).allowed,false)
 // An unexpected old writer changes the active projection epoch: old code must no longer start with stale profile metadata.
 s.db.exec('UPDATE ai_settings_epoch SET revision=revision+1');assert.equal(checkProfileRollback(path,old).allowed,false);assert.equal(checkProfileRollback(path,current).allowed,true);assert.equal(checkProfileRollback(join(folder,'missing'),old).allowed,false)
})

test('B newly saved inactive Key during in-flight active model response cannot enter notification or provider metadata',async t=>{
 const s=openStore(':memory:');t.after(()=>s.db.close());let finish,started;const wait=new Promise(r=>finish=r),began=new Promise(r=>started=r);let calls=0
 const c=channels(s,{ai:{storageKey,request:async()=>{calls++;started();await wait;return Response.json({choices:[{message:{content:keyB}}]})}}});t.after(()=>c.close());assert(c.saveModel(legacy(A,'gpt-6-luna',keyA)));const app=s.save({...source,use_ai:true});const send=(status,data)=>({status,data});const raw=JSON.stringify({text:'合成任务完成',external_id:'new-profile-during-request'})
 const pending=c.accept({p:'/h/'+app.secret,post:true,headers:{'content-type':'application/json'},raw,origin:'https://fixture.invalid',send,fail:send,limited:()=>false});await began;assert(c.saveModel(save(B,'deepseek-flash',keyB)));finish();const res=await pending
 assert.equal(res.status,201);assert.equal(calls,1);const latest=s.recent()[0];assert.equal(latest.text,'合成任务完成');assert.notEqual(latest.engine,'ai');assert(!JSON.stringify(latest).includes(keyB));assert(!JSON.stringify(c.state().modelSettings).includes(keyB))
 // A fresh API key matching any existing public model identifier is rejected.
 assert(!c.saveModel(save(C,'qwen3.8-flash','gpt-6-luna')));assert.equal(c.ai.info.model,'gpt-6-luna')
})

test('B compatible recovery mode uses same profile-aware runtime, all saved keys protected, management and explicit provider tests disabled',async t=>{
 const s=openStore(':memory:');t.after(()=>s.db.close());const normal=models(s.db,{storageKey});assert(normal.save(legacy(A,'gpt-6-luna',keyA)));assert(normal.save(save(B,'deepseek-flash',keyB)));let calls=0
 const safeMode=models(s.db,{storageKey,profileManagementDisabled:true,request:async()=>{calls++;return ok()}})
 assert.equal(safeMode.settings.editable,false);assert.equal(safeMode.settings.profile_management_disabled,true);active(safeMode,A);assert.equal(safeMode.ai.info.model,'gpt-6-luna');assert(safeMode.ai.containsCredential(keyB));assert(!safeMode.save(save(C,'qwen3.8-flash',keyC)));assert(!safeMode.save(action('remove',B,item(safeMode,B).revision)));assert.equal(await safeMode.test(),null);assert.equal(await safeMode.test(preset('deepseek','default'),item(safeMode,B).revision),null);assert.equal(calls,0);assert.equal(safeMode.settings.profiles.length,2);safe(safeMode)
 const resumed=models(s.db,{storageKey});assert.equal(resumed.settings.editable,true);assert.equal(resumed.settings.profile_management_disabled,false);active(resumed,A);assert.equal(resumed.settings.profiles.length,2)
})

test('B exact stale profile test button never sends replacement Key; latest revision alone permits one request',async t=>{
 let calls=0;const s=openStore(':memory:');t.after(()=>s.db.close());const request=async(url,opt)=>{calls++;assert.equal(url,preset('deepseek','default').url);assert.equal(opt.headers.Authorization,'Bearer '+keyE);return ok()};const first=models(s.db,{storageKey,request}),second=models(s.db,{storageKey,request});assert(first.save(save(B,'deepseek-flash',keyB)));const captured=item(first,B).revision
 assert(second.save(save(B,'deepseek-flash',keyE,captured)));const latest=item(second,B).revision;assert(latest>captured)
 assert.deepEqual(await first.test(preset('deepseek','default'),captured),{error:'model_profile_changed'});assert.equal(calls,0);assert.equal(item(first,B).test_status,'untested')
 assert.equal((await first.test(preset('deepseek','default'),latest)).test_status,'passed');assert.equal(calls,1);assert.equal(item(first,B).revision,latest)
})
