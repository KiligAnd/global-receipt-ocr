// 汇率查询与手动同步路由（响应格式对齐现有 {success, data} 风格）
import express from 'express'
import { pickRateByCountry, pickRateByCurrency, listRates } from '../fx/store.js'
import { db } from '../db.js'
import { syncAll } from '../fx/sync.js'

const router = express.Router()

/** country/currency 参数 → 币种代码（两参数都传时 country 优先），未知返回 null */
function resolveCurrency(q) {
  if (q.country) {
    return db.prepare('SELECT currency_code FROM country_currency WHERE country_code = ?')
      .get(String(q.country).trim().toUpperCase())?.currency_code ?? null
  }
  if (q.currency) return String(q.currency).trim().toUpperCase()
  return null
}

/**
 * 查询汇率：GET /api/fx/rate?country=PH&date=2026-03-19  或 ?currency=PHP
 * date缺省今天；自动回退最近一期已发布值；返回fallback_days供前端提示"T-N参考值"
 */
router.get('/rate', (req, res) => {
  const { country, currency, date } = req.query
  if (!country && !currency) {
    return res.status(400).json({ success: false, error: '缺少参数：country 或 currency 至少传一个' })
  }
  const data = country
    ? pickRateByCountry(String(country), date ? String(date) : undefined)
    : pickRateByCurrency(String(currency).trim().toUpperCase(), date ? String(date) : undefined)
  if (!data) {
    return res.status(404).json({ success: false, error: `无汇率数据：${country || currency}（可能尚未同步或未配置映射）` })
  }
  res.json({ success: true, data })
})

/**
 * 汇率档案列表：GET /api/fx/rates?country=PH[&date=2026-10-15][&limit=60]
 * 返回 { currency, current(当前生效值), records(按生效日倒序) }
 */
router.get('/rates', (req, res) => {
  const { date, limit } = req.query
  const code = resolveCurrency(req.query)
  if (!code) {
    return res.status(400).json({ success: false, error: '缺少或未知参数：country 或 currency' })
  }
  const day = date ? String(date).slice(0, 10) : null
  res.json({
    success: true,
    data: {
      currency: code,
      current: pickRateByCurrency(code),
      records: listRates(code, { date: day, limit }),
    },
  })
})

/** 手动触发全量同步（管理/调试用；正常运行靠调度器） */
router.post('/sync', async (req, res) => {
  try {
    const results = await syncAll()
    res.json({ success: true, data: results })
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
})

export default router
