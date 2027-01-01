import { DatabaseSync } from 'node:sqlite'
import { existsSync, linkSync, unlinkSync, chmodSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export function clean(db, days) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650)
    throw Error('RETENTION_DAYS 应为 1 至 3650，或 0 关闭清理')
  const cutoff = Date.now() - days * 86400000
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM messages WHERE created_at<?').run(
      new Date(cutoff).toISOString(),
    )
    for (const t of ['device_receipts', 'ack_events'])
      db.exec(
        'DELETE FROM ' +
          t +
          ' WHERE NOT EXISTS (SELECT 1 FROM messages WHERE id=message_id)',
      )
    db.prepare('DELETE FROM mail_queue WHERE created<?').run(cutoff)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function verify(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
      throw Error('数据库完整性校验失败')
    for (const name of [
      'apps',
      'messages',
      'devices',
      'device_receipts',
      'ack_events',
      'mail_queue',
    ])
      db.prepare('SELECT 1 FROM ' + name + ' LIMIT 1').get()
  } finally {
    db.close()
  }
}

export function snapshot(source, target) {
  if (
    !source ||
    !target ||
    existsSync(target) ||
    existsSync(target + '-wal') ||
    existsSync(target + '-shm')
  )
    throw Error('请使用不存在的目标路径，不覆盖现有数据库')
  const tmp = target + '.' + randomUUID()
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    db.prepare('VACUUM INTO ?').run(tmp)
    chmodSync(tmp, 0o600)
    verify(tmp)
    linkSync(tmp, target)
  } finally {
    db.close()
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.umask(0o077)
  const [cmd, file, destination] = process.argv.slice(2)
  if (cmd === 'backup')
    snapshot(process.env.DB_PATH || 'notivoice.sqlite', file)
  else if (cmd === 'restore') snapshot(file, destination)
  else if (cmd === 'verify') verify(file)
  else
    throw Error(
      '使用 backup 目标文件、verify 文件 或 restore 备份文件 新数据库',
    )
  console.log('完整性校验通过')
}
