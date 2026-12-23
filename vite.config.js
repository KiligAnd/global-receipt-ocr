import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

// 纯前端工程：所有 BIP 请求由浏览器发出，dev server 只负责把 /iuap-api-gateway 转发到测试环境
// 转发前移除 referer/origin，否则网关会以来源不合法拒绝（实测返回 403）
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const GATEWAY_TARGET = env.VITE_PROXY_URL || env.BIP_GATEWAY
  // 只把 AI 辅助审核分享接口代理到 8080 分享服务，其他接口仍走测试环境
  const AI_REVIEW_TARGET = env.VITE_AI_REVIEW_PROXY_URL || 'http://localhost:8080'

  return {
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
        '/iuap-api-gateway': {
          target: GATEWAY_TARGET,
          changeOrigin: true,
          secure: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq) => {
              proxyReq.removeHeader('referer')
              proxyReq.removeHeader('origin')
            })
          },
        },
        '/ai-review-api': {
          target: AI_REVIEW_TARGET,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/ai-review-api/, ''),
        },
      },
    },
  }
})
