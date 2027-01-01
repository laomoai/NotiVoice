import { createServer } from 'node:net'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { service } from '../http.mjs'
import { token } from '../store.mjs'
import { speech } from '../speech.mjs'

const sample = 'Price exited channel [3400, 3500] (at 3501)'
const app = {
  name: 'OpenMarket',
  prefix: '来自 OpenMarket 的提醒',
  slot: 2,
  enabled: true,
  translate: true,
  rule_set_id: 'market-v1',
}
const expected = '来自 OpenMarket 的提醒，价格离开3400至3500区间，当前3501。'
test('本地规则只处理明确匹配的提醒', () => {
  assert.equal(speech(app, sample), expected)
  for (const [raw, word] of [
    ['entered channel [1, 2]', '进入'],
    ['crossed above 2', '向上突破'],
    ['crossed below 2', '向下跌破'],
    ['rose above 2', '上方'],
    ['fell below 2', '下方'],
  ]) {
    assert.ok(speech(app, 'Price ' + raw + ' (at 1.20)').includes(word))
  }
  assert.equal(speech({ ...app, translate: false, prefix: '' }, sample), sample)
  assert.equal(
    speech(app, 'Daily report ready'),
    app.prefix + '，Daily report ready',
  )
})
test('持久化、连接隔离、Mac 增量同步及回执', async (t) => {
  const folder = mkdtempSync(tmpdir() + '/nv-')
  const email='owner@example.invalid'
  const password = token(),
    apiToken = token()
  let origin = 'http://127.0.0.1',
    cookie,
    server
  async function start() {
    const probe = createServer().listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const port = probe.address().port
    probe.close()
    await once(probe, 'close')
    origin = 'http://127.0.0.1:' + port
    server = service({ origin, password, apiToken, path: folder + '/db' })
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
  }
  t.after(async () => {
    if (server.listening) {
      server.close()
      await once(server, 'close')
    }
    rmSync(folder, { recursive: true })
  })
  await start()
  async function call(path, status, body, extra = {}) {
    const res = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        cookie: cookie || '',
        ...extra,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    const data = await res.json()
    assert.equal(res.status, status, path.split('/')[1] + ' ' + data.error)
    if (path === '/web/login' && res.ok)
      cookie = res.headers.get('set-cookie').split(';')[0]
    return data
  }
  const auth = { authorization: 'Bearer ' + apiToken }
  const state = () => call('/web/state', 200)
  await call('/web/state', 401, undefined, auth)
  assert.equal((await call('/web/auth-info',200)).firstRun,true)
  await call('/web/connect',401,{})
  await call('/web/login',401,{password})
  await call('/web/login', 401, { email,password: apiToken })
  await call('/web/login', 200, { email,password })
  await call('/web/apps', 403, app, { origin: 'https://example.invalid' })
  const saved = await call('/web/apps', 200, app)
  const hook = '/h/' + saved.secret
  await call('/api/notifications', 401)
  await call('/api/admin/notifications', 404, undefined, auth)
  assert.equal(
    (await call('/web/preview', 200, { ...app, sample })).text,
    expected,
  )
  assert.equal((await state()).messages.length, 0)
  await call(hook, 400, '{')
  await call(hook, 413, 'x'.repeat(8193))
  const body = { message: sample, external_id: 'abc' }
  const first = await call(hook, 201, body)
  await Promise.all(Array.from({ length: 5 }, () => call(hook, 200, body)))
  const feed = await call(
    '/api/notifications?after=0&limit=50',
    200,
    undefined,
    auth,
  )
  assert.equal(feed.messages.length, 1)
  assert.equal(feed.messages[0].text, expected)
  assert.equal(feed.messages[0].content, sample)
  assert.equal(feed.messages[0].voice_slot, 2)
  assert.equal((await state()).messages[0].status, '待接收')
  const ack = {
    device_id: 'mac',
    event_id: 'ev',
    message_id: first.id,
    status: 'received',
  }
  const receipt = (b, status = 200) =>
    call('/api/notifications/ack', status, b, auth)
  await receipt(ack)
  assert.equal((await state()).messages[0].status, '已接收')
  assert.equal((await receipt(ack)).duplicate, true)
  await receipt({ ...ack, status: 'played' }, 409)
  await receipt({ ...ack, event_id: 'play', status: 'played' })
  assert.equal((await receipt({ ...ack, event_id: 'late' })).applied, false)
  await receipt({ ...ack, device_id: 'other', event_id: 'other' })
  await receipt({ ...ack, message_id: 'unknown', event_id: 'no' }, 404)
  await call('/web/apps', 200, { ...app, id: saved.id, enabled: false })
  await call(hook, 403, body)
  await call('/web/apps', 200, { ...app, id: saved.id })
  const next = await call('/web/rotate', 200, { id: saved.id })
  await call(hook, 404, body)
  await call('/h/' + next.secret, 200, body)
  server.close()
  await once(server, 'close')
  await start()
  await call('/web/state', 401)
  assert.equal((await call('/web/auth-info',200)).firstRun,false)
  await call('/web/login',401,{email:'different@example.invalid',password})
  await call('/web/login', 200, { email,password })
  assert.equal((await state()).messages[0].status, '已播报')
  await call('/h/' + next.secret, 201, '自定义备注', {
    'content-type': 'text/plain',
  })
  await call('/web/apps', 409, app)
  const second = await call('/web/apps', 200, { ...app, name: 'Second' })
  await call('/h/' + second.secret, 201, body)
  await call('/api/post', 201, { text: 'hello', voice: 2 }, auth)
  assert.equal(
    (await call('/api/play?after=' + feed.next_cursor, 200, undefined, auth))
      .messages.length,
    3,
  )
  await call('/device/start',404,{})
  async function connect(){
    const {url,expires_in}=await call('/web/connect',200,{})
    const link=new URL(url)
    assert.equal(link.protocol,'notivoice:')
    assert.equal(link.host,'connect')
    assert.equal(link.searchParams.get('origin'),origin)
    assert.equal(expires_in,60)
    return {ticket:link.searchParams.get('ticket'),name:'My Mac'}
  }
  const login=await connect()
  const msg = await call('/api/post', 201, { text: '连接期间到达' }, auth)
  const grant = await call('/device/claim', 200, login)
  await call('/device/claim', 410, login)
  assert.equal(grant.cursor, msg.seq - 1)
  const dev = { authorization: 'Bearer ' + grant.token }
  assert.equal(
    (
      await call(
        '/api/notifications?after=' + grant.cursor,
        200,
        undefined,
        dev,
      )
    ).messages[0].id,
    msg.id,
  )
  await call('/api/post', 403, { text: 'x' }, dev)
  await call('/api/notifications/ack', 403, ack, dev)
  await call(
    '/api/notifications/ack',
    403,
    { device_id: grant.id, seqs: [1] },
    dev,
  )
  await call(
    '/api/notifications/ack',
    200,
    { ...ack, device_id: grant.id, message_id: msg.id, event_id: 'mac' },
    dev,
  )
  const listed = (await state()).devices
  assert.equal(listed[0].id, grant.id)
  assert.deepEqual(Object.keys(listed[0]).sort(), ['created_at', 'id', 'name'])
  await call('/web/revoke', 200, { id: grant.id })
  await call('/api/notifications', 401, undefined, dev)
  const another=await call('/device/claim',200,await connect())
  const headers={authorization:'Bearer '+another.token}
  await call('/device/disconnect',401,{},auth)
  await call('/device/disconnect',200,{},headers)
  await call('/api/notifications',401,undefined,headers)
  const unused=await connect()
  await call('/web/logout', 200, {})
  await call('/device/claim',410,unused)
  await call('/web/state', 401)
})

test('重新连接、会话失效与一分钟过期', async () => {
  const { devices } = await import('../devices.mjs')
  const { openStore } = await import('../store.mjs')
  const { db } = openStore(':memory:')
  let now = 0
  const registry = devices(db, () => now)
  const issue=()=>new URL(registry.issue('sid','https://example.invalid').url).searchParams.get('ticket')
  const a=issue(),b=issue()
  assert.equal(registry.claim(a,'Mac',()=>true),null)
  assert.equal(registry.claim(b,'Mac',()=>false),null)
  now=60000
  assert.equal(registry.claim(b,'Mac',()=>true),null)
  assert.deepEqual(registry.list(), [])
  db.close()
})
