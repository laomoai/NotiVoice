import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {service} from '../http.mjs'
import {token,openStore} from '../store.mjs'
import {models} from '../model-settings.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parseRuleDraftRequest,validateGeneratedRule} from '../rule-draft.mjs'
const storageKey='synthetic-rule-draft-storage-key-not-real'
const key='synthetic-rule-provider-fixture-only-key'
const cfg={provider_id:'deepseek',region:'default',model:'deepseek-flash',key}
const idea='把监控温度转为中文，保留服务及温度'
const sample='Monitor CACHE temp -12.5%'
const target='监控CACHE温度-12.5%。'
const input={idea,sample,target}
const requestBody={...input,consent:true,host:'api.deepseek.com',model:cfg.model}
const good={name:'监控温度',match:'Monitor {service:word} temp {n:number}%',result:'监控{service}温度{n}%。'}
const output=rule=>Response.json({choices:[{message:{content:typeof rule==='string'?rule:JSON.stringify(rule)}}]})
const pure=rule=>validateGeneratedRule(JSON.stringify(rule),input)
test('rule draft request only explicit bounded user text and consent; sensitive never passes',()=>{
 assert.deepEqual(parseRuleDraftRequest(requestBody).input,input)
 for(const bad of [
  {...requestBody,consent:false},{...requestBody,extra:'outside'},{...requestBody,idea:''},
  {...requestBody,idea:'要写一个密码规则'},{...requestBody,sample:'https://example.invalid/a'},
  {...requestBody,sample:'sk-abcdefghijklmnopqrstuvwxyz12345'},
  {...requestBody,sample:'x'.repeat(40)},{...requestBody,sample:'',target},
  {...requestBody,idea:'x'.repeat(301)},{...requestBody,target:'a\u0000b'},
 ])assert(parseRuleDraftRequest(bad).error)
})
test('generated rules strict whitelist, real grammar, actual numbers and exact expected output, disabled draft',()=>{
 const ok=pure(good);assert.deepEqual(ok.rule,{...good,enabled:false});assert.deepEqual(ok.preview,{sample,text:target,synthetic:false})
 const synth=validateGeneratedRule(JSON.stringify(good),{idea,sample:'',target:''})
 assert.equal(synth.preview.synthetic,true);assert.equal(synth.preview.text,'监控ALPHA温度-12.5%。')
 for(const bad of [
  {...good,enabled:true},{...good,extra:'execute'},
  {...good,result:'监控{n}温度{service}%。'},{...good,result:'监控{service}温度{n}和{n}%。'},
  {...good,result:'监控{service}温度{n}，数值0。'},
  {...good,match:'Monitor {service:word}{n:number}%'},
  {...good,match:'{{bad}}'},
  {...good,result:'密码{service}数值{n}。'},
  {...good,result:'建议买入{service}，{n}%。'}
 ])assert(pure(bad).error,JSON.stringify(bad))
 assert.equal(validateGeneratedRule('说明'+JSON.stringify(good),input).error,'invalid_generated_rule')
 assert.equal(validateGeneratedRule(JSON.stringify(good),{...input,target:'其他中文'}).error,'generated_rule_target_mismatch')
 assert.equal(validateGeneratedRule(JSON.stringify({name:'错误行情',match:'Price crossed above {level:number} (at {now:number})',result:'价格向下跌破{level}，当前{now}。'}),{idea,sample:'Price crossed above 2 (at 3)',target:''}).error,'generated_rule_not_matched')
 assert.equal(validateGeneratedRule(JSON.stringify({name:'正确行情',match:'Price crossed above {level:number} (at {now:number})',result:'价格向上突破{level}，当前{now}。'}),{idea,sample:'Price crossed above 2 (at 3)',target:''}).preview.text,'价格向上突破2，当前3。')
})
async function fixture(t,request){
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening')
 const port=probe.address().port;probe.close();await once(probe,'close')
 const origin='http://127.0.0.1:'+port,password=token(),apiToken=token()
 const server=service({origin,email:'owner@example.invalid',password,apiToken,path:':memory:',ai:{storageKey,request}})
 server.listen(port,'127.0.0.1');await once(server,'listening')
 t.after(async()=>{server.closeAllConnections();server.close();await once(server,'close')})
 let cookie=''
 const call=async(path,body,headers={})=>{
   const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)})
   if(path==='/web/login'&&r.ok)cookie=r.headers.get('set-cookie').split(';')[0]
   return {status:r.status,body:await r.json()}
 }
 return {call,login:()=>call('/web/login',{email:'owner@example.invalid',password}),state:async()=>(await call('/web/state')).body}
}
test('actual HTTP owner and Origin guards, provider destination bound, only manual data sent, zero writes',async t=>{
 const requests=[]
 const {call,login,state}=await fixture(t,async(url,opt)=>{
  assert.equal(new URL(url).hostname,'api.deepseek.com')
  assert.equal(opt.redirect,'error');assert(opt.signal)
  assert.equal(opt.headers.Authorization,'Bearer '+key)
  const body=JSON.parse(opt.body);assert.equal(body.model,cfg.model)
  assert.deepEqual(JSON.parse(body.messages[1].content),input);assert.equal(body.messages.length,2)
  assert(!JSON.stringify(body).includes(key));requests.push(body)
  return output(good)
 })
 assert.equal((await call('/web/rules-generate',requestBody)).status,401)
 assert.equal((await login()).status,200)
 assert.equal((await call('/web/rules-generate',requestBody)).body.error,'rule_model_unconfigured')
 assert.equal((await call('/web/model',cfg)).status,200)
 const before=await state()
 assert.equal((await call('/web/rules-generate',requestBody,{origin:'https://other.invalid'})).status,403)
 assert.equal((await call('/web/rules-generate',{...requestBody,consent:false})).status,400)
 assert.equal((await call('/web/rules-generate',{...requestBody,host:'evil.invalid'})).status,409)
 assert.equal((await call('/web/rules-generate',{...requestBody,sample:'验证码 123456'})).status,400)
 assert.equal(requests.length,0)
 const goodResponse=await call('/web/rules-generate',requestBody)
 assert.equal(goodResponse.status,200);assert.equal(goodResponse.body.rule.enabled,false)
 assert.equal(goodResponse.body.preview.text,target);assert.equal(requests.length,1)
 const after=await state();assert.deepEqual(after.rules,before.rules);assert.deepEqual(after.messages,before.messages);assert.deepEqual(after.apps,before.apps)
 assert(!JSON.stringify(goodResponse).includes(key))
})
test('in-flight generation serializes duplicates and rejects model epoch change, no stale rule returned',async t=>{
 let release,entered;const start=new Promise(r=>{entered=r})
 const {call,login,state}=await fixture(t,async()=>{entered();await new Promise(r=>release=r);return output(good)})
 await login();await call('/web/model',cfg);const before=await state()
 const pending=call('/web/rules-generate',requestBody);await start
 assert.equal((await call('/web/rules-generate',requestBody)).status,429)
 await call('/web/model',{...cfg,key:'synthetic-fixture-new-key-only'})
 release();const result=await pending;assert.equal(result.status,409);assert.equal(result.body.error,'rule_model_changed')
 const after=await state();assert.deepEqual(after.rules,before.rules);assert.deepEqual(after.messages,before.messages)
})
test('logout while AI pending invalidates reply; provider rejection never returns model payload',async t=>{
 let release,entered;const start=new Promise(r=>entered=r)
 const {call,login}=await fixture(t,async()=>{entered();await new Promise(r=>release=r);return output(good)})
 await login();await call('/web/model',cfg);const pending=call('/web/rules-generate',requestBody);await start
 await call('/web/logout',{});release();assert.equal((await pending).status,401)
})
test('provider rejected/invalid outputs fail closed; generation cannot write rows',async t=>{
 let answer='failure'
 const {call,login,state}=await fixture(t,async()=>answer==='failure'?new Response('synthetic private failure',{status:500}):output(answer))
 await login();await call('/web/model',cfg);const before=await state()
 let r=await call('/web/rules-generate',requestBody);assert.equal(r.body.error,'rule_generation_failed');assert(!JSON.stringify(r).includes('synthetic private failure'))
 answer={...good,enabled:true};r=await call('/web/rules-generate',requestBody);assert.equal(r.body.error,'invalid_generated_rule')
 answer={...good,result:'监控{service}温度{n}，新增1。'};r=await call('/web/rules-generate',requestBody);assert.equal(r.body.error,'generated_rule_not_matched')
 const after=await state();assert.deepEqual(after.rules,before.rules);assert.deepEqual(after.messages,before.messages)
})

