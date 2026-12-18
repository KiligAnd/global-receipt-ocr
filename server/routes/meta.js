// 本地兜底消费类型字典：ERP 模式由前端直接调用 BIP 网关的消费类型接口

import express from 'express'
import {
  listConsumptionTypes, bizTypeOf, groupOf, BIZ_TYPES,
} from '../consumption-types.js'

const router = express.Router()

// 消费类型：value/label 都是中文名，category 供图标与识别建议比对
// bizType/group 决定它只能进哪类费用清单、导出到哪个模板大类
router.get('/consumption-types', (req, res) => {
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
