import express from 'express'
import { randomUUID } from 'node:crypto'
import { db, nextNum } from '../db.js'
import { exportListBuffer } from '../excel.js'

const router = express.Router()

// 国家元信息：导出Excel抬头用中文名+币种兜底（与前端countries.js口径一致）
const COUNTRY_META = {
  CN: { name: '中国', currency: 'CNY' }, PH: { name: '菲律宾', currency: 'PHP' },
  TR: { name: '土耳其', currency: 'TRY' }, ID: { name: '印度尼西亚', currency: 'IDR' },
  JP: { name: '日本', currency: 'JPY' }, US: { name: '美国', currency: 'USD' },
  DE: { name: '德国', currency: 'EUR' }, GB: { name: '英国', currency: 'GBP' },
  FR: { name: '法国', currency: 'EUR' },
}

const mapItem = (i) => ({
  receiptId: i.receipt_id,
  num: i.receipt_num,
  invoiceNo: i.invoice_no || null,
  date: i.date,
  desc: i.description,
  totalPrice: i.total_price,
  rate: i.exchange_rate,
  rmb: i.rmb_amount,
  remark: i.remark || '',
  unitPrice: i.unit_price,
})

const mapList = (l, items) => ({
  id: l.id,
  num: l.num,
  title: l.title,
  country: l.country,
  status: l.status,
  createdAt: l.created_at,
  printedAt: l.printed_at,
  currency: l.currency,
  userName: l.user_name,
  items: items.map(mapItem),
})

// 费用类型key → 中文（receipts.expense_type存前端key）
const TYPE_LABEL = {
  lodging: '住宿费', meal: '餐饮费', transport: '交通费', material: '材料费',
  communication: '通讯费', living: '生活费', other: '其它',
}

// 疑似重复命中详情安全解析
const parseDup = (s) => {
  if (!s) return null
  try { return JSON.parse(s) } catch { return null }
}

// 清单聚合 → excel.js导出契约
// lines：行级明细（从receipt_items表读取，每张发票的物品行全部列出，无明细回退票据行）
// receipts：票据级汇总（供汇总Sheet按费用类型聚合，金额用锁定口径）
function toExcelPayload(l) {
  const meta = COUNTRY_META[l.country] || {}
  const getReceipt = db.prepare('SELECT * FROM receipts WHERE id = ?')
  const getItems = db.prepare('SELECT * FROM receipt_items WHERE receipt_id = ? ORDER BY line_no')
  const lines = []
  const receipts = []
  for (const it of l.items) {
    const r = getReceipt.get(it.receiptId)
    // 疑似重复财务提示：force入库票据 → 该票全部明细行remark前置警示文案（明细Sheet备注列可见）
    // 无dup票据remark原样，导出内容逐字节不变
    const dup = parseDup(r?.dup_info)
    const remark = dup ? `⚠疑似重复报销(与${dup.matchedNum}高度相似,员工已确认) ${it.remark || ''}` : (it.remark || '')
    receipts.push({
      num: it.num, invoiceNo: r?.invoice_no || null,
      date: it.date, typeLabel: TYPE_LABEL[r?.expense_type] || '其它',
      total: it.totalPrice, rate: it.rate, rmb: it.rmb, remark: it.remark,
    })
    const itemRows = r ? getItems.all(r.id) : []
    if (itemRows.length) {
      for (const d of itemRows) {
        lines.push({
          num: it.num,
          invoiceNo: r?.invoice_no ?? it.invoiceNo ?? null, // 当前值优先（草稿期票号可修正），快照兜底
          date: it.date,
          name: String(d.name || '').trim() || '未命名明细',
          quantity: d.quantity ?? null,
          unit: d.unit || null,
          unitPrice: d.unit_price ?? null,
          amount: d.amount == null ? null : Number(d.amount),
          rate: it.rate,
          rmb: d.amount == null ? null : Math.round(d.amount * it.rate * 100) / 100,
          remark,
        })
      }
    } else {
      // 无行级明细（交通票计量为null/手动录入/旧数据）：回退票据级行
      lines.push({
        num: it.num,
        invoiceNo: r?.invoice_no ?? it.invoiceNo ?? null,
        date: it.date, name: it.desc,
        quantity: null, unit: null, unitPrice: it.unitPrice ?? null,
        amount: it.totalPrice, rate: it.rate, rmb: it.rmb, remark,
      })
    }
  }
  return {
    num: l.num,
    title: l.title,
    userName: l.userName || '张明',
    country: meta.name || l.country,
    currency: l.currency || meta.currency || '',
    status: l.status,
    printedAt: l.printedAt,
    lines,
    receipts,
  }
}

// xlsx文件响应
async function sendXlsx(res, list) {
  const buf = await exportListBuffer(toExcelPayload(list))
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${list.num}.xlsx"`)
  res.send(Buffer.from(buf))
}

