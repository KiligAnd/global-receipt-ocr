import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', name: 'home', component: () => import('@/views/home/index.vue'), meta: { tab: 'home', title: '首页' } },
  { path: '/receipt/new', name: 'receipt-new', component: () => import('@/views/receipt-new/index.vue'), meta: { title: '录入票据' } },
  { path: '/receipt/confirm', name: 'receipt-confirm', component: () => import('@/views/receipt-confirm/index.vue'), meta: { title: '确认识别结果' } },
  { path: '/receipts', name: 'receipts', component: () => import('@/views/receipts/index.vue'), meta: { tab: 'receipts', title: '票据库' } },
  { path: '/list/new', name: 'list-new', component: () => import('@/views/list-new/index.vue'), meta: { title: '创建费用清单' } },
  { path: '/list/:id', name: 'list-detail', component: () => import('@/views/list-detail/index.vue'), meta: { title: '清单详情' } },
  { path: '/lists', name: 'lists', component: () => import('@/views/lists/index.vue'), meta: { tab: 'lists', title: '我的清单' } },
  { path: '/fx', name: 'fx', component: () => import('@/views/fx/index.vue'), meta: { title: '汇率档案' } },
  { path: '/me', name: 'me', component: () => import('@/views/me/index.vue'), meta: { tab: 'me', title: '我的' } },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · 境外票据处理小助手` : '境外票据处理小助手'
})

export default router
