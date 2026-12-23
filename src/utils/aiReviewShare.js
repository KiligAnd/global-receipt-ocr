// AI 辅助审核分享：把单张票据整理成可独立打开的只读数据包
// 设计原因：
//   1) 分享页要能在未登录环境打开，所以不能依赖网关接口，数据必须随链接一起带走
//   2) 票据图片在网关上是私有的，匿名访问 401，必须转成 base64 内嵌
//   3) 链接用 hash 路由 + 压缩后的数据，避免新增发布服务；数据量大时会提示链接较长

import { gatewayUrl } from '@/services/gateway'
import { blobToDataUrl } from '@/utils/image'

// 单次分享最多带几张图，避免链接过长；超出部分在页面里提示
const MAX_IMAGES = 4

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100

function detailAmount(detail) {
  const amount = Number(detail?.amount)
  if (Number.isFinite(amount)) return amount
  return Number(detail?.netAmount || 0) + Number(detail?.taxAmount || 0)
}

function confidenceCheck(receipt) {
  const level = receipt.confidenceLevel
  const score = receipt.confidenceScore
  if (!level && score == null) {
    return { status: 'unknown', text: '后端未返回 OCR 置信度' }
  }
  const text = level === 'high' ? '高' : level === 'medium' ? '中' : level === 'low' ? '低' : '—'
  const scoreText = score != null ? `（${Math.round(score)} 分）` : ''
  if (level === 'high') return { status: 'pass', text: `识别清晰度：${text}${scoreText}` }
  if (level === 'medium') return { status: 'warn', text: `识别清晰度：${text}${scoreText}，建议核对关键字段` }
  if (level === 'low') return { status: 'fail', text: `识别清晰度：${text}${scoreText}，建议人工复核` }
  return { status: 'unknown', text: `识别清晰度：${text}${scoreText}` }
}

