// 识别管线（业务逻辑，不依赖 express）
// 单张上传接口与批量队列共用同一份实现，避免两条路径行为不一致
// 一次识别尝试 = 一条 ocr_runs 记录；失败按退避策略回到 queued，3 次后置 failed

import { randomUUID } from 'node:crypto'
import { db, insertWithNum } from './db.js'
import { callOcr, loadImage, mockOcr, MOCK_ENABLED } from './ocr-core.js'
import { toMinor } from './money.js'
import { mapReceipt } from './mapper.js'
import { COUNTRIES } from '../src/config/countries.js'
import { isConsumptionType, isModelCategory, categoryOf, nameOfCategory, findConsumptionType } from './consumption-types.js'

// 失败重试的退避间隔（毫秒）：5s / 15s / 30s
const RETRY_DELAYS = [5000, 15000, 30000]
export const MAX_RETRY = RETRY_DELAYS.length

// 原始错误 → 业务员能看懂的原因
// 直接抛“识别服务错误(500)”对业务员没有帮助，也无法指导下一步动作
export function userFacingError(error) {
  const msg = String(error?.message || '')
  if (error?.status === 401) return { code: 'AUTH_EXPIRED', text: '登录已过期，请重新登录', retry: false }
  // 网络层失败：8080 没起或连不上。Node 的 fetch 只会抛 "fetch failed"，对业务员没有意义
  const causeCode = String(error?.cause?.code || '')
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i.test(`${msg} ${causeCode}`)) {
    return { code: 'OCR_UNREACHABLE', text: '识别服务未启动或不可达（8080），请启动识别服务后重试', retry: true }
  }
  if (/超时|timeout|aborted/i.test(msg)) return { code: 'TIMEOUT', text: '识别服务繁忙，稍后自动重试', retry: true }
  if (/未返回总金额/.test(msg)) return { code: 'NO_AMOUNT', text: '未能识别金额，请手工录入', retry: false }
  if (/未返回票据|不是票据|无法识别/.test(msg)) return { code: 'NOT_RECEIPT', text: '这张图看不清或不是票据，请重拍', retry: false }
  // 文件本身的问题重试也不会好，直接把后端文案给业务员看
  if (/PDF页数超出上限/.test(msg)) return { code: 'PDF_TOO_MANY_PAGES', text: msg, retry: false }
  if (/仅支持|不支持/.test(msg) && /格式/.test(msg)) return { code: 'UNSUPPORTED_FORMAT', text: msg, retry: false }
  if (/文件解析失败|加密/.test(msg)) return { code: 'DOC_PARSE_FAILED', text: msg, retry: false }
  if (/Required part 'file'/.test(msg)) return { code: 'BAD_REQUEST', text: '识别请求参数异常，请稍后重试', retry: false }
  // 后端把整段响应原文拼进异常里，这类解析错误重试也不会变，给业务员一句能照做的提示
  if (/返回结果解析失败/.test(msg)) {
    return { code: 'OCR_PARSE_ERROR', text: '识别服务返回数据异常（明细过多或内容过长），请拆分票据后重试', retry: false }
  }
  if (/响应异常|错误\(5|502|503/.test(msg)) return { code: 'SERVICE_DOWN', text: '识别服务暂不可用，稍后自动重试', retry: true }
  // 兜底文案截断：后端异常里可能带整段响应原文（上万字），不能直接塞给页面
  const short = msg.length > 120 ? `${msg.slice(0, 120)}…` : msg
  return { code: 'OCR_FAILED', text: short || '识别失败，请稍后重试', retry: true }
}

export function imagesOf(receiptId) {
  return db.prepare('SELECT * FROM receipt_images WHERE receipt_id = ? ORDER BY seq').all(receiptId)
}

