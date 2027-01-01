// One synchronous SQLite transaction is the deduplication boundary for all
// accepted deliveries, including the explicitly paired OpenMarket channels.
// The mapping is operator configuration, never inferred from app name/body.
export class DeliveryConflict extends Error {
  constructor(){super('dedupe_conflict');this.name='DeliveryConflict'}
}
export function deliverySources(source,openMarketAppId){
  const linked=openMarketAppId&&'hook/'+openMarketAppId
  return linked&&(source==='openmarket'||source===linked)?['openmarket',linked]:[source]
}
export function findDelivery(db,source,externalId,openMarketAppId){
  if(!externalId)return null
  const sources=deliverySources(source,openMarketAppId)
  const marks=sources.map(()=>'?').join(',')
  const rows=db.prepare(`SELECT id,seq,created_at,voice_slot,external_id FROM messages WHERE source IN (${marks}) AND external_id=? ORDER BY seq LIMIT 2`).all(...sources,externalId)
  if(rows.length>1)throw new DeliveryConflict()
  return rows[0]||null
}
export function commitDelivery(db,{source,externalId,openMarketAppId},insert){
  // BEGIN IMMEDIATE serializes across separate Node workers/processes using
  // the same database as well as old/new HTTP handlers in one process.
  db.exec('BEGIN IMMEDIATE')
  try{
    const previous=findDelivery(db,source,externalId,openMarketAppId)
    if(previous){db.exec('COMMIT');return {duplicate:true,row:previous}}
    const row=insert()
    if(!row)throw Error('delivery_insert_missing')
    if(externalId){
      const proof=db.prepare('SELECT external_id FROM messages WHERE id=?').get(row.id)
      if(!proof||proof.external_id!==externalId)throw Error('delivery_id_binding_failed')
      row.external_id=proof.external_id
    }
    db.exec('COMMIT')
    return {duplicate:false,row}
  }catch(error){db.exec('ROLLBACK');throw error}
}
export function legacyShape(row){return {id:row.id,seq:row.seq,created_at:row.created_at,voice_slot:row.voice_slot}}
export function hookShape(row){return {id:row.id,seq:row.seq,created_at:row.created_at,voice_slot:row.voice_slot}}
