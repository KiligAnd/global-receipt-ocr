// 业务接口客户端：浏览器直连 BIP 网关
// 职责：路径与参数的业务语义、字段视图转换；传输与鉴权在 services/gateway.js
import {
  detailsToItems,
  listToView,
  newRequestId,
  receiptToView,
  toErpExpenseType,
  toMinor,
  tripToView,
} from './contract'
import { normalizeConsumptionCatalog } from '@/config/expenseTypes'
import { gatewayRequest, gatewayUrl, resolveGatewayUrl } from './gateway'

let currencyDigits = null

// 金额精度取 BIP 币种表，取不到时按 contract 内置表兜底
async function ensureCurrencyDigits() {
  if (currencyDigits) return currencyDigits
  currencyDigits = {}
  try {
    const list = await gatewayRequest('/api/meta/currencies')
    for (const c of list || []) currencyDigits[c.code] = c.moneyDigit
  } catch {
    /* 字典不可用时用内置精度 */
  }
  return currencyDigits
}

// 列表接口都是分页返回的，而页面全部在前端做筛选
// 只取第一页会让超出单页的数据静默消失，这里按页拉完；最多 10 页，避免接口不认分页时无限请求
async function fetchAllPages(path, pageSize) {
  const rows = []
  const maxPages = 10
  for (let page = 1; page <= maxPages; page++) {
    const data = await gatewayRequest(`${path}?page=${page}&pageSize=${pageSize}`)
    const items = Array.isArray(data?.items) ? data.items : []
    rows.push(...items)
    // 少于单页条数说明已经是最后一页
    if (items.length < pageSize) break
  }
  return rows
}

function normalizeBatchAccepted(list) {
  return (Array.isArray(list) ? list : []).map((item) => ({
    ...item,
    clientKey: item?.clientKey ?? item?.client_key ?? '',
    index: item?.index,
  }))
}

function normalizeBatchRejected(list) {
  return (Array.isArray(list) ? list : []).map((item) => ({
    ...item,
    clientKey: item?.clientKey ?? item?.client_key ?? '',
    fileName: item?.fileName ?? item?.file_name ?? '',
  }))
}

function normalizeBatchSubmit(d) {
  if (!d) return d
  return {
    ...d,
    jobId: d.jobId ?? d.job_id ?? '',
    accepted: normalizeBatchAccepted(d.accepted),
    rejected: normalizeBatchRejected(d.rejected),
  }
}

function normalizeBatchJob(d) {
  if (!d) return d
  return {
    ...d,
    jobId: d.jobId ?? d.job_id ?? '',
    totalMs: d.totalMs ?? d.total_ms ?? null,
  }
}

