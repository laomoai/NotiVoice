import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {service} from '../http.mjs'
import {openStore,token} from '../store.mjs'
import {legacyPayload} from '../legacy-openmarket.mjs'

const appSpec={name:'QA OpenMarket',prefix:'新应用',slot:2,translate:false,enabled:true}
const creds=()=>({password:token(),apiToken:token(),webhookToken:token(),email:'qa-owner@example.invalid'})
async function port(){const p=createServer().listen(0,'127.0.0.1');await once(p,'listening');const n=p.address().port;p.close();await once(p,'close');return n}
async function fixture(t,{hook=true,binding=true,conflict=false,history=false}={}){
  const dir=mkdtempSync(tmpdir()+'/nv-legacy-'),path=dir+'/fixture.sqlite',c=creds();const db=openStore(path)
  const app=db.save(appSpec),other=db.save({...appSpec,name:'Different Provider'})
  if(history){db.db.prepare('INSERT INTO messages(id,text,title,content,priority,voice_slot,source,external_id,played_at) VALUES(?,?,?,?,?,?,?,?,?)').run('qa-migrated','QA historical played','QA historical played','QA historical played','high',3,'openmarket','migrated-id','2026-01-01T00:00:00Z');}
  if(conflict){const insert=db.db.prepare('INSERT INTO messages(id,text,title,content,priority,voice_slot,source,external_id) VALUES(?,?,?,?,?,?,?,?)');insert.run('one','old','old','old','normal',1,'openmarket','legacy-conflict');insert.run('two','new','new','new','normal',2,'hook/'+app.id,'legacy-conflict');insert.run('three','old1','old1','old1','normal',1,'openmarket','same-source-conflict');insert.run('four','old2','old2','old2','normal',1,'openmarket','same-source-conflict')}
  db.db.close();const n=await port(),origin='http://127.0.0.1:'+n
  const server=service({origin,path,...c,webhookToken:hook?c.webhookToken:undefined,openMarketAppId:binding?app.id:undefined});server.listen(n,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.close();await once(server,'close');rmSync(dir,{recursive:true,force:true})})
  let cookie='';const legacy='/api/hooks/openmarket/'+c.webhookToken,newHook='/h/'+app.secret,api={authorization:'Bearer '+c.apiToken}
  async function request(p,{body,headers={},method,status,raw=false}={}){const response=await fetch(origin+p,{method:method|| (body===undefined?'GET':'POST'),headers:{'content-type':'application/json',origin,cookie,...headers},body:body===undefined?undefined:raw?body:JSON.stringify(body)});if(status!==undefined)assert.equal(response.status,status,p.split('/').slice(0,3).join('/'));if(p==='/web/login'&&response.ok)cookie=response.headers.get('set-cookie').split(';')[0];const data=response.headers.get('content-type')?.includes('application/json')?await response.json():await response.text();return {status:response.status,data,headers:response.headers}}
  const submit=(p,body,status=200,headers={},raw=false)=>request(p,{body,status,headers,raw})
  const feed=(headers=api,after=0)=>request('/api/play?after='+after+'&limit=200',{headers,status:200}).then(r=>r.data)
  return {dir,path,c,app,other,legacy,newHook,api,request,submit,feed,server,origin}
}

