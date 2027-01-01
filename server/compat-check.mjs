// Read-only cutover gate for TWO isolated SQLite copies. No network, no secrets,
// no production DB writes. Operator assertions are not inferred from SQLite.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {statSync,realpathSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const tables={
 messages:{fields:['seq','id','text','created_at','fetched_at','fetch_count','played_at','voice_slot','source','external_id','title','content','priority'],order:['seq']},
 device_receipts:{fields:['message_id','device_id','status','received_at','played_at'],order:['message_id','device_id']},
 ack_events:{fields:['event_id','message_id','device_id','status','created_at'],order:['event_id']},
 admin_audit:{fields:['id','action','created_at','result','metadata'],order:['id']},
}
const hasTable=(db,name)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))
function fingerprint(db,name,spec){
 const actual=new Set(db.prepare('PRAGMA table_info('+name+')').all().map(r=>r.name))
 if(!spec.fields.every(f=>actual.has(f)))throw Error('schema_incomplete')
 const hash=createHash('sha256');let count=0
 const rows=db.prepare(`SELECT ${spec.fields.join(',')} FROM ${name} ORDER BY ${spec.order.join(',')}`).iterate()
 for(const r of rows){hash.update(JSON.stringify(spec.fields.map(f=>r[f]))+'\n');count++}
 return {count,hash:hash.digest('hex')}
}
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)
export function inspectCompatibility(source,target,{openMarketAppId='',isolatedCopies=false,backupVerified=false,singleDestination=false,oldMacStopped=false,oldQueueDrained=false,noSecretPathLogs=false,targetConfigVerified=false}={}){
 const problems=[],checks={isolatedCopies,backupVerified,singleDestination,oldMacStopped,oldQueueDrained,noSecretPathLogs,targetConfigVerified},comparison={}
 for(const [k,v] of Object.entries(checks)){checks[k]=v===true;if(v!==true)problems.push('operator_evidence_required:'+k)}
 for(const [side,db] of [['source',source],['target',target]]){try{const ok=db.prepare('PRAGMA integrity_check').all().every(x=>Object.values(x).every(v=>v==='ok'));checks[side+'Integrity']=ok;if(!ok)problems.push(side+'_integrity')}catch{checks[side+'Integrity']=false;problems.push(side+'_integrity')}}
 for(const [name,spec] of Object.entries(tables)){
  if(name==='admin_audit'&&!hasTable(source,name)){comparison[name]={sourcePresent:false,retained:true};continue;}
  try{if(!hasTable(source,name)||!hasTable(target,name))throw Error('missing_table');const a=fingerprint(source,name,spec),b=fingerprint(target,name,spec),identical=a.count===b.count&&a.hash===b.hash;comparison[name]={sourceCount:a.count,targetCount:b.count,identical};if(!identical)problems.push(name+'_fingerprint_mismatch')}catch{comparison[name]={identical:false,error:'schema_or_table_missing'};problems.push(name+'_schema_or_table')}
 }
 try{
   const required=['apps','messages','devices','device_receipts','ack_events','mail_queue'];checks.targetNewSchema=required.every(n=>hasTable(target,n));if(!checks.targetNewSchema)problems.push('target_new_schema')
   checks.bindingVerified=!openMarketAppId||uuid(openMarketAppId)&&Boolean(target.prepare("SELECT 1 FROM apps WHERE id=? AND kind='webhook'").get(openMarketAppId));if(!checks.bindingVerified)problems.push('openmarket_binding_invalid')
   const sources=openMarketAppId&&checks.bindingVerified?['openmarket','hook/'+openMarketAppId]:['openmarket'],marks=sources.map(()=>'?').join(',')
   const conflicts=target.prepare(`SELECT count(*) n FROM (SELECT external_id FROM messages WHERE source IN (${marks}) AND external_id IS NOT NULL AND external_id<>'' GROUP BY external_id HAVING count(*)>1)`).get(...sources).n
   checks.legacyDuplicateGroups=conflicts;if(conflicts)problems.push('historical_dedupe_conflict')
   checks.legacyRowsWithoutExternalId=target.prepare("SELECT count(*) n FROM messages WHERE source='openmarket' AND (external_id IS NULL OR external_id='')").get().n
 }catch{problems.push('target_compat_schema_unreadable')}
 return {allowed:problems.length===0,checks,comparison,problems,notes:['Operator evidence is an explicit prerequisite, not proof produced by SQLite.','Same event IDs deduplicate only within the authorized linked scope; messages without ID are independent.','Keep one external OpenMarket delivery URL and stop/drain the old physical Mac client before pairing the replacement.']}
}
export function runCompatibility(sourcePath,targetPath,options){
 if(options?.isolatedCopies!==true)throw Error('distinct_isolated_copies_required')
 const sourceStat=statSync(sourcePath,{bigint:true}),targetStat=statSync(targetPath,{bigint:true})
 if(!sourceStat.isFile()||!targetStat.isFile()||realpathSync(sourcePath)===realpathSync(targetPath)||sourceStat.dev===targetStat.dev&&sourceStat.ino===targetStat.ino)throw Error('distinct_isolated_copies_required')
 const source=new DatabaseSync(sourcePath,{readOnly:true}),target=new DatabaseSync(targetPath,{readOnly:true})
 try{source.exec('PRAGMA query_only=ON');target.exec('PRAGMA query_only=ON');return inspectCompatibility(source,target,options)}finally{source.close();target.close()}
}
function main(args){
 const [source,target,...flags]=args,known=new Set(['--isolated-copies','--backup-verified','--single-webhook-destination','--old-mac-stopped','--old-queue-drained','--no-secret-path-logs','--target-config-verified','--bound-app-id'])
 const options={};for(let i=0;i<flags.length;i++){const f=flags[i];if(!known.has(f))throw Error('unknown_gate_flag');if(f==='--bound-app-id'){options.openMarketAppId=flags[++i];if(!options.openMarketAppId)throw Error('missing_app_id');continue;}}
 Object.assign(options,{isolatedCopies:flags.includes('--isolated-copies'),backupVerified:flags.includes('--backup-verified'),singleDestination:flags.includes('--single-webhook-destination'),oldMacStopped:flags.includes('--old-mac-stopped'),oldQueueDrained:flags.includes('--old-queue-drained'),noSecretPathLogs:flags.includes('--no-secret-path-logs'),targetConfigVerified:flags.includes('--target-config-verified')})
 const result=runCompatibility(source,target,options);console.log(JSON.stringify(result,null,2));if(!result.allowed)process.exitCode=2
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{main(process.argv.slice(2))}catch{console.error('compatibility_gate_failed: use two distinct isolated read-only copies and explicit verified prerequisites');process.exitCode=2}}
