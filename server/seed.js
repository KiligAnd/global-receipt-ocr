// 演示种子数据（v2 结构）
// 首次启动空库时写入，保证打开即有完整故事：待确认 / 已确认 / 草稿清单 / 已审核清单
// 金额全部按最小货币单位存储，汇率按 ×1e6 存储

import { randomUUID } from 'node:crypto'
import { toMinor, toRateInt, toRmbMinor } from './money.js'
import { DEFAULT_OWNER_ID } from './constants.js'

const now = Date.now()
const day = 86400000

// country / currency / type / date / desc / total（主单位）/ status
const RECEIPTS = [
  { key: 'R1', country: 'JP', currency: 'JPY', type: 'lodging', date: '2026-08-15', desc: '东京新宿华盛顿酒店 住宿费', total: 15000, status: 'confirmed', confidence: 90, level: 'high', merchant: '東京新宿ワシントンホテル', offset: 20 },
  { key: 'R2', country: 'JP', currency: 'JPY', type: 'transport', date: '2026-08-15', desc: '东京站-新干线（东京→京都）', total: 13800, status: 'confirmed', confidence: 94, level: 'high', merchant: 'JR東海', offset: 20 },
  { key: 'R3', country: 'JP', currency: 'JPY', type: 'meal', date: '2026-08-16', desc: '涩谷寿司三味 晚餐', total: 4200, status: 'confirmed', confidence: 92, level: 'high', merchant: '渋谷寿司三味', offset: 19 },
  { key: 'R4', country: 'JP', currency: 'JPY', type: 'meal', date: '2026-08-16', desc: '7-Eleven便利店 早餐', total: 850, status: 'pending', confidence: 78, level: 'medium', merchant: '7-Eleven', offset: 19 },
  { key: 'R5', country: 'DE', currency: 'EUR', type: 'lodging', date: '2026-08-10', desc: '法兰克福万豪酒店 住宿费', total: 120, status: 'used', confidence: 95, level: 'high', merchant: 'Frankfurt Marriott Hotel', offset: 26 },
  { key: 'R6', country: 'DE', currency: 'EUR', type: 'transport', date: '2026-08-10', desc: '法兰克福机场出租车', total: 35, status: 'confirmed', confidence: 91, level: 'high', merchant: 'Taxi Frankfurt', offset: 26 },
  { key: 'R7', country: 'DE', currency: 'EUR', type: 'meal', date: '2026-08-11', desc: '慕尼黑HB啤酒屋 餐饮', total: 48, status: 'confirmed', confidence: 89, level: 'medium', merchant: 'Hofbräuhaus München', offset: 25 },
  { key: 'R8', country: 'DE', currency: 'EUR', type: 'transport', date: '2026-08-11', desc: 'DB铁路 法兰克福→慕尼黑', total: 89, status: 'confirmed', confidence: 93, level: 'high', merchant: 'Deutsche Bahn', offset: 25 },
  { key: 'R9', country: 'US', currency: 'USD', type: 'lodging', date: '2026-07-20', desc: '纽约曼哈顿希尔顿酒店', total: 320, status: 'used', confidence: 95, level: 'high', merchant: 'Hilton Manhattan', offset: 45 },
  { key: 'R10', country: 'US', currency: 'USD', type: 'meal', date: '2026-07-20', desc: 'Shake Shack 午餐', total: 18, status: 'confirmed', confidence: 90, level: 'high', merchant: 'Shake Shack', offset: 45 },
]

const LISTS = [
  { key: 'L1', num: 'EL-20260825-001', title: '2026年8月日本出差报销', country: 'JP', currency: 'JPY', rate: 0.048, status: 'draft', offset: 12, receipts: ['R1', 'R2', 'R3'] },
  { key: 'L2', num: 'EL-20260820-001', title: '2026年8月德国出差报销', country: 'DE', currency: 'EUR', rate: 7.85, status: 'approved', offset: 15, receipts: ['R5', 'R6', 'R7', 'R8'], remarks: { R6: '机场到酒店' } },
  { key: 'L3', num: 'EL-20260801-001', title: '2026年7月美国出差报销', country: 'US', currency: 'USD', rate: 7.25, status: 'approved', offset: 40, receipts: ['R9'] },
]

