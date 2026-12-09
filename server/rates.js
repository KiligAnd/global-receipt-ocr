// 汇率台账取数
// 版本化：同一个币种可以有多条，按生效日取“最近一次不晚于目标日期”的那条
// 后续接入汇率服务（IF-22）时，只改这里，路由与清单逻辑不变

import { db } from './db.js'

export function latestRateInt(currency, date) {
  const target = date || new Date().toISOString().slice(0, 10)
  const row = db.prepare(`
    SELECT rate_int, effective_date, source FROM rates
    WHERE currency = ? AND effective_date <= ?
    ORDER BY effective_date DESC, created_at DESC LIMIT 1
  `).get(currency, target)
  return row || null
}

export function listLatestRates() {
  return db.prepare(`
    SELECT r.currency, r.rate_int, r.effective_date, r.source
    FROM rates r
    JOIN (
      SELECT currency, MAX(effective_date) AS d FROM rates GROUP BY currency
    ) m ON m.currency = r.currency AND m.d = r.effective_date
    GROUP BY r.currency
  `).all()
}