function saveOcrRun(receiptId, attempt, status, durationMs, error, raw) {
  db.prepare(`
    INSERT INTO ocr_runs (id, receipt_id, attempt, engine, status, error_code, error_msg,
      duration_ms, request_meta, response_raw, created_at)
    VALUES (?, ?, ?, 'extract-v2', ?, ?, ?, ?, NULL, ?, ?)
  `).run(
    randomUUID(), receiptId, attempt, status,
    error?.code || null, error?.text || null, durationMs,
    raw == null ? null : JSON.stringify(raw).slice(0, 20000),
    Date.now(),
  )
}

// 批次计数只在票据进入终态时推进：识别成功，或重试耗尽后失败
// 可重试的失败不计入，否则批次会提前显示“已完成”，而票据还在排队重试
function bumpBatch(batchId, outcome) {
  if (!batchId) return
  const failedInc = outcome === 'failed' ? 1 : 0
  db.prepare(`
    UPDATE batches SET
      done_count = done_count + 1,
      failed_count = failed_count + ?
    WHERE id = ?
  `).run(failedInc, batchId)

  // 全部结束则收尾
  db.prepare(`
    UPDATE batches SET status = 'finished', finished_at = ?
    WHERE id = ? AND status = 'running' AND done_count >= total_count
  `).run(Date.now(), batchId)
}

// 票面币种优先：识别服务给出且是合法币种时以它为准（BR-102）
function resolveCurrency(candidate, fallback) {
  if (!candidate) return fallback
  const code = String(candidate).toUpperCase()
  const exists = db.prepare('SELECT 1 FROM currencies WHERE code = ?').get(code)
  return exists ? code : fallback
}

// 识别出的国家可能不在册（清单展示依赖 COUNTRIES 字典），不在册就退回暂存值
function resolveCountry(candidate, fallback) {
  if (!candidate) return fallback
  const code = String(candidate).toUpperCase()
  return COUNTRIES[code] ? code : fallback
}

// 识别结果的消费类型候选值，按可信度从高到低排：
// 票级精确类型（一图多票各票可能不同）→ 顶层精确类型 → 模型大类
function pickExpenseCandidates(invoice, ocr) {
  const list = []
  const pushType = (type) => {
    const name = String(type?.name || '').trim()
    const code = String(type?.code || '').trim()
    if (name) list.push(name)
    if (code) list.push(code)
  }
  pushType(invoice?.consumptionType)
  pushType(ocr?.consumptionType)
  if (ocr?.expenseType) list.push(ocr.expenseType)
  return list
}

// 消费类型落库统一为 BIP 中文名，按候选值顺序取第一个可用的：
// 1) 精确类型（接口 consumption_type 的名称/编码），必须在字典里存在才采用，防止模型造词
// 2) 模型大类（transport 等）：暂存值同类时保留业务员选择，否则取该类别第一个名称
// 3) 都没有 → 沿用库里已有的值
function resolveExpenseType(candidates, fallback) {
  const list = Array.isArray(candidates) ? candidates : [candidates]

  // 第一轮：精确类型优先，这是唯一能区分出租车/停车/高速费的依据
  for (const value of list) {
    const exact = findConsumptionType(value)
    if (exact) return exact.name
  }

  // 第二轮：只有大类时按字典顺序兜底
  for (const value of list) {
    const category = String(value || '').toLowerCase()
    if (!isModelCategory(category)) continue
    if (fallback && isConsumptionType(fallback) && categoryOf(fallback) === category) return fallback
    const name = nameOfCategory(category)
    if (name) return name
  }

  return fallback
}

function normalizeDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null
}

