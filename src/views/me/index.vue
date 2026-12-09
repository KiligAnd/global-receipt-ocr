<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { useAuthStore } from '@/stores/auth'
import { useExpenseListStore } from '@/stores/expenseList'

const router = useRouter()
const auth = useAuthStore()
const listStore = useExpenseListStore()

const roleLabel = computed(() => ({ ADMIN: '管理员', USER: '普通用户', PLATFORM: '平台管理员' }[auth.role] || auth.role))
const tenantLabel = computed(() => {
  if (auth.isPlatform) return '平台运营'
  if (auth.user?.tenantType === 'ENTERPRISE') return `企业租户 ${auth.user?.tenantName || ''}`
  return '个人租户'
})

async function logout() {
  showConfirmDialog({ title: '退出登录', message: '确定退出当前账号？' })
    .then(async () => {
      await auth.logout()
      showToast('已退出登录')
      router.replace('/login')
    })
    .catch(() => {})
}

function resetData() {
  showConfirmDialog({
    title: '重置演示数据',
    message: '将清空本地票据/清单演示数据并恢复种子状态，确定吗？（不影响账户与提示词）',
  }).then(async () => {
    try {
      await listStore.resetAll()
      showToast('演示数据已重置')
    } catch (e) {
      showToast(e.message || '重置失败')
    }
  }).catch(() => {})
}
</script>

<template>
  <div class="page-body with-tab">
    <div class="card" style="display: flex; align-items: center; gap: 14px; padding: 20px 16px">
      <div style="width:56px;height:56px;border-radius:50%;background:var(--primary-gradient);color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;text-transform:uppercase">
        {{ (auth.user?.email || 'U')[0] }}
      </div>
      <div style="flex:1;min-width:0">
        <div style="font-size:16px;font-weight:700;word-break:break-all">{{ auth.user?.email }}</div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="badge badge-primary">{{ roleLabel }}</span>
          <span>{{ tenantLabel }}</span>
          <span v-if="auth.user?.tenantCode" class="badge badge-gray">{{ auth.user.tenantCode }}</span>
        </div>
      </div>
    </div>

    <div class="card" style="padding: 0 0 4px">
      <div class="menu-row" @click="router.push('/review')">
        <span style="font-size:18px">🧮</span><span style="flex:1">财务审核</span><span class="arrow">›</span>
      </div>
      <div class="menu-row" @click="router.push('/prompts')">
        <span style="font-size:18px">🌍</span><span style="flex:1">国家提示词中心</span><span class="arrow">›</span>
      </div>
      <div class="menu-row" @click="router.push('/approvals?scope=my')">
        <span style="font-size:18px">📝</span><span style="flex:1">我的变更单</span><span class="arrow">›</span>
      </div>
      <div v-if="auth.isEntAdmin" class="menu-row" @click="router.push('/approvals?scope=tenant')">
        <span style="font-size:18px">📥</span><span style="flex:1">企业审批箱</span><span class="arrow">›</span>
      </div>
      <div v-if="auth.isPlatform" class="menu-row" @click="router.push('/approvals?scope=platform')">
        <span style="font-size:18px">🛡️</span><span style="flex:1">平台审批工作台</span><span class="arrow">›</span>
      </div>
      <div v-if="auth.isEntAdmin" class="menu-row" @click="router.push('/members')">
        <span style="font-size:18px">👥</span><span style="flex:1">成员管理</span><span class="arrow">›</span>
      </div>
      <div class="menu-row" @click="resetData">
        <span style="font-size:18px">♻️</span><span style="flex:1">重置演示数据</span><span class="arrow">›</span>
      </div>
      <div class="menu-row" @click="logout">
        <span style="font-size:18px">🚪</span><span style="flex:1;color:var(--danger)">退出登录</span><span class="arrow">›</span>
      </div>
    </div>

    <div class="text-center" style="color:var(--text-tertiary);font-size:12px;margin-top:8px">
      境外票据处理小助手 · V0.3（多租户产品版）
    </div>
  </div>
</template>
