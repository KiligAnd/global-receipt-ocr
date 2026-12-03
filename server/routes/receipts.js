import express from 'express'
import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { db, nextNum } from '../db.js'
import { buildFpNo, buildFpContent, buildFpWeak, hashSegments, itemsSimilarity } from '../fingerprint.js'

const router = express.Router()

// JSON列安全解析
const parseJson = (s) => {
  if (s == null) return null
  try { return JSON.parse(s) } catch { return null }
}

// 数值/字符串规整（null=未识别或不存在，保持null入库，禁止默认填0）
const num0 = (v) => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const str0 = (v) => (v == null || v === '' ? null : String(v))

// L3图像指纹：服务端读盘计算（不信任前端传值；文件缺失时L3退位，不阻断入库）
const UPLOAD_DIR = resolve(process.cwd(), 'uploads')
function computeFileHash(imageUrls, imageUrl) {
  const urls = Array.isArray(imageUrls) && imageUrls.length ? imageUrls : (imageUrl ? [imageUrl] : [])
  try {
    const bufs = urls.map((u) => readFileSync(join(UPLOAD_DIR, String(u).replace(/^\/uploads\//, ''))))
    return bufs.length ? hashSegments(bufs) : null
  } catch {
    return null
  }
}

const getItems = db.prepare('SELECT * FROM receipt_items WHERE receipt_id = ? ORDER BY line_no')

// 明细行映射：当前值 + edited标记（任一字段与OCR原值不同即为已修改）
const mapItemRow = (it) => ({
  id: it.id,
  lineNo: it.line_no,
  name: it.name,
  quantity: it.quantity,
  unit: it.unit,
  unitPrice: it.unit_price,
  amount: it.amount,
  ocrName: it.ocr_name,
  ocrQuantity: it.ocr_quantity,
  ocrUnitPrice: it.ocr_unit_price,
  ocrAmount: it.ocr_amount,
  confidence: it.confidence,
  edited: it.name !== it.ocr_name || it.quantity !== it.ocr_quantity
    || it.unit_price !== it.ocr_unit_price || it.amount !== it.ocr_amount,
})

const mapReceipt = (r) => ({
  id: r.id,
  num: r.num,
  country: r.country,
  expenseType: r.expense_type,
  date: r.date,
  desc: r.description,
  unitPrice: r.unit_price,
  total: r.total_price,
  status: r.status,
  usedIn: r.used_in,
  imageUrl: r.image_url,
  currency: r.currency,
  confidence: r.ocr_confidence, // 0-100（confidence_level 三档映射）
  createdAt: r.created_at,
  // 识别扩展字段（v2核心要素：商户名/明细/分档/警告）
  merchantName: r.merchant_name,
  invoiceNo: r.invoice_no,
  dupInfo: parseJson(r.dup_info), // 疑似重复命中详情（force入库时写入，导出给财务提示的依据）
  externalReceiptId: r.external_receipt_id ?? null, // 云端 /invoice/receipt 票据关联（双写）
  details: getItems.all(r.id).map(mapItemRow),
  confidenceLevel: r.confidence_level,
  reviewStatus: r.review_status,
  warnings: parseJson(r.warnings),
})

// 写留痕：表头（item=null）或表体（item行）逐字段
const logChange = db.prepare(`
  INSERT INTO receipt_changes (id, receipt_id, item_id, line_no, scope, field_name, old_value, new_value, operator, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)
function recordChange(receiptId, item, fieldName, oldValue, newValue, operator) {
  logChange.run(randomUUID(), receiptId, item?.id ?? null, item?.line_no ?? null,
    item ? 'item' : 'header', fieldName,
    oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue),
    operator || '张明', Date.now())
}

// 当前值指纹重算：date/total/明细变化后调用（识别初值指纹 *_ocr 永不覆盖；M1票号不可编辑故fp_no_cur不动）
function refreshCurFingerprints(receiptId) {
  const row = db.prepare('SELECT country, expense_type, date, merchant_name, currency, total_price FROM receipts WHERE id = ?').get(receiptId)
  if (!row) return
  const items = db.prepare('SELECT name, quantity, amount FROM receipt_items WHERE receipt_id = ? ORDER BY line_no').all(receiptId)
  db.prepare('UPDATE receipts SET fp_content_cur = ?, fp_weak = ? WHERE id = ?').run(
    buildFpContent({
      country: row.country, type: row.expense_type, date: row.date,
      merchantName: row.merchant_name, currency: row.currency, total: row.total_price, items,
    }),
    buildFpWeak({ country: row.country, type: row.expense_type, date: row.date, merchantName: row.merchant_name, total: row.total_price }),
    receiptId,
  )
}

// 票据列表
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM receipts ORDER BY created_at DESC').all()
  res.json({ success: true, data: rows.map(mapReceipt) })
})

// 票据修改留痕查询（表头+表体全量，时间倒序）
router.get('/:id/changes', (req, res) => {
  const rows = db.prepare('SELECT * FROM receipt_changes WHERE receipt_id = ? ORDER BY created_at DESC, line_no').all(req.params.id)
  res.json({
    success: true,
    data: rows.map((c) => ({
      scope: c.scope, lineNo: c.line_no, field: c.field_name,
      oldValue: c.old_value, newValue: c.new_value, operator: c.operator, createdAt: c.created_at,
    })),
  })
})

// 票据确认入库（M3人工确认，服务端生成编号 BR-108）
// 明细行独立入库：当前值=OCR原值（后续用户修改才有diff可留痕）
router.post('/', (req, res) => {
  const {
    country, type, date, desc, unitPrice, total, imageUrl, imageUrls, currency,
    confidenceScore, merchantName, invoiceNo, details, confidenceLevel, reviewStatus, warnings,
    force, operator, externalReceiptId,
  } = req.body || {}
  if (!country || !type) return res.status(400).json({ success: false, error: '缺少国家或费用类型' })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ success: false, error: '日期格式无效' })
  if (!String(desc || '').trim()) return res.status(400).json({ success: false, error: '消费明细不能为空' })
  const t = Number(total)
  if (!Number.isFinite(t) || t <= 0) return res.status(400).json({ success: false, error: '总价必须大于0' })
  const itemRows = (Array.isArray(details) ? details : [])
    .filter((d) => d != null)
    .map((d, i) => ({
      lineNo: i + 1,
      name: str0(String(d.name ?? '').trim() || `明细${i + 1}`),
      quantity: num0(d.quantity),
      unit: str0(d.unit),
      unitPrice: num0(d.unitPrice),
      amount: num0(d.amount),
      confidence: num0(d.confidence),
    }))

  // ===== 卡点②：三层指纹查重（服务端计算，不信任前端传值） =====
  // 百分百重复 = L1票号 / L2强内容全等 / L3同图 任一精确命中 = 同一张物理票据 → 409硬拦截（force不可越过）
  const fpNo = buildFpNo(country, type, invoiceNo)
  const fpContent = buildFpContent({ country, type, date, merchantName, currency, total: t, items: itemRows })
  const fpWeak = buildFpWeak({ country, type, date, merchantName, total: t })
  const fileHash = computeFileHash(imageUrls, imageUrl)

  if (fpNo) {
    const hit = db.prepare('SELECT num, status, used_in FROM receipts WHERE fp_no_ocr = ? OR fp_no_cur = ?').get(fpNo, fpNo)
    if (hit) {
      const st = hit.status === 'used' ? `，已随清单 ${hit.used_in || ''} 报销` : '，尚未报销'
      return res.status(409).json({ success: false, error: `该票号已存在（票据 ${hit.num}${st}），同一票据不可重复上传` })
    }
  }
  const hitContent = db.prepare('SELECT num, date, total_price FROM receipts WHERE fp_content_ocr = ? OR fp_content_cur = ?').get(fpContent, fpContent)
  if (hitContent) {
    return res.status(409).json({ success: false, error: `已存在内容完全相同的票据 ${hitContent.num}（${hitContent.date || '—'} / 金额 ${hitContent.total_price}），禁止重复上传；如确为两笔不同消费请联系管理员` })
  }
  if (fileHash) {
    const hitFile = db.prepare('SELECT num FROM receipts WHERE file_sha256 = ?').get(fileHash)
    if (hitFile) return res.status(409).json({ success: false, error: `该图片已上传过（票据 ${hitFile.num}），同一票据不可重复上传；如需修改请在原票据上编辑` })
  }

  // 高度重复分级（弱指纹命中=四要素同：国家/类型/日期/商户/总额）：逐候选算明细相似度定档
  // 双快照取max：新票明细 vs 候选当前值 / vs 候选OCR初值——用户改过明细的票靠初值快照仍能抓住
  // ≥0.8 同一张物理票据 → 409硬拦（force不可越过）；<0.8或无法判定 → 软警告，force后留痕供财务提示
  let dupInfo = null
  const weakHits = db.prepare('SELECT id, num, date, total_price FROM receipts WHERE fp_weak = ?').all(fpWeak)
  const getFpItems = db.prepare('SELECT name, quantity, amount, ocr_name, ocr_quantity, ocr_amount FROM receipt_items WHERE receipt_id = ?')
  let best = null
  for (const w of weakHits) {
    const rows = getFpItems.all(w.id)
    const sim = Math.max(
      itemsSimilarity(itemRows, rows.map((r) => ({ name: r.name, quantity: r.quantity, amount: r.amount }))) ?? 0,
      itemsSimilarity(itemRows, rows.map((r) => ({ name: r.ocr_name, quantity: r.ocr_quantity, amount: r.ocr_amount }))) ?? 0,
    )
    if (!best || sim > best.sim) best = { num: w.num, date: w.date, total: w.total_price, sim }
  }
  if (best && best.sim >= 0.8) {
    return res.status(409).json({
      success: false,
      error: `票面关键信息一致且明细高度相同（相似度${Math.round(best.sim * 100)}%），与票据 ${best.num} 判定为同一张票据，禁止重复上传；如确为两笔不同消费请联系管理员`,
    })
  }
  if (best && !force) {
    return res.json({
      success: true,
      data: { dup: { matchedNum: best.num, date: best.date, total: best.total, reason: 'weak_content' } },
    })
  }
  if (best && force) {
    dupInfo = { matchedNum: best.num, matchedDate: best.date, matchedTotal: best.total, reason: 'weak_content', confirmedAt: Date.now() }
  }

  // 疑似重复警示文案并入warnings（票据详情展示）；无警示且无识别警告时保持null入库
  const warnList = Array.isArray(warnings) ? warnings : []
  const dupWarnText = dupInfo ? [`疑似重复报销：与票据 ${dupInfo.matchedNum}（${dupInfo.matchedDate || '—'} / 金额 ${dupInfo.matchedTotal}）高度相似，员工已确认报销`] : []
  const allWarnings = [...warnList, ...dupWarnText]
  const warningsJson = allWarnings.length ? JSON.stringify(allWarnings) : null

  const insert = db.prepare(`
    INSERT INTO receipts (id, num, country, expense_type, date, description, unit_price, total_price, status, used_in, image_url, currency, ocr_confidence,
      merchant_name, invoice_no, confidence_level, review_status, warnings, created_at,
      fp_no_ocr, fp_no_cur, fp_content_ocr, fp_content_cur, fp_weak, file_sha256, dup_info, external_receipt_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const insertItem = db.prepare(`
    INSERT INTO receipt_items (id, receipt_id, line_no, name, quantity, unit, unit_price, amount,
      ocr_name, ocr_quantity, ocr_unit, ocr_unit_price, ocr_amount, confidence, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  // 唯一索引兜底 + 重试，避免并发重号；表头+明细同一事务
  for (let attempt = 0; attempt < 3; attempt++) {
    const num = nextNum('RC', 'receipts')
    try {
      const id = randomUUID()
      const now = Date.now()
      db.transaction(() => {
        insert.run(
          id, num, country, type, date, String(desc).trim(),
          num0(unitPrice), t, imageUrl || null, str0(currency), num0(confidenceScore),
          str0(merchantName), str0(invoiceNo), str0(confidenceLevel), str0(reviewStatus),
          warningsJson, now,
          fpNo, fpNo, fpContent, fpContent, fpWeak, fileHash,
          dupInfo == null ? null : JSON.stringify(dupInfo),
          str0(externalReceiptId), // 云端 /invoice/receipt 票据关联（前端先直连云端再双写本地）
        )
        for (const it of itemRows) {
          insertItem.run(randomUUID(), id, it.lineNo,
            it.name, it.quantity, it.unit, it.unitPrice, it.amount,
            it.name, it.quantity, it.unit, it.unitPrice, it.amount, it.confidence, now)
        }
        // 疑似重复强制入库留痕（财务审计：谁在何时知悉警告后确认）
        if (dupInfo) recordChange(id, null, 'dup_warning_ack', null, JSON.stringify(dupInfo), operator)
      })()
      const row = db.prepare('SELECT * FROM receipts WHERE id = ?').get(id)
      return res.json({ success: true, data: mapReceipt(row) })
    } catch (e) {
      if (!String(e.message || '').includes('UNIQUE')) {
        console.error('[receipts] 入库失败:', e)
        return res.status(500).json({ success: false, error: '票据入库失败' })
      }
    }
  }
  res.status(500).json({ success: false, error: '编号生成冲突，请重试' })
})

// 锁定校验：已使用（清单已导出）票据禁改，须先解散清单解锁
function rejectLocked(res, r) {
  if (r.status === 'used') {
    res.status(409).json({ success: false, error: `票据已随清单 ${r.used_in || ''} 导出锁定，不可修改；如需修改请先解散该清单` })
    return true
  }
  return false
}

// 编辑表头（date/description/total）：逐字段比对留痕
router.patch('/:id', (req, res) => {
  const r = db.prepare('SELECT * FROM receipts WHERE id = ?').get(req.params.id)
  if (!r) return res.status(404).json({ success: false, error: '票据不存在' })
  if (rejectLocked(res, r)) return

  const { date, desc, total, operator } = req.body || {}
  const updates = []
  if (date != null && date !== r.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ success: false, error: '日期格式无效' })
    updates.push(['date', r.date, date])
  }
  if (desc != null && String(desc).trim() !== r.description) {
    updates.push(['description', r.description, String(desc).trim()])
  }
  const t = total == null ? null : Number(total)
  if (t != null && t > 0 && t !== r.total_price) {
    updates.push(['total_price', r.total_price, t])
  }
  if (!updates.length) return res.json({ success: true, data: mapReceipt(r) })

  db.transaction(() => {
    for (const [field, , newVal] of updates) {
      if (field === 'date') db.prepare('UPDATE receipts SET date = ? WHERE id = ?').run(newVal, r.id)
      if (field === 'description') db.prepare('UPDATE receipts SET description = ? WHERE id = ?').run(newVal, r.id)
      if (field === 'total_price') db.prepare('UPDATE receipts SET total_price = ? WHERE id = ?').run(newVal, r.id)
      recordChange(r.id, null, field, updates.find((u) => u[0] === field)[1], newVal, operator)
    }
    // date/total 变化 → 当前值指纹重算（识别初值 *_ocr 不动）
    refreshCurFingerprints(r.id)
  })()
  res.json({ success: true, data: mapReceipt(db.prepare('SELECT * FROM receipts WHERE id = ?').get(r.id)) })
})

// 编辑明细行（name/quantity/unitPrice/amount）：逐字段比对留痕 + 总价按明细求和重算
router.patch('/:id/items/:itemId', (req, res) => {
  const r = db.prepare('SELECT * FROM receipts WHERE id = ?').get(req.params.id)
  if (!r) return res.status(404).json({ success: false, error: '票据不存在' })
  if (rejectLocked(res, r)) return
  const item = db.prepare('SELECT * FROM receipt_items WHERE id = ? AND receipt_id = ?').get(req.params.itemId, r.id)
  if (!item) return res.status(404).json({ success: false, error: '明细行不存在' })

  const { name, quantity, unit, unitPrice, amount, operator } = req.body || {}
  const updates = []
  const newName = name == null ? null : String(name).trim()
  if (newName != null && newName !== item.name) updates.push(['name', item.name, newName])
  const newQty = quantity === '' ? null : num0(quantity)
  if (quantity !== undefined && newQty !== item.quantity) updates.push(['quantity', item.quantity, newQty])
  const newUnit = unit === '' ? null : str0(unit)
  if (unit !== undefined && newUnit !== item.unit) updates.push(['unit', item.unit, newUnit])
  const newPrice = unitPrice === '' ? null : num0(unitPrice)
  if (unitPrice !== undefined && newPrice !== item.unit_price) updates.push(['unit_price', item.unit_price, newPrice])
  const newAmount = amount === '' ? null : num0(amount)
  if (amount !== undefined && newAmount !== item.amount) updates.push(['amount', item.amount, newAmount])
  if (!updates.length) return res.json({ success: true, data: mapReceipt(r) })

  db.transaction(() => {
    for (const [field, oldVal, newVal] of updates) {
      db.prepare(`UPDATE receipt_items SET ${field} = ?, updated_at = ? WHERE id = ?`).run(newVal, Date.now(), item.id)
      recordChange(r.id, item, field, oldVal, newVal, operator)
    }
    // 总价按明细求和重算（BR-107口径），变化同步留痕
    const sum = db.prepare('SELECT SUM(amount) AS s FROM receipt_items WHERE receipt_id = ?').get(r.id).s
    const newTotal = sum == null ? r.total_price : Math.round(sum * 100) / 100
    if (newTotal !== r.total_price) {
      db.prepare('UPDATE receipts SET total_price = ? WHERE id = ?').run(newTotal, r.id)
      recordChange(r.id, null, 'total_price', r.total_price, newTotal, operator)
    }
    // 明细/总价变化 → 当前值指纹重算（识别初值 *_ocr 不动）
    refreshCurFingerprints(r.id)
  })()
  res.json({ success: true, data: mapReceipt(db.prepare('SELECT * FROM receipts WHERE id = ?').get(r.id)) })
})

// 删除票据：仅未使用票据可删。防护：不存在404 / 已锁定409（需先解散清单）/ 被草稿或已导出清单引用409（需先移除）
// 已解散清单的历史引用行随票据级联清理（清单已不可导出，无财务影响，且无单票移除接口否则死锁）
// 删除顺序按外键依赖：清单引用行 → 留痕 → 明细行 → 票据；票据图片文件无引用后一并清理
router.delete('/:id', (req, res) => {
  const r = db.prepare('SELECT id, num, status, used_in, image_url FROM receipts WHERE id = ?').get(req.params.id)
  if (!r) return res.status(404).json({ success: false, error: '票据不存在' })
  if (r.status === 'used') {
    return res.status(409).json({ success: false, error: `票据已随清单 ${r.used_in || ''} 导出锁定，不能删除；如需删除请先解散清单` })
  }
  const refs = db.prepare(`
    SELECT l.num, l.status FROM expense_items ei
    JOIN expense_lists l ON l.id = ei.list_id
    WHERE ei.receipt_id = ?
  `).all(r.id)
  const blocking = refs.find((l) => l.status === 'draft' || l.status === 'printed')
  if (blocking) {
    const stLabel = { draft: '草稿', printed: '已导出' }[blocking.status] || blocking.status
    return res.status(409).json({ success: false, error: `票据已在清单 ${blocking.num}（${stLabel}）中，请先在清单中移除后再删除` })
  }
  db.transaction(() => {
    db.prepare('DELETE FROM expense_items WHERE receipt_id = ?').run(r.id)
    db.prepare('DELETE FROM receipt_changes WHERE receipt_id = ?').run(r.id)
    db.prepare('DELETE FROM receipt_items WHERE receipt_id = ?').run(r.id)
    db.prepare('DELETE FROM receipts WHERE id = ?').run(r.id)
  })()
  // 清理票据图片文件（非本服务uploads路径或文件缺失时忽略）
  try {
    const m = String(r.image_url || '').match(/^\/uploads\/(.+)$/)
    if (m) unlinkSync(join(UPLOAD_DIR, m[1]))
  } catch { /* 文件缺失忽略 */ }
  res.json({ success: true, data: null })
})

export default router
