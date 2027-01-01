// Exact old R4 model writer against upgraded temporary DB; fake provider only.
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openStore } from '../store.mjs'
import { channels } from '../channels.mjs'
const {models:oldModels}=await import(pathToFileURL(resolve(process.argv[2],'model-settings.mjs')))
const dir=mkdtempSync(tmpdir()+'/nv-old-model-')
const a=openStore(dir+'/db'),b=openStore(dir+'/db')
const options={url:'https://model.invalid/x',storageKey:'synthetic-fixture-storage-key-32-bytes'}
let entered,release,seen=[]
const newer=channels(b,{ai:{...options,request:async(_,req)=>{
  const model=JSON.parse(req.body).model;seen.push(model)
  if(model==='old'){entered();await new Promise(r=>release=r)}
  return Response.json({choices:[{message:{content:'任务完成'}}]})
}}})
try{
 const old=oldModels(a.db,options)
 assert(old.save({key:'fixture-old-key',model:'old'}))
 assert.equal(newer.ai.info.model,'old')
 const app=a.save({name:'Old fixture',prefix:'提醒',slot:1,enabled:true,translate:false,use_ai:true,rule_set_id:''})
 const start=b.find(app.secret).processing_revision
 const submit=id=>newer.accept({p:'/h/'+app.secret,post:true,headers:{},raw:JSON.stringify({text:'Unmatched task',external_id:id}),origin:'https://local.invalid',send:(status,data)=>({status,data}),fail:(status,data)=>({status,data}),limited:()=>false})
 const waiting=new Promise(r=>entered=r), pending=submit('old')
 await waiting
 assert(old.save({key:'fixture-new-key',model:'new'}))
 assert.equal(b.find(app.secret).processing_revision,start+1)
 assert.equal(newer.ai.info.model,'new')
 assert.equal((await submit('new')).status,201)
 release();assert.equal((await pending).status,400)
 assert.deepEqual(seen,['old','new'])
 assert.equal(b.recent().length,1)
 assert(old.save({remove:true}))
 assert.equal(newer.ai.info,null)
 assert.equal(b.find(app.secret).use_ai,0)
 console.log('PASS exact R4 INSERT/REPLACE writer invalidates independent new provider; old in-flight rejected; new model reload; delete removes authorization')
}finally{newer.close();a.db.close();b.db.close();rmSync(dir,{recursive:true,force:true})}
