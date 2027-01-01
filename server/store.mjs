import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import {findDelivery,commitDelivery,hookShape} from './delivery.mjs'
import {voiceCatalog} from './voice-catalog.mjs'

export class DeliveryConfigChanged extends Error {}

export const token = () => randomBytes(24).toString('base64url')

export function openStore(path,{openMarketAppId}={}) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000')
  db.exec(
    readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'),
  )
  db.exec(`
    CREATE TABLE IF NOT EXISTS apps(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL,
      slot INTEGER NOT NULL, translate INTEGER NOT NULL, enabled INTEGER NOT NULL,
      secret TEXT UNIQUE NOT NULL
    );
    CREATE INDEX IF NOT EXISTS message_key ON messages(source,external_id);
    CREATE UNIQUE INDEX IF NOT EXISTS hook_dedupe ON messages(source,external_id)
      WHERE source LIKE 'hook/%' AND external_id IS NOT NULL;
  `)
  for (const [table, column, definition] of [
    ['apps', 'kind', "TEXT NOT NULL DEFAULT 'webhook'"],
    ['apps', 'muted', 'INTEGER NOT NULL DEFAULT 0'],
    ['apps', 'mail_hint', 'INTEGER NOT NULL DEFAULT 0'],
    ['messages', 'silent', 'INTEGER NOT NULL DEFAULT 0'],
    ['apps', 'use_ai', 'INTEGER NOT NULL DEFAULT 0'],
    ['apps', 'instruction', "TEXT NOT NULL DEFAULT ''"],
    ['apps', 'rule_set_id', 'TEXT'],
    ['apps', 'processing_revision', 'INTEGER NOT NULL DEFAULT 0'],
    ['messages', 'rule_info', 'TEXT'],
    ['messages', 'engine', "TEXT NOT NULL DEFAULT 'original'"],
  ]) {
    if (
      !db
        .prepare('PRAGMA table_info(' + table + ')')
        .all()
        .some((r) => r.name === column)
    )
      db.exec(
        'ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition,
      )
  }
  // Monotonic processing/authorization epoch. A change and restoration (ABA)
  // is still a new epoch, including writes made by the old compatible server.
  // Slot/muted/name are intentionally excluded: their freshest value is used
  // at commit, preserving established immediate mute/voice behavior.
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_apps_processing_revision
    AFTER UPDATE OF prefix,translate,use_ai,instruction,rule_set_id,enabled,kind,secret ON apps
    WHEN OLD.prefix IS NOT NEW.prefix OR OLD.translate IS NOT NEW.translate
      OR OLD.use_ai IS NOT NEW.use_ai OR OLD.instruction IS NOT NEW.instruction
      OR OLD.rule_set_id IS NOT NEW.rule_set_id OR OLD.enabled IS NOT NEW.enabled
      OR OLD.kind IS NOT NEW.kind OR OLD.secret IS NOT NEW.secret
    BEGIN UPDATE apps SET processing_revision=OLD.processing_revision+1 WHERE id=NEW.id; END`)
  const catalog=voiceCatalog(db)
  return {
    db,catalog,
    apps: () =>
      db
        .prepare(
          "SELECT a.*,(SELECT created_at FROM messages WHERE source='hook/'||a.id ORDER BY seq DESC LIMIT 1) AS last_received FROM apps a ORDER BY a.rowid DESC",
        )
        .all(),
    find: (secret) =>
      db.prepare('SELECT * FROM apps WHERE secret=?').get(secret),
    save({
      id,
      name,
      prefix,
      slot,
      translate,
      enabled,
      kind = 'webhook',
      use_ai = false,
      muted = false,
      mail_hint = false,
      instruction = '',
      rule_set_id,
    }) {
      const args = [
        name.trim(),
        prefix.trim(),
        slot,
        Number(translate),
        Number(enabled),
        Number(use_ai),
        Number(muted),
        Number(mail_hint),
        instruction.trim(),
        kind,
      ]
      if (id)
        return db
          .prepare(
            'UPDATE apps SET name=?,prefix=?,slot=?,translate=?,enabled=?,use_ai=?,muted=?,mail_hint=?,instruction=?,rule_set_id=CASE WHEN ? THEN ? ELSE rule_set_id END WHERE kind=? AND id=? RETURNING *',
          )
          .get(...args.slice(0,-1), Number(rule_set_id!==undefined), rule_set_id??null, kind, id)
      return db
        .prepare(
          'INSERT INTO apps(name,prefix,slot,translate,enabled,use_ai,muted,mail_hint,instruction,kind,id,secret,rule_set_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
        )
        .get(...args, randomUUID(), token(), rule_set_id??null)
    },
    duplicate: (app, key) => {
      const row=findDelivery(db,'hook/'+app.id,key,openMarketAppId)
      return row?hookShape(row):null
    },
    rotate: (id) =>
      db
        .prepare('UPDATE apps SET secret=? WHERE id=? RETURNING *')
        .get(token(), id),
    receive(app, input, spoken, engine = 'original', ruleInfo = null, currentGuard = null) {
      const source = 'hook/' + app.id
      const externalId = input.externalId || null
      const result=commitDelivery(db,{source,externalId,openMarketAppId},()=>{
        // Recheck inside the same BEGIN IMMEDIATE as insertion, so a second
        // process cannot update an applied rule/connection after the async check.
        const actual=currentGuard?currentGuard():app
        if(!actual||actual.id!==app.id)throw new DeliveryConfigChanged()
        // Only the ingress-validated selector can override the latest connection slot.
        const slot=catalog.resolve(actual,input.voice)
        return db.prepare(
          `INSERT INTO messages(id,source,external_id,title,content,text,priority,voice_slot,engine,silent,rule_info)
          VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id,seq,created_at,voice_slot`,
        ).get(randomUUID(),source,externalId,actual.name,input.text,spoken,input.priority||'normal',slot,engine,Number(!!actual.muted||engine==='private'),ruleInfo?JSON.stringify(ruleInfo):null)
      })
      return {ok:true,...(result.duplicate?{duplicate:true}:{}),...hookShape(result.row)}
    },
    recent: (forBrief=false) =>
      db
        .prepare(
          `SELECT m.seq,m.title,m.content,m.text,m.created_at,m.voice_slot,m.engine,m.rule_info,a.use_ai,a.enabled,a.kind,${forBrief?'a.id AS brief_app_id,a.processing_revision AS brief_app_revision,':''}
      (SELECT json_group_array(json_object('device',substr(device_id,1,8),'status',status)) FROM device_receipts WHERE message_id=m.id) AS receipts,
      CASE WHEN m.silent=1 THEN '仅记录' WHEN m.played_at IS NOT NULL OR EXISTS(SELECT 1 FROM device_receipts WHERE message_id=m.id AND status='played')
      THEN '已播报' WHEN EXISTS(SELECT 1 FROM device_receipts WHERE message_id=m.id)
      THEN '已接收' ELSE '待接收' END AS status FROM messages m LEFT JOIN apps a ON a.id=substr(m.source,6) AND m.source LIKE 'hook/%' ORDER BY seq DESC LIMIT 100`,
        )
        .all(),
  }
}
