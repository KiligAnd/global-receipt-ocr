<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showConfirmDialog, showSuccessToast, showToast } from 'vant'
import { api } from '@/services/api'
import { COUNTRIES } from '@/config/countries'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const code = route.params.code

const detail = ref(null)
const versions = ref(null)
const loading = ref(true)
const editing = ref(false)
const fragment = ref('')
const reason = ref('')
const submitting = ref(false)

const countryName = computed(() => COUNTRIES[code]?.name || code)
const canDirect = computed(() => auth.canDirectPublish)
const isOverride = computed(() => detail.value?.source === 'TENANT')
const submitLabel = computed(() => {
  if (auth.isPlatform) return '直接发布官方基线'
  if (auth.isEntAdmin) return '直接发布（本企业覆写）'
  return '提交变更申请'
})

async function load() {
  loading.value = true
  try {
    detail.value = await api.promptDetail(code)
    versions.value = await api.promptVersions(code)
  } catch (e) {
    showToast(e.message)
  } finally {
    loading.value = false
  }
}
onMounted(load)

function startEdit() {
  fragment.value = detail.value.fragment
  reason.value = ''
  editing.value = true
}

async function submit() {
  if (!fragment.value.trim()) return showToast('提示词内容不能为空')
  if (!canDirect.value && !reason.value.trim()) return showToast('提交变更申请必须填写变更理由')
  submitting.value = true
  try {
    const res = await api.promptSubmit(code, { fragment: fragment.value, reason: reason.value.trim() || '直接更新' })
    editing.value = false
    if (res.mode === 'PUBLISHED') {
      showSuccessToast(`已发布 ${res.versionNo}`)
    } else {
      await showConfirmDialog({
        title: '已提交变更单',
        message: '变更单已进入审批队列，审批通过后生效。可在「我的变更单」中跟踪进度。',
        showCancelButton: false,
      })
    }
    await load()
  } catch (e) {
    showToast(e.message)
  } finally {
    submitting.value = false
  }
}

function resetOverride() {
  showConfirmDialog({
    title: '放弃自定义覆写',
    message: `确定放弃${countryName.value}的自定义提示词，回归官方基线？`,
  }).then(async () => {
    try {
      await api.promptReset(code)
      showSuccessToast('已回归官方基线')
      await load()
    } catch (e) {
      showToast(e.message)
    }
  }).catch(() => {})
}

function rollback(v) {
  showConfirmDialog({
    title: '回滚版本',
    message: `确定回滚到 ${v.versionNo}？将生成一个新版本指向该历史内容。`,
  }).then(async () => {
    try {
      const ver = await api.promptRollback(code, v.id)
      showSuccessToast(`已回滚发布 ${ver}`)
      await load()
    } catch (e) {
      showToast(e.message)
    }
  }).catch(() => {})
}
</script>

<template>
  <div class="page-body">
    <div class="page-header">
      <button class="back-btn" @click="router.back()">‹</button>
      <h1>{{ countryName }} 提示词</h1>
    </div>

    <div v-if="loading" class="empty-state">
      <div class="spinner" />
      <div class="empty-text">加载中...</div>
    </div>

    <template v-else>
      <!-- 当前生效 -->
      <div class="card">
        <div class="card-title">
          当前生效
          <span :class="['badge', isOverride ? 'badge-warning' : 'badge-gray']">
            {{ isOverride ? '租户覆写' : '官方基线' }}
          </span>
          <span class="badge badge-primary">{{ detail.versionNo }}</span>
        </div>
        <pre class="frag-view">{{ detail.fragment }}</pre>
        <div style="display:flex;gap:10px;margin-top:12px">
          <button class="btn btn-primary" style="flex:1" @click="startEdit">编辑提交</button>
          <button v-if="isOverride && (auth.isEntAdmin || auth.isPersonal)" class="btn btn-danger" style="flex:1" @click="resetOverride">
            回归基线
          </button>
        </div>
        <div v-if="auth.isPlatform" class="plat-warn">⚠ 平台管理员在此提交 = 直接修改官方基线（影响所有跟随基线的租户）</div>
      </div>

      <!-- 编辑区 -->
      <div v-if="editing" class="card">
        <div class="card-title">编辑提示词</div>
        <div class="form-group">
          <label class="form-label">提示词内容（须保留【国家档案：XX】结构头，禁改破坏四段结构）</label>
          <textarea v-model="fragment" class="form-input frag-editor" rows="14" />
        </div>
        <div class="form-group">
          <label class="form-label">变更理由{{ canDirect ? '（选填）' : '（必填，随变更单送审）' }}</label>
          <input v-model="reason" class="form-input" placeholder="例：新增XX超市小票版式规则，bad case见附件">
        </div>
        <div v-if="!canDirect" class="text-secondary" style="font-size:12px;margin-bottom:8px">
          你提交的修改将生成变更单，{{ auth.isPersonal ? '由平台管理员审批后仅对本人生效' : '由本企业管理员审批后对企业生效' }}。
        </div>
        <div style="display:flex;gap:10px">
          <button class="btn btn-outline" style="flex:1" @click="editing = false">取消</button>
          <button class="btn btn-primary" style="flex:2" :disabled="submitting" @click="submit">
            {{ submitting ? '提交中...' : submitLabel }}
          </button>
        </div>
      </div>

      <!-- 版本历史 -->
      <div class="card">
        <div class="card-title">版本历史</div>
        <div class="ver-group">官方基线（仅平台可回滚）</div>
        <div v-for="v in versions.baseline" :key="v.id" class="ver-row">
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:600">{{ v.versionNo }} <span class="badge badge-gray" style="margin-left:4px">{{ v.source }}</span></div>
            <div class="ver-changelog">{{ v.changelog || '-' }}</div>
          </div>
          <button v-if="auth.isPlatform" class="btn btn-outline btn-sm" @click="rollback(v)">回滚</button>
        </div>
        <template v-if="versions.tenant && versions.tenant.length">
          <div class="ver-group">本租户覆写</div>
          <div v-for="v in versions.tenant" :key="v.id" class="ver-row">
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:600">{{ v.versionNo }} <span class="badge badge-gray" style="margin-left:4px">{{ v.source }}</span></div>
              <div class="ver-changelog">{{ v.changelog || '-' }}</div>
            </div>
            <button v-if="auth.isEntAdmin" class="btn btn-outline btn-sm" @click="rollback(v)">回滚</button>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.frag-view {
  background: #f8f9fb;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-sm);
  padding: 10px;
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 260px;
  overflow-y: auto;
  font-family: inherit;
}
.frag-editor {
  font-size: 12px;
  line-height: 1.7;
  font-family: inherit;
  resize: vertical;
}
.plat-warn {
  margin-top: 10px;
  font-size: 12px;
  color: #D07C00;
  background: var(--warning-light);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
}
.ver-group {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  margin: 10px 0 4px;
}
.ver-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-light);
}
.ver-row:last-child {
  border-bottom: none;
}
.ver-changelog {
  font-size: 11px;
  color: var(--text-tertiary);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
