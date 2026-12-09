// 费用清单接口：创建、查询、提交审核、收回、打印、导出
// 关键口径：
//   1) 一张清单只含一个币种，币种以清单为准
//   2) 入单即“软占用”：写 receipts.list_id，票据状态不变，避免草稿卡死票据
//   3) 人民币金额一律服务端重算，不信任前端传入

import express from 'express'
import { randomUUID } from 'node:crypto'
import { db, insertWithNum } from '../db.js'
import { toRateInt, toRmbMinor } from '../money.js'
import { mapList } from '../mapper.js'
import { assertTransition } from '../state.js'
import { resolveActor, writeAudit } from '../audit.js'
import { currencyOfCountry } from '../migrate.js'
import { latestRateInt } from '../rates.js'
import { generateOpinions, saveOpinions, buildChecks } from '../review-engine.js'
import { writeExportFile } from '../export.js'
import { pushListToBip, withdrawListFromBip } from '../push-service.js'

const router = express.Router()

const now = () => Date.now()

function getListRow(id) {
  return db.prepare('SELECT * FROM expense_lists WHERE id = ? AND deleted_at IS NULL').get(id)
}

// 重算清单合计：只认明细表，避免调用方漏算
function recomputeTotals(listId) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS foreign_total, COALESCE(SUM(rmb_amount), 0) AS rmb_total
    FROM expense_items WHERE list_id = ?
  `).get(listId)
  db.prepare('UPDATE expense_lists SET total_foreign = ?, total_rmb = ?, updated_at = ? WHERE id = ?')
    .run(row.foreign_total, row.rmb_total, now(), listId)
}

// 列表统计：一次查全量，再按清单分发，避免每条清单都单独查审核意见
function buildListStats() {
  const itemCounts = new Map(
    db.prepare('SELECT list_id, COUNT(*) AS c FROM expense_items GROUP BY list_id')
      .all().map((r) => [r.list_id, r.c])
  )

  // 最近一次驳回的原因
  const rejects = new Map(
    db.prepare(`
      SELECT list_id, reject_code, reject_note FROM reviews r
      WHERE decision = 'rejected'
        AND round = (SELECT MAX(round) FROM reviews WHERE list_id = r.list_id AND decision = 'rejected')
    `).all().map((r) => [r.list_id, { rejectReason: r.reject_code, rejectNote: r.reject_note }])
  )

  return (listId) => ({
    itemCount: itemCounts.get(listId) || 0,
    ...(rejects.get(listId) || {}),
  })
}

router.get('/', (req, res) => {
  // summary=1：列表页只要汇总与计数，不返回明细
  const summary = req.query.summary === '1'
  const rows = db.prepare('SELECT * FROM expense_lists WHERE deleted_at IS NULL ORDER BY created_at DESC').all()
  const statsOf = buildListStats()
  res.json({
    success: true,
    data: rows.map((row) => mapList(row, { summary, stats: statsOf(row.id) })),
  })
})

router.get('/:id', (req, res) => {
  const row = getListRow(req.params.id)
  if (!row) return res.status(404).json({ success: false, error: '清单不存在' })
  res.json({ success: true, data: mapList(row) })
})

// ===== 创建清单 =====
router.post('/', (req, res) => {
  const { title, country, currency: bodyCurrency, tripIds, items, rate: bodyRate, rateSource } = req.body || {}
  if (!String(title || '').trim()) return res.status(400).json({ success: false, error: '清单标题不能为空' })
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ success: false, error: '清单明细为空' })

  const actor = resolveActor(db, req)
  const currency = String(bodyCurrency || currencyOfCountry(country)).toUpperCase()
  const currencyRow = db.prepare('SELECT 1 FROM currencies WHERE code = ?').get(currency)
  if (!currencyRow) return res.status(400).json({ success: false, error: '币种无效' })

  // 汇率：前端传入优先，其次取台账，最后兜底 1
  const rateFromBody = bodyRate ?? items[0]?.rate
  const rateRef = latestRateInt(currency)
  let rateInt = toRateInt(rateFromBody)
  let rateSourceValue = rateSource || 'manual'
  if (!rateInt) {
    rateInt = rateRef?.rate_int || toRateInt(1)
    rateSourceValue = 'reference'
  }

  // 逐张校验：必须已确认、未被其它清单占用、币种一致
  const getReceipt = db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL')
  const snapshots = []
  for (const it of items) {
    const r = getReceipt.get(it.receiptId)
    if (!r) return res.status(409).json({ success: false, error: `票据不存在：${it.receiptId}` })
    if (r.status !== 'confirmed') {
      return res.status(409).json({ success: false, error: `票据 ${r.num} 当前不可入单（${r.status}）` })
    }
    if (r.list_id) {
      return res.status(409).json({ success: false, error: `票据 ${r.num} 已被其他清单占用` })
    }
    if (r.currency !== currency) {
      return res.status(409).json({ success: false, error: `票据 ${r.num} 币种为 ${r.currency}，与清单币种 ${currency} 不一致` })
    }
    if (r.total_amount == null) {
      return res.status(409).json({ success: false, error: `票据 ${r.num} 缺少金额` })
    }
    snapshots.push({ receipt: r, remark: String(it.remark || '') })
  }

  // 来源行程校验（可多选）
  let tripIdList = []
  if (Array.isArray(tripIds) && tripIds.length) {
    tripIdList = [...new Set(tripIds.map(String).filter(Boolean))]
    for (const id of tripIdList) {
      if (!db.prepare('SELECT 1 FROM trips WHERE id = ?').get(id)) {
        return res.status(409).json({ success: false, error: '关联行程不存在' })
      }
    }
  }

  let listId = null
  try {
    db.transaction(() => {
      listId = randomUUID()
      const listRow = insertWithNum('EL', 'expense_lists', (num) => {
        db.prepare(`
          INSERT INTO expense_lists (id, num, owner_id, title, country, currency, rate_int, rate_source,
            rate_date, rate_ref_int, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
        `).run(
          listId, num, actor.id, String(title).trim(), country || null, currency,
          rateInt, rateSourceValue, new Date().toISOString().slice(0, 10), rateRef?.rate_int || null,
          now(), now(),
        )
        return db.prepare('SELECT * FROM expense_lists WHERE id = ?').get(listId)
      })

      const insItem = db.prepare(`
        INSERT INTO expense_items (id, list_id, receipt_id, seq, bill_date, description,
          unit_price, quantity, total_amount, currency, rate_int, rmb_amount, remark)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      snapshots.forEach((snap, index) => {
        const r = snap.receipt
        const rmbMinor = toRmbMinor(r.total_amount, rateInt, currency)
        insItem.run(
          `${listId}-I${index + 1}`, listId, r.id, index + 1,
          r.bill_date, r.description, r.unit_price, r.quantity,
          r.total_amount, currency, rateInt, rmbMinor, snap.remark,
        )
        // 软占用：只写 list_id，不改票据状态
        db.prepare('UPDATE receipts SET list_id = ?, updated_at = ? WHERE id = ?').run(listId, now(), r.id)
      })

      for (const tid of tripIdList) {
        db.prepare('INSERT OR IGNORE INTO list_trips (list_id, trip_id) VALUES (?, ?)').run(listId, tid)
        // 行程首次被组单 → 进入已组单状态，禁止再改票据
        db.prepare("UPDATE trips SET status = 'grouped', updated_at = ? WHERE id = ? AND status = 'active'")
          .run(now(), tid)
      }

      recomputeTotals(listId)

      writeAudit(db, {
        actorId: actor.id,
        entity: 'list',
        entityId: listId,
        entityNum: listRow.num,
        action: 'create',
        after: `${items.length} 张票据`,
        source: 'manual_input',
        extra: { currency, rateInt, tripIds: tripIdList },
      })
    })()
  } catch (e) {
    console.error('[lists] 创建失败:', e)
    return res.status(e.status || 500).json({ success: false, error: e.message || '清单创建失败' })
  }

  res.json({ success: true, data: mapList(getListRow(listId)) })
})

