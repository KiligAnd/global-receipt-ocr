// 数据库迁移与初始化
// 两种入口：
//   1) 全新库：直接建 v2 表结构 + 写入主数据
//   2) 旧库（v1，金额为 REAL、无批次/图片表）：备份 → 改名 → 建 v2 → 搬数据 → 校验 → 删旧表
// 迁移在单个事务里完成，校验不通过整事务回滚，靠备份兜底

import { copyFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createSchema } from './schema.js'
import { toMinor, toRateInt, toRmbMinor } from './money.js'
import { COUNTRIES } from '../src/config/countries.js'
import { bizTypeOf } from './consumption-types.js'
import { DEFAULT_OWNER_ID, DEFAULT_FINANCE_ID, DEMO_USERS } from './constants.js'

export { DEFAULT_OWNER_ID, DEFAULT_FINANCE_ID }

// 演示用参考汇率（人民币 / 单位外币）
// source 标记 legacy-default，财务可用新版本覆盖，审核的汇率偏离校验据此比对
export const DEFAULT_RATES = {
  CNY: 1, USD: 7.25, EUR: 7.85, JPY: 0.048, GBP: 9.1,
  PHP: 0.125, TRY: 0.19, IDR: 0.00045,
}

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
}

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name))
}

// 国家 → 币种；未收录国家默认人民币
export function currencyOfCountry(country) {
  return COUNTRIES[String(country || '').toUpperCase()]?.currency || 'CNY'
}

