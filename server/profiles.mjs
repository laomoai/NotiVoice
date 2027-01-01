// Encrypted provider profiles. The legacy single-row v2 table remains the one
// active runtime projection; no profile is activated or tested automatically.
export const AI_PROFILE_SCHEMA=1
export function profileStore(db,{preset,decode,aadV2,encrypt,makeAI,modelOK,keyOK,emptyProbe,snapshot,editable,extraMatch=()=>false}) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_profiles(
      provider_id TEXT NOT NULL,region TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),
      usable INTEGER NOT NULL DEFAULT 1 CHECK(usable IN(0,1)),nonce BLOB NOT NULL,tag BLOB NOT NULL,payload BLOB NOT NULL,
      PRIMARY KEY(provider_id,region));
    CREATE TABLE IF NOT EXISTS ai_profile_probe(
      provider_id TEXT NOT NULL,region TEXT NOT NULL,revision INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN('passed','failed')),checked_at TEXT NOT NULL,
      test_reason TEXT,test_http_status INTEGER,test_elapsed_ms INTEGER,
      PRIMARY KEY(provider_id,region));
    CREATE TABLE IF NOT EXISTS ai_profiles_state(id INTEGER PRIMARY KEY CHECK(id=1),
      clock INTEGER NOT NULL CHECK(clock>=0),mirror_epoch INTEGER NOT NULL CHECK(mirror_epoch>=0),
      kind TEXT NOT NULL CHECK(kind IN('none','legacy','v2','conflict')),
      provider_id TEXT,region TEXT,active_revision INTEGER);`)
  const meta=()=>db.prepare('SELECT * FROM ai_profiles_state WHERE id=1').get()
  const row=(provider,region)=>db.prepare('SELECT * FROM ai_profiles WHERE provider_id=? AND region=?').get(provider,region)
  const same=(a,b)=>a!=null&&b!=null&&Buffer.from(a).equals(Buffer.from(b))
  function config(r,includeBlocked=false){
    if(!editable||!r||!Number.isSafeInteger(r.revision)||r.revision<1||(!includeBlocked&&!r.usable))return null
    try{
      const c=preset(r.provider_id,r.region);if(!c)return null
      const p=decode(r.nonce,r.tag,r.payload,aadV2(c))
      if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==4||!keyOK(p.key)||!modelOK(p.model)||p.model.includes(p.key)||p.provider_id!==c.provider_id||p.region!==c.region)return null
      return {chosen:c,key:p.key,model:p.model}
    }catch{return null}
  }
  function probeFor(r){
    if(!r)return emptyProbe()
    const q=db.prepare('SELECT status AS test_status,checked_at,test_reason,test_http_status,test_elapsed_ms FROM ai_profile_probe WHERE provider_id=? AND region=? AND revision=?').get(r.provider_id,r.region,r.revision)
    return q?{...emptyProbe(),...q}:emptyProbe()
  }
  function activeProbe(epoch){
    const q=db.prepare('SELECT status AS test_status,checked_at FROM ai_settings_probe WHERE id=1 AND revision=?').get(epoch)
    const detail=q?db.prepare('SELECT test_reason,test_http_status,test_elapsed_ms FROM ai_settings_probe_detail WHERE id=1 AND revision=? AND checked_at=?').get(epoch,q.checked_at):null
    return q?{...emptyProbe(),...q,...detail}:emptyProbe()
  }
  function writeProbe(r,p){
    if(!['passed','failed'].includes(p.test_status)||!p.checked_at)return
    db.prepare('INSERT OR REPLACE INTO ai_profile_probe VALUES(?,?,?,?,?,?,?,?)').run(r.provider_id,r.region,r.revision,p.test_status,p.checked_at,p.test_reason??null,p.test_http_status??null,p.test_elapsed_ms??null)
  }
  const clearActiveProbe=()=>db.exec('DELETE FROM ai_settings_probe; DELETE FROM ai_settings_probe_detail;')
  function mirrorProbe(epoch,p){
    clearActiveProbe()
    if(!['passed','failed'].includes(p.test_status)||!p.checked_at)return
    db.prepare('INSERT OR REPLACE INTO ai_settings_probe VALUES(1,?,?,?)').run(epoch,p.test_status,p.checked_at)
    if(typeof p.test_reason==='string'&&Number.isSafeInteger(p.test_elapsed_ms))db.prepare('INSERT OR REPLACE INTO ai_settings_probe_detail VALUES(1,?,?,?,?,?)').run(epoch,p.checked_at,p.test_reason,p.test_http_status??null,p.test_elapsed_ms)
  }
  function setMeta(kind,r=null){
    const epoch=snapshot().revision
    db.prepare('UPDATE ai_profiles_state SET mirror_epoch=?,kind=?,provider_id=?,region=?,active_revision=? WHERE id=1').run(epoch,kind,r?.provider_id??null,r?.region??null,r?.revision??null)
  }
  function init(){
    if(!editable)return
    db.exec('BEGIN IMMEDIATE')
    try{
      if(!meta()){
        const s=snapshot();let kind='none',r=null,clock=0
        if(s.old_payload&&s.v2_payload)kind='conflict'
        else if(s.v2_payload){
          if(preset(s.provider_id,s.region)){
            kind='v2';clock=1
            db.prepare('INSERT INTO ai_profiles VALUES(?,?,1,1,?,?,?)').run(s.provider_id,s.region,s.v2_nonce,s.v2_tag,s.v2_payload)
            r=row(s.provider_id,s.region);writeProbe(r,activeProbe(s.revision))
          }else kind='conflict'
        }else if(s.old_payload)kind='legacy'
        db.prepare('INSERT INTO ai_profiles_state VALUES(1,?,?,?,?,?,?)').run(clock,s.revision,kind,r?.provider_id??null,r?.region??null,r?.revision??null)
      }
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  init()
  function mirror(s=snapshot()){
    if(!editable)return {conflict:false,kind:'operator',active:null}
    const m=meta();if(!m||!s||!Number.isSafeInteger(m.clock)||m.clock<0||!Number.isSafeInteger(m.mirror_epoch)||m.mirror_epoch<0||s.revision!==m.mirror_epoch||m.kind==='conflict')return {conflict:true,kind:'conflict',active:null}
    if(m.kind==='none')return {conflict:!!(s.old_payload||s.v2_payload||m.provider_id||m.region||m.active_revision),kind:'none',active:null}
    if(m.kind==='legacy')return {conflict:!s.old_payload||!!(s.v2_payload||m.provider_id||m.region||m.active_revision),kind:'legacy',active:null}
    const r=row(m.provider_id,m.region)
    const valid=!!r&&r.usable===1&&r.revision===m.active_revision&&s.provider_id===r.provider_id&&s.region===r.region&&!s.old_payload&&same(s.v2_nonce,r.nonce)&&same(s.v2_tag,r.tag)&&same(s.v2_payload,r.payload)
    return {conflict:!valid,kind:'v2',active:valid?r:null}
  }
  function matchCredential(value){
    if(!editable)return false
    const keys=db.prepare('SELECT * FROM ai_profiles').all().map(r=>config(r,true)?.key).filter(Boolean)
    if(!keys.length)return false
    const pending=[value]
    while(pending.length){const v=pending.pop();if(typeof v==='string'){if(keys.some(k=>v.includes(k)))return true}else if(v&&typeof v==='object')for(const item of Object.values(v))pending.push(item)}
    return false
  }
  const unsafeModel=model=>matchCredential(model)||extraMatch(model)
  const modelContainsKey=key=>db.prepare('SELECT * FROM ai_profiles').all().some(r=>config(r,true)?.model.includes(key))
  function list(){
    if(!editable)return []
    const active=mirror().active
    return db.prepare('SELECT * FROM ai_profiles ORDER BY provider_id,region').all().map(r=>{
      const c=config(r),isActive=!!active&&active.provider_id===r.provider_id&&active.region===r.region
      // Old binary may have completed another test against the exact active
      // mirror. Prefer its newer receipt, but never resurrect another key.
      const profile=probeFor(r),projected=isActive?activeProbe(snapshot().revision):emptyProbe()
      const configured=!!c&&!unsafeModel(c.model)
      const probe=configured?(projected.checked_at&&(!profile.checked_at||projected.checked_at>=profile.checked_at)?projected:profile):emptyProbe()
      return {provider_id:r.provider_id,region:r.region,revision:r.revision,model:configured?c.model:null,configured,active:isActive&&configured,requires_key:r.usable!==1,...probe}
    })
  }
  function next(){db.exec('UPDATE ai_profiles_state SET clock=clock+1 WHERE id=1');const v=meta().clock;if(!Number.isSafeInteger(v)||v<1)throw Error('profile_revision_overflow');return v}
  function updateProfile(chosen,model,key,old,force=false){
    const prior=config(old)
    if(!force&&prior&&prior.model===model&&prior.key===key)return old
    const enc=encrypt({key,model,provider_id:chosen.provider_id,region:chosen.region},aadV2(chosen));const revision=next()
    db.prepare('INSERT OR REPLACE INTO ai_profiles VALUES(?,?,?,1,?,?,?)').run(chosen.provider_id,chosen.region,revision,enc.nonce,enc.tag,enc.payload)
    db.prepare('DELETE FROM ai_profile_probe WHERE provider_id=? AND region=?').run(chosen.provider_id,chosen.region)
    return row(chosen.provider_id,chosen.region)
  }
  function project(r,previous,pre=mirror()){
    const cfg=config(r);if(!cfg||unsafeModel(cfg.model))throw Error('profile_unconfigured')
    const oldActive=pre.active
    // Before switching, persist any receipt written by a compatible old binary.
    if(oldActive&&row(oldActive.provider_id,oldActive.region)?.revision===oldActive.revision){const p=activeProbe(snapshot().revision);if(p.checked_at)writeProbe(oldActive,p)}
    if(pre.kind==='v2'&&!pre.conflict&&oldActive?.revision===r.revision&&oldActive.provider_id===r.provider_id&&oldActive.region===r.region)return
    db.exec('DELETE FROM ai_settings')
    db.prepare('INSERT OR REPLACE INTO ai_settings_v2(id,provider_id,region,nonce,tag,payload) VALUES(1,?,?,?,?,?)').run(r.provider_id,r.region,r.nonce,r.tag,r.payload)
    if(!previous.valid||previous.url!==cfg.chosen.url||pre.conflict)db.exec('UPDATE apps SET use_ai=0')
    setMeta('v2',r);mirrorProbe(snapshot().revision,probeFor(r))
  }
  function save({chosen,model,key,activate=false,recover=false},previous){
    if(!editable)return false
    const pre=mirror(),old=row(chosen.provider_id,chosen.region)
    if(pre.conflict&&!recover||recover&&!keyOK(key))return false
    const oldCfg=config(old),chosenKey=key===undefined?oldCfg?.key:key.trim()
    if(!keyOK(chosenKey)||!modelOK(model)||model.includes(chosenKey)||unsafeModel(model)||modelContainsKey(chosenKey)||previous.ai?.info?.model?.includes(chosenKey))return false
    if(pre.conflict){
      const m=meta();if(m?.kind==='v2'&&(m.provider_id!==chosen.provider_id||m.region!==chosen.region)){
        // A rollback-era writer might have replaced/removed this former active
        // credential. Never silently re-enable the previously stored value.
        db.prepare('UPDATE ai_profiles SET usable=0 WHERE provider_id=? AND region=?').run(m.provider_id,m.region)
      }
      // Explicit fresh-key recovery never reuses a cached stale secret, even if identical.
      db.prepare('UPDATE ai_profiles SET usable=0 WHERE provider_id=? AND region=?').run(chosen.provider_id,chosen.region)
    }
    const r=updateProfile(chosen,model.trim(),chosenKey,pre.conflict?row(chosen.provider_id,chosen.region):old,key!==undefined)
    const wasActive=pre.active&&pre.active.provider_id===r.provider_id&&pre.active.region===r.region
    if(activate||recover||wasActive)project(r,previous,pre)
    return true
  }
  function activate(chosen,previous){const r=row(chosen.provider_id,chosen.region),c=config(r);if(!editable||mirror().conflict||!c||unsafeModel(c.model))return false;project(r,previous);return true}
  function remove(chosen){
    if(!editable||mirror().conflict)return false
    const r=row(chosen.provider_id,chosen.region),active=mirror().active
    if(!r)return false
    next();db.prepare('DELETE FROM ai_profile_probe WHERE provider_id=? AND region=?').run(r.provider_id,r.region);db.prepare('DELETE FROM ai_profiles WHERE provider_id=? AND region=?').run(r.provider_id,r.region)
    if(active&&active.provider_id===r.provider_id&&active.region===r.region){db.exec('DELETE FROM ai_settings_v2; DELETE FROM ai_settings; UPDATE apps SET use_ai=0');setMeta('none');clearActiveProbe()}
    return true
  }
  function removeActive(){
    const m=mirror();if(m.conflict)return false
    if(m.active)return remove(preset(m.active.provider_id,m.active.region))
    if(m.kind==='legacy'){db.exec('DELETE FROM ai_settings; DELETE FROM ai_settings_v2; UPDATE apps SET use_ai=0');setMeta('none');clearActiveProbe()}
    return true
  }
  function setLegacy(){setMeta('legacy');clearActiveProbe()}
  function target(chosen){const r=row(chosen.provider_id,chosen.region),c=config(r);return r&&c&&!unsafeModel(c.model)?{row:r,ai:makeAI(c)}:null}
  function saveTest(r,p){
    const current=row(r.provider_id,r.region),m=mirror();const c=config(current);if(m.conflict||!current||!c||unsafeModel(c.model)||current.revision!==r.revision)return false
    writeProbe(current,p)
    if(m.active&&m.active.provider_id===r.provider_id&&m.active.region===r.region&&m.active.revision===r.revision)mirrorProbe(snapshot().revision,p)
    return true
  }
  return {mirror,list,matchCredential,save,activate,remove,removeActive,setLegacy,target,saveTest,probeFor,activeProbe,modelContainsKey,expected:(chosen,revision)=>(row(chosen.provider_id,chosen.region)?.revision??0)===revision}
}
