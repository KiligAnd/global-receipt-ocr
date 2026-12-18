// 浏览器直连 BIP 网关：access_token 的获取、缓存与失效清理
// 令牌接口、appKey、appSecret 全部来自前端环境变量（仅测试环境使用，密钥会打进前端包）
const STORAGE_KEY = 'ocr_access_token'
// 提前 2 分钟过期，避免请求途中令牌失效
const REFRESH_AHEAD_SECONDS = 120

const TOKEN_URL = String(import.meta.env.VITE_TOKEN_URL || '').trim()
const APP_KEY = String(import.meta.env.VITE_TOKEN_APP_KEY || '').trim()
const APP_SECRET = String(import.meta.env.VITE_TOKEN_APP_SECRET || '').trim()

// 令牌接口必须走同源路径：开发由 vite proxy 转发、生产由 nginx 反代
// 网关对带 Origin 的跨域请求直接返回 403，所以不能直接请求绝对地址
function sameOriginPath(url) {
  try {
    const parsed = new URL(url, window.location.origin)
    return `${parsed.pathname}${parsed.search}`
  } catch {
    return url
  }
}

let cachedToken = ''
let cachedExpireAt = 0
let fetching = null

function readStored() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (raw && raw.token && Number(raw.expireAt) > Date.now()) return raw
  } catch {
    // 本地缓存损坏时忽略，重新获取
  }
  return null
}

function saveToken(token, expireAt) {
  cachedToken = token
  cachedExpireAt = expireAt
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ token, expireAt }))
  } catch {
    // 存储不可用时只保留内存缓存
  }
}

// 兼容两种令牌返回：{success, access_token, expiresIn} 与 {code:'200'/'00000', data:{access_token, expiresIn}}
function parseTokenResponse(text) {
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // 非 JSON 交给下面统一报错
  }
  if (!json) throw new Error(`获取令牌失败：${text ? text.slice(0, 100) : '响应为空'}`)

  const data = json.data && typeof json.data === 'object' ? json.data : json
  const token = data.access_token || data.accessToken || ''
  if (!token) throw new Error(json.message || json.msg || '获取令牌失败：响应中没有 access_token')

  const seconds = Number(data.expiresIn ?? data.expire ?? json.expiresIn ?? 7200)
  return { token, expireSeconds: Number.isFinite(seconds) ? seconds : 7200 }
}

// 取令牌：内存缓存 → 本地缓存 → 接口获取（并发请求共用同一个 Promise）
export async function ensureToken() {
  if (cachedToken && Date.now() < cachedExpireAt) return cachedToken

  const stored = readStored()
  if (stored) {
    cachedToken = stored.token
    cachedExpireAt = stored.expireAt
    return cachedToken
  }

  if (fetching) return fetching
  if (!TOKEN_URL || !APP_KEY || !APP_SECRET) {
    throw new Error('未配置 VITE_TOKEN_URL / VITE_TOKEN_APP_KEY / VITE_TOKEN_APP_SECRET')
  }

  fetching = (async () => {
    const tokenPath = sameOriginPath(TOKEN_URL)
    const sep = tokenPath.includes('?') ? '&' : '?'
    const res = await fetch(`${tokenPath}${sep}appKey=${encodeURIComponent(APP_KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appKey: APP_KEY, appSecret: APP_SECRET }),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`获取令牌失败(${res.status})：${text.slice(0, 100)}`)

    const { token, expireSeconds } = parseTokenResponse(text)
    const ttlSeconds = Math.max(60, expireSeconds - REFRESH_AHEAD_SECONDS)
    saveToken(token, Date.now() + ttlSeconds * 1000)
    return token
  })().finally(() => {
    fetching = null
  })

  return fetching
}

export function clearTokenCache() {
  cachedToken = ''
  cachedExpireAt = 0
  fetching = null
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 存储不可用时忽略
  }
}

// 同步读取当前可用令牌：只查缓存不发起请求，用于拼图片/导出这类同步 URL
export function peekToken() {
  if (cachedToken && Date.now() < cachedExpireAt) return cachedToken
  const stored = readStored()
  if (!stored) return ''
  cachedToken = stored.token
  cachedExpireAt = stored.expireAt
  return cachedToken
}