function seedUsers(db) {
  const ins = db.prepare('INSERT OR IGNORE INTO users (id, email, name, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  for (const u of DEMO_USERS) ins.run(u.id, u.email, u.name, u.role, 'active', Date.now())
}

// 本地汇率台账已下线：不再向 rates 表写默认汇率，汇率统一由产品接口提供

// 读取图片文件算 sha256；文件缺失时写入占位值，保证 NOT NULL 约束可过
function imageMeta(uploadDir, url) {
  const name = String(url || '').replace(/^\/uploads\//, '')
  const full = resolve(uploadDir, name)
  if (!name || !existsSync(full)) {
    return { fileName: name || 'missing', sizeBytes: 0, sha256: `missing:${name || 'unknown'}` }
  }
  const buf = readFileSync(full)
  return {
    fileName: name,
    sizeBytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
  }
}

// 旧库图片列 → receipt_images 行
function copyImages(db, uploadDir, receiptId, row) {
  let urls = []
  if (row.image_urls) {
    try {
      const arr = JSON.parse(row.image_urls)
      if (Array.isArray(arr)) urls = arr.filter(Boolean)
    } catch { /* 脏数据忽略，退回单图 */ }
  }
  if (!urls.length && row.image_url) urls = [row.image_url]
  if (!urls.length) return

  const ins = db.prepare(`
    INSERT INTO receipt_images (id, receipt_id, seq, file_name, mime, size_bytes, width, height, sha256, phash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?)
  `)
  urls.forEach((url, i) => {
    const meta = imageMeta(uploadDir, url)
    const mime = /\.png$/i.test(meta.fileName) ? 'image/png' : 'image/jpeg'
    ins.run(randomUUID(), receiptId, i, meta.fileName, mime, meta.sizeBytes, meta.sha256, Date.now())
  })
}

// 旧清单状态 → v2 状态
// printed 视为已完成流程（保留锁票语义），archived 归入 approved
function mapListStatus(status) {
  if (status === 'draft') return 'draft'
  if (status === 'reviewing') return 'pending_review'
  if (status === 'printed' || status === 'archived') return 'approved'
  return 'draft'
}

function migrateV1(db, { uploadDir }) {
  const oldReceipts = db.prepare('SELECT * FROM _v1_receipts').all()
  const oldLists = db.prepare('SELECT * FROM _v1_expense_lists').all()
  const oldItems = db.prepare('SELECT * FROM _v1_expense_items').all()
  const oldTrips = tableExists(db, '_v1_trips') ? db.prepare('SELECT * FROM _v1_trips').all() : []

  // 旧票据 id → 新清单 id（用于回填 list_id）
  const listIdByNum = new Map(oldLists.map((l) => [l.num, l.id]))

  // 先记录旧数量，迁移后核对
  const expect = {
    receipts: oldReceipts.length,
    lists: oldLists.length,
    items: oldItems.length,
    trips: oldTrips.length,
  }

  // ===== 行程 =====
  const insTrip = db.prepare(`
    INSERT INTO trips (id, num, owner_id, title, purpose, date_from, date_to, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
  `)
  const insTripCountry = db.prepare('INSERT OR IGNORE INTO trip_countries (trip_id, country_code, seq) VALUES (?, ?, ?)')
  for (const t of oldTrips) {
    // v2 起止日期非空：旧库为空时用创建日期兜底，保证 CHECK(date_from <= date_to) 成立
    const created = new Date(Number(t.created_at) || Date.now()).toISOString().slice(0, 10)
    const from = t.date_from || created
    const to = t.date_to || from
    const status = t.status === 'pushed' ? 'pushed' : 'active'
    insTrip.run(t.id, t.num, DEFAULT_OWNER_ID, t.title, from, to, status, t.created_at, t.created_at)
    if (t.country) insTripCountry.run(t.id, String(t.country).toUpperCase(), 0)
  }

  // ===== 清单 =====
  // 汇率优先取明细里的 exchange_rate，缺失时用演示汇率
  const insList = db.prepare(`
    INSERT INTO expense_lists (id, num, owner_id, title, country, currency, rate_int, rate_source,
      rate_date, rate_ref_int, status, total_foreign, total_rmb, submitted_at, reviewed_at, printed_at,
      created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', NULL, NULL, ?, 0, 0, NULL, NULL, ?, ?, ?)
  `)
  for (const l of oldLists) {
    const currency = currencyOfCountry(l.country)
    const firstItem = oldItems.find((i) => i.list_id === l.id)
    const rate = Number(firstItem?.exchange_rate) || DEFAULT_RATES[currency] || 1
    const status = mapListStatus(l.status)
    insList.run(
      l.id, l.num, DEFAULT_OWNER_ID, l.title, l.country, currency, toRateInt(rate),
      status, l.printed_at || null, l.created_at, l.created_at,
    )
  }

  // ===== 票据 =====
  const insReceipt = db.prepare(`
    INSERT INTO receipts (id, num, owner_id, batch_id, trip_id, list_id,
      country, currency, expense_type, bill_date, merchant, description,
      unit_price, quantity, total_amount, tax_amount, invoice_no,
      status, fail_reason, retry_count, next_retry_at,
      confidence_doc, confidence_score, confidence_source, confidence_fields, review_status, warnings, details,
      dup_level, dup_ref_num, dup_note, parent_receipt_id, split_index,
      recognized_at, confirmed_at, used_at, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, 0, NULL,
      ?, ?, NULL, NULL, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)
  `)

  for (const r of oldReceipts) {
    const currency = currencyOfCountry(r.country)
    // 旧库日期用空串占位，v2 改为 NULL
    const billDate = r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null
    const status = ['queued', 'recognizing', 'pending', 'confirmed', 'used', 'failed'].includes(r.status)
      ? r.status
      : 'pending'
    const listId = r.used_in ? (listIdByNum.get(r.used_in) || null) : null
    insReceipt.run(
      r.id, r.num, DEFAULT_OWNER_ID, r.trip_id || null, listId,
      String(r.country).toUpperCase(), currency, r.expense_type, billDate,
      r.merchant_name || null, r.description || '',
      toMinor(r.unit_price, currency), toMinor(r.total_price, currency),
      toMinor(r.tax_amount, currency), r.invoice_no || null,
      status,
      r.confidence_level || null, r.ocr_confidence == null ? null : Math.round(r.ocr_confidence),
      r.review_status || null, r.warnings || null, r.details || null,
      r.created_at, r.created_at,
    )
    copyImages(db, uploadDir, r.id, r)
  }

  // ===== 清单明细 =====
  const insItem = db.prepare(`
    INSERT INTO expense_items (id, list_id, receipt_id, seq, bill_date, description,
      unit_price, quantity, total_amount, currency, rate_int, rmb_amount, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
  `)
  const seqByList = new Map()
  for (const it of oldItems) {
    const list = oldLists.find((l) => l.id === it.list_id)
    if (!list) continue
    const currency = currencyOfCountry(list.country)
    const rateInt = toRateInt(Number(it.exchange_rate) || DEFAULT_RATES[currency] || 1)
    const totalMinor = toMinor(it.total_price, currency)
    const rmbMinor = it.rmb_amount == null
      ? toRmbMinor(totalMinor, rateInt, currency)
      : Math.round(Number(it.rmb_amount) * 100)
    const seq = (seqByList.get(it.list_id) || 0) + 1
    seqByList.set(it.list_id, seq)
    insItem.run(
      it.id, it.list_id, it.receipt_id, seq, it.date || null, it.description || '',
      toMinor(it.total_price, currency), totalMinor, currency, rateInt, rmbMinor, it.remark || '',
    )
  }

  // ===== 清单多行程（旧库 trip_id 存 JSON 数组）=====
  const insListTrip = db.prepare('INSERT OR IGNORE INTO list_trips (list_id, trip_id) VALUES (?, ?)')
  for (const l of oldLists) {
    if (!l.trip_id) continue
    let ids = []
    try {
      const parsed = JSON.parse(l.trip_id)
      ids = Array.isArray(parsed) ? parsed : []
    } catch { ids = [l.trip_id] }
    for (const tid of ids) {
      if (oldTrips.some((t) => t.id === tid)) insListTrip.run(l.id, tid)
    }
  }

  // ===== 清单合计回填（整数分，必须完全相等）=====
  const recompute = db.prepare(`
    UPDATE expense_lists SET
      total_foreign = (SELECT COALESCE(SUM(total_amount), 0) FROM expense_items WHERE list_id = expense_lists.id),
      total_rmb     = (SELECT COALESCE(SUM(rmb_amount), 0)  FROM expense_items WHERE list_id = expense_lists.id)
    WHERE id = ?
  `)
  for (const l of oldLists) recompute.run(l.id)

  // 未加入清单的票据，list_id 保持空；已加入的从明细反查补齐
  db.prepare(`
    UPDATE receipts SET list_id = (
      SELECT list_id FROM expense_items WHERE receipt_id = receipts.id LIMIT 1
    ) WHERE list_id IS NULL AND EXISTS (SELECT 1 FROM expense_items WHERE receipt_id = receipts.id)
  `).run()

  return expect
}

// 迁移后校验：行数与金额必须一致，否则抛错回滚
function verifyMigration(db, expect) {
  const actual = {
    receipts: db.prepare('SELECT COUNT(*) c FROM receipts').get().c,
    lists: db.prepare('SELECT COUNT(*) c FROM expense_lists').get().c,
    items: db.prepare('SELECT COUNT(*) c FROM expense_items').get().c,
    trips: db.prepare('SELECT COUNT(*) c FROM trips').get().c,
  }
  for (const key of Object.keys(expect)) {
    if (actual[key] !== expect[key]) {
      throw new Error(`迁移校验失败：${key} 期望 ${expect[key]} 行，实际 ${actual[key]} 行`)
    }
  }
  // 清单合计必须等于明细求和（整数分，不允许容差）
  const bad = db.prepare(`
    SELECT l.id FROM expense_lists l
    WHERE l.total_rmb != (SELECT COALESCE(SUM(rmb_amount), 0) FROM expense_items WHERE list_id = l.id)
  `).all()
  if (bad.length) throw new Error(`迁移校验失败：${bad.length} 张清单合计与明细不等`)
}

// v3：BIP 推送字段与台账
// v2 只做本地报销，v3 起承担与 BIP 的单据链回写（一次推送：n 张账单 + 1 张报销单）
function applyV3(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  for (const [column, type] of [
    ['bip_report_id', 'TEXT'], ['bip_report_no', 'TEXT'], ['external_ref', 'TEXT'],
    ['bip_state', 'TEXT'], ['pushed_at', 'INTEGER'],
    ['push_status', "TEXT NOT NULL DEFAULT 'not_pushed'"],
    ['push_attempt', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    addColumn('expense_lists', column, type)
  }

  for (const [column, type] of [
    ['bip_bill_id', 'TEXT'], ['bip_bill_no', 'TEXT'],
    ['bip_invoice_id', 'TEXT'], ['bip_invoice_no', 'TEXT'],
    ['external_ref', 'TEXT'], ['pushed_at', 'INTEGER'],
  ]) {
    addColumn('expense_items', column, type)
  }

  // 先补列，再建新表与索引：索引引用 external_ref，列必须先存在
  createSchema(db)

  // 历史数据补齐：外部来源号与已推送状态
  db.prepare('UPDATE expense_lists SET external_ref = num WHERE external_ref IS NULL').run()
  db.prepare("UPDATE expense_lists SET push_status = 'pushed' WHERE status = 'pushed' AND push_status = 'not_pushed'").run()
  db.prepare(`
    UPDATE expense_items SET external_ref = (
      SELECT l.num || '-' || r.num
      FROM expense_lists l JOIN receipts r ON r.id = expense_items.receipt_id
      WHERE l.id = expense_items.list_id
    ) WHERE external_ref IS NULL
  `).run()

  backfillReceiptDetails(db)

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(3, 'v3-bip-fields', Date.now())
  db.pragma('user_version = 3')
}

// 把 receipts.details 的 JSON 明细拆成行，账单明细主键挂在这一层
function backfillReceiptDetails(db) {
  const rows = db.prepare("SELECT id, currency, details FROM receipts WHERE details IS NOT NULL AND details != ''").all()
  const ins = db.prepare(`
    INSERT OR IGNORE INTO receipt_details
      (id, receipt_id, line_no, name, quantity, unit, unit_price_minor, amount_minor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  db.transaction(() => {
    for (const row of rows) {
      const exists = db.prepare('SELECT 1 FROM receipt_details WHERE receipt_id = ? LIMIT 1').get(row.id)
      if (exists) continue

      let details = []
      try {
        details = JSON.parse(row.details)
      } catch {
        continue
      }
      if (!Array.isArray(details)) continue

      details.forEach((d, index) => {
        ins.run(
          randomUUID(), row.id, index + 1, String(d.name || ''),
          d.quantity == null ? null : Number(d.quantity), d.unit || null,
          toMinor(d.unitPrice, row.currency), toMinor(d.amount, row.currency), Date.now(),
        )
      })
    }
  })()
}

// v4：新识别接口扩展字段（税号/支付方式/手写备注/用途备注/字段证据等）
// 只加列不改旧列，历史数据保持为空即可，确认页遇到空值显示“—”
function applyV4(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  for (const [column, type] of [
    ['merchant_zh', 'TEXT'], ['receipt_num', 'TEXT'], ['date_raw', 'TEXT'],
    ['tax_id', 'TEXT'], ['tax_id_type', 'TEXT'], ['tax_id_valid', 'INTEGER'],
    ['payment_method', 'TEXT'], ['handwritten_notes', 'TEXT'],
    ['purpose', 'TEXT'], ['remark', 'TEXT'],
    ['tax_source', 'TEXT'], ['tax_rounding_diff', 'REAL'], ['tax_info', 'TEXT'],
    ['document_type', 'TEXT'],
    ['country_confidence', 'TEXT'], ['country_evidence', 'TEXT'],
    ['expense_type_ocr', 'TEXT'], ['expense_type_selected', 'TEXT'], ['expense_type_confidence', 'TEXT'],
  ]) {
    addColumn('receipts', column, type)
  }

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(4, 'v4-recognition-fields', Date.now())
  db.pragma('user_version = 4')
}

// v5：报销类型与报销辅助字段
// 清单加 biz_type/project_no，票据与明细加快照字段；差旅清单用 MULTI 占位币种表示多币种
function applyV5(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('expense_lists', 'biz_type', "TEXT NOT NULL DEFAULT 'TRAVEL'")
  addColumn('expense_lists', 'project_no', 'TEXT')
  for (const [column, type] of [
    ['participants', 'TEXT'], ['participant_count', 'INTEGER'], ['project_no', 'TEXT'],
  ]) {
    addColumn('receipts', column, type)
  }
  for (const [column, type] of [
    ['participants', 'TEXT'], ['participant_count', 'INTEGER'], ['project_no', 'TEXT'],
  ]) {
    addColumn('expense_items', column, type)
  }

  // 多币种占位币种：差旅清单可能出现多种币种，清单本身不再绑定单一币种与汇率
  db.prepare("INSERT OR IGNORE INTO currencies (code, exponent, symbol, name) VALUES ('MULTI', 2, '¤', '多币种')").run()

  // 历史清单按明细票据的多数派回填报销类型；其余保持默认 TRAVEL
  const lists = db.prepare('SELECT id FROM expense_lists').all()
  const itemsOf = db.prepare(`
    SELECT r.expense_type FROM expense_items i
    JOIN receipts r ON r.id = i.receipt_id
    WHERE i.list_id = ?
  `)
  for (const list of lists) {
    const types = itemsOf.all(list.id).map((r) => r.expense_type)
    if (!types.length) continue
    const travelCount = types.filter((t) => bizTypeOf(t) === 'TRAVEL').length
    const biz = travelCount * 2 >= types.length ? 'TRAVEL' : 'PRIVATE'
    db.prepare('UPDATE expense_lists SET biz_type = ? WHERE id = ?').run(biz, list.id)
  }

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(5, 'v5-biz-type', Date.now())
  db.pragma('user_version = 5')
}

// v6：票据级报销类型
// 消费类型能映射到差旅费/材料费时自动定；「其他」这类映射不明确的由业务员手选后落库，
// 之后入清单校验、导出与 BIP 都以票据上的 biz_type 为准
function applyV6(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('receipts', 'biz_type', 'TEXT')
  addColumn('expense_items', 'biz_type', 'TEXT')

  // 历史票据按消费类型映射回填，避免入清单时出现空值
  const rows = db.prepare('SELECT id, expense_type FROM receipts').all()
  const updateReceipt = db.prepare('UPDATE receipts SET biz_type = ? WHERE id = ?')
  for (const row of rows) {
    updateReceipt.run(bizTypeOf(row.expense_type), row.id)
  }

  // 清单明细快照跟随票据
  db.prepare(`
    UPDATE expense_items SET biz_type = (
      SELECT r.biz_type FROM receipts r WHERE r.id = expense_items.receipt_id
    ) WHERE biz_type IS NULL
  `).run()

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(6, 'v6-receipt-biz-type', Date.now())
  db.pragma('user_version = 6')
}

// v7：票据汇率快照
// 确认时由服务端调产品接口取汇率，业务员只读；历史数据不批量调接口，按本地台账回填
function applyV7(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('receipts', 'rate_int', 'INTEGER')
  addColumn('receipts', 'rate_date', 'TEXT')
  addColumn('receipts', 'rate_source', 'TEXT')
  addColumn('expense_items', 'rate_date', 'TEXT')

  const rows = db.prepare('SELECT id, currency, bill_date FROM receipts').all()
  const findRate = db.prepare(`
    SELECT rate_int, effective_date FROM rates
    WHERE currency = ? AND effective_date <= ?
    ORDER BY effective_date DESC, created_at DESC LIMIT 1
  `)
  const updateReceipt = db.prepare('UPDATE receipts SET rate_int = ?, rate_date = ?, rate_source = ? WHERE id = ?')
  const today = new Date().toISOString().slice(0, 10)
  for (const row of rows) {
    if (row.currency === 'CNY') {
      updateReceipt.run(1000000, row.bill_date || null, 'LOCAL', row.id)
      continue
    }
    // 外币按“不晚于票据日期”的台账记录回填，与旧口径保持一致
    const hit = findRate.get(row.currency, row.bill_date || today)
    if (hit) updateReceipt.run(hit.rate_int, hit.effective_date, 'LOCAL', row.id)
  }

  // 明细快照：汇率日期优先跟随票据，缺失时用开票日期兜底
  db.prepare(`
    UPDATE expense_items SET rate_date = (
      SELECT r.rate_date FROM receipts r WHERE r.id = expense_items.receipt_id
    ) WHERE rate_date IS NULL
  `).run()
  db.prepare('UPDATE expense_items SET rate_date = bill_date WHERE rate_date IS NULL').run()

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(7, 'v7-receipt-rate', Date.now())
  db.pragma('user_version = 7')
}

// v8：人民币总价快照
// 确认时按汇率一次算好落库，建清单/导出不再各自重算，保证金额与汇率一致
function applyV8(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('receipts', 'rmb_amount', 'INTEGER')

  // 有金额和汇率的历史票据直接回填；CNY 汇率按 1
  const rows = db.prepare('SELECT id, currency, total_amount, rate_int FROM receipts').all()
  const updateReceipt = db.prepare('UPDATE receipts SET rmb_amount = ? WHERE id = ?')
  for (const row of rows) {
    if (row.total_amount == null) continue
    const rateInt = row.rate_int || (row.currency === 'CNY' ? 1000000 : null)
    if (!rateInt) continue
    updateReceipt.run(toRmbMinor(row.total_amount, rateInt, row.currency), row.id)
  }

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(8, 'v8-receipt-rmb', Date.now())
  db.pragma('user_version = 8')
}

// v9：识别结果的金额口径与差额
// 含税票（gross）与税单列票（net）的勾稽公式不同，页面判断“是否漏明细”必须知道口径
function applyV9(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('receipts', 'amount_layer', 'TEXT')
  addColumn('receipts', 'amount_gap', 'REAL')
  addColumn('receipts', 'tax_gap', 'REAL')

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(9, 'v9-receipt-amount-layer', Date.now())
  db.pragma('user_version = 9')
}

// v10：批量识别任务表
// 批量识别是异步任务：本地票据先落库并置“识别中”，再提交给识别服务拿 job_id；
// 这里只补列与表，历史数据不回填（老票据没有 job，继续按同步识别结果展示）
function applyV10(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('receipts', 'ocr_job_id', 'TEXT')
  addColumn('receipts', 'ocr_index', 'INTEGER')
  addColumn('receipts', 'ocr_page', 'INTEGER')
  addColumn('batches', 'auto_retry_used', 'INTEGER NOT NULL DEFAULT 0')

  // batch_jobs 与索引都在 schema 里用 IF NOT EXISTS 定义，重复执行安全
  createSchema(db)

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(10, 'v10-batch-jobs', Date.now())
  db.pragma('user_version = 10')
}

// v11：批量识别任务补来源与页数
// 图片与 PDF 走两个提交接口：一次提交可能产生 1 个图片 job + N 个 PDF job，
// 记下来源与页数，方便排障、取消与按页数估算超时
function applyV11(db) {
  const addColumn = (table, column, type) => {
    if (columnsOf(db, table).has(column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  addColumn('batch_jobs', 'source', 'TEXT')
  addColumn('batch_jobs', 'page_count', 'INTEGER')

  db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(11, 'v11-batch-job-source', Date.now())
  db.pragma('user_version = 11')
}

export function migrateIfNeeded(db, { dataDir, uploadDir }) {
  const version = db.pragma('user_version', { simple: true })
  if (version >= 11) return { fresh: false, migrated: false }

  // 已经是 v10 的库：只补批量任务来源字段
  if (version >= 10) {
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v9 的库：只补批量识别任务表
  if (version >= 9) {
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v8 的库：只补金额口径
  if (version >= 8) {
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v7 的库：先补人民币总价，再补金额口径
  if (version >= 7) {
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v6 的库：先补汇率快照，再补人民币总价与金额口径
  if (version >= 6) {
    applyV7(db)
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v5 的库：补票据级报销类型 → 汇率 → 人民币总价 → 金额口径
  if (version >= 5) {
    applyV6(db)
    applyV7(db)
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v4 的库：补报销类型相关字段后再补汇率、人民币总价与金额口径
  if (version >= 4) {
    applyV5(db)
    applyV6(db)
    applyV7(db)
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v3 的库：补识别字段后再补后续版本
  if (version >= 3) {
    applyV4(db)
    applyV5(db)
    applyV6(db)
    applyV7(db)
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  // 已经是 v2 的库：依次补齐所有版本
  if (version >= 2) {
    applyV3(db)
    applyV4(db)
    applyV5(db)
    applyV6(db)
    applyV7(db)
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: false, migrated: true, toVersion: 11 }
  }

  const hasOld = tableExists(db, 'receipts') && columnsOf(db, 'receipts').has('total_price')
  if (!hasOld) {
    createSchema(db)
    seedUsers(db)
    db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
      .run(2, 'init-v2', Date.now())
    applyV3(db)
    applyV4(db)
    applyV5(db)
    applyV6(db)
    applyV7(db)
    applyV8(db)
    applyV9(db)
    applyV10(db)
    applyV11(db)
    return { fresh: true, migrated: true, toVersion: 11 }
  }

  // 旧库：先落盘 WAL，保证备份文件包含最新数据
  db.pragma('wal_checkpoint(TRUNCATE)')

  // 备份放在事务之前：此时主库文件仍是 v1 内容，备份可用 v1 程序直接打开
  const backupDir = resolve(dataDir, 'backup')
  mkdirSync(backupDir, { recursive: true })
  const backupFile = resolve(backupDir, `app-v1-${Date.now()}.db`)
  copyFileSync(resolve(dataDir, 'app.db'), backupFile)

  db.pragma('foreign_keys = OFF')
  let expect = null
  try {
    db.exec('BEGIN IMMEDIATE')
    // 旧表改名，把名字让给新表
    db.exec('ALTER TABLE receipts RENAME TO _v1_receipts')
    db.exec('ALTER TABLE expense_lists RENAME TO _v1_expense_lists')
    db.exec('ALTER TABLE expense_items RENAME TO _v1_expense_items')
    if (tableExists(db, 'trips')) db.exec('ALTER TABLE trips RENAME TO _v1_trips')

    createSchema(db)
    seedUsers(db)

    expect = migrateV1(db, { uploadDir })
    verifyMigration(db, expect)

    db.exec(`
      DROP TABLE IF EXISTS _v1_expense_items;
      DROP TABLE IF EXISTS _v1_expense_lists;
      DROP TABLE IF EXISTS _v1_trips;
      DROP TABLE IF EXISTS _v1_receipts;
    `)
    db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
      .run(2, 'migrate-v1-to-v2', Date.now())
    db.pragma('user_version = 2')
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  } finally {
    db.pragma('foreign_keys = ON')
  }

  applyV3(db)
  applyV4(db)
  applyV5(db)
  applyV6(db)
  applyV7(db)
  applyV8(db)
  applyV9(db)
  applyV10(db)
  applyV11(db)
  return { fresh: false, migrated: true, expect }
}