function withItems(listId) {
  const l = db.prepare('SELECT * FROM expense_lists WHERE id = ?').get(listId)
  if (!l) return null
  const items = db.prepare('SELECT * FROM expense_items WHERE list_id = ? ORDER BY rowid').all(listId)
  return mapList(l, items)
}

// 清单列表（含明细）
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM expense_lists ORDER BY created_at DESC').all()
  res.json({ success: true, data: rows.map((l) => withItems(l.id)).filter(Boolean) })
})

// 清单详情
router.get('/:id', (req, res) => {
  const list = withItems(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  res.json({ success: true, data: list })
})

// 创建清单（服务端生成编号 BR-208；明细从票据表快照含单价，校验票据可入单 BR-202）
router.post('/', (req, res) => {
  const { title, country, items, userName } = req.body || {}
  if (!String(title || '').trim()) return res.status(400).json({ success: false, error: '清单标题不能为空' })
  if (!country) return res.status(400).json({ success: false, error: '缺少出差国家' })
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ success: false, error: '清单明细为空' })
  // 币种由国家映射（BR-101 币种不可编辑）；用户名缺省演示账号
  const currency = (COUNTRY_META[country] || {}).currency || null
  const owner = String(userName || '').trim() || '张明'

  const getReceipt = db.prepare('SELECT * FROM receipts WHERE id = ?')
  const snapshots = []
  for (const it of items) {
    const r = getReceipt.get(it.receiptId)
    if (!r) return res.status(409).json({ success: false, error: `票据不存在：${it.receiptId}` })
    if (r.status !== 'confirmed') {
      return res.status(409).json({ success: false, error: `票据 ${r.num} 已被使用（${r.used_in || ''}），不可重复入单` })
    }
    const rate = Number(it.rate)
    if (!Number.isFinite(rate) || rate <= 0) return res.status(400).json({ success: false, error: `票据 ${r.num} 汇率无效` })
    snapshots.push({
      receiptId: r.id,
      date: r.date,
      desc: r.description,
      unitPrice: r.unit_price,
      total: r.total_price,
      num: r.num,
      invoiceNo: r.invoice_no || null, // 发票编号快照（导出时以票据当前值优先）
      rate,
      // 服务端重算人民币金额，保证口径一致（BR-207）
      rmb: Math.round(r.total_price * rate * 100) / 100,
      remark: String(it.remark || ''),
    })
  }

  const insList = db.prepare(`
    INSERT INTO expense_lists (id, num, title, country, status, created_at, printed_at, currency, user_name)
    VALUES (?, ?, ?, ?, 'draft', ?, NULL, ?, ?)
  `)
  const insItem = db.prepare(`
    INSERT INTO expense_items (id, list_id, receipt_id, date, description, unit_price, total_price, receipt_num, invoice_no, exchange_rate, rmb_amount, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  for (let attempt = 0; attempt < 3; attempt++) {
    const num = nextNum('EL', 'expense_lists')
    try {
      const listId = randomUUID()
      db.transaction(() => {
        insList.run(listId, num, String(title).trim(), country, Date.now(), currency, owner)
        snapshots.forEach((s, i) => {
          insItem.run(`${listId}-I${i + 1}`, listId, s.receiptId, s.date, s.desc, s.unitPrice, s.total, s.num, s.invoiceNo, s.rate, s.rmb, s.remark)
        })
      })()
      return res.json({ success: true, data: withItems(listId) })
    } catch (e) {
      if (!String(e.message || '').includes('UNIQUE')) {
        console.error('[lists] 创建失败:', e)
        return res.status(500).json({ success: false, error: '清单创建失败' })
      }
    }
  }
  res.status(500).json({ success: false, error: '编号生成冲突，请重试' })
})

// 确认导出：事务级联锁定全部票据（BR-303/BR-304/BR-401）+ 直接返回Excel文件
// 草稿清单首次导出即锁定；锁定后若文件传输失败可经GET重复导出
router.post('/:id/export', async (req, res) => {
  try {
    const list = db.prepare('SELECT * FROM expense_lists WHERE id = ?').get(req.params.id)
    if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
    if (list.status !== 'draft') return res.status(409).json({ success: false, error: '清单已导出锁定，请使用重复导出' })

    const itemRows = db.prepare('SELECT receipt_id FROM expense_items WHERE list_id = ?').all(list.id)
    const ids = itemRows.map((r) => r.receipt_id)

    // 事务前置校验：所有票据必须仍是已确认状态
    const placeholders = ids.map(() => '?').join(',')
    const bad = db.prepare(`SELECT num, used_in FROM receipts WHERE id IN (${placeholders}) AND status != 'confirmed'`).all(...ids)
    if (bad.length) {
      return res.status(409).json({ success: false, error: `票据 ${bad.map((b) => b.num).join('、')} 已被其他清单使用，请刷新后重试` })
    }

    // ===== 卡点③导出终审 =====
    // 清单内自查：同票号/同强内容指纹 = 同一张物理票据 → 拒绝导出（Set去重防同票ocr/cur双值自我误报）
    const fpRows = db.prepare(`SELECT num, fp_no_ocr, fp_no_cur, fp_content_ocr, fp_content_cur FROM receipts WHERE id IN (${placeholders})`).all(...ids)
    const seenNo = new Map()
    const seenContent = new Map()
    for (const f of fpRows) {
      for (const v of [...new Set([f.fp_no_ocr, f.fp_no_cur])].filter(Boolean)) {
        if (seenNo.has(v)) return res.status(409).json({ success: false, error: `清单内票据 ${seenNo.get(v)} 与 ${f.num} 票号相同，请先移除重复票据` })
        seenNo.set(v, f.num)
      }
      for (const v of [...new Set([f.fp_content_ocr, f.fp_content_cur])].filter(Boolean)) {
        if (seenContent.has(v)) return res.status(409).json({ success: false, error: `清单内票据 ${seenContent.get(v)} 与 ${f.num} 内容完全相同，疑似重复报销，请先核查` })
        seenContent.set(v, f.num)
      }
    }
    // 跨清单终审：票号与已锁定（已随清单导出）票据比对 → 拒绝重复报销
    const nos = [...new Set(fpRows.flatMap((f) => [f.fp_no_ocr, f.fp_no_cur]).filter(Boolean))]
    if (nos.length) {
      const nosPh = nos.map(() => '?').join(',')
      const cross = db.prepare(`
        SELECT num, used_in FROM receipts
        WHERE status = 'used' AND id NOT IN (${placeholders})
          AND (fp_no_ocr IN (${nosPh}) OR fp_no_cur IN (${nosPh}))
        LIMIT 1
      `).get(...ids, ...nos, ...nos)
      if (cross) return res.status(409).json({ success: false, error: `票号与已导出清单 ${cross.used_in || ''} 中的票据 ${cross.num} 相同，禁止重复报销` })
    }

    db.transaction(() => {
      db.prepare(`UPDATE expense_lists SET status = 'printed', printed_at = ? WHERE id = ?`).run(Date.now(), list.id)
      db.prepare(`UPDATE receipts SET status = 'used', used_in = ? WHERE id IN (${placeholders})`).run(list.num, ...ids)
    })()

    await sendXlsx(res, withItems(list.id))
  } catch (e) {
    console.error('[lists] 导出失败:', e)
    if (!res.headersSent) res.status(500).json({ success: false, error: '清单导出失败' })
  }
})

// 重复导出：草稿/已锁定可下载（草稿带草稿标注；已锁定口径固定用首次导出时间）；已解散不可导出
router.get('/:id/export', async (req, res) => {
  try {
    const list = withItems(req.params.id)
    if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
    if (list.status === 'dissolved') return res.status(409).json({ success: false, error: '清单已解散，不可导出' })
    await sendXlsx(res, list)
  } catch (e) {
    console.error('[lists] 重复导出失败:', e)
    if (!res.headersSent) res.status(500).json({ success: false, error: '清单导出失败' })
  }
})

// 解散清单：票据解锁回confirmed可再修改，解锁动作逐票留痕
// 草稿/已锁定均可解散；解散后清单不可导出不可复活，需重新组单
router.post('/:id/dissolve', (req, res) => {
  const list = db.prepare('SELECT * FROM expense_lists WHERE id = ?').get(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  if (list.status === 'dissolved') return res.status(409).json({ success: false, error: '清单已解散' })

  const itemRows = db.prepare('SELECT receipt_id FROM expense_items WHERE list_id = ?').all(list.id)
  const ids = itemRows.map((r) => r.receipt_id).filter(Boolean)
  const operator = String(req.body?.operator || '').trim() || '张明'
  const placeholders = ids.map(() => '?').join(',')

  db.transaction(() => {
    db.prepare(`UPDATE expense_lists SET status = 'dissolved' WHERE id = ?`).run(list.id)
    // 仅解锁实际被锁定的票据（草稿清单票据本就未锁定），避免产生虚假留痕
    const usedIds = ids.length
      ? db.prepare(`SELECT id FROM receipts WHERE id IN (${placeholders}) AND status = 'used'`).all(...ids).map((r) => r.id)
      : []
    if (usedIds.length) {
      const ph = usedIds.map(() => '?').join(',')
      db.prepare(`UPDATE receipts SET status = 'confirmed', used_in = NULL WHERE id IN (${ph})`).run(...usedIds)
      // 解锁留痕：表头级status变更，逐票记录，new_value注明解锁来源
      const log = db.prepare(`
        INSERT INTO receipt_changes (id, receipt_id, item_id, line_no, scope, field_name, old_value, new_value, operator, created_at)
        VALUES (?, ?, NULL, NULL, 'header', 'status', 'used', ?, ?, ?)
      `)
      for (const rid of usedIds) {
        log.run(randomUUID(), rid, `confirmed（解散清单${list.num}解锁）`, operator, Date.now())
      }
    }
  })()

  res.json({ success: true, data: withItems(list.id) })
})

export default router
