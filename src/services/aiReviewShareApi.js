// AI 辅助审核分享接口：复用网关请求封装，自动带 access_token 与令牌失效重试
import { gatewayRequest } from './gateway'

const REVOKE_STORAGE_KEY = 'ai_review_revoke_tokens'

// 创建分享：后端按票据ID自己组装内容并取票据归属人，前端只传票据ID和可选标题
// 返回 { shareId, url, shortUrl, expiresAt, payloadSize }
export async function publishAiReviewShare({ receiptId, title }) {
  return gatewayRequest('/api/ai-review/share/create', {
    method: 'POST',
    body: { receiptId, title },
  })
}

// 查某张票据当前有效的分享链接：先查再建，避免每次点击都作废财务手里的旧链接
// 返回 { shareId, shortUrl, expiresAt }；没有有效链接时抛 404
export async function getAiReviewLink(receiptId) {
  return gatewayRequest(`/api/ai-review/share/by-receipt/${encodeURIComponent(receiptId)}`)
}

// 公开读取分享 payload（后端直接返回快照对象）
export async function getAiReviewShare(id) {
  return gatewayRequest(`/api/ai-review/share/${encodeURIComponent(id)}`)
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
