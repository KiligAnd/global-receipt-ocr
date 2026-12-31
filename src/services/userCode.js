// 用入口带回的临时 code 换取当前登录人信息
// 接口：GET /iuap-api-gateway/yonbip/digitalModel/userCode/getByCode?access_token=..&code=..
// 注意：code 是一次性临时凭证，调用成功即失效，所以这里不缓存、不自动重试
import { ensureToken } from './token'

// 开放 API 不带租户与业务前缀，与业务网关（/iuap-api-gateway/{租户}/ocr/receipt）是两条路径
// 默认走同源代理；如果部署环境前缀不同，用 VITE_OPEN_API_BASE 覆盖
const OPEN_API_BASE = String(import.meta.env.VITE_OPEN_API_BASE || '/iuap-api-gateway').replace(/\/$/, '')
const USER_CODE_PATH = '/yonbip/digitalModel/userCode/getByCode'

// 接口成功判定：文档用 code=200，但平台部分接口会返回 success 或 '00000'，一并兼容
function isSuccess(json) {
  if (!json) return false
  if (json.success === true) return true
  return json.code === 200 || json.code === '200' || json.code === '00000'
}

export async function fetchUserByLoginCode(code) {
  const loginCode = String(code || '').trim()
  if (!loginCode) throw new Error('缺少登录 code')

  const accessToken = await ensureToken()
  const query = new URLSearchParams({ access_token: accessToken, code: loginCode })
  const res = await fetch(`${OPEN_API_BASE}${USER_CODE_PATH}?${query.toString()}`)

  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // 非 JSON 响应交给下面统一报错
  }
  if (!json) throw new Error(`获取用户信息失败(${res.status})：${text ? text.slice(0, 100) : '响应为空'}`)
  if (!isSuccess(json)) throw new Error(json.message || `获取用户信息失败(${res.status})`)

  const data = json.data || {}
  // mobile 文档说明"根据客户端密钥加密，可能为空"，原样返回，是否可用由调用方判断
  return {
    userId: data.userId || '',
    mobile: data.mobile || '',
    email: data.email || '',
    tenantId: data.tenantId || '',
    ts: data.ts || '',
  }
}

// 手机号看起来是否可直接使用：为空、带非数字字符、长度异常都算不可用
export function isMobileUsable(mobile) {
  const value = String(mobile || '').trim()
  return /^1\d{10}$/.test(value)
}
