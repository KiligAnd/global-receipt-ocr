// 服务入口
// 职责：初始化本地数据库与保留接口；ERP 模式下由网关转发 BIP 业务接口

import express from 'express'
import { resolve } from 'node:path'
import { loadEnv } from './env.js'
import { initDb, db } from './db.js'
import { resetDemo } from './seed.js'
import reviewsRouter from './routes/reviews.js'
import metaRouter from './routes/meta.js'
import erpGateway from './erp-gateway.js'

loadEnv()
const boot = initDb()
if (boot.migrated) console.log('[db] 已完成 v1 → v2 数据迁移')

const app = express()
// 批量上传 50 张压缩后的 base64，体积会到 20MB 以上，这里放宽上限
app.use(express.json({ limit: '40mb' }))
app.use('/uploads', express.static(resolve(process.cwd(), 'uploads')))

// ERP 模式：票据相关接口直连 BIP 网关，其余路径继续走本地保留接口
if (process.env.ERP_MODE === '1') {
  app.use('/api', erpGateway)
  console.log('[erp] 票据接口走 BIP 网关')
}

app.get('/api/health', (req, res) => {
  res.json({
    success: true,
    data: { ok: true, time: Date.now(), schemaVersion: db.pragma('user_version', { simple: true }) },
  })
})

app.use('/api/reviews', reviewsRouter)
app.use('/api/meta', metaRouter)

// 演示数据重置
app.post('/api/reset-demo', (req, res) => {
  try {
    resetDemo(db)
    res.json({ success: true, data: null })
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
})

app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: { code: 'NOT_FOUND', message: '接口不存在或尚未接入' },
  })
})

// 兜底错误处理：把请求体过大等异常变成结构化返回，避免前端拿到 HTML
app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ success: false, error: '上传内容过大，请减少单次张数' })
  }
  console.error('[api] 未捕获异常:', err)
  res.status(500).json({ success: false, error: err?.message || '服务内部错误' })
})

const PORT = process.env.API_PORT || 3001
app.listen(PORT, () => {
  console.log(`[api] 本地服务已启动: http://localhost:${PORT}`)
})
