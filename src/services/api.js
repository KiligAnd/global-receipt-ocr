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
    throw new Error((json && json.error) || `请求失败(${res.status})`)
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

  // ===== 本地BFF（票据/清单/OCR） =====
  listReceipts: () => request('/api/receipts'),
  createReceipt: (data) => request('/api/receipts', { method: 'POST', body: data }),
  listLists: () => request('/api/lists'),
  getList: (id) => request(`/api/lists/${id}`),
  createList: (data) => request('/api/lists', { method: 'POST', body: data }),
  printList: (id) => request(`/api/lists/${id}/print`, { method: 'POST', body: {} }),
  // OCR识别（服务端落图+带token转发8080；失败降级mock仅在服务端OCR_MOCK=1时）
  recognize: (data) => request('/api/ocr/recognize', { method: 'POST', body: data, timeout: 60000 }),
  resetDemo: () => request('/api/reset-demo', { method: 'POST', body: {} }),
}
