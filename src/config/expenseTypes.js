// 消费类型固定 6 类，key 供页面使用，code 是落库枚举，与 BIP 保持一致
// 本地识别服务把 lodging/meal 归到住宿/生活费，其余走通用要素提取
// icon 用于 ActionSheet 与表单展示，badge 为对应徽章样式类名
export const EXPENSE_TYPES = [
  { key: 'lodging', label: '住宿费', code: 'ACCOMMODATION', icon: '🏨', badge: 'primary' },
  { key: 'transport', label: '交通费', code: 'TRANSPORT', icon: '🚕', badge: 'warning' },
  { key: 'living', label: '生活费', code: 'LIVING', icon: '🍽️', badge: 'success' },
  { key: 'material', label: '材料费', code: 'MATERIAL', icon: '🔩', badge: 'gray' },
  { key: 'communication', label: '通讯费', code: 'COMMUNICATION', icon: '📱', badge: 'purple' },
  { key: 'other', label: '其它', code: 'OTHER', icon: '🧾', badge: 'gray' },
]

// meal 是旧演示数据里的餐饮费，归到生活费
export const typeInfo = (key) =>
  EXPENSE_TYPES.find((t) => t.key === key) ||
  (key === 'meal' ? EXPENSE_TYPES[2] : EXPENSE_TYPES[5])

// ActionSheet 点选项（与出差国家选择同款交互，类型多时不挤占表单）
export const typeActions = EXPENSE_TYPES.map((t) => ({
  key: t.key,
  name: `${t.icon} ${t.label}`,
}))
