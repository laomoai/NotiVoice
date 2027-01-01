import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {service} from '../http.mjs'
import {openStore,token} from '../store.mjs'

const base={name:'old',prefix:'',slot:2,translate:false,enabled:true,rule_set_id:''}
test('统一音色目录：迁移、CAS、设备能力、Webhook/MCP/预览、旧接口、回执与关闭能力',async t=>{
  const folder=mkdtempSync(tmpdir()+'/nv-voice-catalog-'), path=folder+'/db', password=token(),apiToken=token(),webhookToken=token()
  const store=openStore(path),hook=store.save(base),mcp=store.save({...base,name:'old mcp',kind:'mcp'})
  store.db.close()
  let server,origin,cookie=''
  async function start(){
    const portProbe=createServer().listen(0,'127.0.0.1');await once(portProbe,'listening');const port=portProbe.address().port;portProbe.close();await once(portProbe,'close')
    origin='http://127.0.0.1:'+port
    server=service({origin,path,password,apiToken,webhookToken})
    server.listen(port,'127.0.0.1');await once(server,'listening')
  }
  async function stop(){server.close();await once(server,'close')}
  t.after(async()=>{if(server?.listening)await stop();rmSync(folder,{recursive:true,force:true})})
  await start()
  async function call(p,status,body,headers={}){
    const r=await fetch(origin+p,{method:body===undefined?'GET':'POST',headers:{origin,cookie,'content-type':'application/json',...headers},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)})
    const data=await r.json()
    assert.equal(r.status,status,p.startsWith('/h/')?'hook':p+' '+JSON.stringify(data))
    if(p==='/web/login'&&r.ok)cookie=r.headers.get('set-cookie').split(';')[0]
    return {data,slot:r.headers.get('x-notivoice-voice-slot')}
  }
  const login=()=>call('/web/login',200,{email:'fixture@example.invalid',password})
  const state=async()=>(await call('/web/state',200)).data
  const catalog=async()=>(await state()).voiceCatalog
  await login()
  const runtime=(await state()).runtimeVersion
  const exactVersion=readFileSync(new URL("../VERSION",import.meta.url),"utf8").trim()
  assert.deepEqual(runtime,{version:exactVersion,line:exactVersion.split(".").slice(0,2).join("."),channel:exactVersion.includes("-rc.")?"preview":"stable_build"})
  const initial=await catalog()
  assert.equal(initial.mode,'legacy');assert.equal(initial.default_slot,1)
  assert.deepEqual(initial.entries.map(x=>[x.slot,x.available]),[[1,true],[2,true],[3,true]])
  const web=(b,status=200)=>call('/web/voice-catalog',status,b)
  const sendHook=(body,status=201,app=hook)=>call('/h/'+app.secret,status,body)
  const rpc=(method,params={})=>call('/mcp',200,{jsonrpc:'2.0',id:1,method,params},{authorization:'Bearer '+mcp.secret})
  const notify=args=>rpc('tools/call',{name:'notify',arguments:args})
  assert.equal((await rpc('initialize')).data.result.serverInfo.version,runtime.version)
  const enumSlots=async()=>(await rpc('tools/list')).data.result.tools[0].inputSchema.properties.voice.enum
  const old=await sendHook({text:'old',external_id:'old'});assert.equal(old.slot,'2')
  assert.equal((await call('/web/voice-catalog',401,{revision:1,action:'activate'},{cookie:''})).data.error,'login_required')
  assert.equal((await call('/web/voice-catalog',403,{revision:1,action:'activate'},{origin:'https://bad.invalid'})).data.error,'origin')
  const newVoice=(await web({revision:1,action:'add',name:'我的警报'})).data
  assert.deepEqual(newVoice.entries[3],{slot:4,name:'我的警报',available:false})
  assert.equal((await web({revision:1,action:'rename',slot:4,name:'late'},409)).data.error,'voice_catalog_conflict')
  assert.equal((await web({revision:2,action:'add',name:'我的警报'},400)).data.error,'duplicate_voice_name')
  assert.deepEqual(await enumSlots(),[1,2,3])
  assert.equal((await sendHook({text:'no device',voice:4},400)).data.error,'invalid_voice')
  assert.equal((await notify({text:'no device',voice:4})).data.error.code,-32602)
  const pair=async name=>{
    const invite=(await call('/web/connect',200,{})).data
    const ticket=new URL(invite.url).searchParams.get('ticket')
    return (await call('/device/claim',200,{ticket,name})).data
  }
  const dev=await pair('Mac test'),second=await pair('other test')
  const headers=d=>({authorization:'Bearer '+d.token})
  const announce=(d,slots,status=200)=>call('/device/voice-catalog',status,{version:1,slots},headers(d))
  await call('/device/voice-catalog',401,undefined,{authorization:'Bearer '+apiToken})
  await call('/device/voice-catalog',401,{version:1,slots:[4]},{authorization:'Bearer '+hook.secret})
  await announce(dev,[4,4],400);await announce(dev,[5],400)
  assert.equal((await announce(dev,[4])).data.entries[3].available,false)
  assert.equal((await call('/device/voice-catalog',200,undefined,headers(dev))).data.entries[3].available,false)
  assert.equal((await announce(second,[4])).data.entries[3].available,false)
  assert.deepEqual(await enumSlots(),[1,2,3])
  // A persisted historical claim is never sufficient, regardless of its age.
  const staleDB=new DatabaseSync(path)
  staleDB.prepare("UPDATE nv_voice_device_caps SET updated_at='2000-01-01T00:00:00Z'").run()
  staleDB.close()
  assert.equal((await catalog()).entries[3].available,false)
  assert.deepEqual(await enumSlots(),[1,2,3])
  assert.equal((await sendHook({text:'blocked extended',external_id:'extended',voice:4},400)).data.error,'invalid_voice')
  assert.equal((await notify({text:'blocked extended',event_id:'extended',voice:4})).data.error.code,-32602)
  assert.equal((await call('/web/preview',400,{...base,id:hook.id,slot:undefined,sample:'{"text":"extended","voice":4}'})).data.error,'invalid_voice')
  const h=await sendHook({text:'compatible',external_id:'compatible',voice:2})
  assert.equal(h.slot,'2');assert.deepEqual(Object.keys(h.data).sort(),['created_at','id','ok','seq'])
  const m=await notify({text:'compatible',event_id:'compatible',voice:2});assert.equal(m.data.result.structuredContent.voice_slot,2)
  const basic={...base,name:'new',slot:undefined}
  const newly=(await call('/web/apps',200,basic)).data
  assert.equal(newly.slot,1)
  assert.equal((await web({revision:2,action:'set_default',slot:4},400)).data.error,'invalid_voice_default')
  const global=(await web({revision:2,action:'set_default',slot:3})).data
  assert.equal(global.mode,'catalog');assert.equal(global.default_slot,3)
  assert.equal((await sendHook({text:'new default',external_id:'global'})).slot,'3')
  assert.equal((await sendHook({text:'new default'},201,newly)).slot,'3')
  assert.equal((await notify({text:'new default'})).data.result.structuredContent.voice_slot,3)
  assert.equal((await sendHook({text:'legacy old',external_id:'old'},200)).slot,'2')
  // Stale capabilities, loss of configuration and rollback do not unblock 4+.
  const oldFeed=await call('/api/notifications?after=0&limit=1',200,undefined,headers(dev));assert(!Object.hasOwn(oldFeed.data,'voice_catalog'))
  const oldAll=(await call('/api/notifications?after=0',200,undefined,headers(dev))).data
  const newFeed=(await call('/api/notifications?after=0',200,undefined,{...headers(dev),'x-notivoice-voice-catalog':'1'})).data
  assert.equal(newFeed.voice_catalog.default_slot,3);assert.deepEqual(oldAll.messages,newFeed.messages)
  assert(oldAll.messages.every(x=>x.voice_slot<=3));assert(!oldAll.messages.some(x=>x.external_id==='extended'))
  const ack=await call('/api/notifications/ack',200,{device_id:dev.id,message_id:h.data.id,event_id:'recv-2',status:'received'},headers(dev));assert(ack.data.ok)
  await announce(second,[])
  assert.deepEqual(await enumSlots(),[1,2,3])
  assert.equal((await sendHook({text:'new 4 denied',voice:4},400)).data.error,'invalid_voice')
  const retry=await sendHook({text:'same event',external_id:'compatible',voice:1},200)
  assert.equal(retry.slot,'2');assert.equal(retry.data.id,h.data.id)
  const mretry=await notify({text:'same event',event_id:'compatible',voice:1});assert.equal(mretry.data.result.structuredContent.id,m.data.result.structuredContent.id)
  // Old APIs remain exact and untouched, even in activated mode.
  const legacy=(await call('/api/post',201,{text:'legacy old API'},{authorization:'Bearer '+apiToken})).data
  assert.equal(legacy.voice_slot,1)
  await call('/api/post',400,{text:'legacy invalid',voice:4},{authorization:'Bearer '+apiToken})
  const oldOm=(await call('/api/hooks/openmarket/'+webhookToken,200,{text:'legacy OM',voice:'#2'})).data;assert.equal(oldOm.voice_slot,2)
  // Revoking devices and restarting cannot release #4.
  await call('/web/revoke',200,{id:second.id});assert.deepEqual(await enumSlots(),[1,2,3])
  await stop();await start();cookie='';await login();assert.equal((await catalog()).default_slot,3);assert.equal((await catalog()).entries[3].name,'我的警报')
  assert.equal((await sendHook({text:'retry after restart',external_id:'compatible',voice:1},200)).slot,'2')
  assert.equal((await catalog()).entries[3].available,false)
  assert.equal((await sendHook({text:'restart still blocked',voice:4},400)).data.error,'invalid_voice')
  assert.deepEqual(await enumSlots(),[1,2,3])
  assert((await call('/api/notifications?after=0',200,undefined,headers(dev))).data.messages.every(x=>x.voice_slot<=3))
})

