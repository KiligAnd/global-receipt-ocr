// 行程接口
// 行程是可选的归集容器：不建行程也能上传、组单、报销
// 状态由动作驱动：active（可增删票据）→ grouped（已组单，禁增删）→ pushed（只读）；另可归档

import express from 'express'
import { randomUUID } from 'node:crypto'
import { db, insertWithNum } from '../db.js'
import { mapTrip, mapReceipt } from '../mapper.js'
import { assertTransition } from '../state.js'
import { resolveActor, writeAudit } from '../audit.js'
import { currencyOfCountry } from '../migrate.js'
import { fromMinor } from '../money.js'

const router = express.Router()

const now = () => Date.now()

function getTripRow(id) {
  return db.prepare('SELECT * FROM trips WHERE id = ?').get(id)
}

// 入参国家统一成数组：兼容前端单个 country 与多选 countries
function normalizeCountries(body) {
  if (Array.isArray(body.countries) && body.countries.length) {
    return [...new Set(body.countries.map((c) => String(c).toUpperCase()))]
  }
  if (body.country) return [String(body.country).toUpperCase()]
  return []
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

function daysBetween(from, to) {
  return Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000)
}

// ===== 列表（含统计）=====
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM trips ORDER BY created_at DESC').all()

  // 一次查询拿到所有行程的分币种汇总，避免逐个行程查库
  const stats = db.prepare(`
    SELECT trip_id, currency, COUNT(*) AS cnt,
           SUM(CASE WHEN status = 'used' THEN 1 ELSE 0 END) AS used_cnt,
           SUM(COALESCE(total_amount, 0)) AS amount
    FROM receipts
    WHERE trip_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY trip_id, currency
  `).all()

  const byTrip = new Map()
  for (const s of stats) {
    if (!byTrip.has(s.trip_id)) byTrip.set(s.trip_id, [])
    byTrip.get(s.trip_id).push(s)
  }

  const data = rows.map((t) => {
    const mapped = mapTrip(t)
    const list = byTrip.get(t.id) || []
    const primaryCurrency = mapped.country ? currencyOfCountry(mapped.country) : null
    const primary = list.find((s) => s.currency === primaryCurrency) || list[0]
    return {
      ...mapped,
      count: list.reduce((sum, s) => sum + s.cnt, 0),
      usedCount: list.reduce((sum, s) => sum + s.used_cnt, 0),
      // total 保持旧契约：主币种合计；多币种明细放 totals
      total: primary ? fromMinor(primary.amount, primary.currency) : 0,
      totals: Object.fromEntries(list.map((s) => [s.currency, fromMinor(s.amount, s.currency)])),
    }
  })
  res.json({ success: true, data })
})

// ===== 详情 =====
router.get('/:id', (req, res) => {
  const t = getTripRow(req.params.id)
  if (!t) return res.status(404).json({ success: false, error: '行程不存在' })

  const receipts = db.prepare(`
    SELECT r.*, l.num AS list_num FROM receipts r
    LEFT JOIN expense_lists l ON l.id = r.list_id
    WHERE r.trip_id = ? AND r.deleted_at IS NULL
    ORDER BY r.bill_date, r.created_at
  `).all(t.id)

  res.json({ success: true, data: { ...mapTrip(t), receipts: receipts.map((r) => mapReceipt(r)) } })
})

