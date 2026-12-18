<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { logoutOwner } from '@/services/gateway'
import { ownerStorage } from '@/utils/owner'

const router = useRouter()

// 资料来自登录时 by-mobile 的返回值，取不到就退回手机号
const profile = ownerStorage.getProfile() || {}
const mobile = ownerStorage.getMobile() || ''
const displayName = profile.ownerName || profile.name || profile.userName || mobile || '未登录'
const avatarText = computed(() => String(displayName).trim().slice(0, 1).toUpperCase() || 'U')

async function logout() {
  try {
    await showConfirmDialog({ title: '退出登录', message: '确定退出当前账号？' })
  } catch {
    return
  }
  logoutOwner()
  showToast('已退出登录')
  router.replace('/login')
}
</script>

<template>
  <div class="page-body with-tab">
    <div class="card" style="display: flex; align-items: center; gap: 14px; padding: 20px 16px">
      <div style="width:56px;height:56px;border-radius:50%;background:var(--primary-gradient);color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700">
        {{ avatarText }}
      </div>
      <div style="flex:1;min-width:0">
        <div style="font-size:16px;font-weight:700;word-break:break-all">{{ displayName }}</div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:3px">
          {{ mobile || '—' }}
        </div>
      </div>
    </div>

    <div class="card" style="padding: 0 0 4px">
      <div class="menu-row" @click="logout">
        <span style="font-size:18px">🚪</span><span style="flex:1;color:var(--danger)">退出登录</span><span class="arrow">›</span>
      </div>
    </div>

    <div class="text-center" style="color:var(--text-tertiary);font-size:12px;margin-top:8px">
      境外票据处理小助手
    </div>
  </div>
</template>
