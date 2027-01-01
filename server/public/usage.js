// One view-model serves the documentation page and the connection quick examples.
// A missing catalogue is an explicit compatibility mode for older servers.
const legacyEntries = [1, 2, 3].map(slot => ({slot, name: '音色 ' + slot, available: true}))
const compat = () => ({mode:'legacy',legacyFallback:true, default_slot:null, entries:legacyEntries.map(x=>({...x}))})
export function voiceCatalog(raw) {
  if (raw == null) return compat()
  if (!['legacy','catalog'].includes(raw.mode) || !Array.isArray(raw.entries))
    return {mode:'unknown',default_slot:null,entries:[]}
  const entries=[], seen=new Set()
  for(const entry of raw.entries) {
    if(!entry || !Number.isSafeInteger(entry.slot) || entry.slot<1 || entry.slot>32 ||
      seen.has(entry.slot) || typeof entry.name!=='string' || !entry.name.trim() || typeof entry.available!=='boolean')
      return {mode:'unknown',default_slot:null,entries:[]}
    seen.add(entry.slot);entries.push({slot:entry.slot,name:entry.name,available:entry.available})
  }
  entries.sort((a,b)=>a.slot-b.slot)
  return {mode:raw.mode,default_slot:entries.some(x=>x.slot===raw.default_slot&&x.available)?raw.default_slot:null,entries}
}
const usable = cat => cat.entries.filter(x=>x.available)
const defaultSlot = cat => cat.default_slot ?? usable(cat)[0]?.slot
const slotList = cat => usable(cat).map(x=>x.slot).join('、')
const labelOf = (cat,slot) => cat.entries.find(x=>x.slot===slot)?.name ?? '音色 '+slot
const omitText = cat => cat.mode==='unknown' ? '目录暂不可用，请刷新后再确认可用参数。'
  : cat.legacyFallback ? '兼容模式（旧版服务）：省略 voice 使用该连接原有音色设置；统一目录尚未提供。'
  : cat.mode==='legacy' ? '兼容模式：已有连接未指定 voice 时保持原默认音色；新增连接使用全局默认。统一音色设置启用后，省略使用全局默认。'
  : cat.default_slot!=null ? '省略 voice 使用统一默认音色 '+cat.default_slot+'（'+labelOf(cat,cat.default_slot)+'）。'
  : '当前默认音色暂不可用，请核对音色目录和已连接设备。'
