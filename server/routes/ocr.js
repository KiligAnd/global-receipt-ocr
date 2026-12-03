import express from 'express'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join, extname } from 'node:path'

const router = express.Router()

const UPLOAD_DIR = resolve(process.cwd(), 'uploads')
mkdirSync(UPLOAD_DIR, { recursive: true })

// 豆包发票核心信息提取服务 v2（直连，调用失败直接返回错误信息）
const EXTRACT_URL = process.env.OCR_EXTRACT_URL || 'http://localhost:8080/invoice/extract'
const EXTRACT_TIMEOUT = 60000

// 前端费用类型key → 8080接口枚举（LODGING/MEAL/TRANSPORT/MATERIAL 四选一）
// communication通讯费、living生活费为本地扩展类型：映射为MEAL走通用核心要素提取
// （实测话费/超市等杂费票据模型可正常识别，fee_type回传值在映射层忽略，前端展示自己的类型标签）
const FEE_TYPE_CODE = { lodging: 'LODGING', meal: 'MEAL', transport: 'TRANSPORT', material: 'MATERIAL', communication: 'MEAL', living: 'MEAL', other: 'OTHER' }

// confidence_level 三档 → 数值映射（供前端徽章与入库展示）
const LEVEL_SCORE = { high: 90, medium: 70, low: 40 }
// level → 审核路由（前端状态条沿用三态样式）
const LEVEL_STATUS = { high: 'PASS', medium: 'WARNING', low: 'MANUAL_REVIEW' }

// ===== 图片处理：dataURL解析 / 落盘 / 读盘 =====
function parseDataUrl(dataUrl) {
  const m = /^data:(image\/[a-z+]+);base64,(.+)$/i.exec(dataUrl || '')
  if (!m) throw new Error('图片格式无效')
  return { mime: m[1], buf: Buffer.from(m[2], 'base64') }
}

function saveImage(buf, mime) {
  const ext = mime === 'image/png' ? 'png' : 'jpg'
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  writeFileSync(join(UPLOAD_DIR, name), buf)
  return { url: `/uploads/${name}`, filename: name, mime, buf }
}

function loadImage(url) {
  const name = url.replace(/^\/uploads\//, '')
  const buf = readFileSync(join(UPLOAD_DIR, name))
  const mime = extname(name).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg'
  return { filename: name, mime, buf }
}

// ===== v2 响应 → 前端 ocr 结构映射 =====
function mapExtract(data) {
  const inv = (data.invoices && data.invoices[0]) || {}
  const details = (inv.items || []).map((d) => ({
    name: d.name,
    quantity: d.quantity ?? null,
    unit: d.unit || null,
    unitPrice: d.unit_price ?? null,
    amount: d.amount ?? null,
  }))
  // 消费明细摘要：多行取首行+"等N项"，单行取明细名，否则商户名
  const firstName = details[0]?.name
  const description = details.length > 1
    ? (firstName ? `${firstName} 等${details.length}项` : inv.merchant_name || '未识别到明细')
    : (firstName || inv.merchant_name || '未识别到明细')
  const level = data.confidence_level || null
  const score = LEVEL_SCORE[level] ?? null
  return {
    // 兼容字段（confirm表单/入库链路）
    date: inv.date || null,
    description,
    unitPrice: details.length === 1 ? details[0].unitPrice : null,
    total: Number.isFinite(Number(inv.total_amount)) ? Number(inv.total_amount) : null,
    currency: data.currency || null, // v2：顶层确定性推导（非模型识别）
    confidence: score == null ? null : score / 100,
    // 扩展字段（v2核心要素）
    merchantName: inv.merchant_name || null,
    invoiceNo: inv.invoice_no || null, // L1票号指纹来源（引擎识别不到为null）
    details,
    confidenceLevel: level,
    confidenceScore: score,
    reviewStatus: LEVEL_STATUS[level] || null, // level 推导审核路由
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  }
}

// ===== 真实识别：multipart/form-data 转发 8080（files同名part重复1-5次，顺序即拼接顺序） =====
async function callExtract(files, type, country, currency) {
  const fd = new FormData()
  for (const f of files) {
    fd.append('files', new Blob([f.buf], { type: f.mime }), f.filename)
  }
  fd.append('feeType', FEE_TYPE_CODE[type])
  fd.append('country', String(country).toUpperCase())
  if (currency) fd.append('currency', String(currency).toUpperCase()) // 可选，前端已知币种显式传更稳
  let res
  try {
    res = await fetch(EXTRACT_URL, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(EXTRACT_TIMEOUT),
    })
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new Error('识别服务响应超时，请稍后重试')
    throw new Error(`识别服务不可达(${EXTRACT_URL})，请确认识别服务已启动`)
  }
  const json = await res.json().catch(() => null)
  if (!json) throw new Error(`识别服务响应异常(HTTP ${res.status})`)
  if (json.code !== 200) throw new Error(json.msg || `识别服务错误(${json.code})`)
  const ocr = mapExtract(json.data)
  if (ocr.total == null) throw new Error('识别服务未返回总金额')
  return ocr
}

const SEGMENT_LIMIT = 5
const segmentLimitError = (n) => ({ success: false, error: `分段文件超出上限：共${n}张，最多支持5张（同一张票据的分段）` })

// 识别 + 落图：多段图片按顺序保存到 uploads/，转发8080核心要素提取，失败直接返回错误
// 契约：images[]（分段dataURL数组，顺序=拼接顺序top→bottom）/ imageUrls[]（重识别复用已落盘分段）
// 兼容：image / imageUrl 单图（包装为单元素数组）
router.post('/recognize', async (req, res) => {
  const { images, image, imageUrl, imageUrls, country, type, currency } = req.body || {}
  try {
    // 1. 落盘 / 读盘（保持顺序）
    let files = []
    let urls = []
    if (Array.isArray(images) && images.length) {
      if (images.length > SEGMENT_LIMIT) return res.status(400).json(segmentLimitError(images.length))
      for (const img of images) {
        const { mime, buf } = parseDataUrl(img)
        const f = saveImage(buf, mime)
        files.push(f)
        urls.push(f.url)
      }
    } else if (Array.isArray(imageUrls) && imageUrls.length) {
      if (imageUrls.length > SEGMENT_LIMIT) return res.status(400).json(segmentLimitError(imageUrls.length))
      for (const u of imageUrls) {
        files.push(loadImage(u))
        urls.push(u)
      }
    } else if (imageUrl) {
      files.push(loadImage(imageUrl))
      urls.push(imageUrl)
    } else if (image) {
      const { mime, buf } = parseDataUrl(image)
      const f = saveImage(buf, mime)
      files.push(f)
      urls.push(f.url)
    } else {
      return res.status(400).json({ success: false, error: '缺少票据图片' })
    }

    // 2. 真实识别：参数校验 + 转发8080，失败直接返回对应错误信息
    if (!country || !FEE_TYPE_CODE[type]) {
      return res.status(400).json({ success: false, error: '缺少或非法的国家/费用类型参数' })
    }
    let ocr
    try {
      ocr = await callExtract(files, type, country, currency)
    } catch (e) {
      console.error('[ocr] 识别失败:', e.message)
      return res.status(502).json({ success: false, error: e.message || '识别服务调用失败' })
    }
    // imageUrl=首段（列表/详情展示兼容），imageUrls=全部分段（重识别复用）
    res.json({ success: true, data: { ocr, imageUrl: urls[0], imageUrls: urls } })
  } catch (e) {
    console.error('[ocr] 识别异常:', e)
    res.status(500).json({ success: false, error: e.message || '识别失败' })
  }
})

export default router
