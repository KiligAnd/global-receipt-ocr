import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', name: 'home', component: () => import('@/views/home/index.vue'), meta: { tab: 'home', title: '首页' } },
  { path: '/login', name: 'login', component: () => import('@/views/login/index.vue'), meta: { title: '登录' } },
  { path: '/register', name: 'register', component: () => import('@/views/register/index.vue'), meta: { title: '注册' } },
  { path: '/receipt/new', name: 'receipt-new', component: () => import('@/views/receipt-new/index.vue'), meta: { title: '录入票据' } },
  { path: '/receipt/confirm', name: 'receipt-confirm', component: () => import('@/views/receipt-confirm/index.vue'), meta: { title: '确认识别结果' } },
  { path: '/receipts', name: 'receipts', component: () => import('@/views/receipts/index.vue'), meta: { tab: 'receipts', title: '票据库' } },
  { path: '/list/new', name: 'list-new', component: () => import('@/views/list-new/index.vue'), meta: { title: '创建费用清单' } },
  { path: '/list/:id', name: 'list-detail', component: () => import('@/views/list-detail/index.vue'), meta: { title: '清单详情' } },
  { path: '/lists', name: 'lists', component: () => import('@/views/lists/index.vue'), meta: { tab: 'lists', title: '我的清单' } },
  { path: '/prompts', name: 'prompts', component: () => import('@/views/prompts/index.vue'), meta: { title: '提示词中心' } },
  { path: '/prompts/:code', name: 'prompt-detail', component: () => import('@/views/prompts/detail.vue'), meta: { title: '国家提示词' } },
  { path: '/approvals', name: 'approvals', component: () => import('@/views/approvals/index.vue'), meta: { title: '变更审批' } },
  { path: '/approvals/:id', name: 'approval-detail', component: () => import('@/views/approvals/detail.vue'), meta: { title: '变更单详情' } },
  { path: '/members', name: 'members', component: () => import('@/views/members/index.vue'), meta: { title: '成员管理' } },
  { path: '/me', name: 'me', component: () => import('@/views/me/index.vue'), meta: { tab: 'me', title: '我的' } },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

// 演示模式：本地已关闭JWT鉴权，取消登录拦截，所有页面可直接访问
// 恢复产品模式时：把下方 beforeEnter 守卫改回校验 auth.isLogin

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · 境外票据处理小助手` : '境外票据处理小助手'
})

export default router
