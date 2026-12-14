import { COUNTRIES } from '../config/countries'

export function currencyOf(country) {
  return COUNTRIES[country]?.currency || ''
}

export function fmtForeign(n, country) {
  const c = COUNTRIES[country]
  if (!c) return String(n)
  const v = c.currency === 'JPY'
    ? Math.round(n).toLocaleString()
    : Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return c.symbol + v
}

// 币种 → 符号与小数位
// 多币种清单里一张票一个币种，不能再靠「国家」反推币种，这里按币种代码直接格式化
export const CURRENCY_INFO = {
  CNY: { symbol: '¥', decimals: 2 },
  USD: { symbol: '$', decimals: 2 },
  EUR: { symbol: '€', decimals: 2 },
  JPY: { symbol: '¥', decimals: 0 },
  GBP: { symbol: '£', decimals: 2 },
  PHP: { symbol: '₱', decimals: 2 },
  TRY: { symbol: '₺', decimals: 2 },
  IDR: { symbol: 'Rp', decimals: 0 },
  THB: { symbol: '฿', decimals: 2 },
  VND: { symbol: '₫', decimals: 0 },
  KRW: { symbol: '₩', decimals: 0 },
  SGD: { symbol: 'S$', decimals: 2 },
  MYR: { symbol: 'RM', decimals: 2 },
  AED: { symbol: 'د.إ', decimals: 2 },
}

export function fmtMoney(n, code) {
  const info = CURRENCY_INFO[code]
  const value = Number(n || 0)
  // 未登记的币种只显示数值，避免套用错误符号
  if (!info) return value.toFixed(2)
  return info.symbol + value.toLocaleString(undefined, {
    minimumFractionDigits: info.decimals,
    maximumFractionDigits: info.decimals,
  })
}

export function fmtRmb(n) {
  return '¥' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function fmtTs(ts) {
  if (!ts) return '—'
  const d = new Date(Number(ts))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
