// BIP 网关直连：前端仍请求 /api/**，由本进程代管应用密钥并附加令牌。
// 仅在 ERP_MODE=1 时挂载；白名单外的路径交回本地演示接口。
import { Router } from 'express'
import crypto from 'node:crypto'
import { loadEnv } from './env.js'

// 模块在 index.js 执行 loadEnv 之前加载，这里先补一次
loadEnv()

const GATEWAY = (process.env.BIP_GATEWAY || 'https://test-bip.cei1958.com').replace(/\/$/, '')
const TENANT = process.env.BIP_TENANT || ''
const APP_KEY = process.env.BIP_APP_KEY || ''
const APP_SECRET = process.env.BIP_APP_SECRET || ''
const USER_TOKEN = (process.env.BIP_USER_TOKEN || '').trim()
const TOKEN_URL = (process.env.BIP_TOKEN_URL || '').trim()
const TIMEOUT = Number(process.env.BIP_TIMEOUT || 60000)

const ALLOW = [
  /^\/api\/health$/,
  /^\/api\/me$/,
  /^\/api\/meta\/(expense-types|currencies|reimburse-types|countries|exchange-rate)$/,
  /^\/api\/receipts$/,
  /^\/api\/receipts\/[^/]+$/,
  /^\/api\/receipts\/[^/]+\/confirm$/,
  /^\/api\/receipts\/[^/]+\/ocr-result$/,
  /^\/api\/receipts\/[^/]+\/trip$/,
  /^\/api\/receipts\/[^/]+\/retry$/,
  /^\/api\/receipts\/[^/]+\/history$/,
  /^\/api\/receipts\/delete$/,
  /^\/api\/files\/[^/]+$/,
  /^\/api\/trips$/,
  /^\/api\/trips\/create$/,
  /^\/api\/trips\/[^/]+$/,
  /^\/api\/trips\/[^/]+\/(update|delete)$/,
  /^\/api\/trips\/[^/]+\/(archive|lists|receipts)$/,
  /^\/api\/trips\/[^/]+\/receipts\/[^/]+$/,
  /^\/api\/lists$/,
  /^\/api\/lists\/create$/,
  /^\/api\/lists\/[^/]+$/,
  /^\/api\/lists\/[^/]+\/(update|delete)$/,
  /^\/api\/lists\/[^/]+\/(push|push-status|ai-check|export)$/,
]

let tokenCache = { token: '', expireAt: 0 }

function cacheToken(token, expire) {
  const seconds = Number(expire || 7200)
  tokenCache = { token, expireAt: Date.now() + Math.max(60, seconds - 120) * 1000 }
}

async function tokenByApi() {
  if (!APP_KEY || !APP_SECRET) throw new Error('缺少 BIP_APP_KEY 或 BIP_APP_SECRET')
  const sep = TOKEN_URL.includes('?') ? '&' : '?'
  const r = await fetch(
    TOKEN_URL + sep + 'appKey=' + encodeURIComponent(APP_KEY),
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appKey: APP_KEY, appSecret: APP_SECRET }),
      signal: AbortSignal.timeout(TIMEOUT),
    },
  )
  const body = await r.text()
  let json = null
  try { json = JSON.parse(body) } catch { /* 非 JSON 交给下方报错 */ }
  const token = json?.access_token
  if (!json?.success || !token) {
    throw new Error('换取应用令牌失败: ' + (json?.message || body.slice(0, 120)))
  }
  cacheToken(token, json.expiresIn)
  return token
}

async function tokenBySelfApp() {
  const params = { appKey: APP_KEY, timestamp: String(Date.now()) }
  const payload = Object.keys(params).sort().map((k) => k + params[k]).join('')
  params.signature = crypto.createHmac('sha256', APP_SECRET).update(payload, 'utf8').digest('base64')
  const qs = Object.keys(params).map((k) => k + '=' + encodeURIComponent(params[k])).join('&')
  const r = await fetch(
    GATEWAY + '/iuap-api-auth/open-auth/selfAppAuth/getAccessToken?' + qs,
    { signal: AbortSignal.timeout(TIMEOUT) },
  )
  const body = await r.text()
  let json = null
  try { json = JSON.parse(body) } catch { /* 非 JSON 交给下方报错 */ }
  const token = json?.data?.access_token
  if (!token) throw new Error('换取应用令牌失败: ' + body.slice(0, 120))
  cacheToken(token, json.data.expire)
  return token
}

