import { identity,normalizeEmail,verifyPassword } from './identity.mjs'
import { token } from './store.mjs'
import {randomBytes,scryptSync,timingSafeEqual} from 'node:crypto'

export const OWNER_PASSWORD_SCHEMA=1
const duration=12*60*60
export function sessions(db, {origin,email,password,google,request,passwordConflict=()=>false}, onLogout){
  const secure=origin.startsWith('https://')?'; Secure':''
  const ownerTable='CREATE TABLE IF NOT EXISTS instance_owner(id INTEGER PRIMARY KEY CHECK(id=1), email TEXT NOT NULL)'
  db.exec(ownerTable)
  // Additive owner credential: the deployment WEB_PASSWORD is only bootstrap
  // until a successful owner change. Persist only salted scrypt output.
  db.exec(`CREATE TABLE IF NOT EXISTS instance_password(
    id INTEGER PRIMARY KEY CHECK(id=1),salt BLOB NOT NULL,hash BLOB NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>=1))`)
  const credential=()=>db.prepare('SELECT salt,hash,revision FROM instance_password WHERE id=1').get()
  const revision=row=>!row?0:Number.isSafeInteger(row.revision)&&row.revision>=1&&row.salt?.byteLength===16&&row.hash?.byteLength===32?row.revision:null
  const passwordDigest=(value,salt)=>scryptSync(value,Buffer.from(salt),32,{N:16384,r:8,p:1,maxmem:32*1024*1024})
  function verifyCurrent(value,row){
    if(typeof value!=='string'||value.length>1024||revision(row)===null)return false
    if(!row)return verifyPassword(value,password)
    try{return timingSafeEqual(passwordDigest(value,row.salt),Buffer.from(row.hash))}catch{return false}
  }
  const saved=db.prepare('SELECT email FROM instance_owner WHERE id=1').get()?.email
  const configured=normalizeEmail(email)
  if(email&&!configured)throw Error('OWNER_EMAIL 格式无效')
  if(saved&&configured&&saved!==configured)throw Error('OWNER_EMAIL 与此数据库的所有者不匹配。请检查数据卷与部署配置。')
  if (!!google?.clientId?.trim() !== !!google?.clientSecret?.trim())
    throw Error('Google 客户端 ID 和密钥必须同时设置')
  const setup=address=>identity({origin,email:address,password,google,request})
  let owner=saved||configured?setup(saved||configured):null
  const bind=address=>db.prepare('INSERT INTO instance_owner VALUES(1,?)').run(address)
  if(!saved&&configured)bind(configured)
  const active=new Map()
  let seenRevision=revision(credential())
  function syncRevision(){
    const row=credential(),actual=revision(row)
    // Refuse a live downgrade or corrupt/missing record after observing an owner epoch.
    const version=seenRevision===null||actual===null||(seenRevision>0&&actual<seenRevision)?null:actual
    if(version!==seenRevision){
      for(const sid of active.keys())remove(sid)
      // Rebuild the owner OAuth state as well: pending old-generation flows cannot issue a session.
      if(owner)owner=setup(owner.email)
      seenRevision=version
    }
    return {row,version}
  }
  function valid(sid){
    const {version}=syncRevision(),entry=active.get(sid)
    if(version===null||!entry||entry.version!==version||entry.until<=Date.now()){if(entry)remove(sid);return false}
    return true
  }
  const sessionCookie=value=>'nv='+value+'; HttpOnly; SameSite=Lax; Path=/; Max-Age='+(value?duration:0)+secure
  const stateCookie=value=>'nv_google='+value+'; HttpOnly; SameSite=Lax; Path=/auth/google/callback; Max-Age='+(value?300:0)+secure
  function remove(sid){
    if(sid){active.delete(sid);onLogout(sid)}
  }
  function issue(old,expected){
    const {version}=syncRevision()
    if(version===null||version!==expected)return null
    remove(old)
    for(const [key,entry] of active)if(entry.until<=Date.now()||entry.version!==version)remove(key)
    const sid=token()
    active.set(sid,{until:Date.now()+duration*1000,version})
    return sessionCookie(sid)
  }
  return {
    get email(){return owner?.email},
    get info(){return {firstRun:!owner, google:!!owner?.google}},
    sid:req=>/(?:^|; *)nv=([\w-]+)/.exec(req.headers.cookie||'')?.[1],
    valid,
    login(body,sid){
      const {row,version}=syncRevision()
      if(version===null)return null
      if(!owner){
        const address=normalizeEmail(body?.email)
        if(row||!address||!verifyCurrent(body?.password,row))return null
        const first=setup(address)
        bind(address)
        owner=first
      } else if(normalizeEmail(body?.email)!==owner.email||!verifyCurrent(body?.password,row))return null
      // Fail if an independent process changed the verifier after verification.
      if(syncRevision().version!==version)return null
      return issue(sid,version)
    },
    changePassword(body,sid){
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||
        !['current','newPassword','confirm'].every(k=>Object.hasOwn(body,k)&&typeof body[k]==='string')||
        body.current.length>1024||body.newPassword.length<16||body.newPassword.length>128||
        !body.newPassword.trim()||/[\x00-\x1f\x7f]/.test(body.newPassword)||body.newPassword!==body.confirm)
        return {error:'invalid_password_change'}
      if(!valid(sid))return {error:'login_required'}
      const expected=active.get(sid).version
      db.exec('BEGIN IMMEDIATE')
      try{
        const row=credential(),version=revision(row)
        if(version!==expected||version===null){db.exec('ROLLBACK');syncRevision();return {error:'login_required'}}
        if(!verifyCurrent(body.current,row)){db.exec('ROLLBACK');return {error:'current_password_invalid'}}
        if(verifyCurrent(body.newPassword,row)||verifyPassword(body.newPassword,password)||passwordConflict(body.newPassword)){
          db.exec('ROLLBACK');return {error:'password_conflict'}
        }
        if(!Number.isSafeInteger(version+1)){db.exec('ROLLBACK');return {error:'password_change_failed'}}
        const salt=randomBytes(16),hash=passwordDigest(body.newPassword,salt)
        db.prepare('INSERT INTO instance_password(id,salt,hash,revision) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,hash=excluded.hash,revision=excluded.revision').run(salt,hash,version+1)
        db.exec('COMMIT')
      }catch(error){db.exec('ROLLBACK');throw error}
      syncRevision()
      return {ok:true,cookie:sessionCookie('')}
    },
    logout(sid){remove(sid);return sessionCookie('')},
    async googleRoute(req,res,url,sid){
      const {version}=syncRevision(),authOwner=owner
      const redirect=(location,cookies)=>{
        res.writeHead(303,{Location:location,'Set-Cookie':cookies})
        res.end()
      }
      if(url.pathname==='/auth/google'){
        const start=owner?.google&&owner.start()
        if(start)return redirect(start.url,[stateCookie(start.state)])
      }else if(owner?.google){
        const cookieState=/(?:^|; *)nv_google=([\w-]+)/.exec(req.headers.cookie||'')?.[1]
        const code=url.searchParams.get('code'),state=url.searchParams.get('state')
        if(code&&state&&cookieState&&!url.searchParams.has('error')){
          try {
            if(await authOwner.finish({code,state,cookieState})&&syncRevision().version===version&&owner===authOwner){
              const cookie=issue(sid,version)
              if(cookie)return redirect('/',[stateCookie(''),cookie])
            }
          } catch {/* Never return provider errors or credentials to the browser. */}
        }
      }
      return redirect('/?login=failed',[stateCookie('')])
    }
  }
}