function insertSeed(db) {
  const insReceipt = db.prepare(`
    INSERT INTO receipts (id, num, owner_id, country, currency, expense_type, bill_date, merchant, description,
      total_amount, status, confidence_doc, confidence_score, confidence_source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'document', ?, ?)
  `)
  const insList = db.prepare(`
    INSERT INTO expense_lists (id, num, owner_id, title, country, currency, rate_int, rate_source,
      rate_date, status, total_foreign, total_rmb, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'legacy-default', '2026-01-01', ?, 0, 0, ?, ?)
  `)
  const insItem = db.prepare(`
    INSERT INTO expense_items (id, list_id, receipt_id, seq, bill_date, description,
      total_amount, currency, rate_int, rmb_amount, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  db.transaction(() => {
    const idByKey = new Map()

    for (const r of RECEIPTS) {
      const id = randomUUID()
      idByKey.set(r.key, id)
      insReceipt.run(
        id, `RC-20260815-${String(RECEIPTS.indexOf(r) + 1).padStart(3, '0')}`,
        DEFAULT_OWNER_ID, r.country, r.currency, r.type, r.date, r.merchant, r.desc,
        toMinor(r.total, r.currency), r.status, r.level, r.confidence,
        now - r.offset * day, now - r.offset * day,
      )
    }

    for (const l of LISTS) {
      const listId = randomUUID()
      idByKey.set(l.key, listId)
      const rateInt = toRateInt(l.rate)
      insList.run(
        listId, l.num, DEFAULT_OWNER_ID, l.title, l.country, l.currency,
        rateInt, l.status, now - l.offset * day, now - l.offset * day,
      )

      let foreignTotal = 0
      let rmbTotal = 0
      l.receipts.forEach((rkey, index) => {
        const r = RECEIPTS.find((x) => x.key === rkey)
        const receiptId = idByKey.get(rkey)
        const totalMinor = toMinor(r.total, l.currency)
        const rmbMinor = toRmbMinor(totalMinor, rateInt, l.currency)
        foreignTotal += totalMinor
        rmbTotal += rmbMinor
        insItem.run(
          `${listId}-I${index + 1}`, listId, receiptId, index + 1,
          r.date, r.desc, totalMinor, l.currency, rateInt, rmbMinor, l.remarks?.[rkey] || '',
        )
        // 已审核清单的票据置为已使用并占用
        if (l.status === 'approved') {
          db.prepare("UPDATE receipts SET status = 'used', list_id = ? WHERE id = ?").run(listId, receiptId)
        } else {
          db.prepare('UPDATE receipts SET list_id = ? WHERE id = ?').run(listId, receiptId)
        }
      })

      db.prepare('UPDATE expense_lists SET total_foreign = ?, total_rmb = ? WHERE id = ?')
        .run(foreignTotal, rmbTotal, listId)
    }
  })()
}

export function seedIfEmpty(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM receipts').get().c
  if (count === 0) {
    insertSeed(db)
    console.log('[db] 空库已写入演示种子数据')
  }
}

// 演示重置：按外键顺序清空业务表后重新播种（主数据与账号保留）
export function resetDemo(db) {
  db.transaction(() => {
    db.prepare('DELETE FROM review_opinions').run()
    db.prepare('DELETE FROM reviews').run()
    db.prepare('DELETE FROM list_checks').run()
    db.prepare('DELETE FROM exports').run()
    db.prepare('DELETE FROM audit_log').run()
    db.prepare('DELETE FROM ocr_runs').run()
    db.prepare('DELETE FROM expense_items').run()
    db.prepare('DELETE FROM list_trips').run()
    db.prepare('DELETE FROM expense_lists').run()
    db.prepare('DELETE FROM receipts').run()
    db.prepare('DELETE FROM trip_countries').run()
    db.prepare('DELETE FROM trips').run()
    db.prepare('DELETE FROM batches').run()
  })()
  insertSeed(db)
}
