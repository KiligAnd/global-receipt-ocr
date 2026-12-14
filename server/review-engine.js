// 审核意见引擎
// 设计原则：确定性规则优先，LLM 只在后续版本做补充判断
// 每条意见必须能定位到「哪张票 + 哪个字段」，无法定位的不生成（否则财务无法处理）

import { randomUUID } from 'node:crypto'
import { db } from './db.js'
import { fromMinor, fromRateInt, rmbFromMinor, toRateInt } from './money.js'
import { currencyOfCountry } from './migrate.js'
import { peekExchangeRate } from './exchange-rate.js'
import { categoryOf, typeValuesOfCategory } from './consumption-types.js'

const RATE_DEVIATION = 0.03 // 汇率偏离阈值 3%
const OUTLIER_RATIO = 0.5 // 金额离群：偏离均值 50%
const LOW_CONFIDENCE = 70

// 参考汇率：只用清单上记录的参考值（本地台账已下线，不再查 rates 表）
function referenceRate(list) {
  return list.rate_ref_int || null
}

// 费用标准：取当前生效的一条
function standardOf(country, expenseType) {
  const today = new Date().toISOString().slice(0, 10)
  return db.prepare(`
    SELECT * FROM expense_standards
    WHERE country = ? AND expense_type = ?
      AND effective_from <= ?
      AND (effective_to IS NULL OR effective_to >= ?)
    ORDER BY effective_from DESC LIMIT 1
  `).get(country, expenseType, today, today)
}

// 同商户近 12 个月同类消费均值
// 库里 expense_type 可能是中文名（新）也可能是小写类别（老），按类别把两种写法都带上
function merchantAverage(receipt) {
  if (!receipt.merchant) return null
  const values = typeValuesOfCategory(categoryOf(receipt.expense_type))
  const row = db.prepare(`
    SELECT AVG(total_amount) AS avg_amount, COUNT(*) AS cnt
    FROM receipts
    WHERE merchant = ? AND expense_type IN (${values.map(() => '?').join(',')}) AND currency = ?
      AND deleted_at IS NULL AND id != ?
      AND bill_date >= date('now', '-12 months')
  `).get(receipt.merchant, ...values, receipt.currency, receipt.id)
  if (!row || !row.cnt || row.cnt < 2) return null
  return row.avg_amount
}

function opinion({ listId, round, receipt, type, level, title, detail, evidence, field }) {
  return {
    id: randomUUID(),
    listId,
    round,
    receiptId: receipt?.id || null,
    type,
    level,
    title,
    detail,
    evidence: evidence == null ? null : JSON.stringify(evidence),
    field: field || null,
    createdAt: Date.now(),
  }
}

/**
 * 生成一个清单的全部审核意见
 * @returns {{ blocking: Array, warnings: Array, opinions: Array }}
 */
