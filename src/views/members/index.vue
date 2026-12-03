<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showSuccessToast, showToast } from 'vant'
import { api } from '@/services/api'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const auth = useAuthStore()

const users = ref([])
const loading = ref(true)
const newEmail = ref('')
const adding = ref(false)

async function load() {
  loading.value = true
  try {
    users.value = await api.tenantUsers()
  } catch (e) {
    showToast(e.message)
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function addUser() {
  const e = newEmail.value.trim().toLowerCase()
  if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(e)) return showToast('请输入正确的邮箱地址')
  adding.value = true
  try {
    await api.tenantCreateUser(e)
    showSuccessToast(`已添加成员 ${e}，对方用邮箱验证码即可登录`)
    newEmail.value = ''
    await load()
  } catch (err) {
    showToast(err.message)
  } finally {
    adding.value = false
  }
}

function roleBadge(r) {
  return r === 'ADMIN' ? { cls: 'badge-primary', label: '管理员' } : { cls: 'badge-gray', label: '普通用户' }
}
</script>

<template>
  <div class="page-body">
    <div class="page-header">
      <button class="back-btn" @click="router.back()">‹</button>
      <h1>成员管理</h1>
    </div>

    <div class="card">
      <div class="card-title">添加成员</div>
      <div class="text-secondary" style="font-size:12px;margin-bottom:10px">
        成员无需设置密码，使用邮箱验证码登录后自动加入本企业（角色：普通用户，可提交提示词变更单）。
      </div>
      <div style="display:flex;gap:10px">
        <input v-model="newEmail" class="form-input" style="flex:1" type="email" placeholder="成员邮箱" @keyup.enter="addUser">
        <button class="btn btn-primary" :disabled="adding" @click="addUser">{{ adding ? '添加中' : '添加' }}</button>
      </div>
    </div>

    <div v-if="loading" class="empty-state">
      <div class="spinner" />
      <div class="empty-text">加载中...</div>
    </div>
    <div v-else class="card" style="padding: 0 0 4px">
      <div v-for="u in users" :key="u.id" class="menu-row">
        <div style="width:36px;height:36px;border-radius:50%;background:var(--primary-light);color:var(--primary);display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;text-transform:uppercase">
          {{ u.email[0] }}
        </div>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;word-break:break-all">{{ u.email }}</div>
          <div style="font-size:11px;color:var(--text-tertiary);margin-top:2px">{{ u.status === 'ACTIVE' ? '正常' : u.status }}</div>
        </div>
        <span :class="['badge', roleBadge(u.role).cls]">{{ roleBadge(u.role).label }}</span>
      </div>
    </div>
  </div>
</template>
