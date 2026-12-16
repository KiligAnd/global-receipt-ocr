// 批量上传与识别进度接口
// 与单张上传的关键差别：立即返回批次号，识别在服务端异步进行，前端可以离开页面
// 识别方式两种：
//   1) 正常模式：对接 invoice-ocr 的异步批量接口（/voucher/recognition/batch），结果由 batch-poller 写回
//   2) 演示模式（OCR_MOCK=1）：仍走本地队列 + 预设结果，方便离线演示

import express from 'express'
import { randomUUID, createHash } from 'node:crypto'
import { db, insertWithNum } from '../db.js'
import { BATCH_LIMIT, MOCK_ENABLED, parseDataUrl, saveImage } from '../ocr-core.js'
import { mapReceipts, mapBatch } from '../mapper.js'
import { enqueueMany } from '../queue.js'
import { cancelBatch, retryFailedReceipts, startBatchJob } from '../batch-poller.js'
import { resolveActor } from '../audit.js'
import { currencyOfCountry } from '../migrate.js'
import { isConsumptionType, toTypeName } from '../consumption-types.js'

const router = express.Router()

const DONE_STATUS = ['pending', 'confirmed', 'used', 'failed']
// 识别服务侧的批次终态：命中后不再轮询
const TERMINAL_JOB_STATUS = ['DONE', 'PARTIAL', 'FAILED', 'CANCELLED', 'TIMEOUT']

function getBatch(batchNo) {
  return db.prepare('SELECT * FROM batches WHERE num = ?').get(batchNo)
}

// 批次内票据：按创建顺序返回，前端只展示状态不依赖序号
function itemsOf(batchId) {
  return db.prepare(`
    SELECT id, num, status, fail_reason, retry_count, ocr_page FROM receipts
    WHERE batch_id = ? AND deleted_at IS NULL ORDER BY created_at
  `).all(batchId)
}

function batchProgress(batch) {
  const items = itemsOf(batch.id)
  const done = items.filter((r) => DONE_STATUS.includes(r.status)).length
  const failed = items.filter((r) => r.status === 'failed').length
  // 一次提交可能有多个任务（1 个图片 job + N 个 PDF job）：
  // 状态取“还有未终态的那个”，耗时取最长的一个
  const jobs = db.prepare(`
    SELECT provider_status, total_ms FROM batch_jobs
    WHERE batch_id = ? ORDER BY created_at
  `).all(batch.id)
  const runningJob = jobs.find((job) => !TERMINAL_JOB_STATUS.includes(job.provider_status))
  const totalMs = jobs.reduce((max, job) => Math.max(max, Number(job.total_ms || 0)), 0)

  return {
    ...mapBatch(batch),
    total: items.length,
    done,
    failed,
    pending: items.length - done,
    finished: items.length > 0 && done >= items.length,
    // 识别服务侧的状态（DONE/PARTIAL/…），本地判完成仍以票据状态为准
    jobStatus: (runningJob || jobs[jobs.length - 1])?.provider_status || null,
    totalMs: totalMs > 0 ? totalMs : null,
    autoRetryUsed: batch.auto_retry_used > 0,
    items: items.map((r) => ({
      id: r.id,
      num: r.num,
      status: r.status,
      failReason: r.fail_reason,
      retryCount: r.retry_count,
      // PDF 拆页：page>1 时页面显示“第 N 页”，图片恒为第 1 页
      page: r.ocr_page || 1,
    })),
  }
}

