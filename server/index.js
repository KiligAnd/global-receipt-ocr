import express from 'express'
import { resolve } from 'node:path'
import { loadEnv } from './env.js'
import { initDb, db } from './db.js'
import { resetDemo } from './seed.js'
import receiptsRouter from './routes/receipts.js'
import listsRouter from './routes/lists.js'
import ocrRouter from './routes/ocr.js'

loadEnv()
initDb()

const app = express()
app.use(express.json({ limit: '15mb' })) // 允许base64图片直传
app.use('/uploads', express.static(resolve(process.cwd(), 'uploads')))

app.get('/api/health', (req, res) => res.json({ success: true, data: { ok: true, time: Date.now() } }))
app.use('/api/receipts', receiptsRouter)
app.use('/api/lists', listsRouter)
app.use('/api/ocr', ocrRouter)

// 演示数据重置
app.post('/api/reset-demo', (req, res) => {
  try {
    resetDemo(db)
    res.json({ success: true, data: null })
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
})

// ===== Java后端(8080)通用转发：非BFF本地路由的 /api/** 透传（鉴权/提示词/审批/成员） =====
// 职责：透传Authorization与JSON体；把Java的{code,msg,data}契约归一为BFF的{success,data,error}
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
    try { json = JSON.parse(text) } catch { /* 非JSON透传原文 */ }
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

const PORT = process.env.API_PORT || 3001
app.listen(PORT, () => {
  console.log(`[api] SQLite demo 服务已启动: http://localhost:${PORT}`)
})
