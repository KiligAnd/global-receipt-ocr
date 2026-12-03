import express from 'express'
import { randomUUID } from 'node:crypto'
import { db, nextNum } from '../db.js'

const router = express.Router()

const mapItem = (i) => ({
  receiptId: i.receipt_id,
  num: i.receipt_num,
  date: i.date,
  desc: i.description,
  totalPrice: i.total_price,
  rate: i.exchange_rate,
  rmb: i.rmb_amount,
  remark: i.remark || '',
})

const mapList = (l, items) => ({
  id: l.id,
  num: l.num,
  title: l.title,
  country: l.country,
  status: l.status,
  createdAt: l.created_at,
  printedAt: l.printed_at,
  items: items.map(mapItem),
})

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

// 创建清单（服务端生成编号 BR-208；明细从票据表快照，校验票据可入单 BR-202）
router.post('/', (req, res) => {
  const { title, country, items } = req.body || {}
  if (!String(title || '').trim()) return res.status(400).json({ success: false, error: '清单标题不能为空' })
  if (!country) return res.status(400).json({ success: false, error: '缺少出差国家' })
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ success: false, error: '清单明细为空' })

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
      total: r.total_price,
      num: r.num,
      rate,
      // 服务端重算人民币金额，保证口径一致（BR-207）
      rmb: Math.round(r.total_price * rate * 100) / 100,
      remark: String(it.remark || ''),
    })
  }

  const insList = db.prepare(`
    INSERT INTO expense_lists (id, num, title, country, status, created_at, printed_at)
    VALUES (?, ?, ?, ?, 'draft', ?, NULL)
  `)
  const insItem = db.prepare(`
    INSERT INTO expense_items (id, list_id, receipt_id, date, description, total_price, receipt_num, exchange_rate, rmb_amount, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  for (let attempt = 0; attempt < 3; attempt++) {
    const num = nextNum('EL', 'expense_lists')
    try {
      const listId = randomUUID()
      db.transaction(() => {
        insList.run(listId, num, String(title).trim(), country, Date.now())
        snapshots.forEach((s, i) => {
          insItem.run(`${listId}-I${i + 1}`, listId, s.receiptId, s.date, s.desc, s.total, s.num, s.rate, s.rmb, s.remark)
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

// 打印清单：事务级联锁定全部票据（BR-303/BR-304/BR-401）
router.post('/:id/print', (req, res) => {
  const list = db.prepare('SELECT * FROM expense_lists WHERE id = ?').get(req.params.id)
  if (!list) return res.status(404).json({ success: false, error: '清单不存在' })
  if (list.status !== 'draft') return res.status(409).json({ success: false, error: '清单已打印，不可重复操作' })

  const itemRows = db.prepare('SELECT receipt_id FROM expense_items WHERE list_id = ?').all(list.id)
  const ids = itemRows.map((r) => r.receipt_id)

  // 事务前置校验：所有票据必须仍是已确认状态
  const placeholders = ids.map(() => '?').join(',')
  const bad = db.prepare(`SELECT num, used_in FROM receipts WHERE id IN (${placeholders}) AND status != 'confirmed'`).all(...ids)
  if (bad.length) {
    return res.status(409).json({ success: false, error: `票据 ${bad.map((b) => b.num).join('、')} 已被其他清单使用，请刷新后重试` })
  }

  db.transaction(() => {
    db.prepare(`UPDATE expense_lists SET status = 'printed', printed_at = ? WHERE id = ?`).run(Date.now(), list.id)
    db.prepare(`UPDATE receipts SET status = 'used', used_in = ? WHERE id IN (${placeholders})`).run(list.num, ...ids)
  })()

  res.json({ success: true, data: withItems(list.id) })
})

export default router
