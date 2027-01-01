// One short-lived, single-use, owner-session-bound approval. Store no notification
// text in the ticket: re-read exact message sequences within an exact UTC scope.
import {randomBytes,createHash} from 'node:crypto'
import {manualBriefInput} from './assistant.mjs'
const identity=x=>JSON.stringify(x)
const digest=x=>createHash('sha256').update(JSON.stringify([x.seq,x.brief_app_id,x.brief_app_revision,x.kind,x.enabled,x.engine,x.content,x.text,x.title,x.created_at])).digest('hex')
const validIds=ids=>Array.isArray(ids)&&ids.length>=1&&ids.length<=20&&ids.every(x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))&&new Set(ids).size===ids.length
const projection=`SELECT m.seq,m.title,m.content,m.text,m.created_at,m.engine,a.use_ai,a.enabled,a.kind,a.id AS brief_app_id,a.processing_revision AS brief_app_revision FROM messages m LEFT JOIN apps a ON a.id=substr(m.source,6) AND m.source LIKE 'hook/%'`
export function briefConsent({db,recent,binding,candidates,credentialMatch,sensitive,now=Date.now}){
  const tickets=new Map(),ttl=120000,maxRange=31*86400000,maxScan=10000
  const getSource=db.prepare('SELECT id,name,kind,enabled,processing_revision FROM apps WHERE id=?')
  function sources(ids){
    if(!validIds(ids))return null
    const rows=ids.map(x=>getSource.get(x));return rows.every(x=>x&&x.enabled===1&&['webhook','mcp'].includes(x.kind)&&Number.isSafeInteger(x.processing_revision))?rows:null
  }
  function range(from,to){
    const valid=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x
    if(!valid(from)||!valid(to))return null
    const a=Date.parse(from),b=Date.parse(to);return a<b&&b<=now()&&b-a<=maxRange?{from,to}:null
  }
  function condition(ids,r,seqs){
    const marks=x=>x.map(()=>'?').join(',');let clauses=['m.created_at>=?','m.created_at<=?'],args=[r.from,r.to]
    if(ids){clauses.push(`a.id IN (${marks(ids)})`);args.push(...ids)}
    if(seqs){clauses.push(`m.seq IN (${marks(seqs)})`);args.push(...seqs)}
    return {sql:' WHERE '+clauses.join(' AND '),args}
  }
  function total(ids,r){const c=condition(ids,r);return db.prepare('SELECT count(*) AS n FROM messages m LEFT JOIN apps a ON a.id=substr(m.source,6) AND m.source LIKE \'hook/%\''+c.sql).get(...c.args).n}
  function eligible(ids,r){
    const c=condition(ids,r),rows=[],chunk=[];let scan=0
    const add=()=>{rows.push(...candidates(chunk).slice(0,20-rows.length));chunk.length=0}
    for(const item of db.prepare(projection+c.sql+' ORDER BY m.created_at DESC,m.seq DESC').iterate(...c.args)){
      if(++scan>maxScan)return null;chunk.push(item);if(chunk.length>=40){add();if(rows.length>=20)break}
    }
    if(chunk.length&&rows.length<20)add();return rows
  }
  const inputHash=input=>createHash('sha256').update(JSON.stringify([input.system,input.user])).digest('hex')
  const safeInput=(rows,question,r,scope)=>{
    if(scope.some(x=>sensitive(x.name)||credentialMatch(x.name)))return null
    const input=manualBriefInput(rows,question,r,scope);return credentialMatch([input.content,input.system,input.user])||sensitive(input.user)?null:input
  }
  const sameBinding=plan=>identity(binding())===identity(plan.binding)
  const sameSources=plan=>identity(sources(plan.ids))===identity(plan.sources)
  function clean(){for(const [sid,t] of tickets)if(t.until<=now())tickets.delete(sid);while(tickets.size>=64)tickets.delete(tickets.keys().next().value)}
  function preview(sid,ids,question,from,to){
    tickets.delete(sid);clean()
    if(!validIds(ids)||typeof question!=='string'||question.length>300)return {error:'brief_invalid_scope'}
    const r=range(from,to);if(!r)return {error:'brief_invalid_range'}
    if(sensitive(question)||credentialMatch(question))return {error:'brief_sensitive'}
    const scope=sources(ids),dest=binding();if(!scope)return {error:'brief_invalid_scope'};if(!dest)return {error:'brief_model_unconfigured'}
    const matched=total(ids,r),rows=eligible(ids,r);if(!rows)return {error:'brief_range_too_large'}
    const count=rows.length,counts=ids.map(id=>({id,count:rows.filter(x=>x.brief_app_id===id).length}))
    const input=safeInput(rows,question,r,scope);if(!input)return {error:'brief_sensitive'}
    const ticket=count?randomBytes(24).toString('base64url'):null
    if(ticket)tickets.set(sid,{ticket,until:now()+ttl,ids:[...ids],range:r,sources:scope,binding:dest,question,inputHash:inputHash(input),rows:rows.map(x=>({seq:x.seq,hash:digest(x)}))})
    return {ticket,total:matched,count,range:r,sources:counts,provider:{host:dest.host,model:dest.model},input:ticket?{system:input.system,user:input.user}:null}
  }
  function exactRows(plan){
    const c=condition(plan.ids,plan.range,plan.rows.map(x=>x.seq)),found=db.prepare(projection+c.sql).all(...c.args),all=new Map(found.map(x=>[x.seq,x])),rows=plan.rows.map(x=>all.get(x.seq))
    if(rows.some((x,i)=>!x||!plan.ids.includes(x.brief_app_id)||digest(x)!==plan.rows[i].hash))return null
    const safe=candidates(rows);return safe.length===rows.length&&safe.every((x,i)=>x.seq===rows[i].seq)?safe:null
  }
  function consume(sid,ticket){
    const plan=tickets.get(sid);if(!plan||plan.ticket!==ticket)return {error:'brief_scope_changed'}
    tickets.delete(sid)
    if(plan.until<=now()||!sameBinding(plan)||!sameSources(plan)||sensitive(plan.question)||credentialMatch(plan.question))return {error:'brief_scope_changed'}
    const safe=exactRows(plan);if(!safe)return {error:'brief_scope_changed'}
    const input=safeInput(safe,plan.question,plan.range,plan.sources);if(!input||inputHash(input)!==plan.inputHash)return {error:'brief_scope_changed'}
    return {rows:safe,question:plan.question,input,stillValid:()=>sameBinding(plan)&&sameSources(plan)&&!!exactRows(plan)&&!!safeInput(safe,plan.question,plan.range,plan.sources)&&!credentialMatch(plan.question)&&!safe.some(x=>credentialMatch([x.content,x.text,x.title]))}
  }
  function local(ids,from,to){
    if(from===undefined&&to===undefined&&ids===undefined)return {rows:recent(),total:null,range:null}
    const r=range(from,to);if(!r)return {error:'brief_invalid_range'}
    if(ids!==undefined&&!sources(ids))return {error:'brief_invalid_scope'}
    const c=condition(ids,r),rows=db.prepare(projection+c.sql+' ORDER BY m.created_at DESC,m.seq DESC LIMIT 100').all(...c.args);return {rows,total:total(ids,r),range:r}
  }
  return {preview,consume,cancel:sid=>tickets.delete(sid),local}
}
