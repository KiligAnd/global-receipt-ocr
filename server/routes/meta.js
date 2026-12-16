// 消费类型字典接口：把产品后端的消费类型列表转成前端直接可用的结构
// 前端只调这里，不直连 8080，避免跨域与鉴权差异

import express from 'express'
import {
  refreshConsumptionTypes, listConsumptionTypes, bizTypeOf, groupOf, BIZ_TYPES,
} from '../consumption-types.js'

const router = express.Router()

// 消费类型：value/label 都是中文名，category 供图标与识别建议比对
// bizType/group 决定它只能进哪类费用清单、导出到哪个模板大类
router.get('/consumption-types', async (req, res) => {
  try {
    await refreshConsumptionTypes(true)
  } catch {
    // 刷新失败也返回兜底列表，前端不会空下拉
  }
  const types = listConsumptionTypes().map((t) => ({
    code: t.code,
    value: t.name,
    label: t.name,
    category: t.modelCategory,
    countryScope: t.countryScope,
    bizType: bizTypeOf(t.name),
    group: groupOf(t.name),
  }))
  res.json({ success: true, data: { types, bizTypes: BIZ_TYPES } })
})

export default router
