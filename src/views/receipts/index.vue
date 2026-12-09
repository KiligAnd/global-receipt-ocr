<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog, showImagePreview } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { typeInfo } from '@/config/expenseTypes'
import { fmtForeign } from '@/utils/format'
import { useReceiptStore } from '@/stores/receipt'
import { useTripStore } from '@/stores/trip'
import { api } from '@/services/api'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const receiptStore = useReceiptStore()
const tripStore = useTripStore()

onMounted(() => {
  receiptStore.fetchReceipts(true)
  tripStore.fetchTrips()
})

const keyword = ref('')
const status = ref('all')
const STATUS_TABS = [
  { key: 'all', label: '全部' },
  { key: 'queued', label: '待识别' },
  { key: 'recognizing', label: '识别中' },
  { key: 'pending', label: '待确认' },
  { key: 'failed', label: '识别失败' },
  { key: 'confirmed', label: '已确认' },
  { key: 'used', label: '已使用' },
]

// 行程筛选（all/none/行程id）：多行程下快速查看各行程票据
const tripFilter = ref('all')
const tripChips = computed(() => [
  { key: 'all', label: '全部行程' },
  { key: 'none', label: '未归集' },
  ...tripStore.trips.map((t) => ({ key: t.id, label: t.title })),
])

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return receiptStore.receipts.filter((r) => {
    if (status.value !== 'all' && r.status !== status.value) return false
    if (tripFilter.value === 'none' && r.tripId) return false
    if (tripFilter.value !== 'all' && tripFilter.value !== 'none' && r.tripId !== tripFilter.value) return false
    if (kw && !(r.desc.toLowerCase().includes(kw) || (r.num || '').toLowerCase().includes(kw))) return false
    return true
  })
})

const active = ref(null)

// ===== 批量选择/删除：进入多选后每行左侧勾选，底部批量删除 =====
const selectionMode = ref(false)
const selectedIds = ref([])
const selectable = computed(() => filtered.value.filter((r) => r.status !== 'used'))
const allSelected = computed(() => selectable.value.length > 0 && selectable.value.every((r) => selectedIds.value.includes(r.id)))

// 行点击：多选模式下切换勾选，否则打开详情
function onItemClick(r) {
  if (selectionMode.value) {
    if (r.status !== 'used') toggleSelect(r)
    return
  }
  active.value = r
}
function toggleSelect(r) {
  const i = selectedIds.value.indexOf(r.id)
  i >= 0 ? selectedIds.value.splice(i, 1) : selectedIds.value.push(r.id)
}
function toggleAll() {
  if (allSelected.value) {
    selectedIds.value = selectedIds.value.filter((id) => !selectable.value.some((r) => r.id === id))
  } else {
    const cur = new Set(selectedIds.value)
    selectable.value.forEach((r) => cur.add(r.id))
    selectedIds.value = [...cur]
  }
}
function exitSelectionMode() {
  selectionMode.value = false
  selectedIds.value = []
}

const batchDeleting = ref(false)
async function batchDelete() {
  if (!selectedIds.value.length || batchDeleting.value) return
  showConfirmDialog({
    title: '批量删除票据？',
    message: `将删除 ${selectedIds.value.length} 张票据，已使用或已入清单的会自动跳过。`,
    confirmButtonText: '删除',
    confirmButtonColor: '#F53F3F',
    cancelButtonText: '取消',
  }).then(async () => {
    batchDeleting.value = true
    try {
      const r = await api.deleteReceipts(selectedIds.value)
      await receiptStore.fetchReceipts(true)
      exitSelectionMode()
      showToast(r.skipped ? `已删除${r.deleted}张，跳过${r.skipped}张` : `已删除${r.deleted}张`)
    } catch (e) {
      showToast(e.message || '删除失败')
    } finally {
      batchDeleting.value = false
    }
  }).catch(() => {})
}

// 中断恢复：待识别/识别中票据可从票据库重新触发识别（失败自动回退queued）
const recognizingOne = ref(false)
async function recognizeActive() {
  if (!active.value || recognizingOne.value) return
  recognizingOne.value = true
  try {
    const updated = await api.recognizeReceipt(active.value.id)
    receiptStore.applyReceipt(updated)
    active.value = updated
    showToast('识别完成，请核对后确认核算')
  } catch (e) {
    showToast(e.message || '识别失败')
  } finally {
    recognizingOne.value = false
  }
}