// ===== 提交审核 =====
// 提交时才生成审核意见并落库；有阻断项直接拒绝，不产生审核轮次
router.post('/:id/submit', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  try {
    assertTransition('list', list.status, 'pending_review')
  } catch (e) {
    return res.status(409).json({ success: false, error: e.message })
  }

  // 驳回后重提：票据占用已释放，这里重新占用并校验可用性
  const itemRows = db.prepare(`
    SELECT i.receipt_id, r.num, r.status, r.list_id
    FROM expense_items i JOIN receipts r ON r.id = i.receipt_id
    WHERE i.list_id = ?
  `).all(list.id)
  for (const it of itemRows) {
    if (it.status !== 'confirmed') {
      return res.status(409).json({ success: false, error: `票据 ${it.num} 当前不可用（${it.status}）` })
    }
    if (it.list_id && it.list_id !== list.id) {
      return res.status(409).json({ success: false, error: `票据 ${it.num} 已被其他清单占用` })
    }
    if (!it.list_id) {
      db.prepare('UPDATE receipts SET list_id = ?, updated_at = ? WHERE id = ?').run(list.id, now(), it.receipt_id)
    }
  }

  const checks = buildChecks(list)
  if (checks.blocking.length) {
    db.prepare(`
      INSERT INTO list_checks (id, list_id, result, block_count, warn_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), list.id, JSON.stringify(checks), checks.blocking.length, checks.warnings.length, now())
    return res.status(409).json({
      success: false,
      error: checks.blocking[0].message || '存在阻断项，无法提交审核',
      data: checks,
    })
  }

  // 轮次：同一清单多次提交审核，轮次递增，历史保留
  const lastRound = db.prepare('SELECT MAX(round) AS r FROM review_opinions WHERE list_id = ?').get(list.id).r || 0
  const round = lastRound + 1
  const result = generateOpinions(list, round)

  db.transaction(() => {
    saveOpinions(list.id, round, result.opinions)
    db.prepare(`
      INSERT INTO list_checks (id, list_id, result, block_count, warn_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), list.id, JSON.stringify(checks), checks.blocking.length, checks.warnings.length, now())
    db.prepare(`
      UPDATE expense_lists SET status = 'pending_review', submitted_at = ?, updated_at = ? WHERE id = ?
    `).run(now(), now(), list.id)
    writeAudit(db, {
      actorId: resolveActor(db, req).id,
      entity: 'list',
      entityId: list.id,
      entityNum: list.num,
      action: 'submit',
      after: `round ${round}`,
      source: 'manual_input',
      extra: { blocking: result.blocking.length, warnings: result.warnings.length },
    })
  })()

  res.json({ success: true, data: mapList(getListRow(list.id)) })
})

