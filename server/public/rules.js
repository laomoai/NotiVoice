const examples = '匹配整句英文固定格式；已知行情、订单、系统事实仅允许内置可信中文原句，改为否定或新增结论将保留原文。{price:number} 提取数字，{symbol:word} 提取无空格标识，{ws} 表示可选空白。输出用 {price} 等占位符，必须按原顺序各出现一次，不是正则或脚本。'
const blankRule=()=>({name:'',enabled:true,match:'',result:'',added:true})
let rememberedSet
export function rulesPage(ui,data) {
  const {list,add,action,request,refresh,tell,clearTell,confirmAction,releaseConfirmed,openAISettings,registerLeave}=ui
  const sets=data.rules||[]
  const shell=add(list,'section','','rule-workspace')
  const intro=add(shell,'header','','rule-workspace-header')
  const heading=add(intro,'div','')
  add(heading,'h2','播报规则库')
  add(heading,'small','选择规则集，编辑单条规则。未匹配时保留原文；不会自动发送通知。')
  const help=add(heading,'details','','rule-help')
  add(help,'summary','规则格式与保护说明')
  add(help,'p','选择规则集，编辑单条规则。未匹配时保留原文；不会自动发送通知。','rule-mobile-guide')
  add(help,'p',examples)
  add(help,'p','同一句匹配多条时，若结果相同取首条，若不同则保留原文、不交 AI。受保护事实未匹配可信模板不使用 AI。发音别名由 Mac 的 Fish 字典负责。')
  const create=add(intro,'button','＋ 新建规则集','primary');create.type='button'
  const mobileBack=add(intro,'button','‹ 返回规则列表','rule-mobile-back');mobileBack.type='button'
  const setList=add(shell,'div','','rule-set-list rule-set-tabs')
  setList.setAttribute('role','tablist');setList.setAttribute('aria-label','规则集')
  const setEmpty=add(shell,'p','还没有规则集。点击新建开始。','rule-set-empty small-note');setEmpty.hidden=true
  const layout=add(shell,'div','','rule-layout')
  layout.id='rule-set-panel';layout.setAttribute('role','tabpanel')
  layout.dataset.mobileView='list'
  const side=add(layout,'aside','','rule-side')
  const rowsHead=add(side,'div','','row')
  add(rowsHead,'h3','规则条目')
  const entryActions=add(rowsHead,'div','','rule-entry-actions')
  const aiRule=add(entryActions,'button','AI 生成规则','primary');aiRule.type='button'
  const addRule=add(entryActions,'button','＋ 手动新增');addRule.type='button'
  const ruleList=add(side,'div','','rule-item-list')
  const right=add(layout,'section','','rule-detail')
  const formHeading=add(right,'div','','rule-detail-heading')
  const title=add(formHeading,'h3','请选择规则集');title.tabIndex=-1
  const revision=add(formHeading,'small','')
  const form=add(right,'div','','rule-card-body')
  const generator=add(form,'section','','rule-generator');generator.hidden=true
  generator.setAttribute('aria-label','AI 生成规则')
  const genHead=add(generator,'div','','row')
  add(genHead,'h3','AI 生成规则 · 仅草稿')
  const genActions=add(genHead,'div','','rule-generator-actions')
  const genEdit=add(genActions,'button','继续修改想法');genEdit.type='button';genEdit.hidden=true
  const genClose=add(genActions,'button','关闭');genClose.type='button'
  const genInputs=add(generator,'div','','rule-generator-inputs')
  add(genInputs,'p','用自己的话描述规则。AI 只生成可编辑草稿，不会自动启用、保存或发送通知。没有示例原文时用系统构造样例校验语法，真实格式仍需测试。','small-note')
  const genIdea=add(add(genInputs,'label','你想让通知怎么处理？'),'textarea','');genIdea.maxLength=300;genIdea.rows=3;genIdea.placeholder='例如：把英文服务器告警转换为简洁中文，保留服务名和数值。'
  const genExamples=add(genInputs,'details','','rule-generator-examples')
  add(genExamples,'summary','可选：提供原文和期望中文')
  const genSample=add(add(genExamples,'label','示例原文'),'textarea','');genSample.rows=2;genSample.maxLength=500;genSample.placeholder='一条不含敏感信息的通知示例'
  const genTarget=add(add(genExamples,'label','期望中文'),'textarea','');genTarget.rows=2;genTarget.maxLength=500;genTarget.placeholder='可选；填写后要求实际规则输出完全一致'
  const genProvider=add(genInputs,'p',data.ai?'已配置 AI：'+data.ai.host+' · '+data.ai.model:'尚未配置 AI，请前往设置 → AI 服务。','small-note')
  const genSettings=add(genInputs,'button','前往 AI 服务设置');genSettings.type='button';genSettings.hidden=!!data.ai
  const genStart=add(genInputs,'button','生成草稿','primary');genStart.type='button';genStart.hidden=!data.ai
  const genStatus=add(generator,'p','','rule-generator-status');genStatus.setAttribute('aria-live','polite')
  const genResult=add(generator,'section','','rule-generator-result');genResult.hidden=true
  const setMeta=add(form,'details','','rule-set-meta')
  const setMetaSummary=add(setMeta,'summary','规则集设置 · 名称与启用')
  const setFields=add(setMeta,'div','','rule-set-fields')
  const name=add(add(setFields,'label','规则集名称'),'input','');name.maxLength=40
  const enabled=add(add(setFields,'label',''),'input','');enabled.type='checkbox';enabled.parentElement.append('启用整套规则')
  enabled.parentElement.className='check-card'
  const card=add(form,'section','','rule-row')
  const test=add(form,'details','','preview rule-preview')
  add(test,'summary','测试草稿规则')
  add(test,'p','测试当前尚未保存的整套规则。不发送通知，不改写历史原文。','small-note')
  const sample=add(add(test,'label','测试原始通知（纯文本）'),'textarea','')
  sample.placeholder='粘贴一条固定通知格式示例';sample.rows=3;sample.maxLength=1000
  const preview=add(test,'button','测试这套规则');preview.type='button'
  const out=add(test,'output','');out.setAttribute('aria-live','polite')
  const footer=add(right,'div','','rule-footer')
  const caption=add(footer,'small','');caption.setAttribute('aria-live','polite')
  const save=add(footer,'button','保存规则集','primary');save.type='button'
  let current,model,index=0,initial='',busy=false,epoch=0,generationTicket=0,generating=false
  const draft=()=>({name:model?.name.trim()||'',enabled:!!model?.enabled,rules:(model?.rules||[]).map(({name,enabled,match,result})=>({name:name.trim(),enabled,match:match.trim(),result:result.trim()}))})
  const dirty=()=>!!model&&JSON.stringify(draft())!==initial
  const mobile=()=>matchMedia('(max-width:680px)').matches
  function markDirty(){
    if(!model)return
    const isNew=!current?.id
    const uses=isNew?0:(data.apps||[]).filter(a=>['webhook','mcp'].includes(a.kind)&&a.rule_set_id===current.id).length
    caption.textContent=(dirty()?'未保存草稿 · ':'')+(isNew?'创建后须在连接中选择才会生效。':'版本 '+current.revision+' · '+uses+' 个连接使用')
    save.disabled=busy
    if(out.textContent)out.textContent='草稿已更改，请重新测试。'
    if(!genResult.hidden){genResult.hidden=true;genStatus.textContent='草稿已更改，请用整套草稿测试；此前样例不再代表当前内容。'}
    epoch++
  }
  async function allowLeave(trigger){
    if(busy)return false
    if(!dirty())return true
    return confirmAction('有未保存的规则集修改。确定放弃吗？','放弃修改',trigger)
  }
  registerLeave?.(allowLeave)
  function renderSetList(focusActive=false){
    setList.replaceChildren()
    function tab(label,set,index,isDraft=false){
      const selected=isDraft?!!model&&!current?.id:current?.id===set.id
      const btn=add(setList,'button','','rule-set-button');btn.type='button';btn.id='rule-set-tab-'+index
      btn.setAttribute('role','tab');btn.setAttribute('aria-controls',layout.id);btn.setAttribute('aria-selected',String(selected));btn.tabIndex=selected?0:-1
      add(btn,'b',label)
      if(!isDraft)add(btn,'small',(set.builtin?'内置':'自定义')+' · '+(set.enabled?'启用':'停用')+' · '+set.rules.length+' 条')
      if(selected)layout.setAttribute('aria-labelledby',btn.id)
      action(btn,async event=>{
        if(isDraft){layout.dataset.mobileView='editor';name.focus();return}
        if(current?.id===set.id)return
        if(await allowLeave(event.currentTarget))loadSet(set,!mobile(),true)
      })
      return btn
    }
    for(const [i,set] of sets.entries())tab(set.name,set,i)
    if(model&&!current?.id)tab('新建规则集 · 草稿',current,'draft',true)
    const active=setList.querySelector('[aria-selected=true]')
    setList.hidden=!active;setEmpty.hidden=!!active
    if(active){
      if(focusActive)active.focus({preventScroll:true})
      active.scrollIntoView({block:'nearest',inline:'nearest'})
    }
  }
  setList.addEventListener('keydown',event=>{
    const tabs=[...setList.querySelectorAll('[role=tab]')]
    const i=tabs.indexOf(event.target)
    if(i<0||!tabs.length)return
    const next={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1}[event.key]
    if(next===undefined)return
    event.preventDefault()
    for(const [j,btn] of tabs.entries())btn.tabIndex=j===next?0:-1
    tabs[next].focus({preventScroll:true});tabs[next].scrollIntoView({block:'nearest',inline:'nearest'})
  })
  setList.addEventListener('focusin',event=>{
    if(event.target.getAttribute('role')!=='tab')return
    for(const btn of setList.querySelectorAll('[role=tab]'))btn.tabIndex=btn===event.target?0:-1
  })
  setList.addEventListener('focusout',event=>{
    if(event.relatedTarget&&setList.contains(event.relatedTarget))return
    for(const btn of setList.querySelectorAll('[role=tab]'))btn.tabIndex=btn.getAttribute('aria-selected')==='true'?0:-1
  })
  function renderRuleList(){
    ruleList.replaceChildren()
    if(!model)return
    for(const [i,rule] of model.rules.entries()){
      const btn=add(ruleList,'button','','rule-item-button');btn.type='button';btn.dataset.ruleIndex=i;btn.setAttribute('aria-current',String(i===index))
      add(btn,'b',String(i+1)+'. '+(rule.name.trim()||'未命名规则'))
      add(btn,'small',rule.enabled?'启用':'停用')
      btn.onclick=()=>{resetGenerator();index=i;layout.dataset.mobileView='editor';renderRuleList();renderRule();if(mobile())title.focus({preventScroll:true});else ruleList.querySelector('[aria-current=true]')?.focus({preventScroll:true})}
    }
    addRule.disabled=aiRule.disabled=model.rules.length>=12
  }
  function updateRuleListLabel(){
    const btn=ruleList.querySelector('[data-rule-index="'+index+'"]')
    const rule=model.rules[index]
    if(btn&&rule){btn.querySelector('b').textContent=String(index+1)+'. '+(rule.name.trim()||'未命名规则');btn.querySelector('small').textContent=rule.enabled?'启用':'停用'}
  }
  function renderRule(){
    card.replaceChildren()
    const rule=model?.rules[index]
    if(!rule){add(card,'p','请选择规则，或新增一条。');return}
    const head=add(card,'div','','row rule-editor-top')
    add(head,'h3','规则 '+(index+1)+' / '+model.rules.length)
    const order=add(head,'div','','rule-order')
    for(const [text,description,direction] of [['↑','上移规则',-1],['↓','下移规则',1]]){
      const btn=add(order,'button',text);btn.type='button';btn.setAttribute('aria-label',description);btn.disabled=index+direction<0||index+direction>=model.rules.length
      btn.onclick=()=>{const next=index+direction;if(next<0||next>=model.rules.length)return;[model.rules[index],model.rules[next]]=[model.rules[next],model.rules[index]];index=next;renderRuleList();renderRule();markDirty()}
    }
    if(rule.added){
      const remove=add(order,'button','移除');remove.type='button'
      remove.onclick=()=>{model.rules.splice(index,1);index=Math.max(0,Math.min(index,model.rules.length-1));renderRuleList();renderRule();markDirty()}
    }
    const identity=add(card,'div','','rule-identity')
    const ruleName=add(add(identity,'label','规则名称'),'input','');ruleName.maxLength=40;ruleName.value=rule.name
    const active=add(add(identity,'label',''),'input','');active.type='checkbox';active.checked=rule.enabled;active.parentElement.append('启用规则');active.parentElement.className='check-card'
    const match=add(add(card,'label','匹配模板'),'textarea','');match.rows=3;match.maxLength=180;match.placeholder='例如 Service {service:word} is down';match.value=rule.match
    const result=add(add(card,'label','中文输出模板'),'textarea','');result.rows=3;result.maxLength=240;result.placeholder='例如 服务{service}不可用。';result.value=rule.result
    for(const [control,key] of [[ruleName,'name'],[active,'enabled'],[match,'match'],[result,'result']]){
      control.oninput=()=>{rule[key]=key==='enabled'?control.checked:control.value;updateRuleListLabel();markDirty()}
    }
  }
  function resetGenerator(){
    generationTicket++
    generator.hidden=true;genInputs.hidden=false;genEdit.hidden=true;genIdea.value=genSample.value=genTarget.value='';genExamples.open=false;genStatus.textContent='';genResult.replaceChildren();genResult.hidden=true
  }
  for(const input of [genIdea,genSample,genTarget])input.oninput=()=>{generationTicket++;genStatus.textContent='';genResult.replaceChildren();genResult.hidden=true}
  genClose.onclick=()=>{resetGenerator();if(mobile())title.focus();else aiRule.focus()}
  action(genSettings,async event=>{if(await allowLeave(event.currentTarget))await openAISettings()})
  function showGeneratorInputs(){genInputs.hidden=false;genEdit.hidden=true;genIdea.focus()}
  genEdit.onclick=showGeneratorInputs
  aiRule.onclick=()=>{
    if(!model||model.rules.length>=12)return
    layout.dataset.mobileView='editor';generator.hidden=false;showGeneratorInputs()
  }
  action(genStart,async event=>{
    if(!model||generating||!data.ai||model.rules.length>=12)return
    const input={idea:genIdea.value.trim(),sample:genSample.value.trim(),target:genTarget.value.trim()}
    if(!input.idea){genStatus.textContent='请填写规则想法。';genIdea.focus();return}
    if(input.target&&!input.sample){genStatus.textContent='请同时填写示例原文。';genExamples.open=true;genSample.focus();return}
    const set=current,snapshot=JSON.stringify(draft()),draftRevision=epoch,ticket=++generationTicket,trigger=event.currentTarget
    const valid=()=>shell.isConnected&&!generator.hidden&&generationTicket===ticket&&epoch===draftRevision&&current===set&&JSON.stringify(draft())===snapshot
    if(!(await confirmAction('仅将你手动填写的规则想法和示例发送至 '+data.ai.host+'（'+data.ai.model+'）。请确认没有敏感信息；不会发送通知、历史原文或自动保存规则。','确认生成',trigger)))return
    if(!valid())return
    // Consent is captured. Release only this accepted confirmation while waiting;
    // draft navigation remains available and the generation request itself stays locked.
    releaseConfirmed?.(trigger)
    generating=true;genStatus.textContent='正在生成并验证规则…';genResult.hidden=true
    try{
      const result=await request('rules-generate',{...input,host:data.ai.host,model:data.ai.model,consent:true})
      if(!result||!valid())return
      const rule=result.rule,p=result.preview
      if(!rule||rule.enabled!==false||typeof rule.name!=='string'||typeof rule.match!=='string'||typeof rule.result!=='string'||
        !p||typeof p.sample!=='string'||typeof p.text!=='string'||typeof p.synthetic!=='boolean'){
        genStatus.textContent='返回格式不正确，没有添加草稿。';return
      }
      if(model.rules.some(r=>r.name.trim().toLowerCase()===rule.name.trim().toLowerCase())){
        genStatus.textContent='当前规则集已有同名规则。请修改想法中的名称，或手动新增。';return
      }
      // Replace a completely untouched placeholder only in a new, unsaved group.
      const blank=!current?.id&&model.rules.length===1&&model.rules[0].added&&['name','match','result'].every(k=>!model.rules[0][k].trim())
      if(blank){model.rules[0]={...rule,added:true};index=0}
      else{if(model.rules.length>=12)return;model.rules.push({...rule,added:true});index=model.rules.length-1}
      renderRuleList();renderRule();markDirty()
      genResult.replaceChildren();add(genResult,'b',p.synthetic?'系统构造的语法校验样例（非实际原文）':'实际填写示例已通过规则匹配')
      add(genResult,'p','原文：'+p.sample);add(genResult,'p','输出：'+p.text)
      add(genResult,'small','仅校验此条规则；请用整套草稿测试检查冲突。')
      genResult.hidden=false;genInputs.hidden=true;genEdit.hidden=false;genStatus.textContent='已添加未启用的规则草稿。检查下方模板，手动启用并保存后才会生效。'
      genResult.scrollIntoView({block:'nearest'})
    }catch(error){if(valid())genStatus.textContent=error.message}
    finally{generating=false;if(shell.isConnected&&!generator.hidden&&!valid()&&genStatus.textContent==='正在生成并验证规则…')genStatus.textContent='规则或输入已切换，旧结果已忽略。请重新生成。'}
  })
  function loadSet(set,openEditor,focusActive=false){
    clearTell();resetGenerator()
    current=set;model={name:set.name||'',enabled:!!set.enabled,rules:(set.rules||[]).map(rule=>({...rule,name:rule.name||'',match:rule.match||'',result:rule.result||'',added:!set.id}))}
    index=0;rememberedSet=set.id;initial=JSON.stringify(draft())
    name.value=model.name;enabled.checked=model.enabled
    setMeta.open=!set.id
    setMetaSummary.textContent='规则集设置 · '+(model.name||'名称与启用')
    title.textContent=set.id?'编辑规则集':'新建规则集'
    revision.textContent=set.id?'已保存版本 v'+set.revision:'新建草稿'
    sample.value='';out.textContent='';test.open=false
    save.textContent=set.id?'保存规则集':'创建规则集'
    layout.dataset.mobileView=openEditor?'editor':'list'
    form.hidden=footer.hidden=rowsHead.hidden=ruleList.hidden=false
    renderSetList(focusActive);renderRuleList();renderRule();markDirty()
  }
  mobileBack.onclick=()=>{resetGenerator();layout.dataset.mobileView='list';(ruleList.querySelector('[aria-current=true]')||setList.querySelector('[aria-selected=true]'))?.focus({preventScroll:true})}
  action(create,async event=>{
    if(model&&!current?.id){layout.dataset.mobileView='editor';name.focus();return}
    if(!(await allowLeave(event.currentTarget)))return
    loadSet({name:'',enabled:true,rules:[blankRule()]},true);name.focus()
  })
  addRule.onclick=()=>{
    if(!model||model.rules.length>=12)return
    resetGenerator();model.rules.push(blankRule());index=model.rules.length-1;layout.dataset.mobileView='editor';renderRuleList();renderRule();markDirty();card.querySelector('input:not([type=checkbox])')?.focus()
  }
  name.oninput=()=>{model.name=name.value;setMetaSummary.textContent='规则集设置 · '+(model.name||'名称与启用');markDirty()}
  enabled.oninput=()=>{model.enabled=enabled.checked;markDirty()}
  action(preview,async()=>{
    const ticket=++epoch,testConfig=draft(),raw=sample.value.trim()
    if(!raw)return tell('请先输入测试通知')
    clearTell();out.textContent='正在预览…'
    let result
    try{result=await request('rules-preview',{...testConfig,sample:raw})}
    catch(e){if(!shell.isConnected||ticket!==epoch)return;out.textContent=e.message;throw e}
    if(!result||!shell.isConnected||ticket!==epoch)return
    if(sample.value.trim()!==raw||JSON.stringify(draft())!==JSON.stringify(testConfig)){out.textContent='内容已更改，请重新测试。';return}
    const label={matched:'匹配 · '+result.rule,none:result.protected?'受保护未匹配 · 原文':'未匹配 · 原文',conflict:'冲突 · 原文',invalid:'事实、数值或规则校验失败 · 原文',private:'敏感通知'}[result.status]||'预览'
    out.textContent=label+'：'+result.text
  })
  sample.oninput=()=>{epoch++;if(out.textContent)out.textContent='原始通知已更改，请重新测试。'}
  action(save,async event=>{
    if(!model||busy)return
    const value=draft(),target=current
    if(target.id&&!(await confirmAction('保存会立即影响使用此规则集的连接。不会发送通知或改写历史原文。继续吗？','确认保存规则',event.currentTarget)))return
    if(target!==current||JSON.stringify(value)!==JSON.stringify(draft()))return
    busy=true
    try{
      const result=await request('rules',target.id?{...value,id:target.id,revision:target.revision}:value)
      if(!result)return
      rememberedSet=result.id;initial=JSON.stringify(draft())
      await refresh('rules');tell(target.id?'规则集已保存。':'规则集已创建，请在连接中选择。')
    }finally{busy=false}
  })
  if(sets.length)loadSet(sets.find(x=>x.id===rememberedSet)||sets[0],false)
  else{form.hidden=footer.hidden=rowsHead.hidden=ruleList.hidden=setList.hidden=true;setEmpty.hidden=false}
}
