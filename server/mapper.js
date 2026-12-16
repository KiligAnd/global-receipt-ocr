// 数据库行 → 接口返回结构
// 原则：对前端的字段名保持不变（camelCase），只在这里做金额单位换算
// 这样前端页面几乎不用改，改动集中在服务端

import { db } from './db.js'
import { fromMinor, fromRateInt, rmbFromMinor } from './money.js'

const parseJson = (s) => {
  if (s == null || s === '') return null
  try { return JSON.parse(s) } catch { return null }
}

// 票据图片地址（按段序）
export function imageUrlsOf(receiptId) {
  return db.prepare('SELECT file_name FROM receipt_images WHERE receipt_id = ? ORDER BY seq')
    .all(receiptId)
    .map((r) => `/uploads/${r.file_name}`)
}

// 票据：前端契约保持 date/desc/total/unitPrice 等旧字段名
export function mapReceipt(row, options = {}) {
  // 列表接口会批量预取图片地址，避免逐行查库
  const urls = options.imageUrls || imageUrlsOf(row.id)
  return {
    id: row.id,
    num: row.num,
    country: row.country,
    currency: row.currency,
    expenseType: row.expense_type,
    // 票据级报销类型：TRAVEL=差旅费，PRIVATE=材料费；老数据为空时前端按消费类型兜底
    bizType: row.biz_type || null,
    // 确认时服务端取下的汇率快照：业务员只读，汇率日期可能早于票据日期
    rate: fromRateInt(row.rate_int),
    rateDate: row.rate_date || null,
    rateSource: row.rate_source || null,
    // 人民币总价：确认时按汇率换算后的快照
    totalRmb: rmbFromMinor(row.rmb_amount),
    date: row.bill_date,
    desc: row.description,
    unitPrice: fromMinor(row.unit_price, row.currency),
    quantity: row.quantity,
    total: fromMinor(row.total_amount, row.currency),
    taxAmount: fromMinor(row.tax_amount, row.currency),
    invoiceNo: row.invoice_no,
    status: row.status,
    failReason: row.fail_reason,
    retryCount: row.retry_count,
    usedIn: row.list_num || null,
    listId: row.list_id || null,
    // 已入清单时带出该清单的汇率与人民币金额，供列表直接展示（未入清单为 null）
    listRate: fromRateInt(row.item_rate_int),
    listRmb: rmbFromMinor(row.item_rmb),
    imageUrl: urls[0] || null,
    imageUrls: urls,
    confidence: row.confidence_score,
    createdAt: row.created_at,
    merchantName: row.merchant,
    merchantZh: row.merchant_zh || null,
    receiptNum: row.receipt_num || null,
    dateRaw: row.date_raw || null,
    // 税号：taxIdValid 为 null 表示该国无公开校验算法，不是校验失败
    taxId: row.tax_id || null,
    taxIdType: row.tax_id_type || null,
    taxIdValid: row.tax_id_valid == null ? null : !!row.tax_id_valid,
    paymentMethod: row.payment_method || null,
    handwrittenNotes: parseJson(row.handwritten_notes) || [],
    purpose: row.purpose || '',
    remark: row.remark || '',
    taxSource: row.tax_source || null,
    taxRoundingDiff: row.tax_rounding_diff ?? null,
    taxInfo: parseJson(row.tax_info),
    // 金额口径与接口算好的差额：gross=明细含税，net=明细未税（税单列在票级）
    amountLayer: row.amount_layer || null,
    amountGap: row.amount_gap ?? null,
    taxGap: row.tax_gap ?? null,
    documentType: row.document_type || null,
    countryConfidence: row.country_confidence || null,
    countryEvidence: parseJson(row.country_evidence) || [],
    expenseTypeOcr: row.expense_type_ocr || null,
    expenseTypeSelected: row.expense_type_selected || null,
    expenseTypeConfidence: row.expense_type_confidence || null,
    // 报销辅助信息：主要人员与项目号由业务员手工填写
    participants: row.participants || '',
    participantCount: row.participant_count ?? null,
    projectNo: row.project_no || '',
    details: parseJson(row.details),
    confidenceLevel: row.confidence_doc,
    confidenceSource: row.confidence_source,
    confidenceFields: parseJson(row.confidence_fields),
    reviewStatus: row.review_status,
    warnings: parseJson(row.warnings),
    tripId: row.trip_id || null,
    dupLevel: row.dup_level,
    dupRefNum: row.dup_ref_num,
    dupNote: row.dup_note,
    parentId: row.parent_receipt_id,
    splitIndex: row.split_index,
    batchId: row.batch_id,
    ownerId: row.owner_id,
  }
}

