// 服务入口
// 职责：初始化数据库与迁移 → 挂载本地业务接口 → 其余 /api 透传给产品后端

import express from 'express'
import { resolve } from 'node:path'
import { loadEnv } from './env.js'
import { initDb, db } from './db.js'
import { resetDemo } from './seed.js'
import { startQueue } from './queue.js'
import receiptsRouter from './routes/receipts.js'
import batchesRouter from './routes/batches.js'
import listsRouter from './routes/lists.js'
import tripsRouter from './routes/trips.js'
import reviewsRouter from './routes/reviews.js'
import ratesRouter from './routes/rates.js'
import ocrRouter from './routes/ocr.js'
import metaRouter from './routes/meta.js'
import { refreshConsumptionTypes } from './consumption-types.js'
import { resumeBatchJobs } from './batch-poller.js'
import erpGateway from './erp-gateway.js'

loadEnv()
const boot = initDb()
if (boot.migrated) console.log('[db] 已完成 v1 → v2 数据迁移')
startQueue()
// 批量识别是异步任务：上次进程退出时未完成的 job 在这里续跑，不重复提交
resumeBatchJobs().catch((e) => console.warn('[batch] 恢复未完成任务失败:', e?.message || e))
// 启动时预热消费类型字典（失败不影响启动，走本地兜底）
refreshConsumptionTypes(true)

const app = express()
// 批量上传 50 张压缩后的 base64，体积会到 20MB 以上，这里放宽上限
app.use(express.json({ limit: '40mb' }))
app.use('/uploads', express.static(resolve(process.cwd(), 'uploads')))

// ERP 模式：票据相关接口直连 BIP 网关，其余路径继续走本地演示接口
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

app.use('/api/receipts', receiptsRouter)
app.use('/api/batches', batchesRouter)
app.use('/api/lists', listsRouter)
app.use('/api/trips', tripsRouter)
app.use('/api/reviews', reviewsRouter)
app.use('/api/rates', ratesRouter)
app.use('/api/ocr', ocrRouter)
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

// ===== 产品后端（8080）通用转发：非本地路由的 /api/** 透传 =====
// 把 Java 的 {code,msg,data} 契约归一成 BFF 的 {success,data,error}
const JAVA_BASE = process.env.JAVA_URL || 'http://localhost:8080'
app.use('/api', async (req, res) => {
  try {
    const headers = { 'Content-Type': 'application/json' }
    const auth = req.header('authorization')
    if (auth) headers.Authorization = auth
    const options = { method: req.method, headers }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      options.body = JSON.stringify(req.body || {})
    }
    const r = await fetch(JAVA_BASE + req.originalUrl, options)
    const text = await r.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* 非 JSON 原样透传 */ }
    if (json && json.code !== undefined) {
      return res.status(r.status).json({
        success: json.code === 200,
        data: json.data ?? null,
        error: json.code === 200 ? undefined : json.msg,
      })
    }
    res.status(r.status).set('Content-Type', r.headers.get('content-type') || 'text/plain').send(text)
  } catch (e) {
    console.warn('[proxy] Java服务不可达:', e.message)
    res.status(502).json({ success: false, error: '产品后端服务不可达，请确认8080已启动' })
  }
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
