import { clean } from './maintenance.mjs'
import { devices } from './devices.mjs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import {sessions} from './sessions.mjs'
import {notifications,routes} from './notifications.mjs'
import { openStore } from './store.mjs'
import { channels } from './channels.mjs'
import { parseHook, VoiceInputError } from './speech.mjs'
import { applyRuleSet, validateRuleSet, RuleInputError } from './rules.mjs'
import { sensitive } from './assistant.mjs'
import {parseRuleDraftRequest} from './rule-draft.mjs'
import {legacyPath,validWebhookToken,legacyAuthorized,legacyOpenMarket} from './legacy-openmarket.mjs'
import {verifyPassword} from './identity.mjs'
import {preset} from './providers.mjs'
import {briefConsent} from './brief-consent.mjs'
import {InvalidVoice} from './voice-catalog.mjs'
import {runtimeVersion} from './version.mjs'

const files = new Map(
  [
    ['/', 'index.html', 'text/html'],
    // V1 bookmark opens the new public login shell; it grants no session.
    ['/admin', 'index.html', 'text/html'],
    ['/devices.js', 'devices.js', 'text/javascript'],
    ['/workspace.js', 'workspace.js', 'text/javascript'],
    ['/models.js', 'models.js', 'text/javascript'],
    ['/rules.js', 'rules.js', 'text/javascript'],
    ['/usage.js', 'usage.js', 'text/javascript'],
    ['/app.js', 'app.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
  ].map(([url, file, type]) => [
    url,
    [type, readFileSync(new URL('./public/' + file, import.meta.url))],
  ]),
)
function validApp(b) {
  return (
    b &&
    (!b.id || typeof b.id === 'string') &&
    typeof b.name === 'string' &&
    b.name.trim() &&
    b.name.length <= 40 &&
    typeof b.prefix === 'string' &&
    b.prefix.length <= 100 &&
    (b.slot===undefined||[1, 2, 3].includes(b.slot)) &&
    typeof b.translate === 'boolean' &&
    typeof b.enabled === 'boolean' &&
    (b.rule_set_id === undefined || b.rule_set_id === null || (typeof b.rule_set_id==='string' && b.rule_set_id.length<=64)) &&
    ['webhook', 'mcp'].includes(b.kind ?? 'webhook') &&
    ['muted', 'mail_hint'].every(
      (k) => b[k] === undefined || typeof b[k] === 'boolean',
    ) &&
    (b.use_ai === undefined || typeof b.use_ai === 'boolean') &&
    (b.instruction === undefined ||
      (typeof b.instruction === 'string' && b.instruction.length <= 300))
  )
}

// New product: no new NULL/legacy translation app. Existing NULL rows are
// preserved until an explicit dedicated migration, never silently reinterpreted.
function normalizeAppRule(store,b){
  const saved=b.id?store.apps().find(x=>x.id===b.id):null
  if(b.slot===undefined)b.slot=saved?.slot??store.catalog.read().default_slot
  b.mail_hint=saved?!!saved.mail_hint:false // hidden retired field: preserve existing, reject new silently
  if(!saved){b.rule_set_id=b.rule_set_id??'';b.translate=false;return}
  if(b.rule_set_id===undefined)b.rule_set_id=saved.rule_set_id
  if(b.rule_set_id===null){
    if(saved.rule_set_id===null)b.translate=!!saved.translate
    else{b.rule_set_id='';b.translate=false}
  }else if(!saved.translate)b.translate=false
}

export function service({
  origin,
  email,google,request,
  password,
  apiToken,
  webhookToken,
  openMarketAppId,
  path,
  ai,
  publicCapabilities,
  retention = 0,
}) {
  const base = new URL(origin)
  if (
    base.origin !== origin ||
    (base.protocol !== 'https:' &&
      !['localhost', '127.0.0.1'].includes(base.hostname))
  )
    throw Error('请设置 HTTPS 站点地址，本地调试可使用 http://127.0.0.1:端口')
  if (
    ![password, apiToken].every(
      (x) => typeof x === 'string' && x.trim().length >= 16,
    ) ||
    password === apiToken
  )
    throw Error('请分别设置 WEB_PASSWORD 与 API_TOKEN，至少 16 位且不能相同')
  const hookToken=webhookToken||''
  const linkedApp=openMarketAppId||''
  if(hookToken&&(!validWebhookToken(hookToken)||verifyPassword(hookToken,password)||verifyPassword(hookToken,apiToken)))
    throw Error('WEBHOOK_TOKEN 必须独立且为16至128位URL安全字符')
  if(linkedApp&&(typeof linkedApp!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkedApp)))
    throw Error('OPENMARKET_APP_ID 必须是现有Webhook连接ID')
  const store = openStore(path,{openMarketAppId:linkedApp})
  try{
    if(linkedApp&&!store.db.prepare("SELECT 1 FROM apps WHERE id=? AND kind='webhook'").get(linkedApp))
      throw Error('OPENMARKET_APP_ID 未匹配当前数据卷的Webhook连接')
    if(hookToken&&store.db.prepare('SELECT 1 FROM apps WHERE secret=?').get(hookToken))
      throw Error('WEBHOOK_TOKEN 不能与Webhook连接密钥相同')
  }catch(error){store.db.close();throw error}
  const integrations = channels(store, { ai, publicCapabilities })
  const paired = devices(store.db)
  if (retention !== 0) clean(store.db, retention)
  const cleanup = retention
    ? setInterval(() => {
        try {
          clean(store.db, retention)
        } catch {
          console.error('retention_failed')
        }
      }, 86400000).unref()
    : null
  const briefs=briefConsent({db:store.db,recent:()=>store.recent(true),binding:integrations.briefBinding,candidates:integrations.briefCandidates,credentialMatch:value=>integrations.ai.containsCredential(value),sensitive})
  const accounts=sessions(store.db,{origin,email,password,google,request,passwordConflict:value=>
    verifyPassword(value,apiToken)||verifyPassword(value,hookToken)||
    !!paired.lookup(value)||!!store.db.prepare('SELECT 1 FROM apps WHERE secret=?').get(value)||integrations.ai.containsCredential(value)
  },sid=>{paired.cancel(sid);briefs.cancel(sid)})
  const limits = new Map()
  function limited(key, max) {
    const now = Date.now()
    for (const [k, v] of limits) if (now >= v.until) limits.delete(k)
    if (!limits.has(key)) limits.set(key, { until: now + 60000, count: 0 })
    return ++limits.get(key).count > max
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
    function send(code, data, type = 'application/json', extraHeaders = {}) {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', ...extraHeaders })
      res.end(
        data === null
          ? undefined
          : type === 'application/json'
            ? JSON.stringify(data)
            : data,
      )
    }
    const fail = (code, error) => send(code, { error })
    try {
      if (req.headers.host !== base.host || !req.url.startsWith('/'))
        return fail(400, 'invalid_host')
      const url = new URL(req.url, origin)
      if (url.origin !== origin) return fail(400, 'invalid_origin')
      const p = url.pathname
      const post = req.method === 'POST'
      const ip = req.socket.remoteAddress
      // Public ingress guard before reading unauthenticated bodies.
      // Behind a reverse proxy this is a conservative transport-wide ceiling,
      // with per-app authorization/60-minute-window enforcement still downstream.
      if(post&&p==='/mcp'&&limited('mcp-ingress:'+ip,120))return fail(429,'rate_limited')
      if(p==='/api/inbound/resend')return fail(404,'not_found')
      const legacy=legacyPath(p)
      if(legacy){
        if(limited('legacy-om:'+ip,60))return fail(429,'rate_limited')
        if(!legacyAuthorized(p,hookToken))return fail(401,'unauthorized')
        if(!post)return fail(405,'method_not_allowed')
        if(Number(req.headers['content-length']||0)>8192)return fail(413,'payload_too_large')
      }
      if (!post && req.method !== 'GET') return fail(405, 'method')
      if (!post && p === '/healthz') {
        store.db
          .prepare('SELECT seq FROM messages ORDER BY seq DESC LIMIT 1')
          .get()
        return send(200, { ok: true })
      }
      if (!post && files.has(p)) {
        const [type, file] = files.get(p)
        return send(200, file, type)
      }
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > (p==='/web/rules-preview'?12288:8192))
          return fail(413, 'payload_too_large')
        chunks.push(chunk)
      }
      const body = Buffer.concat(chunks)
      const raw = body.toString()
      if(legacy){
        let input
        try{input=new TextDecoder('utf-8',{fatal:true}).decode(body)}catch{return fail(400,'invalid_utf8')}
        const result=await legacyOpenMarket({db:store.db,openMarketAppId:linkedApp,raw:input,type:String(req.headers['content-type']||''),credentialMatch:value=>integrations.ai.containsCredential(value)})
        return send(result.status,result.data)
      }
      if (p === '/mcp' || p.startsWith('/h/'))
        return await integrations.accept({
          p,
          post,
          headers: req.headers,
          raw,
          body,
          origin,
          send,
          fail,
          limited,
        })
      const sid=accounts.sid(req)
      if(!post&&p==='/web/auth-info')return send(200,accounts.info)
      if(!post&&['/auth/google','/auth/google/callback'].includes(p)){
        if(limited('google:'+ip,24))return fail(429,'rate_limited')
        return await accounts.googleRoute(req,res,url,sid)
      }
      if(post&&p==='/device/claim'){
        if(limited('claim:'+ip,60))return fail(429,'rate_limited')
        let payload
        try{payload=JSON.parse(raw)}catch{return fail(400,'invalid_json')}
        const grant=paired.claim(payload?.ticket,payload?.name,accounts.valid)
        return grant?send(200,grant):fail(410,'expired')
      }
      if(post&&p==='/device/disconnect'){
        const key=/^Bearer (nv_device_[\w-]{32})$/i.exec(req.headers.authorization||'')?.[1]
        const device=key&&paired.lookup(key)
        if(!device)return fail(401,'unauthorized')
        paired.revoke(device.id)
        return send(200,{ok:true})
      }
      if(p==='/device/voice-catalog'){
        const key=/^Bearer (nv_device_[\w-]{32})$/i.exec(req.headers.authorization||'')?.[1]
        const device=key&&paired.lookup(key)
        if(!device)return fail(401,'unauthorized')
        if(!post)return send(200,store.catalog.read())
        if(limited('voice-device:'+device.id,60))return fail(429,'rate_limited')
        let payload
        try{payload=JSON.parse(raw)}catch{return fail(400,'invalid_json')}
        const result=store.catalog.announce(device.id,payload)
        return result?send(200,result):fail(400,'invalid_voice_catalog')
      }
      if (routes.has(p)) {
        const response=notifications({db:store.db,apiToken,paired,openMarketAppId:linkedApp,catalog:store.catalog,limited,credentialMatch:value=>integrations.ai.containsCredential(value)},url,req.method,req.headers,raw,ip)
        return send(response.status,await response.json())
      }
      if (!p.startsWith('/web/')) return fail(404, 'not_found')
      if (
        post &&
        (req.headers.origin !== origin ||
          !req.headers['content-type']?.startsWith('application/json'))
      )
        return fail(403, 'origin')
      let b
      try {
        b = JSON.parse(raw || '{}')
      } catch {
        return fail(400, 'invalid_json')
      }
      if(post&&p==='/web/login'){
        if(limited('login:'+ip,12))return fail(429,'rate_limited')
        const cookie=accounts.login(b,sid)
        if(!cookie)return fail(401,'invalid_login')
        res.setHeader('Set-Cookie',cookie)
        return send(200,{ok:true})
      }
      if(!accounts.valid(sid))return fail(401,'login_required')
      if(post&&p==='/web/connect'){
        if(limited('connect:'+sid,15))return fail(429,'rate_limited')
        return send(200,paired.issue(sid,origin))
      }
      if (!post && p === '/web/state')
        return send(200, {
          ...integrations.state(),
          runtimeVersion,
          email:accounts.email,
          retention,
          messages: store.recent(),
          devices: paired.list(),
        })
      if(post&&p==='/web/voice-catalog'){
        if(limited('voice-catalog:'+sid,30))return fail(429,'rate_limited')
        if(integrations.ai.containsCredential(b))return fail(422,'private_content')
        const result=store.catalog.update(b)
        return result.error?fail(result.error==='voice_catalog_conflict'?409:400,result.error):send(200,result.catalog)
      }
      if (post && p === '/web/rules') {
        if(limited('rules:'+sid,30))return fail(429,'rate_limited')
        const result=integrations.rules.save(b)
        return result.conflict?fail(409,'rule_version_conflict'):send(200,result.set)
      }
      if (post && p === '/web/rules-preview') {
        if(limited('rules-preview:'+sid,60))return fail(429,'rate_limited')
        if(!b||Object.keys(b).some(k=>!['name','enabled','rules','sample'].includes(k))||
          typeof b.sample!=='string'||!b.sample.trim()||b.sample.length>1000) return fail(400,'invalid_rule_preview')
        const set=validateRuleSet(b)
        const result=applyRuleSet(set,b.sample.trim())
        if(integrations.ai.containsCredential([b.sample,result.text,result.rule]))return send(200,{status:'private',text:'敏感通知已拒绝'})
        if(sensitive(b.sample)||sensitive(result.text||''))return send(200,{status:'private',text:'敏感通知，请查看原文'})
        return send(200,{...result,text:result.status==='matched'?result.text:b.sample.trim()})
      }
      if(post&&p==='/web/rules-generate'){
        if(limited('rules-generate:'+sid,5))return fail(429,'rate_limited')
        const parsed=parseRuleDraftRequest(b)
        if(parsed.error)return fail(400,parsed.error)
        const generated=await integrations.generateRule(parsed)
        if(!accounts.valid(sid))return fail(401,'login_required')
        if(generated.error)return fail(generated.error==='rule_model_changed'?409:generated.error==='rule_model_busy'?429:400,generated.error)
        return send(200,generated)
      }
      if (post && p === '/web/model') {
        if (!integrations.saveModel(b)) return fail(400, 'invalid_model')
        return send(200, { ok: true })
      }
      if (post && p === '/web/model-test') {
        if(!b||typeof b!=='object'||Array.isArray(b))return fail(400,'invalid_model_test')
        const keys=Object.keys(b);let target=null,expected=null
        if(keys.length){if(keys.length!==3||!Object.hasOwn(b,'provider_id')||!Object.hasOwn(b,'region')||!Object.hasOwn(b,'expected_revision')||!(target=preset(b.provider_id,b.region))||!Number.isSafeInteger(b.expected_revision)||b.expected_revision<1)return fail(400,'invalid_model_test');expected=b.expected_revision}
        if(limited('model-test:'+sid,5))return fail(429,'rate_limited')
        const result=await integrations.testModel(target,expected)
        if(!accounts.valid(sid))return fail(401,'login_required')
        if(result?.error==='model_profile_changed')return fail(409,result.error)
        return result?send(200,result):fail(400,'model_not_configured_or_busy')
      }
      if(post&&p==='/web/brief'){
        if(!b||typeof b!=='object'||Array.isArray(b))return fail(400,'brief_invalid_scope')
        const exact=(keys)=>Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k))
        // Automatic local previews must never consume the paid-model allowance.
        // Each mode stays independently bounded per authenticated owner session.
        const bucket=b.mode==='preview'?'preview':b.mode==='analyze'?'analyze':b.mode==='local'||exact(['question'])?'local':'invalid'
        if(limited('brief:'+bucket+':'+sid,bucket==='preview'?30:10))return fail(429,'rate_limited')
        if(b.mode==='preview'&&exact(['mode','source_ids','question','from','to'])){
          const r=briefs.preview(sid,b.source_ids,b.question,b.from,b.to);return r.error?fail(400,r.error):send(200,r)
        }
        // An old cached page has no explicit consent ticket. It remains usable
        // only as a local summary; neither source use_ai nor its question can
        // authorize a model request through this legacy wire format.
        if((b.mode==='local'&&(exact(['mode','from','to'])||exact(['mode','source_ids','from','to'])))||(exact(['question'])&&typeof b.question==='string'&&b.question.length<=300)){
          const local=briefs.local(b.source_ids,b.from,b.to);if(local.error)return fail(400,local.error)
          const {result}=await integrations.brief(local.rows,'','local');if(!accounts.valid(sid))return fail(401,'login_required');return send(200,local.total===null?result:{...result,total:local.total,range:local.range})
        }
        if(b.mode==='analyze'&&exact(['mode','ticket'])&&typeof b.ticket==='string'&&/^[\w-]{32}$/.test(b.ticket)){
          let plan,pending
          // A cross-process source/profile writer cannot change the scope between
          // last validation and initiating the bound provider request. Do not
          // hold SQLite write lock while waiting for the external response.
          store.db.exec('BEGIN IMMEDIATE')
          try{
            plan=briefs.consume(sid,b.ticket)
            if(plan.error){store.db.exec('ROLLBACK');return fail(409,plan.error)}
            pending=integrations.brief(plan.rows,plan.question,'manual',plan.input);store.db.exec('COMMIT')
          }catch(error){store.db.exec('ROLLBACK');pending?.catch(()=>{});throw error}
          const {result,authorized}=await pending
          if(!accounts.valid(sid))return fail(401,'login_required')
          if(!plan.stillValid()||!authorized())return fail(409,'brief_scope_changed')
          return send(200,result)
        }
        return fail(400,'brief_invalid_scope')
      }
      if (post && p === '/web/mail') return fail(404,'not_found')
      if (post && p === '/web/revoke' && typeof b?.id === 'string') {
        return paired.revoke(b.id)
          ? send(200, { ok: true })
          : fail(404, 'unknown_device')
      }
      if(post&&p==='/web/password-change'){
        if(limited('password-change-ip:'+ip,5)||limited('password-change-session:'+sid,5))return fail(429,'rate_limited')
        const changed=accounts.changePassword(b,sid)
        if(changed.error)return fail(changed.error==='login_required'?401:400,changed.error)
        res.setHeader('Set-Cookie',changed.cookie)
        return send(200,{ok:true,relogin:true})
      }
      if (post && p === '/web/logout') {
        res.setHeader('Set-Cookie',accounts.logout(sid))
        return send(200, { ok: true })
      }
      if (post && p === '/web/rotate' && typeof b?.id === 'string') {
        if(!store.apps().some(a=>a.id===b.id&&['webhook','mcp'].includes(a.kind)))return fail(404,'not_found')
        const app = store.rotate(b.id)
        if (app) return send(200, integrations.describe(app))
      }
      if (post && ['/web/apps','/web/preview'].includes(p) && b?.kind==='email')return fail(400,'unsupported_connection_kind')
      if (post && p === '/web/apps' && validApp(b)) {
        normalizeAppRule(store,b)
        if(!integrations.rules.exists(b.rule_set_id))return fail(400,'unknown_rule_set')
        if (b.use_ai && !integrations.ai.info)
          return fail(400, 'ai_unconfigured')
        if (
          store
            .apps()
            .some(
              (a) =>
                a.id !== b.id &&
                a.kind === (b.kind || 'webhook') &&
                a.name.toLowerCase() === b.name.trim().toLowerCase(),
            )
        )
          return fail(409, 'duplicate_name')
        const app = store.save(b)
        if (app) return send(200, integrations.describe(app))
      }
      if (
        post &&
        p === '/web/preview' &&
        validApp(b) &&
        typeof b.sample === 'string'
      ) {
        normalizeAppRule(store,b)
        if(!integrations.rules.exists(b.rule_set_id))return fail(400,'unknown_rule_set')
        const input = parseHook(b.sample, 'text/plain')
        if (input) {
          const slot=store.catalog.resolve(b,input.voice)
          const remote=b.use_ai && b.remote===true && !limited('preview:' + sid,12)
          const preview=await integrations.prepare(remote?b:{...b,use_ai:false},input)
          if (preview.text.length <= 1000) return send(200, {...preview,voice_slot:slot})
        }
      }
      return fail(400, 'invalid_request')
    } catch (error) {
      if(error instanceof VoiceInputError||error instanceof InvalidVoice)return fail(400,'invalid_voice')
      if(error instanceof RuleInputError)return send(400,{error:'invalid_rule',message:error.message})
      return fail(500, 'server_error')
    }
  })
  server.on('close', () => {
    clearInterval(cleanup)
    integrations.close()
    store.db.close()
  })
  return server
}