// 明细同步到 receipt_details：BIP 推送读的是这张表，不能只留 receipts.details 的快照
// 明细在确认前可反复编辑，这里整组覆盖最简单也最不容易残留脏行
export function replaceReceiptDetails(receiptId, details, currency) {
  db.prepare('DELETE FROM receipt_details WHERE receipt_id = ?').run(receiptId)
  if (!Array.isArray(details) || !details.length) return

  const ins = db.prepare(`
    INSERT INTO receipt_details
      (id, receipt_id, line_no, name, quantity, unit, unit_price_minor, amount_minor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  details.forEach((d, index) => {
    // 价税合计：接口已算好就直接用；只有净额与税额时两者相加（允许手工行缺金额）
    const amount = d.amount ?? (
      d.netAmount == null && d.taxAmount == null
        ? null
        : Number(d.netAmount || 0) + Number(d.taxAmount || 0)
    )
    ins.run(
      randomUUID(), receiptId, index + 1, String(d.name || ''),
      d.quantity == null ? null : Number(d.quantity), d.unit || null,
      toMinor(d.unitPrice, currency), toMinor(amount, currency), Date.now(),
    )
  })
}

// 把一张票的识别结果写入票据行
// 国家/币种/消费类型以识别结果为准，识别为空时回退暂存时业务员选的值
function writeInvoice(receiptId, invoice, ocr, ctx) {
  // 逐票算消费类型：一图拆多票时每张票的精确类型可能不同，不能共用主票的结果
  const expenseType = resolveExpenseType(pickExpenseCandidates(invoice, ocr), ctx.expenseType)
  db.prepare(`
    UPDATE receipts SET
      status = 'pending',
      country = ?,
      currency = ?,
      expense_type = ?,
      bill_date = ?,
      date_raw = ?,
      merchant = ?,
      merchant_zh = ?,
      description = ?,
      unit_price = ?,
      quantity = ?,
      total_amount = ?,
      tax_amount = ?,
      tax_source = ?,
      tax_rounding_diff = ?,
      tax_info = ?,
      amount_layer = ?,
      amount_gap = ?,
      tax_gap = ?,
      invoice_no = ?,
      receipt_num = ?,
      tax_id = ?,
      tax_id_type = ?,
      tax_id_valid = ?,
      payment_method = ?,
      handwritten_notes = ?,
      purpose = ?,
      remark = ?,
      document_type = ?,
      details = ?,
      confidence_doc = ?,
      confidence_score = ?,
      confidence_source = ?,
      confidence_fields = ?,
      review_status = ?,
      warnings = ?,
      country_confidence = ?,
      country_evidence = ?,
      expense_type_ocr = ?,
      expense_type_selected = ?,
      expense_type_confidence = ?,
      fail_reason = NULL,
      recognized_at = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    ctx.country,
    ctx.currency,
    expenseType,
    normalizeDate(invoice.date),
    invoice.dateRaw || null,
    invoice.merchantName || null,
    invoice.merchantNameZh || null,
    invoice.description || '',
    toMinor(invoice.unitPrice, ctx.currency),
    invoice.quantity ?? null,
    toMinor(invoice.total, ctx.currency),
    toMinor(invoice.taxAmount, ctx.currency),
    invoice.taxSource || null,
    invoice.taxRoundingDiff ?? null,
    invoice.taxInfo ? JSON.stringify(invoice.taxInfo) : null,
    // 金额口径与接口算好的差额：确认页按口径判断“明细是否漏行”
    invoice.amountLayer || null,
    invoice.amountGap ?? null,
    invoice.taxGap ?? null,
    invoice.invoiceNo || null,
    invoice.receiptNum || null,
    invoice.taxId || null,
    invoice.taxIdType || null,
    // null 表示该国没有公开校验算法，不能写成 0（0 会被当成校验失败）
    invoice.taxIdValid == null ? null : (invoice.taxIdValid ? 1 : 0),
    invoice.paymentMethod || null,
    invoice.handwrittenNotes && invoice.handwrittenNotes.length ? JSON.stringify(invoice.handwrittenNotes) : null,
    invoice.purpose || null,
    invoice.remark || null,
    ocr.documentType || null,
    invoice.details && invoice.details.length ? JSON.stringify(invoice.details) : null,
    ocr.confidenceLevel || null,
    ocr.confidenceScore == null ? null : Math.round(ocr.confidenceScore),
    ocr.confidenceSource || null,
    ocr.fields ? JSON.stringify(ocr.fields) : null,
    ocr.reviewStatus || null,
    ocr.warnings && ocr.warnings.length ? JSON.stringify(ocr.warnings) : null,
    ocr.countryConfidence || null,
    ocr.countryEvidence && ocr.countryEvidence.length ? JSON.stringify(ocr.countryEvidence) : null,
    ocr.expenseType || null,
    ctx.expenseTypeSelected,
    ocr.expenseTypeConfidence || null,
    Date.now(),
    Date.now(),
    receiptId,
  )

  replaceReceiptDetails(receiptId, invoice.details, ctx.currency)
}

