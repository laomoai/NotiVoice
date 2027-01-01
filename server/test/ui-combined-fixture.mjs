// Disposable SQLite + loopback HTTP. Every model request is synthetic and never reaches a provider.
import assert from 'node:assert/strict'
import {service} from '../http.mjs'
import {openStore} from '../store.mjs'
import {models} from '../model-settings.mjs'
import {randomUUID,createHash} from 'node:crypto'
import {devices} from '../devices.mjs'
const port=Number(process.argv[2]),path=process.argv[3],origin='http://127.0.0.1:'+port
const storageKey='synthetic-combined-ui-fixture-only-32-byte-key'
const old=openStore(path)
assert(models(old.db,{storageKey}).save({provider_id:'openai',region:'default',model:'gpt-6-luna',key:'fixture-only-key-initial'}))
old.save({name:'旧连接夹具',kind:'webhook',prefix:'提醒',slot:1,translate:true,enabled:true,use_ai:true,rule_set_id:null})
const retired=old.save({name:'停用历史类型',kind:'email',prefix:'',slot:1,translate:false,enabled:true,rule_set_id:''})
old.db.prepare("INSERT INTO messages(id,source,external_id,title,content,text,priority,voice_slot,engine,silent) VALUES(?,?,?,?,?,?,?,?,?,?)").run(randomUUID(),'hook/'+retired.id,'synthetic-history','历史通知','历史原始通知','历史原始通知','normal',1,'original',0)
devices(old.db);old.db.prepare('INSERT INTO devices(id,token_hash,name) VALUES(?,?,?)').run(randomUUID(),createHash('sha256').update('fixture-only-device-not-connected').digest('hex'),'合成 Mac 设备')
old.db.close()
const realFetch=globalThis.fetch
globalThis.fetch=async (url,opt)=>{assert.equal(new URL(typeof url==='string'?url:url.url||url.href).hostname,'127.0.0.1','external network blocked');return realFetch(url,opt)}
const request=async(url,opt)=>{
  assert(['api.openai.com','api.deepseek.com','generativelanguage.googleapis.com','dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com','api.moonshot.cn','api.moonshot.ai'].includes(new URL(url).hostname))
  assert(opt.headers.Authorization.startsWith('Bearer fixture-only-'))
  assert.equal(opt.redirect,'error')
  const body=JSON.parse(opt.body)
  if(body.model==='deepseek-v4-pro')return new Response('synthetic denied',{status:401})
  const supplied=JSON.parse(body.messages[1].content)
  if(Object.hasOwn(supplied,'idea')){
    const good={name:'监控温度',match:'Monitor {service:word} temp {n:number}%',result:'监控{service}温度{n}%。'}
    return Response.json({choices:[{message:{content:JSON.stringify(supplied.idea.includes('无效模板')?{...good,result:'新增数字{service}{n}，1。'}:good)}}]})
  }
  return Response.json({choices:[{message:{content:'连接成功'}}]})
}
const server=service({origin,email:'owner@example.invalid',password:'synthetic-password-fixture-only',apiToken:'synthetic-api-fixture-only-not-real',path,ai:{storageKey,request},publicCapabilities:{mcp:true,mcpVerified:false}})
server.listen(port,'127.0.0.1',()=>console.log('ready'))
