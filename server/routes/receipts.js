// 票据接口：暂存、识别、确认、批量操作、查询、删除
// 状态机与金额换算都走公共模块，路由只负责校验与组织返回

import express from 'express'
import { randomUUID, createHash } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { db, insertWithNum, UPLOAD_DIR } from '../db.js'
import { SEGMENT_LIMIT, BATCH_LIMIT, parseDataUrl, saveImage } from '../ocr-core.js'
import { toMinor, toRateInt, toRmbMinor } from '../money.js'
import { mapReceipt, mapReceipts } from '../mapper.js'
import { recognizeOne, replaceReceiptDetails } from '../recognize.js'
import { enqueue } from '../queue.js'
import { findDuplicates, applyDupResult } from '../dedup.js'
import { assertTransition } from '../state.js'
import { resolveActor, writeAudit, auditFieldChanges } from '../audit.js'
import { currencyOfCountry } from '../migrate.js'
import { COUNTRIES } from '../../src/config/countries.js'
import { isConsumptionType, toTypeName, categoryOf, bizTypeOf } from '../consumption-types.js'
import { normalizeParticipants } from '../participants.js'
import { fetchExchangeRate } from '../exchange-rate.js'

const router = express.Router()

const now = () => Date.now()

function getRow(id) {
  return db.prepare('SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL').get(id)
}

// 带清单编号的查询行（前端“用于 EL-xxx”依赖该字段）
// 同时带出清单明细里的汇率与人民币金额，列表页可直接展示
const RECEIPT_LIST_SELECT = `
  SELECT r.*, l.num AS list_num, i.rate_int AS item_rate_int, i.rmb_amount AS item_rmb
  FROM receipts r
  LEFT JOIN expense_lists l ON l.id = r.list_id
  LEFT JOIN expense_items i ON i.list_id = r.list_id AND i.receipt_id = r.id
`

function getRowWithList(id) {
  return db.prepare(`${RECEIPT_LIST_SELECT} WHERE r.id = ? AND r.deleted_at IS NULL`).get(id)
}

// 图片落盘并登记：sha256 服务端算，phash 由前端解码后随请求带上
function stageImages(receiptId, images, phashes) {
  const ins = db.prepare(`
    INSERT INTO receipt_images (id, receipt_id, seq, file_name, mime, size_bytes, width, height, sha256, phash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
  `)
  images.forEach((dataUrl, i) => {
    const { mime, buf } = parseDataUrl(dataUrl)
    const saved = saveImage(buf, mime)
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const phash = phashes && phashes[i] ? String(phashes[i]) : null
    ins.run(randomUUID(), receiptId, i, saved.filename, mime, buf.length, sha256, phash, now())
  })
}

// ===== 列表 =====
router.get('/', (req, res) => {
  const { view, keyword, tripId, country, dateFrom, dateTo, types, minTotal, maxTotal } = req.query
  const conditions = ['r.deleted_at IS NULL']
  const args = []

  if (view && view !== 'all') {
    if (view === 'unassigned') {
      conditions.push('r.trip_id IS NULL')
    } else {
      conditions.push('r.status = ?')
      args.push(view)
    }
  }
  if (tripId && tripId !== 'all') {
    conditions.push('r.trip_id = ?')
    args.push(tripId)
  }
  if (country) {
    conditions.push('r.country = ?')
    args.push(String(country).toUpperCase())
  }
  if (dateFrom) {
    conditions.push('r.bill_date >= ?')
    args.push(dateFrom)
  }
  if (dateTo) {
    conditions.push('r.bill_date <= ?')
    args.push(dateTo)
  }
  if (types) {
    const list = String(types).split(',').map((t) => t.trim()).filter(Boolean)
    if (list.length) {
      // 前端传的是中文名；老数据存的是小写类别，一并带上避免历史票据被过滤掉
      const values = [...new Set(list.flatMap((t) => [t, categoryOf(t)]))]
      conditions.push(`r.expense_type IN (${values.map(() => '?').join(',')})`)
      args.push(...values)
    }
  }
  if (keyword) {
    conditions.push('(r.description LIKE ? OR r.merchant LIKE ? OR r.invoice_no = ? OR r.num = ?)')
    const like = `%${keyword}%`
    args.push(like, like, keyword, keyword)
  }
  if (minTotal) {
    conditions.push('r.total_amount >= ?')
    args.push(Number(minTotal))
  }
  if (maxTotal) {
    conditions.push('r.total_amount <= ?')
    args.push(Number(maxTotal))
  }

  const rows = db.prepare(`
    ${RECEIPT_LIST_SELECT}
    WHERE ${conditions.join(' AND ')}
    ORDER BY r.created_at DESC
  `).all(...args)

  res.json({ success: true, data: mapReceipts(rows) })
})

