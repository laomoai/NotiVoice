import { randomUUID } from 'node:crypto'

export class RuleInputError extends Error {}
const invalid = (message) => { throw new RuleInputError(message) }
const LIMIT = { sets: 24, rules: 12, pattern: 180, result: 240, sample: 1000 }
const NAME = /^[a-z][a-z0-9_]{0,15}$/
export const numericTokens = s => JSON.stringify(s.match(/[-+−－＋]?[\p{Nd}]+(?:[.．][\p{Nd}]+)?[%％]?/gu) || [])
const recommendation=/(?:建议|立即|马上|立刻|现在|再|赶紧|应当|必须|全仓|重仓)\s*(?:买入|卖出|做多|做空|加仓|减仓|平仓|买|卖)|\b(?:buy|sell|long|short)\s+now\b/i
// AI fallback is intentionally conservative for trading-language output.
export const hasTradingAction = text => /买入|卖出|做多|做空|加仓|减仓|平仓|开仓|\b(?:buy|sell|long|short)\b/i.test(text)
const clean = (value, max, label) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value))
    invalid(label + '不能为空、含控制字符或超过长度限制。')
  return value.trim()
}
function pieces(template, isPattern) {
  const tokens = [], captures = []
  let end = 0
  for (const m of template.matchAll(/\{([^{}]+)\}/g)) {
    const literal = template.slice(end, m.index)
    if (/[{}]/.test(literal)) invalid('占位符括号格式不正确。')
    if (literal) tokens.push({ literal })
    const spec = m[1]
    if (isPattern) {
      if (spec === 'ws') {
        if (tokens.at(-1)?.type) invalid('可选空白前必须有固定分隔文字。')
        tokens.push({ type: 'ws' })
      } else {
        const [name, type, extra] = spec.split(':')
        if (extra !== undefined || !NAME.test(name) || !['number', 'word'].includes(type) || captures.includes(name))
          invalid('匹配占位符需唯一，使用 {name:number} 或 {name:word}。')
        if (tokens.at(-1)?.type && tokens.at(-1).type !== 'ws') invalid('两个提取占位符之间必须有固定分隔文字。')
        captures.push(name)
        tokens.push({ type, name })
      }
    } else {
      if (!NAME.test(spec)) invalid('输出仅支持 {name} 占位符。')
      captures.push(spec)
      tokens.push({ name: spec })
    }
    end = m.index + m[0].length
  }
  const tail = template.slice(end)
  if (/[{}]/.test(tail)) invalid('占位符括号格式不正确。')
  if (tail) tokens.push({ literal: tail })
  if (captures.length > 8 || tokens.length > 20) invalid('每条规则最多 8 个提取占位符。')
  return { tokens, captures }
}
function compileRule(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
      Object.keys(rule).some(k => !['name','enabled','match','result'].includes(k)) ||
      typeof rule.enabled !== 'boolean') invalid('规则字段格式不正确。')
  const name = clean(rule.name, 40, '规则名')
  const match = clean(rule.match, LIMIT.pattern, '匹配模板')
  const result = clean(rule.result, LIMIT.result, '输出模板')
  const from = pieces(match, true), to = pieces(result, false)
  // Keep every dynamic value once and in source order. Fixed text is user-authored;
  // numeric literal drift is checked on the actual complete matched message.
  if (JSON.stringify(from.captures) !== JSON.stringify(to.captures))
    invalid('输出必须按原顺序使用每个提取占位符且恰好一次。')
  if (!/[\u3400-\u9fff]/.test(result)) invalid('输出模板至少包含一处中文。')
  if (!from.tokens.some(x => x.literal?.trim())) invalid('匹配需至少有一段固定文字，不能仅靠占位符。')
  return { rule: {name, enabled:rule.enabled, match, result}, from:from.tokens, to:to.tokens }
}
export function validateRuleSet(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.enabled !== 'boolean' || !Array.isArray(value.rules) ||
      value.rules.length < 1 || value.rules.length > LIMIT.rules)
    invalid('每套规则需包含 1 至 12 条规则。')
  const name = clean(value.name, 40, '规则集名')
  const rules = value.rules.map(x => compileRule(x).rule)
  if (new Set(rules.map(x => x.name.toLowerCase())).size !== rules.length)
    invalid('同一规则集内规则名称不能重复。')
  const normalized={name,enabled:value.enabled,rules}
  if (Buffer.byteLength(JSON.stringify(normalized),'utf8') > 6500) invalid('规则集内容过大，请拆成两套。')
  return normalized
}
// Known financial/status facts are protected by the canonical renderings below,
// not by substring polarity guesses. Nearby noncanonical formats fail closed.
function protectedFamily(text){
  return /^Price\b/i.test(text)
    || (/^Order\b/i.test(text)&&/\b(?:fill|filled|unfilled|cancel|canceled|cancelled|uncanceled|uncancelled|reject|rejected)\b/i.test(text))
    || (/^Service\b/i.test(text)&&/\b(?:up|down)\b/i.test(text))
    || /^CPU\s+usage\b/i.test(text)
}
function scan(rule, text) {
  let i=0
  const values=Object.create(null)
  for (const token of rule.from) {
    if (token.literal !== undefined) {
      if (text.slice(i,i+token.literal.length).toLowerCase() !== token.literal.toLowerCase()) return null
      i += token.literal.length
    } else {
      const tail=text.slice(i)
      // Fixed bounded token classes, no user-controlled RegExp, no backtracking across captures.
      const m=token.type==='number' ? /^-?\d+(?:\.\d+)?/.exec(tail)
        : token.type==='word' ? /^[A-Za-z0-9_./:-]+/.exec(tail)
        : /^\s*/.exec(tail)
      if (!m) return null
      if(token.name) values[token.name]=m[0]
      i+=m[0].length
    }
  }
  if (i!==text.length) return null
  const output=rule.to.map(x=>x.literal!==undefined?x.literal:values[x.name]).join('')
  return { output, safe: output.length<=LIMIT.sample && numericTokens(text)===numericTokens(output) && (!recommendation.test(output)||recommendation.test(text)) }
}
export function applyRuleSet(set,text) {
  if(typeof text!=='string'||!text.trim()||text.length>LIMIT.sample)return {status:'none'}
  const protectedInput=protectedFamily(text)
  const canonical=protectedInput?trustedOutput(text):null
  const unmatched=()=>({status:'none',...(protectedInput?{protected:true}:{})})
  if (!set || !set.enabled) return unmatched()
  const matches=[]
  for (let index=0;index<set.rules.length;index++) {
    let compiled
    try { compiled=compileRule(set.rules[index]) } catch { return {status:'invalid'} }
    if(!compiled.rule.enabled)continue
    const match=scan(compiled,text)
    if(match)matches.push({...match,index,name:compiled.rule.name})
  }
  if(!matches.length)return unmatched()
  if(matches.some(x=>!x.safe)) return {status:'invalid'}
  // Every matching rule for a protected fact must reproduce the trusted fixed
  // output exactly. A user-edited or custom rule cannot invert, negate, weaken
  // or add claims by including a superficially correct direction keyword.
  if(matches.some(x=>x.output!==matches[0].output)) return {status:'conflict'}
  if(protectedInput && (!canonical || matches.some(x=>x.output!==canonical)))return {status:'invalid'}
  return {status:'matched',text:matches[0].output,rule:matches[0].name,index:matches[0].index}
}
const row=(name,match,result)=>({name,enabled:true,match,result})
export const BUILTIN_RULE_SETS=[
  {id:'market-v1',name:'行情结构 · 英文固定提醒',enabled:true,rules:[
    row('离开区间','Price exited channel [{lo:number},{ws}{hi:number}] (at {now:number})','价格离开{lo}至{hi}区间，当前{now}。'),
    row('进入区间','Price entered channel [{lo:number},{ws}{hi:number}] (at {now:number})','价格进入{lo}至{hi}区间，当前{now}。'),
    row('向上突破','Price crossed above {level:number} (at {now:number})','价格向上突破{level}，当前{now}。'),
    row('向下跌破','Price crossed below {level:number} (at {now:number})','价格向下跌破{level}，当前{now}。'),
    row('涨至上方','Price rose above {level:number} (at {now:number})','价格涨至{level}上方，当前{now}。'),
    row('跌至下方','Price fell below {level:number} (at {now:number})','价格跌至{level}下方，当前{now}。'),
  ]},
  {id:'order-v1',name:'订单状态 · 固定英文示例',enabled:true,rules:[
    row('订单已成交','Order {symbol:word} filled qty {qty:number}','订单{symbol}已成交，数量{qty}。'),
    row('订单已取消','Order {symbol:word} canceled','订单{symbol}已取消。'),
    row('订单被拒绝','Order {symbol:word} rejected','订单{symbol}被拒绝。'),
  ]},
  {id:'system-v1',name:'系统告警 · 固定英文示例',enabled:true,rules:[
    row('服务中断','Service {service:word} is down','服务{service}不可用。'),
    row('服务恢复','Service {service:word} is up','服务{service}已恢复。'),
    row('CPU高占用','CPU usage {used:number}%','CPU占用率{used}%。'),
  ]},
]
for(const set of BUILTIN_RULE_SETS){for(const item of set.rules)Object.freeze(item);Object.freeze(set.rules);Object.freeze(set)}
Object.freeze(BUILTIN_RULE_SETS)
const trustedRules=BUILTIN_RULE_SETS.flatMap(set=>set.rules.map(compileRule))
function trustedOutput(text){
  const outputs=trustedRules.map(rule=>scan(rule,text)).filter(Boolean)
  if(!outputs.length||outputs.some(x=>!x.safe||x.output!==outputs[0].output))return null
  return outputs[0].output
}
export function ruleLibrary(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS rule_sets(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    rules_json TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0 CHECK(builtin IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1)
  )`)
  const insert=db.prepare('INSERT OR IGNORE INTO rule_sets(id,name,enabled,rules_json,builtin,revision) VALUES(?,?,?,?,1,1)')
  for(const builtin of BUILTIN_RULE_SETS) {
    const set=validateRuleSet(builtin)
    insert.run(builtin.id,set.name,Number(set.enabled),JSON.stringify(set.rules))
  }
  const get=id=>db.prepare('SELECT * FROM rule_sets WHERE id=?').get(id)
  const decode=row=>{
    if(!row)return null
    try {
      if(![0,1].includes(row.enabled)||![0,1].includes(row.builtin)||!Number.isSafeInteger(row.revision)||row.revision<1)invalid('规则集数据异常。')
      const data=validateRuleSet({name:row.name,enabled:!!row.enabled,rules:JSON.parse(row.rules_json)})
      return {id:row.id,builtin:!!row.builtin,revision:row.revision,...data}
    } catch {
      return {id:row.id,name:'规则集数据异常',enabled:false,builtin:!!row.builtin,revision:row.revision,rules:[],invalid:true}
    }
  }
  const resolve=app=>{
    if(app.rule_set_id===undefined||app.rule_set_id===null){
      if(!app.translate)return {signature:'none',set:null}
      const legacy={...BUILTIN_RULE_SETS[0],id:'market-legacy-v1',name:'兼容旧固定行情规则',revision:1}
      return {signature:'immutable-market-legacy-v1',set:legacy}
    }
    const id=app.rule_set_id
    if(!id)return {signature:'none',set:null}
    const found=decode(get(id))
    return {signature:JSON.stringify(found||{id,missing:true}),set:found,missing:!found||!!found.invalid}
  }
  return {
    list:()=>db.prepare('SELECT * FROM rule_sets ORDER BY builtin DESC,rowid').all().map(decode),
    exists:id=>id===undefined || id===null || id==='' || (typeof id==='string' && !!get(id)),
    resolve,
    apply(resolved,text) {
      if(resolved.missing)return {status:'invalid'}
      const result=applyRuleSet(resolved.set,text)
      if(result.status!=='matched')return result
      return {...result,set_id:resolved.set.id,set_name:resolved.set.name,revision:resolved.set.revision}
    },
    save(value) {
      const allowed=['id','revision','name','enabled','rules']
      if(!value||Object.keys(value).some(k=>!allowed.includes(k)))invalid('规则集字段不正确。')
      if(value.id!==undefined&&(typeof value.id!=='string'||!Number.isSafeInteger(value.revision)||value.revision<1))invalid('规则集版本不正确。')
      const normalized=validateRuleSet(value)
      const args=[normalized.name,Number(normalized.enabled),JSON.stringify(normalized.rules)]
      db.exec('BEGIN IMMEDIATE')
      try {
        const existing=db.prepare('SELECT id FROM rule_sets WHERE lower(name)=lower(?) AND id<>?').get(normalized.name,value.id??'')
        if(existing)invalid('规则集名称已存在，请使用不同名称。')
        let result
        if(value.id!==undefined){
          if(typeof value.id!=='string'||!Number.isSafeInteger(value.revision)||value.revision<1)invalid('规则集版本不正确。')
          const row=db.prepare('UPDATE rule_sets SET name=?,enabled=?,rules_json=?,revision=revision+1 WHERE id=? AND revision=? RETURNING *').get(...args,value.id,value.revision)
          result=row?{set:decode(row)}:{conflict:true}
        }else{
          if(value.revision!==undefined)invalid('新规则集不能指定版本。')
          if(db.prepare('SELECT count(*) n FROM rule_sets').get().n>=LIMIT.sets)invalid('最多保存 24 套规则。')
          result={set:decode(db.prepare('INSERT INTO rule_sets(id,name,enabled,rules_json) VALUES(?,?,?,?) RETURNING *').get(randomUUID(),...args))}
        }
        db.exec('COMMIT')
        return result
      }catch(error){db.exec('ROLLBACK');throw error}
    },
  }
}
