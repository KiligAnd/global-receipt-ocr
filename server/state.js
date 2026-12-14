// 状态机：所有状态变更必须走这里
// 好处：非法转换能在测试里穷举，不会散落在各个路由的 if 判断中

const TRANSITIONS = {
  // 票据：识别链路 → 确认 → 入单后锁定
  receipt: {
    queued: ['recognizing', 'failed'],
    recognizing: ['pending', 'queued', 'failed'],
    failed: ['queued'],
    pending: ['confirmed'],
    // confirmed 自环：已确认但未入清单的票据允许再次修改（重新核算）
    confirmed: ['used', 'confirmed'],
    used: ['confirmed'],
  },
  // 清单：草稿 → 待审核 → 通过/驳回；通过后进入推送（本期不实现）
  list: {
    draft: ['pending_review'],
    pending_review: ['approved', 'rejected', 'draft'],
    approved: ['pending_review', 'pushing'],
    rejected: ['pending_review'],
    pushing: ['pushed', 'approved'],
    pushed: [],
  },
  // 行程：进行中 → 已组单 → 已推送；任意状态可归档
  trip: {
    active: ['grouped', 'archived'],
    grouped: ['pushed', 'archived'],
    pushed: ['archived'],
    archived: [],
  },
}

export function canTransition(entity, from, to) {
  const map = TRANSITIONS[entity]
  if (!map) return false
  return (map[from] || []).includes(to)
}

// 非法转换直接抛错，带 code 便于路由层转成 409
export function assertTransition(entity, from, to) {
  if (canTransition(entity, from, to)) return
  const err = new Error(`状态不允许从 ${from} 变为 ${to}`)
  err.code = 'INVALID_TRANSITION'
  err.status = 409
  throw err
}

// 供测试与前端使用：列出所有合法去向
export function nextStates(entity, from) {
  return TRANSITIONS[entity]?.[from] || []
}
