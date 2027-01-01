import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {service} from '../http.mjs'
import {openStore,token} from '../store.mjs'
import {channels} from '../channels.mjs'

const base={name:'fixture',prefix:'Fixture',slot:2,enabled:true,translate:false,rule_set_id:''}
test('现代 Webhook/MCP 单条音色、实际回执、显式编号和隔离；旧接口与 OM 精确回执不变',async t=>{
 const folder=mkdtempSync(tmpdir()+'/nv-voice-override-'),path=folder+'/db',apiToken=token(),webhookToken=token()
 const db=openStore(path),hook=db.save({...base,name:'hook'}),mcp=db.save({...base,name:'mcp',kind:'mcp'}),other=db.save({...base,name:'other'}),om=db.save({...base,name:'日内观察',prefix:'日内观察',slot:1}),muted=db.save({...base,name:'muted',muted:true})
 db.db.close()
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close')
 const origin='http://127.0.0.1:'+port,server=service({origin,path,email:'fixture@example.invalid',password:token(),apiToken,webhookToken,openMarketAppId:om.id})
 server.listen(port,'127.0.0.1');await once(server,'listening')
 t.after(async()=>{server.close();await once(server,'close');rmSync(folder,{recursive:true,force:true})})
 const post=async(p,b,headers={})=>{const r=await fetch(origin+p,{method:'POST',headers:{'content-type':'application/json',...headers},body:typeof b==='string'?b:JSON.stringify(b)});return {status:r.status,data:await r.json(),voice:r.headers.get('x-notivoice-voice-slot')}}
 const hookPost=(b,app=hook,headers={})=>post('/h/'+app.secret,b,headers)
 const rpc=(args,app=mcp)=>post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'notify',arguments:args}},{authorization:'Bearer '+app.secret,'accept':'application/json, text/event-stream'})
 const feed=async()=>{const r=await fetch(origin+'/api/notifications?after=0&limit=200',{headers:{authorization:'Bearer '+apiToken}});assert.equal(r.status,200);return (await r.json()).messages}
 const hs=r=>assert.deepEqual(Object.keys(r.data).sort(),['created_at','id','ok','seq'])
 const hbase=await hookPost({text:'default',external_id:'default'});assert.equal(hbase.status,201);hs(hbase);assert.equal(hbase.voice,'2')
 const mbase=await rpc({text:'default',event_id:'default'});assert.equal(mbase.data.result.structuredContent.voice_slot,2)
 for(const voice of [1,2,3]){
  const a=await hookPost({text:'single',external_id:'h'+voice,voice});assert.equal(a.status,201);hs(a);assert.equal(a.voice,String(voice))
  const b=await hookPost({text:'different retry',external_id:'h'+voice,voice:voice%3+1});assert.equal(b.status,200);assert(b.data.duplicate);assert.equal(b.data.id,a.data.id);assert.equal(b.voice,String(voice))
  const c=await rpc({text:'single',event_id:'m'+voice,voice});assert.equal(c.data.result.structuredContent.voice_slot,voice);assert.equal(c.data.result.structuredContent.duplicate,false)
  const d=await rpc({text:'different retry',event_id:'m'+voice,voice:voice%3+1});assert.equal(d.data.result.structuredContent.id,c.data.result.structuredContent.id);assert.equal(d.data.result.structuredContent.voice_slot,voice);assert(d.data.result.structuredContent.duplicate)
 }
 const count=(await feed()).length
 for(const voice of [null,'1','#1',0,4,-1,1.5,true,[],{}]){
  const a=await hookPost({text:'reject',external_id:'bad',voice});assert.equal(a.status,400);assert.equal(a.data.error,'invalid_voice')
  const b=await rpc({text:'reject',event_id:'bad',voice});assert.equal(b.data.error.code,-32602)
 }
 assert.equal((await hookPost({text:'reject',voice_slot:3})).data.error,'invalid_voice')
 assert.equal((await hookPost({text:'reject',voiceSlot:3})).data.error,'invalid_voice')
 for(const arg of [{text:'reject',voice_slot:3},{text:'reject',voice:1,voiceSlot:3},{text:'reject',event_id:''},{text:'reject',event_id:' '},{text:'reject',event_id:4}])assert.equal((await rpc(arg)).data.error.code,-32602)
 assert.equal((await hookPost('{"text":"reject","voice":1,"v\\u006fice":3}')).data.error,'invalid_voice')
 const repeated=await post('/mcp','{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"notify","arguments":{"text":"reject","voice":1,"v\\u006fice":3}}}',{authorization:'Bearer '+mcp.secret});assert.equal(repeated.data.error.code,-32602)
 const duplicateForm=await hookPost('text=reject&voice=1&voice=2',hook,{'content-type':'application/x-www-form-urlencoded'});assert.equal(duplicateForm.data.error,'invalid_voice')
 assert.equal((await feed()).length,count)
 const f=await hookPost('text=form&voice=3&external_id=form',hook,{'content-type':'application/x-www-form-urlencoded'});assert.equal(f.voice,'3')
 const n=await hookPost({payload:{text:'nested',voice:3,external_id:'nested'}});assert.equal(n.voice,'2')
 const top=await hookPost({payload:{text:'nested',voice:2},voice:1});assert.equal(top.voice,'1')
 const plain=await hookPost('voice=3 is notification text',hook,{'content-type':'text/plain'});assert.equal(plain.voice,'2')
 // No explicit ID: two independent messages, no fabricated content dedupe.
 const x=await hookPost({text:'same voice',voice:3}),y=await hookPost({text:'same voice',voice:3});assert.notEqual(x.data.id,y.data.id)
 const u=await rpc({text:'same voice',voice:3}),v=await rpc({text:'same voice',voice:3});assert.notEqual(u.data.result.structuredContent.id,v.data.result.structuredContent.id)
 const cross=await hookPost({text:'source distinct',external_id:'h1',voice:2},other);assert.notEqual(cross.data.id,(await hookPost({text:'second hook',external_id:'h1',voice:2})).data.id)
 assert.equal((await rpc({text:'wrong type',voice:3},hook)).status,401);assert.equal((await hookPost({text:'wrong type',voice:3},mcp)).status,404)
 const mutedResult=await hookPost({text:'silent',voice:3},muted);assert.equal(mutedResult.voice,'3');assert(!(await feed()).some(r=>r.id===mutedResult.data.id))
 const p=await post('/api/post',{text:'old API',voice:3},{authorization:'Bearer '+apiToken});assert.equal(p.status,201);assert.equal((await feed()).find(r=>r.id===p.data.id).voice_slot,3)
 const old=await post('/api/hooks/openmarket/'+webhookToken,{text:'legacy',voice:'#3',external_id:'old'});assert.equal(old.status,200);assert.equal(old.data.voice_slot,3)
 // Same exact deployed OM JSON receipt; additive HTTP header cannot affect its receipt parser.
 const run='2027-01-04T08:01:00+08:00',actual=await hookPost({text:'本轮合成日内观察',voice:1,route:'notivoice_h_intraday_v2',external_id:run},om)
 assert.equal(actual.status,201);hs(actual);assert.equal(actual.voice,'1');const row=(await feed()).find(x=>x.id===actual.data.id);assert.equal(row.external_id,run);assert.equal(row.source,'hook/'+om.id);assert.equal(row.voice_slot,1);assert.equal(row.text,'日内观察，本轮合成日内观察')
 const back=await hookPost({text:'同事件改音色',voice:3,external_id:run},om);assert.equal(back.voice,'1');assert.equal(back.data.id,actual.data.id)
 const races=await Promise.all(Array.from({length:8},(_,i)=>hookPost({text:'racy',external_id:'race',voice:i%3+1})));assert.equal(new Set(races.map(x=>x.data.id)).size,1);assert.equal(new Set(races.map(x=>x.voice)).size,1)
})
test('事务内覆盖只针对本条；最新静音、默认音色及授权变化没有被覆盖',async t=>{
 const s=openStore(':memory:'),c=channels(s,{});t.after(()=>{c.close();s.db.close()})
 const app=s.save(base),original=s.receive
 const send=(status,data,type,headers)=>({status,data,headers})
 const post=(data)=>c.accept({p:'/h/'+app.secret,post:true,headers:{'content-type':'application/json'},raw:JSON.stringify(data),origin:'http://127.0.0.1',send,fail:send,limited:()=>false})
 s.receive=(...args)=>{s.save({...base,id:app.id,slot:3,muted:true});return original(...args)}
 const a=await post({text:'override',voice:1,external_id:'one'});assert.equal(a.status,201);assert.equal(s.recent()[0].voice_slot,1);assert.equal(s.recent()[0].status,'仅记录');assert.equal(s.find(app.secret).slot,3)
 assert.equal((await post({text:'default',external_id:'two'})).status,201);assert.equal(s.recent()[0].voice_slot,3)
 s.receive=(...args)=>{s.save({...base,id:app.id,enabled:false});return original(...args)}
 assert.equal((await post({text:'stale',external_id:'three',voice:1})).status,400);assert.equal(s.recent().length,2)
})
