// 批量上传与识别进度接口
// 与单张上传的关键差别：立即返回批次号，识别在服务端队列里跑，前端可以离开页面
// 进度按票据状态实时统计，服务重启后仍能查到

import express from 'express'
import { randomUUID, createHash } from 'node:crypto'
import { db, insertWithNum } from '../db.js'
import { BATCH_LIMIT, parseDataUrl, saveImage } from '../ocr-core.js'
import { mapReceipt, mapBatch } from '../mapper.js'
import { enqueueMany } from '../queue.js'
import { resolveActor } from '../audit.js'
import { currencyOfCountry } from '../migrate.js'
import { isConsumptionType, toTypeName } from '../consumption-types.js'

const router = express.Router()

const DONE_STATUS = ['pending', 'confirmed', 'used', 'failed']

function getBatch(batchNo) {
  return db.prepare('SELECT * FROM batches WHERE num = ?').get(batchNo)
}

// 创建批次：先把图片全部落盘入库，再统一入队
// 这样响应返回时票据已在票据库可见，失败也不会丢票
router.post('/', (req, res) => {
  const { images, phashes, country, type } = req.body || {}
  if (!Array.isArray(images) || !images.length) {
    return res.status(400).json({ success: false, error: '缺少票据图片' })
  }
  if (images.length > BATCH_LIMIT) {
    return res.status(400).json({ success: false, error: `批量上限 ${BATCH_LIMIT} 张，当前 ${images.length} 张` })
  }
  if (!country) return res.status(400).json({ success: false, error: '缺少出差国家' })

  const actor = resolveActor(db, req)
  const currency = currencyOfCountry(country)
  // 消费类型允许不选：先落“其他”占位，识别后由票面覆盖；'' 记录“业务员没选”
  const selectedType = isConsumptionType(type) ? toTypeName(type) : ''
  const expenseType = selectedType || toTypeName('other') || '其他'
  const insImage = db.prepare(`
    INSERT INTO receipt_images (id, receipt_id, seq, file_name, mime, size_bytes, width, height, sha256, phash, created_at)
    VALUES (?, ?, 0, ?, ?, ?, NULL, NULL, ?, ?, ?)
  `)
  const insReceipt = db.prepare(`
    INSERT INTO receipts (id, num, owner_id, batch_id, country, currency, expense_type, expense_type_selected,
      status, description, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', '待识别', ?, ?)
  `)

  let batch = null
  const receiptIds = []
  let receipts = []

  try {
    db.transaction(() => {
      const batchId = randomUUID()
      batch = insertWithNum('BT', 'batches', (num) => {
        db.prepare(`
          INSERT INTO batches (id, num, owner_id, country, expense_type, total_count, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'running', ?)
        `).run(batchId, num, actor.id, String(country).toUpperCase(), expenseType, images.length, Date.now())
        return db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId)
      })

      const created = []
      images.forEach((dataUrl, i) => {
        const id = randomUUID()
        const row = insertWithNum('RC', 'receipts', (num) => {
          insReceipt.run(id, num, actor.id, batch.id, String(country).toUpperCase(), currency, expenseType, selectedType, Date.now(), Date.now())
          return db.prepare('SELECT * FROM receipts WHERE id = ?').get(id)
        })
        // 图片在此处才落盘：解析失败的图直接让整批失败，避免产生无图票据
        const { mime, buf } = parseDataUrl(dataUrl)
        const saved = saveImage(buf, mime)
        const sha256 = createHash('sha256').update(buf).digest('hex')
        const phash = phashes && phashes[i] ? String(phashes[i]) : null
        insImage.run(randomUUID(), id, saved.filename, mime, buf.length, sha256, phash, Date.now())
        receiptIds.push(id)
        created.push(mapReceipt(row))
      })
      receipts = created
    })()
  } catch (e) {
    console.error('[batches] 创建批次失败:', e)
    return res.status(e.status || 500).json({ success: false, error: e.message || '批次创建失败' })
  }

  // 事务提交后再入队：避免队列读到未提交的票据
  enqueueMany(receiptIds, req.header('authorization'))

  res.json({
    success: true,
    data: { batchNo: batch.num, acceptedCount: receiptIds.length, receipts },
  })
})

// 进度查询：前端每 3 秒轮询，finished 为 true 后停止
router.get('/:batchNo', (req, res) => {
  const batch = getBatch(req.params.batchNo)
  if (!batch) return res.status(404).json({ success: false, error: '批次不存在' })

  const items = db.prepare(`
    SELECT id, num, status, fail_reason, retry_count FROM receipts
    WHERE batch_id = ? AND deleted_at IS NULL ORDER BY created_at
  `).all(batch.id)

  const done = items.filter((r) => DONE_STATUS.includes(r.status)).length
  const failed = items.filter((r) => r.status === 'failed').length

  res.json({
    success: true,
    data: {
      ...mapBatch(batch),
      total: items.length,
      done,
      failed,
      finished: done >= items.length || batch.status === 'finished',
      items: items.map((r) => ({
        id: r.id,
        num: r.num,
        status: r.status,
        failReason: r.fail_reason,
        retryCount: r.retry_count,
      })),
    },
  })
})

// 重试批次内失败项
router.post('/:batchNo/retry', (req, res) => {
  const batch = getBatch(req.params.batchNo)
  if (!batch) return res.status(404).json({ success: false, error: '批次不存在' })

  const failed = db.prepare(`
    SELECT id FROM receipts WHERE batch_id = ? AND status = 'failed' AND deleted_at IS NULL
  `).all(batch.id)

  if (!failed.length) return res.json({ success: true, data: { retried: 0 } })

  const ids = failed.map((r) => r.id)
  db.transaction(() => {
    for (const id of ids) {
      db.prepare(`
        UPDATE receipts SET status = 'queued', retry_count = 0, next_retry_at = ?, fail_reason = NULL, updated_at = ?
        WHERE id = ?
      `).run(Date.now(), Date.now(), id)
    }
    db.prepare("UPDATE batches SET status = 'running', finished_at = NULL WHERE id = ?").run(batch.id)
  })()
  enqueueMany(ids, req.header('authorization'))

  res.json({ success: true, data: { retried: ids.length } })
})

export default router
