import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { seedIfEmpty } from './seed.js'

const DATA_DIR = resolve(process.cwd(), 'data')
mkdirSync(DATA_DIR, { recursive: true })

export const db = new Database(resolve(DATA_DIR, 'app.db'))
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

// 表结构对齐PRD数据模型（demo裁剪版：不含用户/审核，移动端范围）
// ocr_confidence：0-100（对齐8080接口confidence_score）；扩展列存识别明细/审核状态
db.exec(`
CREATE TABLE IF NOT EXISTS receipts (
  id             TEXT PRIMARY KEY,
  num            TEXT NOT NULL UNIQUE,
  country        TEXT NOT NULL,
  expense_type   TEXT NOT NULL,
  date           TEXT NOT NULL,
  description    TEXT NOT NULL,
  unit_price     REAL,
  total_price    REAL NOT NULL,
  status         TEXT NOT NULL DEFAULT 'confirmed',
  used_in        TEXT,
  image_url      TEXT,
  ocr_confidence REAL,
  merchant_name  TEXT,
  invoice_no     TEXT,
  tax_amount     REAL,
  total_quantity REAL,
  details        TEXT,
  type_specific  TEXT,
  confidence_level TEXT,
  review_status  TEXT,
  warnings       TEXT,
  abnormal_note  TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS expense_lists (
  id          TEXT PRIMARY KEY,
  num         TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  country     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',
  created_at  INTEGER NOT NULL,
  printed_at  INTEGER
);

CREATE TABLE IF NOT EXISTS expense_items (
  id          TEXT PRIMARY KEY,
  list_id     TEXT NOT NULL REFERENCES expense_lists(id),
  receipt_id  TEXT REFERENCES receipts(id),
  date        TEXT,
  description TEXT,
  total_price REAL,
  receipt_num TEXT,
  exchange_rate REAL,
  rmb_amount  REAL,
  remark      TEXT
);

CREATE INDEX IF NOT EXISTS idx_items_list   ON expense_items(list_id);
CREATE INDEX IF NOT EXISTS idx_receipts_num ON receipts(num);
`)

// 旧库兼容：增量补列（已有data/app.db升级，列存在时忽略报错）
for (const [col, type] of [
  ['merchant_name', 'TEXT'], ['invoice_no', 'TEXT'], ['tax_amount', 'REAL'],
  ['total_quantity', 'REAL'], ['details', 'TEXT'], ['type_specific', 'TEXT'],
  ['confidence_level', 'TEXT'], ['review_status', 'TEXT'], ['warnings', 'TEXT'], ['abnormal_note', 'TEXT'],
]) {
  try { db.exec(`ALTER TABLE receipts ADD COLUMN ${col} ${type}`) } catch { /* 列已存在 */ }
}

// 编号生成：RC-YYYYMMDD-XXX / EL-YYYYMMDD-XXX（BR-108/BR-208，服务端生成保证并发安全）
export function nextNum(prefix, table) {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const row = db
    .prepare(`SELECT MAX(CAST(SUBSTR(num, -3) AS INTEGER)) AS m FROM ${table} WHERE num LIKE ?`)
    .get(`${prefix}-${ymd}-%`)
  const seq = (row?.m || 0) + 1
  return `${prefix}-${ymd}-${String(seq).padStart(3, '0')}`
}

export function initDb() {
  seedIfEmpty(db)
}