// 批量映射：一次查出全部票据的图片，避免 N+1
export function mapReceipts(rows) {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const images = db.prepare(`
    SELECT receipt_id, file_name FROM receipt_images
    WHERE receipt_id IN (${ids.map(() => '?').join(',')}) ORDER BY seq
  `).all(...ids)
  const urlMap = new Map()
  for (const img of images) {
    if (!urlMap.has(img.receipt_id)) urlMap.set(img.receipt_id, [])
    urlMap.get(img.receipt_id).push(`/uploads/${img.file_name}`)
  }
  return rows.map((r) => mapReceipt(r, { imageUrls: urlMap.get(r.id) || [] }))
}

export function countriesOfTrip(tripId) {
  return db.prepare('SELECT country_code FROM trip_countries WHERE trip_id = ? ORDER BY seq')
    .all(tripId)
    .map((r) => r.country_code)
}

export function mapTrip(row) {
  const countries = countriesOfTrip(row.id)
  return {
    id: row.id,
    num: row.num,
    title: row.title,
    country: countries[0] || null, // 前端沿用单国家字段，取首个
    countries, // 完整多选国家
    purpose: row.purpose || '',
    dateFrom: row.date_from,
    dateTo: row.date_to,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// 清单：tripIds/trips 保留旧契约（前端行程筛选依赖）
// options.summary=true 时不查明细，改用路由侧批量统计的 itemCount，供列表页使用
export function mapList(row, options = {}) {
  const summary = options.summary === true
  const stats = options.stats || {}

  const items = summary ? [] : db.prepare(`
    SELECT i.*, r.merchant, r.invoice_no, r.description AS receipt_desc, r.expense_type
    FROM expense_items i
    JOIN receipts r ON r.id = i.receipt_id
    WHERE i.list_id = ? ORDER BY i.seq
  `).all(row.id)
  const itemCount = summary ? (stats.itemCount || 0) : items.length
  const trips = db.prepare(`
    SELECT t.id, t.num, t.title FROM trips t
    JOIN list_trips lt ON lt.trip_id = t.id
    WHERE lt.list_id = ? ORDER BY t.created_at
  `).all(row.id)

  // 多币种清单：按币种分组小计（外币合计字段对多币种没有意义，改由这里给）
  const totalsByCurrency = new Map()
  for (const i of items) {
    totalsByCurrency.set(i.currency, (totalsByCurrency.get(i.currency) || 0) + i.total_amount)
  }
  const currencyTotals = [...totalsByCurrency.entries()].map(([code, amount]) => ({
    currency: code,
    total: fromMinor(amount, code),
  }))

  return {
    id: row.id,
    num: row.num,
    title: row.title,
    // 报销类型：TRAVEL=差旅费，PRIVATE=报账单-对私（材料费）
    bizType: row.biz_type || 'TRAVEL',
    projectNo: row.project_no || '',
    country: row.country,
    currency: row.currency,
    status: row.status,
    pushStatus: row.push_status || 'not_pushed',
    bipReportNo: row.bip_report_no || null,
    bipReportId: row.bip_report_id || null,
    bipState: row.bip_state || null,
    pushedAt: row.pushed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at,
    rate: row.currency === 'MULTI' ? null : fromRateInt(row.rate_int),
    rateSource: row.currency === 'MULTI' ? null : row.rate_source,
    rateRef: row.currency === 'MULTI' ? null : fromRateInt(row.rate_ref_int),
    totalForeign: row.currency === 'MULTI' ? null : fromMinor(row.total_foreign, row.currency),
    totalRmb: rmbFromMinor(row.total_rmb),
    currencyTotals,
    itemCount,
    // 业务员只需要知道驳回原因，审核意见计数只在财务端展示
    rejectReason: stats.rejectReason || null,
    rejectNote: stats.rejectNote || null,
    tripIds: trips.map((t) => t.id),
    trips: trips.map((t) => ({ id: t.id, num: t.num, title: t.title })),
    items: items.map((i) => ({
      receiptId: i.receipt_id,
      num: i.id,
      date: i.bill_date,
      desc: i.description,
      merchant: i.merchant || '',
      invoiceNo: i.invoice_no || '',
      expenseType: i.expense_type || '',
      totalPrice: fromMinor(i.total_amount, i.currency),
      currency: i.currency,
      rate: fromRateInt(i.rate_int),
      rateDate: i.rate_date || null,
      rmb: rmbFromMinor(i.rmb_amount),
      remark: i.remark || '',
      participants: i.participants || '',
      participantCount: i.participant_count ?? null,
      projectNo: i.project_no || '',
      bipBillId: i.bip_bill_id || null,
      bipBillNo: i.bip_bill_no || null,
      bipInvoiceId: i.bip_invoice_id || null,
      bipInvoiceNo: i.bip_invoice_no || null,
    })),
  }
}

export function mapBatch(row) {
  if (!row) return null
  return {
    id: row.id,
    batchNo: row.num,
    country: row.country,
    expenseType: row.expense_type,
    total: row.total_count,
    done: row.done_count,
    failed: row.failed_count,
    status: row.status,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  }
}
