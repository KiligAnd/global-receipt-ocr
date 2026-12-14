// 汇率服务：产品接口 /voucher/exchange-rate 的 BFF 封装
// 口径：
//   1) 只认产品接口，本地不再维护汇率台账，避免两套汇率口径打架
//   2) 接口不可用时返回 null，由调用方拦住确认/建单，绝不让人工填
//   3) 结果按“币种|票据日期”缓存，避免同一张票反复请求

const CACHE_TTL = 12 * 60 * 60 * 1000 // 正常汇率缓存 12 小时
const FAIL_TTL = 60 * 1000 // 失败结果只缓存 1 分钟，避免连续录票反复打接口
const cache = new Map() // key -> { ok, payload, at }

function exchangeRateUrl(currency, date) {
  const base = process.env.JAVA_URL || 'http://localhost:8080'
  const url = process.env.OCR_EXCHANGE_RATE_URL || `${base}/voucher/exchange-rate`
  return `${url}?currency=${encodeURIComponent(currency)}&date=${encodeURIComponent(date)}`
}

/**
 * 取票据日期的汇率（人民币/单位外币）
 * 接口不可用时返回 null，调用方按“汇率缺失”处理
 * @returns {Promise<{rate:number, rateDate:string, source:string, warning:string|null}|null>}
 */
export async function fetchExchangeRate(currency, date) {
  const code = String(currency || '').toUpperCase()
  const billDate = String(date || '').slice(0, 10)
  if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(billDate)) return null

  // 人民币不需要折算，汇率固定 1，汇率日期就是票据日期
  if (code === 'CNY') {
    return { rate: 1, rateDate: billDate, source: 'LOCAL', warning: null }
  }

  const key = `${code}|${billDate}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < (hit.ok ? CACHE_TTL : FAIL_TTL)) {
    return hit.ok ? hit.payload : null
  }

  try {
    const res = await fetch(exchangeRateUrl(code, billDate), { signal: AbortSignal.timeout(5000) })
    const json = await res.json().catch(() => null)
    const data = json?.data
    if (json?.code === 200 && data && Number(data.rate) > 0) {
      const payload = {
        rate: Number(data.rate),
        rateDate: String(data.rateDate || billDate).slice(0, 10),
        source: String(data.source || 'API'),
        warning: data.warning || null,
      }
      cache.set(key, { ok: true, payload, at: Date.now() })
      return payload
    }
    throw new Error(`汇率接口返回异常：${json?.msg || res.status}`)
  } catch (e) {
    // 没有本地台账可退：返回 null，让确认页明确提示“汇率获取失败”
    console.warn('[exchange-rate] 取汇率失败', code, billDate, e?.message || e)
    cache.set(key, { ok: false, payload: null, at: Date.now() })
    return null
  }
}

// 同步场景（如审核引擎）只读缓存里的接口汇率，绝不在这里发起请求
export function peekExchangeRate(currency, date) {
  const code = String(currency || '').toUpperCase()
  const day = String(date || '').slice(0, 10)
  if (!code || !day) return null
  if (code === 'CNY') return 1
  const hit = cache.get(`${code}|${day}`)
  return hit?.ok ? hit.payload.rate : null
}