// ===== 创建 =====
router.post('/', (req, res) => {
  const body = req.body || {}
  const title = String(body.title || '').trim()
  if (!title) return res.status(400).json({ success: false, error: '行程标题不能为空' })
  if (title.length > 50) return res.status(400).json({ success: false, error: '行程标题不超过50字' })

  const countries = normalizeCountries(body)
  if (!countries.length) return res.status(400).json({ success: false, error: '请选择出差国家' })
  for (const code of countries) {
    if (!/^[A-Z]{2}$/.test(code)) return res.status(400).json({ success: false, error: `国家编码无效：${code}` })
  }

  // 起止日期非空且跨度不超过 90 天；前端允许留空，这里用今天兜底
  const dateFrom = String(body.dateFrom || today())
  const dateTo = String(body.dateTo || dateFrom)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    return res.status(400).json({ success: false, error: '日期格式无效' })
  }
  if (dateFrom > dateTo) return res.status(400).json({ success: false, error: '开始日期不能晚于结束日期' })
  if (daysBetween(dateFrom, dateTo) > 90) return res.status(400).json({ success: false, error: '行程跨度不能超过90天' })

  const purpose = String(body.purpose || '').slice(0, 200)
  const actor = resolveActor(db, req)
  const id = randomUUID()

  try {
    db.transaction(() => {
      const row = insertWithNum('TR', 'trips', (num) => {
        db.prepare(`
          INSERT INTO trips (id, num, owner_id, title, purpose, date_from, date_to, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
        `).run(id, num, actor.id, title, purpose || null, dateFrom, dateTo, now(), now())
        return db.prepare('SELECT * FROM trips WHERE id = ?').get(id)
      })
      const insCountry = db.prepare('INSERT OR IGNORE INTO trip_countries (trip_id, country_code, seq) VALUES (?, ?, ?)')
      countries.forEach((code, i) => insCountry.run(id, code, i))
      writeAudit(db, { actorId: actor.id, entity: 'trip', entityId: id, entityNum: row.num, action: 'create', after: title })
    })()
  } catch (e) {
    console.error('[trips] 创建失败:', e)
    return res.status(e.status || 500).json({ success: false, error: e.message || '行程创建失败' })
  }

  res.json({ success: true, data: mapTrip(getTripRow(id)) })
})

// ===== 编辑 =====
// 已推送/已归档的行程只读；状态不允许通过本接口改，只能由动作驱动
router.put('/:id', (req, res) => {
  const t = getTripRow(req.params.id)
  if (!t) return res.status(404).json({ success: false, error: '行程不存在' })
  if (t.status === 'pushed' || t.status === 'archived') {
    return res.status(409).json({ success: false, error: '已推送或已归档的行程不可修改' })
  }

  const body = req.body || {}
  const title = body.title == null ? t.title : String(body.title).trim()
  if (!title) return res.status(400).json({ success: false, error: '行程标题不能为空' })
  if (title.length > 50) return res.status(400).json({ success: false, error: '行程标题不超过50字' })

  const dateFrom = body.dateFrom === undefined ? t.date_from : String(body.dateFrom || t.date_from)
  const dateTo = body.dateTo === undefined ? t.date_to : String(body.dateTo || t.date_to)
  if (dateFrom > dateTo) return res.status(400).json({ success: false, error: '开始日期不能晚于结束日期' })
  if (daysBetween(dateFrom, dateTo) > 90) return res.status(400).json({ success: false, error: '行程跨度不能超过90天' })

  const purpose = body.purpose === undefined ? t.purpose : String(body.purpose || '').slice(0, 200)
  const countries = normalizeCountries(body)
  const actor = resolveActor(db, req)

  db.transaction(() => {
    db.prepare(`
      UPDATE trips SET title = ?, purpose = ?, date_from = ?, date_to = ?, updated_at = ? WHERE id = ?
    `).run(title, purpose || null, dateFrom, dateTo, now(), t.id)

    // 国家多选：整体替换（传了才改）
    if (countries.length) {
      db.prepare('DELETE FROM trip_countries WHERE trip_id = ?').run(t.id)
      const ins = db.prepare('INSERT OR IGNORE INTO trip_countries (trip_id, country_code, seq) VALUES (?, ?, ?)')
      countries.forEach((code, i) => ins.run(t.id, code, i))
    }

    writeAudit(db, {
      actorId: actor.id, entity: 'trip', entityId: t.id, entityNum: t.num, action: 'update',
      before: t.title, after: title,
    })
  })()

  res.json({ success: true, data: mapTrip(getTripRow(t.id)) })
})

// ===== 归档（有票据/清单时唯一的“删除”方式）=====
router.post('/:id/archive', (req, res) => {
  const t = getTripRow(req.params.id)
  if (!t) return res.status(404).json({ success: false, error: '行程不存在' })
  try {
    assertTransition('trip', t.status, 'archived')
  } catch (e) {
    return res.status(409).json({ success: false, error: e.message })
  }
  db.prepare("UPDATE trips SET status = 'archived', updated_at = ? WHERE id = ?").run(now(), t.id)
  writeAudit(db, {
    actorId: resolveActor(db, req).id, entity: 'trip', entityId: t.id, entityNum: t.num, action: 'archive',
  })
  res.json({ success: true, data: mapTrip(getTripRow(t.id)) })
})

