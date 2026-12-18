import { defineStore } from 'pinia'
import { api } from '@/services/api'
import { CATEGORY_DEFAULT_CODE, EXPENSE_TYPES, typeInfo } from '@/config/expenseTypes'

// 接口不可用时的兜底：沿用本地 7 个类别名，保证下拉框不为空
// bizType/group 同时给出兜底值，保证离线时报销类型过滤仍可用
const FALLBACK_GROUP = {
  lodging: '住宿费',
  meal: '生活费',
  transport: '交通费',
  communication: '杂费',
  living: '生活费',
  material: '材料费',
  other: '杂费',
}

const FALLBACK_TYPES = EXPENSE_TYPES.map((t) => ({
  code: '',
  value: t.label,
  label: t.label,
  category: t.key,
  countryScope: 'ALL',
  // 兜底口径：材料类归对私，其余归差旅
  bizType: t.key === 'material' ? 'PRIVATE' : 'TRAVEL',
  group: FALLBACK_GROUP[t.key] || '杂费',
}))

// 报销类型字典兜底（接口返回 bizTypes 时以接口为准）
const FALLBACK_BIZ_TYPES = [
  { code: 'TRAVEL', name: '差旅费', bipName: '差旅费用报销单' },
  { code: 'PRIVATE', name: '材料费', bipName: '报账单-对私' },
]

// 类别 → 图标：交通费/住宿/生活费/杂费/材料费五类为主，餐饮与通讯沿用原图标
const CATEGORY_ICONS = {
  transport: '🚕', // 交通费（含用车、停车、租车、高速费、市内交通等）
  lodging: '🏨', // 住宿
  living: '🛒', // 生活费
  other: '🧾', // 杂费（服务、运费、其他等）
  material: '🔩', // 材料费（工具材料、劳保用品、广告会展）
  meal: '🍽️', // 餐饮
  communication: '📱', // 通讯
}

// 消费类型 → 报销类型
// 优先用接口下发的 bizType；接口还是旧版本（没这个字段）时按模板大类/模型类别兜底，
// 材料类一律归材料费，避免被当成差旅费
function bizTypeOfType(type) {
  if (type.bizType) return type.bizType
  if (type.group === '材料费') return 'PRIVATE'
  return type.category === 'material' ? 'PRIVATE' : 'TRAVEL'
}

// 消费类型字典：选项来自产品后端 /voucher/consumption-types（经 BFF 转成 {value,label,category}）

// 票据里存的是中文名（如“工具材料”）；老数据存的是类别（material），展示与比较都要兼容
export const useConsumptionTypeStore = defineStore('consumptionType', {
  state: () => ({
    types: FALLBACK_TYPES,
    bizTypes: FALLBACK_BIZ_TYPES,
    loaded: false,
    loading: null,
  }),
  getters: {
    // 下拉选项直接用这份列表
    options: (s) => s.types,
    // ActionSheet 用的结构：name 带图标，key=中文名
    actions: (s) => s.types.map((t) => ({
      key: t.value,
      name: `${CATEGORY_ICONS[t.category] || '🧾'} ${t.label}`,
    })),
    names: (s) => s.types.map((t) => t.value),
  },
  actions: {
    // 只拉一次；失败静默使用兜底，不阻塞页面
    async fetchTypes(force = false) {
      if (this.loaded && !force) return this.types
      if (this.loading) return this.loading
      this.loading = (async () => {
        try {
          const data = await api.consumptionTypes()
          if (Array.isArray(data?.types) && data.types.length) {
            this.types = data.types
            this.loaded = true
          }
          if (Array.isArray(data?.bizTypes) && data.bizTypes.length) {
            this.bizTypes = data.bizTypes
          }
        } catch (e) {
          // 字典接口不可用时保持兜底列表，同时留一条日志方便排查
          console.warn('[consumption-types] 加载失败，使用本地兜底', e?.message || e)
        } finally {
          this.loading = null
        }
      })()
      return this.loading
    },

    // 是否接口返回的消费类型名称
    isTypeName(value) {
      return this.types.some((t) => t.value === value)
    },

    codeOf(value) {
      const raw = String(value || '').trim()
      if (!raw) return ''
      const hit = this.types.find((t) => t.value === raw || t.code === raw.toUpperCase())
      if (hit?.code) return hit.code
      const category = EXPENSE_TYPES.find((t) => t.key === raw || t.code === raw.toUpperCase())?.key ||
        raw.toLowerCase()
      return CATEGORY_DEFAULT_CODE[category] || ''
    },

    nameOfCode(code) {
      const raw = String(code || '').trim().toUpperCase()
      if (!raw) return ''
      const hit = this.types.find((t) => t.code === raw)
      return hit ? hit.value : ''
    },

    // 名称/类别 → 展示文案：新数据直接用名称，老数据按类别翻译，其它原样显示
    labelOf(value) {
      if (!value) return '—'
      if (this.isTypeName(value)) return value
      const byCode = this.nameOfCode(value)
      if (byCode) return byCode
      const byCategory = EXPENSE_TYPES.find((t) => t.key === value)
      return byCategory ? byCategory.label : value
    },

    // 名称/类别 → 模型类别（material 等），识别建议对比与图标都按它来
    categoryOf(value) {
      const hit = this.types.find((t) => t.value === value || t.code === String(value || '').toUpperCase())
      if (hit) return hit.category
      if (EXPENSE_TYPES.some((t) => t.key === value)) return value
      return 'other'
    },

    // 图标按类别取：交通费 🚕、住宿 🏨、生活费 🛒、杂费 🧾、材料费 🔩
    iconOf(value) {
      return CATEGORY_ICONS[this.categoryOf(value)] || '🧾'
    },

    // 图标与徽章沿用类别配置
    metaOf(value) {
      return typeInfo(this.categoryOf(value))
    },

    // 消费类型 → 报销类型（TRAVEL 差旅费 / PRIVATE 材料费）
    bizTypeOf(value) {
      const hit = this.types.find((t) => t.value === value || t.code === String(value || '').toUpperCase())
      if (hit) return bizTypeOfType(hit)
      // 老数据是类别：材料类别归对私，其余归差旅
      return this.categoryOf(value) === 'material' ? 'PRIVATE' : 'TRAVEL'
    },

    // 消费类型 → 导出模板大类（住宿费/生活费/交通费/杂费/材料费）
    groupOf(value) {
      const hit = this.types.find((t) => t.value === value || t.code === String(value || '').toUpperCase())
      if (hit) return hit.group || '杂费'
      return FALLBACK_GROUP[this.categoryOf(value)] || '杂费'
    },

    // 某个报销类型下允许选择的消费类型
    optionsOfBiz(bizType) {
      return this.types.filter((t) => bizTypeOfType(t) === bizType)
    },

    // 报销类型展示名（差旅费 / 材料费）
    bizLabelOf(code) {
      return this.bizTypes.find((b) => b.code === code)?.name || (code === 'PRIVATE' ? '材料费' : '差旅费')
    },
  },
})
