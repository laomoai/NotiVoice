import { extractSpoken } from './extract.mjs'
import { applyRuleSet, BUILTIN_RULE_SETS } from './rules.mjs'
import { isVoiceSlot } from './voice-catalog.mjs'

// JSON.parse accepts duplicate object keys; a repeated explicit selector is
// ambiguous rather than a valid override. Scan the already-valid JSON token
// stream (quoted strings are single tokens; escapes are decoded for key tests).
export function repeatedVoiceSelector(raw, rootOnly = false) {
  const stack=[]
  for(const match of raw.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]:,]/gs)){
    const part=match[0]
    if(part==='{'||part==='['){stack.push({object:part==='{',seen:false});continue}
    if(part==='}'||part===']'){stack.pop();continue}
    const frame=stack.at(-1)
    if(part.startsWith('"')&&frame?.object&&(!rootOnly||stack.length===1)&&
        /^\s*:/.test(raw.slice(match.index+part.length))&&JSON.parse(part)==='voice'){
      if(frame.seen)return true
      frame.seen=true
    }
  }
  return false
}

export class VoiceInputError extends Error {}

export function parseHook(raw, type) {
  let data = raw, form = false
  if (type.includes('application/json') || /^[\s]*[{[]/.test(raw)) {
    try {
      data = JSON.parse(raw)
    } catch {
      return null
    }
    if(repeatedVoiceSelector(raw,true))throw new VoiceInputError('invalid_voice')
  } else if (
    type.includes('application/x-www-form-urlencoded') &&
    raw.includes('=')
  ) {
    const params = new URLSearchParams(raw)
    if(params.getAll('voice').length>1)throw new VoiceInputError('invalid_voice')
    data = Object.fromEntries(params)
    form = true
  }
  // Scope the modern override to the explicit, top-level transport parameter.
  // Legacy extractSpoken stays unchanged (including nested/alias behavior).
  let voice
  if(data && typeof data==='object' && !Array.isArray(data)){
    if(Object.hasOwn(data,'voice_slot')||Object.hasOwn(data,'voiceSlot'))throw new VoiceInputError('invalid_voice')
    if(Object.hasOwn(data,'voice')){
      const value=data.voice
      if(form ? !/^[1-9][0-9]?$/.test(value)||!isVoiceSlot(Number(value)) : !isVoiceSlot(value))throw new VoiceInputError('invalid_voice')
      voice=Number(value)
    }
  }
  const input = extractSpoken(data)
  return input?.text && input.text.length <= 1000 ? {...input,voice} : null
}

function rewrite(text) {
  const result=applyRuleSet(BUILTIN_RULE_SETS[0],text)
  return result.status==='matched'?result.text:text
}

export function speech({ prefix, translate }, text) {
  return [prefix.trim(), translate ? rewrite(text) : text]
    .filter(Boolean)
    .join('，')
}
