// 财务审核接口
// 审核是推送的前置条件：审核通过才把票据置为已使用
// 意见由 review-engine 生成并落库，这里只负责查询与结论

import express from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { mapList } from '../mapper.js'
import { assertTransition } from '../state.js'
import { resolveActor, writeAudit } from '../audit.js'
import { generateOpinions, saveOpinions } from '../review-engine.js'
import { fromRateInt } from '../money.js'

const router = express.Router()

const now = () => Date.now()

// 演示态默认放开审核权限；接入账号体系后置 REVIEW_OPEN=0 强制校验角色
const REVIEW_OPEN = process.env.REVIEW_OPEN !== '0'

function requireReviewer(actor, res) {
  if (REVIEW_OPEN) return true
  if (actor.role === 'finance' || actor.role === 'admin') return true
  res.status(403).json({ success: false, error: '仅财务角色可执行审核' })
  return false
}

function getListRow(id) {
  return db.prepare('SELECT * FROM expense_lists WHERE id = ? AND deleted_at IS NULL').get(id)
}

function parseOpinion(row) {
  return {
    id: row.id,
    listId: row.list_id,
    round: row.round,
    receiptId: row.receipt_id || null,
    type: row.type,
    level: row.level,
    title: row.title,
    detail: row.detail,
    evidence: row.evidence ? JSON.parse(row.evidence) : null,
    field: row.field_name,
    createdAt: row.created_at,
  }
}

// ===== 待审列表 =====
router.get('/queue', (req, res) => {
  const rows = db.prepare(`
    SELECT l.*, u.name AS owner_name, u.email AS owner_email,
      (SELECT COUNT(*) FROM review_opinions o WHERE o.list_id = l.id AND o.round = (
        SELECT MAX(round) FROM review_opinions WHERE list_id = l.id
      ) AND o.level = 'block') AS block_count,
      (SELECT COUNT(*) FROM review_opinions o WHERE o.list_id = l.id AND o.round = (
        SELECT MAX(round) FROM review_opinions WHERE list_id = l.id
      ) AND o.level = 'warn') AS warn_count
    FROM expense_lists l
    LEFT JOIN users u ON u.id = l.owner_id
    WHERE l.deleted_at IS NULL AND l.status = 'pending_review'
    ORDER BY l.submitted_at DESC
  `).all()

  res.json({
    success: true,
    data: rows.map((r) => ({
      ...mapList(r),
      ownerName: r.owner_name || '',
      ownerEmail: r.owner_email || '',
      blockCount: r.block_count || 0,
      warnCount: r.warn_count || 0,
    })),
  })
})

// ===== 审核详情（含意见与校验结果）=====
router.get('/lists/:id', (req, res) => {
  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })

  const latestRound = db.prepare('SELECT MAX(round) AS r FROM review_opinions WHERE list_id = ?').get(list.id).r || 0
  const opinions = db.prepare('SELECT * FROM review_opinions WHERE list_id = ? AND round = ? ORDER BY level, type')
    .all(list.id, latestRound)
  const checks = db.prepare('SELECT * FROM list_checks WHERE list_id = ? ORDER BY created_at DESC LIMIT 1').get(list.id)
  const reviews = db.prepare(`
    SELECT r.*, u.name AS reviewer_name FROM reviews r
    LEFT JOIN users u ON u.id = r.reviewer_id
    WHERE r.list_id = ? ORDER BY r.round DESC
  `).all(list.id)

  res.json({
    success: true,
    data: {
      list: mapList(list),
      round: latestRound,
      rateRef: fromRateInt(list.rate_ref_int),
      opinions: opinions.map(parseOpinion),
      checks: checks ? JSON.parse(checks.result) : { blocking: [], warnings: [] },
      reviews: reviews.map((r) => ({
        id: r.id,
        round: r.round,
        decision: r.decision,
        reviewerName: r.reviewer_name || '',
        rejectCode: r.reject_code,
        rejectNote: r.reject_note,
        createdAt: r.created_at,
      })),
    },
  })
})

// ===== 提交结论 =====
router.post('/lists/:id/decision', (req, res) => {
  const actor = resolveActor(db, req)
  if (!requireReviewer(actor, res)) return

  const list = getListRow(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  if (list.status !== 'pending_review') {
    return res.status(409).json({ success: false, error: '仅待审核的清单可提交结论' })
  }

  const { decision, rejectCode, rejectNote } = req.body || {}
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ success: false, error: '审核结论无效' })
  }
  if (decision === 'rejected' && !rejectCode) {
    return res.status(400).json({ success: false, error: '驳回必须选择原因' })
  }
  if (decision === 'rejected' && String(rejectNote || '').length > 200) {
    return res.status(400).json({ success: false, error: '驳回说明不超过200字' })
  }

  // 通过前再跑一次意见：防止提交后票据被改动
  const round = db.prepare('SELECT MAX(round) AS r FROM review_opinions WHERE list_id = ?').get(list.id).r || 1
  const fresh = generateOpinions(list, round)
  if (decision === 'approved' && fresh.blocking.length) {
    saveOpinions(list.id, round, fresh.opinions)
    return res.status(409).json({
      success: false,
      error: '存在阻断项，不能通过审核',
      data: { blocking: fresh.blocking },
    })
  }
  saveOpinions(list.id, round, fresh.opinions)

  const receiptIds = db.prepare('SELECT receipt_id FROM expense_items WHERE list_id = ?').all(list.id).map((r) => r.receipt_id)
  const placeholders = receiptIds.map(() => '?').join(',')

  db.transaction(() => {
    if (decision === 'approved') {
      assertTransition('list', list.status, 'approved')
      db.prepare(`
        UPDATE expense_lists SET status = 'approved', reviewed_at = ?, reviewer_id = ?, updated_at = ? WHERE id = ?
      `).run(now(), actor.id, now(), list.id)
      // 审核通过才锁票（唯一锁票时机）
      db.prepare(`
        UPDATE receipts SET status = 'used', used_at = ?, updated_at = ? WHERE id IN (${placeholders})
      `).run(now(), now(), ...receiptIds)
    } else {
      assertTransition('list', list.status, 'rejected')
      db.prepare(`
        UPDATE expense_lists SET status = 'rejected', reviewed_at = ?, reviewer_id = ?,
          updated_at = ? WHERE id = ?
      `).run(now(), actor.id, now(), list.id)
      // 驳回不占用票据，业务员可继续调整或另组单
      db.prepare(`UPDATE receipts SET list_id = NULL, updated_at = ? WHERE list_id = ?`).run(now(), list.id)
    }

    db.prepare(`
      INSERT INTO reviews (id, list_id, round, reviewer_id, decision, opinion_snapshot, reject_code, reject_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), list.id, round, actor.id, decision,
      JSON.stringify(fresh.opinions), rejectCode || null, String(rejectNote || '').slice(0, 200), now(),
    )

    writeAudit(db, {
      actorId: actor.id,
      entity: 'review',
      entityId: list.id,
      entityNum: list.num,
      action: decision,
      after: decision === 'rejected' ? rejectCode : 'approved',
      source: 'manual_input',
      extra: { round, blocking: fresh.blocking.length, warnings: fresh.warnings.length },
    })
  })()

  res.json({ success: true, data: mapList(getListRow(list.id)) })
})

// ===== 驳回原因字典 =====
router.get('/reject-reasons', (req, res) => {
  const rows = db.prepare('SELECT code, name FROM reject_reasons WHERE active = 1 ORDER BY sort').all()
  res.json({ success: true, data: rows })
})

export default router
