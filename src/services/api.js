// 统一API客户端：{success, data, error} 契约
// 产品化：JWT注入、401自动登出跳登录页
const TOKEN_KEY = 'ocr_token'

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

async function request(path, { method = 'GET', body, timeout } = {}) {
  const ctrl = new AbortController()
  const timer = timeout ? setTimeout(() => ctrl.abort(), timeout) : null
  const token = authStorage.get()
  const headers = {}
  if (body) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  let res
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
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
    const err = new Error((json && json.error) || `请求失败(${res.status})`)
    err.status = res.status
    err.code = json && json.code
    err.data = json && json.data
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
  listReceipts: (query = '') => request(`/api/receipts${query}`),
  getReceipt: (id) => request(`/api/receipts/${id}`),
  // 识别管线（上传即入库）：暂存queued → 逐张识别 → 确认核算（each=true每张一票）
  stageReceipts: (data) => request('/api/receipts/stage', { method: 'POST', body: data, timeout: 60000 }),
  recognizeReceipt: (id) => request(`/api/receipts/${id}/recognize`, { method: 'POST', body: {}, timeout: 60000 }),
  retryReceipt: (id) => request(`/api/receipts/${id}/retry`, { method: 'POST', body: {} }),
  confirmReceipt: (id, data) => request(`/api/receipts/${id}/confirm`, { method: 'PUT', body: data }),
  receiptDuplicates: (id) => request(`/api/receipts/${id}/duplicates`),
  batchConfirmReceipts: (ids, payload = {}) =>
    request('/api/receipts/batch-confirm', { method: 'POST', body: { ids, ...payload } }),
  batchExpenseType: (ids, expenseType) =>
    request('/api/receipts/batch-expense-type', { method: 'POST', body: { ids, expenseType } }),
  deleteReceipt: (id) => request(`/api/receipts/${id}`, { method: 'DELETE' }),
  deleteReceipts: (ids) => request('/api/receipts', { method: 'DELETE', body: { ids } }),

  // 批量上传：立即返回批次号，识别在服务端队列执行，可离开页面
  createBatch: (data) => request('/api/batches', { method: 'POST', body: data, timeout: 120000 }),
  getBatch: (batchNo) => request(`/api/batches/${batchNo}`),
  retryBatch: (batchNo) => request(`/api/batches/${batchNo}/retry`, { method: 'POST', body: {} }),

  // ===== 本地BFF：清单 =====
  listLists: (summary = false) => request(`/api/lists${summary ? '?summary=1' : ''}`),
  getList: (id) => request(`/api/lists/${id}`),
  createList: (data) => request('/api/lists', { method: 'POST', body: data }),
  submitList: (id) => request(`/api/lists/${id}/submit`, { method: 'POST', body: {} }),
  recallList: (id) => request(`/api/lists/${id}/recall`, { method: 'POST', body: {} }),
  deleteList: (id) => request(`/api/lists/${id}`, { method: 'DELETE' }),
  // BIP 推送与收回：一次推送 = n 张账单 + 1 张报销单
  pushListBip: (id) => request(`/api/lists/${id}/push-bip`, { method: 'POST', body: {}, timeout: 120000 }),
  withdrawListBip: (id) => request(`/api/lists/${id}/withdraw-bip`, { method: 'POST', body: {}, timeout: 120000 }),
  getListBip: (id) => request(`/api/lists/${id}/bip`),
  // 导出由浏览器直接下载（服务端生成 Excel，文件名固定为清单编号，重复导出覆盖）
  listExportUrl: (id) => `/api/lists/${id}/export`,

  // ===== 本地BFF：行程 =====
  listTrips: () => request('/api/trips'),
  getTrip: (id) => request(`/api/trips/${id}`),
  createTrip: (data) => request('/api/trips', { method: 'POST', body: data }),
  updateTrip: (id, data) => request(`/api/trips/${id}`, { method: 'PUT', body: data }),
  archiveTrip: (id) => request(`/api/trips/${id}/archive`, { method: 'POST', body: {} }),
  deleteTrip: (id) => request(`/api/trips/${id}`, { method: 'DELETE' }),
  addTripReceipts: (id, receiptIds) => request(`/api/trips/${id}/receipts`, { method: 'POST', body: { receiptIds } }),
  removeTripReceipt: (id, receiptId) => request(`/api/trips/${id}/receipts/${receiptId}`, { method: 'DELETE' }),

  // ===== 本地BFF：财务审核 =====
  reviewQueue: () => request('/api/reviews/queue'),
  reviewDetail: (listId) => request(`/api/reviews/lists/${listId}`),
  reviewDecision: (listId, data) => request(`/api/reviews/lists/${listId}/decision`, { method: 'POST', body: data }),
  rejectReasons: () => request('/api/reviews/reject-reasons'),

  // OCR识别（服务端落图+带token转发8080；失败降级mock仅在服务端OCR_MOCK=1时）
  recognize: (data) => request('/api/ocr/recognize', { method: 'POST', body: data, timeout: 60000 }),
  resetDemo: () => request('/api/reset-demo', { method: 'POST', body: {} }),
}
