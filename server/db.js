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
  type_specific  TEXT,
  confidence_level TEXT,
  review_status  TEXT,
  warnings       TEXT,
  abnormal_note  TEXT,
  -- 防重复报销指纹（三层判定唯一物理票据 + 弱指纹高度疑似；*_ocr为识别初值永不覆盖，*_cur随编辑重算）
  fp_no_ocr      TEXT,
  fp_no_cur      TEXT,
  fp_content_ocr TEXT,
  fp_content_cur TEXT,
  fp_weak        TEXT,
  file_sha256    TEXT,
  dup_info       TEXT,
  created_at     INTEGER NOT NULL
);

-- 发票明细行（表体）：当前值可编辑，ocr_*为识别原值快照永不覆盖
CREATE TABLE IF NOT EXISTS receipt_items (
  id            TEXT PRIMARY KEY,
  receipt_id    TEXT NOT NULL REFERENCES receipts(id),
  line_no       INTEGER NOT NULL,
  name          TEXT,
  quantity      REAL,
  unit          TEXT,
  unit_price    REAL,
  amount        REAL,
  ocr_name      TEXT,
  ocr_quantity  REAL,
  ocr_unit      TEXT,
  ocr_unit_price REAL,
  ocr_amount    REAL,
  confidence    REAL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER
);

-- 发票修改留痕（表头+表体全覆盖）：item_id为null表示表头变更
CREATE TABLE IF NOT EXISTS receipt_changes (
  id          TEXT PRIMARY KEY,
  receipt_id  TEXT NOT NULL,
  item_id     TEXT,
  line_no     INTEGER,
  scope       TEXT NOT NULL,
  field_name  TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT,
  operator    TEXT,
  created_at  INTEGER NOT NULL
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
  invoice_no  TEXT,
  exchange_rate REAL,
  rmb_amount  REAL,
  remark      TEXT
);

CREATE INDEX IF NOT EXISTS idx_items_list      ON expense_items(list_id);
CREATE INDEX IF NOT EXISTS idx_receipts_num    ON receipts(num);
CREATE INDEX IF NOT EXISTS idx_receipt_items   ON receipt_items(receipt_id);
CREATE INDEX IF NOT EXISTS idx_changes_receipt ON receipt_changes(receipt_id);
`)

// 旧库兼容：增量补列（已有data/app.db升级，列存在时忽略报错）
for (const [table, col, type] of [
  ['receipts', 'merchant_name', 'TEXT'], ['receipts', 'invoice_no', 'TEXT'], ['receipts', 'tax_amount', 'REAL'],
  ['receipts', 'total_quantity', 'REAL'], ['receipts', 'type_specific', 'TEXT'],
  ['receipts', 'confidence_level', 'TEXT'], ['receipts', 'review_status', 'TEXT'], ['receipts', 'warnings', 'TEXT'], ['receipts', 'abnormal_note', 'TEXT'],
  ['receipts', 'currency', 'TEXT'],
  ['receipts', 'fp_no_ocr', 'TEXT'], ['receipts', 'fp_no_cur', 'TEXT'],
  ['receipts', 'fp_content_ocr', 'TEXT'], ['receipts', 'fp_content_cur', 'TEXT'],
  ['receipts', 'fp_weak', 'TEXT'], ['receipts', 'file_sha256', 'TEXT'], ['receipts', 'dup_info', 'TEXT'],
  ['receipts', 'external_receipt_id', 'TEXT'], // 云端 /invoice/receipt 票据关联（双写）
  ['expense_lists', 'currency', 'TEXT'], ['expense_lists', 'user_name', 'TEXT'],
  ['expense_items', 'unit_price', 'REAL'],
  ['expense_items', 'invoice_no', 'TEXT'],
]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`) } catch { /* 列已存在 */ }
}

// 明细行已独立成表：删除旧的details JSON列及其历史数据（决策：历史数据不迁移）
try { db.exec('ALTER TABLE receipts DROP COLUMN details') } catch { /* 列不存在（新库） */ }

// 指纹索引：必须置于ALTER循环之后（旧库补列完成后再建，否则列不存在报错）
db.exec(`
CREATE INDEX IF NOT EXISTS idx_receipts_fp_no_ocr ON receipts(fp_no_ocr);
CREATE INDEX IF NOT EXISTS idx_receipts_fp_no_cur ON receipts(fp_no_cur);
CREATE INDEX IF NOT EXISTS idx_receipts_file_sha  ON receipts(file_sha256);
`)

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
  // 种子数据默认不写入（空库启动）；需要演示数据时 SEED_DEMO=1 启动或调用 /api/reset-demo
  if (process.env.SEED_DEMO === '1') seedIfEmpty(db)
}