// 删除票据：未使用且未入清单的票据可删（used/已入清单由后端拦截），二次确认后调用
const deleting = ref(false)
async function deleteActive() {
  if (!active.value || deleting.value) return
  showConfirmDialog({
    title: '删除票据？',
    message: `将删除 ${active.value.num}（${active.value.desc || '未命名'}），删除后不可恢复。`,
    confirmButtonText: '删除',
    confirmButtonColor: '#F53F3F',
    cancelButtonText: '取消',
  }).then(async () => {
    deleting.value = true
    try {
      await api.deleteReceipt(active.value.id)
      receiptStore.removeReceipt(active.value.id)
      active.value = null
      showToast('已删除')
    } catch (e) {
      showToast(e.message || '删除失败')
    } finally {
      deleting.value = false
    }
  }).catch(() => {})
}

// 点击图片放大预览（多段图集可左右滑看）
function previewActiveImage() {
  const r = active.value
  if (!r) return
  const images = (Array.isArray(r.imageUrls) && r.imageUrls.length) ? r.imageUrls : (r.imageUrl ? [r.imageUrl] : [])
  if (!images.length) return
  showImagePreview({ images, startPosition: 0 })
}

// null统一"—"；审核状态徽章（对接8080识别结果）
const dash = (v) => (v == null || v === '' ? '—' : v)
const REVIEW_BADGES = {
  PASS: { cls: 'badge-success', text: '自动通过' },
  WARNING: { cls: 'badge-warning', text: '识别警告' },
  MANUAL_REVIEW: { cls: 'badge-danger', text: '转人工' },
}
const activeDetails = computed(() => (Array.isArray(active.value?.details) ? active.value.details : []))

// ===== 归入行程（active与store同引用，本地改tripId即同步列表） =====
const tripSheetShow = ref(false)
const assigning = ref(false)
const tripNameOf = (id) => tripStore.trips.find((t) => t.id === id)?.title || '已删除行程'
const tripActions = computed(() => {
  const acts = []
  if (active.value?.tripId) {
    acts.push({ name: '移出当前行程', tripId: 'REMOVE', color: '#e8463a' })
  }
  for (const t of tripStore.trips) {
    if (t.id === active.value?.tripId) continue
    acts.push({ name: t.title, subname: `${t.num} · ${t.count}张`, tripId: t.id })
  }
  acts.push({ name: '➕ 新建行程', tripId: 'NEW' })
  return acts
})
function openTripSheet() {
  if (active.value?.status !== 'confirmed' && active.value?.status !== 'used') {
    return showToast('票据确认核算后才可归集行程')
  }
  tripSheetShow.value = true
}
async function onTripSelect(action) {
  tripSheetShow.value = false
  if (!action?.tripId) return
  if (action.tripId === 'NEW') {
    router.push(`/trip/new?receiptId=${active.value.id}`)
    return
  }
  if (action.tripId === 'REMOVE') {
    if (assigning.value) return
    assigning.value = true
    try {
      await api.removeTripReceipt(active.value.tripId, active.value.id)
      active.value.tripId = null
      showToast('已移出行程')
    } catch (e) {
      showToast(e.message || '移出失败')
    } finally {
      assigning.value = false
    }
    return
  }
  if (assigning.value) return
  assigning.value = true
  try {
    const d = await api.addTripReceipts(action.tripId, [active.value.id])
    active.value.tripId = action.tripId
    showToast(d.movedFrom?.length ? `已归集（从${d.movedFrom.length}个行程移入）` : '已归集')
  } catch (e) {
    showToast(e.message || '归集失败')
  } finally {
    assigning.value = false
  }
}
</script>

