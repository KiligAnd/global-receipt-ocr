// 主要人员：业务员手工填写的名单，统一成“顿号分隔 + 去重人数”
// 顿号/中英文逗号/分号/空格都当作分隔符，空值返回 null 表示未填
export function normalizeParticipants(value) {
  const raw = String(value || '').trim()
  if (!raw) return { text: null, count: null }
  const names = [...new Set(raw.split(/[、,，;；\s]+/).map((s) => s.trim()).filter(Boolean))]
  return { text: names.join('、'), count: names.length }
}
