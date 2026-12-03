import express from 'express'
import { resolve } from 'node:path'
import { loadEnv } from './env.js'
import { initDb, db } from './db.js'
import { resetDemo } from './seed.js'
import receiptsRouter from './routes/receipts.js'
import listsRouter from './routes/lists.js'
import ocrRouter from './routes/ocr.js'
import fxRouter from './routes/fx.js'
import { startFxScheduler } from './fx/scheduler.js'

loadEnv()
initDb()

const app = express()
app.use(express.json({ limit: '15mb' })) // 允许base64图片直传
app.use('/uploads', express.static(resolve(process.cwd(), 'uploads')))

app.get('/api/health', (req, res) => res.json({ success: true, data: { ok: true, time: Date.now() } }))
app.use('/api/receipts', receiptsRouter)
app.use('/api/lists', listsRouter)
app.use('/api/ocr', ocrRouter)
app.use('/api/fx', fxRouter)

// 演示数据重置
app.post('/api/reset-demo', (req, res) => {
  try {
    resetDemo(db)
    res.json({ success: true, data: null })
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
})

const PORT = process.env.API_PORT || 3001
app.listen(PORT, () => {
  console.log(`[api] SQLite demo 服务已启动: http://localhost:${PORT}`)
  startFxScheduler()
})
