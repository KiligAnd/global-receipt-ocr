import express from 'express'
import {
  FEE_TYPE_CODE, SEGMENT_LIMIT, MOCK_ENABLED, API_MODE, mockOcr,
  parseDataUrl, saveImage, loadImage, callOcr,
} from '../ocr-core.js'

const router = express.Router()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const segmentLimitError = (n) => ({ success: false, error: `分段文件超出上限：共${n}张，最多支持5张（同一张票据的分段）` })

// 识别 + 落图：多段图片按顺序保存到 uploads/，转发8080核心要素提取
// 契约：images[]（分段dataURL数组，顺序=拼接顺序top→bottom）/ imageUrls[]（重识别复用已落盘分段）
// 兼容：image / imageUrl 单图（包装为单元素数组）
// （单次识别入口；批量/管线化识别走 /api/receipts/stage + /:id/recognize）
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

    // 2. 真实识别（带登录态；401直接透传要求重登录；其余失败在mock模式下才降级）
    // 新接口只需一个文件、不传国家与费用类型；老接口仍要求国家与费用类型
    let ocr = null
    let extractError = null
    const canCall = API_MODE === 'voucher' ? files.length === 1 : !!(country && FEE_TYPE_CODE[type])
    if (canCall) {
      try {
        ocr = await callOcr(files, { type, country, currency, token: req.header('authorization') })
      } catch (e) {
        extractError = e
      }
    }
    if (!ocr) {
      if (extractError && extractError.status === 401) {
        return res.status(401).json({ success: false, error: '登录已过期，请重新登录' })
      }
      if (!MOCK_ENABLED) {
        return res.status(502).json({
          success: false,
          error: extractError ? extractError.message : '识别失败，请稍后重试',
        })
      }
      await sleep(2400)
      ocr = mockOcr(country, type)
    }
    // imageUrl=首段（列表/详情展示兼容），imageUrls=全部分段（重识别复用）
    res.json({ success: true, data: { ocr, imageUrl: urls[0], imageUrls: urls } })
  } catch (e) {
    console.error('[ocr] 识别异常:', e)
    res.status(500).json({ success: false, error: e.message || '识别失败' })
  }
})

export default router
