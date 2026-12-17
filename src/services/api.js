// 统一API客户端：{success, data, error} 契约
// 产品化：JWT注入、401自动登出跳登录页
// ERP 模式：VITE_API_BASE 指向 BIP 网关；不填则走同源 / vite proxy
import {
  listToView,
  newRequestId,
  normalizeApiError,
  ocrToWritebackPayload,
  receiptToView,
  toErpExpenseType,
  toMinor,
  tripToView,
} from './contract'
import { ownerStorage, withOwnerParam } from '@/utils/owner'

const TOKEN_KEY = 'ocr_token'
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '')
// ERP 模式：票据、行程、清单都走 BIP 网关（本地由 BFF 代管令牌）
export const ERP_MODE = import.meta.env.VITE_ERP_MODE === '1'
const OWNER_PATH_RE = /^\/api\/(receipts|trips|lists|files)([/?]|$)/
const OWNER_MOBILE = String(import.meta.env.VITE_OWNER_MOBILE || '').trim()

let currencyDigits = null
let ownerPromise = null

// 金额精度取 BIP 币种表，取不到时按 contract 内置表兜底
async function ensureCurrencyDigits() {
  if (currencyDigits) return currencyDigits
  currencyDigits = {}
  try {
    const list = await request('/api/meta/currencies')
    for (const c of list || []) currencyDigits[c.code] = c.moneyDigit
  } catch {
    /* 字典不可用时用内置精度 */
  }
  return currencyDigits
}

export const authStorage = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)),
}

function gotoLogin() {
  authStorage.set(null)
  if (!location.hash.startsWith('#/login')) {
    location.hash = '#/login'
  }
}

function notInErp() {
  throw new Error('该功能尚未接入测试环境接口')
}

function configuredMobile() {
  return OWNER_MOBILE || ownerStorage.getMobile()
}

async function ensureOwnerId() {
  if (!ERP_MODE) return ''
  const mobile = configuredMobile()
  const cached = ownerStorage.get()
  const cachedMobile = ownerStorage.getMobile()
  if (cached && (!mobile || !cachedMobile || cachedMobile === mobile)) return cached
  if (cached) ownerStorage.clearOwner()
  if (ownerPromise) return ownerPromise
  ownerPromise = (async () => {
    if (!mobile) throw new Error('未配置测试手机号：请在 .env.local 设置 VITE_OWNER_MOBILE')
    const d = await request('/api/users/by-mobile', { method: 'POST', body: { mobile } })
    const ownerId = d?.ownerId
    if (!ownerId) throw new Error('用户信息接口未返回 ownerId，请确认后端版本已部署')
    ownerStorage.set(ownerId)
    ownerStorage.setMobile(mobile)
    ownerStorage.setProfile(d)
    return ownerId
  })().finally(() => {
    ownerPromise = null
  })
  return ownerPromise
}

function appendOwner(path, ownerId) {
  if (!ownerId || /[?&]ownerId=/.test(path)) return path
  return `${path}${path.includes('?') ? '&' : '?'}ownerId=${encodeURIComponent(ownerId)}`
}

async function request(path, { method = 'GET', body, timeout, ifMatch } = {}) {
  let target = path
  if (ERP_MODE && OWNER_PATH_RE.test(path)) {
    target = appendOwner(path, await ensureOwnerId())
  }
  const ctrl = new AbortController()
  const timer = timeout ? setTimeout(() => ctrl.abort(), timeout) : null
  const token = authStorage.get()
  const headers = {}
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  if (body && !isFormData) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  if (method !== 'GET' && method !== 'HEAD') headers['X-Request-Id'] = newRequestId()
  if (ifMatch != null) headers['If-Match'] = String(ifMatch)
  let res
  try {
    res = await fetch(`${API_BASE}${target}`, {
      method,
      headers,
      body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
      signal: ctrl.signal,
    })
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? '请求超时，请重试' : '网络异常，请确认API服务已启动')
  } finally {
    if (timer) clearTimeout(timer)
  }
  if (res.status === 401) {
    gotoLogin()
    throw new Error('登录已过期，请重新登录')
  }
  let json = null
  try {
    json = await res.json()
  } catch {
    /* 非JSON响应 */
  }
  if (!res.ok || !json || json.success === false) {
    // 带上业务错误码与附加数据，页面据此决定是提示还是弹重复票据对比
    const err = normalizeApiError(json, res.status)
    if (err.code === 'OWNER_INVALID') ownerStorage.clearOwner()
    throw err
  }
  return json.data
}

