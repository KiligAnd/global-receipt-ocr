// 消费类型字典（BIP 口径）
// 产品后端 /voucher/consumption-types 返回业务员能选的消费类型（中文名 + 模型类别 + 适用国家范围）
// 这里做三件事：拉取并缓存、服务不可用时用本地兜底、提供“名称 ↔ 模型类别”互查
// 说明：receipts.expense_type 存业务员选中的中文名；识别模型给的是 modelCategory 小写类别

// 地址在调用时再拼：env 文件是在服务启动后才加载的，模块初始化时读不到
function typesUrl() {
  const base = process.env.JAVA_URL || 'http://localhost:8080'
  return process.env.OCR_CONSUMPTION_TYPES_URL || `${base}/voucher/consumption-types`
}
const CACHE_TTL = 10 * 60 * 1000 // 10 分钟刷新一次，类型变更不频繁

// 本地兜底：与接口当前返回保持一致，保证 8080 不可用时下拉框不为空
const FALLBACK_TYPES = [
  { code: 'YZ050', name: '燃油', modelCategory: 'transport', countryScope: 'ALL' },
  { code: 'YZ005', name: '通讯', modelCategory: 'communication', countryScope: 'ALL' },
  { code: 'YZ023', name: '服务', modelCategory: 'other', countryScope: 'ALL' },
  { code: 'YZ021', name: '房租装修', modelCategory: 'lodging', countryScope: 'ALL' },
  { code: 'YZ001', name: '餐饮', modelCategory: 'meal', countryScope: 'ALL' },
  { code: 'YZ017', name: '用车', modelCategory: 'transport', countryScope: 'ALL' },
  { code: 'YZ003', name: '交通', modelCategory: 'transport', countryScope: 'ALL' },
  { code: 'YZ002', name: '住宿', modelCategory: 'lodging', countryScope: 'ALL' },
  { code: 'IC002', name: '停车（非中国大陆）', modelCategory: 'transport', countryScope: 'OVERSEAS' },
  { code: 'IC003', name: '租车（非中国大陆）', modelCategory: 'transport', countryScope: 'OVERSEAS' },
  { code: 'IC005', name: '出租车（非中国大陆）', modelCategory: 'transport', countryScope: 'OVERSEAS' },
  { code: 'IC006', name: '高速费（非中国大陆）', modelCategory: 'transport', countryScope: 'OVERSEAS' },
  { code: 'IC007', name: '运费（非中国大陆）', modelCategory: 'other', countryScope: 'OVERSEAS' },
  { code: 'YZ062', name: '市内交通费', modelCategory: 'transport', countryScope: 'ALL' },
  { code: 'YZ028', name: '工具材料', modelCategory: 'material', countryScope: 'ALL' },
  { code: 'YZ029', name: '劳保用品', modelCategory: 'material', countryScope: 'ALL' },
  { code: 'YZ027', name: '广告会展', modelCategory: 'material', countryScope: 'ALL' },
  { code: 'YZ035', name: '其他', modelCategory: 'other', countryScope: 'ALL' },
]

// 识别模型可能给出的类别（小写词表）
const MODEL_CATEGORIES = ['lodging', 'meal', 'transport', 'material', 'communication', 'living', 'other']

// ===== 报销归属规则：消费类型 → 报销类型（清单级）+ 模板大类（导出用） =====
// 编码优先（接口改名不影响），名称兜底；未登记的按 modelCategory 推导
export const BIZ_TYPES = [
  { code: 'TRAVEL', name: '差旅费', bipName: '差旅费用报销单' },
  { code: 'PRIVATE', name: '材料费', bipName: '报账单-对私' },
]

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

// 名称兜底：接口换编码时仍能正确归属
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

// 只能按模型类别兜底时的默认归属（历史数据/未登记类型）
const RULES_BY_CATEGORY = {
  lodging: ['TRAVEL', '住宿费'],
  meal: ['TRAVEL', '生活费'],
  transport: ['TRAVEL', '交通费'],
  communication: ['TRAVEL', '杂费'],
  living: ['TRAVEL', '生活费'],
  // other 类别下服务/运费属差旅、其他属对私，无法从类别区分，历史数据默认差旅
  other: ['TRAVEL', '杂费'],
  material: ['PRIVATE', '材料费'],
}

let cache = { types: FALLBACK_TYPES, source: 'fallback', fetchedAt: 0 }

