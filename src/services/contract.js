// 接口契约适配层
// 作用：新契约（V1.4 / ERP）与现有页面字段之间的唯一转换点
// 原则：页面不直接认后端枚举，只认这里导出的常量与转换函数
import { withOwnerParam } from '@/utils/owner'

// 金额在库里按最小单位存（分/元），页面按币种小数位展示
export const CURRENCY_DIGITS = {
  CNY: 2, USD: 2, EUR: 2, GBP: 2, HKD: 2, MOP: 2, NTD: 2, AUD: 2, CAD: 2, SGD: 2, CHF: 2,
  PHP: 2, TRY: 2, THB: 2, MYR: 2, AED: 2, SAR: 2, RUB: 2, BRL: 2, MXN: 2, ZAR: 2,
  JPY: 2, KRW: 0, IDR: 0, VND: 0, INR: 0,
}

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

// 票级消费类型：业务固定 6 类，BIP code 只是落库值
export const EXPENSE_TYPES = [
  { code: 'ACCOMMODATION', label: '住宿费', bipCode: 'YZ002' },
  { code: 'TRANSPORT', label: '交通费', bipCode: 'YZ003' },
  { code: 'LIVING', label: '生活费', bipCode: 'YZ001' },
  { code: 'MATERIAL', label: '材料费', bipCode: 'YZ012' },
  { code: 'COMMUNICATION', label: '通讯费', bipCode: 'YZ005' },
  { code: 'OTHER', label: '其它', bipCode: 'YZ035' },
]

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

const ERP_EXPENSE_TYPES = new Set(EXPENSE_TYPES.map((t) => t.code))

export const toErpExpenseType = (key) => {
  const value = String(key || '')
  if (ERP_EXPENSE_TYPES.has(value.toUpperCase())) return value.toUpperCase()
  return UI_TO_ERP_EXPENSE[value] || 'OTHER'
}
export const toUiExpenseType = (code) => ERP_TO_UI_EXPENSE[code] || 'other'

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

// 兼容两种错误包：旧 { error: "..." }，新 { error: { code, message, details } }
export function normalizeApiError(json, status) {
  const raw = json && json.error
  const err = new Error(
    (raw && typeof raw === 'object' && raw.message) ||
      (typeof raw === 'string' && raw) ||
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
    status: RECEIPT_STATUS_TO_UI[r.receiptStatus] || r.status,
    rate: r.rate != null ? Number(r.rate) : r.rate,
    imageUrl: withOwnerParam(imageUrl),
    imageUrls: imageUrls.map((url) => withOwnerParam(url)),
    imageMime: r.images?.[0]?.mime ?? r.imageMime ?? null,
    imageMimes: r.images?.map((x) => x.mime) ?? r.imageMimes ?? [],
  }
}

// 本地识别结果 → 回写 BIP 的请求体
export function ocrToWritebackPayload(ocr, base = {}, digitsMap = {}) {
  const inv = Array.isArray(ocr?.invoices) && ocr.invoices.length ? ocr.invoices[0] : {}
  const currency = String(ocr?.currency || base?.currency || 'CNY').toUpperCase()
  const digits = digitsMap[currency]
  const rawCategory = String(ocr?.expenseType || '').trim().toLowerCase()
  const category = rawCategory === 'meal' ? 'living' : rawCategory
  const expenseType = category
    ? toErpExpenseType(category)
    : base?.expenseTypeCode || 'OTHER'
  const quantity = inv.quantity == null || inv.quantity === '' ? null : String(inv.quantity)
  return {
    country: ocr?.country || base?.country || null,
    currency,
    expenseType,
    billDate: inv.date ?? null,
    merchant: inv.merchantName || inv.merchantNameZh || null,
    description: inv.description ?? null,
    invoiceNo: inv.invoiceNo || null,
    unitPrice: toMinor(inv.unitPrice, currency, digits),
    quantity,
    totalAmount: toMinor(inv.total, currency, digits),
    taxAmount: toMinor(inv.taxAmount, currency, digits),
    confidenceDoc: ocr?.confidenceLevel || null,
    confidenceScore: ocr?.confidenceScore == null ? null : Math.round(ocr.confidenceScore),
    confidenceFields: ocr?.fields || null,
    reviewStatus: ocr?.reviewStatus || null,
    warnings: Array.isArray(ocr?.warnings) ? ocr.warnings : [],
    documentType: ocr?.documentType || null,
    countryConfidence: ocr?.countryConfidence || null,
    expenseTypeConfidence: ocr?.expenseTypeConfidence || null,
    details: Array.isArray(inv.details) ? inv.details : [],
    raw: ocr?.raw || null,
  }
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
