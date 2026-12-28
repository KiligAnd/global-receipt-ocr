import { createRouter, createWebHashHistory } from 'vue-router'
import { ownerStorage } from '@/utils/owner'
import { tryDevAutoLogin } from '@/services/gateway'

const routes = [
  { path: '/', name: 'home', component: () => import('@/views/home/index.vue'), meta: { tab: 'home', title: '首页' } },
  { path: '/login', name: 'login', component: () => import('@/views/login/index.vue'), meta: { title: '登录' } },
  { path: '/receipt/new', name: 'receipt-new', component: () => import('@/views/receipt-new/index.vue'), meta: { title: '录入票据' } },
  { path: '/receipt/batch', name: 'receipt-batch', component: () => import('@/views/receipt-batch/index.vue'), meta: { title: '批量录入票据' } },
  { path: '/receipt/confirm', name: 'receipt-confirm', component: () => import('@/views/receipt-confirm/index.vue'), meta: { title: '确认识别结果' } },
  { path: '/receipts', name: 'receipts', component: () => import('@/views/receipts/index.vue'), meta: { tab: 'receipts', title: '票据库' } },
  { path: '/trips', name: 'trips', component: () => import('@/views/trips/index.vue'), meta: { title: '我的行程' } },
  { path: '/trip/new', name: 'trip-new', component: () => import('@/views/trip-new/index.vue'), meta: { title: '创建行程' } },
  { path: '/trip/:id', name: 'trip-detail', component: () => import('@/views/trip-detail/index.vue'), meta: { title: '行程详情' } },
  { path: '/list/new', name: 'list-new', component: () => import('@/views/list-new/index.vue'), meta: { title: '创建费用清单' } },
  { path: '/list/:id', name: 'list-detail', component: () => import('@/views/list-detail/index.vue'), meta: { title: '清单详情' } },
  // 本地临时停用，待 AI 审核分享页及依赖补齐后恢复。
  // { path: '/ai-review/share', name: 'ai-review-share', component: () => import('@/views/ai-review/share.vue'), meta: { title: 'AI辅助审核', public: true } },
  { path: '/lists', name: 'lists', component: () => import('@/views/lists/index.vue'), meta: { tab: 'lists', title: '我的清单' } },
  { path: '/me', name: 'me', component: () => import('@/views/me/index.vue'), meta: { tab: 'me', title: '我的' } },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

// 身份来源：手机号换 ownerId 后存本地，没有 ownerId 一律先去登录页
// 开发期若开启 VITE_DEV_BYPASS_AUTH，会先用默认手机号自动登录一次
router.beforeEach(async (to) => {
  // 公开分享页不依赖登录态，必须先放行
  if (to.meta.public) return true
  if (to.name === 'login') return true
  if (ownerStorage.get()) return true
  if (await tryDevAutoLogin()) return true
  // 清单/我的入口暂时收敛；路由保留，便于后续新方案恢复
  if (to.meta.tab === 'lists' || to.meta.tab === 'me') return { name: 'home' }
  return { name: 'login', query: { redirect: to.fullPath } }
})

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · 境外票据处理小助手` : '境外票据处理小助手'
})

export default router