test('旧OpenMarket URL保留独立token、V1多格式、固定来源/优先级/音色/200回执',async t=>{
  const f=await fixture(t),{legacy,c,submit,request,feed}=f
  const old=(body,status=200,headers={},raw=false)=>submit(legacy,body,status,headers,raw)
  const plain=await old('QA plain',200,{'content-type':'text/plain'},true);assert.equal(plain.data.voice_slot,1);assert.equal(plain.data.text,'QA plain');assert.equal(plain.data.ok,true)
  const structured=await old({note:'QA threshold',voice:'#3',priority:'high',external_id:'evt-1',source:'spoof'},200);assert.equal(structured.data.voice_slot,3);assert.equal(structured.data.text,'QA threshold')
  const repeated=await old({note:'QA other wording',voice:1,external_id:'evt-1'});assert.equal(repeated.data.duplicate,true);assert.equal(repeated.data.id,structured.data.id);assert.equal(repeated.data.seq,structured.data.seq);assert.equal(repeated.data.voice_slot,3);assert(!('text' in repeated.data))
  const nested=await old({payload:{note:JSON.stringify({text:'QA inner',voice_slot:2,priority:'low',externalId:'nested'})},voice:3});assert.equal(nested.data.voice_slot,2)
  const array=await old([null,{unknown:true},{message:['QA first','QA second'],voice:2,external_id:'array'},{text:'QA ignored'}]);assert.equal(array.data.text,'QA first QA second')
  const form=await old('note=QA+form&voice=3&external_id=form',200,{'content-type':'application/x-www-form-urlencoded'},true);assert.equal(form.data.text,'QA form');assert.equal(form.data.voice_slot,3)
  const direct=await old({ticker:'QA',condition:'cross',price:100,external_id:99});assert.equal(direct.data.text,'QA cross 100')
  await old('x'.repeat(1001),200,{'content-type':'text/plain'},true)
  const list=(await feed()).messages;assert.equal(list.length,7);assert(list.every(x=>x.source==='openmarket'));assert.equal(list.find(x=>x.external_id==='evt-1').priority,'high');assert.equal(list.find(x=>x.external_id==='nested').priority,'low');assert.equal(list.find(x=>x.external_id==='99').text,'QA cross 100');assert.equal(list.at(-1).text.length,1000)
  await old('{bad',400,{},true);await old('   ',400,{'content-type':'text/plain'},true);await old([null,{},false],400);await old('x'.repeat(8193),413,{'content-type':'text/plain'},true);await old('中'.repeat(2732),413,{'content-type':'text/plain'},true);await old('验证码 123456',422,{'content-type':'text/plain'},true)
  assert.equal((await feed()).messages.length,7)
  for(const bad of [c.apiToken,c.password,f.app.secret,'bad','%2F'+c.webhookToken,c.webhookToken+'/suffix'])await submit('/api/hooks/openmarket/'+bad,{text:'QA denied'},401)
  await request(legacy,{status:405});await request('/api/play',{headers:{authorization:'Bearer '+c.webhookToken},status:401});await request('/web/state',{headers:{authorization:'Bearer '+c.webhookToken},status:401});await submit('/h/'+c.webhookToken,{text:'QA forbidden'},404)
  assert.equal((await feed()).messages.length,7)
})

test('显式绑定旧/new OpenMarket跨路径及API同源去重，不跨其他app，先提交策略保持',async t=>{
  const f=await fixture(t),old=(b,st=200)=>f.submit(f.legacy,b,st),modern=(b,st=201)=>f.submit(f.newHook,b,st)
  const a=await old({text:'QA old first',voice:3,priority:'high',external_id:'one'});const b=await modern({text:'QA new retry',external_id:'one'},200);assert.equal(a.data.id,b.data.id);assert.equal(a.data.seq,b.data.seq);assert.equal(b.data.duplicate,true)
  const c=await modern({text:'QA new first',external_id:'two'});const d=await old({text:'QA old retry',voice:3,external_id:'two'});assert.equal(c.data.id,d.data.id);assert.equal(d.data.voice_slot,2);assert.equal(d.data.duplicate,true)
  const e=await f.submit('/api/post',{text:'QA API retry',source:'openmarket',external_id:'two'},200,f.api);assert.equal(e.data.id,c.data.id)
  const other=await f.submit('/h/'+f.other.secret,{text:'QA unrelated',external_id:'two'},201);assert.notEqual(other.data.id,c.data.id)
  const race=await Promise.all(Array.from({length:12},(_,i)=>f.request(i%2?f.legacy:f.newHook,{body:{text:'QA concurrent',external_id:'race',voice:3}})))
  assert(race.every(x=>[200,201].includes(x.status)));assert.equal(new Set(race.map(x=>x.data.id)).size,1);assert.equal(new Set(race.map(x=>x.data.seq)).size,1)
  const list=(await f.feed()).messages;assert.equal(list.length,4);assert.equal(list.find(x=>x.id===a.data.id).source,'openmarket');assert.equal(list.find(x=>x.id===a.data.id).voice_slot,3);assert.equal(list.find(x=>x.id===a.data.id).text,'QA old first');assert.equal(list.find(x=>x.id===a.data.id).priority,'high');assert.equal(list.find(x=>x.id===c.data.id).source,'hook/'+f.app.id);assert.equal(list.find(x=>x.id===c.data.id).voice_slot,2);assert.equal(list.find(x=>x.id===c.data.id).content,'QA new first');assert.equal(list.find(x=>x.id===c.data.id).text,'新应用，QA new first');assert.equal(list.find(x=>x.id===other.data.id).source,'hook/'+f.other.id)
  await old({text:'QA no key'});await old({text:'QA no key'});assert.equal((await f.feed()).messages.length,6) // no invented de-duplication without explicit ID
  const distinctA=await old({text:'QA exactly same text',external_id:'different-real-1'}),distinctB=await old({text:'QA exactly same text',external_id:'different-real-2'});assert.notEqual(distinctA.data.id,distinctB.data.id);assert.equal((await f.feed()).messages.length,8)
})

