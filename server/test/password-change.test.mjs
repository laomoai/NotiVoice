import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync,copyFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {service} from '../http.mjs'
import {sessions} from '../sessions.mjs'
import {openStore} from '../store.mjs'
import {models} from '../model-settings.mjs'
import {devices} from '../devices.mjs'
import {checkPasswordRollback} from '../password-rollback-check.mjs'
const email='owner@example.invalid',boot='synthetic-bootstrap-password-only',next='synthetic-changed-password-only'
const apiToken='synthetic-api-token-only',storageKey='synthetic-storage-key-fixture-only-32bytes'
const body=(current=boot,newPassword=next,confirm=newPassword)=>({current,newPassword,confirm})
const source=fileURLToPath(new URL('../sessions.mjs',import.meta.url))
const setup=()=>{const folder=mkdtempSync(tmpdir()+'/nv-password-fixture-');return {folder,path:folder+'/db'}}
const sid=c=>c.match(/^nv=([^;]+)/)?.[1]
const accountOpts={origin:'http://127.0.0.1',email,password:boot}
function inspect(path){const db=new DatabaseSync(path,{readOnly:true});try{return db.prepare('SELECT salt,hash,revision FROM instance_password').all()}finally{db.close()}}
test('password change HTTP: CSRF, errors, state preservation, all sessions and durable restart',async t=>{
 const {folder,path}=setup();let server,origin
 const stop=async()=>{if(server?.listening){server.close();await once(server,'close')}}
 t.after(async()=>{await stop();rmSync(folder,{recursive:true,force:true})})
 const old=openStore(path)
 assert(models(old.db,{storageKey}).save({provider_id:'openai',region:'default',model:'gpt-6-luna',key:'synthetic-model-key-only'}))
 const app=old.save({name:'合成Webhook',kind:'webhook',prefix:'提醒',slot:2,translate:false,enabled:true,rule_set_id:''})
 old.save({name:'合成MCP',kind:'mcp',prefix:'',slot:1,translate:false,enabled:true,rule_set_id:''})
 devices(old.db);old.db.prepare('INSERT INTO devices(id,token_hash,name) VALUES(?,?,?)').run('fixture-device','fixture-hash','合成设备');old.db.close()
 const start=async()=>{const p=createServer().listen(0,'127.0.0.1');await once(p,'listening');const port=p.address().port;p.close();await once(p,'close');origin='http://127.0.0.1:'+port;server=service({origin,email,password:boot,apiToken,path,ai:{storageKey,request:()=>{throw Error('external model forbidden')}}});server.listen(port,'127.0.0.1');await once(server,'listening')}
 await start()
 const call=async(path,b,c='',extra={})=>{let r=await fetch(origin+path,{method:b===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie:c,...extra},body:b===undefined?undefined:JSON.stringify(b)});return {status:r.status,value:await r.json(),cookie:r.headers.get('set-cookie')}}
 const login=async(password=boot)=>call('/web/login',{email,password})
 const a=(await login()).cookie.split(';')[0],b=(await login()).cookie.split(';')[0]
 assert.equal((await call('/h/'+app.secret,{message:'fixture-notification',external_id:'fixture-event'})).status,201)
 const before=(await call('/web/state',undefined,a)).value
 assert.equal(before.messages.length,1);assert.equal(before.apps.length,2);assert.equal(before.devices.length,1)
 assert.equal((await call('/web/password-change',body(),a,{origin:'https://example.invalid'})).status,403)
 assert.equal((await call('/web/password-change',body())).status,401)
 for (const [value,err] of [[body('wrong'),'current_password_invalid'],[body(boot,'short'),'invalid_password_change'],[body(boot,next,'notmatching'),'invalid_password_change'],[body(boot,apiToken),'password_conflict']]){
  const r=await call('/web/password-change',value,a);assert.equal(r.status,400);assert.equal(r.value.error,err)
 }
 assert.deepEqual(inspect(path),[])
 assert.equal((await call('/web/state',undefined,b)).status,200)
 const changed=await call('/web/password-change',body(),a)
 assert.equal(changed.status,200);assert.deepEqual(changed.value,{ok:true,relogin:true});assert.match(changed.cookie,/Max-Age=0/)
 const [saved]=inspect(path);assert.equal(saved.revision,1);assert.equal(saved.salt.byteLength,16);assert.equal(saved.hash.byteLength,32)
 assert.equal((await call('/web/state',undefined,a)).status,401);assert.equal((await call('/web/state',undefined,b)).status,401)
 assert.equal((await login()).status,401);const c=(await login(next)).cookie.split(';')[0]
 const after=(await call('/web/state',undefined,c)).value
 for(const k of ['apps','messages','devices','rules','ai','modelSettings','email'])assert.deepEqual(after[k],before[k],k+' unchanged')
 assert.equal((await call('/web/password-change',body(next,'synthetic-second-change-only'),c)).status,429)
 await stop();await start()
 assert.equal((await login()).status,401);assert.equal((await login(next)).status,200)
})
test('shared SQLite revision invalidates sessions across runners and fails closed live on regression',t=>{
 const {folder,path}=setup();const a=new DatabaseSync(path),b=new DatabaseSync(path);t.after(()=>{a.close();b.close();rmSync(folder,{recursive:true,force:true})})
 const removed=[];const s1=sessions(a,accountOpts,()=>{}),s2=sessions(b,accountOpts,s=>removed.push(s))
 const A=sid(s1.login({email,password:boot})),B=sid(s2.login({email,password:boot}))
 assert(s2.valid(B));assert(s1.changePassword(body(),A).ok)
 assert.equal(s2.valid(B),false);assert(removed.includes(B))
 assert.equal(s2.login({email,password:boot}),null)
 const C=sid(s2.login({email,password:next}));assert(s2.valid(C))
 assert(s2.changePassword(body(next,'synthetic-second-password-change-only'),C).ok)
 assert.equal(inspect(path)[0].revision,2)
 b.exec('DELETE FROM instance_password')
 assert.equal(s2.login({email,password:boot}),null);assert.equal(s1.login({email,password:boot}),null)
})
test('rollback guard distinguishes pre-change, exact current verifier, downgrade, stale and unreadable',t=>{
 const {folder,path}=setup();const old=folder+'/old',copy=folder+'/copy',legacy=folder+'/legacy.mjs';writeFileSync(legacy,'export const legacy=true\n')
 const db=new DatabaseSync(path);const s=sessions(db,accountOpts,()=>{});db.close()
 copyFileSync(path,old);assert.deepEqual(checkPasswordRollback(path,old,legacy),{allowed:true,reason:'bootstrap_unchanged'})
 const writer=new DatabaseSync(path);const w=sessions(writer,accountOpts,()=>{});assert(w.changePassword(body(),sid(w.login({email,password:boot}))).ok);writer.close()
 copyFileSync(path,copy)
 assert.equal(checkPasswordRollback(path,copy,source).allowed,true)
 assert.equal(checkPasswordRollback(path,copy,legacy).allowed,false)
 assert.equal(checkPasswordRollback(path,old,source).allowed,false)
 const corrupt=new DatabaseSync(copy);corrupt.exec('UPDATE instance_password SET hash=zeroblob(32)');corrupt.close()
 assert.equal(checkPasswordRollback(path,copy,source).allowed,false)
 assert.equal(checkPasswordRollback(path,folder+'/missing',source).allowed,false)
 t.after(()=>rmSync(folder,{recursive:true,force:true}))
})
test('credential scopes remain separate: actual paired device, legacy hook, Webhook, MCP, model keys cannot become Web password',async t=>{
 const {folder,path}=setup(),hookToken='synthetic-legacy-hook-token-only'
 const seeded=openStore(path)
 const modelKey='synthetic-current-model-key-only'
 assert(models(seeded.db,{storageKey}).save({provider_id:'openai',region:'default',model:'gpt-6-luna',key:modelKey}))
 seeded.db.close()
 const p=createServer().listen(0,'127.0.0.1');await once(p,'listening');const port=p.address().port;p.close();await once(p,'close')
 const origin='http://127.0.0.1:'+port
 const start=async()=>{const s=service({origin,email,password:boot,apiToken,webhookToken:hookToken,path,ai:{storageKey,request:()=>{throw Error('external model forbidden')}}});s.listen(port,'127.0.0.1');await once(s,'listening');return s}
 let server=await start()
 const stop=async()=>{server.closeAllConnections();server.close();await once(server,'close')}
 t.after(async()=>{if(server.listening)await stop();rmSync(folder,{recursive:true,force:true})})
 const call=async(path,b,c='',extra={})=>{let r=await fetch(origin+path,{method:b===undefined?'GET':'POST',headers:{'content-type':'application/json',connection:'close',origin,cookie:c,...extra},body:b===undefined?undefined:JSON.stringify(b)});return {status:r.status,value:await r.json(),cookie:r.headers.get('set-cookie')}}
 const login=async(password=boot)=>call('/web/login',{email,password})
 const c=(await login()).cookie.split(';')[0]
 const ticket=new URL((await call('/web/connect',{},c)).value.url).searchParams.get('ticket')
 const claim=await call('/device/claim',{ticket,name:'合成已配对设备'});assert.equal(claim.status,200)
 const create=kind=>call('/web/apps',{name:'synthetic '+kind,kind,prefix:'',slot:1,enabled:true,translate:false,rule_set_id:''},c)
 const webhook=(await create('webhook')).value,mcp=(await create('mcp')).value
 const before=(await call('/web/state',undefined,c)).value
 for(const credential of [claim.value.token,hookToken,webhook.secret,mcp.secret,modelKey]){
  const r=await call('/web/password-change',body(boot,credential),c)
  assert.equal(r.status,400);assert.deepEqual(r.value,{error:'password_conflict'});assert(!JSON.stringify(r.value).includes(credential))
  assert.deepEqual(inspect(path),[])
 }
 assert.equal((await call('/web/state',undefined,c)).status,200)
 // Simulator restart resets request-limit window but preserves real paired device.
 await stop();server=await start()
 const fresh=(await login()).cookie.split(';')[0]
 assert.equal((await call('/web/password-change',body(),fresh)).status,200)
 const after=(await call('/web/state',undefined,(await login(next)).cookie.split(';')[0])).value
 for(const k of ['apps','devices','messages','rules','ai','modelSettings'])assert.deepEqual(after[k],before[k])
 assert.equal((await call('/api/notifications',undefined,'',{authorization:'Bearer '+claim.value.token})).status,200)
})
