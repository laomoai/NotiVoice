import {sensitive} from './assistant.mjs'
import {applyRuleSet,hasTradingAction,validateRuleSet,RuleInputError} from './rules.mjs'

const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k))
// Only manually entered non-sensitive text may reach the already configured model.
// Long standalone tokens, key-like strings and common credential prefixes also fail closed.
const secretLike=value=>sensitive(value)||/(?:\b(?:sk[-_]|gh[pousr]_|nv_(?:device|session)_)\S+|\b(?:0x)?[a-f0-9]{40,}\b|\b[A-Za-z0-9_-]{32,}\b)/i.test(value)
const validText=(value,max,required=false)=>typeof value==='string'&&value.length<=max&&(!required||!!value.trim())&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value)
export function parseRuleDraftRequest(body){
  if(!exact(body,['idea','sample','target','consent','host','model'])||body.consent!==true||
    !validText(body.idea,300,true)||!validText(body.sample,500)||!validText(body.target,500)||
    !validText(body.host,160,true)||!validText(body.model,120,true)||(!body.sample.trim()&&body.target.trim()))
    return {error:'invalid_rule_generate'}
  const input={idea:body.idea.trim(),sample:body.sample.trim(),target:body.target.trim()}
  if(Object.values(input).some(secretLike))return {error:'sensitive_rule_generate'}
  return {input,host:body.host,model:body.model}
}
function syntheticSample(match){
  let number=0,word=0
  return match.replace(/\{ws\}|\{[a-z][a-z0-9_]{0,15}:(number|word)\}/g,(token,type)=>
    type==='number'?String(++number===1?-12.5:10+number):type==='word'?['ALPHA','BETA','GAMMA','DELTA'][word++%4]:' ')
}
export function validateGeneratedRule(raw,input,credentialMatch=()=>false){
  // The optional matcher is supplied only by the current model's in-memory closure,
  // never from request data. Check rendered values as well as the raw fields.
  const blocked=value=>typeof value!=='string'||secretLike(value)||credentialMatch(value)
  let candidate
  try{candidate=JSON.parse(raw)}catch{return {error:'invalid_generated_rule'}}
  if(!exact(candidate,['name','match','result'])||Object.values(candidate).some(blocked))
    return {error:'invalid_generated_rule'}
  let set
  try{set=validateRuleSet({name:'AI 草稿校验',enabled:true,rules:[{...candidate,enabled:true}]})}
  catch(e){if(e instanceof RuleInputError)return {error:'invalid_generated_rule'};throw e}
  if(['name','match','result'].some(k=>blocked(set.rules[0][k])))return {error:'invalid_generated_rule'}
  const sample=input.sample||syntheticSample(set.rules[0].match)
  if(!sample||sample.length>500||blocked(sample))return {error:'invalid_generated_rule'}
  const preview=applyRuleSet(set,sample)
  if(preview.status!=='matched'||blocked(preview.text)||hasTradingAction(preview.text))return {error:'generated_rule_not_matched'}
  if(input.target&&preview.text!==input.target)return {error:'generated_rule_target_mismatch'}
  return {rule:{...set.rules[0],enabled:false},preview:{sample,text:preview.text,synthetic:!input.sample}}
}