export function voiceParameterText(raw) {
  const cat=voiceCatalog(raw), slots=slotList(cat)
  return (slots ? 'voice 可选，当前可用整数：'+slots+'。' : '暂无已核实的可用音色编号。')+
    omitText(cat)+' 同一事件重试保留首次音色，不重复播报。兼容编号 2/3 未在 Mac 配置时可能回退音色 1。'
}
const sections=[
  ['start','快速入门'],['webhook','Webhook'],['mcp','MCP'],
  ['voices','多音色'],['processing','内容处理'],['help','静音与排查'],
]
let selectedSection='start'
export function chooseUsageSection(id) {
  if(sections.some(([key])=>key===id))selectedSection=id
}
function webhookCommand(cat, {text='Webhook 测试通知',event='nv-test-001',slot=defaultSlot(cat)}={}) {
  const body={text,external_id:event,...(usable(cat).some(x=>x.slot===slot)?{voice:slot}:{})}
  return [
    "curl -X POST '<专属 Webhook 地址>'",
    "  -H 'Content-Type: application/json'",
    "  -d '"+JSON.stringify(body)+"'",
  ].join(' \\\n')
}
function mcpCommand(cat, list=false, {text='MCP 测试通知',event='nv-test-001',slot=defaultSlot(cat)}={}) {
  const body=list?{jsonrpc:'2.0',id:1,method:'tools/list'}:{
    jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'notify',arguments:{text,event_id:event,
      ...(usable(cat).some(x=>x.slot===slot)?{voice:slot}:{})}},
  }
  return [
    "curl -X POST '<MCP 服务地址>'",
    "  -H 'Authorization: Bearer <MCP 访问令牌>'",
    "  -H 'Content-Type: application/json'",
    "  -H 'Accept: application/json, text/event-stream'",
    "  -d '"+JSON.stringify(body)+"'",
  ].join(' \\\n')
}
// Keep actual connection credentials out of all example strings and clipboard templates.
export function updateConnectionExamples(raw) {
  const cat=voiceCatalog(raw)
  document.getElementById('webhookCurl').textContent=webhookCommand(cat)
  document.getElementById('mcpListCurl').textContent=mcpCommand(cat,true)
  document.getElementById('mcpNotifyCurl').textContent=mcpCommand(cat)
  document.getElementById('connectionVoiceHint').textContent=voiceParameterText(raw)
}
function node(parent,tag,text,cls='') {
  const el=document.createElement(tag)
  if(text!=null)el.textContent=text
  if(cls)el.className=cls
  parent.append(el);return el
}
function heading(parent,title,summary) {
  node(parent,'h2',title)
  if(summary)node(parent,'p',summary,'usage-summary')
}
function block(parent,title) {
  const box=node(parent,'section',null,'usage-block')
  if(title)node(box,'h3',title)
  return box
}
function pairs(parent,rows) {
  const dl=node(parent,'dl',null,'usage-pairs')
  for(const [term,desc] of rows) {
    const row=node(dl,'div')
    node(row,'dt',term);node(row,'dd',desc)
  }
  return dl
}
function note(parent,msg) {
  node(parent,'p',msg,'usage-note')
}
function code(parent,ui,title,value,description) {
  const box=node(parent,'div',null,'usage-code')
  const top=node(box,'div',null,'usage-code-top')
  node(top,'b',title)
  const copy=node(top,'button','复制代码');copy.type='button'
  copy.setAttribute('aria-label','复制'+title)
  const status=node(top,'span','','usage-copy-status');status.setAttribute('aria-live','polite')
  let timer
  ui.action(copy,async()=>{
    clearTimeout(timer)
    try{await navigator.clipboard.writeText(value);copy.textContent='已复制';status.textContent='已复制示例，请替换占位符。'}
    catch{copy.textContent='复制失败';status.textContent='复制失败，请手动选中代码复制。'}
    timer=setTimeout(()=>{copy.textContent='复制代码';status.textContent=''},3000)
  })
  const pre=node(box,'pre',null)
  node(pre,'code',value)
  if(description)node(box,'small',description)
}
function menuButton(parent,label,action) {
  const button=node(parent,'button',label,'usage-link')
  button.type='button';button.onclick=action;return button
}
function jump(ui,parent,title,section) {
  menuButton(parent,title,()=>ui.usageNavigate(section,true))
}
function showStart(parent,ui,cat) {
  heading(parent,'三步开始使用','NotiVoice 将来自应用或智能体的通知发送到已连接的 Mac。')
  const steps=[
    ['连接 Mac','在已安装 NotiVoice 的 Mac 打开「我的设备」→「连接 Mac」，按系统提示完成配对。','devices','前往我的设备'],
    ['创建应用连接','外部 HTTP 程序用 Webhook，远程智能体用 MCP。在「我的连接」创建后复制专属凭据。','connections','前往我的连接'],
    ['发一条通知','先在连接内「测试与预览」检查内容，再明确发送；「最新通知」查看接收与播报回执。','inbox','查看最新通知'],
  ]
  const cards=node(parent,'ol',null,'usage-steps')
  steps.forEach(([title,desc,path,label],i)=>{
    const li=node(cards,'li',null,'usage-step'), number=node(li,'span',String(i+1),'usage-number')
    number.setAttribute('aria-hidden','true')
    const body=node(li,'div');node(body,'h3',title);node(body,'p',desc)
    menuButton(body,label,()=>ui.refresh(path))
  })
  note(parent,'地址或令牌相当于发送权限。请只复制给受信任的应用，不要粘贴到公开网页、日志或聊天。')
  const box=block(parent,'选择接入方式')
  pairs(box,[
    ['Webhook','有 HTTP 请求功能的任意应用，发送到专属地址。'],
    ['MCP','支持 Streamable HTTP 和 Bearer 令牌的智能体，可发现并调用 notify；不需要配置 NV 的 AI 模型。'],
  ])
  const links=node(box,'div',null,'usage-actions')
  jump(ui,links,'Webhook 使用方法','webhook')
  jump(ui,links,'MCP 使用方法','mcp')
}
function showWebhook(parent,ui,cat) {
  heading(parent,'Webhook：外部应用接入','从「我的连接 → Webhook」复制专属地址，由外部程序发送 HTTP POST。')
  const box=block(parent,'发送第一条通知')
  code(box,ui,'发送示例',webhookCommand(cat),'替换地址占位符后会真实提交一条通知；新事件请换新的 external_id。')
  const params=block(parent,'请求参数')
  pairs(params,[
    ['请求方式','POST；推荐 Content-Type: application/json，也支持纯文本请求体。服务端整个请求体最多 8192 字节。'],
    ['text','必填（推荐格式）：非空通知正文，最多 1000 字符。'],
    ['external_id','可选：同一连接内唯一事件编号，最长 128 字符。重试沿用同一编号；新事件使用不同编号。省略就不按编号去重。'],
    ['voice','可选：整数。'+(slotList(cat)?'可用编号 '+slotList(cat)+'。':'当前没有已核实的可用编号。')+omitText(cat)+' 音色 2/3 未在客户端配置时可能回退音色 1。'],
  ])
  const recv=block(parent,'如何确认是否接收')
  pairs(recv,[
    ['HTTP 201','首次入队，JSON 返回 ok、id、seq、created_at。'],
    ['HTTP 200 + duplicate:true','该连接已接受过相同事件；不重复播报，仍使用首次音色。'],
    ['X-NotiVoice-Voice-Slot','实际入队音色编号。可给 curl 加 -i 查看响应头。'],
    ['设备回执','“已接收”说明 Mac 已获得通知；“已播报”才表示播放完成。入队不等于已播报。'],
  ])
  note(parent,'如果发送结果未知，先检查「最新通知」，重试使用同一 external_id。不要直接替换编号重复发送。')
}
function showMcp(parent,ui,cat) {
  heading(parent,'MCP：智能体接入','创建独立 MCP 连接；在支持远程 Streamable HTTP 的客户端中填写地址和令牌。')
  const capability=ui.usageCapabilities?.mcp
  const pub=capability?.status==='verified'&&capability.verified===true&&capability.public_enabled===true
    ? '当前服务器：公网已验证。'
    : capability?.status==='ready_unverified'&&capability.public_enabled===true
      ? '当前服务器：已发布，公网尚未验收。'
      : '当前服务器：公网未发布或状态未核。'
  note(parent,pub+' MCP 仅允许发送通知，不提供查询、设备管理及 OAuth。')
  const box=block(parent,'客户端配置')
  pairs(box,[
    ['Transport','Streamable HTTP（远程 HTTP）'],['Server URL','<MCP 服务地址>（由连接管理页复制）'],
    ['Authorization','Bearer <MCP 访问令牌>（独立令牌，从连接管理页复制）'],
  ])
  code(box,ui,'查询工具',mcpCommand(cat,true),'tools/list 只查询可用工具及参数，不发送通知。支持 MCP 的客户端通常会先自动完成 initialize。')
  const notify=block(parent,'notify 工具')
  code(notify,ui,'notify 调用',mcpCommand(cat),'JSON-RPC id 是请求标识，不负责通知去重。只在希望真实发送通知时执行。')
  pairs(notify,[
    ['text','必填：非空字符串，最多 1000 字符。'],
    ['event_id','可选：非空事件编号，最长 128 字符。对应 Webhook 的 external_id；重试用原编号。'],
    ['voice','可选：整数。'+(slotList(cat)?'可用编号 '+slotList(cat)+'。':'当前没有已核实的可用编号。')+omitText(cat)+' 音色 2/3 未在客户端配置时可能回退音色 1。'],
  ])
  const recv=block(parent,'如何确认结果')
  node(recv,'p','HTTP 200 并不一定成功。检查 JSON-RPC result：isError 为 false 时 structuredContent 提供 id、seq、voice_slot、duplicate；存在 error 或 isError:true 时未获正常接收回执。')
  note(recv,'工具发现与调用使用同一份当前可用音色参数。令牌只授权 notify；请勿让智能体把真实令牌作为通知内容发送。')
}
function showVoices(parent,ui,cat) {
  heading(parent,'多音色：同一连接，不同提醒','发送方按当前可用音色编号选择 voice；不需要为不同声音重复创建连接。')
  const box=block(parent,'当前音色目录')
  if(cat.legacyFallback)note(box,'当前处于旧版兼容模式，服务端尚未提供统一音色目录；音色 1–3 及连接默认保持原有行为。')
  else if(cat.mode==='legacy')note(box,'当前处于兼容模式，音色 1–3 仍使用原有播放行为；未启用统一设置的已有连接保留原默认。')
  else if(cat.mode==='catalog')note(box,omitText(cat))
  else note(box,'音色目录暂不可用，请重新进入此页核对状态。')
  if(!cat.legacyFallback&&cat.mode!=='unknown')note(box,'统一默认目前为兼容编号 1–3；扩展编号可登记、改名与同步，但当前版本禁止新通知调用。设备配置不代表正式开放。')
  if(cat.entries.length){
    const list=node(box,'ul',null,'usage-voices')
    for(const entry of cat.entries){
      const item=node(list,'li'),desc=node(item,'div')
      node(desc,'b',String(entry.slot)+' · '+entry.name)
      node(desc,'small',(entry.slot===cat.default_slot?'默认 · ':'')+(entry.available?'可指定 voice':'暂不可用，禁止作为新通知参数'))
      node(item,'span',entry.available?'可用':entry.slot>3?'待正式启用':'待同步',entry.available?'usage-badge on':'usage-badge')
    }
  }else node(box,'p','暂无可展示的编号。')
  node(box,'p','编号 1–3 可被接口接受，不代表每台 Mac 都已实际配置。无论兼容或统一模式，音色 2/3 未配置时，原客户端可能回退音色 1；请先在本机检查对应音色。Fish Audio 密钥保留在本机。')
  const normal=defaultSlot(cat), risk=usable(cat).find(x=>x.slot===2&&x.slot!==normal)?.slot??usable(cat).filter(x=>x.slot!==normal).at(-1)?.slot
  if(normal!=null) {
    const variants=block(parent,'普通提醒与风险警告')
    node(variants,'p','同一个连接地址。两条不同事件可选不同音色；编号只用于示例，不代表固定业务用途。')
    code(variants,ui,'普通通知',webhookCommand(cat,{text:'订单状态已更新',event:'nv-demo-normal-001',slot:normal}),'音色 '+normal+' · '+labelOf(cat,normal))
    if(risk!=null)code(variants,ui,'风险警告',webhookCommand(cat,{text:'风险观察提醒，请检查详情',event:'nv-demo-risk-001',slot:risk}),'音色 '+risk+' · '+labelOf(cat,risk))
    else note(variants,'当前只有一种可用音色，无法提供不同音色的风险示例。请先完成音色同步。')
  }
  const safety=block(parent,'兼容性与重试')
  node(safety,'p','同一 external_id / event_id 重试保持首次入队的音色与事件，不能通过重试改变音色。旧 /api/post 与历史 OpenMarket 接入不属于新音色目录，仍按原有兼容协议使用 1–3。')
}
function showProcessing(parent,ui) {
  heading(parent,'内容处理：规则、AI 与智能简报','三者作用不同，不需要为发送通知强制开启 AI。')
  const box=block(parent,'处理方式')
  pairs(box,[
    ['保留原文','连接的默认行为；不主动改写通知。可设置播报前缀。'],
    ['规则库','先匹配明确模板，如市场突破、订单状态、系统告警。可信匹配按版本处理；冲突、无效或受保护事实不匹配时保留原文。'],
    ['AI 处理','连接明确允许且已配置模型时，通知未匹配规则可交由 AI 兜底；正文和播报偏好可能发送给所配置的服务商。未配置、异常或受保护内容会保留原文等安全结果。'],
    ['智能简报','单次主动分析历史通知，先选择来源、时间（最多31天）和问题；查看匹配数量与资料，确认开始分析。不会自动变更连接的 AI 设置。'],
  ])
  note(box,'不要把密码、API Key、恢复短语等敏感内容作为通知发送。过滤有局限，也不要把 AI 改写或分析结果当作可靠事实。')
  const test=block(parent,'先预览，再保存与接入')
  node(test,'p','在连接的「内容处理」选择规则，再进入「测试与预览」粘贴合成样例。普通预览不会发送真实通知、不会播报。选择 AI 预览时另行确认。')
  const links=node(test,'div',null,'usage-actions')
  menuButton(links,'查看规则库',()=>ui.refresh('rules'))
  menuButton(links,'设置 AI 服务',()=>ui.openAISettings())
  menuButton(links,'查看智能简报',()=>ui.refresh('brief'))
}
function showHelp(parent,ui) {
  heading(parent,'静音与故障排查','先区分服务端收到、设备接收和实际播放，再定位原因。')
  const mute=block(parent,'三种不同的状态')
  pairs(mute,[
    ['连接已暂停','不接收此连接的新通知。恢复后由发送方决定是否重试；不要默认补发。'],
    ['连接仅记录','服务器保存通知但不安排自动播报。'],
    ['Mac 客户端静音','新版统一静音支持按时段、节假日与系统专注等条件；正常接收和保存、不自动播放，静音期间消息不在恢复后集中补播。手动暂停接收是不同状态。'],
  ])
  note(mute,'节假日支持中国大陆（含调休）、美国联邦假日和美股休市；勾选后客户端联网更新，旧缓存或缺失状态会显示。中美按对应时区判断。')
  const troubleshoot=block(parent,'没有听到播报时')
  const steps=node(troubleshoot,'ol',null,'usage-checklist')
  for(const step of [
    '最新通知中没有条目：检查请求返回、地址或令牌是否过期、连接是否暂停。',
    '已入队但没有设备回执：检查 Mac 是否运行、联网并已连接到同一个 NV 服务；在「我的设备」核对。',
    '设备已接收但未播放：检查连接仅记录、Mac 静音/时段/节假日/专注、音色配置和系统音量。',
    '收到同一事件重复提示：相同连接内保持同一 event_id 或 external_id；不要把唯一编号用于多条不同事件。',
    'Fish Audio 无声音或声音异常：检查客户端模型、音色、密钥与联网状态，先使用音色试听；系统音色不代表 Fish 合成已通过。',
  ])node(steps,'li',step)
  const errors=block(parent,'常见返回与错误')
  pairs(errors,[
    ['400 · invalid_text / invalid_voice','正文无法提取或超过限制；voice 不是可用整数，或重复指定。检查当前参数。'],
    ['401 / 404 · not_found','MCP 令牌或 Webhook 地址错误、已更换或不存在。重新从连接管理复制。'],
    ['403 · paused / origin','连接已暂停，或 MCP 请求来源不允许。检查连接状态与客户端。'],
    ['409 · dedupe_conflict','历史事件去重冲突；不要新造编号反复发送，先核对通知记录。'],
    ['413 · payload_too_large','请求体超过限制，缩小后重试。'],
    ['422 · private_content','请求包含受保护内容，删除敏感资料后再检查。'],
    ['429 · rate_limited','请求太频繁，请降低频率后重试。同一事件保留原编号。'],
    ['500 · server_error','服务发生错误或结果未知。先检查「最新通知」，避免重复发送。'],
    ['MCP -32602','参数不正确；通过 tools/list 核对最新 inputSchema。Parse error -32700、Invalid Request -32600、Method not found -32601 也应先纠正请求。'],
  ])
  note(errors,'若返回结果未知，先查通知列表；没有证据不等于发送失败。重试必须复用同一事件编号。')
}
const renderers={start:showStart,webhook:showWebhook,mcp:showMcp,voices:showVoices,processing:showProcessing,help:showHelp}
export function usagePage(ui,data) {
  const cat=voiceCatalog(data.voiceCatalog)
  // Only catalogue and public capability metadata are retained, never the app list or secrets.
  ui.usageCatalog=data.voiceCatalog
  ui.usageCapabilities=data.capabilities
  ui.list.replaceChildren()
  const page=node(ui.list,'div',null,'usage-layout')
  const menu=node(page,'div',null,'usage-nav')
  menu.setAttribute('role','navigation');menu.setAttribute('aria-label','使用文档目录')
  const content=node(page,'div',null,'usage-content')
  const render=(section,focus=false)=>{
    chooseUsageSection(section)
    for(const button of menu.querySelectorAll('button'))button.setAttribute('aria-current',String(button.dataset.section===selectedSection))
    content.replaceChildren()
    renderers[selectedSection](content,ui,cat)
    const h2=content.querySelector('h2')
    if(focus&&h2){h2.tabIndex=-1;h2.focus({preventScroll:true});if(h2.getBoundingClientRect().top<0)h2.scrollIntoView({block:'start'})}
  }
  ui.usageNavigate=render
  for(const [id,title] of sections) {
    const button=menuButton(menu,title,()=>render(id,true))
    button.dataset.section=id
  }
  render(selectedSection)
}
