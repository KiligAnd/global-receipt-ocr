// 批量识别任务编排：提交 → 轮询 → 结果写回本地票据
//
// 设计要点：
//   1) 先把票据落库并置“识别中”，再向识别服务提交；job 与票据通过 batch_jobs + receipts.ocr_job_id/ocr_index 关联
//   2) 轮询只拿批次摘要（约 3KB），只有 SUCCESS 的票才逐张拉详情，详情结构与单张接口一致
//   3) 终态后若有“可重试类”失败，自动重提一次（换 clientBatchId，clientKey 不变）
//   4) 进程重启后按 batch_jobs 里的非终态 job 续跑，不重复提交、不重复计费

import { randomUUID } from 'node:crypto'
import { db, insertWithNum } from './db.js'
import { applyOcrResult, imagesOf } from './recognize.js'
import { loadImage } from './ocr-core.js'
import {
  cancelVoucherJob, fetchVoucherItem, fetchVoucherJob, submitVoucherBatch, submitVoucherPdf,
} from './voucher-batch.js'

const POLL_INTERVAL = 2000        // 正常轮询间隔
const POLL_SLOW = 5000            // 连续失败后的退避间隔
const SLOW_AFTER_FAILS = 3        // 连续失败几次后放慢
const JOB_TIMEOUT_MS = Number(process.env.OCR_BATCH_TIMEOUT_MS || 10 * 60 * 1000)
const DETAIL_CONCURRENCY = 3      // 拉单张详情的并发，避免把识别服务打满

// 批次终态：进入后停止轮询
const TERMINAL_STATUS = ['DONE', 'PARTIAL', 'FAILED', 'CANCELLED']

// 运行中的任务：jobId -> 轮询状态。同一个 job 只允许一个定时器
const running = new Map()

const now = () => Date.now()

function getBatch(batchId) {
  return db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId)
}

function getJob(jobId) {
  return db.prepare('SELECT * FROM batch_jobs WHERE job_id = ?').get(jobId)
}

// 失败原因里哪些重提也没用：文件本身不合法/格式不支持/空白页/已取消，直接放弃
function isRetryableFailure(reason) {
  const text = String(reason || '')
  if (!text) return true
  if (/不支持|仅支持|格式|超过.*(MB|张|页)|PDF|解析失败|加密|已取消|空白页/.test(text)) return false
  if (/未返回|看不清|不是票据|未识别/.test(text)) return false
  return true
}

// 单批最长等待：按条目数自适应，不再用固定 10 分钟（50 页约 5~6 分钟，留足余量）
function timeoutForItems(itemCount) {
  const count = Math.max(1, Number(itemCount) || 1)
  return Math.max(JOB_TIMEOUT_MS, count * 30000)
}

// 批量识别的票据统一用 recognizing 表示“等结果”：
// 既符合页面上的“识别中”，也能让本地同步队列（只扫 queued）不去抢同一张票
function markReceiptsRecognizing(receiptIds) {
  const update = db.prepare(`
    UPDATE receipts SET
      status = 'recognizing', fail_reason = NULL, next_retry_at = NULL,
      -- 清掉上一轮的 job 指向，旧 job 晚到的结果就不会再写进来
      ocr_job_id = NULL, ocr_index = NULL, updated_at = ?
    WHERE id = ?
  `)
  db.transaction(() => {
    for (const id of receiptIds) update.run(now(), id)
  })()
}

function markReceiptsFailed(receiptIds, reason) {
  const update = db.prepare(`
    UPDATE receipts SET status = 'failed', fail_reason = ?, next_retry_at = NULL, updated_at = ?
    WHERE id = ?
  `)
  db.transaction(() => {
    for (const id of receiptIds) update.run(reason, now(), id)
  })()
}

