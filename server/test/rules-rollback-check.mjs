// Run against exact prior server checkout: node test/rules-rollback-check.mjs /absolute/old/server
// All requests are loopback; every DB, login and device token generated for this fixture only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { service as newService } from '../http.mjs'
import { snapshot } from '../maintenance.mjs'
import { token } from '../store.mjs'
assert(process.argv[2],'provide exact old source path')
const {service:oldService}=await import(pathToFileURL(resolve(process.argv[2],'http.mjs')))
const folder=mkdtempSync(tmpdir()+'/nv-real-old-new-')
const path=folder+'/db',backup=folder+'/backup'
const password=token(),apiToken=token(),email='owner@example.invalid'
let server,origin,cookie
const base={name:'Original source fixture',prefix:'提醒',slot:3,translate:true,enabled:true,kind:'webhook',muted:false,mail_hint:false,use_ai:false,instruction:''}
async function start(factory){
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close')
 origin='http://127.0.0.1:'+port;cookie=''
 server=factory({origin,email,password,apiToken,path});server.listen(port,'127.0.0.1');await once(server,'listening')
 await call('/web/login',200,{email,password})
}
async function stop(){
 if(server?.listening){server.close();await once(server,'close')}
}
async function call(route,status,body,headers={}){
 const response=await fetch(origin+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)})
 assert.equal(response.status,status,route.split('/').slice(0,3).join('/'))
 if(route==='/web/login'&&response.ok)cookie=response.headers.get('set-cookie').split(';')[0]
 return response.json()
}
const checked=[]
function pass(name){checked.push(name);console.log('PASS',name)}
const market='Price crossed above 2 (at 3)',marketSpoken='提醒，价格向上突破2，当前3。'
try{
 await start(oldService)
 const app=await call('/web/apps',200,base)
 const grantTicket=await call('/web/connect',200,{})
 const ticket=new URL(grantTicket.url).searchParams.get('ticket')
 const device=await call('/device/claim',200,{ticket,name:'Fixture Mac'})
 const dev={authorization:'Bearer '+device.token}
 const first=await call('/h/'+app.secret,201,{text:market,external_id:'old-msg'})
 assert.equal((await call('/api/notifications?after='+device.cursor,200,undefined,dev)).messages[0].text,marketSpoken)
 await call('/api/notifications/ack',200,{message_id:first.id,device_id:device.id,event_id:'old-played',status:'played'},dev)
 const oldState=await call('/web/state',200)
 assert.equal(oldState.messages[0].status,'已播报')
 assert.equal(oldState.rules,undefined)
 pass('exact old R4 created connection, paired synthetic device, history and played receipt')
 await stop()
 await start(newService)
 const upgraded=await call('/web/state',200)
 assert.equal(upgraded.rules.length,3)
 assert.equal(upgraded.apps[0].id,app.id);assert.equal(upgraded.apps[0].secret,app.secret);assert.equal(upgraded.apps[0].rule_set_id,null)
 assert.equal(upgraded.messages[0].content,market);assert.equal(upgraded.messages[0].text,marketSpoken);assert.equal(upgraded.messages[0].status,'已播报');assert.equal(upgraded.messages[0].rule_info,null)
 assert.equal(upgraded.devices[0].id,device.id)
 assert.equal((await call('/api/notifications?after='+device.cursor,200,undefined,dev)).messages[0].id,first.id)
 const second=await call('/h/'+app.secret,201,{text:market,external_id:'new-legacy-msg'})
 assert(second.seq>first.seq)
 assert.equal((await call('/web/state',200)).messages[0].text,marketSpoken)
 pass('new additive migration keeps old app/token/paired device/played receipt and unchanged legacy speech path')
 const set=await call('/web/rules',200,{name:'自定义任务',enabled:true,rules:[{name:'任务完成',enabled:true,match:'Task {id:word} done',result:'任务{id}完成。'}]})
 const selected=await call('/web/apps',200,{...base,id:app.id,rule_set_id:set.id})
 assert.equal(selected.secret,app.secret);assert.equal(selected.rule_set_id,set.id)
 const third=await call('/h/'+app.secret,201,{text:'Task B done',external_id:'selected-msg'})
 const selectedState=await call('/web/state',200)
 const selectedEpoch=selectedState.apps[0].processing_revision
 const latest=selectedState.messages[0]
 assert.equal(latest.text,'提醒，任务B完成。');assert.equal(latest.content,'Task B done');assert.equal(JSON.parse(latest.rule_info).set_id,set.id)
 await call('/api/notifications/ack',200,{message_id:third.id,device_id:device.id,event_id:'new-received',status:'received'},dev)
 pass('new rule selection produces exact stored original/text/revision; old paired device ACK works')
 await stop()
 snapshot(path,backup)
 const backed=new DatabaseSync(backup,{readOnly:true})
 assert.equal(backed.prepare('SELECT rule_set_id FROM apps WHERE id=?').get(app.id).rule_set_id,set.id)
 assert.equal(backed.prepare('SELECT count(*) n FROM rule_sets').get().n,4)
 assert.equal(backed.prepare('SELECT COUNT(*) n FROM messages').get().n,3)
 assert.equal(backed.prepare('SELECT status FROM device_receipts WHERE message_id=? AND device_id=?').get(first.id,device.id).status,'played')
 backed.close();pass('actual backup VACUUM preserves additive rules and old history/receipts')
 await start(oldService)
 const rolled=await call('/web/state',200)
 assert.equal(rolled.rules,undefined);assert.equal(rolled.apps[0].secret,app.secret)
 assert.equal(rolled.messages.length,3);assert.equal(rolled.messages.find(x=>x.seq===first.seq).text,marketSpoken)
 assert.equal(rolled.devices[0].id,device.id)
 const legacyPreview=await call('/web/preview',200,{...base,id:app.id,sample:market})
 assert.equal(legacyPreview.text,marketSpoken)
 // A legacy settings save does not include new fields; old code ignores them, not deletes them.
 await call('/web/apps',200,{...base,name:'Changed by prior version',id:app.id,translate:false})
 await call('/web/apps',200,{...base,name:'Changed by prior version',id:app.id,translate:true})
 const fourth=await call('/h/'+app.secret,201,{text:market,external_id:'rollback-msg'})
 await call('/api/notifications/ack',200,{message_id:fourth.id,device_id:device.id,event_id:'rollback-received',status:'received'},dev)
 pass('exact old R4 reopens upgraded DB, preserves paired device/receipt and original legacy behavior; old save leaves new columns')
 await stop()
 await start(newService)
 const again=await call('/web/state',200)
 assert.equal(again.apps[0].rule_set_id,set.id)
 assert.equal(again.apps[0].name,'Changed by prior version')
 assert.equal(again.apps[0].processing_revision,selectedEpoch+2,'old writer ABA still advances additive epoch')
 assert.equal(again.rules.find(x=>x.id===set.id).revision,1)
 assert.equal(again.messages.length,4)
 assert.equal(again.messages.find(x=>x.seq===first.seq).content,market)
 assert.equal(again.messages.find(x=>x.seq===third.seq).text,'提醒，任务B完成。')
 assert.equal(again.messages.find(x=>x.seq===third.seq).status,'已接收')
 assert.equal(again.devices[0].id,device.id)
 const preview=await call('/web/preview',200,{...base,id:app.id,sample:'Task C done'})
 assert.equal(preview.text,'提醒，任务C完成。')
 assert.equal((await call('/api/notifications?after='+device.cursor,200,undefined,dev)).messages.length,4)
 pass('forward reopen restores custom rule metadata/selection and all old/new messages, IDs and device feed')
 console.log('PASS',checked.length,'actual old/new/old/new/backup checkpoints')
}finally{await stop();rmSync(folder,{recursive:true,force:true})}
