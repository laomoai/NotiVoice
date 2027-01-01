import { kinds, engines, brief, settings, chooseSettingsSection } from './workspace.js'
import { showDevices, inviteMac, resetConnection, isConnecting } from './devices.js'
import { rulesPage } from './rules.js'
import { usagePage, chooseUsageSection, updateConnectionExamples } from './usage.js'
const $ = (q) => document.querySelector(q)
const login = $('#login'),
  editor = $('#editor'),
  fields = editor.elements,
  modal = $('#connectionDialog'),
  list = $('#list')
const toast = $('[role=status]')
const confirmDialog = $('#confirmDialog')
let pendingConfirmation, confirmedTrigger, cancelledTrigger
function confirmAction(message, label = '确认', trigger) {
  if (pendingConfirmation || confirmedTrigger || confirmDialog.open || !login.hidden || !trigger?.isConnected) return Promise.resolve(false)
  $('#confirmMessage').textContent = message
  $('#confirmYes').textContent = label
  confirmDialog.returnValue = ''
  return new Promise((resolve) => {
    pendingConfirmation = { resolve, trigger }
    confirmDialog.showModal()
    $('#confirmCancel').focus()
  })
}
function closeConfirmation(value = false) {
  if (!pendingConfirmation) return
  const { resolve, trigger } = pendingConfirmation
  pendingConfirmation = null
  const accepted = value && trigger.isConnected && login.hidden
  if (accepted) confirmedTrigger = trigger
  else cancelledTrigger = trigger
  if (confirmDialog.open) confirmDialog.close()
  resolve(accepted)
}
$('#confirmCancel').onclick = () => closeConfirmation(false)
$('#confirmYes').onclick = () => closeConfirmation(true)
confirmDialog.addEventListener('cancel', (event) => {
  event.preventDefault()
  closeConfirmation(false)
})
confirmDialog.addEventListener('close', () => {
  if (!confirmDialog.open) closeConfirmation(false)
})
confirmDialog.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return
  // Explicit two-button focus wrap; default/Enter remains Cancel until user selects Confirm.
  const cancel = $('#confirmCancel'), yes = $('#confirmYes')
  if (event.shiftKey && document.activeElement === cancel) {
    event.preventDefault(); yes.focus()
  } else if (!event.shiftKey && document.activeElement === yes) {
    event.preventDefault(); cancel.focus()
  }
})
const initialPage = location.hash === '#devices' ? 'devices' : 'inbox'
function loginError(text = '') {
  $('#loginError').textContent = text
  $('#loginError').hidden = !text
}
if (new URLSearchParams(location.search).get('login') === 'failed') {
  loginError('Google 登录未完成，请重试或使用邮箱登录。')
  history.replaceState(null, '', location.pathname + location.hash)
}
let latestUsageCatalog
let config = {},
  prefixEdited = false, connectionTab = 'basic', initialDraft = '', savingConnection = false
let page = initialPage, connectionKind = 'webhook',
  selected,
  timer,
  previewTimer,
  previewVersion = 0,
  version = 0, leaveGuard, connectionEpoch = 0, sessionEpoch = 0
