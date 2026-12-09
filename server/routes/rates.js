// 汇率台账接口
// 财务维护参考汇率，清单页按币种与日期取数；后续对接汇率服务时只替换取数来源

import express from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { fromRateInt, toRateInt } from '../money.js'
import { latestRateInt, listLatestRates } from '../rates.js'
import { resolveActor, writeAudit } from '../audit.js'

const router = express.Router()

function format(row) {
  return {
    currency: row.currency,
    rate: fromRateInt(row.rate_int),
    rateInt: row.rate_int,
    effectiveDate: row.effective_date,
    source: row.source,
  }
}

// 全部币种的最新汇率（前端清单页一次性拉取）
router.get('/', (req, res) => {
  res.json({ success: true, data: listLatestRates().map(format) })
})

// 单币种取数：不传日期则取最新
router.get('/:currency', (req, res) => {
  const row = latestRateInt(String(req.params.currency).toUpperCase(), req.query.date)
  if (!row) return res.status(404).json({ success: false, error: '该币种暂无参考汇率' })
  res.json({ success: true, data: { currency: String(req.params.currency).toUpperCase(), ...format({ ...row, currency: String(req.params.currency).toUpperCase() }) } })
})

// 新增/覆盖一条汇率（同币种+同生效日+同来源视为同一条）
router.post('/', (req, res) => {
  const { currency, rate, effectiveDate, source } = req.body || {}
  const code = String(currency || '').toUpperCase()
  if (!db.prepare('SELECT 1 FROM currencies WHERE code = ?').get(code)) {
    return res.status(400).json({ success: false, error: '币种无效' })
  }
  const rateInt = toRateInt(rate)
  if (!rateInt) return res.status(400).json({ success: false, error: '汇率必须大于0' })
  const date = String(effectiveDate || new Date().toISOString().slice(0, 10))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, error: '生效日期格式无效' })
  }

  const actor = resolveActor(db, req)
  const src = String(source || 'manual')

  db.transaction(() => {
    const existing = db.prepare('SELECT id FROM rates WHERE currency = ? AND effective_date = ? AND source = ?')
      .get(code, date, src)
    if (existing) {
      db.prepare('UPDATE rates SET rate_int = ?, updated_by = ?, created_at = ? WHERE id = ?')
        .run(rateInt, actor.id, Date.now(), existing.id)
    } else {
      db.prepare(`
        INSERT INTO rates (id, currency, rate_int, effective_date, source, updated_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), code, rateInt, date, src, actor.id, Date.now())
    }
    writeAudit(db, {
      actorId: actor.id,
      entity: 'list',
      entityId: `rate-${code}`,
      action: 'upsert_rate',
      field: 'rate',
      after: `${fromRateInt(rateInt)}@${date}`,
      source: 'manual_input',
    })
  })()

  res.json({ success: true, data: { currency: code, rate: fromRateInt(rateInt), effectiveDate: date, source: src } })
})

export default router