// ===== 收回（审核中 → 草稿）=====
router.post('/:id/recall', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  try {
    assertTransition('list', list.status, 'draft')
  } catch (e) {
    return res.status(409).json({ success: false, error: e.message })
  }
  db.prepare("UPDATE expense_lists SET status = 'draft', submitted_at = NULL, updated_at = ? WHERE id = ?")
    .run(now(), list.id)
  writeAudit(db, {
    actorId: resolveActor(db, req).id, entity: 'list', entityId: list.id, entityNum: list.num,
    action: 'recall', source: 'manual_input',
  })
  res.json({ success: true, data: mapList(getListRow(list.id)) })
})

// ===== 打印 =====
// 打印只记录时间，不再锁票；锁票的唯一触发是审核通过
router.post('/:id/print', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  db.prepare('UPDATE expense_lists SET printed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), list.id)
  writeAudit(db, {
    actorId: resolveActor(db, req).id, entity: 'list', entityId: list.id, entityNum: list.num,
    action: 'print', source: 'manual_input',
  })
  res.json({ success: true, data: mapList(getListRow(list.id)) })
})

// ===== 推送 BIP：一次推送 = n 张账单 + 1 张报销单，全成功才算成功 =====
router.post('/:id/push-bip', async (req, res) => {
  try {
    const result = await pushListToBip(req.params.id, resolveActor(db, req))
    res.json({ success: true, data: result })
  } catch (e) {
    res.status(e.status || 500).json({ success: false, error: e.message || '推送失败' })
  }
})