test('未绑定不猜同名身份，旧路径未配置关闭，密钥/数据卷配置失配拒绝启动',async t=>{
  const f=await fixture(t,{binding:false});const old=await f.submit(f.legacy,{text:'QA own',external_id:'same'}),modern=await f.submit(f.newHook,{text:'QA separate',external_id:'same'},201);assert.notEqual(old.data.id,modern.data.id);assert.equal((await f.feed()).messages.length,2)
  const disabled=await fixture(t,{hook:false});await disabled.submit(disabled.legacy,{text:'QA denied'},401);assert.equal((await disabled.feed()).messages.length,0)
  const c=creds(),origin='http://127.0.0.1:3418';assert.throws(()=>service({origin,path:':memory:',...c,webhookToken:c.apiToken}),/WEBHOOK_TOKEN/);assert.throws(()=>service({origin,path:':memory:',...c,webhookToken:'short'}),/WEBHOOK_TOKEN/);assert.throws(()=>service({origin,path:':memory:',...c,openMarketAppId:'not-a-uuid'}),/OPENMARKET_APP_ID/);assert.throws(()=>service({origin,path:':memory:',...c,openMarketAppId:'11111111-1111-1111-1111-111111111111'}),/OPENMARKET_APP_ID/)
})

test('旧库历史跨通道重复显式冲突，拒绝再播，不删除记录或影响其他消息',async t=>{
 const f=await fixture(t,{conflict:true});const body={text:'QA retry',external_id:'legacy-conflict'};const a=await f.submit(f.legacy,body,409),b=await f.submit(f.newHook,body,409),c=await f.submit('/api/post',{...body,source:'openmarket'},409,f.api);assert.equal(a.data.error,'dedupe_conflict');assert.equal(b.data.error,'dedupe_conflict');assert.equal(c.data.error,'dedupe_conflict');const same=await f.submit(f.legacy,{text:'QA same source conflict',external_id:'same-source-conflict'},409);assert.equal(same.data.error,'dedupe_conflict');assert.equal((await f.feed()).messages.length,4);await f.submit(f.legacy,{text:'QA other',external_id:'new'});assert.equal((await f.feed()).messages.length,5)
})

test('/admin只保留新版公开登录外壳，旧管理/API/webhook凭据不能绕过；旧客户端与配对设备独立回执',async t=>{
 const f=await fixture(t);const admin=await f.request('/admin',{status:200}),root=await f.request('/',{status:200});assert.equal(admin.data,root.data);assert(admin.headers.get('content-security-policy').includes("frame-ancestors 'none'"));assert(admin.headers.get('cache-control').includes('no-store'))
 for(const pass of [token(),f.c.apiToken,f.c.webhookToken])await f.submit('/web/login',{email:f.c.email,password:pass},401)
 await f.request('/web/state',{status:401});await f.request('/api/admin/notifications',{headers:f.api,status:404});await f.submit('/api/admin/notifications/clear',{},404,f.api)
 await f.submit('/web/login',{email:f.c.email,password:f.c.password},200);await f.request('/web/state',{status:200})
 const invite=await f.submit('/web/connect',{},200);const link=new URL(invite.data.url);const notice=await f.submit(f.legacy,{text:'QA connect race',external_id:'pair'});const grant=await f.submit('/device/claim',{ticket:link.searchParams.get('ticket'),name:'QA Mac'},200);assert.equal(grant.data.cursor,notice.data.seq-1)
 const dev={authorization:'Bearer '+grant.data.token};const [oldFeed,newFeed]=await Promise.all([f.feed(f.api,grant.data.cursor),f.feed(dev,grant.data.cursor)]);assert.equal(oldFeed.messages.length,1);assert.equal(newFeed.messages.length,1);assert.equal(oldFeed.messages[0].id,newFeed.messages[0].id)
 const a={device_id:grant.data.id,message_id:notice.data.id,event_id:'qa-received',status:'received'};await f.submit('/api/notifications/ack',a,200,dev);await f.submit('/api/notifications/ack',{seqs:[notice.data.seq]},200,f.api);await f.submit('/api/notifications/ack',{...a,event_id:'qa-play',status:'played'},200,dev);await f.submit('/api/notifications/ack',{...a,event_id:'qa-wrong',device_id:'wrong'},403,dev)
 await f.submit('/api/post',{text:'QA device cannot submit'},403,dev);const state=await f.request('/web/state',{status:200});assert.equal(state.data.messages.find(x=>x.seq===notice.data.seq).status,'已播报');assert.equal((await f.feed()).messages.filter(x=>x.id===notice.data.id).length,1)
 // Both independently authorized device identities may consume same row; migration must stop the old physical client before paired replacement.
})

