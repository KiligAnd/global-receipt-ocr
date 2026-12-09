<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { fmtForeign, fmtRmb, fmtTs } from '@/utils/format'
import { api } from '@/services/api'
import StatusBadge from '@/components/common/StatusBadge.vue'

const route = useRoute()
const router = useRouter()

const detail = ref(null)
const reasons = ref([])
const loadError = ref('')
const submitting = ref(false)

// 驳回弹层
const showReject = ref(false)
const rejectCode = ref('')
const rejectNote = ref('')

onMounted(async () => {
  try {
    const [d, r] = await Promise.all([api.reviewDetail(route.params.id), api.rejectReasons()])
    detail.value = d
    reasons.value = r
  } catch (e) {
    loadError.value = e.message || '加载失败'
  }
})

const list = computed(() => detail.value?.list || null)
const opinions = computed(() => detail.value?.opinions || [])
const blocks = computed(() => opinions.value.filter((o) => o.level === 'block'))
const warns = computed(() => opinions.value.filter((o) => o.level === 'warn'))
const canApprove = computed(() => list.value?.status === 'pending_review' && blocks.value.length === 0)
const rejectable = computed(() => list.value?.status === 'pending_review')

// 票据编号 → 票号，便于意见定位到具体票
function receiptNo(id) {
  const item = list.value?.items.find((i) => i.receiptId === id)
  return item ? item.num : ''
}

async function approve() {
  if (!canApprove.value || submitting.value) return
  try {
    await showConfirmDialog({
      title: '通过审核？',
      message: '通过后票据将锁定为已使用，不能再修改。',
      confirmButtonText: '通过',
      cancelButtonText: '再看看',
    })
  } catch { return }
  submitting.value = true
  try {
    await api.reviewDecision(list.value.id, { decision: 'approved' })
    showToast('已通过审核')
    router.replace('/review')
  } catch (e) {
    showToast(e.message || '操作失败')
  } finally {
    submitting.value = false
  }
}

async function reject() {
  if (!rejectable.value || submitting.value) return
  if (!rejectCode.value) return showToast('请选择驳回原因')
  submitting.value = true
  try {
    await api.reviewDecision(list.value.id, {
      decision: 'rejected',
      rejectCode: rejectCode.value,
      rejectNote: rejectNote.value.trim(),
    })
    showToast('已驳回，业务员可修改后重提')
    router.replace('/review')
  } catch (e) {
    showToast(e.message || '操作失败')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>审核清单</h1>
    </div>

    <div v-if="list" class="page-body">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <div style="font-weight:700" class="tnum">{{ list.num }}</div>
          <StatusBadge :status="list.status" />
        </div>
        <div style="font-size:15px;font-weight:600;margin:6px 0">{{ list.title }}</div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.8">
          <div>🧾 {{ list.items.length }}张 · 币种 {{ list.currency }} · 汇率 {{ list.rate }}</div>
          <div>📅 提交 {{ fmtTs(list.submittedAt) }}</div>
          <div v-if="list.rateRef">参考汇率 {{ list.rateRef }}</div>
        </div>
        <div style="display:flex;gap:16px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-light)">
          <div style="flex:1">
            <div style="font-size:11px;color:var(--text-secondary)">外币合计</div>
            <div class="tnum" style="font-weight:600">{{ list.totalForeign }} {{ list.currency }}</div>
          </div>
          <div style="flex:1;text-align:right">
            <div style="font-size:11px;color:var(--text-secondary)">人民币合计</div>
            <div class="tnum" style="font-weight:700;color:var(--primary)">{{ fmtRmb(list.totalRmb) }}</div>
          </div>
        </div>
      </div>

      <!-- 意见区：阻断在前 -->
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <span style="font-size:13px;font-weight:600">审核意见</span>
          <span style="font-size:12px">
            <span v-if="blocks.length" class="badge badge-danger">阻断 {{ blocks.length }}</span>
            <span v-if="warns.length" class="badge badge-warning" style="margin-left:6px">关注 {{ warns.length }}</span>
            <span v-if="!blocks.length && !warns.length" class="badge badge-success">无异常</span>
          </span>
        </div>
        <div v-if="!opinions.length" style="font-size:12px;color:var(--text-tertiary)">本清单暂无异常项</div>
        <div
          v-for="op in [...blocks, ...warns]"
          :key="op.id"
          style="padding:8px 0;border-top:1px solid var(--border-light)"
        >
          <div style="display:flex;justify-content:space-between;gap:8px">
            <span :style="{ fontSize: '12px', fontWeight: 600, color: op.level === 'block' ? 'var(--danger)' : 'var(--warning)' }">
              {{ op.title }}
            </span>
            <span v-if="op.receiptId" class="tnum" style="font-size:11px;color:var(--text-secondary)">
              {{ receiptNo(op.receiptId) }} · {{ op.field }}
            </span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:3px">{{ op.detail }}</div>
        </div>
      </div>

      <!-- 明细 -->
      <div class="biz-table-wrap">
        <table class="biz-table">
          <thead>
            <tr><th>#</th><th>日期</th><th>明细</th><th>总价</th><th>汇率</th><th>人民币</th></tr>
          </thead>
          <tbody>
            <tr v-for="(it, i) in list.items" :key="it.receiptId">
              <td>{{ i + 1 }}</td>
              <td class="tnum">{{ (it.date || '').slice(5) }}</td>
              <td style="max-width:100px;overflow:hidden;text-overflow:ellipsis" :title="it.desc">{{ it.desc }}</td>
              <td class="tnum">{{ fmtForeign(it.totalPrice, list.country) }}</td>
              <td class="tnum">{{ it.rate }}</td>
              <td class="tnum">{{ fmtRmb(it.rmb) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="list.status === 'pending_review'" class="upload-actions no-print">
        <button class="btn btn-primary" :disabled="!canApprove || submitting" @click="approve">
          ✅ 通过审核{{ canApprove ? '' : '（有阻断项）' }}
        </button>
        <button class="btn btn-outline" :disabled="!rejectable || submitting" @click="showReject = true">
          ⛔ 驳回
        </button>
      </div>
      <div v-else class="card text-center text-secondary" style="padding:10px">
        该清单当前状态为 {{ list.status }}，不可再审核
      </div>
    </div>

    <div v-else-if="loadError" class="page-body">
      <div class="card empty-state">
        <div class="empty-icon">🔍</div>
        <div class="empty-text">{{ loadError }}</div>
      </div>
    </div>
    <div v-else class="page-body">
      <div class="card text-center text-secondary" style="padding:36px 0">加载中…</div>
    </div>

    <!-- 驳回弹层 -->
    <van-popup v-model:show="showReject" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div style="padding:18px 16px calc(16px + env(safe-area-inset-bottom))">
        <div style="font-size:16px;font-weight:600;margin-bottom:12px">驳回原因</div>
        <div class="filter-tags">
          <button
            v-for="r in reasons"
            :key="r.code"
            class="filter-tag"
            :class="{ active: rejectCode === r.code }"
            type="button"
            @click="rejectCode = r.code"
          >{{ r.name }}</button>
        </div>
        <textarea
          v-model="rejectNote"
          class="form-input"
          rows="3"
          maxlength="200"
          placeholder="补充说明（选填，200字以内）"
          style="margin-top:12px;resize:none"
        ></textarea>
        <button class="btn btn-primary" style="width:100%;margin-top:12px" :disabled="submitting" @click="reject">
          确认驳回
        </button>
      </div>
    </van-popup>
  </div>
</template>