// ===== 收回：删除 BIP 单据并回滚本地，全部删成功才回滚 =====
router.post('/:id/withdraw-bip', async (req, res) => {
  try {
    const result = await withdrawListFromBip(req.params.id, resolveActor(db, req))
    res.json({ success: true, data: result })
  } catch (e) {
    res.status(e.status || 500).json({ success: false, error: e.message || '收回失败' })
  }
})

// ===== 单据链详情：报销单、逐票账单、推送流水 =====
router.get('/:id/bip', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })

  const items = db.prepare(`
    SELECT i.id, i.seq, i.external_ref, i.bip_bill_id, i.bip_bill_no,
           i.bip_invoice_id, i.bip_invoice_no, r.num AS receipt_num, r.merchant
    FROM expense_items i
    JOIN receipts r ON r.id = i.receipt_id
    WHERE i.list_id = ? ORDER BY i.seq
  `).all(list.id)

  const logs = db.prepare('SELECT * FROM push_logs WHERE list_id = ? ORDER BY created_at DESC LIMIT 50').all(list.id)
  const batches = db.prepare('SELECT * FROM push_batches WHERE list_id = ? ORDER BY rev DESC').all(list.id)

  res.json({
    success: true,
    data: {
      pushStatus: list.push_status,
      bipReportId: list.bip_report_id,
      bipReportNo: list.bip_report_no,
      bipState: list.bip_state,
      pushedAt: list.pushed_at,
      items,
      logs,
      batches,
    },
  })
})

// ===== 导出 =====
router.get('/:id/export', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  if (list.status === 'pushing') return res.status(409).json({ success: false, error: '推送中不允许导出' })

  const mapped = mapList(list)
  const lastVersion = db.prepare('SELECT MAX(version) AS v FROM exports WHERE list_id = ?').get(list.id).v || 0
  const version = lastVersion + 1
  const { fileName, fullPath } = writeExportFile(mapped, version)

  db.transaction(() => {
    db.prepare(`
      INSERT INTO exports (id, list_id, version, format, file_name, item_count, total_foreign, total_rmb, exported_by, created_at)
      VALUES (?, ?, ?, 'xls', ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), list.id, version, fileName, mapped.items.length,
      list.total_foreign, list.total_rmb, resolveActor(db, req).id, now(),
    )
    writeAudit(db, {
      actorId: resolveActor(db, req).id, entity: 'list', entityId: list.id, entityNum: list.num,
      action: 'export', after: `v${version}`, source: 'system',
    })
  })()

  res.download(fullPath, fileName)
})

// ===== 导出记录 =====
router.get('/:id/exports', (req, res) => {
  const rows = db.prepare('SELECT * FROM exports WHERE list_id = ? ORDER BY version DESC').all(req.params.id)
  res.json({ success: true, data: rows })
})

// ===== 删除清单（仅草稿/驳回可删，释放票据占用）=====
router.delete('/:id', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  if (!['draft', 'rejected'].includes(list.status)) {
    return res.status(409).json({ success: false, error: '仅草稿或已驳回的清单可删除' })
  }
  const actor = resolveActor(db, req)
  db.transaction(() => {
    db.prepare('UPDATE receipts SET list_id = NULL, updated_at = ? WHERE list_id = ?').run(now(), list.id)
    db.prepare('UPDATE expense_lists SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), list.id)
    // 行程回到进行中（若没有其它清单占用）
    const tripIds = db.prepare('SELECT trip_id FROM list_trips WHERE list_id = ?').all(list.id).map((r) => r.trip_id)
    for (const tid of tripIds) {
      const remain = db.prepare(`
        SELECT COUNT(*) AS c FROM list_trips lt
        JOIN expense_lists l ON l.id = lt.list_id
        WHERE lt.trip_id = ? AND l.deleted_at IS NULL
      `).get(tid).c
      if (!remain) db.prepare("UPDATE trips SET status = 'active', updated_at = ? WHERE id = ? AND status = 'grouped'").run(now(), tid)
    }
    writeAudit(db, { actorId: actor.id, entity: 'list', entityId: list.id, entityNum: list.num, action: 'delete' })
  })()
  res.json({ success: true, data: null })
})

export default router