async function appToken() {
  if (tokenCache.token && Date.now() < tokenCache.expireAt) return tokenCache.token
  return TOKEN_URL ? tokenByApi() : tokenBySelfApp()
}

function normalizeUserToken(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  return raw.replace(/^Bearer\s+/i, '').trim()
}

function cookieValue(req, name) {
  const raw = req.header('cookie') || ''
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() !== name) continue
    const value = part.slice(eq + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return ''
}

// 用户令牌优先取当前请求：Header → Query → Cookie，取不到再回退本地环境变量
function userTokenOf(req) {
  const fromHeader = normalizeUserToken(req.header('yht_access_token') || req.header('x-yht-access-token'))
  if (fromHeader) return fromHeader
  const fromQuery = normalizeUserToken(req.query?.yht_access_token)
  if (fromQuery) return fromQuery
  const fromCookie = normalizeUserToken(cookieValue(req, 'yht_access_token'))
  if (fromCookie) return fromCookie
  return normalizeUserToken(USER_TOKEN)
}

// 网关按路径文本判重，编辑接口对外加 /update 后缀
function targetPath(method, pathname) {
  if (method === 'PUT' && /^\/api\/receipts\/[^/]+$/.test(pathname)) return pathname + '/update'
  return pathname
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

// 网关出错时外层会包成 {code,message}，这里统一成前端认识的错误包
function normalize(body, status) {
  let json = null
  try { json = JSON.parse(body) } catch { /* 非 JSON */ }
  if (!json) {
    return { success: false, error: { code: 'GATEWAY_ERROR', message: '网关返回非 JSON 响应(' + status + ')' } }
  }
  if (json.success !== undefined) return json
  if (json.code === 200 || json.code === '200') {
    return { success: true, data: json.data ?? null, error: null }
  }
  const message = json.message || json.msg || ('网关请求失败(' + status + ')')
  return { success: false, error: { code: json.errorCode || json.code || 'GATEWAY_ERROR', message } }
}

async function forward(req, res) {
  // 挂载在 /api 下时 req.url 已去掉前缀，用 originalUrl 还原完整路径
  const url = new URL(req.originalUrl, 'http://local')
  const path = targetPath(req.method, url.pathname)
  url.searchParams.set('access_token', await appToken())
  const userToken = userTokenOf(req)
  if (userToken) url.searchParams.set('yht_access_token', userToken)
  else url.searchParams.delete('yht_access_token')

  const headers = { host: new URL(GATEWAY).host }
  const contentType = req.header('content-type')
  if (contentType) headers['content-type'] = contentType
  const ifMatch = req.header('if-match')
  if (ifMatch) headers['if-match'] = ifMatch

  let body
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = contentType?.includes('multipart/form-data') ? await readRaw(req) : Buffer.from(JSON.stringify(req.body || {}))
    headers['content-length'] = String(body.length)
  }

  const r = await fetch(GATEWAY + '/iuap-api-gateway/' + TENANT + path + url.search, {
    method: req.method,
    headers,
    body,
    signal: AbortSignal.timeout(TIMEOUT),
  })
  // 原图是二进制，不能套 JSON 信封，直接透传
  const responseType = r.headers.get('content-type') || ''
  const isBinaryPath = path.indexOf('/api/files/') === 0
  if (isBinaryPath || !responseType.includes('json')) {
    const bytes = Buffer.from(await r.arrayBuffer())
    const headers = {
      'content-type': responseType || 'application/octet-stream',
      'content-length': bytes.length,
      'cache-control': 'private, max-age=3600',
    }
    const disposition = r.headers.get('content-disposition')
    if (disposition) headers['content-disposition'] = disposition
    res.writeHead(r.status, headers)
    res.end(bytes)
    return
  }

  const text = await r.text()
  const out = Buffer.from(JSON.stringify(normalize(text, r.status)))
  res.writeHead(r.status >= 400 && r.status !== 401 && r.status !== 409 && r.status !== 422 ? 502 : r.status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': out.length,
  })
  res.end(out)
}

const router = Router()

router.use(async (req, res, next) => {
  const pathname = new URL(req.originalUrl, 'http://local').pathname
  if (!ALLOW.some((re) => re.test(pathname))) return next()
  try {
    await forward(req, res)
  } catch (e) {
    const message = e?.name === 'TimeoutError' ? '网关请求超时' : e.message
    res.status(502).json({ success: false, error: { code: 'GATEWAY_ERROR', message } })
  }
})

export default router