// 把票据、明细、历史整理成分享页需要的最小数据，避免把整包原始响应塞进链接
export function buildAiReviewPayload({ list, item, receipt, history = [], images = [], people = {}, expenseTypeLabel = '', bizTypeLabel = '', countryLabel = '' }) {
  const details = Array.isArray(receipt.details) && receipt.details.length
    ? receipt.details
    : (Array.isArray(receipt.items) ? receipt.items : [])
  const total = Number(receipt.total ?? receipt.totalAmount ?? item?.totalPrice ?? 0)
  const detailTotal = round2(details.reduce((sum, d) => sum + detailAmount(d), 0))
  const amountDiff = round2(total - detailTotal)
  const updates = history.filter((log) => log.actionType === 'UPDATE')
  const warnings = Array.isArray(receipt.warnings) ? receipt.warnings : []

  // ===== 字段级提示 =====
  const fieldHints = []
  const billDate = receipt.date || receipt.billDate || ''
  const rateDate = receipt.rateDate || ''
  if (rateDate && billDate && rateDate !== billDate) {
    const diffMs = Math.abs(new Date(rateDate).getTime() - new Date(billDate).getTime())
    const diffDays = Number.isFinite(diffMs) ? Math.round(diffMs / 86400000) : 0
    fieldHints.push({
      field: 'rate',
      level: diffDays > 7 ? 'warn' : 'info',
      text: `票据日期 ${billDate}，采用 ${rateDate} 的汇率`,
    })
  }
  if (details.length && Math.abs(amountDiff) > 0.01) {
    fieldHints.push({
      field: 'total',
      level: 'warn',
      text: `明细合计 ${detailTotal}，与票面总额相差 ${amountDiff}`,
    })
  }
  // 消费类型为“其他/其它”时，报销类型需要业务员确认
  if (/其他|其它/.test(String(expenseTypeLabel || ''))) {
    fieldHints.push({
      field: 'bizType',
      level: receipt.bizType ? 'info' : 'warn',
      text: receipt.bizType ? '消费类型为其他，报销类型由业务员确认' : '消费类型为其他，需人工选择报销类型',
    })
  }

  // ===== 字段修改留痕：把 history 的 fieldName 映射到页面的字段 key =====
  const FIELD_KEY_MAP = {
    BILL_DATE: 'date',
    MERCHANT: 'merchant',
    DESCRIPTION: 'description',
    TOTAL_AMOUNT: 'total',
    TAX_AMOUNT: 'taxAmount',
    EXPENSE_TYPE: 'expenseType',
    BIZ_TYPE: 'bizType',
    COUNTRY: 'country',
    CURRENCY: 'currency',
    RATE: 'rate',
    RATE_DATE: 'rateDate',
    PARTICIPANTS: 'participants',
    PARTICIPANT_COUNT: 'participantCount',
    PROJECT_NO: 'projectNo',
    REMARK: 'remark',
  }
  const fieldChanges = {}
  for (const log of updates) {
    if (!log.fieldName) continue
    const key = FIELD_KEY_MAP[log.fieldName] || String(log.fieldName).toLowerCase()
    fieldChanges[key] = {
      before: log.beforeValue,
      after: log.afterValue,
      logTs: log.logTs,
      actorName: log.actorName || people[log.actorId] || '',
    }
  }

  // ===== 字段级置信度：后端有 confidenceFields 时才展示 =====
  const fieldConfidence = {}
  if (receipt.confidenceFields && typeof receipt.confidenceFields === 'object') {
    for (const [key, value] of Object.entries(receipt.confidenceFields)) {
      const score = typeof value === 'number' ? value : value?.confidence
      if (typeof score === 'number') fieldConfidence[key] = Math.round(score)
    }
  }

  const checks = []

  if (details.length) {
    checks.push({
      key: 'amount',
      label: '金额一致',
      status: Math.abs(amountDiff) <= 0.01 ? 'pass' : 'warn',
      text: Math.abs(amountDiff) <= 0.01
        ? '票面总额与明细合计一致'
        : `票面总额 ${total}，明细合计 ${detailTotal}，差额 ${amountDiff}`,
    })
  } else {
    checks.push({ key: 'amount', label: '金额一致', status: 'unknown', text: '票据没有明细行，无法核对' })
  }

  if (receipt.duplicated === true) {
    checks.push({ key: 'duplicate', label: '重复报销', status: 'fail', text: '后端标记该票据可能重复' })
  } else if (receipt.duplicated === false) {
    checks.push({ key: 'duplicate', label: '重复报销', status: 'pass', text: '后端未标记重复' })
  } else {
    checks.push({ key: 'duplicate', label: '重复报销', status: 'unknown', text: '后端未返回重复标记' })
  }

  checks.push({ key: 'confidence', label: 'OCR 置信度', ...confidenceCheck(receipt) })

  const verifyStatus = String(receipt.verifyStatus || '').toUpperCase()
  if (!verifyStatus || verifyStatus === 'NONE' || verifyStatus === 'NA') {
    checks.push({
      key: 'verify',
      label: '后端校验',
      status: 'unknown',
      text: receipt.verifyMsg || '后端暂未返回校验结论',
    })
  } else {
    checks.push({
      key: 'verify',
      label: '后端校验',
      status: verifyStatus === 'PASS' ? 'pass' : 'warn',
      text: receipt.verifyMsg || `校验状态：${receipt.verifyStatus}`,
    })
  }

  checks.push({
    key: 'history',
    label: '字段修改',
    status: updates.length ? 'warn' : 'unknown',
    text: updates.length ? `存在 ${updates.length} 条字段修改记录` : '暂无字段修改记录',
  })

  // 明确告诉查看人哪些数据没有拿到，避免把“缺失”误读成“检查通过”
  const notes = []
  if (receipt.confidenceScore == null) notes.push('后端未返回 OCR 置信度分数')
  if (!receipt.confidenceFields) notes.push('后端未返回字段级置信度')
  if (!warnings.length) notes.push('后端未返回复核提示 warnings')
  if (!receipt.reviewStatus) notes.push('后端未返回复核结论 reviewStatus')
  if (!updates.length) notes.push('后端未记录核心字段修改，修改记录仅展示已有日志')

  return {
    version: 1,
    generatedAt: Date.now(),
    list: {
      id: list?.id || '',
      num: list?.num || '',
      title: list?.title || '',
      bizType: list?.bizType || '',
      country: list?.country || '',
    },
    receipt: {
      id: receipt.id || item?.receiptId || '',
      num: receipt.num || item?.num || '',
      status: receipt.receiptStatus || receipt.status || '',
      billDate: receipt.date || receipt.billDate || item?.date || '',
      merchant: receipt.merchant || receipt.merchantName || '',
      description: receipt.description || receipt.desc || item?.desc || '',
      country: receipt.country || '',
      countryLabel,
      currency: receipt.currency || item?.currency || '',
      expenseType: receipt.expenseTypeCode || receipt.expenseType || '',
      expenseTypeLabel,
      bizType: receipt.bizType || '',
      bizTypeLabel,
      invoiceNo: receipt.invoiceNo || '',
      invoiceCode: receipt.invoiceCode || '',
      projectNo: receipt.projectNo || '',
      participants: receipt.participants || '',
      participantCount: receipt.participantCount ?? null,
      unitPrice: receipt.unitPrice ?? null,
      quantity: receipt.quantity ?? null,
      total,
      taxAmount: receipt.taxAmount ?? null,
      rate: receipt.rate ?? item?.rate ?? null,
      rateDate: receipt.rateDate || '',
      amountCny: receipt.amountCny ?? item?.rmb ?? null,
      remark: receipt.remark || item?.remark || '',
      version: receipt.version ?? null,
      createdAt: receipt.createdAt || '',
      confidenceLevel: receipt.confidenceLevel || '',
      confidenceScore: receipt.confidenceScore ?? null,
      reviewStatus: receipt.reviewStatus || '',
      verifyStatus: receipt.verifyStatus || '',
      verifyMsg: receipt.verifyMsg || '',
      duplicated: receipt.duplicated ?? null,
      warnings,
    },
    details: details.map((d, index) => ({
      lineNo: d.lineNo ?? index + 1,
      name: d.name || '',
      nameZh: d.nameZh || '',
      lineType: d.lineType || '',
      quantity: d.quantity ?? null,
      unit: d.unit || '',
      unitPrice: d.unitPrice ?? null,
      netAmount: d.netAmount ?? null,
      taxAmount: d.taxAmount ?? null,
      amount: detailAmount(d),
      confidence: d.confidence ?? null,
      modified: d.modified === true,
    })),
    history,
    images,
    people,
    fieldHints,
    fieldChanges,
    fieldConfidence,
    imageCount: images.length,
    imageNote: images.length >= MAX_IMAGES ? `最多展示前 ${MAX_IMAGES} 张图片` : '',
    checks,
    notes,
  }
}