// ===== 删除（仅空行程）=====
router.delete('/:id', (req, res) => {
  const t = getTripRow(req.params.id)
  if (!t) return res.status(404).json({ success: false, error: '行程不存在' })

  const receiptCount = db.prepare('SELECT COUNT(*) AS c FROM receipts WHERE trip_id = ? AND deleted_at IS NULL').get(t.id).c
  const listCount = db.prepare('SELECT COUNT(*) AS c FROM list_trips WHERE trip_id = ?').get(t.id).c
  if (receiptCount || listCount) {
    return res.status(409).json({
      success: false,
      error: `行程下还有 ${receiptCount} 张票据、${listCount} 张清单，请改用归档`,
    })
  }

  db.transaction(() => {
    db.prepare('DELETE FROM trip_countries WHERE trip_id = ?').run(t.id)
    db.prepare('DELETE FROM trips WHERE id = ?').run(t.id)
    writeAudit(db, {
      actorId: resolveActor(db, req).id, entity: 'trip', entityId: t.id, entityNum: t.num, action: 'delete',
    })
  })()
  res.json({ success: true, data: null })
})

// ===== 归集票据 =====
// 规则：只有进行中的行程能加票；票据必须已确认且未入清单
router.post('/:id/receipts', (req, res) => {
  const t = getTripRow(req.params.id)
  if (!t) return res.status(404).json({ success: false, error: '行程不存在' })
  if (t.status !== 'active') {
    return res.status(409).json({ success: false, error: '仅进行中的行程可增删票据，请先删除相关清单' })
  }

  const { receiptIds } = req.body || {}
  if (!Array.isArray(receiptIds) || !receiptIds.length) {
    return res.status(400).json({ success: false, error: '未选择票据' })
  }
  if (receiptIds.length > 50) {
    return res.status(400).json({ success: false, error: '一次最多归集50张' })
  }

  const actor = resolveActor(db, req)
  const movedFrom = []
  const skipped = []

  try {
    db.transaction(() => {
      for (const rid of receiptIds) {
        const r = db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL').get(rid)
        if (!r) throw Object.assign(new Error(`票据不存在：${rid}`), { status: 409 })
        if (r.status !== 'confirmed') {
          throw Object.assign(new Error(`票据 ${r.num} 尚未确认核算，不可归集`), { status: 409 })
        }
        if (r.list_id) {
          throw Object.assign(new Error(`票据 ${r.num} 已加入清单，不可调整行程`), { status: 409 })
        }
        if (r.trip_id === t.id) {
          skipped.push(r.num)
          continue
        }
        if (r.trip_id) movedFrom.push(r.num)

        db.prepare('UPDATE receipts SET trip_id = ?, updated_at = ? WHERE id = ?').run(t.id, now(), rid)
        writeAudit(db, {
          actorId: actor.id,
          entity: 'receipt',
          entityId: rid,
          entityNum: r.num,
          action: 'assign_trip',
          field: 'trip_id',
          before: r.trip_id || null,
          after: t.id,
          source: 'manual_input',
          extra: { tripNum: t.num, fromTripId: r.trip_id || null },
        })
      }
    })()
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, error: e.message || '归集失败' })
  }

  res.json({ success: true, data: { added: receiptIds.length - skipped.length, skipped, movedFrom } })
})

// ===== 移出票据 =====
router.delete('/:id/receipts/:receiptId', (req, res) => {
  const { id, receiptId } = req.params
  const t = getTripRow(id)
  if (!t) return res.status(404).json({ success: false, error: '行程不存在' })
  if (t.status !== 'active') {
    return res.status(409).json({ success: false, error: '仅进行中的行程可移出票据' })
  }

  const r = db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL').get(receiptId)
  if (!r || r.trip_id !== id) return res.status(404).json({ success: false, error: '该票据不在此行程中' })
  if (r.list_id) return res.status(409).json({ success: false, error: '票据已加入清单，不可移出' })

  db.transaction(() => {
    db.prepare('UPDATE receipts SET trip_id = NULL, updated_at = ? WHERE id = ?').run(now(), receiptId)
    writeAudit(db, {
      actorId: resolveActor(db, req).id, entity: 'receipt', entityId: receiptId, entityNum: r.num,
      action: 'remove_trip', field: 'trip_id', before: id, after: null, source: 'manual_input',
      extra: { tripNum: t.num },
    })
  })()
  res.json({ success: true, data: null })
})

export default router
