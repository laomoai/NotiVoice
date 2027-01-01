import {randomUUID} from 'node:crypto'
import {verifyPassword} from './identity.mjs'
import {sensitive} from './assistant.mjs'
import {commitDelivery,DeliveryConflict,legacyShape} from './delivery.mjs'

const text=value=>typeof value==='string'?value.trim():''
const reply=(data,status=200)=>Response.json(data,{status})
const fail=(status,error)=>reply({error},status)

function feed(db,params,extended=false,catalog=null){
  const after=Number(params.get('after')||0)
  if(!Number.isSafeInteger(after)||after<0)return fail(400,'invalid_cursor')
  const limit=Math.min(200,Math.max(1,Math.floor(Number(params.get('limit')||50)||50)))
  const state=params.get('status')
  const filter=state==='pending'?' AND played_at IS NULL':state==='played'?' AND played_at IS NOT NULL':''
  const messages=db.prepare(`SELECT seq,id,text,title,content,priority,voice_slot,created_at,fetched_at,fetch_count,played_at,source,external_id
    FROM messages WHERE silent=0 AND seq>?${filter} ORDER BY seq LIMIT ?`).all(after,limit)
  // Old binaries clamp to 1–3. Never send an extended voice to a client that did not opt in.
  if(!extended&&messages.some(m=>m.voice_slot>3))return fail(409,'voice_catalog_client_required')
  return reply({messages,next_cursor:messages.at(-1)?.seq??after,has_more:messages.length===limit,...(extended&&catalog?{voice_catalog:catalog.read()}: {})})
}

class PrivateContent extends Error {}
export function submit(db,b,openMarketAppId,credentialMatch=()=>false){
  const content=text(b.content), title=text(b.title), spoken=content||title||text(b.text)
  if(!spoken||spoken.length>1000)return fail(400,'invalid_text')
  const fields=[spoken,content,title,text(b.text),text(b.source),text(b.external_id)]
  if([spoken,content,title].some(sensitive)||credentialMatch(fields))return fail(422,'private_content')
  const slot=Number(String(b.voice??b.voice_slot??1).replace('#',''))
  if(![1,2,3].includes(slot))return fail(400,'invalid_voice')
  const source=text(b.source).slice(0,64)
  if(source.toLowerCase().startsWith('hook/'))return fail(400,'reserved_source')
  const externalId=text(b.external_id).slice(0,128)||null
  const priority=['low','normal','high'].includes(b.priority)?b.priority:'normal'
  try{
    const result=commitDelivery(db,{source,externalId,openMarketAppId},()=>{
      if(credentialMatch(fields))throw new PrivateContent()
      return db.prepare(`INSERT INTO messages(id,title,content,text,priority,voice_slot,source,external_id)
        VALUES(?,?,?,?,?,?,?,?) RETURNING id,seq,text,created_at,voice_slot,external_id`).get(randomUUID(),title||spoken,content||spoken,spoken,priority,slot,source,externalId)
    })
    // A stable ID is evidence from the committed storage row, not an echo of request input.
    const {external_id:storedId,...oldRow}=result.row
    const idProof=externalId?{external_id:storedId}:{}
    if(externalId&&storedId!==externalId)throw Error('delivery_id_binding_failed')
    return result.duplicate?reply({ok:true,duplicate:true,...legacyShape(result.row),...idProof}):reply({ok:true,...oldRow,...idProof},201)
  }catch(error){if(error instanceof PrivateContent)return fail(422,'private_content');if(error instanceof DeliveryConflict)return fail(409,'dedupe_conflict');throw error}
}

function acknowledge(db,b){
  const now=new Date().toISOString()
  if(Array.isArray(b.seqs)){
    const seqs=b.seqs.filter(n=>Number.isSafeInteger(n)&&n>0).slice(0,100)
    if(!seqs.length)return fail(400,'invalid_seqs')
    db.prepare("UPDATE messages SET played_at=COALESCE(played_at,?) WHERE seq IN (SELECT value FROM json_each(?))").run(now,JSON.stringify(seqs))
    return reply({ok:true,acked:seqs.length})
  }
  const {message_id:message,device_id:device,event_id:event,status}=b
  if(!['received','played'].includes(status)||![message,device,event].every(x=>text(x)&&x.length<=256))return fail(400,'invalid_ack')
  if(!db.prepare('SELECT 1 FROM messages WHERE id=? AND silent=0').get(message))return fail(404,'message_not_found')
  db.exec('BEGIN IMMEDIATE')
  try{
    const created=db.prepare('INSERT INTO ack_events(event_id,message_id,device_id,status) VALUES(?,?,?,?) ON CONFLICT(event_id) DO NOTHING').run(event,message,device,status)
    const updated=db.prepare(`INSERT INTO device_receipts(message_id,device_id,status,received_at,played_at) VALUES(?,?,?,?,?)
      ON CONFLICT(message_id,device_id) DO UPDATE SET status='played',played_at=excluded.played_at
      WHERE device_receipts.status='received' AND excluded.status='played'`).run(message,device,status,now,status==='played'?(text(b.played_at)||now):null)
    db.exec('COMMIT')
    return reply({ok:true,status,duplicate:created.changes===0,applied:updated.changes>0})
  }catch(error){
    db.exec('ROLLBACK')
    if(error.message.includes('event_conflict'))return fail(409,'event_conflict')
    throw error
  }
}

export const routes = new Set(['/api/notifications','/api/notifications/ack','/api/play','/api/post'])
export function notifications({db,apiToken,paired,openMarketAppId,catalog,limited=()=>false,credentialMatch=()=>false},url,method,headers,raw,ip){
  const bearer=/^Bearer\s+([^\s]+)$/i.exec(headers.authorization||'')?.[1]
  const device=bearer?.startsWith('nv_device_')?paired?.lookup(bearer):null
  if(!device&&!verifyPassword(bearer,apiToken))return fail(401,'unauthorized')
  const path=url.pathname
  if(method==='GET'&&['/api/notifications','/api/play'].includes(path))return feed(db,url.searchParams,!!device&&headers['x-notivoice-voice-catalog']==='1',catalog)
  if(method!=='POST')return fail(405,'method')
  let b
  try {b=JSON.parse(raw)} catch {return fail(400,'invalid_json')}
  if(!b||typeof b!=='object'||Array.isArray(b))return fail(400,'invalid_json')
  if(credentialMatch(b))return fail(422,'private_content')
  if(path==='/api/notifications/ack'){
    if(device&&(b.device_id!==device.id||'seqs' in b))return fail(403,'wrong_device')
    return acknowledge(db,b)
  }
  if(device)return fail(403,'forbidden')
  if(!['/api/post','/api/notifications'].includes(path))return fail(405,'method')
  if(limited('api:'+ip,60))return fail(429,'rate_limited')
  return submit(db,b,openMarketAppId,credentialMatch)
}
