// 浏览器直连 BIP 网关的统一请求层（P0 起逐步替代原 BFF）
// 职责：拼网关地址、注入 access_token 与 ownerId、解析 BIP 信封、令牌失效重试一次
import { clearTokenCache, ensureToken, peekToken } from './token'
import { ownerStorage } from '@/utils/owner'

const GATEWAY_BASE = String(import.meta.env.VITE_GATEWAY_BASE || '').replace(/\/$/, '')
// 身份接口不带业务前缀：/iuap-api-gateway/{租户}/api/users/by-mobile
const IDENTITY_BASE = String(import.meta.env.VITE_IDENTITY_BASE || '').replace(/\/$/, '')

// 需要按用户隔离的接口：票据、行程、清单、文件与识别结果
const OWNER_PATH_RE = /^\/api\/(?:receipts|trips|lists|files|voucher\/recognition|voucher\/receipt|invoice\/receipt)([/?]|$)/
const TOKEN_ERROR_RE = /token|access_token|未授权|认证|过期|invalid|310036/i

// 新识别接口在网关上去掉了 /api 前缀：/api/voucher/* → /voucher/*，/api/invoice/* → /invoice/*
// 其余接口（票据、行程、清单、文件）保留 /api
function toGatewayPath(path) {
  if (path.startsWith('/api/voucher/')) return path.slice(4)
  if (path.startsWith('/api/invoice/')) return path.slice(4)
  return path
}

function buildUrl(base, path, params) {
  const query = new URLSearchParams(params).toString()
  if (!query) return `${base}${path}`
  return `${base}${path}${path.includes('?') ? '&' : '?'}${query}`
}

function makeError(json, status) {
  const raw = json && json.error
  const message =
    (raw && typeof raw === 'object' && raw.message) ||
    (typeof raw === 'string' && raw) ||
    (json && (json.message || json.msg)) ||
    `请求失败(${status})`
  const error = new Error(message)
  error.status = status
  error.code = (raw && typeof raw === 'object' && raw.code) || (json && json.code)
  return error
}

// BIP 信封有两种：{success,data} 与 {code:'200'|'00000',data}
// 注意：令牌失效时网关会用 HTTP 200 返回纯文本（例如「非法token」），必须按错误处理
function parseEnvelope(text, status) {
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // 非 JSON 响应
  }
  if (!json) {
    const message = String(text || '').trim()
    if (status >= 200 && status < 300 && !message) return null
    const error = new Error(message ? message.slice(0, 120) : `请求失败(${status})`)
    error.status = status
    throw error
  }

  const code = json.code
  const ok = json.success === true || code === 200 || code === '200' || code === '00000' || code === 0 || code === '0'
  if (!ok) throw makeError(json, status)

  const payload = 'data' in json ? json.data : json
  // 网关有时再包一层业务信封，拆到前端认识的 data
  if (payload && typeof payload === 'object' && typeof payload.success === 'boolean'
    && ('data' in payload || 'error' in payload)) {
    if (payload.success === false) throw makeError(payload, status)
    return payload.data
  }
  return payload
}

