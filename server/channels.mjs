import { models } from './model-settings.mjs'
import { inbound } from './inbound.mjs'
import { mcp } from './mcp.mjs'
import { parseHook, VoiceInputError } from './speech.mjs'
import { ruleLibrary } from './rules.mjs'
import {DeliveryConflict} from './delivery.mjs'
import {DeliveryConfigChanged} from './store.mjs'
import {InvalidVoice} from './voice-catalog.mjs'

export function channels(store, options) {
  const provider = models(store.db, options.ai)
  const rules = ruleLibrary(store.db)
  const prepare = async(app,input,resolved=rules.resolve(app)) => {
    const owner=provider.ai
    const prepared=await owner.prepare(app,input,rules.apply(resolved,input.text))
    const latest=provider.ai
    if(owner===latest)return prepared
    return prepared.engine==='ai'?latest.safeOriginal(app,input):latest.sanitizePrepared(app,input,prepared)
  }
  const configKey = app => JSON.stringify([app.id,app.kind,app.prefix,app.translate,app.use_ai,app.instruction,app.rule_set_id,app.processing_revision])
  const processing = new Map()
  async function deliver(app, input) {
    if(provider.ai.containsCredential([input.text,input.externalId,app.name]))return {ok:false,error:'private_content'}
    if(input.voice!==undefined&&!store.catalog.known(input.voice))return {ok:false,error:'invalid_voice'}
    let duplicate
    try{duplicate=store.duplicate(app,input.externalId)}catch(error){if(error instanceof DeliveryConflict)return {ok:false,error:'dedupe_conflict'};throw error}
    if (duplicate) return { ok: true, duplicate: true, ...duplicate }
    const fingerprint = input.externalId && app.id + '/' + input.externalId
    if (fingerprint && processing.has(fingerprint)) {
      const result = await processing.get(fingerprint)
      return { ...result, duplicate: true }
    }
    try{store.catalog.resolve(app,input.voice)}catch(e){if(e instanceof InvalidVoice)return {ok:false,error:'invalid_voice'};throw e}
    const run = async () => {
      const before=store.find(app.secret)
      if(!before?.enabled)return {ok:false,error:'paused'}
      const applied=rules.resolve(app), beforeKey=configKey(before), ruleSignature=rules.resolve(before).signature
      if(applied.signature!==ruleSignature || app.use_ai!==before.use_ai || app.processing_revision!==before.processing_revision)return {ok:false,error:'paused'}
      const first=await prepare(app,input,applied)
      const currentAI=provider.ai,prepared=currentAI.sanitizePrepared(before,input,first)
      if(prepared.reject)return {ok:false,error:'private_content'}
      const {text,engine}=prepared
      const guard=()=>{
        const current=store.find(app.secret)
        const latestAI=provider.ai
        return current?.enabled && configKey(current)===beforeKey && rules.resolve(current).signature===ruleSignature &&
          (latestAI===currentAI||(!latestAI.info&&!currentAI.info))&&!latestAI.containsCredential([current.name,input.text,input.externalId,text,prepared.rule])?current:null
      }
      const current=guard()
      if(!current)return {ok:false,error:'paused'}
      if (text.length > 1000) return { ok: false, error: 'too_long' }
      const ruleInfo=prepared.rule || (['invalid','conflict','protected'].includes(prepared.rule_status)?{status:prepared.rule_status}:null)
      try{return store.receive(current,input,text,engine,ruleInfo,guard)}catch(error){if(error instanceof DeliveryConflict)return {ok:false,error:'dedupe_conflict'};if(error instanceof DeliveryConfigChanged)return {ok:false,error:'paused'};if(error instanceof InvalidVoice)return {ok:false,error:'invalid_voice'};throw error}
    }
    const promise = run()
    if (fingerprint) processing.set(fingerprint, promise)
    try {
      return await promise
    } finally {
      if (fingerprint) processing.delete(fingerprint)
    }
  }
  // Email retired. Preserve additive historical table only; never supply a provider
  // configuration, run a mail worker, expose a receipt or read the old queue.
  inbound(store,deliver,{})
  const publicMcp=options.publicCapabilities?.mcp===true
  const mcpVerified=publicMcp&&options.publicCapabilities?.mcpVerified===true
  const describe=app=>['webhook','mcp'].includes(app.kind)?app:null
  return {
    close: () => {},
    state: () => ({
      apps: store.apps().map(describe).filter(Boolean),
      rules: rules.list(),
      voiceCatalog:store.catalog.read(),
      // Empty legacy wire fields only, for stale browser assets; no real mail projected.
      mail: [],
      domain: null,
      ai: provider.ai.info,
      modelSettings: provider.settings,
      capabilities: {
        mcp:{implemented:true,public_enabled:publicMcp,verified:mcpVerified,status:mcpVerified?'verified':publicMcp?'ready_unverified':'not_published'},
      },
    }),
    describe,
    get ai() {
      return provider.ai
    },
    saveModel: provider.save,
    testModel: provider.test,
    generateRule: provider.generateRule,
    briefBinding:provider.briefBinding,
    briefCandidates:provider.briefCandidates,
    async brief(rows,question,mode='legacy',input=null){
      let used=[]
      const result=await provider.brief(rows,question,sourceRows=>{
        used=sourceRows.map(x=>({id:x.brief_app_id,revision:x.brief_app_revision,kind:x.kind,enabled:x.enabled,use_ai:x.use_ai}))
      },mode,input)
      // Only the server route receives this internal closure. It checks the
      // actual used source revisions synchronously immediately before response.
      const authorized=()=>{
        if(!used.length)return true
        const current=store.db.prepare('SELECT id,processing_revision,kind,enabled,use_ai FROM apps WHERE id=?')
        return used.every(old=>{
          if(typeof old.id!=='string'||!Number.isSafeInteger(old.revision))return false
          const now=current.get(old.id)
          return now&&now.id===old.id&&now.processing_revision===old.revision&&now.kind===old.kind&&now.enabled===old.enabled&&now.use_ai===old.use_ai
        })
      }
      return {result,authorized}
    },
    prepare, rules,
    async accept({ p, post, headers, raw, body, origin, send, fail, limited }) {
      if (p === '/api/inbound/resend') return fail(404,'not_found')
      const rpc = p === '/mcp'
      if (!post) return fail(405, 'method')
      if (rpc && headers.origin && headers.origin !== origin)
        return fail(403, 'origin')
      const secret = rpc
        ? /^Bearer ([\w-]{32})$/i.exec(headers.authorization || '')?.[1]
        : p.slice(3)
      const app = secret && store.find(secret)
      if (!app || app.kind !== (rpc ? 'mcp' : 'webhook'))
        return fail(rpc ? 401 : 404, 'not_found')
      if (!app.enabled) return fail(403, 'paused')
      if (limited(app.id, 60)) return fail(429, 'rate_limited')
      if(provider.ai.containsCredential(raw))return fail(422,'private_content')
      if (rpc) return mcp({ raw, send, app, deliver, catalog:store.catalog, credentialMatch:value=>provider.ai.containsCredential(value) })
      let input
      try{input=parseHook(raw, headers['content-type'] || '')}catch(error){if(error instanceof VoiceInputError)return fail(400,'invalid_voice');throw error}
      if (!input) return fail(400, 'invalid_text')
      const result = await deliver(app, input)
      const {voice_slot,...response}=result
      // Preserve established exact JSON receipt for deployed senders. The actual
      // slot (including deduplicated prior slot) is exposed in a response header.
      return send(!result.ok ? (result.error==='dedupe_conflict'?409:400) : result.duplicate ? 200 : 201, response, 'application/json', result.ok?{'X-NotiVoice-Voice-Slot':String(voice_slot)}:{})
    },
  }
}
