// 基础字典接口：把产品后端的消费类型列表转成前端直接可用的结构
// 前端只调这里，不直连 8080，避免跨域与鉴权差异

import express from 'express'
import {
  refreshConsumptionTypes, listConsumptionTypes, bizTypeOf, groupOf, BIZ_TYPES,
} from '../consumption-types.js'
import { fetchExchangeRate } from '../exchange-rate.js'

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

// 票据日期汇率：currency 为外币币种，date 为票据日期
// rateDate 可能早于 date（周末/节假日顺延），页面要按 rateDate 展示
router.get('/exchange-rate', async (req, res) => {
  const currency = String(req.query.currency || '').toUpperCase()
  const date = String(req.query.date || '').slice(0, 10)
  if (!/^[A-Z]{3}$/.test(currency) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, error: '币种与票据日期不能为空' })
  }
  try {
    const data = await fetchExchangeRate(currency, date)
    if (!data) return res.status(502).json({ success: false, error: '暂时无法获取汇率，请稍后重试' })
    res.json({ success: true, data })
  } catch (e) {
    res.status(502).json({ success: false, error: e.message || '暂时无法获取汇率，请稍后重试' })
  }
})

export default router