// 批次收尾：按票据实际状态重算计数，避免增量计数在重试后失真
// 还有票停在识别中时不算结束，等下一轮
function finalizeBatch(batchId) {
  const stats = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status IN ('pending','confirmed','used') THEN 1 ELSE 0 END) AS ok,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS bad,
      SUM(CASE WHEN status IN ('queued','recognizing') THEN 1 ELSE 0 END) AS waiting
    FROM receipts WHERE batch_id = ? AND deleted_at IS NULL
  `).get(batchId)

  if (!stats || stats.waiting > 0) return false

  db.prepare(`
    UPDATE batches SET status = 'finished', done_count = ?, failed_count = ?, finished_at = ?
    WHERE id = ?
  `).run(stats.ok || 0, stats.bad || 0, now(), batchId)
  return true
}

function stopPolling(jobId) {
  const state = running.get(jobId)
  if (!state) return
  if (state.timer) clearTimeout(state.timer)
  running.delete(jobId)
}

function schedule(jobId, delay) {
  const state = running.get(jobId)
  if (!state) return
  state.timer = setTimeout(() => {
    poll(jobId).catch((e) => console.warn('[batch] 轮询异常:', jobId, e?.message || e))
  }, delay)
}

function updateJobRow(jobId, data) {
  const isTerminal = TERMINAL_STATUS.includes(data.status)
  db.prepare(`
    UPDATE batch_jobs SET
      provider_status = ?, total = ?, success = ?, failed = ?, total_ms = ?,
      last_poll_at = ?, finished_at = ?
    WHERE job_id = ?
  `).run(
    data.status || null,
    Number(data.total || 0),
    Number(data.success || 0),
    Number(data.failed || 0),
    data.total_ms == null ? null : Number(data.total_ms),
    now(),
    isTerminal ? now() : null,
    jobId,
  )
}

// 按批次内序号找本地票据：PDF 一页一张票，序号与票据一一对应
// 早期数据没有 index 映射时退回按 client_key 找，保证老批次也能收尾
function receiptOfItem(jobId, item) {
  const byIndex = db.prepare(`
    SELECT id, batch_id, status, ocr_job_id FROM receipts
    WHERE ocr_job_id = ? AND ocr_index = ? AND deleted_at IS NULL
  `).get(jobId, Number(item.index))
  if (byIndex) return byIndex
  return db.prepare(`
    SELECT id, batch_id, status, ocr_job_id FROM receipts WHERE id = ? AND deleted_at IS NULL
  `).get(item.client_key)
}

// 单张结果写库：先确认这张票仍属于当前 job 且还在等结果，防止旧 job 覆盖用户改动
async function importItem(jobId, item, token, state) {
  const row = receiptOfItem(jobId, item)
  if (!row || row.ocr_job_id !== jobId) return
  if (row.status !== 'recognizing') {
    state.imported.add(item.index)
    return
  }
  try {
    const ocr = await fetchVoucherItem(jobId, item.index, token)
    applyOcrResult(row.id, ocr, { countBatch: false })
    state.imported.add(item.index)
  } catch (e) {
    // 详情拉取失败留到下一轮再试，直到批次超时；不影响其它票
    console.warn('[batch] 拉取单张结果失败:', jobId, item.index, e?.message || e)
  }
}

function failItem(jobId, item) {
  const row = receiptOfItem(jobId, item)
  if (!row || row.ocr_job_id !== jobId || row.status !== 'recognizing') return
  const reason = item.status === 'CANCELLED' ? '识别已取消' : (item.error || '识别失败')
  markReceiptsFailed([row.id], reason)
}

// 把本轮摘要落到本地：成功的拉详情写库，失败的置失败
async function applyJobSnapshot(jobId, data, state, token) {
  const items = Array.isArray(data.items) ? data.items : []

  const toImport = items.filter((it) => it.status === 'SUCCESS' && !state.imported.has(it.index))
  for (let i = 0; i < toImport.length; i += DETAIL_CONCURRENCY) {
    const group = toImport.slice(i, i + DETAIL_CONCURRENCY)
    await Promise.all(group.map((it) => importItem(jobId, it, token, state)))
  }

  for (const it of items) {
    if (it.status === 'FAILED' || it.status === 'CANCELLED') failItem(jobId, it)
  }
}

async function poll(jobId) {
  const state = running.get(jobId)
  if (!state) return

  try {
    const data = await fetchVoucherJob(jobId, state.token)
    state.failCount = 0
    updateJobRow(jobId, data)
    await applyJobSnapshot(jobId, data, state, state.token)

    if (TERMINAL_STATUS.includes(data.status)) {
      await finishJob(jobId, state.batchId, data, state.token)
      return
    }
    if (now() > state.deadline) {
      await timeoutJob(jobId, state.batchId, state.token)
      return
    }
    schedule(jobId, POLL_INTERVAL)
  } catch (e) {
    state.failCount += 1
    db.prepare('UPDATE batch_jobs SET poll_fail_count = ? WHERE job_id = ?').run(state.failCount, jobId)

    // 登录过期重试也没用，按超时收尾，让业务员看到原因
    if (e?.status === 401) {
      await timeoutJob(jobId, state.batchId, state.token, '登录已过期，请重新登录')
      return
    }
    if (now() > state.deadline) {
      await timeoutJob(jobId, state.batchId, state.token)
      return
    }
    schedule(jobId, state.failCount >= SLOW_AFTER_FAILS ? POLL_SLOW : POLL_INTERVAL)
  }
}

// 终态收尾：补拉一次详情（处理“终态那一轮才变 SUCCESS”的票），再把残留的“识别中”判失败
async function finishJob(jobId, batchId, data, token) {
  stopPolling(jobId)

  const state = { imported: new Set(), failCount: 0 }
  await applyJobSnapshot(jobId, data, state, token)

  // 终态后仍停在识别中的票：识别服务已经不会再给结果了，必须兜底置失败
  const stuck = db.prepare(`
    SELECT id FROM receipts
    WHERE ocr_job_id = ? AND status = 'recognizing' AND deleted_at IS NULL
  `).all(jobId)
  if (stuck.length) {
    markReceiptsFailed(stuck.map((r) => r.id), '批次已结束但未返回识别结果')
  }

  const finished = finalizeBatch(batchId)
  if (!finished) return

  const batch = getBatch(batchId)
  if (batch) await maybeAutoRetry(batch, token)
}

// 超时兜底：仍在识别中的票统一置失败，避免永久卡在“识别中”
async function timeoutJob(jobId, batchId, token, reason = '识别超时，请重试') {
  stopPolling(jobId)

  const stuck = db.prepare(`
    SELECT id FROM receipts
    WHERE ocr_job_id = ? AND status = 'recognizing' AND deleted_at IS NULL
  `).all(jobId)
  if (stuck.length) markReceiptsFailed(stuck.map((r) => r.id), reason)

  db.prepare(`
    UPDATE batch_jobs SET provider_status = 'TIMEOUT', finished_at = ?, last_poll_at = ?
    WHERE job_id = ? AND finished_at IS NULL
  `).run(now(), now(), jobId)

  finalizeBatch(batchId)
  // 取消只是尽力而为：任务可能已结束或已过期，失败不影响本地状态
  cancelVoucherJob(jobId, token).catch(() => {})
}

// 自动重试：只对“网络/超时/服务不可用”这类可重试失败，且整批只自动重提一次
// PDF 拆出来的页票不参与自动重试：重提整份 PDF 会重跑所有页，可能覆盖已确认的结果
async function maybeAutoRetry(batch, token) {
  if (!batch || batch.auto_retry_used > 0) return

  const failed = db.prepare(`
    SELECT r.id, r.fail_reason FROM receipts r
    WHERE r.batch_id = ? AND r.status = 'failed' AND r.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM receipt_images i
        WHERE i.receipt_id = r.id AND i.mime = 'application/pdf'
      )
  `).all(batch.id)
  if (!failed.length) return
  if (!failed.every((r) => isRetryableFailure(r.fail_reason))) return

  // 先占位再提交：提交过程中又有人点人工重试时，不会触发第二次自动重试
  const claimed = db.prepare(`
    UPDATE batches SET auto_retry_used = 1, status = 'running', finished_at = NULL
    WHERE id = ? AND auto_retry_used = 0
  `).run(batch.id)
  if (!claimed.changes) return

  const receiptIds = failed.map((r) => r.id)
  // 这些票已经计入上一轮的完成数，重提后要回到未识别状态
  db.prepare(`
    UPDATE batches SET
      done_count = MAX(0, done_count - ?),
      failed_count = MAX(0, failed_count - ?)
    WHERE id = ?
  `).run(receiptIds.length, receiptIds.length, batch.id)

  try {
    await startBatchJob({ batchId: batch.id, receiptIds, token })
  } catch (e) {
    // 重提都失败说明服务确实不可用：保持失败状态，等业务员手工重试
    console.warn('[batch] 自动重试提交失败:', batch.id, e?.message || e)
    markReceiptsFailed(receiptIds, `自动重试失败：${e.message || '识别服务不可用'}`)
    finalizeBatch(batch.id)
  }
}

/**
 * 提交一批票据给识别服务并开始轮询
 * 识别服务把图片与 PDF 拆成了两个入口：
 *   - 图片：一次批量调用，clientKeys 与文件数一一对应
 *   - PDF ：一次只收一份，按页拆票，clientPdfKey 派生页级标识
 * 所以一次提交可能产生 1 个图片 job + N 个 PDF job，失败按文件隔离
 * @param {{batchId: string, receiptIds: string[], token?: string}} options
 */
export async function startBatchJob({ batchId, receiptIds, token = null }) {
  const batch = getBatch(batchId)
  if (!batch) throw new Error('批次不存在')
  if (!receiptIds.length) return { jobIds: [], acceptedFiles: 0, ticketCount: 0, rejected: [] }

  const { images, pdfs } = groupFiles(receiptIds)

  // 本次是第几次提交：重试必须换 clientBatchId，否则会被识别服务当成重复提交
  const attempt = db.prepare('SELECT COUNT(*) AS c FROM batch_jobs WHERE batch_id = ?').get(batchId).c
  const batchIdOf = (suffix) => `${batchId}${attempt ? `-r${attempt}` : ''}-${suffix}`

  // 先全部置“识别中”，提交失败再按文件改失败，页面上不会出现长时间 queued 的空白态
  markReceiptsRecognizing(receiptIds)
  db.prepare("UPDATE batches SET status = 'running', finished_at = NULL WHERE id = ?").run(batchId)

  const jobIds = []
  const rejected = []
  const pageReceiptIds = []
  let acceptedFiles = 0
  let ticketCount = 0
  let firstError = null

  // 图片：一次批量提交
  if (images.length) {
    const ids = images.map((file) => file.receiptId)
    try {
      const data = await submitVoucherBatch(images.map((file) => file.entry), {
        clientBatchId: batchIdOf('img'),
        token,
      })
      const jobId = data.job_id
      if (!jobId) throw new Error('识别服务未返回批次号')

      recordJob({ batchId, jobId, clientBatchId: batchIdOf('img'), attempt, source: 'image', pageCount: images.length, data })
      jobIds.push(jobId)

      const accepted = data.accepted || []
      pageReceiptIds.push(...mapAcceptedItems(batchId, jobId, accepted))
      acceptedFiles += new Set(accepted.map((it) => it.file_key || it.client_key)).size
      ticketCount += accepted.length

      // 被拒文件立刻置失败，不等轮询
      for (const item of data.rejected || []) {
        markReceiptsFailed([item.client_key], `${item.file_name || '文件'}：${item.reason || '不被受理'}`)
        rejected.push({ receiptId: item.client_key, reason: item.reason || '不被受理' })
      }

      startPolling(jobId, { batchId, token, itemCount: accepted.length })
    } catch (e) {
      const reason = e.message || '识别服务不可用'
      markReceiptsFailed(ids, `提交识别任务失败：${reason}`)
      rejected.push(...ids.map((id) => ({ receiptId: id, reason })))
      firstError = firstError || e
    }
  }

  // PDF：每份单独提交，失败的只影响这一份
  for (let i = 0; i < pdfs.length; i++) {
    const pdf = pdfs[i]
    try {
      const data = await submitVoucherPdf(pdf.entry, {
        // 同一份 PDF 在同一轮里用同一个幂等键；业务重试会换 attempt
        clientBatchId: batchIdOf(`pdf${i}`),
        token,
      })
      const jobId = data.job_id
      if (!jobId) throw new Error('识别服务未返回批次号')

      const pageCount = Number(data.page_count || 0)
      recordJob({ batchId, jobId, clientBatchId: batchIdOf(`pdf${i}`), attempt, source: 'pdf', pageCount, data })
      jobIds.push(jobId)

      // PDF 接口的 accepted 只有页级 client_key 与页码，这里补齐成本地映射需要的结构
      const accepted = (data.accepted || []).map((item) => ({
        file_key: pdf.receiptId,
        client_key: item.client_key,
        index: Number(item.index),
        page: Number(item.index),
      }))
      pageReceiptIds.push(...mapAcceptedItems(batchId, jobId, accepted))
      acceptedFiles += 1
      ticketCount += accepted.length

      startPolling(jobId, { batchId, token, itemCount: accepted.length || pageCount })
    } catch (e) {
      const reason = e.message || 'PDF 解析失败'
      markReceiptsFailed([pdf.receiptId], `PDF 提交失败：${reason}`)
      rejected.push({ receiptId: pdf.receiptId, reason })
      firstError = firstError || e
    }
  }

  // 全部文件都没能提交成功：如实抛错，让页面提示重新上传
  if (!jobIds.length) {
    finalizeBatch(batchId)
    throw firstError || new Error('所有文件提交失败')
  }

  return { jobIds, acceptedFiles, ticketCount, pageReceiptIds, rejected }
}

// 按文件类型分组：图片走批量接口，PDF 走专用接口
function groupFiles(receiptIds) {
  const images = []
  const pdfs = []
  for (const receiptId of receiptIds) {
    const image = imagesOf(receiptId)[0]
    if (!image) throw new Error('票据缺少图片')
    // 本地已有文件，直接读盘组 multipart，不再走 base64
    const file = loadImage(`/uploads/${image.file_name}`)
    const entry = { clientKey: receiptId, filename: file.filename, mime: file.mime, buf: file.buf }
    if (file.mime === 'application/pdf') pdfs.push({ receiptId, entry })
    else images.push({ receiptId, entry })
  }
  return { images, pdfs }
}

// 记录一次提交：同一批次下可以有多行（1 个图片 job + N 个 PDF job）
function recordJob({ batchId, jobId, clientBatchId, attempt, source, pageCount, data }) {
  db.prepare(`
    INSERT OR IGNORE INTO batch_jobs (id, batch_id, job_id, client_batch_id, attempt, source, page_count,
      provider_status, total, success, failed, created_at, last_poll_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
  `).run(
    randomUUID(), batchId, jobId, clientBatchId, attempt, source, Number(pageCount || 0),
    data?.reused ? 'RUNNING' : 'PENDING',
    Number(data?.total || pageCount || 0), now(), now(),
  )
}

// 把识别服务的受理条目落到本地票据上，返回因 PDF 拆页而新建的票据 id
function mapAcceptedItems(batchId, jobId, acceptedItems) {
  const findReceipt = db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL')
  const findPage = db.prepare(`
    SELECT id FROM receipts WHERE parent_receipt_id = ? AND ocr_page = ? AND deleted_at IS NULL
  `)
  const setJobIndex = db.prepare(`
    UPDATE receipts SET ocr_job_id = ?, ocr_index = ?, ocr_page = ?, updated_at = ? WHERE id = ?
  `)
  const insImage = db.prepare(`
    INSERT INTO receipt_images (id, receipt_id, seq, file_name, mime, size_bytes, width, height, sha256, phash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?)
  `)
  const created = []

  for (const item of acceptedItems) {
    // file_key 指向上传的那个文件（= 本地原票 id），client_key 在 PDF 上带页号后缀
    const fileKey = item.file_key || item.client_key
    const owner = findReceipt.get(fileKey)
    if (!owner) continue
    const page = Number(item.page || 1)

    if (page === 1) {
      setJobIndex.run(jobId, Number(item.index), 1, now(), owner.id)
      continue
    }

    // PDF 第 2 页起：重试时页票已存在，直接复用，避免重复建票
    const existing = findPage.get(owner.id, page)
    if (existing) {
      setJobIndex.run(jobId, Number(item.index), page, now(), existing.id)
      continue
    }

    const childId = randomUUID()
    insertWithNum('RC', 'receipts', (num) => {
      db.prepare(`
        INSERT INTO receipts (id, num, owner_id, batch_id, country, currency, expense_type,
          expense_type_selected, status, description, parent_receipt_id, ocr_page, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'recognizing', '待识别', ?, ?, ?, ?)
      `).run(
        childId, num, owner.owner_id, batchId, owner.country, owner.currency, owner.expense_type,
        owner.expense_type_selected, owner.id, page, now(), now(),
      )
      return db.prepare('SELECT * FROM receipts WHERE id = ?').get(childId)
    })

    // PDF 各页共用同一个原文件：只建图片引用行，不复制文件
    for (const image of imagesOf(owner.id)) {
      insImage.run(randomUUID(), childId, image.seq, image.file_name, image.mime, image.size_bytes, image.sha256, now())
    }
    setJobIndex.run(jobId, Number(item.index), page, now(), childId)
    created.push(childId)
  }

  return created
}

function startPolling(jobId, { batchId, token, itemCount = 1 }) {
  stopPolling(jobId)
  running.set(jobId, {
    batchId,
    token,
    failCount: 0,
    imported: new Set(),
    // 超时按条目数放大：PDF 页数多时服务端也要跑更久
    deadline: now() + timeoutForItems(itemCount),
    timer: null,
  })
  schedule(jobId, POLL_INTERVAL)
}

/**
 * 人工重试批次内失败项：复用同一批次号，换新的 clientBatchId 重新提交
 * 图片票按张重提；PDF 票必须整份文件重提（识别服务按页拆票，单页无法单独上传）
 */
export async function retryFailedReceipts(batchId, token = null) {
  const failed = db.prepare(`
    SELECT r.id, r.parent_receipt_id,
      EXISTS (
        SELECT 1 FROM receipt_images i WHERE i.receipt_id = r.id AND i.mime = 'application/pdf'
      ) AS from_pdf
    FROM receipts r
    WHERE r.batch_id = ? AND r.status = 'failed' AND r.deleted_at IS NULL
  `).all(batchId)
  if (!failed.length) return { retried: 0, skipped: [] }

  const imageIds = failed.filter((r) => !r.from_pdf).map((r) => r.id)
  // PDF 失败票归并到所属文件（页票的 parent 就是上传时的原票）
  const pdfOwnerIds = [...new Set(failed.filter((r) => r.from_pdf).map((r) => r.parent_receipt_id || r.id))]

  const retryFileIds = []
  const skipped = []
  for (const ownerId of pdfOwnerIds) {
    const pages = db.prepare(`
      SELECT id, status FROM receipts
      WHERE (id = ? OR parent_receipt_id = ?) AND deleted_at IS NULL
    `).all(ownerId, ownerId)

    // 整份 PDF 都必须处于失败态才允许重提，否则重跑会覆盖已经识别/确认的页
    if (!pages.every((p) => p.status === 'failed')) {
      skipped.push({ receiptId: ownerId, reason: '该 PDF 仅部分页失败，请删除后重新上传整份文件' })
      continue
    }
    // 清掉 job 指向与失败原因，页码保留，重提回来后按页号复用原来的票
    db.transaction(() => {
      for (const page of pages) {
        db.prepare(`
          UPDATE receipts SET status = 'recognizing', fail_reason = NULL, next_retry_at = NULL,
            ocr_job_id = NULL, ocr_index = NULL, updated_at = ?
          WHERE id = ?
        `).run(now(), page.id)
      }
    })()
    retryFileIds.push(ownerId)
  }

  const receiptIds = [...imageIds, ...retryFileIds]
  if (!receiptIds.length) return { retried: 0, skipped }

  await startBatchJob({ batchId, receiptIds, token })
  return { retried: receiptIds.length, skipped }
}

/**
 * 取消批次：一次提交可能同时有图片 job 与多个 PDF job，这里全部取消
 * 未开始的条目会被识别服务置 CANCELLED，本地同步收尾
 */
export async function cancelBatch(batchId, token = null) {
  const jobs = db.prepare(`
    SELECT * FROM batch_jobs
    WHERE batch_id = ? AND finished_at IS NULL
  `).all(batchId)
  if (!jobs.length) return { cancelled: false, reason: '没有可取消的识别任务' }

  let cancelledCount = 0
  for (const job of jobs) {
    const stuck = db.prepare(`
      SELECT id FROM receipts WHERE ocr_job_id = ? AND status = 'recognizing' AND deleted_at IS NULL
    `).all(job.job_id)
    if (stuck.length) {
      markReceiptsFailed(stuck.map((r) => r.id), '识别已取消')
      cancelledCount += stuck.length
    }

    try {
      await cancelVoucherJob(job.job_id, token)
    } catch (e) {
      // 批次已结束/已过期都会报错，本地状态已经收尾，不必让用户感知
      console.warn('[batch] 取消识别任务失败:', job.job_id, e?.message || e)
    }

    stopPolling(job.job_id)
    db.prepare(`
      UPDATE batch_jobs SET provider_status = 'CANCELLED', finished_at = ?
      WHERE job_id = ? AND finished_at IS NULL
    `).run(now(), job.job_id)
  }

  finalizeBatch(batchId)
  return { cancelled: true, cancelledCount }
}

/**
 * 服务启动时恢复：把所有非终态的 job 重新纳入轮询
 * 不重新提交，避免重复计费；token 拿不到时按无鉴权调用（当前环境鉴权关闭）
 */
export async function resumeBatchJobs() {
  const jobs = db.prepare(`
    SELECT * FROM batch_jobs
    WHERE finished_at IS NULL
      AND (provider_status IS NULL OR provider_status NOT IN ('DONE','PARTIAL','FAILED','CANCELLED','TIMEOUT'))
  `).all()

  for (const job of jobs) {
    // 页数决定超时上限：PDF 任务恢复后仍按原页数估算，不会过早判失败
    startPolling(job.job_id, { batchId: job.batch_id, token: null, itemCount: job.page_count || job.total || 1 })
  }
  if (jobs.length) console.log(`[batch] 恢复 ${jobs.length} 个未完成的批量识别任务`)

  // 终态但票据还停在“识别中”的（例如上一次进程在收尾前被杀），直接判失败
  const orphan = db.prepare(`
    SELECT r.id, r.batch_id FROM receipts r
    JOIN batch_jobs j ON j.job_id = r.ocr_job_id
    WHERE r.status = 'recognizing' AND r.deleted_at IS NULL
      AND j.finished_at IS NOT NULL
  `).all()
  if (orphan.length) {
    markReceiptsFailed(orphan.map((r) => r.id), '批次已结束但未返回识别结果')
    for (const batchId of new Set(orphan.map((r) => r.batch_id))) finalizeBatch(batchId)
  }
}