export const api = {
  // ===== 基础字典 =====
  // 消费类型字典：新识别接口下发的 catalog 转成页面现有的 {value,label,category}
  consumptionTypes: async () => {
    const data = await gatewayRequest('/api/voucher/consumption-types')
    return normalizeConsumptionCatalog(data)
  },
  checkConsumptionType: (bizType, code) =>
    gatewayRequest(`/api/voucher/consumption-types/check?bizType=${encodeURIComponent(bizType)}&code=${encodeURIComponent(code)}`),
  exchangeRate: (currency, date) =>
    gatewayRequest(`/api/voucher/exchange-rate?currency=${encodeURIComponent(currency)}&date=${encodeURIComponent(date)}`),
  regions: async ({ country, parentId, keyword, limit = 50 } = {}) => {
    const query = new URLSearchParams()
    if (country) query.set('country', String(country).trim())
    if (parentId) query.set('parentId', String(parentId).trim())
    if (keyword) query.set('keyword', String(keyword).trim())
    query.set('limit', String(Math.min(Math.max(Number(limit) || 50, 1), 200)))
    const data = await gatewayRequest(`/api/meta/regions?${query.toString()}`)
    const rows = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [])
    return rows.map((item) => ({
      id: item?.id != null ? String(item.id) : '',
      code: item?.code ?? '',
      name: item?.name ?? '',
      pathName: item?.pathName ?? item?.path_name ?? '',
      level: item?.level ?? null,
      parentId: item?.parentId ?? item?.parent_id ?? '',
      countryCode: item?.countryCode ?? item?.country_code ?? '',
      isEnd: item?.isEnd ?? item?.is_end ?? 0,
    }))
  },

  // ===== 票据 =====
  listReceipts: async () => {
    const digits = await ensureCurrencyDigits()
    const rows = await fetchAllPages('/api/receipts', 200)
    return rows.map((r) => receiptToView(r, digits))
  },
  getReceipt: async (id) => {
    const d = await gatewayRequest(`/api/receipts/${id}`)
    return receiptToView(d, await ensureCurrencyDigits())
  },
  // 票据修改历史：CREATE / CONFIRM / UPDATE，包含 fieldName 与 beforeValue / afterValue
  getReceiptHistory: (id) => gatewayRequest(`/api/receipts/${id}/history`),
  retryReceipt: async (id) => {
    const d = await gatewayRequest(`/api/receipts/${id}/retry`, { method: 'POST', body: {} })
    return receiptToView(d, await ensureCurrencyDigits())
  },
  retryWallet: (id) =>
    gatewayRequest(`/api/receipts/${id}/wallet/retry`, { method: 'POST', body: {} }),
  confirmReceipt: async (id, data = {}) => {
    const digits = await ensureCurrencyDigits()
    const currency = data.currency || 'CNY'
    // 先更新票据字段，再调确认接口；两步都走网关，失败时页面提示需重试确认
    const body = {}
    if (data.date != null) body.billDate = data.date
    if (data.desc != null) body.description = data.desc
    if (data.merchantName != null) body.merchant = data.merchantName
    if (data.currency != null) body.currency = data.currency
    if (data.total != null) body.totalAmount = toMinor(data.total, currency, digits[currency])
    if (data.expenseType) body.expenseType = toErpExpenseType(data.expenseTypeCode || data.expenseType)
    if (data.bizType != null) body.bizType = data.bizType
    if (data.participants != null) body.participants = data.participants
    if (data.projectNo != null) body.projectNo = data.projectNo
    if (data.startCityId != null) body.startCityId = data.startCityId
    if (data.startCityCode != null) body.startCityCode = data.startCityCode
    if (data.startCityName != null) body.startCityName = data.startCityName
    if (data.destCityId != null) body.destCityId = data.destCityId
    if (data.destCityCode != null) body.destCityCode = data.destCityCode
    if (data.destCityName != null) body.destCityName = data.destCityName
    if (data.exchangeRate != null) body.exchangeRate = data.exchangeRate
    if (data.exchangeRateDate != null) body.exchangeRateDate = data.exchangeRateDate
    if (Array.isArray(data.details)) {
      body.items = detailsToItems(data.details)
    } else if (Array.isArray(data.items)) {
      body.items = data.items
    }
    if (Object.keys(body).length) {
      // 部署环境的票据编辑入口是 /api/receipts/{id}/update，且只接受 PUT；
      // /api/receipts/{id} 只注册了 GET，用 PUT/POST 都会返回 405
      await gatewayRequest(`/api/receipts/${id}/update`, { method: 'PUT', body })
    }
    const requestId = encodeURIComponent(newRequestId())
    // 确认接口单独存在，且只读库里已保存的字段，所以必须先更新成功再确认
    const d = await gatewayRequest(`/api/receipts/${id}/confirm?requestId=${requestId}`, { method: 'POST', body: {} })
    return receiptToView(d?.receipt, digits)
  },
  batchConfirmReceipts: async (ids, payload = {}) => {
    const digits = await ensureCurrencyDigits()
    const ok = []
    const failed = []
    const body = {}
    if (payload.force != null) body.force = payload.force
    const note = payload.duplicateNote ?? payload.note
    if (note != null) body.duplicateNote = note
    for (const id of ids) {
      try {
        const requestId = encodeURIComponent(newRequestId())
        const d = await gatewayRequest(`/api/receipts/${id}/confirm?requestId=${requestId}`, {
          method: 'POST',
          body,
        })
        ok.push(receiptToView(d?.receipt ?? d, digits))
      } catch (e) {
        failed.push({ id, num: id, reason: e.message || '确认失败' })
      }
    }
    return { ok, failed }
  },
  // 单张与批量共用一个删除接口，页面不用区分
  deleteReceipt: (id) =>
    gatewayRequest('/api/receipts/delete', { method: 'POST', body: { ids: [id] } }),
  deleteReceipts: (ids) =>
    gatewayRequest('/api/receipts/delete', { method: 'POST', body: { ids } }),

  // ===== 费用清单 =====
  listLists: async () => {
    const rows = await fetchAllPages('/api/lists', 100)
    return rows.map(listToView)
  },
  getList: async (id) => {
    const d = await gatewayRequest(`/api/lists/${id}`)
    return listToView(d)
  },
  createList: async (data) => {
    // 页面按明细传 items，接口只收票据 ID；网关同路径判重，新建走 /create
    const payload = {
      title: data.title,
      bizType: data.bizType,
      projectNo: data.projectNo || null,
      tripId: data.tripId || (Array.isArray(data.tripIds) && data.tripIds.length ? data.tripIds[0] : null),
      receiptIds: data.receiptIds || (data.items || []).map((it) => it.receiptId).filter(Boolean),
    }
    const d = await gatewayRequest('/api/lists/create', { method: 'POST', body: payload })
    return listToView(d)
  },
  updateList: async (id, data, ifMatch) => {
    const payload = {
      title: data.title,
      bizType: data.bizType,
      projectNo: data.projectNo || null,
      receiptIds: data.receiptIds || (data.items || []).map((it) => it.receiptId).filter(Boolean),
    }
    const qs = ifMatch != null ? `?ifMatch=${ifMatch}` : ''
    const d = await gatewayRequest(`/api/lists/${id}/update${qs}`, { method: 'PUT', body: payload, ifMatch })
    return listToView(d)
  },
  deleteList: (id) => gatewayRequest(`/api/lists/${id}/delete`, { method: 'DELETE' }),
  // 导出由浏览器直接下载：URL 需要带令牌与 ownerId（<a download> 无法带 Header）
  listExportUrl: (id) => gatewayUrl(`/api/lists/${id}/export`),

  // ===== 行程 =====
  listTrips: async () => {
    const digits = await ensureCurrencyDigits()
    const page = await gatewayRequest('/api/trips?page=1&pageSize=100')
    return (page?.items || []).map((t) => tripToView(t, digits))
  },
  getTrip: async (id) => {
    const d = await gatewayRequest(`/api/trips/${id}`)
    return tripToView(d, await ensureCurrencyDigits())
  },
  createTrip: async (data) => {
    // 页面按单个国家录入，接口收国家数组
    const payload = {
      title: data.title,
      purpose: data.purpose,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      countries: data.countries || (data.country ? [data.country] : []),
    }
    const d = await gatewayRequest('/api/trips/create', { method: 'POST', body: payload })
    return tripToView(d, await ensureCurrencyDigits())
  },
  updateTrip: async (id, data) => {
    const payload = {
      title: data.title,
      purpose: data.purpose,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      countries: data.countries || (data.country ? [data.country] : []),
    }
    const d = await gatewayRequest(`/api/trips/${id}/update`, { method: 'PUT', body: payload })
    return tripToView(d, await ensureCurrencyDigits())
  },
  archiveTrip: async (id) => {
    const d = await gatewayRequest(`/api/trips/${id}/archive`, { method: 'POST', body: {} })
    return tripToView(d, await ensureCurrencyDigits())
  },
  deleteTrip: (id) => gatewayRequest(`/api/trips/${id}/delete`, { method: 'DELETE' }),
  addTripReceipts: (id, receiptIds) =>
    gatewayRequest(`/api/trips/${id}/receipts`, { method: 'POST', body: { receiptIds } }),
  removeTripReceipt: (id, receiptId) => gatewayRequest(`/api/trips/${id}/receipts/${receiptId}`, { method: 'DELETE' }),

  // ===== 识别（新接口） =====
  recognizeVoucher: async (file, { fileName = 'receipt.jpg', timeout = 240000 } = {}) => {
    const form = new FormData()
    form.append('file', file, fileName)
    return gatewayRequest('/api/voucher/recognition', { method: 'POST', body: form, timeout })
  },
  saveRecognizedReceipt: async (payload, { requestId } = {}) => {
    const rid = requestId || newRequestId()
    const d = await gatewayRequest(`/api/invoice/receipt?requestId=${encodeURIComponent(rid)}`, {
      method: 'POST',
      body: payload,
      timeout: 60000,
    })
    return {
      ...d,
      receiptId: d?.receiptId ?? d?.receipt_id ?? null,
      receiptStatus: d?.receiptStatus ?? d?.receipt_status ?? null,
      dupFlag: d?.dupFlag ?? d?.dup_flag ?? false,
    }
  },
  receiptImageUrl: (receiptId, page = 1) =>
    gatewayUrl(`/api/voucher/receipt/${encodeURIComponent(receiptId)}/images/${page}`),
  submitRecognitionBatch: (files, { clientKeys, clientBatchId } = {}) => {
    const form = new FormData()
    for (const file of files) {
      form.append('files', file, file.name || `receipt-${Date.now()}.jpg`)
    }
    if (clientKeys != null) {
      form.append('clientKeys', typeof clientKeys === 'string' ? clientKeys : JSON.stringify(clientKeys))
    }
    if (clientBatchId) form.append('clientBatchId', clientBatchId)
    return gatewayRequest('/api/voucher/recognition/batch', { method: 'POST', body: form, timeout: 240000 })
      .then(normalizeBatchSubmit)
  },
  getRecognitionBatch: (jobId) =>
    gatewayRequest(`/api/voucher/recognition/batch/${encodeURIComponent(jobId)}`).then(normalizeBatchJob),
  getRecognitionBatchItem: (jobId, index) =>
    gatewayRequest(`/api/voucher/recognition/batch/${encodeURIComponent(jobId)}/items/${index}`),
  getLatestRecognitionBatch: () =>
    gatewayRequest('/api/voucher/recognition/batch/latest').then(normalizeBatchJob),
  cancelRecognitionBatch: (jobId) =>
    gatewayRequest(`/api/voucher/recognition/batch/${encodeURIComponent(jobId)}/cancel`, { method: 'DELETE' }),
  submitPdfRecognition: (file, {
    fileName = 'receipt.pdf',
    clientPdfKey,
    clientBatchId,
    crop = 'true',
    splitId,
  } = {}) => {
    const form = new FormData()
    if (file) form.append('pdf', file, fileName)
    if (clientPdfKey) form.append('clientPdfKey', clientPdfKey)
    if (clientBatchId) form.append('clientBatchId', clientBatchId)
    if (crop != null) form.append('crop', String(crop))
    if (splitId) form.append('splitId', splitId)
    return gatewayRequest('/api/voucher/recognition/pdf', { method: 'POST', body: form, timeout: 240000 })
      .then(normalizeBatchSubmit)
  },
  splitPdf: (file, { fileName = 'receipt.pdf', crop = 'true' } = {}) => {
    const form = new FormData()
    form.append('pdf', file, fileName)
    if (crop != null) form.append('crop', String(crop))
    return gatewayRequest('/api/voucher/recognition/pdf/split', { method: 'POST', body: form, timeout: 240000 })
      .then((d) => (d ? { ...d, splitId: d.splitId ?? d.split_id ?? '' } : d))
  },
  pdfSplitPageUrl: (splitId, page = 1) =>
    gatewayUrl(`/api/voucher/recognition/pdf/split/${encodeURIComponent(splitId)}/pages/${page}`),
  deletePdfSplit: (splitId) =>
    gatewayRequest(`/api/voucher/recognition/pdf/split/${encodeURIComponent(splitId)}/delete`, { method: 'DELETE' }),

  // ===== 清单推送 =====
  pushList: (id, data, ifMatch) =>
    gatewayRequest(`/api/lists/${id}/push${ifMatch != null ? `?ifMatch=${ifMatch}` : ''}`, {
      method: 'POST',
      body: data,
      ifMatch,
      timeout: 60000,
      retryOnTokenError: false,
    }),
  listPushStatus: (id) => gatewayRequest(`/api/lists/${id}/push-status`),
}

// 页面里其他来自接口的图片地址（多段预览、失败回退）统一走这里解析
export const resolveImageUrl = resolveGatewayUrl
