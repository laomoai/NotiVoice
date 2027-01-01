import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {service} from '../http.mjs'
import {token} from '../store.mjs'
import {validateGeneratedRule} from '../rule-draft.mjs'
const key='fixtureTiny8'
const cfg={provider_id:'deepseek',region:'default',model:'fixture',key}
const rule={name:'标签',match:'Tag {s:word}',result:'提示fixture{s}'}
const req={idea:'把标签转中文',sample:'Tag Tiny8',target:'',host:'api.deepseek.com',model:'fixture',consent:true}
const reply=r=>Response.json({choices:[{message:{content:JSON.stringify(r)}}]})
async function fixture(t,request){
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close')
 const origin='http://127.0.0.1:'+port,password=token(),apiToken=token()
 const server=service({origin,email:'owner@example.invalid',password,apiToken,path:':memory:',ai:{storageKey:'synthetic-independent-owner-storage-key',request}})
 server.listen(port,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();server.close();await once(server,'close')})
 async function call(path,body,cookie='',override={}){
  const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...override},body:body===undefined?undefined:JSON.stringify(body)})
  return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}
 }
 async function login(){return (await call('/web/login',{email:'owner@example.invalid',password})).cookie}
 return {call,login}
}
test('negative control: reconstructed configured short credential rejected in final Web preview',async t=>{
 let calls=0;const {call,login}=await fixture(t,async()=>{calls++;return reply(rule)})
 const cookie=await login();assert.equal((await call('/web/model',cfg,cookie)).status,200)
 const before=await call('/web/state',undefined,cookie)
 const answer=await call('/web/rules-generate',req,cookie)
 assert.equal(answer.status,400)
 assert.equal(answer.body.error,'generated_rule_not_matched')
 assert(!JSON.stringify(answer.body).includes(key))
 assert(!answer.body.rule&&!answer.body.preview)
 assert.equal(calls,1)
 const after=await call('/web/state',undefined,cookie)
 assert.deepEqual(after.body.rules,before.body.rules);assert.deepEqual(after.body.messages,before.body.messages)
})
test('different owner sessions share one drafting single-flight; logout rejects original pending response',async t=>{
 let entered,release,calls=0
 const ready=new Promise(r=>entered=r)
 const {call,login}=await fixture(t,async()=>{calls++;entered();await new Promise(r=>release=r);return reply({name:'标签',match:'Tag {s:word}',result:'标签{s}'})})
 const a=await login(),b=await login();assert.notEqual(a,b);await call('/web/model',cfg,a)
 const p=call('/web/rules-generate',req,a);await ready
 assert.equal((await call('/web/rules-generate',req,b)).status,429)
 assert.equal((await call('/web/rules-generate',req,b,{origin:'https://other.invalid'})).status,403)
 await call('/web/logout',{},a);release()
 assert.equal((await p).status,401);assert.equal(calls,1)
})
test('known protected order/system status and exact sign/percent cannot invert or drift',()=>{
 const validator=(r,s,target='')=>validateGeneratedRule(JSON.stringify(r),{idea:'翻译样例',sample:s,target})
 assert(validator({name:'订单',match:'Order {s:word} canceled',result:'订单{s}已成交。'},'Order ETH canceled').error)
 assert(validator({name:'服务',match:'Service {s:word} is down',result:'服务{s}已恢复。'},'Service CACHE is down').error)
 assert(validator({name:'温度',match:'Temperature +{n:number}%',result:'温度{n}%。'},'Temperature +2.50%').error)
 assert.equal(validator({name:'温度',match:'Temperature +{n:number}%',result:'温度+{n}%。'},'Temperature +2.50%').preview.text,'温度+2.50%。')
 assert(validator({name:'标签',match:'Tag {s:word}',result:'标签abcdefghijklmnopqrst{s}'},'Tag uvwxyzabcdefghijkl').error)
})

test('unicode escaped model fields and generated samples are checked after decoding/rendering',async t=>{
 let returned
 const {call,login}=await fixture(t,async()=>Response.json({choices:[{message:{content:returned}}]}))
 const cookie=await login();await call('/web/model',cfg,cookie)
 const before=await call('/web/state',undefined,cookie)
 returned=JSON.stringify(rule).replace('fixture','\\u0066ixture')
 let response=await call('/web/rules-generate',req,cookie)
 assert.equal(response.status,400);assert(!JSON.stringify(response.body).includes(key))
 // A synthetic sample can reconstruct a configured key even when no actual sample is supplied.
 const syntheticKey='fixtureALPHA'
 await call('/web/model',{...cfg,key:syntheticKey},cookie)
 returned=JSON.stringify({name:'标签',match:'Tag fixture{s:word}',result:'标签fixture{s}'})
 response=await call('/web/rules-generate',{...req,sample:''},cookie)
 assert.equal(response.status,400);assert(!JSON.stringify(response.body).includes(syntheticKey))
 // Cross-piece final output for a different key with no literal whole key.
 await call('/web/model',{...cfg,key:'ABCDEF12'},cookie)
 returned=JSON.stringify({name:'标签',match:'Tag {s:word}',result:'标签ABC{s}'})
 response=await call('/web/rules-generate',{...req,sample:'Tag DEF12'},cookie)
 assert.equal(response.status,400);assert(!JSON.stringify(response.body).includes('ABCDEF12'))
 const after=await call('/web/state',undefined,cookie);assert.deepEqual(after.body.rules,before.body.rules);assert.deepEqual(after.body.messages,before.body.messages)
})
