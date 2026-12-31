import { createRouter, createWebHashHistory } from 'vue-router'
import { ownerStorage } from '@/utils/owner'
import { readLoginCode } from '@/utils/runtime'
import { tryDevAutoLogin } from '@/services/gateway'
import { resolveEntryLogin } from '@/services/entryAuth'

// 本标票据采集只保留四类页面：录入、批量录入、确认、票据库
const routes = [
  { path: '/', name: 'home', component: () => import('@/views/home/index.vue'), meta: { tab: 'home', title: '首页' } },
  // 环境异常页：换不到账号时唯一的落脚点，不提供登录入口
  { path: '/error', name: 'error', component: () => import('@/views/error/index.vue'), meta: { title: '环境异常' } },
  { path: '/receipt/new', name: 'receipt-new', component: () => import('@/views/receipt-new/index.vue'), meta: { title: '录入票据' } },
  { path: '/receipt/batch', name: 'receipt-batch', component: () => import('@/views/receipt-batch/index.vue'), meta: { title: '批量录入票据' } },
  { path: '/receipt/confirm', name: 'receipt-confirm', component: () => import('@/views/receipt-confirm/index.vue'), meta: { title: '确认识别结果' } },
  { path: '/receipts', name: 'receipts', component: () => import('@/views/receipts/index.vue'), meta: { tab: 'receipts', title: '票据库' } },
  // 辅助审核分享页：财务通过链接直接打开，不校验登录身份
  {
    path: '/ai-review/:token',
    name: 'ai-review',
    component: () => import('@/views/ai-review/share.vue'),
    meta: { title: '辅助审核', public: true },
  },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

// 身份来源：优先用工作台入口带的 code 自动换人，否则用 .env 的测试手机号直连
// 两条路都失败就进环境异常页展示原因，不再有登录页
router.beforeEach(async (to) => {
  if (to.name === 'error') return true
  // 公开页面（辅助审核分享）不校验身份，财务不在本系统登录
  if (to.meta.public) return true

  const entryCode = readLoginCode().code
  if (entryCode) {
    const result = await resolveEntryLogin()
    if (result.ok) return true
    return { name: 'error' }
  }

  if (ownerStorage.get()) return true
  if (await tryDevAutoLogin()) return true
  return { name: 'error' }
})

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · 境外票据处理小助手` : '境外票据处理小助手'
})

export default router
