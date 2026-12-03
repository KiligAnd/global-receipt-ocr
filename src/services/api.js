// 统一API客户端：{success, data, error} 契约（对齐 weight-slip storage.ts 模式）
async function request(path, { method = 'GET', body, timeout } = {}) {
  const ctrl = new AbortController()
  const timer = timeout ? setTimeout(() => ctrl.abort(), timeout) : null
  let res
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? '请求超时，请重试' : '网络异常，请确认API服务已启动')
  } finally {
    if (timer) clearTimeout(timer)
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

// 文件下载（响应为文件流，错误响应仍为JSON契约）
async function download(path, method = 'GET') {
  const res = await fetch(path, { method })
  if (!res.ok) {
    let msg = `请求失败(${res.status})`
    try { const j = await res.json(); if (j && j.error) msg = j.error } catch { /* 非JSON */ }
    throw new Error(msg)
  }
  const blob = await res.blob()
  const m = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') || '')
  return { blob, filename: m ? m[1] : 'export.xlsx' }
}

// 触发浏览器保存文件
export function saveBlob({ blob, filename }) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// 票据入库接口token（演示阶段写死，可用VITE_INVOICE_TOKEN覆盖；正式接入时替换为登录获取）
const INVOICE_API_TOKEN = import.meta.env.VITE_INVOICE_TOKEN || 'demo-token'

// 8080票据入库接口专用请求：{code, msg, data} 契约（区别于本地/api的{success}契约）
// 前端直连带Authorization头（本地3001后端无法替前端保存），经vite代理/invoice转发到8080
async function requestInvoice(path, { method = 'POST', body, timeout = 60000 } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  let res
  try {
    res = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INVOICE_API_TOKEN}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? '票据入库请求超时，请重试' : '票据入库服务不可达，请确认服务已启动')
  } finally {
    clearTimeout(timer)
  }
  let json = null
  try {
    json = await res.json()
  } catch {
    /* 非JSON响应 */
  }
  if (!res.ok || !json) {
    throw new Error((json && (json.msg || json.error)) || `票据入库失败(${res.status})`)
  }
  // 兼容{code,msg,data}与直接返回字段两种形态
  if (json.code !== undefined) {
    if (json.code !== 200) throw new Error(json.msg || `票据入库失败(${json.code})`)
    return json.data
  }
  return json
}

export const api = {
  // 票据
  listReceipts: () => request('/api/receipts'),
  createReceipt: (data) => request('/api/receipts', { method: 'POST', body: data }),
  deleteReceipt: (id) => request(`/api/receipts/${id}`, { method: 'DELETE' }),
  // 费用清单
  listLists: () => request('/api/lists'),
  getList: (id) => request(`/api/lists/${id}`),
  createList: (data) => request('/api/lists', { method: 'POST', body: data }),
  // 确认导出（草稿→锁定+下载Excel）；重复导出（已锁定清单任意状态）
  exportList: (id) => download(`/api/lists/${id}/export`, 'POST'),
  reexportList: (id) => download(`/api/lists/${id}/export`),
  // 解散清单（票据解锁回可修改）
  dissolveList: (id, operator) => request(`/api/lists/${id}/dissolve`, { method: 'POST', body: { operator } }),
  // OCR识别（服务端落图+转发8080核心要素提取，失败返回对应错误信息；超时60s）
  recognize: (data) => request('/api/ocr/recognize', { method: 'POST', body: data, timeout: 60000 }),
  // 确认核算云端入库（8080 /invoice/receipt，Bearer token直连；疑似重复时暂不入库返回need_confirm，确认后带confirm_duplicate重提才落库）
  submitReceipt: (data) => requestInvoice('/invoice/receipt', { body: data }),
  // 演示数据重置
  resetDemo: () => request('/api/reset-demo', { method: 'POST' }),
  // 汇率查询（按国家+票据日期，后端自动回退最近一期已发布值；返回{currency,rate,rate_date,source,quote_type,fallback_days}）
  getFxRate: (params) => request(`/api/fx/rate?${new URLSearchParams(params)}`),
  // 汇率档案列表（按国家浏览历史记录；date可选精确过滤某天生效记录）
  listFxRates: (params) => request(`/api/fx/rates?${new URLSearchParams(params)}`),
}
