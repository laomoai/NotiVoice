import { modelForm } from './models.js'
export const kinds = {
  webhook: '应用通知',
  mcp: 'AI 助手 · MCP',
}
export const engines = {
  private: '仅供查看',
  rule: '本地规则',
  ai: 'AI 改写',
  original: '原文',
  fallback: '本地回退',
}

export function brief({ list, add, action, request }, data) {
  const box = add(list, 'section', '', 'brief')
  const destination=add(box,'div','','model-status compact-model-status')
  const destTitle=add(destination,'b',data.ai?'当前 AI · '+data.ai.model:'当前 AI · 未配置')
  const destHost=add(destination,'small',data.ai?data.ai.host:'可以仅使用本地摘要，不向外部发送。')
  add(box,'small','手工分析与通知自动 AI 改写分开；每次只授权所选来源最近最多 20 条，经敏感内容过滤后发送，不会更改来源设置。')
  const sources=add(box,'fieldset','','brief-sources');add(sources,'legend','本次选择来源')
  const eligible=(data.apps||[]).filter(x=>x.enabled&&['webhook','mcp'].includes(x.kind))
  const name=new Map(),inputs=[]
  for(const item of eligible){const label=add(sources,'label','','brief-source');const input=add(label,'input','');input.type='checkbox';input.value=item.id;input.checked=false;inputs.push(input);name.set(item.id,item.name);add(label,'span',item.name)}
  if(!eligible.length)add(sources,'p','暂无可选来源。')
  const time=add(box,'div','','brief-range')
  const timeLabel=add(time,'label','时间范围');const preset=add(timeLabel,'select','');preset.setAttribute('aria-label','时间范围')
  for(const [value,label] of [['hour','最近 1 小时'],['today','今天'],['week','最近 7 天'],['custom','自定义']]){const option=add(preset,'option',label);option.value=value}
  const custom=add(time,'div','','brief-custom-range');const from=add(add(custom,'label','开始'),'input','');from.type='datetime-local';from.setAttribute('aria-label','开始时间');const to=add(add(custom,'label','结束'),'input','');to.type='datetime-local';to.setAttribute('aria-label','结束时间')
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'本地时区';add(time,'small','按本地时区显示：'+zone+'；最长 31 天。')
  const localInput=d=>{const n=x=>String(x).padStart(2,'0');return d.getFullYear()+'-'+n(d.getMonth()+1)+'-'+n(d.getDate())+'T'+n(d.getHours())+':'+n(d.getMinutes())}
  const end=new Date();from.value=localInput(new Date(end.getTime()-3600000));to.value=localInput(end);custom.hidden=true
  function range(){
    const b=new Date(),mode=preset.value;let start,finish=b
    if(mode==='hour')start=new Date(b.getTime()-3600000)
    else if(mode==='today')start=new Date(b.getFullYear(),b.getMonth(),b.getDate())
    else if(mode==='week')start=new Date(b.getTime()-7*86400000)
    else {start=new Date(from.value);finish=new Date(to.value);if(!from.value||!to.value||localInput(start)!==from.value||localInput(finish)!==to.value)return null}
    if(!Number.isFinite(start.getTime())||!Number.isFinite(finish.getTime())||start>=finish||finish>b||finish-start>31*86400000)return null
    return {from:start.toISOString(),to:finish.toISOString()}
  }
  const rangeText=r=>new Date(r.from).toLocaleString('zh-CN')+' 至 '+new Date(r.to).toLocaleString('zh-CN')+'（'+zone+'）'
  const scope=add(box,'div','','small-note brief-scope');scope.setAttribute('aria-live','polite')
  const question=add(box,'textarea','');question.placeholder='例如，提取重复提醒';question.setAttribute('aria-label','向通知助手提问');question.maxLength=300
  const planBox=add(box,'section','','brief-plan')
  const planStatus=add(planBox,'p','请选择来源和时间。','brief-plan-status small-note');planStatus.setAttribute('aria-live','polite')
  const planSummary=add(planBox,'p','暂无已核验资料。','brief-plan-summary small-note')
  const refreshPlan=add(planBox,'button','更新资料');refreshPlan.type='button'
  const inputsBox=add(planBox,'details','','brief-input');add(inputsBox,'summary','本次 AI 输入（展开查看）')
  add(inputsBox,'h3','系统提示词');const sysText=add(inputsBox,'pre','暂无已核验资料。')
  add(inputsBox,'h3','用户资料');const userText=add(inputsBox,'pre','暂无已核验资料。')
  const buttons=add(box,'div','','brief-actions');const ai=add(buttons,'button','开始 AI 分析','primary');const local=add(buttons,'button','仅本地摘要');ai.type=local.type='button'
  const output=add(box,'section','','preview');output.hidden=true;output.setAttribute('aria-live','polite')
  const resultStatus=add(output,'small','','brief-result-status');const resultBody=add(output,'div','','brief-result-body')
  let epoch=0,busy=false,previewing=false,plan=null,timer,expiry,composing=false,hasSnapshot=false,hasResult=false
  const ids=()=>inputs.filter(x=>x.checked).map(x=>x.value)
  const selectedStamp=()=>JSON.stringify([ids(),question.value,preset.value,from.value,to.value])
  const enough=()=>data.ai&&ids().length>0&&ids().length<=20&&!!range()
  const setText=(node,text)=>{if(node.textContent!==text)node.textContent=text}
  function preserveScroll(node,text){const y=node.scrollTop;setText(node,text);node.scrollTop=y}
  function update(){const n=ids().length,valid=!!range();ai.disabled=busy||previewing||!plan||plan.stamp!==selectedStamp()||Date.now()>=plan.until;local.disabled=busy||n>20||!valid;for(const x of [...inputs,preset,from,to,question])x.disabled=busy;refreshPlan.disabled=busy||previewing||!enough()||!!plan;setText(scope,!valid?'请选择有效的过去时间范围（最多31天）。':n?'已选择 '+n+' 个来源。':'未选择来源 · 本地摘要可整理所选时间段全部通知。')}
  function invalidate(message){plan=null;clearTimeout(expiry);setText(planStatus,message+(hasSnapshot?' · 上次资料仅供查看':''));update()}
  function schedule(delay=900){clearTimeout(timer);if(!box.isConnected||busy||previewing||composing||!enough())return;timer=setTimeout(prepare,delay)}
  action(refreshPlan,async()=>{changed(0)})
  function changed(delay=900){epoch++;invalidate(enough()?'条件已修改，等待核验':'请选择有效来源和时间');if(hasResult)setText(resultStatus,'上次结果 · 当前条件已修改');schedule(delay)}
  for(const x of inputs)x.onchange=()=>changed()
  question.addEventListener('compositionstart',()=>{composing=true;changed()})
  question.addEventListener('compositionend',()=>{composing=false;changed()})
  question.oninput=event=>{if(event.isComposing)composing=true;changed()}
  question.onblur=()=>{if(!plan&&!busy&&!composing)schedule(0)}
  preset.onchange=()=>{custom.hidden=preset.value!=='custom';changed()};from.oninput=to.oninput=()=>changed()
  async function prepare(){
    if(!box.isConnected||previewing||busy||composing||!enough())return
    const selected=ids(),r=range(),stamp=selectedStamp(),started=epoch;previewing=true;setText(planStatus,'正在核验资料'+(hasSnapshot?' · 上次资料仅供查看':''));update()
    try{
      const response=await request('brief',{mode:'preview',source_ids:selected,question:question.value,...r})
      if(!box.isConnected||epoch!==started||stamp!==selectedStamp())return
      if(!response?.ticket||!response.count){invalidate('匹配 '+(Number.isSafeInteger(response?.total)?response.total:0)+' 条，没有可安全分享的通知。未向模型发送。');return}
      const returned=response.sources||[]
      if(!Number.isSafeInteger(response.total)||response.total<response.count||response.range?.from!==r.from||response.range?.to!==r.to||!Number.isSafeInteger(response.count)||response.count<1||response.count>20||returned.length!==selected.length||returned.some(x=>!selected.includes(x.id)||!Number.isSafeInteger(x.count)||x.count<0)||new Set(returned.map(x=>x.id)).size!==selected.length||returned.reduce((n,x)=>n+x.count,0)!==response.count||typeof response.provider?.host!=='string'||typeof response.provider?.model!=='string'||typeof response.input?.system!=='string'||typeof response.input?.user!=='string'){invalidate('无法核验本次范围，未发送。');return}
      const summary=returned.map(x=>(name.get(x.id)||'来源')+' '+x.count+' 条').join('；')
      setText(destTitle,'当前 AI · '+response.provider.model);setText(destHost,response.provider.host)
      preserveScroll(planSummary,'匹配 '+response.total+' 条 · 本次发送 '+response.count+' 条及你的问题至 '+response.provider.host+'（'+response.provider.model+'）。\n'+rangeText(response.range)+'\n'+summary+'。')
      preserveScroll(sysText,response.input.system);preserveScroll(userText,response.input.user);hasSnapshot=true;setText(planStatus,'资料已核验 · 开始 AI 分析即授权本次')
      plan={ticket:response.ticket,stamp,until:Date.now()+105000}
      expiry=setTimeout(()=>{if(box.isConnected&&!busy){invalidate('资料快照已过期，请更新资料。');if(!document.hidden)schedule();else update()}},105000)
    }catch(e){if(box.isConnected&&epoch===started)invalidate(e.message||'无法核验本次范围，请修改筛选后重试。')}finally{previewing=false;update();if(epoch!==started)schedule()}
  }
  function showResult(result,manual){
    if(!result)return
    resultBody.replaceChildren();add(resultBody,'b',result.engine==='ai'?'AI 简报 · '+result.count+' 条':manual?'未获得模型输出 · 本地回退':'本地摘要 · 未向模型发送');if(!manual&&result.range&&Number.isSafeInteger(result.total))add(resultBody,'small','匹配 '+result.total+' 条 · '+rangeText(result.range));add(resultBody,'p',result.text);hasResult=true;setText(resultStatus,'本次结果')
  }
  function status(message){output.hidden=false;setText(resultStatus,message+(hasResult?' · 保留上次结果':''))}
  function error(message){status(message)}
  action(local,async()=>{
    if(busy)return;busy=true;clearTimeout(timer);update();status('正在本地整理…')
    try{const selected=ids(),r=range();if(!r){error('请选择有效时间范围。');return}const result=await request('brief',{mode:'local',...r,...(selected.length?{source_ids:selected}:{})});if(result)showResult(result,false)}catch(e){error(e.message||'无法整理本地摘要，请重新选择。')}finally{busy=false;update();setTimeout(()=>{if(box.isConnected){update();if(!plan)schedule()}},0)}
  })
  action(ai,async()=>{
    if(busy||!plan||plan.stamp!==selectedStamp()||Date.now()>=plan.until)return
    const ticket=plan.ticket;plan=null;clearTimeout(expiry);inputsBox.open=false;busy=true;update();status('正在分析…');setText(planStatus,'本次授权已使用 · 资料仅供查看')
    try{const result=await request('brief',{mode:'analyze',ticket});if(result)showResult(result,true)}catch(e){error(e.message||'无法确认分析结果；不会自动重试。')}finally{busy=false;update();setTimeout(()=>{if(box.isConnected)update()},0)}
  })
  update()

}

