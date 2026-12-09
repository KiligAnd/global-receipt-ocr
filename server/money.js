// 金额与币种换算
// 约定：数据库里所有金额都存「最小货币单位」的整数，避免浮点累加误差
// 例：USD 12.34 → 1234（分）；JPY 15000 → 15000（日元没有小数位）
// 只在「接收用户输入」和「返回给前端展示」两个边界上做换算

// 币种小数位（ISO 4217）。未列出的币种按 2 位处理
const EXPONENTS = {
  JPY: 0, KRW: 0, IDR: 0, VND: 0, CLP: 0, ISK: 0, PYG: 0, UGX: 0,
  KWD: 3, BHD: 3, OMR: 3, JOD: 3, TND: 3,
}

// 汇率的整数基数：汇率统一放大 1e6 存储，保留 6 位小数
const RATE_BASE = 1000000

export function exponentOf(currency) {
  return EXPONENTS[String(currency || '').toUpperCase()] ?? 2
}

// 四舍五入到整数
// 不用 Math.round 直接处理负数：Math.round(-0.5) 得 -0，会让金额出现符号偏差
export function roundHalfUp(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return n < 0 ? -Math.round(-n) : Math.round(n)
}

// 主单位 → 最小单位（入库前调用）
export function toMinor(value, currency) {
  if (value == null || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return roundHalfUp(n * 10 ** exponentOf(currency))
}

// 最小单位 → 主单位（返回给前端时调用）
export function fromMinor(minor, currency) {
  if (minor == null) return null
  const n = Number(minor)
  if (!Number.isFinite(n)) return null
  return n / 10 ** exponentOf(currency)
}

// 汇率：小数 → 整数（×1e6）
export function toRateInt(rate) {
  const n = Number(rate)
  if (!Number.isFinite(n) || n <= 0) return null
  return roundHalfUp(n * RATE_BASE)
}

// 汇率：整数 → 小数
export function fromRateInt(rateInt) {
  if (rateInt == null) return null
  return Number(rateInt) / RATE_BASE
}

// 外币金额换算为人民币分
// 推导：外币主单位 = totalMinor / 10^exp；人民币主单位 = 外币 × 汇率；人民币分 = ×100
// 合并后只需一次乘除，减少中间舍入
export function toRmbMinor(totalMinor, rateInt, foreignCurrency) {
  if (totalMinor == null || rateInt == null) return null
  const exp = exponentOf(foreignCurrency)
  const scaled = (Number(totalMinor) * Number(rateInt) * 10 ** (2 - exp)) / RATE_BASE
  return roundHalfUp(scaled)
}

// 人民币分 → 展示用小数
export function rmbFromMinor(minor) {
  if (minor == null) return null
  return Number(minor) / 100
}
