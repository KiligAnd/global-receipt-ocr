// 识别任务队列
// 单进程内的并发执行器：并发 3，失败按 next_retry_at 定时重入队
// 进度与重试状态都落库，所以服务重启后能接着跑（见 recoverInterrupted）

import { db } from './db.js'
import { recognizeOne } from './recognize.js'

const CONCURRENCY = 3
const SCAN_INTERVAL = 5000

const waiting = [] // [{ receiptId, token }]
const inFlight = new Set()
let running = 0
let scanner = null

function pump() {
  while (running < CONCURRENCY && waiting.length) {
    const task = waiting.shift()
    if (inFlight.has(task.receiptId)) continue
    inFlight.add(task.receiptId)
    running++

    recognizeOne(task.receiptId, { token: task.token })
      .catch((e) => {
        // 失败已在 recognizeOne 里落库为 queued/failed，这里只记录，不打断队列
        console.warn('[queue] 识别失败:', task.receiptId, e?.message || e)
      })
      .finally(() => {
        running--
        inFlight.delete(task.receiptId)
        pump()
      })
  }
}

export function enqueue(receiptId, token) {
  if (inFlight.has(receiptId)) return
  if (waiting.some((t) => t.receiptId === receiptId)) return
  waiting.push({ receiptId, token })
  pump()
}

export function enqueueMany(receiptIds, token) {
  for (const id of receiptIds) enqueue(id, token)
}

// 定时扫描到期重试任务
// 批量识别的票由 batch-poller 负责（状态是 recognizing 且带 ocr_job_id），这里只处理同步识别
function scanDue() {
  const now = Date.now()
  const rows = db.prepare(`
    SELECT id FROM receipts
    WHERE status = 'queued' AND deleted_at IS NULL AND ocr_job_id IS NULL
      AND (next_retry_at IS NULL OR next_retry_at <= ?)
    ORDER BY created_at
    LIMIT 20
  `).all(now)
  for (const row of rows) enqueue(row.id)
}

// 启动恢复：上次进程被杀时停在“识别中”的票据退回待识别
// 批量识别的票保留 recognizing，由 batch-poller 续跑，不能在这里打回队列
export function recoverInterrupted() {
  const reset = db.prepare(`
    UPDATE receipts SET status = 'queued', updated_at = ?
    WHERE status = 'recognizing' AND deleted_at IS NULL AND ocr_job_id IS NULL
  `).run(Date.now())
  if (reset.changes) console.log(`[queue] 恢复 ${reset.changes} 张中断的识别任务`)

  // 批次计数可能停在中间状态，按票据实际状态重算一次
  db.prepare(`
    UPDATE batches SET
      done_count = (SELECT COUNT(*) FROM receipts r WHERE r.batch_id = batches.id AND r.status IN ('pending','confirmed','used','failed')),
      failed_count = (SELECT COUNT(*) FROM receipts r WHERE r.batch_id = batches.id AND r.status = 'failed')
    WHERE status = 'running'
  `).run()
}

export function startQueue() {
  recoverInterrupted()
  if (scanner) return
  scanner = setInterval(scanDue, SCAN_INTERVAL)
  scanDue()
}

export function stopQueue() {
  if (scanner) clearInterval(scanner)
  scanner = null
}
