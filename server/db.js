// 数据库连接、迁移入口与编号生成
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { migrateIfNeeded } from './migrate.js'
import { seedIfEmpty } from './seed.js'

export const DATA_DIR = resolve(process.cwd(), 'data')
export const UPLOAD_DIR = resolve(process.cwd(), 'uploads')
export const EXPORT_DIR = resolve(DATA_DIR, 'exports')

mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(UPLOAD_DIR, { recursive: true })
mkdirSync(EXPORT_DIR, { recursive: true })

export const db = new Database(resolve(DATA_DIR, 'app.db'))
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

// 编号：RC-YYYYMMDD-XXX / EL- / TR- / BT-，按当天流水递增
export function nextNum(prefix, table) {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const row = db
    .prepare(`SELECT MAX(CAST(SUBSTR(num, -3) AS INTEGER)) AS m FROM ${table} WHERE num LIKE ?`)
    .get(`${prefix}-${ymd}-%`)
  const seq = (row?.m || 0) + 1
  return `${prefix}-${ymd}-${String(seq).padStart(3, '0')}`
}

// 生成编号并插入：并发下靠唯一索引兜底，冲突后换号重试
// 把重试收敛在一处，路由不用各自写循环
export function insertWithNum(prefix, table, insertFn) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const num = nextNum(prefix, table)
    try {
      return insertFn(num)
    } catch (e) {
      if (!String(e?.message || '').includes('UNIQUE')) throw e
    }
  }
  const err = new Error('编号生成冲突，请重试')
  err.status = 500
  throw err
}

export function initDb() {
  const result = migrateIfNeeded(db, { dataDir: DATA_DIR, uploadDir: UPLOAD_DIR })
  // 只有全新库才写演示数据：手工清空过的库重启后不会再自动播种
  if (result.fresh) seedIfEmpty(db)
  return result
}