test('真实旧schema加法迁移保留旧连接与历史，同库旧读取可用',t=>{
 const folder=mkdtempSync(tmpdir()+'/nv-catalog-old-schema-'),path=folder+'/db'
 t.after(()=>rmSync(folder,{recursive:true,force:true}))
 let db=new DatabaseSync(path)
 db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'))
 db.exec("CREATE TABLE apps(id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, slot INTEGER NOT NULL, translate INTEGER NOT NULL, enabled INTEGER NOT NULL, secret TEXT UNIQUE NOT NULL)")
 db.prepare('INSERT INTO apps VALUES(?,?,?,?,?,?,?)').run('old-app','old name','old prefix',2,0,1,'synthetic-secret')
 db.prepare('INSERT INTO messages(id,text,voice_slot,source,external_id) VALUES(?,?,?,?,?)').run('old-id','old text',2,'hook/old-app','old-event')
 db.close()
 const s=openStore(path)
 assert.equal(s.find('synthetic-secret').slot,2)
 assert.equal(s.catalog.read().mode,'legacy')
 assert.equal(s.recent()[0].voice_slot,2)
 assert.equal(s.duplicate(s.find('synthetic-secret'),'old-event').voice_slot,2)
 assert.equal(s.catalog.update({revision:1,action:'rename',slot:2,name:'old name renamed'}).catalog.entries[1].name,'old name renamed')
 assert.equal(s.catalog.update({revision:2,action:'rename',slot:2,name:'bad\u0085hidden'}).error,'invalid_voice_catalog')
 assert.equal(s.catalog.update({revision:2,action:'set_default',slot:1}).catalog.mode,'catalog')
 s.db.close()
 db=new DatabaseSync(path,{readOnly:true})
 assert.equal(db.prepare('SELECT slot FROM apps WHERE id=?').get('old-app').slot,2)
 assert.equal(db.prepare('SELECT text,voice_slot FROM messages WHERE id=?').get('old-id').text,'old text')
 assert.equal(db.prepare('SELECT voice_slot FROM messages WHERE id=?').get('old-id').voice_slot,2)
 assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');db.close()
})