export function generateOpinions(list, round = 1) {
  const opinions = []
  const items = db.prepare('SELECT * FROM expense_items WHERE list_id = ? ORDER BY seq').all(list.id)

  for (const item of items) {
    const receipt = db.prepare('SELECT * FROM receipts WHERE id = ?').get(item.receipt_id)
    if (!receipt) continue

    // 1) 重复票据：库内查重结论直接转为阻断/关注
    if (receipt.dup_level === 'block') {
      opinions.push(opinion({
        listId: list.id, round, receipt, type: 'duplicate', level: 'block',
        title: '疑似重复票据',
        detail: `与已录入票据 ${receipt.dup_ref_num || ''} 存在重复风险`,
        evidence: { refNum: receipt.dup_ref_num, note: receipt.dup_note },
        field: 'invoice_no',
      }))
    } else if (receipt.dup_level === 'warn') {
      opinions.push(opinion({
        listId: list.id, round, receipt, type: 'duplicate', level: 'warn',
        title: '同商户同日同额',
        detail: '存在相同商户、日期与金额的历史票据，请确认是否为不同消费',
        evidence: { refNum: receipt.dup_ref_num },
        field: 'total_amount',
      }))
    }

    // 2) 金额超标：按国家 × 消费类型的费用标准（标准表按模型类别维护）
    const standard = standardOf(receipt.country, categoryOf(receipt.expense_type))
    if (standard) {
      const limit = standard.period === 'per_day' ? standard.limit_amount : standard.limit_amount
      if (receipt.total_amount > limit) {
        opinions.push(opinion({
          listId: list.id, round, receipt, type: 'over_limit', level: 'warn',
          title: '金额超出费用标准',
          detail: `标准 ${fromMinor(limit, receipt.currency)} ${receipt.currency}，本次 ${fromMinor(receipt.total_amount, receipt.currency)}`,
          evidence: { limit, actual: receipt.total_amount, period: standard.period },
          field: 'total_amount',
        }))
      }
    }

    // 3) 金额离群：同商户近 12 个月均值偏离超 50%
    const avg = merchantAverage(receipt)
    if (avg && avg > 0) {
      const diff = Math.abs(receipt.total_amount - avg) / avg
      if (diff > OUTLIER_RATIO) {
        opinions.push(opinion({
          listId: list.id, round, receipt, type: 'outlier', level: 'warn',
          title: '金额与历史差异较大',
          detail: `同商户历史均价 ${fromMinor(Math.round(avg), receipt.currency)}，本次偏离 ${(diff * 100).toFixed(0)}%`,
          evidence: { average: Math.round(avg), actual: receipt.total_amount, ratio: Number(diff.toFixed(3)) },
          field: 'total_amount',
        }))
      }
    }

    // 4) 要素矛盾：日期不在行程内、币种与国家默认不符
    const trips = db.prepare(`
      SELECT t.date_from, t.date_to FROM trips t
      JOIN list_trips lt ON lt.trip_id = t.id WHERE lt.list_id = ?
    `).all(list.id)
    if (trips.length && receipt.bill_date) {
      const outside = trips.every((t) => receipt.bill_date < t.date_from || receipt.bill_date > t.date_to)
      if (outside) {
        opinions.push(opinion({
          listId: list.id, round, receipt, type: 'conflict', level: 'warn',
          title: '票据日期不在行程区间内',
          detail: `票据日期 ${receipt.bill_date}，行程区间 ${trips.map((t) => `${t.date_from}~${t.date_to}`).join('、')}`,
          evidence: { billDate: receipt.bill_date, trips },
          field: 'bill_date',
        }))
      }
    }
    const defaultCurrency = currencyOfCountry(receipt.country)
    if (receipt.currency !== defaultCurrency) {
      opinions.push(opinion({
        listId: list.id, round, receipt, type: 'conflict', level: 'warn',
        title: '币种与国家默认币种不一致',
        detail: `国家 ${receipt.country} 默认 ${defaultCurrency}，票面 ${receipt.currency}`,
        evidence: { country: receipt.country, currency: receipt.currency, defaultCurrency },
        field: 'currency',
      }))
    }

    // 5) 字段缺失 / 低置信度
    const missing = []
    if (!receipt.bill_date) missing.push('bill_date')
    if (!receipt.merchant) missing.push('merchant')
    if (receipt.total_amount == null) missing.push('total_amount')
    if (receipt.confidence_score != null && receipt.confidence_score < LOW_CONFIDENCE) missing.push('confidence')
    if (missing.length) {
      opinions.push(opinion({
        listId: list.id, round, receipt, type: 'missing_field', level: 'warn',
        title: '关键字段缺失或置信度偏低',
        detail: `待核对字段：${missing.join('、')}`,
        evidence: { fields: missing, confidence: receipt.confidence_score },
        field: missing[0],
      }))
    }
  }

  // 6) 金额勾稽：清单合计必须等于明细之和（阻断，不允许带差提交）
  const sum = db.prepare('SELECT COALESCE(SUM(rmb_amount), 0) AS s FROM expense_items WHERE list_id = ?').get(list.id).s
  if (sum !== list.total_rmb) {
    opinions.push(opinion({
      listId: list.id, round, type: 'sum_mismatch', level: 'block',
      title: '清单合计与明细不等',
      detail: `清单合计 ${rmbFromMinor(list.total_rmb)}，明细合计 ${rmbFromMinor(sum)}`,
      evidence: { listTotal: list.total_rmb, itemSum: sum },
      field: 'total_rmb',
    }))
  }

  // 7) 汇率偏离：与参考汇率相差超过 3%
  // 多币种差旅清单没有清单级汇率，逐票按各自币种比对
  if (list.currency === 'MULTI') {
    const seen = new Set()
    for (const item of items) {
      if (!item.rate_int) continue
      // 参考值用接口同日汇率缓存（与票据上的汇率同源），没有缓存就跳过，避免台账与接口口径打架
      const cachedRate = peekExchangeRate(item.currency, item.rate_date || item.bill_date)
      const itemRef = cachedRate ? toRateInt(cachedRate) : null
      if (!itemRef) continue
      const diff = Math.abs(item.rate_int - itemRef) / itemRef
      if (diff <= RATE_DEVIATION) continue
      const key = `${item.receipt_id}`
      if (seen.has(key)) continue
      seen.add(key)
      const receiptRow = db.prepare('SELECT num FROM receipts WHERE id = ?').get(item.receipt_id)
      opinions.push(opinion({
        listId: list.id, round, type: 'rate_deviation', level: 'warn',
        title: '票据汇率偏离参考汇率',
        detail: `票据 ${receiptRow?.num || ''} 汇率 ${fromRateInt(item.rate_int)}，参考汇率 ${fromRateInt(itemRef)}，偏离 ${(diff * 100).toFixed(1)}%`,
        evidence: { rate: item.rate_int, reference: itemRef, ratio: Number(diff.toFixed(4)) },
        field: 'rate_int',
      }))
    }
  } else {
    const ref = referenceRate(list)
    if (ref && list.rate_int) {
      const diff = Math.abs(list.rate_int - ref) / ref
      if (diff > RATE_DEVIATION) {
        opinions.push(opinion({
          listId: list.id, round, type: 'rate_deviation', level: 'warn',
          title: '清单汇率偏离参考汇率',
          detail: `清单汇率 ${fromRateInt(list.rate_int)}，参考汇率 ${fromRateInt(ref)}，偏离 ${(diff * 100).toFixed(1)}%`,
          evidence: { rate: list.rate_int, reference: ref, ratio: Number(diff.toFixed(4)) },
          field: 'rate_int',
        }))
      }
    }
  }

  return {
    blocking: opinions.filter((o) => o.level === 'block'),
    warnings: opinions.filter((o) => o.level === 'warn'),
    opinions,
  }
}

