import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHmac } from 'node:crypto'
import { openStore, token } from '../store.mjs'
import { channels } from '../channels.mjs'
import { assistant } from '../assistant.mjs'
import {notifications} from '../notifications.mjs'

const defaults = {
  name: 'Tasks',
  prefix: '任务',
  slot: 2,
  translate: true,
  enabled: true,
}
function fixture(t, options = {}) {
  const store = openStore(':memory:')
  const c = channels(store, options)
  t.after(() => {
    c.close()
    store.db.close()
  })
  const send = (status, data) => ({ status, data })
  const post = (p, raw, headers = {}) =>
    c.accept({
      p,
      post: true,
      headers,
      raw,
      body: Buffer.from(raw),
      origin: 'https://local.invalid',
      send,
      fail: send,
      limited: () => false,
    })
  return { store, c, post }
}
test('MCP 仅允许独立令牌调用 notify，重投幂等，撤销立即生效', async (t) => {
  const { store, post } = fixture(t)
  const app = store.save({ ...defaults, kind: 'mcp' })
  const headers = { authorization: 'Bearer ' + app.secret }
  const rpc = (method, params = {}, h = headers) =>
    post('/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), h)
  assert.equal((await post('/h/' + app.secret, 'Hello')).status, 404)
  assert.equal((await rpc('initialize', {}, {})).status, 401)
  assert.equal(
    (
      await rpc(
        'initialize',
        {},
        { ...headers, origin: 'https://other.invalid' },
      )
    ).status,
    403,
  )
  assert.equal(
    (await rpc('initialize')).data.result.serverInfo.name,
    'NotiVoice',
  )
  assert.equal(
    (
      await post(
        '/mcp',
        '{"jsonrpc":"2.0","method":"notifications/initialized"}',
        headers,
      )
    ).status,
    202,
  )
  assert.deepEqual(
    (await rpc('tools/list')).data.result.tools.map((t) => t.name),
    ['notify'],
  )
  assert.equal((await rpc('resources/list')).data.error.code, -32601)
  assert.equal(
    (await rpc('tools/call', { name: 'read' })).data.error.code,
    -32602,
  )
  const call = () =>
    rpc('tools/call', {
      name: 'notify',
      arguments: { text: '完成', event_id: 'one' },
    })
  assert.equal((await call()).data.result.isError, false)
  await call()
  assert.equal(store.recent().length, 1)
  store.rotate(app.id)
  assert.equal((await call()).status, 401)
})
test('敏感、静音消息不进拉取，远程改写须授权，不得改数字，异常降级', async (t) => {
  let calls = 0
  const ai = {
    url: 'https://model.invalid/generate',
    model: 'fixture',
    key: token(),
    request: async (_, req) => {
      calls++
      if (req.body.includes('offline')) throw Error('offline')
      return Response.json({
        choices: [{ message: { content: '任务 12 已完成' } }],
      })
    },
  }
  const { store, c, post } = fixture(t, { ai })
  const app = store.save({ ...defaults, use_ai: true })
  const write = (text) => post('/h/' + app.secret, text)
  await write('验证码 123456')
  await write('https://example.invalid/reset')
  assert.equal(calls, 0)
  assert.equal(store.recent()[0].status, '仅记录')
  const payload = JSON.stringify({ text: 'task 12', external_id: 'a' })
  await Promise.all([write(payload), write(payload)])
  assert.equal(calls, 1)
  assert.equal(store.recent()[0].text, '任务，任务 12 已完成')
  await write('task 16')
  assert.equal(store.recent()[0].engine, 'fallback')
  await write('offline')
  assert.equal(store.recent()[0].text, '任务，offline')
  const before = calls
  const off = store.save({ ...defaults, id: app.id, muted: true })
  await write('local only')
  assert.equal(calls, before)
  const brief = await c.ai.brief(store.recent())
  assert(!brief.text.includes('123456'))
  const key = token()
  const feed=notifications({apiToken:key,db:store.db},new URL('https://local.invalid/api/notifications'),'GET',{authorization:'Bearer '+key})
  const list = (await feed.json()).messages
  assert.equal(list.length, 3)
  assert.equal(off.muted, 1)
  assert.equal(
    list.some((x) => x.content.includes('123456')),
    false,
  )
  assert.equal(
    (
      await assistant(ai).prepare(app, {
        text: 'Price exited channel [3400, 3500] (at 3501)',
      })
    ).engine,
    'rule',
  )
})
test('退役邮件：旧队列与连接历史保留、不对外显示、不启动收信任务',async t=>{
  let calls=0
  const {store,c,post}=fixture(t,{mail:{domain:'mail.invalid',secret:'unused',key:token(),request:async()=>{calls++;throw Error('retired mailbox')}}})
  const app=store.save({...defaults,kind:'email'})
  store.db.prepare('INSERT INTO mail_queue(event,email,app,address,status,created,body,sender) VALUES(?,?,?,?,?,?,?,?)')
    .run('old-fixture','old-email',app.id,'fixture@example.invalid','review',Date.now(),'old mail history fixture','fixture sender')
  assert.equal((await post('/api/inbound/resend','{}')).status,404)
  assert.equal(c.mail,undefined)
  assert.equal(c.state().apps.length,0)
  assert.deepEqual(c.state().mail,[]);assert.equal(c.state().domain,null)
  assert.equal(store.db.prepare('SELECT count(*) n FROM mail_queue').get().n,1)
  assert.equal(store.find(app.secret).kind,'email')
  assert.equal(store.recent().length,0);assert.equal(calls,0)
})
test('AI 等待中改成仅记录即时生效，PIN 和纯数字绝不进入模型', async (t) => {
  let release,
    count = 0
  const { store, post } = fixture(t, {
    ai: {
      url: 'https://model.invalid/',
      model: 'm',
      key: token(),
      request: async () => {
        count++
        await new Promise((resolve) => {
          release = resolve
        })
        return Response.json({ choices: [{ message: { content: '已完成' } }] })
      },
    },
  })
  const app = store.save({ ...defaults, use_ai: true })
  const write = (text) => post('/h/' + app.secret, text)
  await write('Your security PIN is 123456')
  await write('123456')
  assert.equal(count, 0)
  const pending = write('done')
  store.save({ ...defaults, id: app.id, use_ai: true, muted: true })
  release()
  await pending
  assert.equal(store.recent().length, 3)
  assert.ok(store.recent().every((row) => row.status === '仅记录'))
})

test('退役邮件历史保留在本地，但永不参与远程AI简报；Webhook与MCP显式授权仍生效',async t=>{
  const requests=[]
  const {store,c}=fixture(t,{ai:{
    url:'https://model.invalid/generate',model:'fixture',key:token(),
    request:async (_,req)=>{
      const body=JSON.parse(req.body)
      requests.push(JSON.parse(body.messages[1].content))
      return Response.json({choices:[{message:{content:'简报已完成'}}]})
    }
  }})
  const setup=(kind,name,enabled=true,use_ai=true)=>store.save({...defaults,kind,name,prefix:name,enabled,use_ai,rule_set_id:''})
  const insert=(app,body,engine='original')=>store.receive(app,{text:body,externalId:randomUUID()},body,engine)
  const retired=setup('email','历史邮件')
  insert(retired,'旧邮件历史不应外发')
  const only=await c.ai.brief(store.recent())
  assert.equal(only.engine,'local');assert.match(only.text,/旧邮件历史不应外发/);assert.equal(requests.length,0)
  const webhook=setup('webhook','Webhook')
  const mcp=setup('mcp','MCP')
  insert(webhook,'Webhook 授权内容')
  insert(mcp,'MCP 授权内容')
  insert(setup('webhook','未授权',true,false),'未授权内容')
  insert(setup('mcp','停用',false,true),'停用连接内容')
  insert(webhook,'私有内容','private')
  const before=JSON.stringify({apps:store.db.prepare('SELECT id,kind,enabled,use_ai,processing_revision FROM apps ORDER BY id').all(),messages:store.recent()})
  const mixed=await c.ai.brief(store.recent(),'归纳任务')
  assert.equal(mixed.engine,'ai');assert.equal(mixed.count,2);assert.equal(requests.length,1)
  assert.deepEqual(requests[0],{question:'归纳任务',notices:['MCP 授权内容','Webhook 授权内容']})
  assert.equal(JSON.stringify({apps:store.db.prepare('SELECT id,kind,enabled,use_ai,processing_revision FROM apps ORDER BY id').all(),messages:store.recent()}),before)
  const local=await c.ai.brief(store.recent(),'验证码')
  assert.equal(local.engine,'local');assert.match(local.text,/旧邮件历史不应外发/);assert.equal(requests.length,1)
})