// ===== 详情 =====
router.get('/:id', (req, res) => {
  const row = getRowWithList(req.params.id)
  if (!row) return res.status(404).json({ success: false, error: '票据不存在' })
  res.json({ success: true, data: mapReceipt(row) })
})

// ===== 暂存入库（上传即入库）=====
// each=true：每张图一张票（批量）；each=false：多段拼接成一张票（单票长图）
// 返回 queued 票据，前端随后逐张调 /:id/recognize
router.post('/stage', (req, res) => {
  const { images, country, type, each, phashes } = req.body || {}
  if (!Array.isArray(images) || !images.length) {
    return res.status(400).json({ success: false, error: '缺少票据图片' })
  }

  // 新接口不要求先选国家与消费类型：没选就先用占位值入库，识别后由票面覆盖
  // 是否真的选过要单独记下来（'' 表示业务员没选），确认页据此决定要不要提示差异
  const countryCode = String(country || 'CN').toUpperCase()
  // 业务员选的是 BIP 消费类型中文名；没选就记空串，用“其他”占位等识别结果覆盖
  const selectedType = isConsumptionType(type) ? toTypeName(type) : ''
  const expenseType = selectedType || toTypeName('other') || '其他'

  // PDF 只能单独识别（多页按同一张票据处理），不允许和拍照分段混在一起
  const hasPdf = images.some((img) => /^data:application\/pdf/i.test(String(img)))
  if (hasPdf && images.length > 1) {
    return res.status(400).json({ success: false, error: 'PDF 只能单独上传，不能与图片分段拼接' })
  }

  const limit = each ? BATCH_LIMIT : SEGMENT_LIMIT
  if (images.length > limit) {
    return res.status(400).json({ success: false, error: `图片超出上限：共${images.length}张，最多${limit}张` })
  }

  const actor = resolveActor(db, req)
  const currency = currencyOfCountry(countryCode)
  const groups = each ? images.map((img, i) => ({ images: [img], phash: phashes?.[i] })) : { images, phash: null }
  const list = Array.isArray(groups) ? groups : [groups]

  const created = []
  try {
    for (const group of list) {
      const id = randomUUID()
      const row = insertWithNum('RC', 'receipts', (num) => {
        db.prepare(`
          INSERT INTO receipts (id, num, owner_id, country, currency, expense_type, expense_type_selected,
            status, description, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', '待识别', ?, ?)
        `).run(id, num, actor.id, countryCode, currency, expenseType, selectedType, now(), now())
        return db.prepare('SELECT * FROM receipts WHERE id = ?').get(id)
      })
      const phashesArr = group.phash ? [group.phash] : null
      stageImages(id, group.images, phashesArr)
      created.push(mapReceipt(row))
    }
    res.json({ success: true, data: { receipts: created } })
  } catch (e) {
    console.error('[receipts] 暂存失败:', e)
    res.status(e.status || 500).json({ success: false, error: e.message || '票据暂存失败' })
  }
})

// ===== 识别单张 =====
// 返回结构保持旧契约（直接给票据对象），拆出来的子票放在 splits 里
router.post('/:id/recognize', async (req, res) => {
  try {
    const result = await recognizeOne(req.params.id, { token: req.header('authorization') })
    res.json({ success: true, data: { ...result.receipt, splits: result.splits } })
  } catch (e) {
    res.status(e.status || 502).json({ success: false, error: e.message || '识别失败' })
  }
})

