// 同步编排：单源同步（重试→结构校验→量级守卫→批量upsert→留档→双源交叉）
// 铁律：某源失败不影响其他源；抓取失败绝不阻断业务（查询层日期回退兜底）
import { SOURCES, inBounds } from './sources.js'
import { saveRates, logFetch, raiseAlert, invalidateCache, crossCheck } from './store.js'
import { db } from '../db.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 指数退避重试：仅网络异常/5xx值得重试（4xx重试无意义），1s/2s/4s共3次 */
async function withRetry(fn, tries = 3) {
  let lastErr
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(1000 * 2 ** (i - 1))
    try {
      return await fn()
    } catch (e) {
      lastErr = e
      const retryable = !e.status || e.status >= 500
      if (!retryable) break
    }
  }
  throw lastErr
}

/**
 * 同步单个数据源。
 * 返回 { source, status: 'SUCCESS'|'PARTIAL'|'FAILED', recordCount, keptCount, bizDate }
 */
export async function syncSource(sourceKey) {
  const cfg = SOURCES[sourceKey]
  if (!cfg) throw new Error(`未知数据源: ${sourceKey}`)
  const startedAt = Date.now()
  try {
    const result = await withRetry(() => cfg.fetch())
    const costMs = Date.now() - startedAt

    // 结构完整性校验：记录数缺额过大 = 源可能改版 → 整批不落库（残缺数据比没数据危险）
    if (!result.bizDate || result.rows.length < cfg.minRows) {
      raiseAlert('P1', 'SOURCE_STRUCTURE_ANOMALY', null,
        `${sourceKey} 记录数=${result.rows.length}(下限${cfg.minRows}) bizDate=${result.bizDate} 疑似源结构变更，本批不落库`)
      logFetch({ source: sourceKey, bizDate: result.bizDate, status: 'FAILED',
        recordCount: result.rows.length, keptCount: 0, respBody: result.raw,
        errorMsg: `结构校验不通过 rows=${result.rows.length}<${cfg.minRows}`, costMs, startedAt })
      return { source: sourceKey, status: 'FAILED', recordCount: result.rows.length, keptCount: 0, bizDate: result.bizDate }
    }

    // 量级守卫：拦截该条（不落库）并告警，其余照常
    const kept = []
    for (const r of result.rows) {
      if (inBounds(r.code, r.rate)) {
        kept.push({
          code: r.code, date: result.bizDate, rate: r.rate,
          source: cfg.source, quoteType: cfg.quoteType, priority: cfg.priority,
          publishedAt: result.publishedAt, rawValue: r.raw,
        })
      } else {
        raiseAlert('P2', 'RATE_OUT_OF_BOUNDS', r.code,
          `${sourceKey} ${r.raw} 归一化=${r.rate} 超量级白名单，已拦截`)
      }
    }

    // 环比守卫：与库内最近一期同源值比对，单日波动>10%告警（落库但提示复核）
    for (const k of kept) checkSwing(k, sourceKey)

    const saved = saveRates(kept)
    invalidateCache()

    // 双源交叉：BOC值 vs 库内CFETS值偏差>2%告警（最灵敏的源异常信号）
    if (sourceKey === 'BOC') {
      for (const k of kept) crossCheck(k.code, k.rate, k.date)
    }

    const status = kept.length === result.rows.length ? 'SUCCESS' : 'PARTIAL'
    logFetch({ source: sourceKey, bizDate: result.bizDate, status,
      recordCount: result.rows.length, keptCount: saved, httpStatus: 200,
      respBody: result.raw, costMs, startedAt })
    return { source: sourceKey, status, recordCount: result.rows.length, keptCount: saved, bizDate: result.bizDate }
  } catch (e) {
    const costMs = Date.now() - startedAt
    raiseAlert('P2', 'FETCH_FAILED', null, `${sourceKey} 同步失败: ${e.message}（查询层将回退最近一期已有值）`)
    logFetch({ source: sourceKey, status: 'FAILED', errorMsg: e.message, costMs, startedAt })
    return { source: sourceKey, status: 'FAILED', recordCount: 0, keptCount: 0, bizDate: null }
  }
}

/** 环比波动校验（>10% 告警但落库——真实汇率剧变不该拦数据，只该提醒人） */
function checkSwing(row, sourceKey) {
  const prev = db.prepare(`
    SELECT rate_to_cny, rate_date FROM currency_rate
    WHERE currency_code = ? AND source = ? AND rate_date < ?
    ORDER BY rate_date DESC LIMIT 1
  `).get(row.code, row.source, row.date)
  if (!prev) return
  const diff = Math.abs(row.rate - prev.rate_to_cny) / prev.rate_to_cny
  if (diff > 0.10) {
    raiseAlert('P3', 'RATE_SWING', row.code,
      `${sourceKey} ${row.code} 环比波动${(diff * 100).toFixed(1)}%：${prev.rate_date}=${prev.rate_to_cny} → ${row.date}=${row.rate}`)
  }
}

/** 全量同步：CCPR → CRR → BOC 顺序执行（裁决不依赖顺序，顺序仅为日志可读） */
export async function syncAll() {
  const results = []
  for (const key of ['CFETS_MIDDLE', 'CFETS_REFERENCE', 'BOC']) {
    results.push(await syncSource(key))
  }
  const ok = results.filter((r) => r.status !== 'FAILED').length
  console.log(`[fx] 全量同步完成: ${ok}/3 源成功`, JSON.stringify(results))
  return results
}
