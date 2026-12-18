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

// 币种小数位：全项目唯一来源，金额最小单位换算（元/分）与界面展示都以这里为准
// 日元、韩元、印尼盾、越南盾、卢比没有小数位，这里若写成 2，金额会差 100 倍
export const CURRENCY_DIGITS = {
  CNY: 2, USD: 2, EUR: 2, GBP: 2, HKD: 2, MOP: 2, NTD: 2, AUD: 2, CAD: 2, SGD: 2, CHF: 2,
  PHP: 2, TRY: 2, THB: 2, MYR: 2, AED: 2, SAR: 2, RUB: 2, BRL: 2, MXN: 2, ZAR: 2,
  JPY: 0, KRW: 0, IDR: 0, VND: 0, INR: 0,
}

// 币种符号表：小数位统一从 CURRENCY_DIGITS 取，避免两张表各改一处后不一致
const CURRENCY_SYMBOLS = {
  CNY: '¥', USD: '$', EUR: '€', JPY: '¥', GBP: '£', PHP: '₱', TRY: '₺',
  IDR: 'Rp', THB: '฿', VND: '₫', KRW: '₩', SGD: 'S$', MYR: 'RM', AED: 'د.إ',
}

// 币种 → 符号与小数位
// 多币种清单里一张票一个币种，不能再靠「国家」反推币种，这里按币种代码直接格式化
export const CURRENCY_INFO = Object.fromEntries(
  Object.entries(CURRENCY_SYMBOLS).map(([code, symbol]) => [
    code,
    { symbol, decimals: CURRENCY_DIGITS[code] ?? 2 },
  ]),
)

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

export function parseTs(value) {
  if (value == null || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const text = String(value).trim()
  if (!text) return null
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
  }
  if (/^\d+$/.test(text)) {
    const num = Number(text)
    const ms = text.length <= 10 ? num * 1000 : num
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const normalized = text.includes(' ') && !text.includes('T') ? text.replace(' ', 'T') : text
  const d = new Date(normalized)
  return Number.isNaN(d.getTime()) ? null : d
}

export function fmtTs(ts) {
  const d = parseTs(ts)
  if (!d) return '—'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function fmtDateTime(ts) {
  const d = parseTs(ts)
  if (!d) return '—'
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
