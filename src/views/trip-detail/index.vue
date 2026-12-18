<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { fmtForeign, fmtTs } from '@/utils/format'
import { api, receiptThumbUrl } from '@/services/api'
import { useReceiptStore } from '@/stores/receipt'
import { useTripStore } from '@/stores/trip'
import { useConsumptionTypeStore } from '@/stores/consumptionType'
import StatusBadge from '@/components/common/StatusBadge.vue'

const route = useRoute()
const router = useRouter()
const receiptStore = useReceiptStore()
const typeStore = useConsumptionTypeStore()
const tripStore = useTripStore()

const trip = ref(null)

onMounted(async () => {
  await Promise.all([loadTrip(), receiptStore.fetchReceipts(true), tripStore.fetchTrips(true)])
})

async function loadTrip() {
  trip.value = await api.getTrip(route.params.id)
}

const cur = computed(() => (trip.value?.country ? COUNTRIES[trip.value.country] : null))
const receipts = computed(() => trip.value?.receipts || [])

// 缩略图：列表接口不返回图片字段，统一按票据 id 取原图；失败后回退占位图标，避免裂图
const thumbFailedIds = ref([])

function thumbSrc(receipt) {
  if (!receipt || thumbFailedIds.value.includes(receipt.id)) return ''
  return receiptThumbUrl(receipt)
}

function onThumbError(receipt) {
  if (receipt && !thumbFailedIds.value.includes(receipt.id)) {
    thumbFailedIds.value.push(receipt.id)
  }
}

// 状态机：active 可增删票据；grouped 禁增删；pushed 只读；archived 归档
const editable = computed(() => trip.value?.status === 'active')

// 统计：按主币种合计，多币种明细由后端 totals 提供
const stats = computed(() => {
  const primaryCurrency = cur.value?.currency
  const total = receipts.value
    .filter((r) => !primaryCurrency || r.currency === primaryCurrency)
    .reduce((s, r) => s + (r.total || 0), 0)
  return {
    count: receipts.value.length,
    used: receipts.value.filter((r) => r.status === 'used').length,
    total,
  }
})
const canCreateList = computed(() => receipts.value.some((r) => r.status === 'confirmed'))

// ===== 添加票据（候选：已确认、未归集、未入清单）=====
const showAdd = ref(false)
const addIds = ref([])
const adding = ref(false)
const candidates = computed(() =>
  receiptStore.receipts.filter((r) =>
    r.status === 'confirmed' &&
    !r.tripId &&
    !r.listId &&
    (!trip.value?.country || r.country === trip.value.country)
  )
)
function toggleAdd(r) {
  const i = addIds.value.indexOf(r.id)
  i >= 0 ? addIds.value.splice(i, 1) : addIds.value.push(r.id)
}
async function confirmAdd() {
  if (!addIds.value.length) return showToast('请勾选票据')
  if (adding.value) return
  adding.value = true
  try {
    const d = await api.addTripReceipts(trip.value.id, addIds.value)
    for (const rid of addIds.value) {
      const local = receiptStore.receipts.find((x) => x.id === rid)
      if (local) local.tripId = trip.value.id
    }
    addIds.value = []
    await Promise.all([loadTrip(), tripStore.fetchTrips(true)])
    showAdd.value = false
    showToast(d.movedFrom?.length ? `已归集${d.added}张（${d.movedFrom.length}张从其它行程移入）` : `已归集${d.added}张`)
  } catch (e) {
    showToast(e.message || '归集失败')
  } finally {
    adding.value = false
  }
}

// ===== 移出票据（仅解除归集，票据不受影响） =====
const removing = ref(false)
async function removeReceipt(r) {
  if (removing.value) return
  try {
    await showConfirmDialog({
      title: '移出票据',
      message: `确定将 ${r.num} 移出本行程？票据本身不受影响。`,
      confirmButtonText: '移出',
      cancelButtonText: '取消',
    })
  } catch { return }
  removing.value = true
  try {
    await api.removeTripReceipt(trip.value.id, r.id)
    const local = receiptStore.receipts.find((x) => x.id === r.id)
    if (local) local.tripId = null
    await Promise.all([loadTrip(), tripStore.fetchTrips(true)])
    showToast(`已移出 ${r.num}`)
  } catch (e) {
    showToast(e.message || '移出失败')
  } finally {
    removing.value = false
  }
}

