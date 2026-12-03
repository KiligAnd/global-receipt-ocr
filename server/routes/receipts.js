import express from 'express'
import { randomUUID } from 'node:crypto'
import { db, nextNum } from '../db.js'

const router = express.Router()

// JSON列安全解析
const parseJson = (s) => {
  if (s == null) return null
  try { return JSON.parse(s) } catch { return null }
}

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
  confidence: r.ocr_confidence, // 0-100（confidence_level 三档映射）
  createdAt: r.created_at,
  // 识别扩展字段（v2核心要素：商户名/明细/分档/警告）
  merchantName: r.merchant_name,
  details: parseJson(r.details),
  confidenceLevel: r.confidence_level,
  reviewStatus: r.review_status,
  warnings: parseJson(r.warnings),
})

// 票据列表
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM receipts ORDER BY created_at DESC').all()
  res.json({ success: true, data: rows.map(mapReceipt) })
})

// 票据确认入库（M3人工确认，服务端生成编号 BR-108；扩展字段由识别结果透传）
router.post('/', (req, res) => {
  const {
    country, type, date, desc, unitPrice, total, imageUrl,
    confidenceScore, merchantName, details, confidenceLevel, reviewStatus, warnings,
  } = req.body || {}
  if (!country || !type) return res.status(400).json({ success: false, error: '缺少国家或费用类型' })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ success: false, error: '日期格式无效' })
  if (!String(desc || '').trim()) return res.status(400).json({ success: false, error: '消费明细不能为空' })
  const t = Number(total)
  if (!Number.isFinite(t) || t <= 0) return res.status(400).json({ success: false, error: '总价必须大于0' })

  // 数值/JSON字段规整（null=未识别或不存在，保持null入库，禁止默认填0）
  const num0 = (v) => {
    if (v == null || v === '') return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  const str0 = (v) => (v == null || v === '' ? null : String(v))
  const json0 = (v) => {
    if (v == null) return null
    if (typeof v === 'string') return v
    try { return JSON.stringify(v) } catch { return null }
  }

  const insert = db.prepare(`
    INSERT INTO receipts (id, num, country, expense_type, date, description, unit_price, total_price, status, used_in, image_url, ocr_confidence,
      merchant_name, details, confidence_level, review_status, warnings, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', NULL, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  // 唯一索引兜底 + 重试，避免并发重号
  for (let attempt = 0; attempt < 3; attempt++) {
    const num = nextNum('RC', 'receipts')
    try {
      const id = randomUUID()
      insert.run(
        id, num, country, type, date, String(desc).trim(),
        num0(unitPrice), t, imageUrl || null, num0(confidenceScore),
        str0(merchantName), json0(details), str0(confidenceLevel), str0(reviewStatus),
        json0(warnings),
        Date.now(),
      )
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

export default router
