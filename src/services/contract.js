// 接口契约适配层
// 作用：新契约（V1.4 / ERP）与现有页面字段之间的唯一转换点
// 原则：页面不直接认后端枚举，只认这里导出的常量与转换函数
import { CURRENCY_DIGITS } from '@/utils/format'
import { CATEGORY_DEFAULT_CODE, EXPENSE_TYPES, consumptionRule } from '@/config/expenseTypes'

// 金额在库里按最小单位存（分/元），页面按币种小数位展示
// 币种小数位统一放在 utils/format，这里不再单独维护一份，避免日元等零小数币种换算错位
export function currencyDigits(currency, digits) {
  if (digits != null) return Number(digits)
  return CURRENCY_DIGITS[currency] ?? 2
}

export function toMajor(minor, currency, digits) {
  if (minor == null || minor === '') return null
  const d = currencyDigits(currency, digits)
  return Number((Number(minor) / Math.pow(10, d)).toFixed(d))
}

export function toMinor(major, currency, digits) {
  if (major == null || major === '') return null
  const d = currencyDigits(currency, digits)
  return Math.round(Number(major) * Math.pow(10, d))
}

export const RECEIPT_STATUS_TO_API = {
  queued: 'RECOGNIZING',
  recognizing: 'RECOGNIZING',
  pending: 'PENDING',
  confirmed: 'CONFIRMED',
  used: 'IN_LIST',
  failed: 'FAILED',
}

export const RECEIPT_STATUS_TO_UI = {
  RECOGNIZING: 'recognizing',
  FAILED: 'failed',
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  IN_LIST: 'used',
}

export const LIST_STATUS_TO_API = {
  draft: 'SAVED',
  pending_review: 'SAVED',
  approved: 'SAVED',
  rejected: 'REJECTED',
  pushing: 'PUSHING',
  pushed: 'PUSHED',
}

export const LIST_STATUS_TO_UI = {
  SAVED: 'draft',
  PUSHING: 'pushing',
  PUSHED: 'pushed',
  APPROVED: 'approved',
  REJECTED: 'rejected',
}

export const TRIP_STATUS_TO_UI = {
  ACTIVE: 'active',
  GROUPED: 'grouped',
  PUSHED: 'pushed',
  ARCHIVED: 'archived',
}

// 页面历史枚举 → 后端枚举，兼容早期演示数据
const UI_TO_ERP_EXPENSE = {
  lodging: 'ACCOMMODATION',
  transport: 'TRANSPORT',
  living: 'LIVING',
  meal: 'LIVING',
  material: 'MATERIAL',
  communication: 'COMMUNICATION',
  other: 'OTHER',
}

const ERP_TO_UI_EXPENSE = {
  ACCOMMODATION: 'lodging',
  TRANSPORT: 'transport',
  LIVING: 'living',
  MATERIAL: 'material',
  COMMUNICATION: 'communication',
  OTHER: 'other',
}

// 6 类消费类型的 key/label/code 统一由 config 维护，这里只用于判断传入值是否已经是后端枚举
const ERP_EXPENSE_TYPES = new Set(EXPENSE_TYPES.map((t) => t.code))

export const toErpExpenseType = (key) => {
  const value = String(key || '')
  if (/^(YZ|IC)\d+$/i.test(value)) return value.toUpperCase()
  if (ERP_EXPENSE_TYPES.has(value.toUpperCase())) return value.toUpperCase()
  return UI_TO_ERP_EXPENSE[value] || 'OTHER'
}

const BIP_TO_UI_EXPENSE = {
  YZ002: 'lodging',
  YZ021: 'lodging',
  YZ001: 'living',
  YZ003: 'transport',
  YZ017: 'transport',
  YZ050: 'transport',
  YZ062: 'transport',
  IC002: 'transport',
  IC003: 'transport',
  IC005: 'transport',
  IC006: 'transport',
  YZ005: 'communication',
  YZ028: 'material',
  YZ029: 'material',
  YZ027: 'material',
  YZ023: 'other',
  IC007: 'other',
  YZ035: 'other',
}

