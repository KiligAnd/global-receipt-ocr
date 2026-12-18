// 消费类型固定 6 类，这里是全项目唯一的类型字典：key 供页面使用，code 是落库枚举，与 BIP 保持一致
// 本地识别服务把 lodging/meal 归到住宿/生活费，其余走通用要素提取
// icon 用于 ActionSheet 与表单展示（生活费按产品规范用购物袋），badge 为对应徽章样式类名
export const EXPENSE_TYPES = [
  { key: 'lodging', label: '住宿费', code: 'ACCOMMODATION', icon: '🏨', badge: 'primary' },
  { key: 'transport', label: '交通费', code: 'TRANSPORT', icon: '🚕', badge: 'warning' },
  { key: 'living', label: '生活费', code: 'LIVING', icon: '🛒', badge: 'success' },
  { key: 'material', label: '材料费', code: 'MATERIAL', icon: '🔩', badge: 'gray' },
  { key: 'communication', label: '通讯费', code: 'COMMUNICATION', icon: '📱', badge: 'purple' },
  { key: 'other', label: '其它', code: 'OTHER', icon: '🧾', badge: 'gray' },
]

// meal 是旧演示数据里的餐饮费，归到生活费
export const typeInfo = (key) =>
  EXPENSE_TYPES.find((t) => t.key === key) ||
  (key === 'meal' ? EXPENSE_TYPES[2] : EXPENSE_TYPES[5])

const RULES_BY_CODE = {
  YZ050: ['TRAVEL', '交通费'],
  YZ005: ['TRAVEL', '杂费'],
  YZ023: ['TRAVEL', '杂费'],
  YZ021: ['TRAVEL', '住宿费'],
  YZ001: ['TRAVEL', '生活费'],
  YZ017: ['TRAVEL', '交通费'],
  YZ003: ['TRAVEL', '交通费'],
  YZ002: ['TRAVEL', '住宿费'],
  IC002: ['TRAVEL', '交通费'],
  IC003: ['TRAVEL', '交通费'],
  IC005: ['TRAVEL', '交通费'],
  IC006: ['TRAVEL', '交通费'],
  IC007: ['TRAVEL', '杂费'],
  YZ062: ['TRAVEL', '交通费'],
  YZ028: ['PRIVATE', '材料费'],
  YZ029: ['PRIVATE', '材料费'],
  YZ027: ['PRIVATE', '材料费'],
  YZ035: ['PRIVATE', '材料费'],
}

const RULES_BY_NAME = {
  燃油: ['TRAVEL', '交通费'],
  通讯: ['TRAVEL', '杂费'],
  服务: ['TRAVEL', '杂费'],
  房租装修: ['TRAVEL', '住宿费'],
  餐饮: ['TRAVEL', '生活费'],
  用车: ['TRAVEL', '交通费'],
  交通: ['TRAVEL', '交通费'],
  住宿: ['TRAVEL', '住宿费'],
  '停车（非中国大陆）': ['TRAVEL', '交通费'],
  '租车（非中国大陆）': ['TRAVEL', '交通费'],
  '出租车（非中国大陆）': ['TRAVEL', '交通费'],
  '高速费（非中国大陆）': ['TRAVEL', '交通费'],
  '运费（非中国大陆）': ['TRAVEL', '杂费'],
  市内交通费: ['TRAVEL', '交通费'],
  工具材料: ['PRIVATE', '材料费'],
  劳保用品: ['PRIVATE', '材料费'],
  广告会展: ['PRIVATE', '材料费'],
  其他: ['PRIVATE', '材料费'],
}

const RULES_BY_CATEGORY = {
  lodging: ['TRAVEL', '住宿费'],
  meal: ['TRAVEL', '生活费'],
  transport: ['TRAVEL', '交通费'],
  communication: ['TRAVEL', '杂费'],
  living: ['TRAVEL', '生活费'],
  material: ['PRIVATE', '材料费'],
  other: ['TRAVEL', '杂费'],
}

export const CATEGORY_DEFAULT_CODE = {
  lodging: 'YZ002',
  meal: 'YZ001',
  living: 'YZ001',
  transport: 'YZ003',
  material: 'YZ028',
  communication: 'YZ005',
  other: 'YZ035',
}

export function consumptionRule(code, name, category) {
  const normalizedCode = String(code || '').trim().toUpperCase()
  const normalizedName = String(name || '').trim()
  const normalizedCategory = String(category || 'other').trim().toLowerCase()
  return RULES_BY_CODE[normalizedCode] ||
    RULES_BY_NAME[normalizedName] ||
    RULES_BY_CATEGORY[normalizedCategory] ||
    RULES_BY_CATEGORY.other
}

export function normalizeConsumptionCatalog(raw) {
  const types = (Array.isArray(raw?.types) ? raw.types : []).map((item) => {
    const code = String(item.code || '').trim().toUpperCase()
    const name = String(item.name || '').trim()
    const category = String(item.modelCategory || item.model_category || item.category || 'other').toLowerCase()
    const [bizType, group] = consumptionRule(code, name, category)
    return {
      code,
      value: name,
      label: name,
      category,
      countryScope: String(item.countryScope || item.country_scope || 'ALL').toUpperCase(),
      bizType,
      group,
    }
  }).filter((item) => item.value)

  const bizTypes = (Array.isArray(raw?.bizTypes) ? raw.bizTypes : []).map((item) => ({
    code: item.code,
    name: item.name,
    bipName: item.expenseList || item.expense_list || item.bipName || item.name,
  }))

  return { types, bizTypes }
}