const pendingRotations=new Set(),rotationNeedsRead=new Map(),testSendStates=new Map()
function tell(message) {
  clearTimeout(timer)
  if(modal.open){editor.querySelector('footer').prepend(toast);toast.classList.remove('inline-feedback')}
  else {
    toast.classList.add('inline-feedback')
    const target=page==='settings'?list.querySelector('.settings-panel:not([hidden])'):page==='rules'?list.querySelector('.rule-footer:not([hidden])'):null
    if(target?.getClientRects().length)target.append(toast);else if(login.hidden)$('#workspace').insertBefore(toast,list);else document.body.prepend(toast)
  }
  toast.textContent = message
  toast.hidden = false
  timer = setTimeout(() => (toast.hidden = true), 3500)
}
function clearTell(){clearTimeout(timer);toast.hidden=true}
function showSession(active) {
  const wasSignedIn = !$('#workspace').hidden
  login.hidden = active
  for (const item of ['nav', '#logout', '#webVersion', '#workspace']) $(item).hidden = !active
  if (!active) {
    closeConfirmation(false)
    resetConnection()
    clearTimeout(previewTimer)
    previewVersion++
    modal.close()
    connectionEpoch++
    clearTell()
    list.replaceChildren()
    selected = null
    initialDraft = '';leaveGuard=null;sessionEpoch++;testSendStates.clear()
    editor.reset()
    $('#address input').value = ''
    $('#credential input').value = ''
    config = {};latestUsageCatalog=undefined
    $('output').textContent = ''
    login.reset()
    $('#loginNotice').hidden=true;$('#loginNotice').textContent=''
    if (wasSignedIn) {
      loginError()
      loadLoginOptions()
    }
    document.title='NotiVoice · 登录'
    login.elements.email.focus()
  }
}
async function request(path, body) {
  const response = await fetch(
    '/web/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  )
  if (response.status === 401 && path !== 'login') {
    showSession(false)
    return null
  }
  if(!response.ok&&path==='brief'){
    const reason=await response.json().catch(()=>null)
    const messages={brief_invalid_scope:'来源范围不正确或已变化，请重新选择。未发送新的分析请求。',brief_invalid_range:'请选择非未来的有效时间范围，最多31天。',brief_range_too_large:'所选时间段通知过多，请缩小范围。未发送。',brief_sensitive:'本次问题、来源或资料可能含敏感信息，请调整范围或使用本地摘要。',brief_model_unconfigured:'当前模型未配置或不可用。请使用本地摘要。',brief_scope_changed:'本次授权或来源已变化，结果不可用；请重新选择并确认，不会自动重试。',rate_limited:'操作过于频繁，请稍后再试。'}
    throw Error(messages[reason?.error]||'无法确认本次结果；不会自动重试。')
  }
  if(!response.ok&&path==='model-test'&&[400,403,409,429].includes(response.status)){
    const message={400:'本次测试未返回有效结果，配置可能已变化或繁忙。请重新进入设置核验，不会自动重试。',403:'本次测试未获授权，请重新进入设置核验。',409:'所选配置的版本已变化，本次测试结果不可用。请重新进入设置核验，不会自动重试。',429:'测试频率过高，请稍后重新进入设置。'}[response.status]
    const error=new Error(message);error.modelTestRejected=true;throw error
  }
  if (!response.ok && path === 'apps' && response.status === 409)
    throw Error('已有同类型的同名连接，请换一个名称。')
  if(!response.ok&&path==='voice-catalog'){
    const reason=await response.json().catch(()=>null)
    const hints={voice_catalog_conflict:'目录已变化，请刷新后再保存',duplicate_voice_name:'音色名称已存在',voice_catalog_full:'最多支持32个音色编号',invalid_voice_default:'默认音色限兼容编号 1–3',invalid_voice_catalog:'请检查音色编号及名称',rate_limited:'操作过于频繁'}
    throw Error(hints[reason?.error]||'未获得音色目录保存回执')
  }
  if(!response.ok&&path==='password-change'){
    const reason=await response.json().catch(()=>null)
    const messages={
      invalid_password_change:'请填写当前密码、新密码和确认密码；新密码至少16个字符且两次一致。',
      current_password_invalid:'当前密码不正确。',
      password_conflict:'新密码不能与当前/初始密码或已有访问凭据相同。',
      password_change_failed:'密码未修改，请稍后再试。',
      rate_limited:'尝试过于频繁，请稍后再试。',
    }
    throw Error(messages[reason?.error]||'修改结果无法确认，请退出并尝试使用新密码登录；不要直接重复提交。')
  }
  if(!response.ok&&path==='rules-generate'){
    const reason=await response.json().catch(()=>null)
    const messages={
      invalid_rule_generate:'请填写规则想法；如果提供期望中文，也要填写示例原文。',
      sensitive_rule_generate:'输入可能含敏感信息，已禁止发送给 AI。请用无敏感的合成示例，或手动新增。',
      rule_model_unconfigured:'尚未配置 AI，请前往设置 → AI 服务。',
      rule_model_changed:'AI 配置已变化，请重新进入规则库确认服务商后再生成。',
      rule_model_busy:'已有规则生成请求在处理中，请等待结果。',
      rule_generation_failed:'生成未成功，服务可能暂不可用。请检查 AI 设置或手动新增。',
      invalid_generated_rule:'AI 没有返回符合现有规则语法的草稿，请补充具体示例或手动新增。',
      generated_rule_not_matched:'生成的规则未通过实际匹配、数值或保护事实校验，没有添加草稿。',
      generated_rule_target_mismatch:'实际输出与期望中文不一致，没有添加草稿。',
      rate_limited:'生成请求过于频繁，请稍后再试。',
    }
    throw Error(messages[reason?.error]||'生成未成功，没有添加草稿。')
  }
  if (!response.ok && (path === 'rules' || path === 'rules-preview')) {
    if(response.status===409)throw Error('此规则集已在其他页面更新，请重新进入规则库再编辑。')
    if(response.status===413)throw Error('规则集过大，请拆成两套。')
    if(response.status===429)throw Error('请求过于频繁，请稍后重试。')
    const reason=await response.json().catch(()=>null)
    throw Error(typeof reason?.message==='string'?reason.message:'规则格式或测试内容不正确。')
  }
  if (!response.ok && path === 'preview' && response.status === 413)throw Error('原始通知过大，请精简到服务端请求限制内。')
  if (!response.ok && path === 'preview' && response.status === 400){
    const reason=await response.json().catch(()=>null)
    throw Error(reason?.error==='invalid_voice'?'voice 必须是当前可用的音色整数编号，或省略此字段。':'请检查原始通知格式：无法提取可播报文字，或内容超出 1000 字。')
  }
  if (!response.ok)
    throw Error(
      path === 'login' && [400,401,403].includes(response.status)
        ? '邮箱或密码有误，请重新输入。'
        : {
            401: '请重新登录',
            429: '请求过于频繁，请稍后重试',
            400: '请检查名称和通知内容，播报限 1000 字',
          }[response.status] || '操作失败，请稍后重试',
    )
  return response.json()
}
function action(button, handler) {
  button.onclick = async (event) => {
    if (button.disabled) return
    const restoreFocus = document.activeElement === button
    const connectionTicket = modal.contains(button) ? connectionEpoch : null
    button.disabled = true
    try {
      await handler(event)
    } catch (e) {
      if(connectionTicket===null||connectionCurrent(connectionTicket))tell(e.message)
    } finally {
      button.disabled = false
      if (confirmedTrigger === button) confirmedTrigger = null
      const cancelled = cancelledTrigger === button
      if (cancelled) cancelledTrigger = null
      if (button.isConnected && button.getClientRects().length && !confirmDialog.open &&
          (cancelled || (restoreFocus && document.activeElement === document.body)))
        button.focus({ preventScroll: true })
    }
  }
}
function add(parent, tag, text, cls = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  parent.append(node)
  return node
}
function render(data) {
  const inbox = page === 'inbox'
  latestUsageCatalog=data.voiceCatalog
  const running=data.runtimeVersion?.version
  $('#webVersion').textContent=typeof running==='string'&&/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(running)?'Web V'+running:'Web 版本未核验' 
  if(modal.open)updateConnectionExamples(latestUsageCatalog)
  config = { ai: data.ai, rules: data.rules || [], capabilities:data.capabilities||{} }
  $('#add').hidden = !['inbox', 'connections'].includes(page)
  $('#add').disabled=false
  $('#add').textContent=page==='connections'?('＋ 新增 '+({webhook:'Webhook',mcp:'MCP'}[connectionKind])):'＋ 连接应用'
  $('#workspace h1').textContent = $('#' + page).textContent
  document.title='NotiVoice · '+$('#workspace h1').textContent
  for (const button of document.querySelectorAll('nav button'))
    button.setAttribute('aria-current', button.id === page)
  list.replaceChildren()
  leaveGuard=null
  const ui = { list, add, action, request, refresh, tell, clearTell, confirmAction, releaseConfirmed:trigger=>{if(confirmedTrigger===trigger)confirmedTrigger=null}, openAISettings:()=>{chooseSettingsSection('ai');return refresh('settings')}, completePasswordChange:email=>{
    version++;showSession(false);login.elements.email.value=email||'';login.elements.password.value=''
    loginError();$('#loginNotice').textContent='密码已修改，所有网页会话已退出。请使用新密码重新登录。';$('#loginNotice').hidden=false;login.elements.password.focus()
  }, logoutSession, devices: data.devices,registerLeave:fn=>{leaveGuard=fn} }
  if (page === 'usage') return usagePage(ui, {voiceCatalog:latestUsageCatalog,capabilities:data.capabilities})
  if (page === 'brief') return brief(ui, data)
  if (page === 'rules') return rulesPage(ui, data)
  if (page === 'settings') return settings(ui, data)
  if (inbox) {
    if (!data.devices.length || isConnecting()) inviteMac(ui)
  }
  if (page === 'devices') return showDevices(ui)
  let content=list
  if(!inbox){
    const group=add(list,'div','','connection-type-nav');group.setAttribute('role','tablist');group.setAttribute('aria-label','接收方式')
    const types=[['webhook','Webhook','外部应用 HTTP 通知'],['mcp','MCP','AI 助手调用 notify']]
    for(const [i,[kind,label,desc]] of types.entries()){
      const btn=add(group,'button','','connection-type-tab');btn.type='button';btn.id='type-'+kind;btn.setAttribute('role','tab');btn.setAttribute('aria-selected',String(kind===connectionKind));btn.tabIndex=kind===connectionKind?0:-1;btn.setAttribute('aria-controls','type-content');add(btn,'b',label);add(btn,'small',desc)
      const choose=()=>{if(connectionKind!==kind)clearTell();connectionKind=kind;render(data);document.getElementById('type-'+kind)?.focus()}
      btn.onclick=choose;btn.onkeydown=event=>{const next={ArrowLeft:(i+1)%2,ArrowRight:(i+1)%2,Home:0,End:1}[event.key];if(next===undefined)return;event.preventDefault();if(connectionKind!==types[next][0])clearTell();connectionKind=types[next][0];render(data);document.getElementById('type-'+connectionKind)?.focus()}
    }
    const mc=data.capabilities?.mcp
    const status=connectionKind==='mcp'?mcpStatus(mc):'可管理应用 Webhook 地址 · 实际接收以通知回执为准'
    const intro=add(list,'div','','connection-kind-intro');add(intro,'b',status)
    add(intro,'p',connectionKind==='webhook'?'外部程序使用专属地址发送文本或 JSON。':'为支持远程 MCP 的 AI 助手设置独立令牌，只提供 notify 通知能力。')
    content=add(list,'div','','connection-type-content');content.id='type-content';content.setAttribute('role','tabpanel');content.setAttribute('aria-labelledby','type-'+connectionKind)
  }
  const items = inbox ? data.messages : data.apps.filter(app=>app.kind===connectionKind)
  if (!items.length) {
    const empty = add(content, 'div', '', 'empty')
    add(empty,'h2',inbox?(data.apps.some(a=>['webhook','mcp'].includes(a.kind))?'等待第一条通知':'连接你的第一个应用'):'暂无'+({webhook:'Webhook',mcp:'MCP'}[connectionKind])+'连接')
    add(
      empty,
      'p',
      inbox?(data.apps.some(a=>['webhook','mcp'].includes(a.kind))?'前往「我的连接」查看接入方式。收到通知后将在这里显示。':'前往「我的连接」添加应用。'):'点击右上角新增，为此类型创建独立连接。',
    )
  }
  if(!inbox&&items.length){
    const tableHead=add(content,'div','','connection-list-heading');tableHead.setAttribute('aria-hidden','true')
    for(const text of ['连接名称 / 内容处理','状态','操作'])add(tableHead,'small',text)
  }
  for (const item of items) {
    const row = add(content, 'article', '',inbox?'notification-row':'connection-row')
    if(!inbox){row.dataset.connectionId=item.id;row.classList.toggle('connection-selected',selected?.id===item.id)}
    const name = inbox ? item.title || 'HTTP API' : item.name
    add(row, 'i', Array.from(name)[0].toUpperCase())
    const cell = add(row, 'div', '')
    add(cell, 'b', name)
    if (inbox) {
      add(
        cell,
        'small',
        '　' +
          new Date(item.created_at).toLocaleString('zh-CN') +
          ' · ' +
          (engines[item.engine] || '原文'),
      )
      if (item.text !== name) add(cell, 'p', item.text)
      if(item.rule_info){
        try{
          const rule=JSON.parse(item.rule_info)
          if(rule.set_name&&rule.name)add(cell,'small','规则 · '+rule.set_name+' / '+rule.name+' · v'+rule.revision)
          else if(rule.status==='conflict')add(cell,'small','规则冲突 · 已保留原文')
          else if(rule.status==='invalid')add(cell,'small','规则校验失败 · 已保留原文')
          else if(rule.status==='protected')add(cell,'small','受保护事实未匹配可信规则 · 已保留原文')
        }catch{/* old/corrupt optional metadata never blocks inbox */}
      }
      const receipts = JSON.parse(item.receipts || '[]')
      if (receipts.length) {
        const details = add(cell, 'details', '')
        add(details, 'summary', '设备回执 · ' + receipts.length)
        for (const r of receipts)
          add(
            details,
            'p',
            r.device + ' · ' + (r.status === 'played' ? '已播报' : '已接收'),
          )
      }
      if (item.content !== item.text) {
        const details = add(cell, 'details', '')
        add(details, 'summary', '查看原文')
        add(details, 'p', item.content)
      }
      add(row, 'span', item.status, item.status === '已播报' ? '' : 'muted')
    } else {
      add(
        cell,
        'p',
        kinds[item.kind] +
          ' · ' +
          (item.prefix || '无前缀'),
      )
      add(
        row,
        'span',
        item.enabled ? (item.muted ? '仅记录' : '已启用') : '已暂停',
        item.enabled ? '' : 'muted',
      )
      add(
        cell,
        'small',
        item.last_received
          ? '上次收到 · ' + new Date(item.last_received).toLocaleString('zh-CN')
          : '等待首次接收',
      )
      const rule=connectionRuleLabel(item,data.rules||[])
      add(cell,'small','内容处理 · '+rule+(item.use_ai?' · AI 已允许':''),'connection-rule-summary')
      action(add(row, 'button', '管理'), async()=>{
        if(pendingRotations.has(item.id))return tell('此连接正在更换凭证，请等待回执后再打开。')
        if(rotationNeedsRead.has(item.id)){await refresh('connections');return}
        edit(item)
      })
    }
  }
}
async function refresh(next = page, background = false) {
  const current = ++version
  const rotationReadTickets=[...rotationNeedsRead].filter(([id])=>!pendingRotations.has(id))
  try {
    const data = await request('state')
    if (current !== version || !data) return
    showSession(true)
    for(const [id,ticket] of rotationReadTickets)if(!pendingRotations.has(id)&&rotationNeedsRead.get(id)===ticket)rotationNeedsRead.delete(id)
    if(page!==next)clearTell()
    page = next
    if (!background || (!confirmDialog.open && !confirmedTrigger && !list.querySelector('details[open]'))) render(data)
  } catch (e) {
    tell(e.message)
  }
}
function draft() {
  return {
    id: selected?.id,
    kind: fields.kind.value,
    muted: fields.muted.checked,
    use_ai: fields.use_ai.checked,
    instruction: fields.instruction.value.trim(),
    name: fields.name.value.trim(),
    prefix: fields.prefix.value.trim(),
    enabled: fields.enabled.checked,
    translate: fields.rule_set_id.value === '__legacy__' && !!selected?.translate,
    rule_set_id: fields.rule_set_id.value==='__legacy__'?null:fields.rule_set_id.value,
  }
}
function repeatedVoiceSelector(raw, rootOnly = false) {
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
const availableVoiceSlots=()=>latestUsageCatalog?.entries?.filter(x=>x.available).map(x=>x.slot)??[1,2,3]
function previewInput() {
  const raw=fields.sample.value,kind=fields.kind.value
  if(!raw.trim())return null
  if(kind==='webhook')return raw
  if(kind!=='mcp')throw Error('此连接类型不支持预览。')
  let text=raw,voice
  if(/^\s*[{[]/.test(raw)){
    let object
    try{object=JSON.parse(raw)}catch{throw Error('JSON 格式不正确，请检查后重试。')}
    if(!object||typeof object!=='object'||Array.isArray(object))throw Error('MCP 需粘贴对象或纯文本。')
    if(repeatedVoiceSelector(raw))throw Error('voice 不能重复指定。')
    const isRPC=Object.prototype.hasOwnProperty.call(object,'jsonrpc')
    const validRPC=object.jsonrpc==='2.0'&&['number','string'].includes(typeof object.id)&&object.method==='tools/call'&&object.params?.name==='notify'
    const args=isRPC?(validRPC?object.params.arguments:null):object
    if(!args||typeof args.text!=='string'||!args.text.trim()||args.text.length>1000||Object.keys(args).some(k=>!['text','event_id','voice'].includes(k))||(args.event_id!==undefined&&(typeof args.event_id!=='string'||!args.event_id.trim()||args.event_id.length>128))||(Object.hasOwn(args,'voice')&&!availableVoiceSlots().includes(args.voice)))throw Error('MCP 需包含有效的 notify text；event_id 可选，voice 可选当前可用的整数编号。')
    text=args.text.trim()
    voice=args.voice
  }
  if(text.length>1000)throw Error('MCP 正文最多 1000 字。')
  return JSON.stringify({text:text.trim(),voice})
}
function previewSettings() {
  const kind = fields.kind.value
  $('#sampleHint').textContent = {
    webhook: '粘贴 Webhook 纯文本或原始 JSON，按实际接收的内容提取规则处理。',
    mcp: '粘贴 notify 的纯文本、含 text 的 JSON 参数，或完整 notify JSON-RPC 请求。',
  }[kind]
  $('#prompt').hidden = $('#remote').hidden = !fields.use_ai.checked || !config.ai
  $('#deliveryHint').textContent = !fields.enabled.checked
    ? '当前暂停接收，以下仅展示内容。'
    : fields.muted.checked
      ? '当前仅记录，不自动播报。'
      : '按当前连接设置处理，不会实际播放。'
}
async function runPreview(remote, current) {
  try {
    const sample = previewInput()
    if (!sample) {
      $('output').textContent = '粘贴原始通知后显示处理结果。'
      return
    }
    if (!modal.open || current !== previewVersion) return
    const config = draft()
    const result = await request('preview', {
      ...config,
      name: config.name || '预览',
      translate: config.translate,
      remote,
      sample,
    })
    if (current === previewVersion && modal.open && result) {
      $('output').textContent = (engines[result.engine] || '处理结果') + ' · ' + result.text
      $('#matchedRuleHint').textContent = result.rule
        ? '匹配：'+result.rule.set_name+' / '+result.rule.name+' · v'+result.rule.revision
        : result.rule_status==='conflict'?'规则冲突，保留原文，不使用 AI。'
        : result.rule_status==='invalid'?'规则、事实或数字校验失败，保留原文，不使用 AI。'
        : result.rule_status==='protected'?'受保护事实未匹配可信规则，保留原文，不使用 AI。'
        : result.rule_status==='none'?'未匹配或未启用固定规则。':''

      if (result.engine === 'private') $('#deliveryHint').textContent = '检测到敏感内容，仅供查看，不会自动播报。'
      else if (config.use_ai && !remote) $('#deliveryHint').textContent += ' 目前仅展示本地规则结果；使用 AI 请手动确认。'
      if (Number.isSafeInteger(result.voice_slot)&&result.voice_slot>0) $('#deliveryHint').textContent += ' 本条音色 '+result.voice_slot+'。'
    }
  } catch (e) {
    if (current === previewVersion && modal.open) $('output').textContent = e.message
  }
}
function preview() {
  previewSettings()
  clearTimeout(previewTimer)
  const current = ++previewVersion
  $('#matchedRuleHint').textContent=''
  $('output').textContent = fields.sample.value.trim() ? '正在预览…' : '粘贴原始通知后显示处理结果。'
  if (connectionTab === 'test' && fields.sample.value.trim()) previewTimer = setTimeout(() => runPreview(false, current), 180)
}
function connectionRuleLabel(app,rules){
  if(!app)return '保留原文'
  const id=app.rule_set_id==null?(app.translate?'market-v1':''):app.rule_set_id
  return id?rules.find(x=>x.id===id)?.name||'规则集不可用':'保留原文'
}
function updateRuleHint(){
  const id=fields.rule_set_id.value
  const selectedSet=(config.rules||[]).find(x=>x.id===id)
  $('#ruleSelectionHint').textContent=id==='__legacy__'
    ? (selected?.translate?'当前连接继续使用 '+connectionRuleLabel(selected,config.rules||[])+' 的原有固定版本，修改其他设置不会改变其行为。':'当前连接继续保留原文，修改其他设置不会改变其行为。')
    : id===''?'不启用固定规则；默认保留原文。'
    : selectedSet?.enabled?'使用所选规则集的当前启用规则。'
    : selectedSet?.invalid||!selectedSet?'规则集不可用，保留原文，不使用 AI。':'所选规则集已停用；默认原文，连接已启用 AI 时可兜底。'
}
function populateRuleOptions(app){
  const select=fields.rule_set_id
  select.replaceChildren()
  const current=app?.rule_set_id==null && app ? '__legacy__' : app?.rule_set_id??''
  const options=[['','保留原文'],...(config.rules||[]).map(x=>[x.id,x.name+(x.enabled?'':' · 已停用')])]
  if(current==='__legacy__')options.unshift(['__legacy__',connectionRuleLabel(app,config.rules||[])+' · 当前连接配置'])
  for(const [id,name] of options){
    const option=document.createElement('option');option.value=id;option.textContent=name;select.append(option)
  }
  if(![...select.options].some(x=>x.value===current)){
    const option=document.createElement('option');option.value=current;option.textContent='原规则集不可用';select.append(option)
  }
  select.value=current;updateRuleHint()
}
function showConnectionTab(tab,focus=false){
  connectionTab=tab
  for(const button of document.querySelectorAll('.connection-tabs [role=tab]')){
    const active=button.dataset.tab===tab
    button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1
    if(active&&focus)button.focus()
    document.getElementById(button.getAttribute('aria-controls')).hidden=!active
  }
  $('#connectionBody').scrollTop=0
  if(tab==='test')preview()
  else {clearTimeout(previewTimer);previewVersion++}
}
for(const button of document.querySelectorAll('.connection-tabs [role=tab]')){
  button.onclick=()=>showConnectionTab(button.dataset.tab)
  button.addEventListener('keydown',event=>{
    const tabs=['basic','processing','test'],i=tabs.indexOf(button.dataset.tab)
    const next={ArrowLeft:tabs[(i+2)%3],ArrowRight:tabs[(i+1)%3],Home:tabs[0],End:tabs[2]}[event.key]
    if(next){event.preventDefault();showConnectionTab(next,true)}
  })
}
function connectionDirty(){return !!initialDraft && initialDraft!==JSON.stringify(draft())}
function updateConnectionDirty(){ $('#connectionDirty').textContent=connectionDirty()?'有未保存的修改':'' }
async function requestCloseConnection(trigger){
  if(savingConnection)return
  if(connectionDirty()&&!(await confirmAction('还有未保存的连接设置。确定放弃修改吗？','放弃修改',trigger)))return
  modal.close()
}
modal.addEventListener('keydown',event=>{
  if(event.key!=='Tab'||confirmDialog.open)return
  const selectors='button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),summary'
  const elements=[...modal.querySelectorAll(selectors)].filter(el=>el.tabIndex>=0&&el.getClientRects().length)
  if(!elements.length)return
  const first=elements[0],last=elements.at(-1)
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
})
modal.addEventListener('cancel',async event=>{
  event.preventDefault()
  const trigger=$('#close')
  await requestCloseConnection(trigger)
  if(confirmedTrigger===trigger)confirmedTrigger=null
  if(cancelledTrigger===trigger)cancelledTrigger=null
})
// The drawer has a deliberate light-dismiss affordance, with the same
// unsaved-draft and save-in-flight guard as its existing explicit close button.
let drawerBackdropPointer=null
function drawerOutside(event){
  if(event.target!==modal)return false
  const r=modal.getBoundingClientRect()
  return event.clientX<r.left||event.clientX>=r.right||event.clientY<r.top||event.clientY>=r.bottom
}
modal.addEventListener('pointerdown',event=>{
  drawerBackdropPointer=event.isPrimary&&event.button===0&&drawerOutside(event)?event.pointerId:null
})
modal.addEventListener('pointercancel',()=>{drawerBackdropPointer=null})
modal.addEventListener('click',event=>{
  const startedOutside=drawerBackdropPointer!==null
  drawerBackdropPointer=null
  if(!startedOutside||!drawerOutside(event)||event.detail===0||confirmDialog.open)return
  event.preventDefault();event.stopPropagation()
  $('#close').click()
})
function updateSaveButton(){
  $('#save').disabled=savingConnection
}
function mcpStatus(cap){
  return cap?.status==='verified'&&cap.verified===true&&cap.public_enabled===true?'公网已验证':cap?.status==='ready_unverified'&&cap.public_enabled===true?'已发布 · 公网尚未验收':'公网待发布或状态未核'
}
function address(app) {
  const kind = fields.kind.value
  const mcp = kind === 'mcp'
  updateRuleHint()
  $('#address').hidden = !app
  $('#cp-basic').insertBefore($('#address'),fields.name.parentElement)
  $('#address').open = !!app && mcp
  $('#revealAddress').hidden = kind !== 'webhook' || !app
  $('#receiver').type = kind === 'webhook' ? 'password' : 'text'
  $('#revealAddress').textContent = '显示地址'
  $('#revealAddress').setAttribute('aria-pressed','false')
  $('#send').hidden = !app?.enabled || kind !== 'webhook'
  $('#send').disabled=false
  updateSendLabel()
  $('#realSendSection').hidden = kind!=='webhook'
  $('#webhookExample').hidden = !app || kind!=='webhook'
  $('#mcpExamples').hidden = !app || !mcp
  $('#mcpListDetails').open = false
  $('#connectionVoiceHint').hidden = !app
  updateConnectionExamples(latestUsageCatalog)
  $('#credential').hidden = !mcp
  $('#address label').textContent = mcp ? 'MCP 服务地址' : '专属 Webhook 地址'
  $('#address input').value = !app?'':mcp?location.origin+'/mcp':location.origin+'/h/'+app.secret
  $('#credential input').value = app && mcp ? app.secret : ''
  $('#copy').disabled=false
  $('#rotate').disabled=false
  $('#rotate').textContent = mcp ? '更换令牌' : '更换地址'
  $('#addressHint').textContent = mcp
    ? '使用 Bearer 令牌，仅允许 notify 发送通知。'
    : '请勿公开此地址，更换后旧地址失效。'
  $('#hint').textContent = mcp
    ? '支持远程 MCP 和 Bearer · '+mcpStatus(config.capabilities.mcp)
    : '同一应用的不同提醒共用一个地址。'
  updateSaveButton()
  $('#save').textContent = app ? '保存设置' : mcp ? '保存并生成令牌' : '保存并生成地址'
}
function connectionCurrent(ticket){return modal.open && ticket===connectionEpoch}
function edit(app, kind=connectionKind) {
  connectionEpoch++
  clearTell()
  selected = app
  for(const row of list.querySelectorAll('[data-connection-id]'))row.classList.toggle('connection-selected',row.dataset.connectionId===app?.id)
  prefixEdited = false
  fields.kind.value = app?.kind ?? kind
  connectionKind=fields.kind.value
  const typeLabel={webhook:'Webhook',mcp:'MCP'}[fields.kind.value]
  $('#heading').textContent = app ? '管理 '+typeLabel+' 连接' : '新增 '+typeLabel+' 连接'
  $('#connectionKindLabel').textContent=typeLabel
  populateRuleOptions(app)
  address(app)
  fields.muted.checked = !!app?.muted
  fields.name.value = app?.name ?? ''
  fields.prefix.value = app?.prefix ?? ''
  fields.enabled.checked = !!(app?.enabled ?? true)
  fields.use_ai.checked = !!app?.use_ai
  fields.use_ai.disabled = !config.ai
  $('#aiOption').hidden = $('#aiHint').hidden = false
  fields.instruction.value = app?.instruction || ''
  $('#aiHint').textContent = config.ai
    ? '开启后，消息正文与偏好可发送至 ' + config.ai.host + '。'
    : '尚未配置模型，请查看设置。'
  if (!modal.open || !app) fields.sample.value = ''
  updateSendLabel()
  if (!modal.open) modal.showModal()
  showConnectionTab('basic')
  initialDraft=JSON.stringify(draft());updateConnectionDirty()
  ;(app&&fields.kind.value==='mcp'?$('#copy'):fields.name).focus({preventScroll:true})
  preview()
}
// Copy only credential-free templates: addresses and tokens are deliberately separate.
for (const [buttonId, preId] of [
  ['copyWebhookCurl','webhookCurl'],
  ['copyMcpListCurl','mcpListCurl'],
  ['copyMcpNotifyCurl','mcpNotifyCurl'],
]) {
  action($('#'+buttonId), async () => {
    const ticket=connectionEpoch
    try {
      await navigator.clipboard.writeText($('#'+preId).textContent)
      if(connectionCurrent(ticket))tell('已复制示例，请替换占位符')
    } catch {
      if(connectionCurrent(ticket))tell('复制示例失败，请手动选中代码复制。')
    }
  })
}
action($('#openUsageDoc'), async event=>{
  const target=fields.kind.value
  await requestCloseConnection(event.currentTarget)
  if(modal.open)return
  chooseUsageSection(target)
  await refresh('usage')
  $('#usage').focus({preventScroll:true})
})
action($('#copyKey'), async () => {
  const ticket=connectionEpoch
  try{await navigator.clipboard.writeText($('#credential input').value);if(connectionCurrent(ticket))tell('已复制令牌')}catch{if(connectionCurrent(ticket))tell('复制令牌失败，请使用支持剪贴板的浏览器重试。')}
})
action($('#remote'), async (event) => {
  if (!fields.use_ai.checked || !fields.sample.value.trim()) return
  const sample = fields.sample.value, settings = JSON.stringify(draft())
  if (!(await confirmAction('将当前原始通知及播报偏好交由已配置的 AI 服务处理。不会发送通知或播放声音。继续吗？', '用 AI 预览', event.currentTarget))) return
  if (!modal.open || !fields.use_ai.checked || fields.sample.value !== sample || JSON.stringify(draft()) !== settings) return
  clearTimeout(previewTimer)
  const current = ++previewVersion
  $('output').textContent = 'AI 正在处理…'
  await runPreview(true, current)
})
modal.addEventListener('close', () => {
  drawerBackdropPointer=null
  if (!modal.open) {
    connectionEpoch++
    if(modal.contains(toast))clearTell()
    clearTimeout(previewTimer)
    previewVersion++
    fields.sample.value = ''
    $('#receiver').value = ''; $('#credential input').value = ''; initialDraft=''; selected=null
    for(const row of list.querySelectorAll('.connection-selected'))row.classList.remove('connection-selected')
    $('output').textContent = ''
  }
})
function updateSendLabel(){
  const state=selected?testSendStates.get(JSON.stringify([selected.id,fields.sample.value])):null
  $('#send').textContent=state==='pending'?'正在等待回执':state==='unknown'?'结果待核 · 不重复发送':state==='accepted'?'已接收 · 不重复发送':'发送测试通知'
}
editor.oninput = () => { updateRuleHint(); updateConnectionDirty(); updateSendLabel();preview() }
fields.rule_set_id.onchange=()=>{updateRuleHint();updateConnectionDirty();preview()}
fields.prefix.oninput = () => {
  prefixEdited = true
}
fields.name.oninput = () => {
  if (!selected && !prefixEdited)
    fields.prefix.value = fields.name.value.trim()
      ? '来自 ' + fields.name.value.trim() + ' 的提醒'
      : ''
}
editor.onsubmit = async (event) => {
  event.preventDefault()
  if(savingConnection||$('#save').disabled)return
  savingConnection=true;updateSaveButton()
  try {
    const creating = !selected
    const saved = await request('apps', draft())
    if (!saved) return
    if (creating) {edit(saved);$('#address').open=true;$('#copy').focus({preventScroll:true})}
    else {initialDraft='';modal.close()}
    await refresh('connections')
    if(!creating)document.getElementById('type-'+connectionKind)?.focus({preventScroll:true})
    tell(creating ? '已生成，请复制到应用中' : '已保存')
  } catch (e) {
    tell(e.message)
  } finally {
    savingConnection=false;updateSaveButton()
  }
}
editor.addEventListener('invalid',event=>{if(event.target.closest('#cp-basic'))showConnectionTab('basic')},true)
action($('#revealAddress'),()=>{const input=$('#receiver');const show=input.type==='password';input.type=show?'text':'password';$('#revealAddress').textContent=show?'隐藏地址':'显示地址';$('#revealAddress').setAttribute('aria-pressed',String(show))})
action($('#copy'), async () => {
  const input = $('#address input'), ticket=connectionEpoch
  try {
    await navigator.clipboard.writeText(input.value)
    if(connectionCurrent(ticket))tell('已复制地址')
  } catch {
    if(!connectionCurrent(ticket))return
    if(input.type==='password')return tell('复制地址失败。如确有需要，请先点击显示地址，再手动复制。')
    input.select();tell('已选中地址，请手动复制')
  }
})
action($('#rotate'), async (event) => {
  const target = selected, ticket=connectionEpoch
  if(connectionDirty())return tell('请先保存修改，再更换凭据')
  if (!target || !(await confirmAction('原有地址或令牌将立即失效。确认更换吗？', '确认更换', event.currentTarget))) return
  if (!connectionCurrent(ticket) || selected !== target || pendingRotations.has(target.id)) return
  pendingRotations.add(target.id)
  rotationNeedsRead.set(target.id,Symbol())
  const uncertain=async()=>{
    if(!connectionCurrent(ticket)||selected!==target)return
    modal.close();await refresh('connections');
    if(!modal.open&&page==='connections')tell('轮换结果未确认，已重新读取连接，请先查看再决定。')
  }
  let result
  try{result=await request('rotate',{id:target.id})}catch{
    pendingRotations.delete(target.id)
    return uncertain()
  }
  pendingRotations.delete(target.id)
  if (!connectionCurrent(ticket) || selected!==target) return
  if (!result || result.id!==target.id || result.kind!==target.kind || typeof result.secret!=='string' || !/^[A-Za-z0-9_-]{32}$/.test(result.secret) || result.secret===target.secret) return uncertain()
  selected = result
  address(selected);$('#address').open=true
  await refresh('connections')
  if(connectionCurrent(ticket)&&selected===result)tell('请复制新凭证并更新应用')
})
for (const id of ['close', 'cancel']) action($('#' + id), (event) => requestCloseConnection(event.currentTarget))
action($('#add'),async()=>{if(page!=='connections'){await refresh('connections');return}edit(undefined,connectionKind)})
for (const id of ['settings','brief','rules','devices','inbox','connections','usage']) action($('#'+id),async event=>{if(id===page)return;if(leaveGuard&&!(await leaveGuard(event.currentTarget)))return;await refresh(id)})
async function logoutSession(){
  await request('logout', {})
  version++
  showSession(false)
}
action($('#logout'), logoutSession)
login.onsubmit = async (event) => {
  event.preventDefault()
  const button = login.querySelector('button')
  const email = login.elements.email.value.trim()
  if (!$('#confirmEmail').hidden &&
      email.toLowerCase() !== login.elements.confirmEmail.value.trim().toLowerCase()) {
    loginError('两次输入的邮箱不一致，请仔细核对。')
    login.elements.confirmEmail.focus()
    return
  }
  button.disabled = true
  loginError()
  $('#loginNotice').hidden=true
  try {
    await request('login', {
      email,
      password: login.elements.password.value,
    })
    login.reset()
    await refresh(initialPage)
  } catch (e) {
    loginError(e instanceof TypeError ? '无法连接服务，请稍后再试。' : e.message)
    login.elements.password.select()
  } finally {
    button.disabled = false
  }
}
async function loadLoginOptions() {
  const button = login.querySelector('button')
  button.disabled = true
  try {
    const response = await fetch('/web/auth-info')
    if (!response.ok) throw Error()
    const info = await response.json()
    const first = info.firstRun === true
    $('#google').hidden = info.google !== true
    $('#confirmEmail').hidden = login.elements.confirmEmail.disabled = !first
    login.elements.confirmEmail.required = first
    $('#login h1').textContent = first ? '设置登录邮箱' : '登录 NotiVoice'
    $('#login .intro').textContent = first
      ? '首次使用，请用部署时生成的密码绑定你的邮箱。以后用这个邮箱和密码登录。'
      : '查看通知，连接你的 Mac，让重要提醒及时播报。'
    button.textContent = first ? '绑定邮箱并登录' : '登录'
    button.disabled = false
  } catch {
    loginError('暂时无法读取登录设置，请刷新页面重试。')
  }
}
loadLoginOptions()
refresh()
setInterval(() => {
  if (
    !document.hidden &&
    !confirmDialog.open &&
    !confirmedTrigger &&
    login.hidden &&
    page === 'devices' &&
    (isConnecting() || !list.contains(document.activeElement))
  )
    refresh('devices', true)
  if (
    !document.hidden &&
    !confirmDialog.open &&
    !confirmedTrigger &&
    login.hidden &&
    page === 'inbox' &&
    !modal.open &&
    (isConnecting() || !list.contains(document.activeElement))
  )
    refresh(page, true)
}, 5000)

action($('#send'), async (event) => {
  if (!selected || !selected.enabled || fields.kind.value !== 'webhook' || !fields.sample.value.trim()) return tell('请先输入通知内容')
  const changed = Object.entries(draft()).some(([key, value]) =>
    typeof value === 'boolean'
      ? value !== Boolean(selected[key])
      : value !== (key==='rule_set_id' ? selected[key]??null : selected[key]),
  )
  if (changed) return tell('请先保存修改，再发送测试通知')
  const target = selected, sample = fields.sample.value, ticket=connectionEpoch, loginTicket=sessionEpoch
  const signature=JSON.stringify([target.id,sample]), settings=JSON.stringify(draft())
  const stillCurrent=()=>connectionCurrent(ticket)&&selected===target&&fields.sample.value===sample&&JSON.stringify(draft())===settings
  const setState=state=>{if(loginTicket!==sessionEpoch)return;if(state)testSendStates.set(signature,state);else testSendStates.delete(signature);if(modal.open&&selected?.id===target.id&&fields.sample.value===sample)updateSendLabel()}
  const prior=testSendStates.get(signature)
  if(prior)return tell(prior==='pending'?'上一条相同测试正在等待回执，不会重复发送。':prior==='accepted'?'上一条相同测试已接收，请查看最新通知，不会重复发送。':'上一条相同测试结果待核，请先查看最新通知，不会重复发送。')
  const uncertain=()=>{setState('unknown');if(stillCurrent())tell('接收结果待核，请检查最新通知，不要重复发送')}
  if (!(await confirmAction('将通过此地址发送一条真实通知，已连接的设备可能会播报。继续吗？', '确认发送', event.currentTarget))) return
  if (!stillCurrent() || loginTicket!==sessionEpoch || testSendStates.has(signature)) return
  setState('pending')
  let result, data
  try {result=await fetch('/h/' + target.secret, {method:'POST',body:sample,credentials:'omit',redirect:'error'});
    if(result.status>=500)return uncertain()
    if(![200,201].includes(result.status)){setState(null);if(stillCurrent())tell('发送未获入队回执，请检查最新通知');return}
    if(!result.headers.get('content-type')?.toLowerCase().includes('application/json'))return uncertain()
    data=await result.json()}catch{return uncertain()}
  if(data?.ok!==true||typeof data.id!=='string'||!data.id.trim()||!Number.isSafeInteger(data.seq)||data.seq<=0||(result.status===200&&data.duplicate!==true)||(result.status===201&&data.duplicate===true))return uncertain()
  if(!stillCurrent()){setState('accepted');return}
  setState(null)
  modal.close()
  await refresh('inbox')
  if(!modal.open&&page==='inbox'&&loginTicket===sessionEpoch)tell(
    data.duplicate ? '这条通知已接收，无需重复发送' : '已入队，请查看设备接收与播报回执',
  )
})