test('已迁入旧记录按明确ID重投不改正文/slot/played，真实不同ID保留独立',async t=>{
 const f=await fixture(t,{history:true});const a=await f.submit(f.legacy,{text:'QA modified retry',voice:1,external_id:'migrated-id'},200);assert(a.data.duplicate);assert.equal(a.data.id,'qa-migrated');assert.equal(a.data.voice_slot,3)
 const b=await f.submit(f.newHook,{text:'QA changed new retry',external_id:'migrated-id'},200);assert.equal(b.data.id,'qa-migrated');assert(b.data.duplicate)
 const c=await f.submit(f.legacy,{text:'QA historical played',voice:3,external_id:'different-id'},200);assert.notEqual(c.data.id,'qa-migrated');const list=(await f.feed()).messages;assert.equal(list.length,2);const original=list.find(x=>x.id==='qa-migrated');assert.equal(original.text,'QA historical played');assert.equal(original.voice_slot,3);assert.equal(original.priority,'high');assert.equal(original.played_at,'2026-01-01T00:00:00Z')
})

test('ID receipt is actual stored value; no-ID V1 exact response; retry text omitted',async t=>{
 const f=await fixture(t,{history:true}),key='om-v1:voice:2027-01-04T08:01:00+08:00'
 const no=await f.submit(f.legacy,{text:'QA no ID',voice:1},200)
 assert.deepEqual(Object.keys(no.data).sort(),['created_at','id','ok','seq','text','voice_slot'])
 const first=await f.submit(f.legacy,{text:'QA fixed slot',voice:1,external_id:key},200)
 assert.equal(first.data.external_id,key);assert.equal(first.data.text,'QA fixed slot')
 const duplicate=await f.submit(f.legacy,{text:'QA retry changed words',voice:3,external_id:key},200)
 assert.equal(duplicate.data.external_id,key);assert.equal(duplicate.data.duplicate,true);assert.equal(duplicate.data.id,first.data.id);assert.equal(duplicate.data.seq,first.data.seq);assert(!('text' in duplicate.data))
 const row=(await f.feed()).messages.find(x=>x.id===first.data.id)
 assert.equal(row.external_id,key);assert.equal(row.source,'openmarket');assert.equal(row.text,'QA fixed slot');assert.equal(row.voice_slot,1)
 const migrated=await f.submit(f.legacy,{text:'QA historical retry',external_id:'migrated-id'},200)
 assert.equal(migrated.data.external_id,'migrated-id');assert.equal(migrated.data.id,'qa-migrated');assert(!('text' in migrated.data))
 const viaApi=await f.submit('/api/post',{text:'QA API retry',source:'openmarket',external_id:key},200,f.api)
 assert.equal(viaApi.data.external_id,key);assert.equal(viaApi.data.id,first.data.id)
 const other=await f.submit('/api/post',{text:'QA different source',source:'other',external_id:key},201,f.api)
 assert.equal(other.data.external_id,key);assert.notEqual(other.data.id,first.data.id)
 const plain=await f.submit('/api/post',{text:'QA API no ID'},201,f.api)
 assert(!('external_id' in plain.data))
})

test('storage trigger changes requested stable ID: transaction rolls back before success',async t=>{
 const f=await fixture(t),db=openStore(f.path)
 try{
  db.db.exec("CREATE TRIGGER qa_changed_id AFTER INSERT ON messages WHEN NEW.external_id='qa-trigger-id' BEGIN UPDATE messages SET external_id='qa-not-requested' WHERE id=NEW.id; END")
 }finally{db.db.close()}
 const failed=await f.request(f.legacy,{body:{text:'QA storage tamper',external_id:'qa-trigger-id'}})
 assert(failed.status>=500);assert(!failed.data.ok)
 assert(!(await f.feed()).messages.some(x=>x.external_id==='qa-trigger-id'||x.external_id==='qa-not-requested'))
})
