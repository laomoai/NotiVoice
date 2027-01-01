import {verifyPassword} from './identity.mjs'
import {extractSpoken} from './extract.mjs'
import {submit} from './notifications.mjs'

const PREFIX='/api/hooks/openmarket/'
export const legacyPath=p=>p===PREFIX.slice(0,-1)||p.startsWith(PREFIX)
export function validWebhookToken(value){return typeof value==='string'&&/^[A-Za-z0-9._~-]{16,128}$/.test(value)}
export function legacyAuthorized(path,expected){
  if(!validWebhookToken(expected)||!path.startsWith(PREFIX))return false
  const rest=path.slice(PREFIX.length)
  if(!rest||rest.includes('/'))return false
  try{const value=decodeURIComponent(rest);return validWebhookToken(value)&&verifyPassword(value,expected)}catch{return false}
}
// Preserve the deployed V1 OpenMarket body convention: text, nested note,
// form, or first readable item of a top-level JSON array. Metadata is extracted
// exactly as in the old worker (invalid/missing voice -> default 1).
export function legacyPayload(raw,type){
  const trimmed=raw.trim().replace(/^\uFEFF/,'')
  if(!trimmed)return {error:'invalid_text'}
  let payload=trimmed
  if(type.toLowerCase().includes('application/x-www-form-urlencoded'))payload=Object.fromEntries(new URLSearchParams(trimmed).entries())
  else if(trimmed.startsWith('{')||trimmed.startsWith('[')){
    try{payload=JSON.parse(trimmed)}catch{return {error:'invalid_json'}}
  }
  let spoken=null
  if(Array.isArray(payload)){
    for(const item of payload){spoken=extractSpoken(item);if(spoken?.text)break}
  }else spoken=extractSpoken(payload)
  if(!spoken?.text?.trim())return {error:'invalid_text'}
  // V1 deliberately truncated this path at 1000 UTF-16 code units.
  // Preserve that compatibility; the shared submit still performs privacy checks.
  const text=spoken.text.trim().slice(0,1000)
  return {body:{text,title:text,content:text,source:'openmarket',external_id:spoken.externalId||null,voice:spoken.voice||1,priority:spoken.priority||'normal'}}
}
export async function legacyOpenMarket({db,openMarketAppId,raw,type,credentialMatch=()=>false}){
  if(credentialMatch(raw))return {status:422,data:{error:'private_content'}}
  const parsed=legacyPayload(raw,type)
  if(parsed.error)return {status:400,data:{error:parsed.error}}
  const response=submit(db,parsed.body,openMarketAppId,credentialMatch)
  return {status:response.status===201?200:response.status,data:await response.json()}
}