// 创建批次：先把图片全部落盘入库，再提交识别
// 这样响应返回时票据已在票据库可见，提交失败也不会丢票
router.post('/', async (req, res) => {
  const { images, phashes, country, type } = req.body || {}
  if (!Array.isArray(images) || !images.length) {
    return res.status(400).json({ success: false, error: '缺少票据图片' })
  }
  if (images.length > BATCH_LIMIT) {
    return res.status(400).json({ success: false, error: `批量上限 ${BATCH_LIMIT} 张，当前 ${images.length} 张` })
  }
  if (!country) return res.status(400).json({ success: false, error: '缺少出差国家' })
  // 批量接口支持图片与 PDF：PDF 由识别服务逐页拆成多张票，这里不再拦截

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

      images.forEach((dataUrl, i) => {
        const id = randomUUID()
        insertWithNum('RC', 'receipts', (num) => {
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
      })
    })()
  } catch (e) {
    console.error('[batches] 创建批次失败:', e)
    return res.status(e.status || 500).json({ success: false, error: e.message || '批次创建失败' })
  }

  // 演示模式：识别服务不可用时仍走本地队列 + 预设结果
  if (MOCK_ENABLED) {
    enqueueMany(receiptIds, req.header('authorization'))
    return res.json({
      success: true,
      data: {
        batchNo: batch.num,
        fileCount: receiptIds.length,
        ticketCount: receiptIds.length,
        acceptedCount: receiptIds.length,
        rejected: [],
        receipts: mapReceipts(db.prepare('SELECT * FROM receipts WHERE batch_id = ?').all(batch.id)),
      },
    })
  }

  // 正常模式：提交给批量识别接口，成功受理后由后台轮询写回结果
  try {
    const result = await startBatchJob({
      batchId: batch.id,
      receiptIds,
      token: req.header('authorization'),
    })
    res.json({
      success: true,
      data: {
        batchNo: batch.num,
        // 提交的文件数与拆分后的票数：PDF 一页一张票，两者会不同
        fileCount: result.acceptedFiles,
        ticketCount: result.ticketCount,
        acceptedCount: result.acceptedFiles,
        // 被拒文件已在服务端置失败，这里把原因返回给页面做提示
        rejected: result.rejected,
        receipts: mapReceipts(db.prepare('SELECT * FROM receipts WHERE batch_id = ?').all(batch.id)),
      },
    })
  } catch (e) {
    // 票据已入库并置失败，如实返回原因，避免页面一直等一个不会来的结果
    console.error('[batches] 提交识别任务失败:', e)
    res.status(502).json({ success: false, error: `提交识别任务失败：${e.message || '识别服务不可用'}` })
  }
})

// 进度查询：前端每 3 秒轮询，finished 为 true 后停止
router.get('/:batchNo', (req, res) => {
  const batch = getBatch(req.params.batchNo)
  if (!batch) return res.status(404).json({ success: false, error: '批次不存在' })
  res.json({ success: true, data: batchProgress(batch) })
})

// 重试批次内失败项：换新的幂等键重新提交，票据编号不变
router.post('/:batchNo/retry', async (req, res) => {
  const batch = getBatch(req.params.batchNo)
  if (!batch) return res.status(404).json({ success: false, error: '批次不存在' })

  const failed = db.prepare(`
    SELECT id FROM receipts WHERE batch_id = ? AND status = 'failed' AND deleted_at IS NULL
  `).all(batch.id)
  if (!failed.length) return res.json({ success: true, data: { retried: 0 } })

  const ids = failed.map((r) => r.id)

  // 演示模式：退回本地队列重跑
  if (MOCK_ENABLED) {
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
    return res.json({ success: true, data: { retried: ids.length } })
  }

  try {
    const result = await retryFailedReceipts(batch.id, req.header('authorization'))
    res.json({ success: true, data: result })
  } catch (e) {
    console.error('[batches] 重试提交失败:', e)
    res.status(502).json({ success: false, error: `重试提交失败：${e.message || '识别服务不可用'}` })
  }
})

// 取消批次：未开始的票据置失败（已取消），已在识别中的会跑完
router.post('/:batchNo/cancel', async (req, res) => {
  const batch = getBatch(req.params.batchNo)
  if (!batch) return res.status(404).json({ success: false, error: '批次不存在' })
  if (MOCK_ENABLED) return res.status(400).json({ success: false, error: '演示模式不支持取消批次' })

  try {
    const result = await cancelBatch(batch.id, req.header('authorization'))
    res.json({ success: true, data: result })
  } catch (e) {
    console.error('[batches] 取消失败:', e)
    res.status(502).json({ success: false, error: e.message || '取消失败' })
  }
})

export default router