let settingsSection='account'
export function chooseSettingsSection(id){if(['account','ai','data'].includes(id))settingsSection=id}
export function settings(ui, data) {
  const { list, add, action, refresh } = ui
  const shell=add(list,'section','','settings-layout')
  const menu=add(shell,'aside','','settings-menu')
  menu.setAttribute('aria-label','设置分类')
  const body=add(shell,'div','','settings-content')
  const sections=[
    ['account','账号与安全','账户信息'],
    ['ai','AI 服务','模型与服务商'],
    ['data','播报与数据','设备与保留时间'],
  ]
  const panels=new Map(),buttons=new Map()
  let clearPasswordForm=()=>{}
  function select(id,focus=false){
    if(id!=='account')clearPasswordForm()
    settingsSection=id
    for(const [key,panel] of panels)panel.hidden=key!==id
    for(const [key,button] of buttons){button.setAttribute('aria-current',String(key===id));if(key===id&&focus)button.focus()}
  }
  for(const [id,title,caption] of sections){
    const btn=add(menu,'button','','settings-menu-item');btn.type='button'
    add(btn,'b',title);add(btn,'small',caption);btn.setAttribute('aria-controls','settings-panel-'+id)
    btn.onclick=()=>select(id);buttons.set(id,btn)
    const panel=add(body,'section','','settings-panel');panel.id='settings-panel-'+id;panels.set(id,panel)
    add(panel,'h2',title)
  }
  const account=panels.get('account')
  add(account,'p','当前登录账号')
  add(account,'div',data.email||'当前账号','settings-value')
  const version=data.runtimeVersion?.version
  add(account,'p',typeof version==='string'&&/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version)?'Web 运行版本：V'+version:'Web 运行版本：未核验','small-note')
  add(account,'small','登录凭据由服务端管理。此页面不展示密码、API Key 或连接令牌。')
  const passwordBox=add(account,'details','','account-password')
  add(passwordBox,'summary','修改密码')
  add(passwordBox,'p','新密码至少16个字符（最多128个）。成功后所有网页登录会话退出；设备、连接和历史不受影响。','small-note')
  const passwordForm=add(passwordBox,'form','','password-form');passwordForm.noValidate=true
  const passwordFields=add(passwordForm,'div','','password-fields')
  function passwordInput(label,name,autocomplete,max){
    const input=add(add(passwordFields,'label',label),'input','')
    input.type='password';input.name=name;input.autocomplete=autocomplete;input.maxLength=max;input.required=true
    return input
  }
  const currentPassword=passwordInput('当前密码','current','current-password',1024)
  currentPassword.parentElement.className='password-wide'
  const newPassword=passwordInput('新密码','newPassword','new-password',128)
  const confirmPassword=passwordInput('确认新密码','confirm','new-password',128)
  const passwordSave=add(passwordForm,'button','修改并重新登录','primary');passwordSave.type='submit'
  const passwordFeedback=add(passwordForm,'p','','password-feedback');passwordFeedback.setAttribute('aria-live','polite')
  clearPasswordForm=()=>{passwordForm.reset();passwordFeedback.textContent='';passwordBox.open=false}
  passwordBox.addEventListener('toggle',()=>{if(!passwordBox.open){passwordForm.reset();passwordFeedback.textContent=''}})
  passwordForm.onsubmit=async event=>{
    event.preventDefault();if(passwordSave.disabled)return
    const current=currentPassword.value,next=newPassword.value,confirm=confirmPassword.value
    if(!current||next.length<16||next.length>128||!next.trim()||/[\x00-\x1f\x7f]/.test(next)||next!==confirm){
      passwordFeedback.textContent='请填写当前密码；新密码至少16个字符且两次一致。';return
    }
    passwordSave.disabled=true;passwordFeedback.textContent='正在验证并修改…'
    try{
      const changed=await ui.request('password-change',{current,newPassword:next,confirm})
      if(changed?.ok===true&&changed.relogin===true){clearPasswordForm();ui.completePasswordChange(data.email)}
      else if(passwordForm.isConnected)passwordFeedback.textContent='修改结果无法确认，请退出并尝试使用新密码登录；不要直接重复提交。'
    }catch(e){if(passwordForm.isConnected)passwordFeedback.textContent=e instanceof TypeError?'修改结果无法确认，请退出并尝试使用新密码登录；不要直接重复提交。':e.message;currentPassword.value=''}
    finally{passwordSave.disabled=false}
  }
  action(add(account,'button','退出登录','mobile-logout'),ui.logoutSession)
  const ai=panels.get('ai')
  modelForm(ai,ui,data)
  const b=panels.get('data')
  add(b,'h3','Mac 语音与免打扰')
  add(b,'p','在 Mac 菜单栏打开 NotiVoice 设置，配置本机 Fish Audio 音色引用与运行时段。')
  if(Number.isSafeInteger(data.voiceCatalog?.revision)&&Array.isArray(data.voiceCatalog.entries))voiceCatalogSettings(b,ui,data.voiceCatalog)
  action(add(b,'button','管理设备'),()=>refresh('devices'))
  add(b,'h3','通知保留时间')
  add(b,'p',data.retention?'服务端通知保留 '+data.retention+' 天。':'服务端未开启自动清理。','settings-value')
  select(panels.has(settingsSection)?settingsSection:'account')
}