// 清单级分享：只带文字信息，不带 base64 图片，控制在 300KB 内
export function buildAiReviewListPayload({ list, items = [], labelOf, bizLabelOf, countryLabelOf }) {
  const receipts = items.map((item) => {
    const country = item.country || list?.country || ''
    return {
      receipt: {
        id: item.receiptId || item.id || '',
        num: item.num || item.receiptNum || '',
        status: item.status || item.receiptStatus || '',
        billDate: item.date || item.billDate || '',
        merchant: item.merchant || item.merchantName || '',
        description: item.desc || item.description || '',
        country,
        countryLabel: countryLabelOf ? countryLabelOf(country) : '',
        currency: item.currency || '',
        expenseType: item.expenseType || '',
        expenseTypeLabel: labelOf ? labelOf(item.expenseType || '') : (item.expenseTypeLabel || ''),
        bizType: list?.bizType || '',
        bizTypeLabel: bizLabelOf ? bizLabelOf(list?.bizType || '') : (list?.bizTypeLabel || ''),
        invoiceNo: item.invoiceNo || '',
        projectNo: item.projectNo || list?.projectNo || '',
        participants: item.participants || '',
        total: item.totalPrice ?? null,
        rate: item.rate ?? null,
        amountCny: item.rmb ?? null,
        remark: item.remark || '',
        confidenceLevel: item.confidenceLevel || '',
      },
      details: [],
      history: [],
      images: [],
      checks: [],
      fieldHints: [],
      fieldChanges: {},
      fieldConfidence: {},
      people: {},
    }
  })
  const totalCny = receipts.reduce((sum, item) => sum + Number(item.receipt.amountCny || 0), 0)
  return {
    version: 1,
    scope: 'LIST',
    generatedAt: Date.now(),
    list: {
      id: list?.id || '',
      num: list?.num || '',
      title: list?.title || '',
      country: list?.country || '',
      bizType: list?.bizType || '',
      reviewedAt: list?.reviewedAt || '',
    },
    summary: {
      receiptCount: receipts.length,
      totalCny: round2(totalCny),
      warnCount: 0,
      duplicateCount: 0,
    },
    receipts,
    notes: ['清单级分享只携带票据文字信息，图片未随链接携带'],
  }
}

// 分享 payload 字节数，和后端按 UTF-8 校验的口径保持一致
export function payloadByteSize(payload) {
  return new TextEncoder().encode(JSON.stringify(payload)).length
}

