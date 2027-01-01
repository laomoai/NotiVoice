import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto'
import { assistant } from './assistant.mjs'
import {validateGeneratedRule} from './rule-draft.mjs'
import { availableProviders,preset,identify } from './providers.mjs'
import {profileStore} from './profiles.mjs'
const emptyProbe=()=>({test_status:'untested',checked_at:null,test_reason:null,test_http_status:null,test_elapsed_ms:null})
const exact=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k))
const modelOK=s=>typeof s==='string'&&s.trim().length>0&&s.length<=120&&!/[\x00-\x1f\x7f]/.test(s)
const keyOK=s=>typeof s==='string'&&s.trim().length>=8&&s.length<=1024&&!/[\x00-\x1f\x7f]/.test(s)
const aadV2=cfg=>Buffer.from('notivoice:model:v2\n'+cfg.provider_id+'\n'+cfg.region+'\n'+cfg.url)
export function models(db, options = {}) {
  const {storageKey,url='https://api.openai.com/v1/chat/completions'}=options
  const editable=!options.key&&typeof storageKey==='string'&&storageKey.length>=32
  const managementDisabled=options.profileManagementDisabled===true
  const secret=editable?createHash('sha256').update(storageKey).digest():null
  db.exec('CREATE TABLE IF NOT EXISTS ai_settings (id INTEGER PRIMARY KEY CHECK(id=1), nonce BLOB NOT NULL, tag BLOB NOT NULL, payload BLOB NOT NULL)')
  // Additive table: old writer uses INSERT with FOUR positional fields; do not alter its schema.
  db.exec(`CREATE TABLE IF NOT EXISTS ai_settings_v2(
    id INTEGER PRIMARY KEY CHECK(id=1),provider_id TEXT NOT NULL,region TEXT NOT NULL,
    nonce BLOB NOT NULL,tag BLOB NOT NULL,payload BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_settings_probe(
    id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('passed','failed')),checked_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_settings_probe_detail(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,checked_at TEXT NOT NULL,test_reason TEXT NOT NULL,test_http_status INTEGER,test_elapsed_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_settings_epoch(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0));
    INSERT OR IGNORE INTO ai_settings_epoch(id,revision) VALUES(1,0);`)
  // Same durable generation across old/new writers; old trigger names are unchanged.
  for(const [table,prefix] of [['ai_settings','trg_ai_settings'],['ai_settings_v2','trg_ai_settings_v2']]) {
    for(const op of ['INSERT','UPDATE','DELETE'])
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${prefix}_${op.toLowerCase()}_epoch AFTER ${op} ON ${table}
        BEGIN UPDATE ai_settings_epoch SET revision=revision+1 WHERE id=1;
        UPDATE apps SET processing_revision=processing_revision+1 WHERE use_ai=1; END;`)
  }
  const snapshot=()=>db.prepare(`SELECT e.revision, a.nonce AS old_nonce,a.tag AS old_tag,a.payload AS old_payload,
    b.provider_id,b.region,b.nonce AS v2_nonce,b.tag AS v2_tag,b.payload AS v2_payload
    FROM ai_settings_epoch e LEFT JOIN ai_settings a ON a.id=1 LEFT JOIN ai_settings_v2 b ON b.id=1 WHERE e.id=1`).get()
  function decode(nonce,tag,payload,aad){
    const decipher=createDecipheriv('aes-256-gcm',secret,nonce)
    decipher.setAAD(aad);decipher.setAuthTag(tag)
    return JSON.parse(Buffer.concat([decipher.update(payload),decipher.final()]).toString())
  }
  function encrypt(config,aad){const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',secret,nonce);cipher.setAAD(aad);const payload=Buffer.concat([cipher.update(JSON.stringify(config)),cipher.final()]);return {nonce,tag:cipher.getAuthTag(),payload}}
  function projectionCredentialMatch(value){
    if(!editable)return false
    // A rollback-era writer can leave a different encrypted projection. Even
    // while its destination is blocked, protect any decryptable exact key.
    const row=snapshot(),keys=[]
    try{if(row?.old_payload){const q=decode(row.old_nonce,row.old_tag,row.old_payload,Buffer.from(url));if(keyOK(q?.key))keys.push(q.key)}}catch{}
    try{if(row?.v2_payload){const c=preset(row.provider_id,row.region);if(c){const q=decode(row.v2_nonce,row.v2_tag,row.v2_payload,aadV2(c));if(keyOK(q?.key))keys.push(q.key)}}}catch{}
    if(!keys.length)return false
    const pending=[value];while(pending.length){const v=pending.pop();if(typeof v==='string'){if(keys.some(k=>v.includes(k)))return true}else if(v&&typeof v==='object')for(const item of Object.values(v))pending.push(item)}
    return false
  }
  const containsAdditional=value=>editable&&(profiles.matchCredential(value)||projectionCredentialMatch(value))
  const makeProfileAI=c=>assistant({...options,url:c.chosen.url,key:c.key,model:c.model,provider_id:c.chosen.provider_id,additionalCredentialMatch:containsAdditional})
  const profiles=profileStore(db,{preset,decode,aadV2,encrypt,makeAI:makeProfileAI,modelOK,keyOK,emptyProbe,snapshot,editable,extraMatch:projectionCredentialMatch})
  function inactive(){return {ai:assistant({additionalCredentialMatch:containsAdditional}),identity:identify(url),url:null,valid:false}}
  function read(row){
    if(!editable){
      const ai=assistant({...options,url})
      return {ai,identity:identify(url),url,valid:!!ai.info}
    }
    if(!row)return inactive()
    // Simultaneous old and v2 credentials after downgrade are ambiguous: fail closed.
    if(row.old_payload&&row.v2_payload)return inactive()
    try{
      let config,chosen
      if(row.v2_payload){
        chosen=preset(row.provider_id,row.region)
        if(!chosen)return inactive()
        config=decode(row.v2_nonce,row.v2_tag,row.v2_payload,aadV2(chosen))
        if(!exact(config,['key','model','provider_id','region'])||config.provider_id!==chosen.provider_id||config.region!==chosen.region)return inactive()
      }else if(row.old_payload){
        chosen={...identify(url),url}
        config=decode(row.old_nonce,row.old_tag,row.old_payload,Buffer.from(url))
        if(!exact(config,['key','model']))return inactive()
      }else return inactive()
      if(!keyOK(config.key)||!modelOK(config.model)||config.model.includes(config.key)||containsAdditional(config.model))return inactive()
      const ai=assistant({...options,url:chosen.url,key:config.key,model:config.model,provider_id:row.v2_payload?chosen.provider_id:undefined,additionalCredentialMatch:containsAdditional})
      return {ai,identity:{provider_id:chosen.provider_id,region:chosen.region},url:chosen.url,valid:!!ai.info}
    }catch{return inactive()}
  }
  let selected=snapshot(),conflict=profiles.mirror(selected).conflict,current=conflict?inactive():read(selected),operatorProbe=emptyProbe()
  function refresh(){
    if(!editable)return current
    const latest=snapshot()
    if(!latest||!Number.isSafeInteger(latest.revision)||latest.revision<0)return inactive()
    const changed=profiles.mirror(latest).conflict
    if(latest.revision!==selected?.revision||changed!==conflict){selected=latest;conflict=changed;current=conflict?inactive():read(latest)}
    return current
  }
  function status(){
    const c=refresh()
    const saved=editable&&c.valid?db.prepare('SELECT status AS test_status,checked_at FROM ai_settings_probe WHERE id=1 AND revision=?').get(selected.revision):null
    const detail=saved?db.prepare('SELECT test_reason,test_http_status,test_elapsed_ms FROM ai_settings_probe_detail WHERE id=1 AND revision=? AND checked_at=?').get(selected.revision,saved.checked_at):null
    const probe=editable?(saved?{...emptyProbe(),...saved,...detail}:emptyProbe()):(c.valid?operatorProbe:emptyProbe())
    const m=profiles.mirror(),a=m.active
    return {editable:editable&&!managementDisabled,profile_management_disabled:managementDisabled,host:c.ai.info?.host||new URL(url).hostname,provider_id:c.identity.provider_id,region:c.identity.region,configured:c.valid,...probe,providers:availableProviders(),profiles:profiles.list(),active_profile:a&&c.valid?{provider_id:a.provider_id,region:a.region}:null,profile_conflict:m.conflict}
  }
  let probing=false,drafting=false
  return {
    get ai(){return refresh().ai},
    get settings(){return status()},
    save(body){
      if(!editable||managementDisabled)return false
      const oldPreset=exact(body,['provider_id','region','model','key']),oldLegacy=exact(body,['key','model'])
      const oldRemove=exact(body,['remove'])&&body.remove===true
      const save=body?.action==='save'&&(exact(body,['action','provider_id','region','model','expected_revision'])||exact(body,['action','provider_id','region','model','key','expected_revision']))
      const activate=body?.action==='activate'&&exact(body,['action','provider_id','region','expected_revision'])
      const remove=body?.action==='remove'&&exact(body,['action','provider_id','region','expected_revision'])
      const recover=body?.action==='recover'&&exact(body,['action','provider_id','region','model','key','expected_revision'])
      if(!(oldPreset||oldLegacy||oldRemove||save||activate||remove||recover))return false
      const chosen=(oldPreset||save||activate||remove||recover)?preset(body.provider_id,body.region):null
      if((oldPreset||save||activate||remove||recover)&&!chosen)return false
      if((oldPreset||oldLegacy||save||recover)&&(!modelOK(body.model)||(Object.hasOwn(body,'key')&&!keyOK(body.key))||((oldPreset||oldLegacy||recover)&&!keyOK(body.key))))return false
      if((save||activate||remove||recover)&&(!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0))return false
      const previous=refresh(),revision=selected.revision
      if(oldLegacy&&selected?.v2_payload)return false
      db.exec('BEGIN IMMEDIATE')
      try{
        if(snapshot()?.revision!==revision){db.exec('ROLLBACK');refresh();return false}
        if((save||activate||remove||recover)&&!profiles.expected(chosen,body.expected_revision)){db.exec('ROLLBACK');return false}
        let ok=false
        if(oldRemove)ok=profiles.removeActive()
        else if(remove)ok=profiles.remove(chosen)
        else if(activate)ok=profiles.activate(chosen,previous)
        else if(oldPreset||save||recover)ok=profiles.save({chosen,model:body.model,key:body.key,activate:oldPreset,recover:recover||(oldPreset&&profiles.mirror().conflict)},previous)
        else if(oldLegacy&&!profiles.mirror().conflict){
          const key=body.key.trim(),model=body.model.trim();if(model.includes(key)||containsAdditional(model)||profiles.modelContainsKey(key)||previous.ai?.info?.model?.includes(key)){db.exec('ROLLBACK');return false}
          const enc=encrypt({key,model},Buffer.from(url));db.prepare('INSERT OR REPLACE INTO ai_settings VALUES(1,?,?,?)').run(enc.nonce,enc.tag,enc.payload);profiles.setLegacy();ok=true
        }
        if(!ok){db.exec('ROLLBACK');return false}
        db.exec('COMMIT');refresh();return true
      }catch(error){db.exec('ROLLBACK');throw error}
    },
    briefBinding(){
      const c=refresh(),m=profiles.mirror();if(!c.valid||m.conflict)return null
      return {provider_id:c.identity.provider_id,region:c.identity.region,model:c.ai.info.model,host:c.ai.info.host,epoch:selected?.revision??0,profile_revision:m.active?.revision??null}
    },
    briefCandidates(rows){return refresh().ai.briefCandidates(rows,true)},
    async brief(rows,question,usedSources,mode='legacy',input=null){
      const before=refresh(),revision=selected?.revision
      const result=await before.ai.brief(rows,question,usedSources,mode,input)
      const after=refresh()
      if((before.ai!==after.ai&&(before.valid||after.valid))||(editable&&snapshot()?.revision!==revision))return {engine:'local',text:'AI 配置已变化，请重新生成简报。'}
      return result
    },
    async generateRule({host,model,input}){
      const before=refresh()
      if(!before.valid)return {error:'rule_model_unconfigured'}
      if(before.ai.info.host!==host||before.ai.info.model!==model)return {error:'rule_model_changed'}
      if(drafting)return {error:'rule_model_busy'}
      drafting=true
      const revision=selected?.revision
      try{
        const validated=await before.ai.draftRule(input,validateGeneratedRule)
        const after=refresh()
        if(!after.valid||after.ai!==before.ai||(editable&&snapshot()?.revision!==revision))return {error:'rule_model_changed'}
        return validated||{error:'rule_generation_failed'}
      }finally{drafting=false}
    },
    async test(chosen=null,expected=null){
      if(probing||managementDisabled)return null
      if(chosen&&(!Number.isSafeInteger(expected)||expected<1))return null
      const before=refresh(),revision=selected?.revision,m=profiles.mirror()
      if(m.conflict||(!chosen&&!before.valid))return null
      let target=null,pending
      probing=true
      try{
        if(editable){
          // Hold the write lock only while binding and starting the request.
          // The captured immutable profile/AI closure never fetches a newer Key.
          // Do not hold the transaction during provider network latency.
          db.exec('BEGIN IMMEDIATE')
          try{
            const now=profiles.mirror()
            if(now.conflict||(!chosen&&snapshot()?.revision!==revision)){db.exec('ROLLBACK');return null}
            if(chosen&&!profiles.expected(chosen,expected)){db.exec('ROLLBACK');return {error:'model_profile_changed'}}
            target=chosen?profiles.target(chosen):(now.active?profiles.target(preset(now.active.provider_id,now.active.region)):null)
            if((chosen&&(!target||target.row.revision!==expected))||(!chosen&&now.active&&!target)){db.exec('ROLLBACK');return null}
            pending=(target?.ai||before.ai).probe();db.exec('COMMIT')
          }catch(error){db.exec('ROLLBACK');throw error}
        }else{
          if(chosen)return null
          pending=before.ai.probe()
        }
        const detail=await pending,checked_at=new Date().toISOString(),ok=detail.ok
        const fields={test_reason:detail.reason,test_http_status:detail.http_status,test_elapsed_ms:detail.elapsed_ms}
        const result={configured:true,test_status:ok?'passed':'failed',checked_at,...fields}
        if(editable){
          db.exec('BEGIN IMMEDIATE')
          try{
            if(profiles.mirror().conflict||(!chosen&&snapshot()?.revision!==revision)){db.exec('ROLLBACK');refresh();return chosen?{error:'model_profile_changed'}:{configured:refresh().valid,...emptyProbe()}}
            if(target){if(!profiles.saveTest(target.row,result)){db.exec('ROLLBACK');return chosen?{error:'model_profile_changed'}:{configured:false,...emptyProbe()}}}
            else {
              db.prepare('INSERT OR REPLACE INTO ai_settings_probe VALUES(1,?,?,?)').run(revision,ok?'passed':'failed',checked_at)
              db.prepare('INSERT OR REPLACE INTO ai_settings_probe_detail VALUES(1,?,?,?,?,?)').run(revision,checked_at,fields.test_reason,fields.test_http_status,fields.test_elapsed_ms)
            }
            db.exec('COMMIT')
          }catch(error){db.exec('ROLLBACK');throw error}
        }else operatorProbe={test_status:ok?'passed':'failed',checked_at,...fields}
        return {...result,...(chosen?{provider_id:chosen.provider_id,region:chosen.region}:{})}
      }finally{probing=false}
    },
  }
}
