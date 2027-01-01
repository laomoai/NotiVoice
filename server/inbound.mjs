import { createHmac, timingSafeEqual } from 'node:crypto'
import { readJSON, sensitive } from './assistant.mjs'

function signatureOK(body, headers, secret) {
  const id = headers['svix-id'],
    ts = headers['svix-timestamp']
  if (
    !id ||
    !/^\d{10}$/.test(ts) ||
    Math.abs(Date.now() / 1000 - Number(ts)) > 300
  )
    return false
  const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
    .update(id + '.' + ts + '.')
    .update(body)
    .digest()
  return (headers['svix-signature'] || '').split(' ').some((part) => {
    if (!part.startsWith('v1,')) return false
    const got = Buffer.from(part.slice(3), 'base64')
    return expected.length === got.length && timingSafeEqual(expected, got)
  })
}
function recipient(data) {
  if (
    !Array.isArray(data?.to) ||
    data.to.length !== 1 ||
    data.cc?.length ||
    data.bcc?.length ||
    typeof data.to[0] !== 'string'
  )
    return null
  return data.to[0].trim().toLowerCase()
}
function content(data) {
  const plain =
    typeof data.text === 'string' && data.text.trim()
      ? data.text
      : String(data.html || '')
          .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
          .replace(/<[^>]{0,2048}>/g, ' ')
          .replace(/&nbsp;/g, ' ')
  return [data.subject, plain.split(/\n(?:>|-- |On .+ wrote:|发件人：)/)[0]]
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function inbound(
  store,
  deliver,
  { domain, secret, key, request = fetch } = {},
) {
  const db = store.db
  const configured = !!(domain && secret && key)
  if (
    configured &&
    (!/^[a-z0-9.-]+\.[a-z]+$/.test(domain) ||
      !secret.startsWith('whsec_') ||
      Buffer.from(secret.slice(6), 'base64').length < 16)
  )
    throw Error('请检查邮件域名及签名配置')
  db.exec(`CREATE TABLE IF NOT EXISTS mail_queue(
    event TEXT PRIMARY KEY,email TEXT NOT NULL,app TEXT NOT NULL,address TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,body TEXT,sender TEXT,
    UNIQUE(email,app)
  )`)
  const address = (app) =>
    'nv-' + Buffer.from(app.secret, 'base64url').toString('hex') + '@' + domain
  const lookup = (job) =>
    store
      .apps()
      .find(
        (a) =>
          a.kind === 'email' &&
          a.enabled &&
          a.id === job.app &&
          address(a) === job.address,
      )
  const finish = (job, status, body = null, sender = null) =>
    db
      .prepare('UPDATE mail_queue SET status=?,body=?,sender=? WHERE event=?')
      .run(status, body, sender, job.event)
  let busy = false
  async function drain() {
    if (busy || !configured) return
    const job = db
      .prepare(
        "SELECT * FROM mail_queue WHERE status='queued' AND due<=? ORDER BY created LIMIT 1",
      )
      .get(Date.now())
    if (!job) return
    busy = true
    try {
      if (!lookup(job) || Date.now() - job.created > 86400000)
        return finish(job, 'ignored')
      const data = await readJSON(
        await request('https://api.resend.com/emails/receiving/' + job.email, {
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + key },
          signal: AbortSignal.timeout(9000),
        }),
        1048576,
      )
      if (
        !lookup(job) ||
        data.id !== job.email ||
        recipient(data) !== job.address
      )
        return finish(job, 'ignored')
      const text = content(data)
      if (!text) return finish(job, 'ignored')
      const restricted =
        sensitive(text) ||
        sensitive(data.html || '') ||
        /^\s*\d{4,8}\s*$/.test(text)
      const app = lookup(job)
      if (!restricted && app?.mail_hint) {
        const result = await deliver(
          { ...app, prefix: '' },
          {
            text: '收到新邮件，请查看通知中心。',
            externalId: 'hint-' + job.email,
          },
        )
        if (!result.ok) throw Error('notice_unavailable')
      }
      finish(
        job,
        restricted ? 'private' : 'review',
        text.slice(0, 900),
        String(data.from || '').slice(0, 180),
      )
    } catch {
      const n = job.attempts + 1
      db.prepare(
        'UPDATE mail_queue SET status=?,attempts=?,due=? WHERE event=?',
      ).run(
        n >= 5 ? 'failed' : 'queued',
        n,
        Date.now() + 5000 * 2 ** n,
        job.event,
      )
    } finally {
      busy = false
    }
  }
  return {
    domain: configured ? domain : null,
    address,
    drain,
    enqueue(body, headers) {
      if (!configured) return 404
      if (!signatureOK(body, headers, secret)) return 401
      let event
      try {
        event = JSON.parse(body)
      } catch {
        return 400
      }
      if (event?.type !== 'email.received') return 204
      const email = event.data?.email_id
      if (typeof email !== 'string' || !/^[\da-f-]{36}$/i.test(email))
        return 400
      const to = recipient(event.data)
      const app = store
        .apps()
        .find((a) => a.kind === 'email' && a.enabled && address(a) === to)
      if (!app) return 204
      db.prepare(
        'INSERT OR IGNORE INTO mail_queue(event,email,app,address,created) VALUES(?,?,?,?,?)',
      ).run(headers['svix-id'], email, app.id, to, Date.now())
      return 202
    },
    list: () =>
      db
        .prepare(
          `SELECT q.event,q.created,q.status,q.sender,q.body,a.name FROM mail_queue q
      JOIN apps a ON q.app=a.id WHERE q.status IN ('failed','review','private') ORDER BY created DESC LIMIT 100`,
        )
        .all(),
    async decide(event, action) {
      const job = db
        .prepare('SELECT * FROM mail_queue WHERE event=?')
        .get(event)
      if (!job || !['failed', 'review', 'private'].includes(job.status))
        return false
      if (action === 'dismiss') {
        finish(job, 'ignored')
        return true
      }
      const app = lookup(job)
      if (!app) return false
      if (job.status === 'failed' && action === 'retry') {
        db.prepare(
          "UPDATE mail_queue SET status='queued',attempts=0,due=0 WHERE event=?",
        ).run(event)
        return true
      }
      if (job.status !== 'review' || action !== 'accept') return false
      const result = await deliver(app, {
        text: job.body,
        externalId: job.email,
      })
      if (result.ok) finish(job, 'delivered')
      return !!result.ok
    },
  }
}
