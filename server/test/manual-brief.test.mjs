import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {openStore,token} from '../store.mjs'
import {models} from '../model-settings.mjs'
import {service} from '../http.mjs'
import {briefConsent} from '../brief-consent.mjs'
import {sensitive} from '../assistant.mjs'
const storageKey='synthetic-brief-only-storage-key-32bytes',key='synthetic-brief-provider-key-only',answer='合成重复提醒汇总'
const base={kind:'webhook',prefix:'',slot:1,translate:false,enabled:true,use_ai:false,rule_set_id:''}
const stamp=(ms)=>new Date(ms).toISOString()
const realFetch=globalThis.fetch;globalThis.fetch=async(url,opt)=>{assert.equal(new URL(typeof url==='string'?url:url.url||url.href).hostname,'127.0.0.1');return realFetch(url,opt)}
async function fixture(t){
 const folder=mkdtempSync(join(tmpdir(),'nv-manual-brief-')),path=join(folder,'db'),s=openStore(path),calls=[];t.after(()=>{s.db.close();rmSync(folder,{recursive:true,force:true})})
 assert(models(s.db,{storageKey}).save({provider_id:'deepseek',region:'default',model:'deepseek-flash',key}));const a=s.save({...base,name:'A selected'}),b=s.save({...base,name:'B selected',kind:'mcp'}),other=s.save({...base,name:'Other',use_ai:true}),disabled=s.save({...base,name:'Disabled',enabled:false}),mail=s.save({...base,name:'Retired',kind:'email'})
 const now=Date.now(),range={from:stamp(now-3600000),to:stamp(now)}
 function add(app,text,offset=-1000,engine='original',when=stamp(now+offset)){s.db.prepare('INSERT INTO messages(id,source,external_id,title,content,text,created_at,voice_slot,engine,silent) VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),'hook/'+app.id,randomUUID(),app.name,text,text,when,1,engine,Number(engine==='private'))}
 const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;probe.close();await once(probe,'close');const origin='http://127.0.0.1:'+port,password=token(),apiToken=token()
 const server=service({origin,email:'owner@example.invalid',password,apiToken,path,ai:{storageKey,request:async(url,opt)=>{assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(opt.headers.Authorization,'Bearer '+key);calls.push(JSON.parse(opt.body).messages);return Response.json({choices:[{message:{content:answer}}]})}}});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();server.close();await once(server,'close')})
 async function call(p,body,cookie='',extra={}){const r=await fetch(origin+p,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin,cookie,...extra},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}}
 const login=async()=>(await call('/web/login',{email:'owner@example.invalid',password})).cookie, preview=(cookie,ids=[a.id],question='归纳任务',r=range)=>call('/web/brief',{mode:'preview',source_ids:ids,question,...r},cookie), analyze=(cookie,ticket)=>call('/web/brief',{mode:'analyze',ticket},cookie)
 return {s,a,b,other,disabled,mail,range,add,calls,login,preview,analyze,call}
}
test('manual brief selected source+UTC scope total beyond recent100, exact max20 snapshot, no auto AI flag or replay',async t=>{
 const f=await fixture(t);for(let i=0;i<24;i++)f.add(f.a,'合成选中通知 '+i,-20000+i);for(let i=0;i<3;i++)f.add(f.b,'合成选中B '+i,-5000+i);f.add(f.a,'密码 '+key,-10);f.add(f.b,'私有夹具',-9,'private');f.add(f.a,'OUTSIDE',-7200000);for(let i=0;i<130;i++)f.add(f.other,'OTHER '+i,-100+i%50)
 const c=await f.login(),p=await f.preview(c,[f.a.id,f.b.id]);assert.equal(p.status,200);assert.equal(p.body.total,29);assert.equal(p.body.count,20);assert.equal(p.body.sources.reduce((n,x)=>n+x.count,0),20);assert.deepEqual(p.body.range,f.range);assert.equal(p.body.provider.host,'api.deepseek.com');assert.equal(f.calls.length,0);assert(!JSON.stringify(p.body).includes(key));
 // A backdated notification added after preview must not enlarge the confirmed set.
 f.add(f.a,'LATE_UNAPPROVED',-5);const r=await f.analyze(c,p.body.ticket);assert.equal(r.status,200);assert.equal(r.body.engine,'ai');assert.equal(r.body.count,20);assert.equal(f.calls.length,1);assert.equal(f.calls[0][0].content,p.body.input.system);assert.equal(f.calls[0][1].content,p.body.input.user);const input=JSON.parse(f.calls[0][1].content);assert.deepEqual(input.range,f.range);assert.equal(input.question,'归纳任务');assert(input.notices.every(x=>['A selected','B selected'].includes(x.source)&&x.time>=f.range.from&&x.time<=f.range.to));const sent=JSON.stringify(f.calls[0]);assert(!sent.includes('OTHER')&&!sent.includes('OUTSIDE')&&!sent.includes('LATE_UNAPPROVED')&&!sent.includes(key)&&!sent.includes('私有夹具'));assert.equal(input.notices.length,20);assert.equal(f.s.find(f.a.secret).use_ai,0);assert.equal(f.s.find(f.b.secret).use_ai,0);assert.equal((await f.analyze(c,p.body.ticket)).status,409);assert.equal(f.calls.length,1)
})
test('manual brief local and legacy wire never send; reject duplicate/unknown/retired/disabled, malformed range, unconfirmed and cross-owner ticket',async t=>{
 const f=await fixture(t);f.add(f.a,'合成通知');f.add(f.other,'另一来源');const c=await f.login(),other=await f.login(),c2=await f.login()
 assert.equal((await f.call('/web/brief',{question:'归纳任务'},c)).body.engine,'local');const local=await f.call('/web/brief',{mode:'local',source_ids:[f.a.id],...f.range},c);assert.equal(local.status,200);assert.equal(local.body.total,1);assert(!local.body.text.includes('另一来源'));assert.equal(f.calls.length,0)
 for(const ids of [[],[f.a.id,f.a.id],[randomUUID()],[f.disabled.id],[f.mail.id]])assert.equal((await f.preview(c,ids)).status,400)
 for(const r of [{from:'today',to:f.range.to},{from:f.range.to,to:f.range.from},{from:f.range.from,to:stamp(Date.now()+60000)},{from:stamp(Date.now()-32*86400000),to:f.range.to}])assert.equal((await f.preview(c2,[f.a.id],'归纳',r)).body.error,'brief_invalid_range')
 assert.equal((await f.preview(c2,[f.a.id],'密码')).body.error,'brief_sensitive');assert.equal((await f.analyze(c2,'A'.repeat(32))).status,409);const p=await f.preview(c);assert.equal(p.status,200);assert.equal((await f.analyze(other,p.body.ticket)).status,409);assert.equal(f.calls.length,0);assert.equal((await f.analyze(c,p.body.ticket)).status,200);assert.equal(f.calls.length,1)
})
test('manual brief preview stale destination/source/message before analysis returns 409 without provider call',async t=>{
 const f=await fixture(t);f.add(f.a,'合成通知');const c=await f.login();let p=await f.preview(c);assert.equal(p.status,200)
 assert.equal((await f.call('/web/model',{provider_id:'deepseek',region:'default',model:'deepseek-flash',key:'synthetic-replacement-key-only'},c)).status,200);assert.equal((await f.analyze(c,p.body.ticket)).status,409)
 p=await f.preview(c);f.s.save({...base,id:f.a.id,name:'A selected',enabled:false});assert.equal((await f.analyze(c,p.body.ticket)).status,409);f.s.save({...base,id:f.a.id,name:'A selected',enabled:true});p=await f.preview(c);assert.equal(p.body.count,1);f.s.db.prepare('UPDATE messages SET text=? WHERE source=?').run('changed', 'hook/'+f.a.id);assert.equal((await f.analyze(c,p.body.ticket)).status,409);assert.equal(f.calls.length,0)
})
test('manual brief ticket expiration and fresh exact UTC range unit control',t=>{
 const s=openStore(':memory:');t.after(()=>s.db.close());const a=s.save({...base,name:'A'});let now=Date.now();s.db.prepare('INSERT INTO messages(id,source,text,content,created_at,engine) VALUES(?,?,?,?,?,?)').run(randomUUID(),'hook/'+a.id,'合成通知','合成通知',stamp(now-1000),'original')
 const c=briefConsent({db:s.db,recent:()=>s.recent(true),binding:()=>({host:'fixture.invalid',model:'x',epoch:1}),candidates:r=>r.slice(0,20),credentialMatch:()=>false,sensitive,now:()=>now});const p=c.preview('sid',[a.id],'归纳',stamp(now-3000),stamp(now));assert.equal(p.count,1);now+=120001;assert.equal(c.consume('sid',p.ticket).error,'brief_scope_changed');assert.equal(c.consume('sid',p.ticket).error,'brief_scope_changed')
})