// ===== 归档（有票据/清单时不能删除，只能归档）=====
async function archiveTrip() {
  try {
    await showConfirmDialog({
      title: '归档行程？',
      message: '归档后行程默认不在列表中显示，票据与清单不受影响。',
      confirmButtonText: '归档',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    const updated = await api.archiveTrip(trip.value.id)
    trip.value = { ...trip.value, ...updated }
    showToast('行程已归档')
    router.replace('/trips')
  } catch (e) {
    showToast(e.message || '归档失败')
  }
}

// ===== 删除（仅空行程）=====
async function onDeleteTrip() {
  try {
    await showConfirmDialog({
      title: '删除行程',
      message: '仅空行程可删除；有票据时请使用归档。',
      confirmButtonText: '删除',
      confirmButtonColor: '#e8463a',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    await api.deleteTrip(trip.value.id)
    tripStore.trips = tripStore.trips.filter((t) => t.id !== trip.value.id)
    showToast('行程已删除')
    router.replace('/trips')
  } catch (e) {
    showToast(e.message || '删除失败，请改用归档')
  }
}

const dash = (v) => (v == null || v === '' ? '—' : v)
</script>

<template>
  <div v-if="trip">
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>行程详情</h1>
    </div>

    <div class="page-body">
      <div class="card fade-up">
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;font-size:15px">{{ trip.title }}</div>
            <div class="tnum" style="font-size:11px;color:var(--text-secondary);margin-top:4px">
              {{ trip.num }} · {{ trip.dateFrom }} ~ {{ trip.dateTo }}
            </div>
          </div>
          <StatusBadge :status="trip.status" />
        </div>
        <div style="display:flex;gap:16px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-light);font-size:12px;align-items:center">
          <span>🧾 {{ stats.count }}张</span>
          <span v-if="stats.used" style="color:var(--warning)">已报销 {{ stats.used }}张</span>
          <span v-if="stats.total" class="tnum" style="margin-left:auto;color:var(--primary);font-weight:600">
            {{ fmtForeign(stats.total, trip.country) }} {{ cur?.currency }}
          </span>
        </div>
        <div v-if="trip.countries?.length" style="margin-top:8px;font-size:12px;color:var(--text-secondary)">
          国家：{{ trip.countries.map(c => COUNTRIES[c]?.name || c).join('、') }}
        </div>
      </div>

      <div style="display:flex;gap:8px;margin:10px 0">
        <button class="btn btn-outline btn-sm" style="flex:1;padding:10px 0" :disabled="!editable" @click="showAdd = true">＋ 添加票据</button>
        <button
          class="btn btn-primary btn-sm" style="flex:1;padding:10px 0"
          :disabled="!canCreateList"
          @click="router.push({ path: '/list/new', query: { tripId: trip.id } })"
        >创建费用清单</button>
      </div>
      <div v-if="!editable" style="font-size:11px;color:var(--text-tertiary);text-align:center;margin-top:-4px">
        {{ trip.status === 'grouped' ? '已组单：需先删除相关清单才能增删票据' : '已推送/已归档：只读' }}
      </div>
      <div v-else-if="!canCreateList" style="font-size:11px;color:var(--text-tertiary);text-align:center;margin-top:-4px">
        {{ stats.count ? '行程内票据均已报销，无法创建新清单' : '先归集票据后即可创建清单' }}
      </div>

      <div>
        <div
          v-for="r in receipts" :key="r.id"
          class="receipt-item" :class="{ used: r.status === 'used' }"
        >
          <div class="ri-thumb">
            <img
              v-if="thumbSrc(r)"
              :src="thumbSrc(r)"
              loading="lazy"
              alt=""
              @error="onThumbError(r)"
            >
            <span v-else>🧾</span>
          </div>
          <div class="ri-info">
            <div class="ri-date">{{ r.date }}</div>
            <div class="ri-desc">{{ r.desc }}</div>
            <div class="ri-meta">
              <span class="tnum">{{ r.num }}</span>
              <span class="badge" :class="'badge-' + typeStore.metaOf(r.expenseType).badge">{{ typeStore.labelOf(r.expenseType) }}</span>
              <span v-if="r.status === 'used'" style="font-size:10px">已报销 {{ r.usedIn }}</span>
            </div>
          </div>
          <div class="ri-right">
            <div class="ri-amt tnum">{{ fmtForeign(r.total, r.country) }}</div>
            <div class="ri-cur">{{ r.currency }}</div>
            <div style="display:flex;align-items:center;gap:6px">
              <StatusBadge :status="r.status" />
              <button v-if="editable && r.status !== 'used'" class="ri-del" type="button" @click="removeReceipt(r)">移出</button>
            </div>
          </div>
        </div>

        <div v-if="!receipts.length" class="card empty-state">
          <div class="empty-icon">🧾</div>
          <div class="empty-text">行程内暂无票据</div>
        </div>
      </div>

      <button
        v-if="trip.status !== 'archived'"
        class="btn btn-outline" style="width:100%;margin-top:16px" type="button"
        @click="archiveTrip"
      >📦 归档行程</button>
      <button
        class="btn btn-outline" style="width:100%;margin-top:10px;color:#e8463a;border-color:#e8463a"
        type="button" @click="onDeleteTrip"
      >🗑️ 删除行程（仅空行程）</button>
    </div>

    <!-- 添加票据抽屉 -->
    <van-popup v-model:show="showAdd" position="bottom" round style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div style="padding:16px 16px calc(16px + env(safe-area-inset-bottom))">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <span style="font-size:16px;font-weight:600">添加票据（{{ candidates.length }}张可选）</span>
          <button style="border:none;background:none;font-size:16px;color:var(--text-tertiary);cursor:pointer" type="button" @click="showAdd = false">✕</button>
        </div>
        <div style="max-height:52vh;overflow-y:auto">
          <label v-for="r in candidates" :key="r.id" class="check-row">
            <input type="checkbox" :checked="addIds.includes(r.id)" @change="toggleAdd(r)">
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ dash(r.desc) }}</div>
              <div style="font-size:11px;color:var(--text-secondary);margin-top:2px">
                {{ r.date }} · {{ r.num }}
              </div>
            </div>
            <div class="ck-price tnum">{{ fmtForeign(r.total, r.country) }}</div>
          </label>
          <div v-if="!candidates.length" class="empty-state">
            <div class="empty-icon">🗂️</div>
            <div class="empty-text">没有可归集的票据（需已确认、未归集、未入清单）</div>
          </div>
        </div>
        <button
          class="btn btn-primary" style="width:100%;margin-top:12px;padding:10px 0" type="button"
          :disabled="!addIds.length || adding" @click="confirmAdd"
        >{{ adding ? '归集中…' : `归集选中（${addIds.length}张）` }}</button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.ri-del {
  flex: none;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-secondary);
  padding: 0 10px;
  cursor: pointer;
}
</style>
