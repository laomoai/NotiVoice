import { createHash, randomUUID } from 'node:crypto'
import { token } from './store.mjs'

const digest = (value) => createHash('sha256').update(value).digest('hex')

// A browser session may have one live ticket. The server retains only its digest.
export function devices(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS devices(
    id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`)
  const pending = new Map()
  function expire() {
    for (const [key, item] of pending)
      if (item.until <= now()) pending.delete(key)
  }
  return {
    cancel(sid) {
      for(const [key,item] of pending) if(item.sid===sid)pending.delete(key)
    },
    issue(sid,origin) {
      expire()
      this.cancel(sid)
      const ticket=token()
      const cursor=db.prepare('SELECT COALESCE(MAX(seq),0) AS cursor FROM messages').get().cursor
      pending.set(digest(ticket),{sid,cursor,until:now()+60000})
      const link=new URL('notivoice://connect')
      link.searchParams.set('origin',origin)
      link.searchParams.set('ticket',ticket)
      return {url:link.href,expires_in:60}
    },
    claim(ticket,name,valid) {
      expire()
      if(typeof ticket!=='string'||!/^[-_a-zA-Z0-9]{32}$/.test(ticket)||
        typeof name!=='string'||!name.trim()||name.length>60)return null
      const hash=digest(ticket)
      const item=pending.get(hash)
      if(!item||!valid(item.sid))return null
      const id = randomUUID(),
        key = 'nv_device_' + token()
      db.prepare('INSERT INTO devices(id,token_hash,name) VALUES(?,?,?)').run(
        id,
        digest(key),
        name.trim(),
      )
      pending.delete(hash)
      return { id, token: key, cursor: item.cursor }
    },
    list: () =>
      db
        .prepare('SELECT id,name,created_at FROM devices ORDER BY rowid DESC')
        .all(),
    revoke: (id) =>
      db.prepare('DELETE FROM devices WHERE id=?').run(id).changes,
    lookup: (key) =>
      db.prepare('SELECT id FROM devices WHERE token_hash=?').get(digest(key)),
  }
}
