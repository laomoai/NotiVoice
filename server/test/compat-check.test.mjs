import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync,mkdtempSync,copyFileSync,rmSync,linkSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {openStore,token} from '../store.mjs'
import {service} from '../http.mjs'
import {once} from 'node:events'
import {runCompatibility} from '../compat-check.mjs'
const allFlags={isolatedCopies:true,backupVerified:true,singleDestination:true,oldMacStopped:true,oldQueueDrained:true,noSecretPathLogs:true,targetConfigVerified:true}
const oldSchema=new URL('./fixtures/v1-schema.sql',import.meta.url)
test('迁移硬门：两份只读隔离副本逐表指纹相同＋明确操作证据，无ID统计；变更同计数仍拒绝',async t=>{
 const dir=mkdtempSync(tmpdir()+'/nv-gate-'),src=dir+'/old.sqlite',dst=dir+'/new.sqlite';t.after(()=>rmSync(dir,{recursive:true,force:true}));const old=new DatabaseSync(src);old.exec(readFileSync(oldSchema,'utf8'))
 old.prepare('INSERT INTO messages(id,text,source,external_id,voice_slot,played_at) VALUES(?,?,?,?,?,?)').run('hist-1','QA historical','openmarket','event-1',3,'2026-01-01T00:00:00Z');old.prepare('INSERT INTO messages(id,text,source) VALUES(?,?,?)').run('hist-2','QA no id','openmarket');old.prepare('INSERT INTO device_receipts(message_id,device_id,status) VALUES(?,?,?)').run('hist-1','qa-device','played');old.prepare('INSERT INTO ack_events(event_id,message_id,device_id,status) VALUES(?,?,?,?)').run('qa-ack','hist-1','qa-device','played');old.prepare('INSERT INTO admin_audit(action,result) VALUES(?,?)').run('clear','qa');old.close();copyFileSync(src,dst)
 const store=openStore(dst);const app=store.save({name:'QA',prefix:'',slot:2,translate:false,enabled:true});store.db.close();const candidate=service({origin:'http://127.0.0.1:3418',path:dst,password:token(),apiToken:token(),openMarketAppId:app.id});candidate.listen(0,'127.0.0.1');await once(candidate,'listening');candidate.close();await once(candidate,'close');const opts={...allFlags,openMarketAppId:app.id};const ok=runCompatibility(src,dst,opts);assert(ok.allowed,JSON.stringify(ok));assert.equal(ok.checks.legacyRowsWithoutExternalId,1);assert.equal(ok.checks.legacyDuplicateGroups,0);assert(ok.comparison.messages.identical&&ok.comparison.device_receipts.identical&&ok.comparison.ack_events.identical&&ok.comparison.admin_audit.identical)
 assert(!runCompatibility(src,dst,{...opts,oldQueueDrained:false}).allowed);assert(!runCompatibility(src,dst,{...opts,singleDestination:false}).allowed);assert(!runCompatibility(src,dst,{...opts,openMarketAppId:'11111111-1111-1111-1111-111111111111'}).allowed);assert.throws(()=>runCompatibility(src,src,opts),/isolated/)
 const writer=new DatabaseSync(dst);writer.prepare('UPDATE messages SET text=? WHERE id=?').run('QA tampered','hist-1');writer.close();const tamper=runCompatibility(src,dst,opts);assert(!tamper.allowed);assert.equal(tamper.comparison.messages.sourceCount,tamper.comparison.messages.targetCount);assert(!tamper.comparison.messages.identical)
 const again=new DatabaseSync(dst);again.prepare('UPDATE messages SET text=? WHERE id=?').run('QA historical','hist-1');again.prepare('INSERT INTO messages(id,text,source,external_id) VALUES(?,?,?,?)').run('dup','QA duplicate','hook/'+app.id,'event-1');again.close();const conflict=runCompatibility(src,dst,opts);assert(!conflict.allowed);assert.equal(conflict.checks.legacyDuplicateGroups,1)
})

test('迁移硬门：路径别名、同inode硬链接及非布尔人工证据一律拒绝',async t=>{
 const dir=mkdtempSync(tmpdir()+'/nv-gate-r2-'),src=dir+'/old.sqlite',dst=dir+'/new.sqlite',hard=dir+'/hard.sqlite',sym=dir+'/sym.sqlite';t.after(()=>rmSync(dir,{recursive:true,force:true}));const old=new DatabaseSync(src);old.exec(readFileSync(oldSchema,'utf8'));old.close();copyFileSync(src,dst)
 const store=openStore(dst);store.db.close();const candidate=service({origin:'http://127.0.0.1:3418',path:dst,password:token(),apiToken:token()});candidate.listen(0,'127.0.0.1');await once(candidate,'listening');candidate.close();await once(candidate,'close');const initial=runCompatibility(src,dst,allFlags);assert(initial.allowed,JSON.stringify(initial))
 linkSync(dst,hard);symlinkSync(dst,sym)
 for(const alias of [hard,sym,dir+'/./new.sqlite'])assert.throws(()=>runCompatibility(dst,alias,allFlags),/distinct_isolated_copies_required/)
 for(const flag of Object.keys(allFlags))for(const value of ['false','true',1,0,null,[],{},false,undefined]){
  const opts={...allFlags,[flag]:value}
  if(flag==='isolatedCopies'){assert.throws(()=>runCompatibility(src,dst,opts),/distinct_isolated_copies_required/);continue}
  const res=runCompatibility(src,dst,opts);assert.equal(res.allowed,false,flag+':'+JSON.stringify(value));assert.equal(res.checks[flag],false);assert(res.problems.includes('operator_evidence_required:'+flag))
 }
})
