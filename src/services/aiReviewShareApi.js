// AI 辅助审核分享接口：只走 8080 分享服务，不影响其他测试环境接口
// 其他票据、行程、清单、OCR 请求仍由 services/api.js / gateway.js 发往测试环境

const BASE = String(import.meta.env.VITE_AI_REVIEW_BASE || '').replace(/\/$/, '')
const REVOKE_STORAGE_KEY = 'ai_review_revoke_tokens'

async function parseResponse(response) {
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // 非 JSON 响应按文本错误处理
  }

  const code = json && json.code
  const ok = response.ok && (code == null || code === 200 || code === '200')
  if (!ok) {
    const message = (json && (json.msg || json.message)) || `请求失败(${response.status})`
    const error = new Error(message)
    error.status = response.status
    error.code = code
    throw error
  }
  return json && 'data' in json ? json.data : json
}

// 创建分享：后端返回 { id, scope, shortUrl, revokeToken, reviewedAt, expiresAt }
export async function publishAiReviewShare({ scope, receiptId, listId, title, payload }) {
  const response = await fetch(`${BASE}/api/ai-review/shares`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope, receiptId, listId, title, payload }),
  })
  return parseResponse(response)
}

// 公开读取分享 payload
export async function getAiReviewShare(id) {
  const response = await fetch(`${BASE}/api/ai-review/shares/${encodeURIComponent(id)}`)
  return parseResponse(response)
}

// 撤回令牌只在创建时返回一次，按分享 ID 暂存，方便调试和后续加撤回入口
export function rememberRevokeToken(id, token) {
  if (!id || !token) return
  try {
    const map = JSON.parse(sessionStorage.getItem(REVOKE_STORAGE_KEY) || '{}')
    map[id] = token
    const keys = Object.keys(map)
    // 只保留最近 20 条，避免本地无限增长
    if (keys.length > 20) delete map[keys[0]]
    sessionStorage.setItem(REVOKE_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 本地存储不可用时忽略，不影响分享
  }
}