export const toUiExpenseType = (code) => {
  const value = String(code || '').trim()
  if (!value) return 'other'
  const lower = value.toLowerCase()
  if (['lodging', 'transport', 'living', 'material', 'communication', 'other'].includes(lower)) return lower
  if (ERP_TO_UI_EXPENSE[value]) return ERP_TO_UI_EXPENSE[value]
  if (lower === 'meal') return 'living'
  return BIP_TO_UI_EXPENSE[value.toUpperCase()] || 'other'
}

// 本期只开放 3 个报销单类型
export const REIMBURSE_TYPES = [
  { code: 'RBSM006', label: '差旅费报销单' },
  { code: 'RBSM005', label: '通用报销单' },
  { code: 'RBSM034', label: '业务接待报账单' },
]

export function newRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

export function isRequestIdConflict(error) {
  return /requestId\s*已用于另一笔保存请求/i.test(String(error?.message || error || ''))
}

export function isDuplicateInvoiceError(error) {
  if (isRequestIdConflict(error)) return false
  const message = String(error?.message || error || '')
  return /发票号(?:码)?已存在|发票号.*存在|重复发票/.test(message)
}

// 兼容两种错误包：旧 { error: "..." }，新 { error: { code, message, details } }
export function normalizeApiError(json, status) {
  const raw = json && json.error
  const err = new Error(
    (raw && typeof raw === 'object' && raw.message) ||
      (typeof raw === 'string' && raw) ||
      (json && typeof json === 'object' && (json.msg || json.message)) ||
      `请求失败(${status})`,
  )
  err.status = status
  if (raw && typeof raw === 'object') {
    err.code = raw.code
    err.details = raw.details
  } else {
    err.code = json && json.code
  }
  err.data = json && json.data
  return err
}

// 新契约票据 → 现有页面用的票据字段
export function receiptToView(r, digitsMap = {}) {
  if (!r) return r
  const currency = r.currency || 'CNY'
  const digits = digitsMap[currency]
  const imageUrl = r.images?.[0]?.url ?? r.imageUrl ?? null
  const imageUrls = r.images?.map((x) => x.url).filter(Boolean) ?? r.imageUrls ?? []
  return {
    ...r,
    country: r.country || 'CN',
    currency,
    date: r.billDate ?? r.date ?? null,
    desc: r.description ?? r.desc ?? '',
    total: toMajor(r.totalAmount ?? r.total, currency, digits),
    totalAmountMinor: r.totalAmount ?? null,
    unitPrice: toMajor(r.unitPrice, currency, digits),
    taxAmount: toMajor(r.taxAmount, currency, digits),
    amountCny: toMajor(r.amountCny, 'CNY', digitsMap.CNY),
    merchantName: r.merchant ?? r.merchantName ?? null,
    expenseType: r.expenseType ? toUiExpenseType(r.expenseType) : null,
    expenseTypeCode: r.expenseType ?? null,
    expenseTypeRaw: r.expenseType ?? null,
    status: RECEIPT_STATUS_TO_UI[r.receiptStatus] || r.status,
    rate: r.rate != null ? Number(r.rate) : r.rate,
    // 图片地址保持接口原样（/api/files/xxx），由页面用 resolveImageUrl 补网关基址与令牌
    imageUrl,
    imageUrls,
    imageMime: r.images?.[0]?.mime ?? r.imageMime ?? null,
    imageMimes: r.images?.map((x) => x.mime) ?? r.imageMimes ?? [],
  }
}

