import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore, token } from '../store.mjs'
import {notifications} from '../notifications.mjs'
test('一万条增量同步、同源重投与两设备乱序回执', async (t) => {
  const store = openStore(':memory:')
  t.after(() => store.db.close())
  const app = store.save({
    name: 'test',
    prefix: '',
    slot: 1,
    enabled: true,
    translate: false,
  })
  const env = { apiToken: token(), db:store.db }
  const headers = { authorization: 'Bearer ' + env.apiToken }
  for (let i = 1; i <= 10000; i++) {
    const input = { text: 'event ' + i, externalId: String(i) }
    store.receive(app, input, input.text)
    if (i % 10 === 0) assert(store.receive(app, input, input.text).duplicate)
  }
  let cursor = 0,
    count = 0,
    last
  for (;;) {
    const res=notifications(env,new URL('https://test.invalid/api/notifications?after='+cursor+'&limit=50'),'GET',headers)
    assert.equal(res.status, 200)
    const feed = await res.json()
    for (const row of feed.messages) {
      assert.ok(row.seq > cursor)
      assert.equal(row.text, 'event ' + ++count)
      cursor = row.seq
      last = row
    }
    assert.equal(feed.next_cursor, cursor)
    if (!feed.has_more) break
  }
  assert.equal(count, 10000)
  for (const [device_id, status] of [
    ['mac1', 'played'],
    ['mac1', 'received'],
    ['mac2', 'received'],
  ]) {
    const body = JSON.stringify({
      device_id,
      status,
      event_id: token(),
      message_id: last.id,
    })
    const res=notifications(env,new URL('https://test.invalid/api/notifications/ack'),'POST',headers,body)
    assert.equal(res.status, 200)
  }
  const receipts = JSON.parse(store.recent()[0].receipts)
  assert.equal(receipts.find((x) => x.device === 'mac1').status, 'played')
  assert.equal(receipts.find((x) => x.device === 'mac2').status, 'received')
})
