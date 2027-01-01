import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { randomUUID, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { applyRuleSet, validateRuleSet, BUILTIN_RULE_SETS, ruleLibrary } from '../rules.mjs'
import { speech } from '../speech.mjs'
import { service } from '../http.mjs'
import { openStore, token } from '../store.mjs'
import { channels } from '../channels.mjs'
import { assistant } from '../assistant.mjs'

const [market,orders,system]=BUILTIN_RULE_SETS
const rule=(name,match,result,enabled=true)=>({name,match,result,enabled})
const custom=(rules,name='自定义规则',enabled=true)=>({name,enabled,rules})
const base={name:'Fixture channel',prefix:'提醒',slot:1,translate:true,enabled:true,kind:'webhook',muted:false,mail_hint:false,use_ai:false,instruction:''}
const marketExamples=[
  ['Price exited channel [3400, 3500] (at 3501)','价格离开3400至3500区间，当前3501。'],
  ['PRICE entered channel [-1.20,\t2.00] (at -0.50)','价格进入-1.20至2.00区间，当前-0.50。'],
  ['Price crossed above 2 (at 3.0)','价格向上突破2，当前3.0。'],
  ['Price crossed below -2 (at -3)','价格向下跌破-2，当前-3。'],
  ['Price rose above 2.0 (at 3)','价格涨至2.0上方，当前3。'],
  ['Price fell below 2 (at 1)','价格跌至2下方，当前1。'],
]
test('固定6行情在通用引擎中逐字兼容；订单/系统完全匹配、未知不猜',()=>{
  for(const set of BUILTIN_RULE_SETS)assert.doesNotThrow(()=>validateRuleSet(set))
  for(const [input,expected] of marketExamples){
    assert.equal(applyRuleSet(market,input).text,expected)
    assert.equal(speech({translate:true,prefix:''},input),expected)
  }
  const om='二十二点三十一行情，加密市场冲高后回落，重点观察比特币、以太坊前高回踩，HYPE仍然相对强。美股刚开盘一分钟，纳指和英伟达波动扩大，闪迪跳升。先等完整五分钟收盘，暂不追涨杀跌。'
  assert.equal(speech({prefix:'来自 OpenMarket 的提醒',translate:true},om),'来自 OpenMarket 的提醒，'+om)
  assert.equal(applyRuleSet(market,om).status,'none')
  assert.equal(applyRuleSet(orders,'Order BTC filled qty 0.25').text,'订单BTC已成交，数量0.25。')
  assert.equal(applyRuleSet(orders,'Order ETH canceled').text,'订单ETH已取消。')
  assert.equal(applyRuleSet(orders,'Order ETH rejected').text,'订单ETH被拒绝。')
  assert.equal(applyRuleSet(system,'Service cache-01 is down').text,'服务cache-01不可用。')
  assert.equal(applyRuleSet(system,'Service cache-01 is up').text,'服务cache-01已恢复。')
  assert.equal(applyRuleSet(system,'CPU usage 92.50%').text,'CPU占用率92.50%。')
  for(const raw of ['prefix Price crossed above 2 (at 3)','Price crossed above x (at 3)','Price crossed below 2 (at 1) trailing','Price in channel [1,2]','Unknown message','Order BTC maybe filled qty 1','CPU usage 92','x'.repeat(1001)]) {
    for(const set of BUILTIN_RULE_SETS)assert.equal(applyRuleSet(set,raw).status,'none',raw.slice(0,40))
  }
})
test('安全模板、数字和方向；有冲突保留原文；停用跳过',()=>{
  const r=rule('服务','Service {service:word} is down','服务{service}不可用。')
  const a=custom([r]), b=custom([r,rule('同结果',r.match,r.result)])
  assert.equal(applyRuleSet(a,'Service cache is down').text,'服务cache不可用。')
  assert.equal(applyRuleSet(b,'Service cache is down').rule,'服务')
  assert.equal(applyRuleSet(custom([r,rule('矛盾',r.match,'服务{service}正常。')]),'Service cache is down').status,'conflict')
  assert.equal(applyRuleSet(custom([r],'停用',false),'Service cache is down').status,'none')
  assert.equal(applyRuleSet(custom([{...r,enabled:false}]),'Service cache is down').status,'none')
  assert.equal(applyRuleSet(custom([rule('数字','CPU usage {used:number}%','CPU占用{used}。')]),'CPU usage 92%').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('新增数字',r.match,'服务{service}不可用2次。')]),'Service cache is down').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('全宽数字','状态 １２３','状态正常。')]),'状态 １２３').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('全宽数字','状态 １２３','状态１２３。')]),'状态 １２３').status,'matched')
  const up=market.rules[2]
  assert.equal(applyRuleSet(custom([{...up,result:'价格向下跌破{level}，当前{now}。'}]),marketExamples[2][0]).status,'invalid')
  assert.equal(applyRuleSet(custom([{...up,result:'价格向上突破{level}，当前{now}，向下跌破。'}]),marketExamples[2][0]).status,'invalid')
  const polarityExamples=[
    [market.rules[2],marketExamples[2][0],'价格并未向上突破{level}，当前{now}。'],
    [market.rules[3],marketExamples[3][0],'价格没有向下跌破{level}，当前{now}。'],
    [market.rules[1],marketExamples[1][0],'价格尚未进入{lo}至{hi}区间，当前{now}。'],
    [market.rules[2],marketExamples[2][0],'价格向上突破{level}，当前{now}，再买五张。'],
    [market.rules[2],marketExamples[2][0],'价格向上突破{level}，当前{now}，实际并不成立。'],
    [orders.rules[0],'Order BTC filled qty 1','订单{symbol}并未成交，数量{qty}。'],
    [system.rules[0],'Service cache is down','服务{service}已恢复。'],
    [system.rules[2],'CPU usage 92%','CPU占用率并未达到{used}%。'],
  ]
  for(const [original,input,result] of polarityExamples)
    assert.equal(applyRuleSet(custom([{...original,result}]),input).status,'invalid',result)
  assert.equal(applyRuleSet(custom([rule('正号','Profit +10','利润10。')]),'Profit +10').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('正号','Profit +10','利润+10。')]),'Profit +10').status,'matched')
  assert.equal(applyRuleSet(custom([rule('交易建议','Task done','任务完成，再买五张。')]),'Task done').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('近似','Order {symbol:word} not filled','订单{symbol}已成交。')]),'Order BTC not filled').status,'invalid')
  assert.equal(applyRuleSet(null,'Order BTC not filled').protected,true)
  assert.equal(applyRuleSet(custom([rule('否定事实','Price did not cross above {price:number}','价格向上突破{price}。')]),'Price did not cross above 10').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('否定事实','Order {symbol:word} did not fill','订单{symbol}已成交。')]),'Order BTC did not fill').status,'invalid')
  assert.equal(applyRuleSet(custom([rule('否定事实','Service {name:word} is not down','服务{name}不可用。')]),'Service cache is not down').status,'invalid')
  for(const bad of [
    rule('丢值','Price {a:number} {b:number}','价格{a}。'),
    rule('反序','Price {a:number} {b:number}','价格{b}至{a}。'),
    rule('重复','Price {a:number}','价格{a}至{a}。'),
    rule('任意正则','Price {x:(a+)+}','价格{x}。'),
    rule('二占位','Price {a:number}{b:number}','价格{a}至{b}。'),
    rule('重复名','Price {a:number} {a:number}','价格{a}。'),
    rule('裸匹配','{a:number}','价格{a}。'),
    rule('未知','Price {a:number}','价格{unknown}。'),
    rule('花括号','Price {{a:number}}','价格{a}。'),
    rule('控制符','Price\n{a:number}','价格{a}。'),
    rule('双向隐藏','Price {a:number}','价格\u202e{a}。'),
    rule('无限','x'.repeat(181),'完成。'),
    rule('无中文','Price {a:number}','Price {a}'),
  ]) assert.throws(()=>validateRuleSet(custom([bad])),undefined,bad.name)
  // Regex punctuation is literal, never user executable.
  const literal=custom([rule('字面','Alert (.*)+ {id:word}','告警{id}。')])
  assert.equal(applyRuleSet(literal,'Alert (.*)+ A').text,'告警A。')
  assert.equal(applyRuleSet(literal,'Alert abc A').status,'none')
})
test('规则库事务版本、唯一名称、数量边界、内置修改重启不覆盖',()=>{
  const db=new DatabaseSync(':memory:');const lib=ruleLibrary(db)
  assert.equal(lib.list().length,3)
  const value=custom([rule('单条','Task {id:word} done','任务{id}完成。')])
  const saved=lib.save(value).set
  assert.equal(saved.revision,1)
  assert.throws(()=>lib.save(value),/名称已存在/)
  const edited=lib.save({...value,id:saved.id,revision:1,enabled:false}).set
  assert.equal(edited.revision,2);assert.equal(edited.enabled,false)
  assert.equal(lib.save({...value,id:saved.id,revision:1}).conflict,true)
  const old=lib.list().find(x=>x.id===market.id)
  assert.equal(lib.save({id:old.id,revision:old.revision,name:old.name,enabled:false,rules:old.rules}).set.enabled,false)
  assert.equal(ruleLibrary(db).list().find(x=>x.id===market.id).enabled,false)
  for(let i=0;i<20;i++)lib.save({...value,name:'合成规则'+i})
  assert.equal(lib.list().length,24)
  assert.throws(()=>lib.save({...value,name:'超限'}),/24/)
  db.close()
})
async function listen(t,options={}){
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening')
  const port=probe.address().port;probe.close();await once(probe,'close')
  const origin='http://127.0.0.1:'+port
  const password=token(),apiToken=token()
  const s=service({origin,email:'owner@example.invalid',password,apiToken,path:':memory:',...options})
  s.listen(port,'127.0.0.1');await once(s,'listening')
  t.after(async()=>{s.close();await once(s,'close')})
  let cookie=''
  async function call(path,status,body,extra={}){
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...extra},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)})
    assert.equal(response.status,status,path.split('/').slice(0,3).join('/'))
    if(path==='/web/login'&&response.ok)cookie=response.headers.get('set-cookie').split(';')[0]
    const raw=await response.text();return raw?JSON.parse(raw):null
  }
  const login=()=>call('/web/login',200,{email:'owner@example.invalid',password})
  return {call,login,state:()=>call('/web/state',200)}
}
test('真实本机HTTP：授权规则编辑、旧translate兼容、Webhook/MCP预览与入库同引擎、AI兜底隔离',async t=>{
  let aiCalls=0
  // Seed the already-active legacy app exactly as a prior version would.
  const priorDir=mkdtempSync(tmpdir()+'/nv-prior-app-')
  const priorPath=priorDir+'/db'
  const priorStore=openStore(priorPath);const legacy=priorStore.save(base);priorStore.db.close()
  t.after(()=>rmSync(priorDir,{recursive:true,force:true}))
  const {call,login,state}=await listen(t,{path:priorPath,ai:{url:'https://model.invalid/fixture',model:'fixture',key:token(),request:async(_,req)=>{
    aiCalls++;return Response.json({choices:[{message:{content:req.body.includes('99')?'错误数字 1':req.body.includes('advice-fixture')?'建议现在买入':'任务已完成'}}]})
  }}})
  const customConfig=custom([rule('固定','Task {id:word} done','任务{id}完成。')])
  await call('/web/rules',401,customConfig)
  await login()
  assert.equal((await state()).rules.length,3)
  await call('/web/rules',403,customConfig,{origin:'https://other.invalid'})
  await call('/web/rules',400,custom([rule('坏','{x:word}','值{x}。')]))
  const saved=await call('/web/rules',200,customConfig)
  await call('/web/rules',400,customConfig)
  const libraryPreview=await call('/web/rules-preview',200,{...customConfig,sample:'Task ABC done'})
  assert.equal(libraryPreview.text,'任务ABC完成。')
  assert.equal((await state()).messages.length,0)
  assert.equal((await call('/web/rules-preview',200,{...customConfig,sample:'验证码 123456'})).status,'private')
  await call('/web/apps',400,{...base,rule_set_id:'unknown'})
  await call('/web/preview',400,{...base,sample:'x'.repeat(1000)})
  await call('/web/preview',400,{...base,use_ai:true,remote:true,sample:'Price '+ 'x'.repeat(994)})
  assert.equal(aiCalls,0,'oversize local and guarded Price remote did not call AI')
  const upgradedLegacy=(await state()).apps.find(a=>a.id===legacy.id)
  assert.equal(upgradedLegacy.rule_set_id,null);assert.equal(upgradedLegacy.translate,1)
  assert.equal(upgradedLegacy.secret,legacy.secret)
  const newDefault=await call('/web/apps',200,{...base,name:'New default'})
  const newNull=await call('/web/apps',200,{...base,name:'Old client new default',rule_set_id:null})
  for(const a of [newDefault,newNull]){assert.equal(a.rule_set_id,'');assert.equal(a.translate,0);assert.equal(a.use_ai,0)}
  const updateLegacy=await call('/web/apps',200,{...base,id:legacy.id,name:legacy.name,rule_set_id:null,translate:false})
  assert.equal(updateLegacy.rule_set_id,null);assert.equal(updateLegacy.translate,1)
  const attemptedLegacy=await call('/web/apps',200,{...base,id:newDefault.id,name:newDefault.name,rule_set_id:null,translate:true})
  assert.equal(attemptedLegacy.rule_set_id,'');assert.equal(attemptedLegacy.translate,0)
  const send=(app,text,id,expected=201)=>call('/h/'+app.secret,expected,{text,external_id:id})
  const preview=(app,text,remote=false)=>call('/web/preview',200,{...base,id:app.id,kind:app.kind,rule_set_id:app.rule_set_id,translate:!!app.translate,use_ai:!!app.use_ai,remote,sample:text})
  const e=marketExamples[0]
  assert.equal((await preview(legacy,e[0])).text,'提醒，'+e[1])
  await send(legacy,e[0],'legacy')
  let latest=(await state()).messages[0]
  assert.equal(latest.content,e[0]); assert.equal(latest.text,'提醒，'+e[1])
  assert.equal(JSON.parse(latest.rule_info).set_id,'market-legacy-v1')
  const editableMarket=(await state()).rules.find(x=>x.id===market.id)
  const offMarket=await call('/web/rules',200,{id:editableMarket.id,revision:editableMarket.revision,name:editableMarket.name,enabled:false,rules:editableMarket.rules})
  assert.equal((await preview(legacy,e[0])).text,'提醒，'+e[1],'legacy NULL never follows edited market set')
  await send(legacy,e[0],'legacy-after-edit')
  assert.equal((await state()).messages[0].text,'提醒，'+e[1])
  const explicitMarket=await call('/web/apps',200,{...base,name:'Explicit market',rule_set_id:market.id})
  assert.equal((await preview(explicitMarket,e[0])).text,'提醒，'+e[0])
  await call('/web/rules',200,{id:offMarket.id,revision:offMarket.revision,name:offMarket.name,enabled:true,rules:offMarket.rules})
  const enabled=await call('/web/apps',200,{...base,name:'Order source',rule_set_id:orders.id,use_ai:true})
  const fixed='Order BTC filled qty 0.25'
  const fixedPreview=await preview(enabled,fixed,true)
  assert.equal(fixedPreview.engine,'rule');assert.equal(aiCalls,0)
  await send(enabled,fixed,'fixed')
  latest=(await state()).messages[0]
  assert.equal(latest.text,fixedPreview.text);assert.equal(latest.content,fixed);assert.equal(aiCalls,0)
  const edited=await call('/web/apps',200,{...base,id:enabled.id,name:enabled.name,use_ai:true})
  assert.equal(edited.rule_set_id,orders.id,'old clients missing selection cannot clear it')
  assert.equal((await preview(enabled,'Order BTC not filled',true)).rule_status,'protected')
  assert.equal(aiCalls,0,'unrecognized protected source does not enter AI')
  const unmatched='Task finished'
  assert.equal((await preview(enabled,unmatched)).text,'提醒，'+unmatched)
  assert.equal(aiCalls,0)
  assert.equal((await preview(enabled,unmatched,true)).engine,'ai')
  assert.equal(aiCalls,1)
  await send(enabled,unmatched,'fallback-ai');assert.equal(aiCalls,2)
  await send(enabled,'Unknown qty 99','numeric-fail');assert.equal((await state()).messages[0].engine,'fallback')
  await send(enabled,'advice-fixture','advice-fail');assert.equal((await state()).messages[0].engine,'fallback');assert.equal((await state()).messages[0].text,'提醒，advice-fixture')
  const none=await call('/web/apps',200,{...base,name:'No rules',rule_set_id:'',use_ai:false})
  assert.equal((await preview(none,e[0])).engine,'original')
  await send(none,e[0],'no-rules')
  assert.equal((await state()).messages[0].text,'提醒，'+e[0])
  const mcp=await call('/web/apps',200,{...base,name:'MCP source',kind:'mcp',translate:false,rule_set_id:saved.id})
  const raw='Task ABC done'
  const mcpPreview=await preview(mcp,raw)
  const rpc=await call('/mcp',200,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'notify',arguments:{text:raw,event_id:'mcp-1'}}},{authorization:'Bearer '+mcp.secret})
  assert.equal(rpc.result.isError,false)
  latest=(await state()).messages[0]
  assert.equal(latest.text,mcpPreview.text);assert.equal(latest.content,raw)
  const oldMatched=latest.text
  const update=await call('/web/rules',200,{...customConfig,id:saved.id,revision:saved.revision,enabled:false})
  await call('/web/rules',409,{...customConfig,id:saved.id,revision:saved.revision})
  assert.equal((await preview(mcp,raw)).text,'提醒，'+raw)
  const rpc2=await call('/mcp',200,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'notify',arguments:{text:raw,event_id:'mcp-2'}}},{authorization:'Bearer '+mcp.secret})
  assert.equal(rpc2.result.isError,false)
  const all=(await state()).messages
  assert.equal(all[0].text,'提醒，'+raw);assert.equal(all[1].text,oldMatched,'history unchanged')
  const conflict=await call('/web/rules',200,{...customConfig,id:saved.id,revision:update.revision,rules:[...customConfig.rules,rule('矛盾',customConfig.rules[0].match,'任务{id}失败。')]})
  const conflictApp=await call('/web/apps',200,{...base,name:'Conflict',rule_set_id:conflict.id,use_ai:true})
  const before=aiCalls
  const bad=await preview(conflictApp,raw,true)
  assert.equal(bad.rule_status,'conflict');assert.equal(bad.text,'提醒，'+raw)
  await send(conflictApp,raw,'conflict')
  assert.equal(aiCalls,before);assert.equal(JSON.parse((await state()).messages[0].rule_info).status,'conflict')
  const sensitiveApp=await call('/web/apps',200,{...base,name:'Sensitive',rule_set_id:saved.id,use_ai:true})
  await send(sensitiveApp,'验证码 123456','sensitive')
  assert.equal((await state()).messages[0].engine,'private');assert.equal(aiCalls,before)
})
test('退役邮件：真实回环管理入口拒绝邮件新建/预览/确认且旧能力不公开',async t=>{
  let providerCalls=0
  const {call,login,state}=await listen(t,{mail:{domain:'mail.invalid',secret:'unused',key:token(),request:async()=>{providerCalls++;throw Error('retired')}}})
  await login()
  await call('/web/apps',400,{...base,name:'Mail source',kind:'email',translate:false,rule_set_id:system.id})
  await call('/web/preview',400,{...base,kind:'email',translate:false,rule_set_id:system.id,sample:'Service cache is down'})
  await call('/web/mail',404,{event:'old-fixture',action:'accept'})
  await call('/api/inbound/resend',404,{type:'email.received'})
  const current=await state()
  assert.equal(providerCalls,0);assert.equal(current.messages.length,0)
  assert.deepEqual(current.mail,[]);assert.equal(current.domain,null);assert.equal(current.capabilities.email,undefined)
})
test('规则版变更在AI在途时阻止陈旧提交；禁用或损坏规则不误发AI',async t=>{
  let release,entered
  const enteredPromise=new Promise(r=>entered=r)
  const store=openStore(':memory:')
  const c=channels(store,{ai:{url:'https://model.invalid/x',key:token(),model:'fixture',request:async()=>{
    entered();await new Promise(r=>release=r);return Response.json({choices:[{message:{content:'任务已完成'}}]})
  }}})
  t.after(()=>{c.close();store.db.close()})
  const app=store.save({...base,rule_set_id:orders.id,use_ai:true})
  const submit=c.accept({p:'/h/'+app.secret,post:true,headers:{},raw:'Unmatched task',origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
  await enteredPromise
  const set=c.rules.list().find(x=>x.id===orders.id)
  const changed=c.rules.save({id:set.id,revision:set.revision,name:set.name,enabled:false,rules:set.rules}).set
  c.rules.save({id:set.id,revision:changed.revision,name:set.name,enabled:true,rules:set.rules})
  release()
  assert.equal((await submit).status,400)
  assert.equal(store.recent().length,0)
  store.db.prepare('UPDATE rule_sets SET rules_json=? WHERE id=?').run('corrupt{',orders.id)
  const bad=await c.prepare(app,{text:'Unmatched task'})
  assert.equal(bad.rule_status,'invalid');assert.equal(bad.engine,'original')
})
test('AI在途授权/前缀/规则选择ABA不能提交旧响应；静音音色仍为即时',async t=>{
  const store=openStore(':memory:')
  let entered,release
  const c=channels(store,{ai:{url:'https://model.invalid/x',key:token(),model:'fixture',request:async()=>{
    entered();await new Promise(r=>release=r);return Response.json({choices:[{message:{content:'任务已完成'}}]})
  }}})
  t.after(()=>{c.close();store.db.close()})
  const baseChoice={...base,rule_set_id:orders.id,use_ai:true}
  const app=store.save(baseChoice)
  for(const [label,change] of [['AI授权',{use_ai:false}],['前缀',{prefix:'临时前缀'}],['规则选择',{rule_set_id:system.id}],['启停',{enabled:false}],['语言兼容',{translate:false}]]){
    const before=store.find(app.secret).processing_revision
    const wait=new Promise(r=>entered=r)
    const request=c.accept({p:'/h/'+app.secret,post:true,headers:{},raw:JSON.stringify({text:'Unmatched task',external_id:'aba-'+label}),origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
    await wait
    store.save({...baseChoice,id:app.id,...change})
    store.save({...baseChoice,id:app.id})
    assert.equal(store.find(app.secret).processing_revision,before+2,label)
    release()
    assert.equal((await request).status,400,label)
    assert.equal(store.recent().length,0)
  }
})
test('AI回退与固定规则共享严格数字正负/全角小数百分号，改变即原文',async()=>{
  const pairs=[
    ['Profit +10','利润10','fallback'],
    ['Profit +10','利润+10','ai'],
    ['Profit −10','利润-10','fallback'],
    ['Profit ＋１０','利润１０','fallback'],
    ['Profit １．５％','利润１.５％','fallback'],
    ['Profit １．５％','利润１．５%','fallback'],
    ['Profit １．５％','利润１．５％','ai'],
    ['Profit -10','利润+10','fallback'],
  ]
  for(const [raw,answer,engine] of pairs){
    const ai=assistant({url:'https://model.invalid/fixture',key:'fixture-key',model:'fixture',request:async()=>Response.json({choices:[{message:{content:answer}}]})})
    const result=await ai.prepare({...base,translate:false,use_ai:true},{text:raw},{status:'none'})
    assert.equal(result.engine,engine,raw+' -> '+answer)
    assert.equal(result.text,'提醒，'+(engine==='fallback'?raw:answer))
  }
})
test('持久模型epoch使独立store重载最新模型，旧在途不提交',async t=>{
 const folder=mkdtempSync(tmpdir()+'/nv-model-epoch-')
 const a=openStore(folder+'/db'), b=openStore(folder+'/db')
 const common={url:'https://model.invalid/x',storageKey:'synthetic-fixture-storage-key-32-bytes'}
 let entered,release,requested=[]
 const ca=channels(a,{ai:common}), cb=channels(b,{ai:{...common,request:async(_,req)=>{
   const model=JSON.parse(req.body).model;requested.push(model)
   if(model==='old'){entered();await new Promise(r=>release=r)}
   return Response.json({choices:[{message:{content:'任务完成'}}]})
 }}})
 t.after(()=>{ca.close();cb.close();a.db.close();b.db.close();rmSync(folder,{recursive:true,force:true})})
 assert(ca.saveModel({key:'fixture-key-old',model:'old'}))
 assert.equal(cb.ai.info.model,'old')
 const app=a.save({...base,rule_set_id:'',use_ai:true})
 const submit=id=>cb.accept({p:'/h/'+app.secret,post:true,headers:{},raw:JSON.stringify({text:'Unmatched task',external_id:id}),origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
 const wait=new Promise(r=>entered=r), pending=submit('old')
 await wait
 assert(ca.saveModel({key:'fixture-key-new',model:'new'}))
 assert.equal(cb.ai.info.model,'new')
 assert.equal((await submit('new')).status,201)
 release();assert.equal((await pending).status,400)
 assert.deepEqual(requested,['old','new'])
 assert.equal(b.recent().length,1)
})
test('AI服务配置更换使旧在途答复失效，不将旧模型回执冒充新配置',async t=>{
  const store=openStore(':memory:')
  let entered,release
  const c=channels(store,{ai:{url:'https://model.invalid/x',storageKey:'synthetic-fixture-storage-key-32-bytes',request:async()=>{
    entered();await new Promise(r=>release=r);return Response.json({choices:[{message:{content:'任务完成'}}]})
  }}})
  t.after(()=>{c.close();store.db.close()})
  assert(c.saveModel({key:'fixture-key-old',model:'old'}))
  const app=store.save({...base,rule_set_id:orders.id,use_ai:true})
  const before=store.find(app.secret).processing_revision
  const wait=new Promise(r=>entered=r)
  const request=c.accept({p:'/h/'+app.secret,post:true,headers:{},raw:'Unmatched task',origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
  await wait
  assert(c.saveModel({key:'fixture-key-new',model:'new'}))
  assert.equal(store.find(app.secret).processing_revision,before+1)
  release()
  assert.equal((await request).status,400)
  assert.equal(store.recent().length,0)
})
test('事务内第二层规则/连接身份检查拒绝跨进程检查后修改，仍用最新静音/音色',async t=>{
  const store=openStore(':memory:'), c=channels(store,{})
  t.after(()=>{c.close();store.db.close()})
  const app=store.save({...base,rule_set_id:orders.id})
  const original=store.receive
  const submit=raw=>c.accept({p:'/h/'+app.secret,post:true,headers:{},raw,origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
  store.receive=(...args)=>{
    const selected=c.rules.list().find(x=>x.id===orders.id)
    c.rules.save({id:selected.id,revision:selected.revision,name:selected.name,enabled:false,rules:selected.rules})
    return original(...args)
  }
  const blocked=await submit(JSON.stringify({text:'Order BTC filled qty 2',external_id:'racy'}))
  assert.equal(blocked.status,400)
  assert.equal(store.recent().length,0)
  const selected=c.rules.list().find(x=>x.id===orders.id)
  c.rules.save({id:selected.id,revision:selected.revision,name:selected.name,enabled:true,rules:selected.rules})
  store.receive=(...args)=>{store.save({...base,id:app.id,rule_set_id:orders.id,muted:true,slot:3});return original(...args)}
  assert.equal((await submit(JSON.stringify({text:'Order BTC filled qty 2',external_id:'muted-racy'}))).status,201)
  assert.equal(store.recent()[0].status,'仅记录')
  assert.equal(store.recent()[0].voice_slot,3)
})
test('additive旧库字段保留、规则与连接配置重开不重置',()=>{
  const path=mkdtempSync(tmpdir()+'/nv-rule-db-')+'/db'
  try{
    const old=new DatabaseSync(path)
    old.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
    old.exec("CREATE TABLE apps(id TEXT PRIMARY KEY,name TEXT NOT NULL,prefix TEXT NOT NULL,slot INTEGER NOT NULL,translate INTEGER NOT NULL,enabled INTEGER NOT NULL,secret TEXT UNIQUE NOT NULL)")
    old.prepare('INSERT INTO apps VALUES(?,?,?,?,?,?,?)').run('old-id','Old name','原前缀',3,1,1,'old-synthetic-token')
    old.prepare('INSERT INTO messages(id,text,content,source) VALUES(?,?,?,?)').run('history-id','历史播报','历史原文','other')
    old.close()
    let store=openStore(path), c=channels(store,{})
    const oldApp=store.find('old-synthetic-token')
    assert.equal(oldApp.rule_set_id,null)
    assert.equal(oldApp.prefix,'原前缀');assert.equal(oldApp.slot,3)
    assert.equal(store.recent()[0].text,'历史播报');assert.equal(store.recent()[0].content,'历史原文');assert.equal(store.recent()[0].rule_info,null)
    const set=c.rules.save(custom([rule('固定','Task {id:word} done','任务{id}完成。')])).set
    store.save({...base,id:'old-id',name:'Old name',prefix:'原前缀',slot:3,rule_set_id:set.id})
    c.close();store.db.close()
    // Original old-version SQL update leaves unknown additive columns untouched.
    const rollback=new DatabaseSync(path)
    rollback.prepare('UPDATE apps SET name=?,translate=? WHERE id=?').run('Old client name',0,'old-id')
    assert.equal(rollback.prepare('SELECT content FROM messages WHERE id=?').get('history-id').content,'历史原文')
    rollback.close()
    store=openStore(path);c=channels(store,{})
    assert.equal(store.find('old-synthetic-token').rule_set_id,set.id)
    assert.equal(store.find('old-synthetic-token').name,'Old client name')
    assert.equal(c.rules.list().find(x=>x.id===set.id).revision,1)
    assert.equal(store.recent()[0].content,'历史原文')
    c.close();store.db.close()
  }finally{rmSync(path.slice(0,path.lastIndexOf('/')),{recursive:true,force:true})}
})