export const api = {
  // ===== 认证（转发Java） =====
  sendCode: (email) => request('/api/auth/code', { method: 'POST', body: { email } }),
  login: (email, code) => request('/api/auth/login', { method: 'POST', body: { email, code } }),
  register: (payload) => request('/api/auth/register', { method: 'POST', body: payload }),
  logout: () => request('/api/auth/logout', { method: 'POST', body: {} }),
  fetchMe: () => request('/api/auth/me'),

  // ===== 提示词中心 =====
  promptCountries: () => request('/api/prompts/countries'),
  promptDetail: (code) => request(`/api/prompts/countries/${code}`),
  promptVersions: (code) => request(`/api/prompts/countries/${code}/versions`),
  promptSubmit: (code, payload) => request(`/api/prompts/countries/${code}`, { method: 'PUT', body: payload }),
  promptReset: (code) => request(`/api/prompts/countries/${code}/reset`, { method: 'POST', body: {} }),
  promptRollback: (code, versionId) =>
    request(`/api/prompts/countries/${code}/rollback`, { method: 'POST', body: { versionId } }),

  // ===== 变更单（我的/企业审批箱/平台审批箱） =====
  myChanges: (status) => request(`/api/changes/my${status ? `?status=${status}` : ''}`),
  tenantChanges: (status) => request(`/api/tenant/changes${status ? `?status=${status}` : ''}`),
  tenantChangeDetail: (id) => request(`/api/tenant/changes/${id}`),
  tenantApprove: (id, comment) => request(`/api/tenant/changes/${id}/approve`, { method: 'POST', body: { comment } }),
  tenantReject: (id, comment) => request(`/api/tenant/changes/${id}/reject`, { method: 'POST', body: { comment } }),
  platformChanges: (status) => request(`/api/platform/changes${status ? `?status=${status}` : ''}`),
  platformChangeDetail: (id) => request(`/api/platform/changes/${id}`),
  platformApprove: (id, applyTo, comment) =>
    request(`/api/platform/changes/${id}/approve`, { method: 'POST', body: { applyTo, comment } }),
  platformReject: (id, comment) => request(`/api/platform/changes/${id}/reject`, { method: 'POST', body: { comment } }),

  // ===== 租户成员 =====
  tenantUsers: () => request('/api/tenant/users'),
  tenantCreateUser: (email) => request('/api/tenant/users', { method: 'POST', body: { email } }),

  // ===== 基础字典 =====
  // 消费类型来源于产品后端 /voucher/consumption-types，经 BFF 转成 {value,label,category}
  consumptionTypes: () => request('/api/meta/consumption-types'),
  // 票据日期汇率：走产品接口 /voucher/exchange-rate，接口不可用时服务端回退本地台账
  exchangeRate: (currency, date) => request(`/api/meta/exchange-rate?currency=${encodeURIComponent(currency)}&date=${encodeURIComponent(date)}`),

  // ===== 本地BFF：票据 =====
  listReceipts: async (query = '') => {
    if (!ERP_MODE) return request(`/api/receipts${query}`)
    const digits = await ensureCurrencyDigits()
    const page = await request('/api/receipts?page=1&pageSize=200')
    return (page?.items || []).map((r) => receiptToView(r, digits))
  },
  getReceipt: async (id) => {
    const d = await request(`/api/receipts/${id}`)
    return ERP_MODE ? receiptToView(d, await ensureCurrencyDigits()) : d
  },
  me: () => request('/api/me'),
  // 识别管线（上传即入库）：暂存queued → 逐张识别 → 确认核算（each=true每张一票）
  stageReceipts: (data) =>
    ERP_MODE ? notInErp() : request('/api/receipts/stage', { method: 'POST', body: data, timeout: 60000 }),
  recognizeReceipt: (id) =>
    ERP_MODE ? notInErp() : request(`/api/receipts/${id}/recognize`, { method: 'POST', body: {}, timeout: 60000 }),
  retryReceipt: async (id) => {
    const d = await request(`/api/receipts/${id}/retry`, { method: 'POST', body: {} })
    return ERP_MODE ? receiptToView(d, await ensureCurrencyDigits()) : d
  },
  confirmReceipt: async (id, data = {}) => {
    if (!ERP_MODE) return request(`/api/receipts/${id}/confirm`, { method: 'PUT', body: data })
    const digits = await ensureCurrencyDigits()
    const currency = data.currency || 'CNY'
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
    if (Object.keys(body).length) {
      await request(`/api/receipts/${id}`, { method: 'PUT', body })
    }
    const requestId = encodeURIComponent(newRequestId())
    const d = await request(`/api/receipts/${id}/confirm?requestId=${requestId}`, { method: 'POST', body: {} })
    return receiptToView(d?.receipt, digits)
  },
  receiptDuplicates: (id) => (ERP_MODE ? notInErp() : request(`/api/receipts/${id}/duplicates`)),
  batchConfirmReceipts: async (ids, payload = {}) => {
    if (!ERP_MODE) {
      return request('/api/receipts/batch-confirm', { method: 'POST', body: { ids, ...payload } })
    }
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
        const d = await request(`/api/receipts/${id}/confirm?requestId=${requestId}`, {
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
  batchExpenseType: (ids, expenseType) =>
    ERP_MODE
      ? notInErp()
      : request('/api/receipts/batch-expense-type', { method: 'POST', body: { ids, expenseType } }),
  // ERP 契约单张与批量共用一个删除接口，页面不用区分
  deleteReceipt: (id) =>
    ERP_MODE
      ? request('/api/receipts/delete', { method: 'POST', body: { ids: [id] } })
      : request(`/api/receipts/${id}`, { method: 'DELETE' }),
  deleteReceipts: (ids) =>
    ERP_MODE
      ? request('/api/receipts/delete', { method: 'POST', body: { ids } })
      : request('/api/receipts', { method: 'DELETE', body: { ids } }),
  receiptHistory: (id) => request(`/api/receipts/${id}/history`),

  // 批量上传：立即返回批次号，识别在服务端队列执行，可离开页面
  // 一次提交可以有图片与 PDF 混选：图片走批量接口，PDF 由服务端逐份按页拆票
  createBatch: (data) =>
    ERP_MODE ? notInErp() : request('/api/batches', { method: 'POST', body: data, timeout: 120000 }),
  getBatch: (batchNo) => (ERP_MODE ? notInErp() : request(`/api/batches/${batchNo}`)),
  retryBatch: (batchNo) =>
    ERP_MODE ? notInErp() : request(`/api/batches/${batchNo}/retry`, { method: 'POST', body: {} }),
  // 取消整批：未开始的票据置“已取消”，已在识别中的会跑完
  cancelBatch: (batchNo) =>
    ERP_MODE ? notInErp() : request(`/api/batches/${batchNo}/cancel`, { method: 'POST', body: {} }),

  // ===== 本地BFF：清单 =====
  listLists: async (summary = false) => {
    if (!ERP_MODE) return request(`/api/lists${summary ? '?summary=1' : ''}`)
    const page = await request('/api/lists?page=1&pageSize=100')
    return (page?.items || []).map(listToView)
  },
  getList: async (id) => {
    const d = await request(`/api/lists/${id}`)
    return ERP_MODE ? listToView(d) : d
  },
  createList: async (data) => {
    if (!ERP_MODE) return request('/api/lists', { method: 'POST', body: data })
    // 页面按明细传 items，ERP 契约只收票据 ID；网关同路径判重，新建走 /create
    const payload = {
      title: data.title,
      bizType: data.bizType,
      projectNo: data.projectNo || null,
      tripId: data.tripId || (Array.isArray(data.tripIds) && data.tripIds.length ? data.tripIds[0] : null),
      receiptIds: data.receiptIds || (data.items || []).map((it) => it.receiptId).filter(Boolean),
    }
    const d = await request('/api/lists/create', { method: 'POST', body: payload })
    return listToView(d)
  },
  updateList: async (id, data, ifMatch) => {
    if (!ERP_MODE) return request(`/api/lists/${id}`, { method: 'PUT', body: data, ifMatch })
    const payload = {
      title: data.title,
      bizType: data.bizType,
      projectNo: data.projectNo || null,
      receiptIds: data.receiptIds || (data.items || []).map((it) => it.receiptId).filter(Boolean),
    }
    const qs = ifMatch != null ? `?ifMatch=${ifMatch}` : ''
    const d = await request(`/api/lists/${id}/update${qs}`, { method: 'PUT', body: payload, ifMatch })
    return listToView(d)
  },
  submitList: (id) =>
    ERP_MODE ? notInErp() : request(`/api/lists/${id}/submit`, { method: 'POST', body: {} }),
  recallList: (id) =>
    ERP_MODE ? notInErp() : request(`/api/lists/${id}/recall`, { method: 'POST', body: {} }),
  deleteList: (id) =>
    request(ERP_MODE ? `/api/lists/${id}/delete` : `/api/lists/${id}`, { method: 'DELETE' }),
  // BIP 推送与收回：一次推送 = n 张账单 + 1 张报销单
  pushListBip: (id) =>
    ERP_MODE ? notInErp() : request(`/api/lists/${id}/push-bip`, { method: 'POST', body: {}, timeout: 120000 }),
  withdrawListBip: (id) =>
    ERP_MODE ? notInErp() : request(`/api/lists/${id}/withdraw-bip`, { method: 'POST', body: {}, timeout: 120000 }),
  getListBip: (id) => (ERP_MODE ? notInErp() : request(`/api/lists/${id}/bip`)),
  // 导出由浏览器直接下载（服务端生成 Excel，文件名固定为清单编号，重复导出覆盖）
  listExportUrl: (id) => withOwnerParam(`/api/lists/${id}/export`),

  // ===== 本地BFF：行程 =====
  listTrips: async () => {
    if (!ERP_MODE) return request('/api/trips')
    const digits = await ensureCurrencyDigits()
    const page = await request('/api/trips?page=1&pageSize=100')
    return (page?.items || []).map((t) => tripToView(t, digits))
  },
  getTrip: async (id) => {
    const d = await request(`/api/trips/${id}`)
    return ERP_MODE ? tripToView(d, await ensureCurrencyDigits()) : d
  },
  createTrip: async (data) => {
    if (!ERP_MODE) return request('/api/trips', { method: 'POST', body: data })
    // 页面按单个国家录入，ERP 契约收国家数组
    const payload = {
      title: data.title,
      purpose: data.purpose,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      countries: data.countries || (data.country ? [data.country] : []),
    }
    const d = await request('/api/trips/create', { method: 'POST', body: payload })
    return tripToView(d, await ensureCurrencyDigits())
  },
  updateTrip: async (id, data) => {
    if (!ERP_MODE) return request(`/api/trips/${id}`, { method: 'PUT', body: data })
    const payload = {
      title: data.title,
      purpose: data.purpose,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      countries: data.countries || (data.country ? [data.country] : []),
    }
    const d = await request(`/api/trips/${id}/update`, { method: 'PUT', body: payload })
    return tripToView(d, await ensureCurrencyDigits())
  },
  archiveTrip: async (id) => {
    const d = await request(`/api/trips/${id}/archive`, { method: 'POST', body: {} })
    return ERP_MODE ? tripToView(d, await ensureCurrencyDigits()) : d
  },
  deleteTrip: (id) => request(ERP_MODE ? `/api/trips/${id}/delete` : `/api/trips/${id}`, { method: 'DELETE' }),
  addTripReceipts: (id, receiptIds) =>
    request(`/api/trips/${id}/receipts`, { method: 'POST', body: { receiptIds } }),
  removeTripReceipt: (id, receiptId) => request(`/api/trips/${id}/receipts/${receiptId}`, { method: 'DELETE' }),

  // ===== 本地BFF：财务审核 =====
  reviewQueue: () => (ERP_MODE ? notInErp() : request('/api/reviews/queue')),
  reviewDetail: (listId) => (ERP_MODE ? notInErp() : request(`/api/reviews/lists/${listId}`)),
  reviewDecision: (listId, data) =>
    ERP_MODE ? notInErp() : request(`/api/reviews/lists/${listId}/decision`, { method: 'POST', body: data }),
  rejectReasons: () => (ERP_MODE ? notInErp() : request('/api/reviews/reject-reasons')),

  // OCR识别固定走本地识别服务，不受 ERP_MODE 影响
  recognize: (data) =>
    request('/api/ocr/recognize', { method: 'POST', body: data, timeout: 60000 }),
  resetDemo: () => (ERP_MODE ? notInErp() : request('/api/reset-demo', { method: 'POST', body: {} })),

  // ===== V1.4 / ERP 契约（逐步替换上面的本地 BFF 方法） =====
  // 已定：消费类型 6 类、报销单类型 3 个、清单支持多币种
  metaConsumeTypes: () => request('/api/meta/expense-types'),
  metaReimburseTypes: () => request('/api/meta/reimburse-types'),
  metaCurrencies: () => request('/api/meta/currencies'),
  metaCountries: () => request('/api/meta/countries'),
  lookupUserByMobile: (mobile) => request('/api/users/by-mobile', { method: 'POST', body: { mobile } }),

  // 上传：file 为 File/Blob，country 必填（后端据此关联币种与提示词）
  uploadReceipt: async (file, { country, fileName = 'receipt.jpg', requestId } = {}) => {
    const form = new FormData()
    form.append('file', file, fileName)
    form.append('country', country)
    if (requestId) form.append('requestId', requestId)
    const d = await request('/api/receipts/upload', { method: 'POST', body: form, timeout: 60000 })
    return ERP_MODE ? receiptToView(d?.receipt || d, await ensureCurrencyDigits()) : d
  },
  writebackOcrResult: async (id, ocr, base, { durationMs = null } = {}) => {
    if (!ERP_MODE) return notInErp()
    const digits = await ensureCurrencyDigits()
    const body = ocrToWritebackPayload(ocr, base, digits)
    if (durationMs != null) body.durationMs = Math.max(0, Math.round(durationMs))
    const requestId = encodeURIComponent(newRequestId())
    const d = await request(`/api/receipts/${id}/ocr-result?requestId=${requestId}`, {
      method: 'POST',
      body,
      timeout: 30000,
    })
    return receiptToView(d, digits)
  },
  // 编辑只开放 PENDING/CONFIRMED；金额按最小单位回传
  updateReceipt: async (id, data, ifMatch) => {
    const digits = await ensureCurrencyDigits()
    const currency = data.currency || 'CNY'
    const body = { ...data }
    if (body.total != null) {
      body.totalAmount = toMinor(body.total, currency, digits[currency])
      delete body.total
    }
    if (body.expenseType) body.expenseType = toErpExpenseType(body.expenseTypeCode || body.expenseType)
    delete body.expenseTypeCode
    const qs = ERP_MODE && ifMatch != null ? `?ifMatch=${ifMatch}` : ''
    const d = await request(`/api/receipts/${id}${qs}`, { method: 'PUT', body, ifMatch })
    return ERP_MODE ? receiptToView(d, digits) : d
  },
  confirmReceiptV2: async (id, data = {}, ifMatch) => {
    // 网关会丢弃自定义请求头，幂等键与版本号同时走查询参数
    const params = []
    if (ERP_MODE) params.push(`requestId=${encodeURIComponent(newRequestId())}`)
    if (ERP_MODE && ifMatch != null) params.push(`ifMatch=${ifMatch}`)
    const qs = params.length ? `?${params.join('&')}` : ''
    const d = await request(`/api/receipts/${id}/confirm${qs}`, { method: 'POST', body: data, ifMatch })
    if (!ERP_MODE) return d
    const digits = await ensureCurrencyDigits()
    return { ...d, receipt: receiptToView(d?.receipt, digits) }
  },
  splitReceipt: (id, pageIndexes) =>
    request(`/api/receipts/${id}/split`, { method: 'POST', body: { pageIndexes } }),
  mergeReceipts: (id, sourceIds) =>
    request(`/api/receipts/${id}/merge`, { method: 'POST', body: { sourceIds } }),
  assignReceiptTrip: (id, tripId) =>
    request(`/api/receipts/${id}/trip`, { method: 'PUT', body: { tripId } }),

  pushList: (id, data, ifMatch) =>
    request(`/api/lists/${id}/push${ERP_MODE && ifMatch != null ? `?ifMatch=${ifMatch}` : ''}`, {
      method: 'POST',
      body: data,
      ifMatch,
      timeout: 60000,
    }),
  listPushStatus: (id) => request(`/api/lists/${id}/push-status`),
  listAiCheck: (id) => request(`/api/lists/${id}/ai-check`),
}