// 识别失败后手工重试：重置计数，立即入队
router.post('/:id/retry', (req, res) => {
  const row = getRow(req.params.id)
  if (!row) return res.status(404).json({ success: false, error: '票据不存在' })
  if (row.status !== 'failed') return res.status(409).json({ success: false, error: '仅识别失败的票据可重试' })

  // 批量里由 PDF 拆出来的页票不能单张重试：源文件是整份 PDF，重跑会把所有页当一张票
  const image = db.prepare('SELECT mime FROM receipt_images WHERE receipt_id = ? ORDER BY seq LIMIT 1').get(row.id)
  if (row.batch_id && image?.mime === 'application/pdf') {
    return res.status(409).json({
      success: false,
      error: '该票来自 PDF 拆页，请到批量录入页重试整份 PDF，或删除后重新上传',
    })
  }

  // 重试回到同步识别：清掉批量任务的 job 指向，避免旧批次结果晚到后覆盖
  db.prepare(`
    UPDATE receipts SET status = 'queued', retry_count = 0, next_retry_at = ?, fail_reason = NULL,
      ocr_job_id = NULL, ocr_index = NULL, updated_at = ?
    WHERE id = ?
  `).run(now(), now(), row.id)
  enqueue(row.id, req.header('authorization'))
  res.json({ success: true, data: mapReceipt(getRowWithList(row.id)) })
})

