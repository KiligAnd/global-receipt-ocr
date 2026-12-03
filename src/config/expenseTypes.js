// 费用类型枚举（BR-102）：
// lodging/meal/transport/material 对接8080接口枚举；
// communication通讯费、living生活费为本地扩展类型（8080四选一不支持，映射为MEAL，与server/routes/ocr.js FEE_TYPE_CODE一致）；
// other其它费：8080 feeType=OTHER
// code：8080接口枚举（/invoice/extract的feeType与/invoice/receipt的expense_type共用）
// icon用于ActionSheet点选项与表单展示，badge为对应徽章样式类名
export const EXPENSE_TYPES = [
  { key: 'lodging', label: '住宿费', code: 'LODGING', icon: '🏨', badge: 'primary' },
  { key: 'meal', label: '餐饮费', code: 'MEAL', icon: '🍽️', badge: 'success' },
  { key: 'transport', label: '交通费', code: 'TRANSPORT', icon: '🚕', badge: 'warning' },
  { key: 'material', label: '材料费', code: 'MATERIAL', icon: '🔩', badge: 'gray' },
  { key: 'communication', label: '通讯费', code: 'MEAL', icon: '📱', badge: 'purple' },
  { key: 'living', label: '生活费', code: 'MEAL', icon: '🛒', badge: 'purple' },
  { key: 'other', label: '其它', code: 'OTHER', icon: '🧾', badge: 'gray' },
]

export const typeInfo = (key) => EXPENSE_TYPES.find((t) => t.key === key) || EXPENSE_TYPES[3]

// ActionSheet 点选项（与出差国家选择同款交互，类型多时不挤占表单）
export const typeActions = EXPENSE_TYPES.map((t) => ({
  key: t.key,
  name: `${t.icon} ${t.label}`,
}))