// 超过限制时先丢图片，再丢历史/检查项；仍然超限则报错，避免后端 413
export function ensurePayloadWithinLimit(payload, maxBytes) {
  if (payloadByteSize(payload) <= maxBytes) return payload

  if (Array.isArray(payload.receipts)) {
    for (const item of payload.receipts) {
      item.images = []
      item.imageCount = 0
    }
  } else {
    payload.images = []
    payload.imageCount = 0
  }
  payload.imagesOmitted = true
  payload.notes = [...(payload.notes || []), '图片已从分享数据中移除']
  if (payloadByteSize(payload) <= maxBytes) return payload

  if (Array.isArray(payload.receipts)) {
    for (const item of payload.receipts) {
      item.history = []
      item.checks = []
      item.fieldHints = []
      item.fieldChanges = {}
      item.fieldConfidence = {}
    }
  } else {
    payload.history = []
    payload.checks = []
    payload.fieldHints = []
    payload.fieldChanges = {}
    payload.fieldConfidence = {}
  }
  payload.notes.push('历史记录和检查项已从分享数据中移除')
  const finalSize = payloadByteSize(payload)
  if (finalSize > maxBytes) {
    throw new Error(`分享数据 ${finalSize} 字节，超过上限 ${maxBytes} 字节，请减少票据或字段`)
  }
  return payload
}

// 图片统一走网关的票据页图接口：/voucher/receipt/{receiptId}/images/{page}
// 详情里的 /api/files/xxx 在当前环境会返回“原图文件不存在”，不能直接使用
async function fetchImageDataUrl(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`图片读取失败(${res.status})`)
  const contentType = res.headers.get('content-type') || ''
  if (!contentType.startsWith('image/')) throw new Error('图片接口未返回图片')
  const blob = await res.blob()
  const dataUrl = await blobToDataUrl(blob)
  return compressDataUrl(dataUrl)
}

function compressDataUrl(dataUrl, maxSide = 1200, quality = 0.72) {
  return new Promise((resolve) => {
    const img = new Image()
    img.onerror = () => resolve(dataUrl)
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
        const width = Math.round(img.width * scale)
        const height = Math.round(img.height * scale)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        canvas.getContext('2d').drawImage(img, 0, 0, width, height)
        resolve(canvas.toDataURL('image/jpeg', quality))
      } catch {
        resolve(dataUrl)
      }
    }
    img.src = dataUrl
  })
}

export async function loadReceiptImages(receipt) {
  if (!receipt?.id) return []
  // 详情里 images 的数量代表页数；没有时至少尝试第 1 页
  const pageCount = Array.isArray(receipt.images) && receipt.images.length
    ? receipt.images.length
    : (Array.isArray(receipt.imageUrls) && receipt.imageUrls.length ? receipt.imageUrls.length : 1)
  const pages = Math.min(pageCount, MAX_IMAGES)
  const images = []
  for (let page = 1; page <= pages; page++) {
    try {
      const url = gatewayUrl(`/api/voucher/receipt/${encodeURIComponent(receipt.id)}/images/${page}`)
      images.push(await fetchImageDataUrl(url))
    } catch {
      // 单页失败不影响整页生成，页面会显示剩余图片
    }
  }
  return images
}

// ===== 链接编解码 =====
// 有 CompressionStream 时用 gzip，减小链接长度；没有时退回普通 JSON + base64url
function bytesToBase64Url(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(text) {
  const normalized = String(text || '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export async function encodePayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload))
  if (typeof CompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
    return `g${bytesToBase64Url(compressed)}`
  }
  return `j${bytesToBase64Url(bytes)}`
}

export async function decodePayload(text) {
  const value = String(text || '')
  if (!value) throw new Error('分享链接缺少数据')
  const mode = value[0]
  const bytes = base64UrlToBytes(value.slice(1))
  if (mode === 'g') {
    if (typeof DecompressionStream !== 'function') throw new Error('当前浏览器不支持解压分享数据')
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    const raw = new Uint8Array(await new Response(stream).arrayBuffer())
    return JSON.parse(new TextDecoder().decode(raw))
  }
  return JSON.parse(new TextDecoder().decode(bytes))
}

// 生成 hash 分享链接；数据全部在链接里，未登录也能打开
export async function buildAiReviewShareUrl(payload) {
  const encoded = await encodePayload(payload)
  return `${location.origin}${location.pathname}#/ai-review/share?d=${encoded}`
}

export async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  const input = document.createElement('textarea')
  input.value = text
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  input.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(input)
  if (!ok) throw new Error('复制失败，请手动复制地址栏链接')
}