async function sendOnce(base, path, { method = 'GET', body, timeout, token, withOwner, ifMatch }) {
  const params = {}
  if (token) params.access_token = token
  if (withOwner) {
    const ownerId = ownerStorage.get()
    if (ownerId) params.ownerId = ownerId
  }

  const controller = new AbortController()
  const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null
  const headers = {}
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  if (body && !isFormData) headers['content-type'] = 'application/json'
  if (ifMatch != null) headers['If-Match'] = String(ifMatch)

  try {
    const res = await fetch(buildUrl(base, path, params), {
      method,
      headers,
      body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
      signal: controller.signal,
    })
    const text = await res.text()
    return parseEnvelope(text, res.status)
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('请求超时，请重试')
    throw e
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function isTokenError(error) {
  if (!error) return false
  if (error.status === 401 || error.status === 403) return true
  return TOKEN_ERROR_RE.test(`${error.code || ''} ${error.message || ''}`)
}

// 登录态彻底不可用：清掉 ownerId 回登录页，避免页面一直弹错误
function gotoLogin() {
  ownerStorage.clear()
  if (!location.hash.startsWith('#/login')) location.hash = '#/login'
}

// 令牌失效统一处理：清缓存、重取、只重试一次；重取后仍失败说明登录态失效
async function retryOnceOnTokenError(error, run) {
  if (!isTokenError(error)) throw error
  clearTokenCache()
  try {
    const freshToken = await ensureToken()
    return await run(freshToken)
  } catch (retryError) {
    if (!isTokenError(retryError)) throw retryError
    gotoLogin()
    throw new Error('登录状态已失效，请重新登录')
  }
}

// 业务接口：自动带 access_token；收据/行程/清单等再带 ownerId
export async function gatewayRequest(path, options = {}) {
  const target = toGatewayPath(path)
  const withOwner = options.withOwner ?? OWNER_PATH_RE.test(path)
  const retryOnTokenError = options.retryOnTokenError !== false
  const token = await ensureToken()
  try {
    return await sendOnce(GATEWAY_BASE, target, { ...options, token, withOwner })
  } catch (e) {
    if (!retryOnTokenError) {
      if (isTokenError(e)) clearTokenCache()
      throw e
    }
    return retryOnceOnTokenError(e, (freshToken) => sendOnce(GATEWAY_BASE, target, {
      ...options,
      token: freshToken,
      withOwner,
    }))
  }
}

// 身份接口：只带令牌，不带 ownerId（这一步就是用来换取 ownerId 的）
async function identityRequest(path, { method = 'POST', body } = {}) {
  const token = await ensureToken()
  try {
    return await sendOnce(IDENTITY_BASE, path, { method, body, token, withOwner: false })
  } catch (e) {
    return retryOnceOnTokenError(e, (freshToken) => sendOnce(IDENTITY_BASE, path, {
      method,
      body,
      token: freshToken,
      withOwner: false,
    }))
  }
}

// 手机号登录：换到 ownerId 与用户资料后落本地，后续请求自动按该用户隔离
export async function loginByMobile(mobile) {
  const phone = String(mobile || '').trim()
  if (!/^1\d{10}$/.test(phone)) throw new Error('请输入 11 位手机号')

  const data = await identityRequest('/api/users/by-mobile', { body: { mobile: phone } })
  const profile = data || {}
  const ownerId = profile.ownerId ?? profile.owner_id ?? profile.id
  if (!ownerId) throw new Error('该手机号暂无用户信息，请联系管理员开通')

  ownerStorage.set(String(ownerId))
  ownerStorage.setMobile(phone)
  ownerStorage.setProfile(profile)
  return profile
}

export function currentOwnerId() {
  return ownerStorage.get()
}

export function logoutOwner() {
  ownerStorage.clear()
}

// 给地址补上令牌与 ownerId：图片、下载这类无法带 Header 的请求只能走 query
function appendAuthParams(url, withOwner = true) {
  const params = {}
  const token = peekToken()
  if (token) params.access_token = token
  if (withOwner) {
    const ownerId = ownerStorage.get()
    if (ownerId) params.ownerId = ownerId
  }
  return buildUrl('', url, params)
}

// 同步拼网关地址：接口返回的 /api/files/xxx、/api/voucher/... 统一补成完整路径并带令牌
// 只读当前缓存的令牌，列表/详情请求完成后缓存一定已就绪
export function gatewayUrl(path) {
  return appendAuthParams(buildUrl(GATEWAY_BASE, toGatewayPath(path), {}), OWNER_PATH_RE.test(path))
}

// 图片地址解析：绝对地址与 dataURL 原样返回，其余按网关基址补全
export function resolveGatewayUrl(url) {
  if (!url) return ''
  if (/^(https?:\/\/|data:|blob:)/i.test(url)) return url
  if (url.startsWith('/iuap-api-gateway/')) return appendAuthParams(url)
  if (url.startsWith('/api/')) return gatewayUrl(url)
  return url
}

// 开发期免登录：VITE_DEV_BYPASS_AUTH=true 时用默认手机号自动换 ownerId
// 只在没有本地 ownerId 时执行一次，失败仍回落到登录页
const DEV_BYPASS_AUTH = import.meta.env.VITE_DEV_BYPASS_AUTH === 'true'
let devLoginPromise = null

export async function tryDevAutoLogin() {
  if (!DEV_BYPASS_AUTH) return false
  const mobile = String(import.meta.env.VITE_OWNER_MOBILE || '').trim()
  if (!mobile) return false
  if (!devLoginPromise) {
    devLoginPromise = loginByMobile(mobile).then(() => true).catch(() => false)
  }
  return devLoginPromise
}
