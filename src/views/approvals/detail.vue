<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showConfirmDialog, showSuccessToast, showToast } from 'vant'
import { api } from '@/services/api'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const id = route.params.id
const scope = route.query.scope || 'tenant' // tenant / platform

const detail = ref(null)
const loading = ref(true)
const rejecting = ref(false)
const rejectComment = ref('')
const applyTo = ref('TENANT') // 平台审批：TENANT=仅该用户 / BASELINE=并入官方基线

const isPlatformScope = computed(() => scope === 'platform')

async function load() {
  loading.value = true
  try {
    detail.value = isPlatformScope.value ? await api.platformChangeDetail(id) : await api.tenantChangeDetail(id)
  } catch (e) {
    showToast(e.message)
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function approve() {
  if (isPlatformScope.value) {
    const label = applyTo.value === 'BASELINE' ? '并入官方基线（影响所有跟随基线的租户）' : '仅对该用户生效（生成个人覆写）'
    try {
      await showConfirmDialog({ title: '确认批准', message: `生效范围：${label}` })
    } catch {
      return
    }
  }
  try {
    const ver = isPlatformScope.value
      ? await api.platformApprove(id, applyTo.value, '')
      : await api.tenantApprove(id, '')
    showSuccessToast(`已批准，发布 ${ver}`)
    router.replace(`/approvals?scope=${scope}`)
  } catch (e) {
    showToast(e.message)
  }
}

async function confirmReject() {
  if (!rejectComment.value.trim()) return showToast('驳回必须填写原因')
  try {
    if (isPlatformScope.value) await api.platformReject(id, rejectComment.value.trim())
    else await api.tenantReject(id, rejectComment.value.trim())
    showSuccessToast('已驳回')
    router.replace(`/approvals?scope=${scope}`)
  } catch (e) {
    showToast(e.message)
  }
}
</script>

<template>
  <div class="page-body">
    <div class="page-header">
      <button class="back-btn" @click="router.back()">‹</button>
      <h1>变更单 #{{ id }}</h1>
    </div>

    <div v-if="loading" class="empty-state">
      <div class="spinner" />
      <div class="empty-text">加载中...</div>
    </div>

    <template v-else>
      <div class="card">
        <div class="detail-row"><span class="dl">国家</span><span class="dv"><span class="badge badge-primary">{{ detail.country }}</span></span></div>
        <div class="detail-row"><span class="dl">类型</span><span class="dv">{{ detail.sourceType === 'PERSONAL' ? '个人建议（平台审批）' : '企业内部变更（ADMIN审批）' }}</span></div>
        <div class="detail-row"><span class="dl">基准版本</span><span class="dv">{{ detail.baseVersionNo }}</span></div>
        <div class="detail-row"><span class="dl">变更理由</span><span class="dv">{{ detail.reason || '（未填写）' }}</span></div>
        <div v-if="detail.badCase" class="detail-row"><span class="dl">Bad Case</span><span class="dv">{{ detail.badCase }}</span></div>
      </div>

      <div class="card">
        <div class="card-title">修改内容对比</div>
        <div class="diff-label">基准版本（{{ detail.baseVersionNo }}）</div>
        <pre class="diff-block">{{ detail.baseFragment }}</pre>
        <div class="diff-label" style="color: var(--primary)">提案版本（待生效）</div>
        <pre class="diff-block diff-new">{{ detail.proposedFragment }}</pre>
      </div>

      <div v-if="detail.status === 'PENDING' && (auth.isPlatform || auth.isEntAdmin)" class="card">
        <div class="card-title">审批操作</div>
        <template v-if="isPlatformScope">
          <div class="form-label" style="margin-bottom:6px">生效范围（二选一）</div>
          <div class="apply-options">
            <label class="apply-opt" :class="{ active: applyTo === 'TENANT' }">
              <input v-model="applyTo" type="radio" value="TENANT">
              <div><b>仅该用户</b><div class="opt-desc">生成该租户覆写，其他人不受影响</div></div>
            </label>
            <label class="apply-opt" :class="{ active: applyTo === 'BASELINE' }">
              <input v-model="applyTo" type="radio" value="BASELINE">
              <div><b>并入官方基线</b><div class="opt-desc">所有跟随基线的租户随之升级</div></div>
            </label>
          </div>
        </template>
        <div style="display:flex;gap:10px;margin-top:12px">
          <button class="btn btn-danger" style="flex:1" @click="rejecting = !rejecting">驳 回</button>
          <button class="btn btn-success" style="flex:2" @click="approve">批 准</button>
        </div>
        <div v-if="rejecting" style="margin-top:12px">
          <div class="form-label">驳回原因（必填，提交人可见）</div>
          <textarea v-model="rejectComment" class="form-input" rows="3" placeholder="例：规则与现有版式约束冲突，请基于vX调整后重提" />
          <button class="btn btn-danger btn-lg" @click="confirmReject">确认驳回</button>
        </div>
      </div>
      <div v-else-if="detail.status !== 'PENDING'" class="card text-center text-secondary">
        该变更单已处理
      </div>
    </template>
  </div>
</template>

<style scoped>
.diff-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  margin: 10px 0 4px;
}
.diff-block {
  background: #f8f9fb;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-sm);
  padding: 10px;
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 220px;
  overflow-y: auto;
  font-family: inherit;
}
.diff-new {
  background: #f3f8ff;
  border-color: #cfe0ff;
}
.apply-options {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.apply-opt {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px;
  cursor: pointer;
  font-size: 13px;
}
.apply-opt.active {
  border-color: var(--primary);
  background: var(--primary-light);
}
.apply-opt input {
  margin-top: 2px;
  accent-color: var(--primary);
}
.opt-desc {
  font-size: 11px;
  color: var(--text-secondary);
  margin-top: 2px;
}
</style>