test('manual brief filters source name and final serialized input, invalid new preview revokes old ticket',async t=>{
 const f=await fixture(t);f.add(f.a,'合成通知');const c=await f.login();const p=await f.preview(c);assert.equal(p.status,200);assert.equal(typeof p.body.input.system,'string');assert(!p.body.input.user.includes(key));assert.equal((await f.preview(c,[f.a.id],'密码')).status,400);assert.equal((await f.analyze(c,p.body.ticket)).status,409);assert.equal(f.calls.length,0)
 f.s.save({...base,id:f.a.id,name:'密码 '+key});const denied=await f.preview(c);assert.equal(denied.status,400);assert(!JSON.stringify(denied.body).includes(key));assert.equal(f.calls.length,0)
})

test('automatic preview/local quotas are independent from the existing ten analysis attempts per minute',async t=>{
 const f=await fixture(t);f.add(f.a,'合成通知');const c=await f.login();let p
 for(let i=0;i<30;i++){p=await f.preview(c,[f.a.id],'归纳 '+i);assert.equal(p.status,200)}
 assert.equal((await f.preview(c)).status,429);assert.equal(f.calls.length,0)
 for(let i=0;i<10;i++)assert.equal((await f.call('/web/brief',{mode:'local',source_ids:[f.a.id],...f.range},c)).status,200)
 assert.equal((await f.call('/web/brief',{question:'归纳'},c)).status,429);assert.equal(f.calls.length,0)
 assert.equal((await f.analyze(c,p.body.ticket)).status,200);assert.equal(f.calls.length,1)
 const c2=await f.login()
 for(let i=0;i<10;i++){const x=await f.preview(c2);assert.equal(x.status,200);assert.equal((await f.analyze(c2,x.body.ticket)).status,200)}
 const x=await f.preview(c2);assert.equal(x.status,200);assert.equal((await f.analyze(c2,x.body.ticket)).status,429);assert.equal(f.calls.length,11)
})
