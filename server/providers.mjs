// Only explicit server-owned HTTPS Chat Completions endpoints.
// No caller-controlled URL or arbitrary DNS/suffix selection.
const region=(id,label,url)=>Object.freeze({id,label,url})
const provider=(id,label,models,regions)=>Object.freeze({id,label,models:Object.freeze(models),regions:Object.freeze(regions),default_region:regions[0].id})
export const PRESETS=Object.freeze([
 provider('openai','OpenAI',['gpt-6-luna'],[region('default','默认','https://api.openai.com/v1/chat/completions')]),
 provider('deepseek','DeepSeek',['deepseek-flash','deepseek-v4-pro'],[region('default','默认','https://api.deepseek.com/chat/completions')]),
 provider('gemini','Gemini',['gemini-helium'],[region('default','默认','https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')]),
 provider('qwen','千问 · 阿里云百炼',['qwen3.8-flash','qwen3.7-flash'],[region('cn','中国北京（共享域）','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'),region('intl','新加坡（共享域）','https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions')]),
 provider('kimi','Kimi',['kimi-k3.2-flash','kimi-k3.1-pro'],[region('cn','中国平台','https://api.moonshot.cn/v1/chat/completions'),region('intl','国际平台','https://api.moonshot.ai/v1/chat/completions')]),
])
export function preset(id,regionId){
 const p=PRESETS.find(x=>x.id===id)
 const r=p?.regions.find(x=>x.id===regionId)
 if(!r)return null
 return {provider_id:p.id,region:r.id,url:r.url}
}
export function identify(url){
 for(const p of PRESETS)for(const r of p.regions)if(r.url===url)return {provider_id:p.id,region:r.id}
 return {provider_id:'operator',region:'default'}
}
export function availableProviders(){
 return PRESETS.map(p=>({id:p.id,label:p.label,default_region:p.default_region,models:[...p.models],regions:p.regions.map(r=>({id:r.id,label:r.label,host:new URL(r.url).hostname}))}))
}

// Server-owned bounded parameters only; optional low-latency controls are limited
// to the documented built-in model IDs, not blindly applied to custom model IDs.
export function requestBudget(providerId,model,limit=450){
 const cap=Number.isSafeInteger(limit)&&limit>0&&limit<=450?limit:450
 const budget=(providerId==='openai'||providerId==='kimi')?{max_completion_tokens:cap}:{max_tokens:cap}
 if(providerId==='openai'&&model==='gpt-6-luna')budget.reasoning_effort='none'
 if(providerId==='deepseek'&&['deepseek-flash','deepseek-v4-pro'].includes(model))budget.thinking={type:'disabled'}
 if(providerId==='gemini'&&model==='gemini-helium')budget.reasoning_effort='minimal'
 if(providerId==='qwen'&&model==='qwen3.8-flash')budget.reasoning_effort='none'
 if(providerId==='kimi'&&['kimi-k3.2-flash','kimi-k3.1-pro'].includes(model))budget.reasoning_effort='low'
 return budget
}
