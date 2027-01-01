import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {service} from '../http.mjs'
import {token} from '../store.mjs'
import {assistant} from '../assistant.mjs'
import {applyRuleSet} from '../rules.mjs'
const key='fixtureTiny8'
const cfg={provider_id:'deepseek',region:'default',model:'fixture',key}
const rule={name:'标签',enabled:true,match:'Tag {s:word}',result:'提示fixture{s}'}
const set={name:'合成规则',enabled:true,rules:[rule]}
const app={name:'合成通知',prefix:'提醒',translate:false,use_ai:false,instruction:''}
const response=text=>Response.json({choices:[{message:{content:text}}]})
const clean=body=>assert(!JSON.stringify(body).includes(key),'response must not contain fixture credential')
test('runtime rule reconstruction falls back to exact safe original; ordinary rule bytes unchanged, input credential rejected',async()=>{
 const a=assistant({url:'https://api.deepseek.com/v1/chat/completions',key,model:'fixture',request:async()=>{throw Error('no model for local rule')}})
 const normal=await a.prepare(app,{text:'Tag Blue'},applyRuleSet(set,'Tag Blue'));assert.equal(normal.text,'提醒，提示fixtureBlue');assert.equal(normal.engine,'rule')
 const guarded=await a.prepare(app,{text:'Tag Tiny8'},applyRuleSet(set,'Tag Tiny8'));assert.equal(guarded.text,'提醒，Tag Tiny8');assert.equal(guarded.engine,'original');clean(guarded)
 const denied=await a.prepare(app,{text:'source '+key},null);assert.equal(denied.reject,true);clean(denied)
 const raw=await a.prepare({...app,prefix:''},{text:'普通行情 24.20'},null);assert.equal(raw.text,'普通行情 24.20')
 const prefix=await a.prepare({...app,prefix:key},{text:'正常通知'},null);assert.equal(prefix.text,'正常通知');clean(prefix)
 const existingSensitive=await a.prepare({...app,prefix:key},{text:'验证码 123456'},null);assert.equal(existingSensitive.engine,'private');assert(!existingSensitive.reject)
})
test('AI rewrite and brief reject exact output, exclude exact-key history locally/remote, preserve safe old fallback',async()=>{
 let calls=0
 const a=assistant({url:'https://api.deepseek.com/v1/chat/completions',key,model:'fixture',request:async(url,opt)=>{
   calls++;const b=JSON.parse(opt.body);assert(!JSON.stringify(b.messages).includes(key));return response(key)
 }})
 const ordinary=await a.prepare({...app,use_ai:true},{text:'正常监控 2'},null);assert.equal(ordinary.text,'提醒，正常监控 2');assert.equal(ordinary.engine,'fallback');clean(ordinary)
 const rows=[{text:'old '+key,content:'old '+key,engine:'original',kind:'webhook',use_ai:1,enabled:1},{text:'正常通知',content:'正常通知',engine:'original',kind:'webhook',use_ai:1,enabled:1}]
 const brief=await a.brief(rows,'请简报');assert.deepEqual(brief,{engine:'local',text:'正常通知'});clean(brief)
 const blocked=await a.brief(rows,key);assert.deepEqual(blocked,{engine:'local',text:'正常通知'});assert.equal(calls,2)
})
async function fixture(t){
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close')
 const origin='http://127.0.0.1:'+port,password=token(),apiToken=token(),webhookToken=token()
 let calls=0
 const server=service({origin,email:'owner@example.invalid',password,apiToken,webhookToken,path:':memory:',ai:{storageKey:'synthetic-runtime-protect-storage-key-32',request:async()=>{calls++;return response(key)}}})
 server.listen(port,'127.0.0.1');await once(server,'listening')
 t.after(async()=>{server.closeAllConnections();server.close();await once(server,'close')})
 let cookie=''
 async function call(path,body,headers={}){
  const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)})
  if(path==='/web/login'&&r.ok)cookie=r.headers.get('set-cookie').split(';')[0]
  const b=await r.json();clean(b);return {status:r.status,body:b}
 }
 return {call,login:()=>call('/web/login',{email:'owner@example.invalid',password}),state:async()=>(await call('/web/state')).body,webhookToken,apiToken,calls:()=>calls}
}
test('actual channel/OM/direct API/MCP/preview controls: safe ordinary bytes, reconstructed secret fallback, raw credential no record',async t=>{
 const {call,login,state,apiToken,webhookToken,calls}=await fixture(t);await login();await call('/web/model',cfg)
 const saved=(await call('/web/rules',set)).body
 const base={name:'合成来源',kind:'webhook',prefix:'提醒',slot:1,translate:false,enabled:true,muted:false,use_ai:false,instruction:'',rule_set_id:saved.id}
 const hook=(await call('/web/apps',base)).body
 const mcp=(await call('/web/apps',{...base,name:'合成MCP',kind:'mcp'})).body
 const before=await state()
 assert.equal((await call('/h/'+hook.secret,{text:'Tag Blue',external_id:'normal-hook'})).status,201)
 assert.equal((await call('/h/'+hook.secret,{text:'Tag Tiny8',external_id:'constructed-hook'})).status,201)
 assert.equal((await call('/h/'+hook.secret,{text:'source '+key})).status,422)
 assert.equal((await call('/h/'+hook.secret,{text:'安全原文',external_id:key})).status,422)
 const rpc=(text,id=1)=>({jsonrpc:'2.0',id,method:'tools/call',params:{name:'notify',arguments:{text}}})
 const auth={authorization:'Bearer '+mcp.secret}
 assert.equal((await call('/mcp',rpc('Tag Blue'),auth)).body.result.isError,false)
 assert.equal((await call('/mcp',rpc('Tag Tiny8'),auth)).body.result.isError,false)
 assert.equal((await call('/mcp',rpc('普通通知',key),auth)).status,422)
 const direct={authorization:'Bearer '+apiToken}
 assert.equal((await call('/api/post',{text:'普通行情 24.20',source:'daily',external_id:'positive-direct'},direct)).status,201)
 assert.equal((await call('/api/post',{text:'源 '+key,source:'daily'},direct)).status,422)
 assert.equal((await call('/api/post',{text:'普通通知',source:'daily',external_id:key},direct)).status,422)
 assert.equal((await call('/api/hooks/openmarket/'+webhookToken,{text:'日内观察 24.20',external_id:'normal-om'})).status,200)
 assert.equal((await call('/api/hooks/openmarket/'+webhookToken,{text:'源 '+key})).status,422)
 const preview=(await call('/web/rules-preview',{...set,sample:'Tag Tiny8'})).body;assert.equal(preview.status,'private');clean(preview)
 const after=await state();assert.equal(after.messages.length,before.messages.length+6)
 const paired=after.messages.filter(x=>x.content==='Tag Tiny8');assert.equal(paired.length,2);assert(paired.every(x=>x.text==='提醒，Tag Tiny8'&&x.engine==='original'))
 assert.equal(after.messages.filter(x=>x.content==='Tag Blue'&&x.text==='提醒，提示fixtureBlue').length,2)
 assert(after.messages.some(x=>x.text==='普通行情 24.20'));assert(after.messages.some(x=>x.text==='日内观察 24.20'))
 assert.equal(calls(),0);clean(after.messages)
})
