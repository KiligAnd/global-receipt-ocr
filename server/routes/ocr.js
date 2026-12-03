import express from 'express'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join, extname } from 'node:path'

const router = express.Router()

const UPLOAD_DIR = resolve(process.cwd(), 'uploads')
mkdirSync(UPLOAD_DIR, { recursive: true })

// 豆包发票核心信息提取服务 v2（未启动/调用失败时自动降级模拟识别，保证演示不中断）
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

// ===== 模拟识别预设（8080不可用时兜底，结构对齐 v2 映射后的 ocr 格式） =====
// mkMock：补全默认字段，预设只写差异部分
function mkMock(m) {
  const level = m.level || 'high'
  return {
    date: m.dateIso,
    description: m.description,
    unitPrice: m.unitPrice ?? null,
    total: m.total,
    currency: m.currency || null,
    confidence: LEVEL_SCORE[level] / 100,
    merchantName: m.merchantName || null,
    details: m.items || [],
    confidenceLevel: level,
    confidenceScore: LEVEL_SCORE[level],
    reviewStatus: LEVEL_STATUS[level],
    warnings: m.warnings || [],
  }
}

const PRESETS = {
  // 菲律宾·材料费（对齐 v2 文档示例：2行明细）
  'PH+material': mkMock({
    dateIso: '2026-09-18', currency: 'PHP',
    merchantName: 'ABC HARDWARE SUPPLY',
    total: 1100,
    items: [
      { name: 'WH822-3H 80规格 焊接铰链（对装）', quantity: 10, unit: '对', unitPrice: 110, amount: 1100 },
      { name: '纸袋', quantity: 2, unit: '个', unitPrice: 0, amount: 0 },
    ],
    description: 'WH822-3H 80规格 焊接铰链（对装） 等2项',
    level: 'high',
  }),
  // 菲律宾·住宿
  'PH+lodging': mkMock({
    dateIso: '2026-09-18', currency: 'PHP',
    merchantName: '马尼拉香格里拉酒店',
    total: 6500,
    items: [{ name: '豪华大床房 2晚', quantity: 2, unit: '晚', unitPrice: 3250, amount: 6500 }],
    description: '马尼拉香格里拉酒店', unitPrice: 3250,
    level: 'high',
  }),
  // 菲律宾·餐饮（medium 档 + warnings 演示）
  'PH+meal': mkMock({
    dateIso: '2026-09-18', currency: 'PHP',
    merchantName: 'Jollibee 马尼拉门店',
    total: 380,
    items: [
      { name: 'Chickenjoy全家桶套餐', quantity: 2, unit: '份', unitPrice: 160, amount: 320 },
      { name: '可乐（大杯）', quantity: 2, unit: '杯', unitPrice: 30, amount: 60 },
    ],
    description: 'Jollibee Chickenjoy全家桶套餐 等2项',
    level: 'medium',
    warnings: ['票面折痕遮挡，部分明细行识别置信度较低', '明细求和与票面总价存在轻微差异'],
  }),
  // 菲律宾·交通
  'PH+transport': mkMock({
    dateIso: '2026-09-18', currency: 'PHP',
    merchantName: 'NAIA Airport Taxi',
    total: 850,
    items: [{ name: '机场出租车 马尼拉机场→市区酒店', quantity: 1, unit: '趟', unitPrice: 850, amount: 850 }],
    description: '马尼拉机场出租车', unitPrice: 850,
    level: 'medium',
  }),
  // 土耳其（伊斯坦布尔场景）
  'TR+lodging': mkMock({
    dateIso: '2026-09-18', currency: 'TRY',
    merchantName: 'Hilton Istanbul Bosphorus',
    total: 4500,
    items: [{ name: '博斯普鲁斯景大床房 1晚', quantity: 1, unit: '晚', unitPrice: 4500, amount: 4500 }],
    description: '伊斯坦布尔希尔顿酒店 住宿费', unitPrice: 4500,
    level: 'high',
  }),
  'TR+meal': mkMock({
    dateIso: '2026-09-18', currency: 'TRY',
    merchantName: 'Karaköy Lokantası',
    total: 850,
    items: [
      { name: '烤肉拼盘（Kebab Platter）', quantity: 2, unit: '份', unitPrice: 320, amount: 640 },
      { name: '土耳其红茶', quantity: 2, unit: '杯', unitPrice: 105, amount: 210 },
    ],
    description: 'Karaköy烤肉餐厅 烤肉拼盘 等2项',
    level: 'high',
  }),
  'TR+transport': mkMock({
    dateIso: '2026-09-18', currency: 'TRY',
    merchantName: 'Istanbul Airport Taxi',
    total: 1200,
    items: [{ name: '机场出租车 伊斯坦布尔机场→市区酒店', quantity: 1, unit: '趟', unitPrice: 1200, amount: 1200 }],
    description: '伊斯坦布尔机场出租车', unitPrice: 1200,
    level: 'medium',
  }),
  'TR+material': mkMock({
    dateIso: '2026-09-18', currency: 'TRY',
    merchantName: 'ISTANBUL HARDWARE MARKET',
    total: 5000,
    items: [
      { name: 'M12 内六角螺栓（盒装100支）', quantity: 2, unit: '盒', unitPrice: 1500, amount: 3000 },
      { name: '不锈钢合页 100mm', quantity: 20, unit: '个', unitPrice: 100, amount: 2000 },
    ],
    description: 'M12 内六角螺栓（盒装100支） 等2项',
    level: 'high',
  }),
  // 通讯费（本地类型，8080 feeType四选一不支持 → 自动降级模拟：当地运营商话费/流量充值场景）
  'TR+communication': mkMock({
    dateIso: '2026-09-18', currency: 'TRY',
    merchantName: 'Vodafone TR',
    total: 750,
    items: [{ name: '手机话费充值（含国际漫游流量包）', quantity: 1, unit: '次', unitPrice: 750, amount: 750 }],
    description: 'Vodafone土耳其 手机话费充值', unitPrice: 750,
    level: 'high',
  }),
  'PH+communication': mkMock({
    dateIso: '2026-09-18', currency: 'PHP',
    merchantName: 'Globe Telecom',
    total: 999,
    items: [{ name: '预付话费充值（GoSurf流量包）', quantity: 1, unit: '次', unitPrice: 999, amount: 999 }],
    description: 'Globe电信 话费流量充值', unitPrice: 999,
    level: 'high',
  }),
  'JP+communication': mkMock({
    dateIso: '2026-09-18', currency: 'JPY',
    merchantName: 'NTT docomo',
    total: 3300,
    items: [{ name: '国际漫游流量包（30天）', quantity: 1, unit: '次', unitPrice: 3300, amount: 3300 }],
    description: 'docomo 国际漫游流量包', unitPrice: 3300,
    level: 'high',
  }),
  'US+communication': mkMock({
    dateIso: '2026-09-18', currency: 'USD',
    merchantName: 'T-Mobile',
    total: 50,
    items: [{ name: '预付SIM卡充值（含国际通话）', quantity: 1, unit: '次', unitPrice: 50, amount: 50 }],
    description: 'T-Mobile 预付话费充值', unitPrice: 50,
    level: 'high',
  }),
  'DE+communication': mkMock({
    dateIso: '2026-09-18', currency: 'EUR',
    merchantName: 'Telekom Deutschland',
    total: 30,
    items: [{ name: '欧洲漫游流量包（15GB）', quantity: 1, unit: '次', unitPrice: 30, amount: 30 }],
    description: '德国电信 欧洲漫游流量包', unitPrice: 30,
    level: 'high',
  }),
  // 生活费（本地类型，8080映射为MEAL真实识别；此为8080不可用时降级预设：当地超市场景）
  'TR+living': mkMock({
    dateIso: '2026-09-18', currency: 'TRY',
    merchantName: 'Migros',
    total: 890,
    items: [
      { name: '食品日用品采购（一周）', quantity: 1, unit: '批', unitPrice: 890, amount: 890 },
    ],
    description: 'Migros超市 生活用品采购', unitPrice: 890,
    level: 'high',
  }),
  // 印度尼西亚（雅加达/巴厘岛场景）
  'ID+lodging': mkMock({
    dateIso: '2026-09-18', currency: 'IDR',
    merchantName: 'Pullman Jakarta Central Park',
    total: 1500000,
    items: [{ name: '高级大床房 2晚', quantity: 2, unit: '晚', unitPrice: 750000, amount: 1500000 }],
    description: '雅加达铂尔曼酒店 住宿费', unitPrice: 750000,
    level: 'high',
  }),
  'ID+meal': mkMock({
    dateIso: '2026-09-18', currency: 'IDR',
    merchantName: 'Nasi Goreng Wajo',
    total: 170000,
    items: [
      { name: '印尼炒饭套餐（Nasi Goreng Spesial）', quantity: 2, unit: '份', unitPrice: 75000, amount: 150000 },
      { name: '印尼红茶（Es Teh Manis）', quantity: 2, unit: '杯', unitPrice: 10000, amount: 20000 },
    ],
    description: 'Nasi Goreng Wajo 印尼炒饭套餐 等2项',
    level: 'high',
  }),
  'ID+transport': mkMock({
    dateIso: '2026-09-18', currency: 'IDR',
    merchantName: 'Blue Bird Taxi',
    total: 350000,
    items: [{ name: '机场出租车 雅加达机场→市区酒店', quantity: 1, unit: '趟', unitPrice: 350000, amount: 350000 }],
    description: 'Blue Bird 出租车 雅加达机场接送', unitPrice: 350000,
    level: 'medium',
  }),
  'ID+material': mkMock({
    dateIso: '2026-09-18', currency: 'IDR',
    merchantName: 'PASAR BARU HARDWARE JAKARTA',
    total: 2500000,
    items: [
      { name: 'M10 不锈钢螺栓（盒装100支）', quantity: 2, unit: '盒', unitPrice: 750000, amount: 1500000 },
      { name: '不锈钢合页 100mm', quantity: 20, unit: '个', unitPrice: 50000, amount: 1000000 },
    ],
    description: 'M10 不锈钢螺栓（盒装100支） 等2项',
    level: 'high',
  }),
  'ID+communication': mkMock({
    dateIso: '2026-09-18', currency: 'IDR',
    merchantName: 'Telkomsel',
    total: 150000,
    items: [{ name: '预付话费充值（含国际漫游流量包）', quantity: 1, unit: '次', unitPrice: 150000, amount: 150000 }],
    description: 'Telkomsel 印尼手机话费充值', unitPrice: 150000,
    level: 'high',
  }),
  'ID+living': mkMock({
    dateIso: '2026-09-18', currency: 'IDR',
    merchantName: 'Indomaret',
    total: 850000,
    items: [
      { name: '食品日用品采购（一周）', quantity: 1, unit: '批', unitPrice: 850000, amount: 850000 },
    ],
    description: 'Indomaret便利店 生活用品采购', unitPrice: 850000,
    level: 'high',
  }),
  // 中国（国内场景，CNY）
  'CN+lodging': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '全季酒店（北京中关村店）',
    total: 776,
    items: [{ name: '标准大床房 2晚', quantity: 2, unit: '晚', unitPrice: 388, amount: 776 }],
    description: '全季酒店 住宿费', unitPrice: 388,
    level: 'high',
  }),
  'CN+meal': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '西贝莜面村（中关村店）',
    total: 156,
    items: [
      { name: '牛大骨套餐', quantity: 2, unit: '份', unitPrice: 68, amount: 136 },
      { name: '沙棘汁（杯）', quantity: 2, unit: '杯', unitPrice: 10, amount: 20 },
    ],
    description: '西贝莜面村 牛大骨套餐 等2项',
    level: 'high',
  }),
  'CN+transport': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '滴滴出行',
    total: 86,
    items: [{ name: '快接机 首都机场→海淀区', quantity: 1, unit: '趟', unitPrice: 86, amount: 86 }],
    description: '滴滴出行 机场接送', unitPrice: 86,
    level: 'medium',
  }),
  'CN+material': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '京东五金建材专营店',
    total: 365,
    items: [
      { name: 'M10 不锈钢螺栓（盒装100支）', quantity: 1, unit: '盒', unitPrice: 185, amount: 185 },
      { name: '不锈钢合页 100mm', quantity: 6, unit: '个', unitPrice: 30, amount: 180 },
    ],
    description: 'M10 不锈钢螺栓（盒装100支） 等2项',
    level: 'high',
  }),
  'CN+communication': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '中国移动',
    total: 128,
    items: [{ name: '手机话费充值（畅享套餐）', quantity: 1, unit: '次', unitPrice: 128, amount: 128 }],
    description: '中国移动 话费充值', unitPrice: 128,
    level: 'high',
  }),
  'CN+living': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '永辉超市（中关村店）',
    total: 236,
    items: [
      { name: '食品日用品采购（一周）', quantity: 1, unit: '批', unitPrice: 236, amount: 236 },
    ],
    description: '永辉超市 生活用品采购', unitPrice: 236,
    level: 'high',
  }),
  // 其它费（feeType=OTHER：无法归类的小额杂费场景）
  'CN+other': mkMock({
    dateIso: '2026-09-18', currency: 'CNY',
    merchantName: '顺丰速运',
    total: 58,
    items: [{ name: '快递费（文件寄送）', quantity: 2, unit: '单', unitPrice: 29, amount: 58 }],
    description: '顺丰速运 文件快递费', unitPrice: 29,
    level: 'high',
  }),
  // 日本
  'JP+lodging': mkMock({
    dateIso: '2026-09-18', currency: 'JPY',
    merchantName: '東京新宿ワシントンホテル',
    total: 15000,
    items: [{ name: '标准双床房 1晚', quantity: 1, unit: '晚', unitPrice: 15000, amount: 15000 }],
    description: '东京新宿华盛顿酒店 住宿费', unitPrice: 15000,
    level: 'high',
  }),
  'JP+meal': mkMock({
    dateIso: '2026-09-18', currency: 'JPY',
    merchantName: '渋谷寿司三味',
    total: 4200,
    items: [{ name: '寿司套餐 晚餐', quantity: 2, unit: '份', unitPrice: 2100, amount: 4200 }],
    description: '涩谷寿司三味 晚餐', unitPrice: 2100,
    level: 'high',
  }),
  'JP+transport': mkMock({
    dateIso: '2026-09-18', currency: 'JPY',
    merchantName: 'JR東海',
    total: 13800,
    items: [{ name: 'JR新干线 东京→京都', quantity: 2, unit: '张', unitPrice: 6900, amount: 13800 }],
    description: 'JR新干线 东京→京都', unitPrice: 6900,
    level: 'high',
  }),
  // 德国
  'DE+lodging': mkMock({
    dateIso: '2026-09-18', currency: 'EUR',
    merchantName: 'Frankfurt Marriott Hotel',
    total: 120,
    items: [{ name: '高级大床房 1晚', quantity: 1, unit: '晚', unitPrice: 120, amount: 120 }],
    description: '法兰克福万豪酒店 住宿费', unitPrice: 120,
    level: 'high',
  }),
  'DE+meal': mkMock({
    dateIso: '2026-09-18', currency: 'EUR',
    merchantName: 'Hofbräuhaus München',
    total: 48,
    items: [{ name: '巴伐利亚猪肘套餐', quantity: 2, unit: '份', unitPrice: 24, amount: 48 }],
    description: '慕尼黑HB啤酒屋 餐饮', unitPrice: 24,
    level: 'high',
  }),
  'DE+transport': mkMock({
    dateIso: '2026-09-18', currency: 'EUR',
    merchantName: 'Deutsche Bahn',
    total: 89,
    items: [{ name: 'DB铁路 法兰克福→慕尼黑', quantity: 1, unit: '张', unitPrice: 89, amount: 89 }],
    description: 'DB铁路 法兰克福→慕尼黑', unitPrice: 89,
    level: 'high',
  }),
  // 美国
  'US+meal': mkMock({
    dateIso: '2026-09-18', currency: 'USD',
    merchantName: 'Shake Shack',
    total: 18,
    items: [{ name: 'Shack Burger 午餐', quantity: 2, unit: '份', unitPrice: 9, amount: 18 }],
    description: 'Shake Shack 午餐', unitPrice: 9,
    level: 'high',
  }),
  'US+transport': mkMock({
    dateIso: '2026-09-18', currency: 'USD',
    merchantName: 'NYC Yellow Cab',
    total: 62,
    items: [{ name: '纽约机场出租车 JFK→曼哈顿', quantity: 1, unit: '趟', unitPrice: 62, amount: 62 }],
    description: '纽约机场出租车', unitPrice: 62,
    level: 'medium',
  }),
}