function numberOrNull(value) {
  if (value === '' || value == null) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function textOrNull(value) {
  if (value == null) return null
  const text = String(value).trim()
  return text || null
}

function pickInvoice(data) {
  if (Array.isArray(data?.invoices) && data.invoices.length) return data.invoices[0] || {}
  return data?.invoice || data || {}
}

// 新识别接口（snake_case）→ 确认页草稿（页面现有字段）
export function recognitionToDraft(data, { imageUrl = null, splitId = null, page = null } = {}) {
  const root = data || {}
  const invoice = pickInvoice(root)
  const rawItems = Array.isArray(invoice.items) ? invoice.items : []
  const details = rawItems.map((item) => {
    const netAmount = numberOrNull(item.net_amount ?? item.netAmount)
    const taxAmount = numberOrNull(item.tax_amount ?? item.taxAmount)
    let amount = numberOrNull(item.amount)
    if (amount == null && (netAmount != null || taxAmount != null)) {
      amount = Math.round(((netAmount || 0) + (taxAmount || 0)) * 100) / 100
    }
    return {
      name: item.name || '',
      quantity: numberOrNull(item.quantity) ?? '',
      unit: item.unit || '',
      unitPrice: numberOrNull(item.unit_price ?? item.unitPrice) ?? '',
      netAmount: netAmount ?? amount ?? '',
      taxAmount: taxAmount ?? '',
      amount: amount ?? '',
      lineType: item.line_type ?? item.lineType ?? null,
      confidence: numberOrNull(item.confidence),
      modified: false,
    }
  })

  const category = textOrNull(root.expense_type ?? root.expenseType)
  const consumptionType = root.consumption_type || root.consumptionType || {}
  const consumptionCode = textOrNull(consumptionType.code)?.toUpperCase() ||
    CATEGORY_DEFAULT_CODE[String(category || '').toLowerCase()] || null
  const consumptionName = textOrNull(consumptionType.name)
  const [bizType] = consumptionRule(consumptionCode, consumptionName, category)
  const description = textOrNull(invoice.description) ||
    (details.length > 1
      ? `${details[0]?.name || invoice.merchant_name || '未识别到明细'} 等${details.length}项`
      : details[0]?.name || invoice.merchant_name || invoice.merchantName || '')

  return {
    draft: true,
    status: 'pending',
    country: textOrNull(root.country),
    currency: textOrNull(root.currency) || 'CNY',
    date: textOrNull(invoice.date),
    desc: description,
    total: numberOrNull(invoice.total_amount ?? invoice.totalAmount),
    taxAmount: numberOrNull(invoice.tax_amount ?? invoice.taxAmount),
    unitPrice: numberOrNull(invoice.unit_price ?? invoice.unitPrice),
    quantity: numberOrNull(invoice.quantity),
    purpose: textOrNull(invoice.purpose),
    remark: textOrNull(invoice.remark),
    merchantName: textOrNull(invoice.merchant_name ?? invoice.merchantName),
    merchantNameZh: textOrNull(invoice.merchant_name_zh ?? invoice.merchantNameZh),
    invoiceNo: textOrNull(invoice.invoice_no ?? invoice.invoiceNo),
    receiptNum: textOrNull(invoice.receipt_num ?? invoice.receiptNum),
    expenseType: category,
    expenseTypeOcr: category,
    expenseTypeCode: consumptionCode,
    expenseTypeName: consumptionName,
    bizType: consumptionName === '其他' ? '' : bizType,
    details,
    confidenceLevel: textOrNull(root.confidence_level ?? root.confidenceLevel),
    confidenceScore: numberOrNull(root.confidence_score ?? root.confidenceScore),
    confidenceFields: root.fields || root.confidenceFields || null,
    reviewStatus: textOrNull(root.review_status ?? root.reviewStatus),
    warnings: Array.isArray(root.warnings) ? root.warnings : [],
    documentType: textOrNull(root.document_type ?? root.documentType),
    countryConfidence: textOrNull(root.country_confidence ?? root.countryConfidence),
    expenseTypeConfidence: textOrNull(root.expense_type_confidence ?? root.expenseTypeConfidence),
    expenseTypeSource: textOrNull(root.expense_type_source ?? root.expenseTypeSource)
      || (consumptionCode ? 'OCR' : null),
    promptVersion: textOrNull(root.prompt_version ?? root.promptVersion),
    amountLayer: textOrNull(invoice.amount_layer ?? invoice.amountLayer),
    amountGap: numberOrNull(invoice.amount_gap ?? invoice.amountGap),
    taxGap: numberOrNull(invoice.tax_gap ?? invoice.taxGap),
    priceIncludesTax: invoice.price_includes_tax ?? invoice.priceIncludesTax ?? null,
    taxSource: textOrNull(invoice.tax_source ?? invoice.taxSource),
    taxInfo: invoice.tax_info || invoice.taxInfo || null,
    rate: numberOrNull(invoice.exchange_rate ?? invoice.exchangeRate),
    rateDate: textOrNull(invoice.exchange_rate_date ?? invoice.exchangeRateDate),
    imageUrl: imageUrl || null,
    imageUrls: imageUrl ? [imageUrl] : [],
    sourceImageToken: textOrNull(root.source_image_token ?? root.sourceImageToken),
    // 附件上传后的 OSS 文件标识，保存票据时原样回传，后端据此写 OCR_RECEIPT_IMAGE
    fileKey: textOrNull(root.file_key ?? root.fileKey),
    // 影像内容哈希，与 fileKey 是两个不同的值：fileKey 定位文件，SHA256 校验内容
    // 后端图片表 SHA256 列用它，缺了会撞非空约束导致整笔保存失败
    imageSha256: textOrNull(root.image_sha256 ?? root.imageSha256),
    attachmentAss: textOrNull(root.attachment_ass ?? root.attachmentAss) || 'ocr',
    splitId: splitId || null,
    page: page == null ? null : Number(page),
  }
}

// 确认页表单 → 保存识别票据接口（snake_case）
export function detailsToItems(details) {
  if (!Array.isArray(details)) return []
  return details.map((item) => ({
    name: textOrNull(item.name) || '',
    quantity: numberOrNull(item.quantity),
    unit: textOrNull(item.unit),
    unit_price: numberOrNull(item.unitPrice),
    amount: numberOrNull(item.amount),
    net_amount: numberOrNull(item.netAmount),
    tax_amount: numberOrNull(item.taxAmount),
    line_type: item.lineType || 'item',
    confidence: numberOrNull(item.confidence),
  }))
}

export function receiptDraftToSavePayload(source = {}) {
  const details = Array.isArray(source.details) ? source.details : []
  const totalQuantity = numberOrNull(source.quantity) ??
    (details.some((item) => numberOrNull(item.quantity) != null)
      ? details.reduce((sum, item) => sum + (numberOrNull(item.quantity) || 0), 0)
      : null)
  const expenseCode = textOrNull(source.expenseTypeCode)
  const expenseType = /^(YZ|IC)\d+$/i.test(expenseCode || '')
    ? expenseCode.toUpperCase()
    : toErpExpenseType(expenseCode || source.expenseTypeCategory || source.expenseType)
  const payload = {
    country: textOrNull(source.country),
    currency: textOrNull(source.currency) || 'CNY',
    expense_type: expenseType,
    receipt_date: textOrNull(source.date),
    merchant_name: textOrNull(source.merchantName),
    invoice_no: textOrNull(source.invoiceNo),
    total_price: numberOrNull(source.total),
    tax_amount: numberOrNull(source.taxAmount),
    total_quantity: totalQuantity,
    description: textOrNull(source.desc),
    items: detailsToItems(details),
    confidence_level: textOrNull(source.confidenceLevel),
    confidence_score: numberOrNull(source.confidenceScore),
    confidence_fields: source.confidenceFields && typeof source.confidenceFields === 'object'
      ? source.confidenceFields
      : null,
    review_status: textOrNull(source.reviewStatus),
    document_type: textOrNull(source.documentType),
    country_confidence: textOrNull(source.countryConfidence),
    expense_type_confidence: textOrNull(source.expenseTypeConfidence),
    expense_type_source: textOrNull(source.expenseTypeSource),
    warnings: Array.isArray(source.warnings) ? source.warnings : [],
    source_image_token: textOrNull(source.sourceImageToken),
    // file_key 定位附件文件；image_sha256 是影像内容哈希，两者都要带，后端图片行各自一列
    file_key: textOrNull(source.fileKey),
    image_sha256: textOrNull(source.imageSha256),
    attachment_ass: textOrNull(source.attachmentAss) || 'ocr',
    split_id: textOrNull(source.splitId),
    page: numberOrNull(source.page),
    exchange_rate: numberOrNull(source.exchangeRate),
    exchange_rate_date: textOrNull(source.exchangeRateDate),
    start_city_id: textOrNull(source.startCityId),
    start_city_code: textOrNull(source.startCityCode),
    start_city_name: textOrNull(source.startCityName),
    dest_city_id: textOrNull(source.destCityId),
    dest_city_code: textOrNull(source.destCityCode),
    dest_city_name: textOrNull(source.destCityName),
    biz_type: textOrNull(source.bizType),
    project_no: textOrNull(source.projectNo),
    participants: textOrNull(source.participants),
    confirm_duplicate: source.confirmDuplicate === true,
    auto_confirm: source.autoConfirm !== false,
  }
  if (payload.source_image_token == null) delete payload.source_image_token
  if (payload.file_key == null) delete payload.file_key
  if (payload.image_sha256 == null) delete payload.image_sha256
  if (payload.split_id == null) delete payload.split_id
  if (payload.page == null) delete payload.page
  if (payload.exchange_rate == null) delete payload.exchange_rate
  if (payload.exchange_rate_date == null) delete payload.exchange_rate_date
  if (payload.start_city_id == null) delete payload.start_city_id
  if (payload.start_city_code == null) delete payload.start_city_code
  if (payload.start_city_name == null) delete payload.start_city_name
  if (payload.dest_city_id == null) delete payload.dest_city_id
  if (payload.dest_city_code == null) delete payload.dest_city_code
  if (payload.dest_city_name == null) delete payload.dest_city_name
  return payload
}

// 新契约清单 → 现有页面用的清单字段；金额按币种小数位还原
export function listToView(l) {
  if (!l) return l
  const currencies = (l.currencies || []).map((c) => ({
    ...c,
    foreignTotal: toMajor(c.foreignTotal, c.currency),
    rmbTotal: toMajor(c.rmbTotal, 'CNY'),
  }))
  const items = (l.items || []).map((it) => ({
    ...it,
    date: it.date ?? it.billDate ?? null,
    desc: it.desc ?? it.description ?? '',
    totalPrice: it.totalPrice != null ? it.totalPrice : toMajor(it.totalAmount, it.currency || l.currency),
    rmb: it.rmb != null ? it.rmb : toMajor(it.rmbAmount ?? it.amountCny, 'CNY'),
  }))
  return {
    ...l,
    status: LIST_STATUS_TO_UI[l.listStatus] || l.status,
    itemCount: l.itemCount ?? items.length,
    items,
    currencies,
    totalRmb: toMajor(l.totalRmb, 'CNY'),
  }
}

// 新契约行程 → 现有页面用的行程字段；金额合计按分币种累加
export function tripToView(t, digitsMap = {}) {
  if (!t) return t
  const currencies = (t.currencies || []).map((c) => ({
    ...c,
    total: toMajor(c.total, c.currency),
  }))
  const primary = currencies[0]
  return {
    ...t,
    status: TRIP_STATUS_TO_UI[t.tripStatus] || t.status,
    count: t.receiptCount ?? t.count ?? 0,
    currencies,
    receipts: (t.receipts || []).map((r) => receiptToView(r, digitsMap)),
    currency: t.currency ?? primary?.currency ?? null,
    total: t.total ?? primary?.total ?? 0,
  }
}
