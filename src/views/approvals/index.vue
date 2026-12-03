<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast } from 'vant'
import { api } from '@/services/api'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

// scope：my=我的变更单 / tenant=企业审批箱(ADMIN) / platform=平台审批箱(PLATFORM)
const scope = computed(() => route.query.scope || (auth.isPlatform ? 'platform' : auth.isEntAdmin ? 'tenant' : 'my'))
const statusTab = ref('PENDING')
const list = ref([])
const loading = ref(false)

const scopeTitle = computed(() => ({ my: '我的变更单', tenant: '企业审批箱', platform: '平台审批工作台' }[scope.value] || '变更审批'))

async function load() {
  loading.value = true
  try {
    const fetcher = scope.value === 'platform' ? api.platformChanges : scope.value === 'tenant' ? api.tenantChanges : api.myChanges
    list.value = (await fetcher(statusTab.value)) || []
  } catch (e) {
    showToast(e.message)
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch([scope, statusTab], load)

function statusBadge(s) {
  return { PENDING: 'badge-warning', APPROVED: 'badge-success', REJECTED: 'badge-danger', CANCELLED: 'badge-gray' }[s] || 'badge-gray'
}
function statusLabel(s) {
  return { PENDING: '待审批', APPROVED: '已通过', REJECTED: '已驳回', CANCELLED: '已取消' }[s] || s
}
function canOpenDetail() {
  return scope.value !== 'my' && statusTab.value === 'PENDING'
}
</script>

<template>
  <div class="page-body">
    <div class="page-header">
      <button class="back-btn" @click="router.back()">‹</button>
      <h1>{{ scopeTitle }}</h1>
    </div>

    <div class="filter-tags">
      <div class="filter-tag" :class="{ active: statusTab === 'PENDING' }" @click="statusTab = 'PENDING'">待审批</div>
      <div class="filter-tag" :class="{ active: statusTab === 'APPROVED' }" @click="statusTab = 'APPROVED'">已通过</div>
      <div class="filter-tag" :class="{ active: statusTab === 'REJECTED' }" @click="statusTab = 'REJECTED'">已驳回</div>
    </div>

    <div v-if="loading" class="empty-state">
      <div class="spinner" />
      <div class="empty-text">加载中...</div>
    </div>
    <div v-else-if="!list.length" class="empty-state">
      <div class="empty-icon">📭</div>
      <div class="empty-text">暂无{{ statusTab === 'PENDING' ? '待审批' : '' }}变更单</div>
    </div>

    <div v-else class="card" style="padding: 0 0 4px">
      <div
        v-for="c in list"
        :key="c.id"
        class="menu-row"
        @click="canOpenDetail() && router.push(`/approvals/${c.id}?scope=${scope}`)"
      >
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:6px">
            <span class="badge badge-primary">{{ c.country }}</span>
            <span style="font-size:13px;font-weight:600">{{ c.requesterEmail }}</span>
            <span :class="['badge', statusBadge(c.status)]" style="margin-left:auto">{{ statusLabel(c.status) }}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
            理由：{{ c.reason || '（未填写）' }}
          </div>
        </div>
        <span v-if="canOpenDetail()" class="arrow">›</span>
      </div>
    </div>
  </div>
</template>
