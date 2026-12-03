<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { typeInfo } from '@/config/expenseTypes'
import { fmtForeign } from '@/utils/format'
import { api } from '@/services/api'
import { useReceiptStore } from '@/stores/receipt'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const receiptStore = useReceiptStore()

onMounted(() => receiptStore.fetchReceipts(true))

const keyword = ref('')
const status = ref('all')
const STATUS_TABS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待确认' },
  { key: 'confirmed', label: '已确认' },
  { key: 'used', label: '已使用' },
]

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return receiptStore.receipts.filter((r) => {
    if (status.value !== 'all' && r.status !== status.value) return false
    if (kw && !(r.desc.toLowerCase().includes(kw) || (r.num || '').toLowerCase().includes(kw))) return false
    return true
  })
})

const active = ref(null)

// null统一"—"；审核状态徽章（对接8080识别结果）
const dash = (v) => (v == null || v === '' ? '—' : v)
const REVIEW_BADGES = {
  PASS: { cls: 'badge-success', text: '自动通过' },
  WARNING: { cls: 'badge-warning', text: '识别警告' },
  MANUAL_REVIEW: { cls: 'badge-danger', text: '转人工' },
}
const activeDetails = computed(() => (Array.isArray(active.value?.details) ? active.value.details : []))

// 删除票据（仅未使用可删：已锁定/已在清单中由服务端409拦截并提示）
const deleting = ref(false)
async function onDelete(r) {
  if (r.status === 'used') return showToast('票据已随清单导出锁定，请先解散清单')
  if (deleting.value) return
  try {
    await showConfirmDialog({
      title: '删除票据',
      message: `确定删除 ${r.num} 吗？\n删除后不可恢复，识别图片将一并清除。`,
      confirmButtonText: '删除',
      confirmButtonColor: '#e8463a',
    })
  } catch { return }
  deleting.value = true
  try {
    await api.deleteReceipt(r.id)
    active.value = null
    showToast(`已删除 ${r.num}`)
    await receiptStore.fetchReceipts(true)
  } catch (e) {
    showToast(e.message || '删除失败')
  } finally {
    deleting.value = false
  }
}

</script>

<template>
  <div class="page-body with-tab">
    <input v-model="keyword" class="form-input" placeholder="🔍 搜索票据明细 / 编号...">

    <div class="filter-tags">
      <button
        v-for="t in STATUS_TABS"
        :key="t.key"
        class="filter-tag"
        :class="{ active: status === t.key }"
        type="button"
        @click="status = t.key"
      >{{ t.label }}</button>
    </div>

    <div>
      <div
        v-for="r in filtered"
        :key="r.id"
        class="receipt-item"
        :class="{ used: r.status === 'used' }"
        @click="active = r"
      >
        <div class="ri-thumb">
          <img v-if="r.imageUrl" :src="r.imageUrl" alt="">
          <span v-else>🧾</span>
        </div>
        <div class="ri-info">
          <div class="ri-date">{{ r.date }}</div>
          <div class="ri-desc">{{ r.desc }}</div>
          <div class="ri-meta">
            <span class="tnum">{{ r.num }}</span>
            <span class="badge" :class="'badge-' + typeInfo(r.expenseType).badge">{{ typeInfo(r.expenseType).label }}</span>
            <span v-if="r.status === 'used'" style="font-size:10px">用于 {{ r.usedIn }}</span>
          </div>
        </div>
        <div class="ri-right">
          <div class="ri-amt tnum">{{ fmtForeign(r.total, r.country) }}</div>
          <div class="ri-cur">{{ COUNTRIES[r.country].currency }}</div>
          <div style="display:flex;align-items:center;gap:6px">
            <StatusBadge :status="r.status" />
            <button
              v-if="r.status !== 'used'"
              class="ri-del"
              type="button"
              aria-label="删除票据"
              @click.stop="onDelete(r)"
            >🗑️</button>
          </div>
        </div>
      </div>

      <div v-if="!filtered.length" class="card empty-state">
        <div class="empty-icon">🗂️</div>
        <div class="empty-text">没有符合条件的票据</div>
      </div>
    </div>

    <button class="btn-float no-print" type="button" @click="router.push('/receipt/new')">+</button>

    <!-- 票据详情弹层 -->
    <van-popup :show="!!active" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)" @update:show="active = null">
      <div v-if="active" style="padding:20px 16px 28px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <span class="tnum" style="font-weight:700">{{ active.num }}</span>
          <span style="display:flex;gap:6px;align-items:center">
            <span v-if="active.reviewStatus" class="badge" :class="REVIEW_BADGES[active.reviewStatus]?.cls">{{ REVIEW_BADGES[active.reviewStatus]?.text || active.reviewStatus }}</span>
            <StatusBadge :status="active.status" />
          </span>
        </div>
        <div v-if="active.imageUrl" style="border-radius:var(--radius);overflow:hidden;border:1px solid var(--border-light);margin-bottom:12px">
          <img :src="active.imageUrl" style="width:100%;display:block" alt="">
        </div>
        <div class="detail-row"><span class="dl">日期</span><span class="dv">{{ active.date }}</span></div>
        <div class="detail-row"><span class="dl">商户名称</span><span class="dv">{{ dash(active.merchantName) }}</span></div>
        <div class="detail-row"><span class="dl">消费明细</span><span class="dv">{{ active.desc }}</span></div>
        <div class="detail-row"><span class="dl">总价</span><span class="dv tnum" style="font-weight:700">{{ fmtForeign(active.total, active.country) }} {{ COUNTRIES[active.country].currency }}</span></div>
        <div v-if="active.confidenceLevel" class="detail-row">
          <span class="dl">识别分档</span>
          <span class="dv">{{ { high: '清晰（高）', medium: '一般（中）', low: '模糊（低）' }[active.confidenceLevel] || active.confidenceLevel }}</span>
        </div>

        <!-- 识别明细（v2 items：名称/数量/小计） -->
        <div v-if="activeDetails.length" style="margin-top:12px">
          <div style="font-size:12px;font-weight:600;margin-bottom:6px">📋 识别明细（{{ activeDetails.length }}项）</div>
          <div
            v-for="(d, i) in activeDetails"
            :key="i"
            style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:7px 0;border-bottom:1px solid var(--border-light)"
          >
            <div style="flex:1;min-width:0;word-break:break-all">{{ dash(d.name) }}</div>
            <div style="text-align:right;white-space:nowrap;color:var(--text-secondary)">
              <div>{{ d.quantity == null ? '—' : `x${d.quantity}` }}</div>
              <div class="tnum" style="color:var(--text-primary);font-weight:500">{{ d.amount == null ? '—' : Number(d.amount).toLocaleString() }}</div>
            </div>
          </div>
        </div>

        <div v-if="active.status === 'used'" class="detail-row" style="margin-top:8px">
          <span class="dl">所属清单</span><span class="dv tnum" style="color:var(--primary)">{{ active.usedIn }}</span>
        </div>

        <button
          v-if="active.status !== 'used'"
          class="btn btn-outline no-print"
          style="width:100%;margin-top:16px;color:#e8463a;border-color:#e8463a"
          :disabled="deleting"
          type="button"
          @click="onDelete(active)"
        >🗑️ 删除票据</button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.ri-del {
  flex: none;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: transparent;
  padding: 0;
}
</style>