test('two independent SQLite model caches reject persisted configuration ABA while draft pending',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'nv-rule-ai-epoch-'));const path=join(dir,'fixture.sqlite')
 const aStore=openStore(path),bStore=openStore(path)
 t.after(()=>{aStore.db.close();bStore.db.close();rmSync(dir,{recursive:true,force:true})})
 let entered,release;const start=new Promise(r=>entered=r)
 const a=models(aStore.db,{storageKey,request:async()=>{entered();await new Promise(r=>release=r);return output(good)}})
 const b=models(bStore.db,{storageKey});assert(a.save(cfg))
 const pending=a.generateRule({host:'api.deepseek.com',model:cfg.model,input});await start
 assert(b.save({...cfg,key:'synthetic-new-key-only'}));assert(b.save(cfg))
 release();assert.deepEqual(await pending,{error:'rule_model_changed'})
})
test('wrong model and rate limit reject before any provider call',async t=>{
 let calls=0
 const {call,login,state}=await fixture(t,async()=>{calls++;return output(good)})
 await login();await call('/web/model',cfg);const before=await state()
 for(let i=0;i<5;i++)assert.equal((await call('/web/rules-generate',{...requestBody,model:'not-the-saved-model'})).status,409)
 assert.equal((await call('/web/rules-generate',requestBody)).status,429);assert.equal(calls,0)
 assert.deepEqual((await state()).rules,before.rules)
})
test('configured exact short secret never enters prompt or leaves provider output',async t=>{
 let calls=0
 const shortKey='fixtureTiny8'
 const {call,login}=await fixture(t,async()=>{calls++;return output({...good,name:shortKey})})
 await login();await call('/web/model',{...cfg,key:shortKey})
 const denied=await call('/web/rules-generate',{...requestBody,idea:'规则想法 '+shortKey})
 assert.equal(denied.body.error,'rule_generation_failed');assert.equal(calls,0)
 const echoed=await call('/web/rules-generate',requestBody)
 assert.equal(echoed.body.error,'rule_generation_failed');assert.equal(calls,1);assert(!JSON.stringify(echoed).includes(shortKey))
})
