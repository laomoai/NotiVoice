/**
 * Operator guard. Run only against verified, quiescent backup copies and the
 * independently SHA-verified target artifact's sessions.mjs, before starting
 * any downgrade/restore. It never starts or changes a service or data.
 */
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {timingSafeEqual} from 'node:crypto'
function inspect(path){
  const db=new DatabaseSync(path,{readOnly:true})
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='instance_password'").get())return null
    const row=db.prepare('SELECT salt,hash,revision FROM instance_password WHERE id=1').get()
    if(!row)return null
    if(!Number.isSafeInteger(row.revision)||row.revision<1||row.salt?.byteLength!==16||row.hash?.byteLength!==32)throw Error('invalid_owner_password_state')
    return row
  }finally{db.close()}
}
const equal=(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b))
export function checkPasswordRollback(currentBackup,targetBackup,targetSessions){
  try{
    const current=inspect(currentBackup),target=inspect(targetBackup)
    if(!current&&!target)return {allowed:true,reason:'bootstrap_unchanged'}
    if(!current||!target||current.revision!==target.revision||!equal(current.salt,target.salt)||!equal(current.hash,target.hash))
      return {allowed:false,reason:'owner_password_state_mismatch'}
    const source=readFileSync(targetSessions,'utf8')
    if(!/^export const OWNER_PASSWORD_SCHEMA=1$/m.test(source))return {allowed:false,reason:'target_lacks_password_schema_v1'}
    return {allowed:true,reason:'owner_password_credential_preserved'}
  }catch{return {allowed:false,reason:'owner_password_rollback_verification_failed'}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [current,target,sessions]=process.argv.slice(2)
  const result=current&&target&&sessions?checkPasswordRollback(current,target,sessions):{allowed:false,reason:'expected_current_backup_target_backup_target_sessions'}
  console.log(JSON.stringify(result))
  if(!result.allowed)process.exitCode=1
}
