import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {openStore,token} from '../store.mjs'

async function freePort(){const p=createServer().listen(0,'127.0.0.1');await once(p,'listening');const n=p.address().port;p.close();await once(p,'close');return n}
async function child(path,config){
  const p=await freePort(),origin='http://127.0.0.1:'+p
  // No inherited service/provider config. Only addressed loopback fixture.
  const worker=spawn(process.execPath,[fileURLToPath(new URL('../start.mjs',import.meta.url))],{env:{HOME:tmpdir(),PATH:'/usr/bin:/bin',PUBLIC_ORIGIN:origin,WEB_PASSWORD:config.password,API_TOKEN:config.apiToken,WEBHOOK_TOKEN:config.webhookToken,OPENMARKET_APP_ID:config.app.id,OWNER_EMAIL:'qa-owner@example.invalid',DB_PATH:path,HOST:'127.0.0.1',PORT:String(p)},stdio:['ignore','pipe','pipe']})
  let err='';worker.stderr.on('data',d=>err+=d);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{worker.kill('SIGKILL');reject(Error('worker startup timeout '+err))},8000);worker.once('exit',code=>{clearTimeout(timer);reject(Error('worker exited '+code+' '+err))});worker.stdout.on('data',d=>{if(String(d).includes('NotiVoice')){clearTimeout(timer);resolve()}})})
  return {worker,origin}
}
async function stop(worker){if(worker.exitCode===null&&worker.signalCode===null){const closed=once(worker,'exit');worker.kill('SIGTERM');await closed}}

test('两个独立Node进程共享合成SQLite：旧OM/new webhook并发事务只提交一条',async t=>{
 const dir=mkdtempSync(tmpdir()+'/nv-legacy-process-'),path=dir+'/db.sqlite',store=openStore(path),app=store.save({name:'QA linked',prefix:'新通道',slot:2,translate:false,enabled:true}),other=store.save({name:'QA other',prefix:'',slot:1,translate:false,enabled:true});store.db.close()
 const config={app,password:token(),apiToken:token(),webhookToken:token()},workers=[];t.after(async()=>{for(const w of workers)await stop(w.worker);rmSync(dir,{recursive:true,force:true})})
 const a=await child(path,config);workers.push(a);const b=await child(path,config);workers.push(b)
 const old='/api/hooks/openmarket/'+config.webhookToken,newHook='/h/'+app.secret,otherHook='/h/'+other.secret
 async function send(origin,url,body){const res=await fetch(origin+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:res.status,data:await res.json()}}
 // 8 independent event IDs, each raced across both processes and both routes.
 // Current first commit wins; different text/slot in retries cannot create another row.
 const result=await Promise.all(Array.from({length:8},(_,i)=>Promise.all([send(a.origin,old,{text:'QA旧 '+i,voice:3,priority:'high',external_id:'race-'+i}),send(b.origin,newHook,{text:'QA新 '+i,external_id:'race-'+i}),send(a.origin,newHook,{text:'QA新重投 '+i,external_id:'race-'+i}),send(b.origin,old,{text:'QA旧重投 '+i,voice:1,external_id:'race-'+i})])))
 for(const group of result){assert(group.every(r=>[200,201].includes(r.status)),JSON.stringify(group.map(x=>x.status)));assert.equal(new Set(group.map(x=>x.data.id)).size,1);assert.equal(new Set(group.map(x=>x.data.seq)).size,1)}
 const otherResult=await send(a.origin,otherHook,{text:'QA另一应用',external_id:'race-0'});assert.equal(otherResult.status,201);assert.notEqual(otherResult.data.id,result[0][0].data.id)
 const feed=await fetch(b.origin+'/api/play?after=0&limit=200',{headers:{authorization:'Bearer '+config.apiToken}}).then(r=>r.json());assert.equal(feed.messages.length,9)
 for(let i=0;i<8;i++){const row=feed.messages.find(x=>x.id===result[i][0].data.id);assert(row&&row.external_id==='race-'+i);assert(['openmarket','hook/'+app.id].includes(row.source));if(row.source==='openmarket')assert([1,3].includes(row.voice_slot));else assert.equal(row.voice_slot,2)}
 for(const w of workers)await stop(w.worker)
 const reopened=openStore(path,{openMarketAppId:app.id});assert.equal(reopened.db.prepare('SELECT count(*) count FROM messages').get().count,9);assert.equal(reopened.db.prepare("SELECT COUNT(*) n FROM (SELECT external_id FROM messages WHERE source IN (?,?) GROUP BY external_id HAVING COUNT(*)>1)").get('openmarket','hook/'+app.id).n,0);reopened.db.close()
})
