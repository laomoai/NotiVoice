import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { openStore, token } from '../store.mjs'
import { devices } from '../devices.mjs'
import { channels } from '../channels.mjs'
import { models } from '../model-settings.mjs'
import { snapshot, verify, clean } from '../maintenance.mjs'
test('模型密钥加密、重启、接口绑定与移除', (t) => {
  const { db } = openStore(':memory:')
  t.after(() => db.close())
  const storageKey = token(),
    key = token(),
    model = 'test-model'
  const provider = models(db, { storageKey })
  assert.equal(provider.save({ key, model }), true)
  assert.equal(JSON.stringify(provider.ai.info).includes(key), false)
  assert(
    !Buffer.from(
      db.prepare('SELECT payload FROM ai_settings').get().payload,
    ).includes(key),
  )
  assert.equal(models(db, { storageKey }).ai.info.model, model)
  assert.equal(
    models(db, { storageKey, url: 'https://different.invalid/' }).ai.info,
    null,
  )
  assert.equal(models(db, { storageKey: token() }).ai.info, null)
  assert.equal(provider.save({ remove: true }), true)
  assert.equal(provider.ai.info, null)
})
test('备份、还原、保护已有文件、清理过期记录及关联回执', (t) => {
  const dir = mkdtempSync(tmpdir() + '/nv-test-')
  const store = openStore(dir + '/base.sqlite')
  const c = channels(store, {})
  const { db } = store
  devices(db)
  t.after(() => {
    c.close()
    db.close()
    rmSync(dir, { recursive: true })
  })
  db.exec(
    "INSERT INTO messages(id,text,created_at) VALUES('1','past','2020-01-01'); INSERT INTO messages(id,text) VALUES('2','now'); INSERT INTO device_receipts(message_id,device_id,status) VALUES('1','dev','received');",
  )
  snapshot(dir + '/base.sqlite', dir + '/snapshot.sqlite')
  assert.throws(() => snapshot(dir + '/base.sqlite', dir + '/snapshot.sqlite'))
  clean(db, 30)
  assert.equal(store.recent().length, 1)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM device_receipts').get().n, 0)
  snapshot(dir + '/snapshot.sqlite', dir + '/restored.sqlite')
  verify(dir + '/restored.sqlite')
  const restored = openStore(dir + '/restored.sqlite')
  assert.equal(restored.recent().length, 2)
  restored.db.close()
})