function normalizeType(t) {
  return {
    code: String(t.code || ''),
    name: String(t.name || '').trim(),
    modelCategory: String(t.modelCategory || 'other').toLowerCase(),
    countryScope: String(t.countryScope || 'ALL').toUpperCase(),
  }
}

// 拉取最新字典；失败时保留上一次结果，绝不让调用方拿到空列表
export async function refreshConsumptionTypes(force = false) {
  if (!force && cache.source === 'remote' && Date.now() - cache.fetchedAt < CACHE_TTL) {
    return cache
  }
  try {
    const res = await fetch(typesUrl(), { signal: AbortSignal.timeout(5000) })
    const json = await res.json().catch(() => null)
    const types = json?.data?.types
    if (json?.code === 200 && Array.isArray(types) && types.length) {
      cache = {
        types: types.map(normalizeType).filter((t) => t.name),
        source: 'remote',
        fetchedAt: Date.now(),
      }
    }
  } catch {
    // 8080 不可达：沿用兜底或上次缓存
  }
  return cache
}

export function listConsumptionTypes() {
  return cache.types
}

export function isModelCategory(value) {
  return MODEL_CATEGORIES.includes(String(value || '').toLowerCase())
}

// 是否是可入库的消费类型：新写法是中文名，老数据是小写类别
export function isConsumptionType(value) {
  const v = String(value || '').trim()
  if (!v) return false
  if (isModelCategory(v)) return true
  return cache.types.some((t) => t.name === v)
}

// 名称/类别 → 模型类别：老数据（material）原样返回，新数据（工具材料）查字典
export function categoryOf(value) {
  const v = String(value || '').trim()
  if (!v) return 'other'
  if (isModelCategory(v)) return v.toLowerCase()
  const hit = cache.types.find((t) => t.name === v)
  return hit ? hit.modelCategory : 'other'
}

// 模型类别 → 该类别下的第一个消费类型名称（识别结果落库时用）
export function nameOfCategory(category) {
  const c = String(category || '').toLowerCase()
  const hit = cache.types.find((t) => t.modelCategory === c)
  return hit ? hit.name : null
}

// 按名称或编码找字典里的消费类型
// 识别接口给的是 BIP 口径名称/编码，落库前先校验一次，防止模型造出字典外的名字
export function findConsumptionType(value) {
  const v = String(value || '').trim()
  if (!v) return null
  return cache.types.find((t) => t.name === v || t.code === v) || null
}

// 统一成“名称”：老数据传类别（material）时换成该类别下的名称，已是名称则原样返回
export function toTypeName(value) {
  const v = String(value || '').trim()
  if (!v) return ''
  if (!isModelCategory(v)) return v
  return nameOfCategory(v) || v
}

// 某类别下所有可入库的写法（名称 + 类别本身），给 SQL IN 查询用，兼容新旧数据
export function typeValuesOfCategory(category) {
  const c = String(category || '').toLowerCase()
  const names = cache.types.filter((t) => t.modelCategory === c).map((t) => t.name)
  return [c, ...names]
}

// 解析归属：编码 → 名称 → 模型类别 三级兜底
function ruleOf(value) {
  const v = String(value || '').trim()
  if (!v) return RULES_BY_CATEGORY.other
  const byName = cache.types.find((t) => t.name === v)
  const byCode = byName ? RULES_BY_CODE[byName.code] : null
  if (byCode) return byCode
  if (RULES_BY_NAME[v]) return RULES_BY_NAME[v]
  if (isModelCategory(v)) return RULES_BY_CATEGORY[v.toLowerCase()] || RULES_BY_CATEGORY.other
  if (byName) return RULES_BY_CATEGORY[byName.modelCategory] || RULES_BY_CATEGORY.other
  return RULES_BY_CATEGORY.other
}

// 消费类型 → 报销类型：TRAVEL=差旅费，PRIVATE=报账单-对私（材料费）
export function bizTypeOf(value) {
  return ruleOf(value)[0]
}

// 消费类型 → 导出模板大类：住宿费 / 生活费 / 交通费 / 杂费 / 材料费
export function groupOf(value) {
  return ruleOf(value)[1]
}

// 该报销类型允许的消费类型名称（前端筛选与服务端校验共用）
export function typeNamesOfBiz(bizType) {
  return cache.types.filter((t) => bizTypeOf(t.name) === bizType).map((t) => t.name)
}