function voiceCatalogSettings(parent,ui,initial){
  const {add,action,request,refresh}=ui
  const section=add(parent,'section','','settings-value voice-catalog-settings')
  add(section,'h3','统一音色目录')
  add(section,'p','编号与名称由服务端统一管理，Mac 同步。Fish 音色引用只保存在本机。','small-note')
  add(section,'p',initial.mode==='legacy'?'兼容模式：原有连接仍保留历史默认音色。保存统一默认后，所有新旧 Webhook/MCP 省略 voice 均使用同一默认。':'统一默认：#'+initial.default_slot,'small-note')
  const feedback=add(section,'p','','small-note');feedback.setAttribute('aria-live','polite')
  let busy=false
  async function save(payload){
    if(busy)return;busy=true;feedback.textContent='正在保存…'
    section.setAttribute('aria-busy','true');const controls=Array.from(section.querySelectorAll('input,select,button'));for(const control of controls)control.disabled=true
    try{
      const result=await request('voice-catalog',{revision:initial.revision,...payload})
      if(result?.revision===initial.revision+1) await refresh('settings')
      else feedback.textContent='结果无法确认，请刷新检查，不要重复提交。'
    }catch(e){feedback.textContent='保存未确认：'+e.message+'，刷新后检查。'}
    finally{busy=false;section.setAttribute('aria-busy','false');for(const control of controls)control.disabled=false}
  }
  for(const voice of initial.entries){
    const row=add(section,'div','','voice-catalog-row')
    const label=add(row,'label','#'+voice.slot+(voice.available?' · 可调用':' · 待正式启用'))
    const input=add(label,'input','');input.value=voice.name;input.maxLength=40;input.setAttribute('aria-label','音色 '+voice.slot+' 名称')
    const rename=add(row,'button','保存名称');rename.type='button';action(rename,()=>save({action:'rename',slot:voice.slot,name:input.value}))
  }
  const addRow=add(section,'div','','voice-catalog-row')
  const newName=add(addRow,'input','');newName.placeholder='新增音色名称';newName.maxLength=40;newName.setAttribute('aria-label','新增音色名称')
  const addVoice=add(addRow,'button','新增音色');addVoice.type='button';action(addVoice,()=>save({action:'add',name:newName.value}))
  const row=add(section,'div','','voice-catalog-row')
  const select=add(add(row,'label','全局默认音色'),'select','')
  for(const v of initial.entries.filter(x=>x.slot<=3&&x.available)){const opt=add(select,'option','#'+v.slot+' · '+v.name);opt.value=String(v.slot)}
  select.value=String(initial.default_slot)
  const defaultSave=add(row,'button','保存统一默认','primary');defaultSave.type='button'
  action(defaultSave,()=>save({action:'set_default',slot:Number(select.value)}))
  add(section,'p','当前仅 1–3 可调用；4+ 可预留，正式开放待独立设备验收。保存配置不会解锁。','small-note')
  add(section,'p','音色 2/3 未在客户端配置时，可能回退 #1。','small-note')
  const reload=add(section,'button','刷新音色目录');reload.type='button';action(reload,()=>refresh('settings'))
}