<template>
  <div class="page-body with-tab">
    <input v-model="keyword" class="form-input" placeholder="🔍 搜索票据明细 / 编号...">

    <div style="display:flex;justify-content:space-between;align-items:center;padding:0 2px">
      <span style="font-size:12px;color:var(--text-secondary)">共 {{ filtered.length }} 张</span>
      <button v-if="!selectionMode" class="btn btn-outline btn-sm" type="button" @click="selectionMode = true">☑️ 批量删除</button>
      <button v-else class="btn btn-outline btn-sm" type="button" @click="exitSelectionMode">取消</button>
    </div>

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

    <!-- 行程筛选（多行程防混：快速隔离各行程票据） -->
    <div v-if="tripStore.trips.length" class="filter-tags" style="margin-top:8px">
      <button
        v-for="c in tripChips"
        :key="c.key"
        class="filter-tag"
        :class="{ active: tripFilter === c.key }"
        type="button"
        @click="tripFilter = c.key"
      >{{ c.label }}</button>
    </div>

    <div>
      <div
        v-for="r in filtered"
        :key="r.id"
        class="receipt-item"
        :class="{ used: r.status === 'used' }"
        @click="onItemClick(r)"
      >
        <input
          v-if="selectionMode"
          type="checkbox"
          class="ri-check"
          :checked="selectedIds.includes(r.id)"
          :disabled="r.status === 'used'"
          @click.stop
          @change="toggleSelect(r)"
        >
        <div class="ri-thumb">
          <img v-if="r.imageUrl" :src="r.imageUrl" alt="">
          <span v-else>🧾</span>
        </div>
        <div class="ri-info">
          <div class="ri-date">{{ r.date || '—' }}</div>
          <div class="ri-desc">{{ r.desc }}</div>
          <div class="ri-meta">
            <span class="tnum">{{ r.num }}</span>
            <span class="badge" :class="'badge-' + typeInfo(r.expenseType).badge">{{ typeInfo(r.expenseType).label }}</span>
            <span v-if="r.status === 'used'" style="font-size:10px">用于 {{ r.usedIn }}</span>
          </div>
        </div>
        <div class="ri-right">
          <div class="ri-amt tnum">{{ r.total == null ? '—' : fmtForeign(r.total, r.country) }}</div>
          <div class="ri-cur">{{ COUNTRIES[r.country].currency }}</div>
          <StatusBadge :status="r.status" />
        </div>
      </div>

      <div v-if="!filtered.length" class="card empty-state">
        <div class="empty-icon">🗂️</div>
        <div class="empty-text">没有符合条件的票据</div>
      </div>
    </div>

    <!-- 批量删除操作栏 -->
    <div v-if="selectionMode" class="batch-bar">
      <label class="batch-all">
        <input type="checkbox" :checked="allSelected" @change="toggleAll">
        全选
      </label>
      <button class="btn btn-primary btn-sm" :disabled="!selectedIds.length || batchDeleting" @click="batchDelete">
        🗑️ 删除（{{ selectedIds.length }}）
      </button>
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
        <div
          v-if="active.imageUrl"
          style="border-radius:var(--radius);overflow:hidden;border:1px solid var(--border-light);margin-bottom:12px;height:160px;background:var(--bg);cursor:pointer;position:relative"
          @click="previewActiveImage"
        >
          <img :src="active.imageUrl" style="width:100%;height:100%;object-fit:cover;display:block" alt="">
          <span style="position:absolute;right:8px;bottom:8px;font-size:11px;color:#fff;background:rgba(0,0,0,.45);padding:2px 8px;border-radius:10px">🔍 点击放大</span>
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

        <div v-if="active.tripId" class="detail-row" style="margin-top:8px">
          <span class="dl">所属行程</span><span class="dv" style="color:var(--primary)">{{ tripNameOf(active.tripId) }}</span>
        </div>

        <button
          class="btn btn-outline no-print" style="width:100%;margin-top:16px" type="button"
          :disabled="assigning" @click="openTripSheet"
        >🧳 {{ active.tripId ? '更换行程 / 移出' : '归入行程' }}</button>
        <button
          v-if="active.status !== 'used'"
          class="btn btn-outline no-print" style="width:100%;margin-top:10px;color:var(--danger);border-color:var(--danger)" type="button"
          :disabled="deleting" @click="deleteActive"
        >🗑️ 删除票据</button>
      </div>
    </van-popup>

    <!-- 归入行程选择 -->
    <van-action-sheet
      v-model:show="tripSheetShow"
      :actions="tripActions"
      cancel-text="取消"
      @select="onTripSelect"
    />
  </div>
</template>

<style scoped>
/* 批量选择：行内勾选框 */
.ri-check { width: 18px; height: 18px; accent-color: var(--primary); flex-shrink: 0; }
/* 批量删除底部操作栏 */
.batch-bar {
  position: fixed;
  left: 50%;
  bottom: 72px;
  transform: translateX(-50%);
  width: min(100%, 420px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  background: var(--card);
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  z-index: 100;
}
.batch-all { display: flex; align-items: center; gap: 6px; font-size: 13px; cursor: pointer; }
.batch-all input { width: 18px; height: 18px; accent-color: var(--primary); }
</style>
