import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const API_TARGET = process.env.API_PROXY_TARGET || 'http://localhost:3001'
// 票据入库接口（8080同服务）：前端直连带token，代理仅转发（本地3001后端不参与此调用）
const INVOICE_TARGET = process.env.INVOICE_PROXY_TARGET || 'http://localhost:8080'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: true, // 允许局域网访问，手机真机体验
    port: 5173,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/uploads': { target: API_TARGET, changeOrigin: true },
      '/invoice': { target: INVOICE_TARGET, changeOrigin: true },
    },
  },
})