// 多票拆分：一张图识别出多张票时，其余按张建独立记录并共享同一原图
// 原图不复制文件，只在 receipt_images 里各存一行引用，删除时按引用计数清理
function splitExtraInvoices(row, ocr, ctx) {
  if (ocr.invoices.length <= 1) return []

  const images = imagesOf(row.id)
  const created = []
  for (let i = 1; i < ocr.invoices.length; i++) {
    const invoice = ocr.invoices[i]
    const childId = randomUUID()
    const child = insertWithNum('RC', 'receipts', (num) => {
      db.prepare(`
        INSERT INTO receipts (id, num, owner_id, batch_id, country, currency, expense_type,
          status, parent_receipt_id, split_index, created_at, updated_at)
        VALUES (?, ?, ?, NULL, ?, ?, ?, 'pending', ?, ?, ?, ?)
      `).run(childId, num, row.owner_id, ctx.country, ctx.currency, ctx.expenseType,
        row.id, i, Date.now(), Date.now())
      return db.prepare('SELECT * FROM receipts WHERE id = ?').get(childId)
    })

    // 共享原图：只建引用行，不复制文件
    const insImage = db.prepare(`
      INSERT INTO receipt_images (id, receipt_id, seq, file_name, mime, size_bytes, width, height, sha256, phash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?)
    `)
    for (const img of images) {
      insImage.run(randomUUID(), childId, img.seq, img.file_name, img.mime, img.size_bytes, img.sha256, Date.now())
    }

    writeInvoice(childId, invoice, ocr, ctx)
    created.push(child)
  }
  return created
}

/**
 * 把一份识别结果写回票据：同步识别与批量轮询共用
 * 调用方保证 ocr.invoices 至少有一条（接口校验在 ocr-core / voucher-batch 里做）
 * @param {string} receiptId
 * @param {object} ocr mapExtract 之后的结构
 * @param {{countBatch?: boolean}} options countBatch=false 时不动批次计数（批量识别自己统一结算）
 */
export function applyOcrResult(receiptId, ocr, options = {}) {
  const row = db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL').get(receiptId)
  if (!row) {
    const err = new Error('票据不存在')
    err.status = 404
    throw err
  }
  const primary = ocr.invoices[0]
  const currency = resolveCurrency(ocr.currency, row.currency)
  const country = resolveCountry(ocr.country, row.country)
  // 主票类型：精确类型优先（票级 → 顶层），再退回模型大类
  const expenseType = resolveExpenseType(pickExpenseCandidates(primary, ocr), row.expense_type)
  const ctx = {
    currency,
    country,
    expenseType,
    // 暂存时业务员选的消费类型：'' 表示明确没选（确认页不提示差异），NULL 是老数据按库内值兜底
    expenseTypeSelected: row.expense_type_selected === ''
      ? null
      : (row.expense_type_selected || row.expense_type),
  }
  writeInvoice(row.id, primary, ocr, ctx)
  const splits = splitExtraInvoices(row, ocr, ctx)
  // 批次计数只在同步识别时推进；批量识别的票由 batch-poller 结束后统一重算
  if (options.countBatch !== false) bumpBatch(row.batch_id, 'success')

  const updated = db.prepare('SELECT * FROM receipts WHERE id = ?').get(row.id)
  return { receipt: mapReceipt(updated), splits: splits.map((s) => mapReceipt(s)) }
}

