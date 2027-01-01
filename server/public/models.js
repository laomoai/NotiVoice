const testReason={authentication:'服务商拒绝认证（401）',balance:'服务商余额或付费额度不足（402）',forbidden:'服务商拒绝访问（403）',rate_limited:'服务商限流（429）',provider_unavailable:'服务商暂不可用',provider_rejected:'服务商拒绝请求，请核对模型及参数',empty_content:'服务商未返回有效文本',private_response:'响应未通过安全检查',timeout:'连接超时，请稍后重试',invalid_response:'服务商响应格式异常',network:'网络连接失败',busy:'服务繁忙，请稍后重试',not_configured:'当前模型未配置'}
const diagnostic=result=>Object.hasOwn(testReason,result?.test_reason)?testReason[result.test_reason]:'连接测试未通过，请检查配置'
// Independent saved profiles contract. The original single-profile UI below remains
// available against an older backend; selecting a provider here never writes.
function profilesForm(box, { add, request, action, confirmAction }, initial,initialAI) {
  let settings=initial,activeAI=initialAI
  const lastRegions=new Map()
  const providers=initial.providers
  const activeKey=state=>state.active_profile?JSON.stringify([state.active_profile.provider_id,state.active_profile.region]):null
  const activeStamp=state=>JSON.stringify([activeKey(state),state.configured,state.provider_id||null,state.region||null])
  const profileKey=(p,r)=>JSON.stringify([p,r])
  const selectedKey=()=>profileKey(provider.value,region.value)
  const record=(key=selectedKey())=>settings.profiles.find(p=>profileKey(p.provider_id,p.region)===key)
  const profile=(key=selectedKey())=>{const p=record(key);return p?.configured===true&&!p.requires_key?p:undefined}
  const active=add(box,'div','','model-status compact-model-status')
  const activeTitle=add(active,'b','')
  const activeNote=add(active,'small','')
  const form=add(box,'form','','model-form profiles-model-form');form.noValidate=true
  add(form,'p','每个服务商及区域独立加密保存密钥。浏览、保存或测试不会切换当前 AI；请明确选择设为当前。','small-note model-description')
  const fields=add(form,'div','','model-fields')
  const provider=add(add(fields,'label','服务商'),'select','');provider.setAttribute('aria-label','服务商')
  const region=add(add(fields,'label','服务区域'),'select','');region.setAttribute('aria-label','服务区域')
  const endpoint=add(fields,'div','','model-endpoint model-wide')
  const status=add(fields,'div','','model-status compact-model-status selected-model-status model-wide')
  const statusTitle=add(status,'b','')
  const statusModel=add(status,'small','')
  const statusTime=add(status,'small','')
  const statusReason=add(status,'small','')
  const statusElapsed=add(status,'small','')
  const model=add(add(fields,'label','模型名称'),'input','');model.setAttribute('aria-label','模型名称')
  model.required=true;model.placeholder='填写服务商提供的模型 ID';model.maxLength=120
  const examples=add(fields,'datalist','');examples.id='model-presets';model.setAttribute('list',examples.id)
  add(model.parentElement,'small','可选常用 ID 或手输，以连接测试为准。')
  const keyField=add(fields,'div','','model-key-block')
  add(keyField,'div','API Key','model-key-label')
  const keyRow=add(keyField,'div','','model-key-row')
  const keyState=add(keyRow,'span','','model-key-state')
  const replace=add(keyRow,'button','更换密钥');replace.type='button'
  const keyLabel=add(keyField,'label','新 API Key')
  const key=add(keyLabel,'input','');key.setAttribute('aria-label','新 API Key');key.type='password';key.autocomplete='new-password';key.minLength=8;key.maxLength=1024;key.placeholder='填写 API Key'
  const actions=add(form,'div','','model-actions')
  const save=add(actions,'button','保存配置','primary');save.type='submit'
  const recoverButton=add(actions,'button','恢复并设为当前','primary');recoverButton.type='button'
  const activate=add(actions,'button','设为当前');activate.type='button'
  const test=add(actions,'button','测试已保存连接');test.type='button'
  const remove=add(actions,'button','移除密钥');remove.type='button'
  const feedback=add(form,'p','','small-note model-feedback');feedback.setAttribute('aria-live','polite');feedback.hidden=true
  add(box,'small','AI 仅用于已授权来源；设为其他服务商或区域后需重新授权。删除当前密钥将停止 AI，不自动启用其他服务商。','model-scope-note')
  let epoch=0,busy=false,replacing=false,needsRead=false,initialModel='',lastProvider='',lastRegion=''
  const providerInfo=()=>providers.find(x=>x.id===provider.value)
  const regionInfo=()=>providerInfo()?.regions?.find(x=>x.id===region.value)
  const validChoice=()=>!!regionInfo()
  const isCurrent=()=>!!profile()&&selectedKey()===activeKey(settings)&&!settings.profile_conflict
  const dirty=()=>!!key.value||model.value.trim()!==initialModel
  const visible=()=>box.isConnected&&!box.hidden
  const stateName=p=>p?.test_status==='passed'?'连接测试通过':p?.test_status==='failed'?'连接测试失败':'尚未验证'
  function say(text=''){
    feedback.textContent=text;feedback.hidden=!text
  }
  function renderOptions(keepProvider=provider.value,keepRegion=region.value){
    provider.replaceChildren()
    for(const item of providers){
      const saved=(item.regions||[]).some(r=>profile(profileKey(item.id,r.id)))
      const locked=(item.regions||[]).some(r=>record(profileKey(item.id,r.id))?.requires_key)
      const opt=add(provider,'option',item.label+(saved?' · 已保存':locked?' · 需重录':' · 未配置'))
      opt.value=item.id
    }
    provider.value=providers.some(p=>p.id===keepProvider)?keepProvider:providers[0]?.id||''
    region.replaceChildren()
    for(const choice of providerInfo()?.regions||[]){
      const id=profileKey(provider.value,choice.id),opt=add(region,'option',choice.label+(profile(id)?' · 已保存':record(id)?.requires_key?' · 需重录':' · 未配置')+(id===activeKey(settings)?' · 当前':''))
      opt.value=choice.id
    }
    region.value=[...region.options].some(x=>x.value===keepRegion)?keepRegion:providerInfo()?.default_region||''
    if(!region.value&&region.options.length)region.selectedIndex=0
    region.parentElement.hidden=region.options.length<2
  }
  function renderStatus(){
    const on=settings.profiles.find(p=>p.configured===true&&profileKey(p.provider_id,p.region)===activeKey(settings))
    const item=providers.find(x=>x.id===on?.provider_id)
    activeTitle.textContent=settings.profile_conflict?'AI 配置冲突 · 需要明确恢复':on?'当前 AI · '+(item?.label||on.provider_id):settings.configured?'当前 AI · 部署固定配置':'当前 AI · 未启用'
    activeNote.textContent=settings.profile_conflict?'不得自动选择其他配置。请核对服务商并重新录入密钥。':on?[(item?.regions||[]).find(r=>r.id===on.region)?.label,on.model].filter(Boolean).join(' · '):settings.configured?[activeAI?.model,activeAI?.host||settings.host||'部署配置'].filter(Boolean).join(' · '):'未自动切换到其他服务商'
    const p=profile(),saved=record()
    endpoint.textContent='服务地址 · '+(regionInfo()?.host||'待选择')
    statusTitle.textContent=p?'已保存 · '+(isCurrent()?'当前使用':'未启用')+' · '+stateName(p):saved?.requires_key?'已有记录 · 需重新录入 API Key':'未配置 API Key'
    statusModel.textContent=saved?.model?'已保存模型 · '+saved.model:''
    statusTime.textContent=p?.checked_at?'最近测试 · '+new Date(p.checked_at).toLocaleString('zh-CN'):''
    statusReason.textContent=p?.test_status==='failed'?diagnostic(p):''
    statusElapsed.textContent=Number.isSafeInteger(p?.test_elapsed_ms)&&p.test_elapsed_ms>=0?'测试耗时 · '+(p.test_elapsed_ms/1000).toFixed(2)+' 秒':''
    for(const node of [statusModel,statusTime,statusReason,statusElapsed])node.hidden=!node.textContent
    keyState.textContent=p?'••••••••  已保存':saved?.requires_key?'需重录':'未配置'
    replace.hidden=!p||settings.profile_conflict;replace.textContent=replacing?'取消更换':'更换密钥'
    keyLabel.hidden=!!p&&!replacing&&!settings.profile_conflict
    key.required=!p||replacing||settings.profile_conflict
    examples.replaceChildren();for(const hint of providerInfo()?.models||[]){if(typeof hint==='string'){const option=add(examples,'option','');option.value=hint}}
  }
  function canSave(){return !busy&&!needsRead&&validChoice()&&model.value.trim().length>0&&model.value.trim().length<=120&&key.value.trim().length<=1024&&
    (settings.profile_conflict?key.value.trim().length>=8:profile()?dirty()&&(!replacing||key.value.trim().length>=8):key.value.trim().length>=8)}
  function canProbe(){return !busy&&!needsRead&&!settings.profile_conflict&&!!profile()&&!dirty()&&!replacing}
  function updateControls(){
    model.disabled=key.disabled=replace.disabled=busy||needsRead
    save.hidden=settings.profile_conflict===true;save.disabled=!canSave();recoverButton.hidden=!settings.profile_conflict;recoverButton.disabled=!canSave();test.disabled=!canProbe();activate.disabled=!canProbe()||isCurrent()
    activate.textContent=isCurrent()?'当前使用中':'设为当前'
    remove.disabled=busy||needsRead||settings.profile_conflict||!record()
  }
  function resetDraft(){
    model.value=record()?.model||'';initialModel=model.value;key.value='';replacing=false
    lastProvider=provider.value;lastRegion=region.value;lastRegions.set(lastProvider,lastRegion)
    renderStatus();updateControls()
  }
  function selectChanged(newProvider=false){
    const dropped=dirty()||replacing
    epoch++
    const nextProvider=provider.value,info=providerInfo()
    lastRegions.set(lastProvider,lastRegion)
    const nextRegion=newProvider?(lastRegions.get(nextProvider)||((settings.active_profile?.provider_id===nextProvider)&&settings.active_profile.region)||info?.regions?.find(r=>profile(profileKey(nextProvider,r.id)))?.id||info?.default_region||''):region.value
    renderOptions(nextProvider,nextRegion);resetDraft()
    say(busy?'另一项操作处理中，结果不会覆盖此选择。':needsRead?'上次操作状态待核，请重新进入设置。':dropped?'未保存的输入未提交。':'')
  }
  provider.onchange=()=>selectChanged(true);region.onchange=()=>selectChanged()
  model.oninput=key.oninput=()=>{updateControls();if(!busy&&!needsRead)say(dirty()?'未保存的配置；测试仅检查已保存版本。':'')}
  replace.onclick=()=>{if(busy||needsRead||!profile())return;replacing=!replacing;key.value='';renderStatus();updateControls();if(replacing)key.focus()}
  function capture(){return {provider_id:provider.value,region:region.value,key:selectedKey(),active:activeKey(settings),activeStamp:activeStamp(settings),revision:record()?.revision||0,epoch}}
  function current(t){return visible()&&t.epoch===epoch&&t.key===selectedKey()}
  function safeState(value){
    const next=value?.modelSettings
    if(!next||!Array.isArray(next.profiles)||typeof next.configured!=='boolean'||typeof next.profile_conflict!=='boolean'||!Object.hasOwn(next,'active_profile')||
      (next.active_profile!==null&&(!next.active_profile||typeof next.active_profile.provider_id!=='string'||typeof next.active_profile.region!=='string')))return null
    if(next.profiles.some(p=>!p||typeof p.provider_id!=='string'||typeof p.region!=='string'||typeof p.configured!=='boolean'||typeof p.requires_key!=='boolean'||!Number.isSafeInteger(p.revision)||p.revision<1||!(typeof p.model==='string'||p.model===null)))return null
    const ids=next.profiles.map(p=>profileKey(p.provider_id,p.region))
    if(new Set(ids).size!==ids.length||(activeKey(next)!==null&&!ids.includes(activeKey(next))))return null
    return next
  }
  async function perform(ticket,path,payload,verify,message){
    if(busy||needsRead||!current(ticket))return
    busy=true;key.value='';replacing=false;updateControls();say('处理中…')
    try{
      const result=await request(path,payload)
      if(!box.isConnected)return
      if(!result){needsRead=true;return}
      const read=await request('state')
      if(!box.isConnected)return
      const next=safeState(read)
      if(!next){needsRead=true;if(visible())say('无法核验配置状态，请重新进入设置后确认；不要重复提交。');return}
      settings=next;activeAI=read.ai
      const verified=verify(result,next)
      const p=provider.value,r=region.value
      renderOptions(p,r);resetDraft()
      if(current(ticket))say(verified?message(result):'结果未核验，请重新进入设置确认；不要重复提交。')
      else if(visible())say(verified?'':'配置状态需重新核验，请重新进入设置。')
      if(!verified)needsRead=true
    }catch(error){
      if(box.isConnected){needsRead=true;key.value='';replacing=false;renderStatus();if(visible())say(current(ticket)&&path==='model-test'&&error.modelTestRejected?error.message:'操作结果未确认，请重新进入设置核验；不要重复提交。')}
    }finally{
      busy=false
      if(box.isConnected){updateControls();setTimeout(()=>{if(box.isConnected)updateControls()},0)}
    }
  }
  const at=(state,t)=>state.profiles.find(p=>profileKey(p.provider_id,p.region)===t.key&&p.configured===true)
  form.onsubmit=async event=>{
    event.preventDefault();if(!canSave())return
    if(settings.profile_conflict)return
    const t=capture(),value=model.value.trim(),payload={action:'save',provider_id:t.provider_id,region:t.region,model:value,expected_revision:t.revision}
    if(!profile()||replacing)payload.key=key.value
    await perform(t,'model',payload,(result,state)=>result.ok===true&&at(state,t)?.model===value&&at(state,t)?.revision>t.revision&&activeStamp(state)===t.activeStamp,()=> '已保存此服务商配置；当前 AI 未自动切换。')
  }
  action(recoverButton,async event=>{
    if(!settings.profile_conflict||!canSave())return
    const t=capture(),name=providerInfo()?.label,value=model.value.trim()
    if(!(await confirmAction('恢复'+name+'所选区域并设为当前 AI。原授权、配置冲突按服务端规则处理；不会调用模型。','确认恢复',event.currentTarget)))return
    if(!current(t)||!settings.profile_conflict||!canSave()||model.value.trim()!==value)return
    await perform(t,'model',{action:'recover',provider_id:t.provider_id,region:t.region,model:value,key:key.value,expected_revision:t.revision},(result,state)=>result.ok===true&&activeKey(state)===t.key&&at(state,t)?.model===value&&at(state,t)?.revision>t.revision&&!state.profile_conflict,()=> '已重新录入并恢复当前 AI。')
  })
  action(activate,async event=>{
    if(!canProbe()||isCurrent())return
    const t=capture(),name=providerInfo()?.label
    if(!(await confirmAction('设为当前 AI：'+name+'。此操作不调用模型；更换服务商或区域需重新授权各来源。','确认切换',event.currentTarget)))return
    if(!current(t)||!canProbe()||isCurrent())return
    await perform(t,'model',{action:'activate',provider_id:t.provider_id,region:t.region,expected_revision:t.revision},(result,state)=>result.ok===true&&activeKey(state)===t.key,()=> '已设为当前 AI。')
  })
  action(test,async event=>{
    if(!canProbe())return
    const t=capture(),name=providerInfo()?.label
    if(!(await confirmAction('将向'+name+'的已保存配置发送固定无敏感测试内容，不生成通知，不切换当前 AI。','确认测试',event.currentTarget)))return
    if(!current(t)||!canProbe())return
    await perform(t,'model-test',{provider_id:t.provider_id,region:t.region,expected_revision:t.revision},(result,state)=>result.provider_id===t.provider_id&&result.region===t.region&&
      ['passed','failed'].includes(result.test_status)&&at(state,t)?.test_status===result.test_status&&at(state,t)?.revision===t.revision&&at(state,t)?.checked_at===result.checked_at&&activeStamp(state)===t.activeStamp,
      result=>result.test_status==='passed'?'连接测试通过':diagnostic(result))
  })
  action(remove,async event=>{
    if(busy||needsRead||settings.profile_conflict||!record())return
    const t=capture(),wasActive=isCurrent(),name=providerInfo()?.label
    if(!(await confirmAction('仅移除'+name+'所选区域的已保存密钥。'+(wasActive?'此配置为当前 AI，将停止 AI 且不会自动启用其他服务商。':'不会影响当前 AI。'),'确认移除',event.currentTarget)))return
    if(!current(t)||busy||needsRead||settings.profile_conflict||!record())return
    await perform(t,'model',{action:'remove',provider_id:t.provider_id,region:t.region,expected_revision:t.revision},(result,state)=>result.ok===true&&!state.profiles.some(p=>profileKey(p.provider_id,p.region)===t.key)&&(wasActive?activeKey(state)===null&&!state.configured:activeStamp(state)===t.activeStamp),()=> '已移除此配置。')
  })
  if(!safeState({modelSettings:initial})){needsRead=true;settings={...initial,profiles:[],active_profile:null,configured:false,profile_conflict:false};renderOptions();resetDraft();activeTitle.textContent='当前 AI · 状态待核';statusTitle.textContent='配置状态待核';keyState.textContent='状态未知';keyLabel.hidden=true;say('配置状态暂不可核验，请刷新设置后再操作。');return}
  const firstSaved=initial.profiles.find(p=>p.configured===true&&!p.requires_key)
  renderOptions(initial.active_profile?.provider_id||firstSaved?.provider_id||providers[0]?.id,initial.active_profile?.region||firstSaved?.region);resetDraft()
  // Switching settings sections discards only local unsaved secret input; late results
  // cannot display an operation receipt within a later selected profile session.
  new MutationObserver(()=>{if(box.hidden){epoch++;resetDraft();say('')}}).observe(box,{attributes:true,attributeFilter:['hidden']})
}
export function modelForm(box, { add, refresh, request, tell, action, confirmAction }, data) {
  if(data.modelSettings?.editable&&Array.isArray(data.modelSettings.profiles)&&data.modelSettings.providers?.length)
    return profilesForm(box,{add,request,action,confirmAction},data.modelSettings,data.ai)
  const settings=data.modelSettings||{}
  const { editable, host }=settings
  const providers=Array.isArray(settings.providers)?settings.providers:[]
  const modern=providers.length>0
  const configured=modern?settings.configured===true:!!data.ai
  const status=add(box,'div','','model-status compact-model-status')
  const state=configured&&modern&&settings.test_status==='passed'?'连接测试通过' :configured&&modern&&settings.test_status==='failed'?'连接测试失败':configured?'已配置 · 尚未验证':'未配置'
  add(status,'b',state)
  if(settings.checked_at)add(status,'small','最近测试 · '+new Date(settings.checked_at).toLocaleString('zh-CN'))
  if(settings.test_status==='failed'&&settings.test_reason)add(status,'small',diagnostic(settings))
  if(Number.isSafeInteger(settings.test_elapsed_ms)&&settings.test_elapsed_ms>=0)add(status,'small','测试耗时 · '+(settings.test_elapsed_ms/1000).toFixed(2)+' 秒')
  if(!editable){
    add(box,'p',data.ai?data.ai.model+' · '+data.ai.host:'未开启 AI；默认使用本地规则或原文。','small-note')
    if(settings.profile_management_disabled===true){add(box,'small','维护回退模式：AI 配置与已保存密钥仅供查看，暂时禁止修改、切换或测试。');return}
    add(box,'small','服务端管理当前供应商与密钥；此处不可编辑。')
    if(modern&&configured)action(add(box,'button','测试已保存连接'),async event=>{
      if(!(await confirmAction('将向当前已保存的 AI 服务发送固定的无敏感测试内容，不会生成通知。','确认测试',event.currentTarget)))return
      const result=await request('model-test',{})
      if(result){await refresh('settings');tell(result.test_status==='passed'?'连接测试通过':diagnostic(result))}
    })
    return
  }
  const form=add(box,'form','','model-form')
  add(form,'p','密钥加密保存；保存不调用模型。更换服务商或区域需重新授权来源。','small-note model-description')
  const fields=add(form,'div','','model-fields')
  let provider,region
  if(modern){
    provider=add(add(fields,'label','服务商'),'select','')
    const recognized=providers.some(x=>x.id===settings.provider_id)
    if(configured&&!recognized){const opt=add(provider,'option','当前部署地址（固定）');opt.value='__operator__'}
    for(const item of providers){const opt=add(provider,'option',item.label);opt.value=item.id}
    provider.value=recognized?settings.provider_id:configured?'__operator__':providers[0].id
    region=add(add(fields,'label','服务区域'),'select','')
  }else{
    add(fields,'label','服务商地址').className='model-wide'
    add(fields,'div',host||'由部署配置提供','settings-value model-wide')
    add(fields,'small','当前部署仅返回一个固定地址；其他供应商尚不可从此页面配置。','model-wide')
  }
  const endpoint=add(fields,'div','','model-endpoint model-wide')
  const model=add(add(fields,'label','模型名称'),'input','')
  model.required=true;model.placeholder='填写服务商提供的模型 ID';model.maxLength=120;model.value=data.ai?.model||''
  const modelExamples=modern?add(fields,'datalist',''):null
  if(modelExamples){modelExamples.id='model-presets';model.setAttribute('list',modelExamples.id);add(model.parentElement,'small','可选常用 ID 或手输，以连接测试为准。')}
  const key=add(add(fields,'label','API Key'),'input','')
  key.type='password';key.autocomplete='new-password';key.required=true;key.minLength=8;key.maxLength=1024;key.placeholder=configured?'已保存；修改配置时重新填写':'填写 API Key'
  const actions=add(form,'div','','model-actions')
  const submit=add(actions,'button','保存配置','primary')
  const testStatus=add(form,'p','','small-note model-feedback');testStatus.setAttribute('aria-live','polite');testStatus.hidden=true
  let testButton
  let initial=''
  function providerConfig(){return providers.find(x=>x.id===provider?.value)}
  function updateRegion(initializing=false){
    if(!modern)return
    const profile=providerConfig(),old=region.value
    region.replaceChildren()
    for(const choice of profile?.regions||[]){const opt=add(region,'option',choice.label);opt.value=choice.id}
    const candidate=initializing?settings.region:old
    region.value=[...region.options].some(x=>x.value===candidate)?candidate:profile?.default_region
    if(!region.value&&region.options.length)region.selectedIndex=0
    region.parentElement.hidden=region.options.length<2
    updateEndpoint()
  }
  function updateEndpoint(){
    if(!modern)return
    endpoint.textContent='服务地址 · '+(provider?.value==='__operator__'?host:providerConfig()?.regions?.find(x=>x.id===region.value)?.host||'待选择')
    if(modelExamples){modelExamples.replaceChildren();for(const value of providerConfig()?.models||[]){if(typeof value==='string'){const option=add(modelExamples,'option','');option.value=value}}}
  }
  function draftKey(){return JSON.stringify([provider?.value||'',region?.value||'',model.value])}
  function updateDirty(){
    if(testButton)testButton.disabled=draftKey()!==initial||!!key.value||!configured
    testStatus.textContent=draftKey()!==initial||!!key.value?'有未保存的配置；测试只检查已保存配置。':''
    testStatus.hidden=!testStatus.textContent
  }
  if(modern){
    updateRegion(true)
    provider.onchange=()=>{key.value='';updateRegion();model.value='';updateDirty()}
    region.onchange=()=>{key.value='';updateEndpoint();updateDirty()}
  }
  initial=draftKey();model.oninput=key.oninput=updateDirty
  form.onsubmit=async event=>{
    event.preventDefault();submit.disabled=true
    try{
      const payload={key:key.value,model:model.value}
      if(modern&&provider.value!=='__operator__'){payload.provider_id=provider.value;payload.region=region.value}
      if(await request('model',payload)){
        key.value='';await refresh('settings');tell('模型已保存；尚未确认服务可用性。更换服务商后需重新授权各来源。')
      }
    }catch(e){tell(e.message)}finally{submit.disabled=false}
  }
  if(modern){
    testButton=add(actions,'button','测试已保存连接');testButton.type='button'
    action(testButton,async event=>{
      if(draftKey()!==initial||key.value||!configured)return
      if(!(await confirmAction('将向当前已保存的 AI 服务发送固定的无敏感测试内容，不会生成通知。','确认测试',event.currentTarget)))return
      if(draftKey()!==initial||key.value||!configured)return
      testStatus.hidden=false;testStatus.textContent='正在测试…'
      try{
        const result=await request('model-test',{})
        if(result){await refresh('settings');tell(result.test_status==='passed'?'连接测试通过':diagnostic(result))}
      }catch(e){testStatus.textContent=e.message;throw e}
    });updateDirty()
  }
  if(configured){const remove=add(actions,'button','移除密钥');remove.type='button';action(remove,async event=>{
    if((await confirmAction('移除密钥后，所有来源将关闭 AI。继续吗？','确认移除',event.currentTarget))&&(await request('model',{remove:true}))){
      await refresh('settings');tell('已移除密钥')
    }
  })}
  add(box,'small','AI 仅在已授权的通知来源中使用；服务不可用时保留原文。','model-scope-note')
}