// ===== 确认（含查重与留痕）=====
// 单张与批量共用；返回 { ok, receipt } 或抛错
// 异步：外币要调产品接口取汇率，汇率只由服务端决定，不接受前端传值
async function confirmOne(id, payload, actor) {
  const row = getRow(id)
  if (!row) {
    const err = new Error('票据不存在')
    err.status = 404
    throw err
  }
  assertTransition('receipt', row.status, 'confirmed')

  // 已确认票据允许再修改，但已加入费用清单的要先移出，避免清单金额与票据不一致
  if (!payload.asIs && row.status === 'confirmed' && row.list_id) {
    const err = new Error('票据已加入费用清单，请先在清单中移出后再修改')
    err.status = 409
    throw err
  }

  // asIs：批量确认场景，直接确认库里的值；否则取前端表单
  const asIs = payload.asIs === true
  const targetCurrency = asIs
    ? row.currency
    : String(payload.currency || row.currency).toUpperCase()

  const currencyRow = db.prepare('SELECT 1 FROM currencies WHERE code = ?').get(targetCurrency)
  if (!currencyRow) {
    const err = new Error('币种无效')
    err.status = 400
    throw err
  }

  const billDate = asIs ? row.bill_date : String(payload.date || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate || '')) {
    const err = new Error('日期格式无效')
    err.status = 400
    throw err
  }

  const description = asIs ? row.description : String(payload.desc || '').trim()
  if (!description) {
    const err = new Error('消费明细不能为空')
    err.status = 400
    throw err
  }

  const totalMinor = asIs ? row.total_amount : toMinor(payload.total, targetCurrency)
  if (totalMinor == null || totalMinor <= 0) {
    const err = new Error('总价必须大于0')
    err.status = 400
    throw err
  }

  // 国家与消费类型：确认页可改（识别不出来时需要业务员补），非法值一律回退库内值
  const targetCountry = asIs
    ? row.country
    : (COUNTRIES[String(payload.country || row.country).toUpperCase()]
        ? String(payload.country || row.country).toUpperCase()
        : row.country)
  const targetType = asIs
    ? row.expense_type
    : (isConsumptionType(payload.expenseType) ? toTypeName(payload.expenseType) : row.expense_type)

  // 报销类型：能由消费类型映射就直接定；「其他」这类映射不明确时以业务员手选值为准
  const targetBiz = asIs
    ? (row.biz_type || bizTypeOf(row.expense_type))
    : (payload.bizType === 'PRIVATE' || payload.bizType === 'TRAVEL'
        ? payload.bizType
        : bizTypeOf(targetType))

  // 汇率：服务端统一取（接口优先、台账兜底），业务员不能改
  const rateInfo = await fetchExchangeRate(targetCurrency, billDate)
  if (!rateInfo?.rate && !asIs) {
    const err = new Error('汇率获取失败，暂不能确认，请稍后重试')
    err.status = 502
    throw err
  }
  // 批量确认取不到汇率时保留库内值，交给建清单时的台账兜底
  const rateInt = rateInfo?.rate ? toRateInt(rateInfo.rate) : row.rate_int
  const rateDate = rateInfo?.rateDate || row.rate_date
  const rateSource = rateInfo?.source || row.rate_source
  // 人民币总价：按确认时的汇率一次算好，建清单/导出直接引用这份快照
  const rmbMinor = rateInt ? toRmbMinor(totalMinor, rateInt, targetCurrency) : row.rmb_amount

  // 用途/备注由业务员填写，允许为空
  const purpose = asIs ? row.purpose : (String(payload.purpose || '').trim() || null)
  const remark = asIs ? row.remark : (String(payload.remark || '').trim() || null)
  // 主要人员与项目或课题号由业务员手工填写，人数按名单去重自动算
  const people = asIs
    ? { text: row.participants, count: row.participant_count }
    : normalizeParticipants(payload.participants)
  const projectNo = asIs ? row.project_no : (String(payload.projectNo || '').trim() || null)

  const next = asIs
    ? {
        country: row.country,
        currency: row.currency,
        expense_type: row.expense_type,
        biz_type: targetBiz,
        rate_int: rateInt,
        rate_date: rateDate,
        rate_source: rateSource,
        rmb_amount: rmbMinor,
        bill_date: row.bill_date,
        merchant: row.merchant,
        description: row.description,
        unit_price: row.unit_price,
        quantity: row.quantity,
        total_amount: row.total_amount,
        tax_amount: row.tax_amount,
        invoice_no: row.invoice_no,
        details: row.details,
        purpose: row.purpose,
        remark: row.remark,
        participants: row.participants,
        participant_count: row.participant_count,
        project_no: row.project_no,
        confidence_doc: row.confidence_doc,
        confidence_score: row.confidence_score,
        review_status: row.review_status,
        warnings: row.warnings,
      }
    : {
        country: targetCountry,
        currency: targetCurrency,
        expense_type: targetType,
        biz_type: targetBiz,
        rate_int: rateInt,
        rate_date: rateDate,
        rate_source: rateSource,
        rmb_amount: rmbMinor,
        bill_date: billDate,
        merchant: payload.merchantName ? String(payload.merchantName) : null,
        description,
        unit_price: toMinor(payload.unitPrice, targetCurrency),
        quantity: payload.quantity == null || payload.quantity === '' ? null : Number(payload.quantity),
        total_amount: totalMinor,
        tax_amount: toMinor(payload.taxAmount, targetCurrency),
        invoice_no: payload.invoiceNo ? String(payload.invoiceNo).replace(/\s+/g, '') : null,
        details: Array.isArray(payload.details) && payload.details.length ? JSON.stringify(payload.details) : null,
        purpose,
        remark,
        participants: people.text,
        participant_count: people.count,
        project_no: projectNo,
        confidence_doc: payload.confidenceLevel || row.confidence_doc,
        confidence_score: payload.confidenceScore == null ? row.confidence_score : Number(payload.confidenceScore),
        review_status: payload.reviewStatus || row.review_status,
        warnings: Array.isArray(payload.warnings) && payload.warnings.length ? JSON.stringify(payload.warnings) : row.warnings,
      }

  // 查重：L1/L2 图片级阻断不给强制保存出口；L3 要素级可填说明强制保存
  const dup = findDuplicates(db, {
    receipt: { ...row, ...next, id: row.id, total_amount: totalMinor, bill_date: billDate },
    ownerId: actor.role === 'finance' ? null : row.owner_id,
  })
  if (dup.level === 'block') {
    const softLayer = dup.layer === 'L3'
    const allowForce = softLayer && payload.force === true && String(payload.note || '').trim()
    if (!allowForce) {
      const err = new Error(dup.hits[0]?.reason === 'same_file'
        ? '同一张图片已录入过（重复票据）'
        : '发现疑似重复票据，请核对')
      err.status = 409
      err.code = 'DUPLICATE_BLOCK'
      err.duplicates = { layer: dup.layer, forceable: softLayer, hits: dup.hits }
      throw err
    }
    applyDupResult(db, row.id, { level: 'block', hits: dup.hits }, String(payload.note).trim())
  } else if (dup.level === 'warn') {
    applyDupResult(db, row.id, dup, '警告：同商户同日同额，已确认保存')
  } else {
    applyDupResult(db, row.id, { level: null, hits: [] }, null)
  }

  // 写库（事务：票据状态 + 留痕一起提交）
  db.transaction(() => {
    db.prepare(`
      UPDATE receipts SET
        status = 'confirmed', country = ?, currency = ?, expense_type = ?, biz_type = ?,
        rate_int = ?, rate_date = ?, rate_source = ?, rmb_amount = ?,
        bill_date = ?, merchant = ?, description = ?,
        unit_price = ?, quantity = ?, total_amount = ?, tax_amount = ?, invoice_no = ?, details = ?,
        purpose = ?, remark = ?, participants = ?, participant_count = ?, project_no = ?,
        confidence_doc = ?, confidence_score = ?, review_status = ?, warnings = ?,
        confirmed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      next.country, next.currency, next.expense_type, next.biz_type,
      next.rate_int, next.rate_date, next.rate_source, next.rmb_amount,
      next.bill_date, next.merchant, next.description,
      next.unit_price, next.quantity, next.total_amount, next.tax_amount, next.invoice_no, next.details,
      next.purpose, next.remark, next.participants, next.participant_count, next.project_no,
      next.confidence_doc, next.confidence_score, next.review_status, next.warnings,
      now(), now(), row.id,
    )

    // 明细编辑后的价税合计要同步到 BIP 推送明细表
    let details = null
    try { details = next.details ? JSON.parse(next.details) : null } catch { details = null }
    replaceReceiptDetails(row.id, details, next.currency)

    // 字段级留痕：只记录真正变化的字段
    auditFieldChanges(db, {
      actorId: actor.id,
      entity: 'receipt',
      entityId: row.id,
      entityNum: row.num,
      action: row.status === 'confirmed' ? 'update' : 'confirm',
      before: {
        bill_date: row.bill_date,
        merchant: row.merchant,
        description: row.description,
        unit_price: row.unit_price,
        total_amount: row.total_amount,
        tax_amount: row.tax_amount,
        invoice_no: row.invoice_no,
        currency: row.currency,
      },
      after: {
        bill_date: next.bill_date,
        merchant: next.merchant,
        description: next.description,
        unit_price: next.unit_price,
        total_amount: next.total_amount,
        tax_amount: next.tax_amount,
        invoice_no: next.invoice_no,
        currency: next.currency,
      },
      sources: payload.fieldSources || {},
    })
  })()

  return mapReceipt(getRowWithList(row.id))
}

router.put('/:id/confirm', async (req, res) => {
  const actor = resolveActor(db, req)
  try {
    const receipt = await confirmOne(req.params.id, req.body || {}, actor)
    res.json({ success: true, data: receipt })
  } catch (e) {
    const body = { success: false, error: e.message || '确认失败' }
    if (e.code) body.code = e.code
    if (e.duplicates) body.data = e.duplicates
    res.status(e.status || 500).json(body)
  }
})

// 批量确认：逐张独立事务，一张失败不影响其余（BR-117）
router.post('/batch-confirm', async (req, res) => {
  const { ids } = req.body || {}
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ success: false, error: '未选择票据' })
  }
  const actor = resolveActor(db, req)
  const ok = []
  const failed = []
  for (const id of ids) {
    try {
      // 批量确认按库内已有值确认，不接受逐张表单字段
      ok.push(await confirmOne(id, { asIs: true, force: req.body?.force, note: req.body?.note }, actor))
    } catch (e) {
      const row = getRow(id)
      failed.push({ id, num: row?.num || id, reason: e.message || '确认失败' })
    }
  }
  res.json({ success: true, data: { ok, failed } })
})

// 批量调整消费类型
router.post('/batch-expense-type', (req, res) => {
  const { ids, expenseType } = req.body || {}
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ success: false, error: '未选择票据' })
  }
  if (!isConsumptionType(expenseType)) {
    return res.status(400).json({ success: false, error: '消费类型无效' })
  }
  // 统一写成 BIP 中文名（前端传类别时也转换成名称）
  const targetType = toTypeName(expenseType)
  const actor = resolveActor(db, req)
  let updated = 0
  const skipped = []
  for (const id of ids) {
    const row = getRow(id)
    if (!row) continue
    // 已入清单或已使用的票据不允许改类型，避免清单快照与票据不一致
    if (row.status === 'used' || row.list_id) {
      skipped.push(row.num)
      continue
    }
    db.transaction(() => {
      db.prepare('UPDATE receipts SET expense_type = ?, updated_at = ? WHERE id = ?')
        .run(targetType, now(), id)
      writeAudit(db, {
        actorId: actor.id,
        entity: 'receipt',
        entityId: id,
        entityNum: row.num,
        action: 'update',
        field: 'expense_type',
        before: row.expense_type,
        after: targetType,
        source: 'manual_edit',
      })
    })()
    updated++
  }
  res.json({ success: true, data: { updated, skipped } })
})

// 删除单张：软删，图片按引用计数清理
// 同一张图可能被拆分出的多张票共享，只有最后一个引用删除时才删文件
router.delete('/:id', (req, res) => {
  const row = getRow(req.params.id)
  if (!row) return res.status(404).json({ success: false, error: '票据不存在' })
  if (row.status === 'used') return res.status(409).json({ success: false, error: '已使用票据不可删除' })
  if (row.list_id) return res.status(409).json({ success: false, error: '票据已加入费用清单，不可删除' })

  const actor = resolveActor(db, req)
  db.transaction(() => {
    db.prepare('UPDATE receipts SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), row.id)
    writeAudit(db, {
      actorId: actor.id,
      entity: 'receipt',
      entityId: row.id,
      entityNum: row.num,
      action: 'delete',
      source: 'manual_edit',
    })
    // 清理无人引用的图片文件
    const images = db.prepare('SELECT file_name FROM receipt_images WHERE receipt_id = ?').all(row.id)
    for (const img of images) {
      const refs = db.prepare(`
        SELECT COUNT(*) AS c FROM receipt_images ri
        JOIN receipts r ON r.id = ri.receipt_id
        WHERE ri.file_name = ? AND r.deleted_at IS NULL
      `).get(img.file_name).c
      if (refs <= 1) {
        try { unlinkSync(join(UPLOAD_DIR, img.file_name)) } catch { /* 文件已不存在 */ }
      }
    }
  })()
  res.json({ success: true, data: null })
})

// 批量删除：逐张校验，跳过已使用/已入清单
router.delete('/', (req, res) => {
  const { ids } = req.body || {}
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ success: false, error: '缺少要删除的票据' })
  }
  const actor = resolveActor(db, req)
  let deleted = 0
  let skipped = 0
  for (const id of ids) {
    const row = getRow(id)
    if (!row || row.status === 'used' || row.list_id) {
      skipped++
      continue
    }
    db.prepare('UPDATE receipts SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id)
    writeAudit(db, { actorId: actor.id, entity: 'receipt', entityId: id, entityNum: row.num, action: 'delete' })
    deleted++
  }
  res.json({ success: true, data: { deleted, skipped } })
})

// 查重预览：确认页在保存前可以先看一眼命中了哪张旧票
router.get('/:id/duplicates', (req, res) => {
  const row = getRow(req.params.id)
  if (!row) return res.status(404).json({ success: false, error: '票据不存在' })
  const actor = resolveActor(db, req)
  const result = findDuplicates(db, {
    receipt: row,
    ownerId: actor.role === 'finance' ? null : row.owner_id,
  })
  res.json({ success: true, data: { level: result.level, layer: result.layer, hits: result.hits } })
})

export default router
