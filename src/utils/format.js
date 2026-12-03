import { COUNTRIES } from '../config/countries'

// 演示用默认参考汇率（按币种）
export const DEFAULT_RATES = { EUR: 7.85, USD: 7.25, JPY: 0.048, GBP: 9.1, PHP: 0.125, TRY: 0.19, IDR: 0.00045, CNY: 1 }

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

export function fmtRmb(n) {
  return '¥' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function fmtTs(ts) {
  if (!ts) return '—'
  const d = new Date(Number(ts))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