// 落库：同一轮次先清空再写，避免重复提交产生重复意见
export function saveOpinions(listId, round, opinions) {
  const ins = db.prepare(`
    INSERT INTO review_opinions (id, list_id, round, receipt_id, type, level, title, detail, evidence, field_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  db.transaction(() => {
    db.prepare('DELETE FROM review_opinions WHERE list_id = ? AND round = ?').run(listId, round)
    for (const o of opinions) {
      ins.run(o.id, o.listId, o.round, o.receiptId, o.type, o.level, o.title, o.detail, o.evidence, o.field, o.createdAt)
    }
  })()
}

// 推送前校验（本地版）：结构即将来 IF-08 的 checkResult
export function buildChecks(list) {
  const blocking = []
  const warnings = []

  // 清单内票据必须仍为已确认状态
  const items = db.prepare(`
    SELECT r.id, r.num, r.status FROM expense_items i
    JOIN receipts r ON r.id = i.receipt_id WHERE i.list_id = ?
  `).all(list.id)
  for (const r of items) {
    if (r.status !== 'confirmed' && r.status !== 'used') {
      blocking.push({ type: 'receipt_unavailable', receiptNo: r.num, field: 'status', message: `票据 ${r.num} 当前状态为 ${r.status}` })
    }
  }

  // 金额勾稽
  const sum = db.prepare('SELECT COALESCE(SUM(rmb_amount), 0) AS s FROM expense_items WHERE list_id = ?').get(list.id).s
  if (sum !== list.total_rmb) {
    blocking.push({ type: 'sum_mismatch', field: 'total_rmb', message: '清单合计与明细合计不等' })
  }

  // 汇率有效期校验已随本地台账下线移除：现在汇率来自产品接口，且带汇率日期

  return { blocking, warnings }
}
