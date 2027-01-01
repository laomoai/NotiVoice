// Database is the sole authority for stable modern voice selectors. Never store Fish
// credentials or reference IDs here. A paired client advertises only configured IDs.
export const MAX_VOICE_SLOT=32
export const isVoiceSlot=v=>Number.isSafeInteger(v)&&v>=1&&v<=MAX_VOICE_SLOT
const validName=v=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=40&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v)
export class InvalidVoice extends Error {}
export function voiceCatalog(db){
  db.exec(`CREATE TABLE IF NOT EXISTS nv_voice_slots(slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 1 AND 32),name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS nv_voice_settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL DEFAULT 1,default_slot INTEGER NOT NULL DEFAULT 1,mode TEXT NOT NULL DEFAULT 'legacy' CHECK(mode IN ('legacy','catalog')));
    CREATE TABLE IF NOT EXISTS nv_voice_device_caps(device_id TEXT PRIMARY KEY,slots TEXT NOT NULL,updated_at TEXT NOT NULL);
    INSERT OR IGNORE INTO nv_voice_slots VALUES(1,'音色 1'),(2,'音色 2'),(3,'音色 3');
    INSERT OR IGNORE INTO nv_voice_settings(id) VALUES(1);`)
  const settings=()=>db.prepare('SELECT revision,default_slot,mode FROM nv_voice_settings WHERE id=1').get()
  const slots=()=>db.prepare('SELECT slot,name FROM nv_voice_slots ORDER BY slot').all()
  const known=slot=>isVoiceSlot(slot)&&!!db.prepare('SELECT 1 FROM nv_voice_slots WHERE slot=?').get(slot)
  // 4+ are registered, not released. A stale claim is not proof of readiness.
  // Keep this fixed for this version; opening the gate requires a reviewed release.
  const available=slot=>known(slot)&&slot<=3
  const read=()=>({...settings(),entries:slots().map(x=>({...x,available:available(x.slot)}))})
  const resolve=(app,voice)=>{
    const s=settings(),slot=voice??(s.mode==='catalog'?s.default_slot:app.slot??s.default_slot)
    if(!available(slot))throw new InvalidVoice('invalid_voice')
    return slot
  }
  function update(b){
    if(!b||typeof b!=='object'||Array.isArray(b)||!Number.isSafeInteger(b.revision)||!['add','rename','set_default','activate'].includes(b.action))return {error:'invalid_voice_catalog'}
    const keys={add:['revision','action','name'],rename:['revision','action','slot','name'],set_default:['revision','action','slot'],activate:['revision','action']}[b.action]
    if(Object.keys(b).length!==keys.length||!keys.every(k=>Object.hasOwn(b,k)))return {error:'invalid_voice_catalog'}
    db.exec('BEGIN IMMEDIATE')
    try{
      const current=settings()
      if(current.revision!==b.revision){db.exec('ROLLBACK');return {error:'voice_catalog_conflict'}}
      if(b.action==='add'||b.action==='rename'){
        if(!validName(b.name)||(b.action==='rename'&&!known(b.slot))){db.exec('ROLLBACK');return {error:'invalid_voice_catalog'}}
        const name=b.name.trim()
        if(slots().some(x=>x.name.toLowerCase()===name.toLowerCase()&&(b.action==='add'||b.slot!==x.slot))){db.exec('ROLLBACK');return {error:'duplicate_voice_name'}}
        if(b.action==='add'){
          const next=slots().at(-1).slot+1
          if(next>MAX_VOICE_SLOT){db.exec('ROLLBACK');return {error:'voice_catalog_full'}}
          db.prepare('INSERT INTO nv_voice_slots(slot,name) VALUES(?,?)').run(next,name)
        }else db.prepare('UPDATE nv_voice_slots SET name=? WHERE slot=?').run(name,b.slot)
      }else{
        const slot=b.action==='activate'?current.default_slot:b.slot
        // Keep default 1–3: no new pairing may suddenly make omitted messages unavailable.
        if(![1,2,3].includes(slot)||!available(slot)){db.exec('ROLLBACK');return {error:'invalid_voice_default'}}
        db.prepare("UPDATE nv_voice_settings SET default_slot=?,mode='catalog' WHERE id=1").run(slot)
      }
      db.prepare('UPDATE nv_voice_settings SET revision=revision+1 WHERE id=1').run()
      db.exec('COMMIT')
      return {catalog:read()}
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function announce(deviceId,b){
    if(!b||Object.keys(b).length!==2||b.version!==1||!Array.isArray(b.slots)||b.slots.length>MAX_VOICE_SLOT||new Set(b.slots).size!==b.slots.length||!b.slots.every(known))return null
    db.prepare("INSERT INTO nv_voice_device_caps(device_id,slots,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(device_id) DO UPDATE SET slots=excluded.slots,updated_at=excluded.updated_at").run(deviceId,JSON.stringify(b.slots.sort((a,b)=>a-b)))
    return read()
  }
  return {read,known,available,resolve,update,announce}
}
