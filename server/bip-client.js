// BIP 适配器
// 调用顺序固定：先上传发票 → 再建账单 → 最后建报销单
// 未配置 BIP_BASE_URL 时走本地模拟，便于联调与演示；配了就走真实 HTTP
// 真实环境的接口路径以 BIP 发布的文档为准，这里只约定入参与返回值形状

const BASE_URL = process.env.BIP_BASE_URL || ''
const TOKEN = process.env.BIP_TOKEN || ''
const MOCK = !BASE_URL

// 模拟环境下的单据存储：删除时用来判断“单据不存在视为成功”
const mockStore = new Map()
let mockSeq = 0

function nextMockId(prefix) {
  mockSeq += 1
  return `${prefix}-${String(mockSeq).padStart(6, '0')}`
}

export function isMockMode() {
  return MOCK
}

async function post(path, payload) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON 返回按失败处理 */ }
  if (!res.ok || !json || json.success === false) {
    const err = new Error(json?.message || json?.msg || `BIP 接口失败(HTTP ${res.status})`)
    err.code = json?.code || `HTTP_${res.status}`
    throw err
  }
  return json.data
}

// ===== 发票 =====
// 入参：清单号、票据号、票面发票号、金额（最小单位）、币种
// 返回：{ id, no }
export async function uploadInvoice(payload) {
  if (MOCK) {
    const id = nextMockId('MOCK-INV')
    mockStore.set(id, { type: 'invoice' })
    return { id, no: payload.invoiceNo || `INV-${id.slice(-6)}` }
  }
  return post('/invoice/save', payload)
}

// ===== 账单 =====
// 入参：清单号、票据号、外部来源号、发票主键、金额、币种、明细行
// 明细行：{ name, quantity, unit, unitPrice, amount }
// 返回：{ id, no, detailIds: [] }
export async function createBill(payload) {
  if (MOCK) {
    const id = nextMockId('MOCK-BILL')
    mockStore.set(id, { type: 'bill' })
    const detailIds = (payload.details || []).map(() => nextMockId('MOCK-BD'))
    return { id, no: `BL-${id.slice(-6)}`, detailIds }
  }
  return post('/bill/save', payload)
}

// ===== 报销单 =====
// 入参：清单号、外部来源号、金额、币种、账单列表、出差信息
// 返回：{ id, no }
export async function createReport(payload) {
  if (MOCK) {
    const id = nextMockId('MOCK-RPT')
    mockStore.set(id, { type: 'report' })
    return { id, no: `RP-${id.slice(-6)}` }
  }
  return post('/report/save', payload)
}

// ===== 删除（收回）=====
// 单据不存在视为已删除，返回 success，保证收回可重试
export async function deleteReport(bipId) {
  if (!bipId) return { deleted: true }
  if (MOCK) {
    const existed = mockStore.delete(bipId)
    return { deleted: true, existed }
  }
  return post('/report/delete', { id: bipId }).catch((e) => {
    if (/不存在|NOT_FOUND|404/i.test(`${e.code} ${e.message}`)) return { deleted: true, existed: false }
    throw e
  })
}

export async function deleteBill(bipId) {
  if (!bipId) return { deleted: true }
  if (MOCK) {
    const existed = mockStore.delete(bipId)
    return { deleted: true, existed }
  }
  return post('/bill/delete', { id: bipId }).catch((e) => {
    if (/不存在|NOT_FOUND|404/i.test(`${e.code} ${e.message}`)) return { deleted: true, existed: false }
    throw e
  })
}

// ===== 反查（重试前先查后动）=====
// 真实环境按外部来源号查询，模拟环境返回空表示没有残留
export async function findReportByRef(externalRef) {
  if (MOCK) return null
  return post('/report/find', { externalRef })
}

export async function findBillByRef(externalRef) {
  if (MOCK) return null
  return post('/bill/find', { externalRef })
}