// 兜底（GB/FR等未预设国家×类型）：low 档演示（关键字段null）
const FALLBACK = mkMock({
  dateIso: null, currency: null,
  merchantName: null,
  total: 25,
  items: [{ name: '境外消费小票', quantity: 1, unit: null, unitPrice: 25, amount: 25 }],
  description: '境外消费小票', unitPrice: 25,
  level: 'low',
  warnings: ['票面清晰度低，商户名/日期等关键字段未能识别'],
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
    details,
    confidenceLevel: level,
    confidenceScore: score,
    reviewStatus: LEVEL_STATUS[level] || null, // level 推导审核路由
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  }
}

// ===== 真实识别：multipart/form-data 转发 8080（files同名part重复1-5次，顺序即拼接顺序） =====
// token：透传浏览器带来的JWT（产品模式下识别接口需登录）
async function callExtract(files, type, country, currency, token) {
  const fd = new FormData()
  for (const f of files) {
    fd.append('files', new Blob([f.buf], { type: f.mime }), f.filename)
  }
  fd.append('feeType', FEE_TYPE_CODE[type])
  fd.append('country', String(country).toUpperCase())
  if (currency) fd.append('currency', String(currency).toUpperCase()) // 可选，前端已知币种显式传更稳
  const res = await fetch(EXTRACT_URL, {
    method: 'POST',
    body: fd,
    headers: token ? { Authorization: token.startsWith('Bearer') ? token : `Bearer ${token}` } : undefined,
    signal: AbortSignal.timeout(EXTRACT_TIMEOUT),
  })
  if (res.status === 401) {
    const err = new Error('登录已过期，请重新登录')
    err.status = 401
    throw err
  }
  const json = await res.json().catch(() => null)
  if (!json) throw new Error(`识别服务响应异常(HTTP ${res.status})`)
  if (json.code !== 200) throw new Error(json.msg || `识别服务错误(${json.code})`)
  const ocr = mapExtract(json.data)
  if (ocr.total == null) throw new Error('识别服务未返回总金额')
  return ocr
}

// mock降级仅演示模式开启（OCR_MOCK=1） 产品模式识别失败如实报错
const MOCK_ENABLED = process.env.OCR_MOCK === '1'

const SEGMENT_LIMIT = 5
const segmentLimitError = (n) => ({ success: false, error: `分段文件超出上限：共${n}张，最多支持5张（同一张票据的分段）` })

// 识别 + 落图：多段图片按顺序保存到 uploads/，8080识别失败自动降级模拟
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

    // 2. 真实识别（带登录态；401直接透传要求重登录；其余失败在mock模式下才降级）
    let ocr = null
    let extractError = null
    if (country && FEE_TYPE_CODE[type]) {
      try {
        ocr = await callExtract(files, type, country, currency, req.header('authorization'))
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
      ocr = PRESETS[`${country}+${type}`] || FALLBACK
    }
    // imageUrl=首段（列表/详情展示兼容），imageUrls=全部分段（重识别复用）
    res.json({ success: true, data: { ocr, imageUrl: urls[0], imageUrls: urls } })
  } catch (e) {
    console.error('[ocr] 识别异常:', e)
    res.status(500).json({ success: false, error: e.message || '识别失败' })
  }
})

export default router
