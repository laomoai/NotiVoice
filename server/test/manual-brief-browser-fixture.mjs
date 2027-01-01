import assert from 'node:assert/strict'
import {appendFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {service} from '../http.mjs'
import {openStore} from '../store.mjs'
import {models} from '../model-settings.mjs'
const port=Number(process.argv[2]),path=process.argv[3],evidence=process.argv[4],origin='http://127.0.0.1:'+port,storageKey='synthetic-brief-browser-storage-only-32'
const old=openStore(path);assert(models(old.db,{storageKey}).save({provider_id:'deepseek',region:'default',model:'deepseek-flash',key:'synthetic-brief-browser-key-only'}))
const base={kind:'webhook',prefix:'',slot:1,translate:false,enabled:true,use_ai:false,rule_set_id:''};const a=old.save({...base,name:'交易观察',rule_set_id:'market-v1'}),b=old.save({...base,name:'任务提醒',kind:'mcp',rule_set_id:'order-v1'}),o=old.save({...base,name:'不选择的来源'});old.db.prepare('UPDATE apps SET rule_set_id=NULL,translate=1 WHERE id=?').run(o.id);const now=Date.now()
const add=(app,text,offset,engine='original')=>old.db.prepare('INSERT INTO messages(id,source,external_id,title,content,text,created_at,voice_slot,engine,silent) VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),'hook/'+app.id,randomUUID(),app.name,text,text,new Date(now+offset).toISOString(),1,engine,Number(engine==='private'))
add(a,'交易观察：合成重复通知甲',-60000);add(a,'交易观察：合成重复通知乙',-120000);add(a,'密码私有内容',-180000);add(a,'过去七日通知',-48*3600000);add(b,'任务提醒：合成任务',-90000);add(o,'其他来源不应发送',-40000);old.db.close()
const realFetch=globalThis.fetch;globalThis.fetch=async(url,opt)=>{assert.equal(new URL(typeof url==='string'?url:url.url||url.href).hostname,'127.0.0.1','external network forbidden');return realFetch(url,opt)}
const request=async(url,opt)=>{assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(opt.headers.Authorization,'Bearer synthetic-brief-browser-key-only');const input=JSON.parse(opt.body).messages;appendFileSync(evidence,JSON.stringify(input)+'\n');return Response.json({choices:[{message:{content:'合成 AI 简报：发现两条重复提醒。'}}]})}
service({origin,email:'owner@example.invalid',password:'synthetic-password-fixture-only',apiToken:'synthetic-api-fixture-only-not-real',path,ai:{storageKey,request}}).listen(port,'127.0.0.1',()=>console.log('ready'))
