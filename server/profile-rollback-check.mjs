/** Operator startup compatibility guard for encrypted AI profiles.
 * Read-only; never reads/decrypts a Key, changes data or starts a service.
 * A prior single-profile binary must not start after any persistent profile
 * exists, because its writer can turn the protected active key into an
 * unprotected inactive saved credential.
 */
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {join,resolve} from 'node:path'
function profileAware(target){
  try{return /^export const AI_PROFILE_SCHEMA=1$/m.test(readFileSync(join(target,'profiles.mjs'),'utf8'))&&/^import \{profileStore\} from '\.\/profiles\.mjs'$/m.test(readFileSync(join(target,'model-settings.mjs'),'utf8'))}catch{return false}
}
export function checkProfileRollback(path,target){
  let db
  try{
    db=new DatabaseSync(path,{readOnly:true})
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_profiles'").get())return {allowed:true,reason:'no_profile_schema'}
    if(profileAware(target))return {allowed:true,reason:'profile_aware_target'}
    const count=db.prepare('SELECT count(*) n FROM ai_profiles').get().n
    if(count===0)return {allowed:true,reason:'no_additional_saved_keys'}
    return {allowed:false,reason:'target_lacks_saved_profile_key_protection'}
  }catch{return {allowed:false,reason:'profile_rollback_verification_failed'}}finally{db?.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [db,target=join(process.cwd(),'server')]=process.argv.slice(2),r=db&&target?checkProfileRollback(db,target):{allowed:false,reason:'expected_database_and_target_source'}
 console.log(JSON.stringify(r));if(!r.allowed)process.exitCode=1
}
