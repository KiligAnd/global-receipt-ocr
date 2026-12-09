// 审计留痕：所有字段级变更、归集、审核、导出都写这里
// 一条记录只描述一个字段的前后值，便于事后回答“这个金额是谁从多少改成多少的”

import { randomUUID } from 'node:crypto'
import { DEFAULT_OWNER_ID } from './constants.js'

// 当前操作人：优先取请求头 x-actor（接入鉴权后由网关写入）
// 演示态没有登录，统一落到演示业务员
export function resolveActor(db, req) {
  const id = req?.header?.('x-actor') || DEFAULT_OWNER_ID
  const user = db.prepare('SELECT id, name, role FROM users WHERE id = ?').get(id)
  if (user) return user
  return { id: DEFAULT_OWNER_ID, name: '演示用户', role: 'staff' }
}

export function writeAudit(db, entry) {
  const ins = db.prepare(`
    INSERT INTO audit_log (id, ts, actor_id, entity, entity_id, entity_num, action,
      field, before, after, source, extra, request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  ins.run(
    randomUUID(),
    entry.ts || Date.now(),
    entry.actorId || null,
    entry.entity,
    entry.entityId,
    entry.entityNum || null,
    entry.action,
    entry.field || null,
    entry.before == null ? null : String(entry.before),
    entry.after == null ? null : String(entry.after),
    entry.source || null,
    entry.extra == null ? null : JSON.stringify(entry.extra),
    entry.requestId || null,
  )
}

// 对比新旧值，逐字段写留痕
// sources 由前端提交（ai / manual_input / manual_edit），服务端只做兜底推断
// 返回值：真正发生变化的字段名数组，供调用方判断是否需要重算
export function auditFieldChanges(db, { actorId, entity, entityId, entityNum, before, after, sources = {}, action }) {
  const changed = []
  for (const key of Object.keys(after)) {
    const oldValue = before[key]
    const newValue = after[key]
    // 数值与字符串统一转成字符串比较，避免 1 与 '1' 被当成变化
    if (String(oldValue ?? '') === String(newValue ?? '')) continue
    changed.push(key)
    writeAudit(db, {
      actorId,
      entity,
      entityId,
      entityNum,
      action,
      field: key,
      before: oldValue,
      after: newValue,
      source: sources[key] || 'manual_edit',
    })
  }
  return changed
}