/**
 * 识别一张票据
 * @param {string} receiptId
 * @param {{ token?: string }} options
 * @returns {{ skipped: boolean, receipt: object, splits: object[] }}
 */
export async function recognizeOne(receiptId, options = {}) {
  const row = db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL').get(receiptId)
  if (!row) {
    const err = new Error('票据不存在')
    err.status = 404
    throw err
  }
  // 只有待识别/识别中可进入；其余状态直接返回当前值（幂等）
  if (row.status !== 'queued' && row.status !== 'recognizing') {
    return { skipped: true, receipt: mapReceipt(row), splits: [] }
  }

  db.prepare("UPDATE receipts SET status = 'recognizing', updated_at = ? WHERE id = ?").run(Date.now(), row.id)

  const attempt = db.prepare('SELECT COUNT(*) AS c FROM ocr_runs WHERE receipt_id = ?').get(row.id).c + 1
  const images = imagesOf(row.id)
  const started = Date.now()

  if (!images.length) {
    const error = { code: 'NO_IMAGE', text: '票据缺少图片' }
    saveOcrRun(row.id, attempt, 'failed', 0, error, null)
    db.prepare("UPDATE receipts SET status = 'failed', fail_reason = ?, updated_at = ? WHERE id = ?")
      .run(error.text, Date.now(), row.id)
    bumpBatch(row.batch_id, 'failed')
    throw new Error(error.text)
  }

  let ocr = null
  try {
    const files = images.map((img) => loadImage(`/uploads/${img.file_name}`))
    // 新接口单文件、不传国家与消费类型；多段拼接走老接口（由 callOcr 内部判定）
    // 老接口的 feeType 只认模型类别，这里把中文名换回类别
    ocr = await callOcr(files, {
      type: categoryOf(row.expense_type),
      country: row.country,
      currency: row.currency,
      token: options.token,
    })
    saveOcrRun(row.id, attempt, 'success', Date.now() - started, null, ocr.raw)
  } catch (e) {
    const error = userFacingError(e)
    saveOcrRun(row.id, attempt, 'failed', Date.now() - started, error, null)

    // 登录过期：不消耗重试次数，稍后再试；单张上传接口需要把 401 透出去
    if (e?.status === 401) {
      db.prepare("UPDATE receipts SET status = 'queued', next_retry_at = ?, updated_at = ? WHERE id = ?")
        .run(Date.now() + 60000, Date.now(), row.id)
      throw e
    }

    // 演示模式：识别服务不可用时用预设兜底
    if (!MOCK_ENABLED) {
      const retryCount = row.retry_count + 1
      if (error.retry && retryCount < MAX_RETRY) {
        const delay = RETRY_DELAYS[retryCount - 1]
        db.prepare(`
          UPDATE receipts SET status = 'queued', retry_count = ?, next_retry_at = ?, fail_reason = ?, updated_at = ?
          WHERE id = ?
        `).run(retryCount, Date.now() + delay, error.text, Date.now(), row.id)
      } else {
        db.prepare(`
          UPDATE receipts SET status = 'failed', retry_count = ?, fail_reason = ?, next_retry_at = NULL, updated_at = ?
          WHERE id = ?
        `).run(retryCount, error.text, Date.now(), row.id)
        // 只有重试耗尽才算本张结束；可重试的失败不推进批次计数
        bumpBatch(row.batch_id, 'failed')
      }
      const err = new Error(error.text)
      err.code = error.code
      err.status = 502
      throw err
    }
    ocr = mockOcr(row.country, categoryOf(row.expense_type))
  }

  // 成功：写主票据 + 按需拆分，落库逻辑与批量识别共用
  return { skipped: false, ...applyOcrResult(row.id, ocr) }
}
