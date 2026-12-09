<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import { EXPENSE_TYPES } from '@/config/expenseTypes'
import { fmtForeign, fmtRmb, DEFAULT_RATES, currencyOf } from '@/utils/format'
import { useReceiptStore } from '@/stores/receipt'
import { useExpenseListStore } from '@/stores/expenseList'
import { useTripStore } from '@/stores/trip'

const route = useRoute()
const router = useRouter()
const receiptStore = useReceiptStore()
const listStore = useExpenseListStore()
const tripStore = useTripStore()

// 行程详情「创建费用清单」带tripId进入时自动预选并直接进入第二步
onMounted(async () => {
  await Promise.all([receiptStore.fetchReceipts(true), tripStore.fetchTrips(true)])
  const tid = String(route.query.tripId || '')
  if (tid) {
    const t = tripStore.trips.find((x) => x.id === tid)
    if (t) {
      selectedTripIds.value = [t.id]
      applyTripsToFilters()
      goStep2()
    }
  }
})

const step = ref(1)
const countryPickerShow = ref(false)

// ===== 关联行程（可多选）：确定后带出国家/日期，自动进入第二步并勾选行程票据 =====
const selectedTripIds = ref([])
const tripSheetShow = ref(false)
const draftTripIds = ref([]) // 弹层内临时勾选，点确定才提交
const selectedTrips = computed(() =>
  selectedTripIds.value.map((id) => tripStore.trips.find((t) => t.id === id)).filter(Boolean)
)

// 第一步输入框的行程摘要（单行程/多行程/未关联）
const tripSummary = computed(() => {
  const n = selectedTrips.value.length
  if (!n) return '不关联，手动筛选票据'
  const total = selectedTrips.value.reduce((s, t) => s + (t.count || 0), 0)
  if (n === 1) return `${selectedTrips.value[0].title}（${total}张）`
  return `${selectedTrips.value[0].title}等${n}个行程（共${total}张）`
})

// 票据是否归集到所选行程（用于第二步置顶/勾选/置灰判断）
const inSelectedTrip = (r) => r.tripId && selectedTripIds.value.includes(r.tripId)

function openTripSheet() {
  draftTripIds.value = [...selectedTripIds.value]
  tripSheetShow.value = true
}
function toggleDraftTrip(id) {
  const i = draftTripIds.value.indexOf(id)
  i >= 0 ? draftTripIds.value.splice(i, 1) : draftTripIds.value.push(id)
}

// 用所选行程带出筛选：国家取第一个行程，日期取所有行程的并集（仍可手动改）
function applyTripsToFilters() {
  const trips = selectedTrips.value
  if (!trips.length) return
  if (trips[0].country) filters.value.country = trips[0].country
  const froms = trips.map((t) => t.dateFrom).filter(Boolean).sort()
  const tos = trips.map((t) => t.dateTo).filter(Boolean).sort()
  if (froms.length) filters.value.from = froms[0]
  if (tos.length) filters.value.to = tos[tos.length - 1]
}

// 确定：提交多选 → 带出筛选 → 自动进入第二步
function confirmTrips() {
  selectedTripIds.value = [...draftTripIds.value]
  tripSheetShow.value = false
  if (!selectedTripIds.value.length) {
    showToast('已取消关联行程，可手动筛选')
    return
  }
  applyTripsToFilters()
  goStep2()
}

// 第一步：筛选（BR-201：国家单选+日期范围+类型多选；一个清单=一个国家=一个币种）
const filters = ref({ country: 'DE', from: '', to: '', types: [] })
const cur = computed(() => COUNTRIES[filters.value.country])

function toggleType(key) {
  const arr = filters.value.types
  const i = arr.indexOf(key)
  i >= 0 ? arr.splice(i, 1) : arr.push(key)
}

// 候选票据：已确认可勾选；已使用置灰演示锁定（BR-202/BR-402）；关联行程时行程票据置顶
const candidates = computed(() => {
  const ids = new Set(selectedTripIds.value)
  const hasTrip = ids.size > 0
  return receiptStore.receipts
    .filter((r) => {
      if (r.status === 'pending') return false
      // 手动筛选条件（国家/日期/类型），未选行程或未归集票据时使用
      const matchManual =
        r.country === filters.value.country &&
        (!filters.value.from || r.date >= filters.value.from) &&
        (!filters.value.to || r.date <= filters.value.to) &&
        (!filters.value.types.length || filters.value.types.includes(r.expenseType))
      if (!hasTrip) return matchManual
      // 已选行程：归集到所选行程的票据全量带出（跨国家/日期外也能带全）；归集到其它行程的排除
      if (r.tripId) return ids.has(r.tripId)
      return matchManual
    })
    .sort((a, b) => {
      const ta = hasTrip && a.tripId && ids.has(a.tripId) ? 1 : 0
      const tb = hasTrip && b.tripId && ids.has(b.tripId) ? 1 : 0
      if (ta !== tb) return tb - ta
      return a.date < b.date ? 1 : -1
    })
})

// 第二步：勾选（关联行程时仅自动勾选行程票据，其余候选可手动加勾）
const selectedIds = ref([])

function goStep2() {
  if (!candidates.value.length) return showToast('该筛选条件下没有可用票据')
  const ids = new Set(selectedTripIds.value)
  selectedIds.value = candidates.value
    .filter((r) => r.status === 'confirmed' && (!ids.size || (r.tripId && ids.has(r.tripId))))
    .map((r) => r.id)
  step.value = 2
}

function toggleSelect(r) {
  if (r.status === 'used') return
  // 已归「所选之外」行程的票据不可勾选（防不同行程发票混入同一清单）
  if (r.tripId && !selectedTripIds.value.includes(r.tripId)) return
  const i = selectedIds.value.indexOf(r.id)
  i >= 0 ? selectedIds.value.splice(i, 1) : selectedIds.value.push(r.id)
}

const selectedForeignTotal = computed(() =>
  candidates.value.filter((r) => selectedIds.value.includes(r.id)).reduce((s, r) => s + r.total, 0)
)

// 第三步：编辑清单（汇率行内编辑，实时计算人民币 BR-204/BR-207）
const round2 = (n) => Math.round(n * 100) / 100
const items = ref([])
const title = ref('')
const submitting = ref(false)

function goStep3() {
  if (!selectedIds.value.length) return showToast('请至少勾选一张票据')
  const rate = DEFAULT_RATES[currencyOf(filters.value.country)] ?? 1
  items.value = candidates.value
    .filter((r) => selectedIds.value.includes(r.id))
    .map((r) => ({
      receiptId: r.id,
      date: r.date,
      desc: r.desc,
      totalPrice: r.total,
      rate,
      rmb: round2(r.total * rate),
      remark: '',
    }))
  if (!title.value) {
    const ts = selectedTrips.value
    if (ts.length === 1) {
      title.value = `${ts[0].title}·报销清单`
    } else if (ts.length > 1) {
      title.value = `${ts[0].title}等${ts.length}个行程·报销清单`
    } else {
      title.value = `${new Date().getFullYear()}年${new Date().getMonth() + 1}月${cur.value.name}出差报销`
    }
  }
  step.value = 3
}

function onRateInput(it) {
  it.rmb = round2(it.totalPrice * (parseFloat(it.rate) || 0))
}

const foreignTotal = computed(() => items.value.reduce((s, it) => s + it.totalPrice, 0))
const rmbTotal = computed(() => items.value.reduce((s, it) => s + it.rmb, 0))

function buildPayload() {
  return {
    title: title.value.trim(),
    country: filters.value.country,
    tripIds: selectedTripIds.value.length ? selectedTripIds.value : null, // 来源行程（多选，追溯展示）
    items: items.value.map(({ receiptId, rate, rmb, remark }) => ({ receiptId, rate, rmb, remark })),
  }
}

// 保存草稿：票据不锁定
async function saveDraft() {
  if (!title.value.trim()) return showToast('请填写清单标题')
  if (!items.value.length) return showToast('清单明细为空')
  try {
    const list = await listStore.createList(buildPayload())
    showToast(`草稿已保存 ${list.num}`)
    router.replace(`/list/${list.id}`)
  } catch (e) {
    showToast(e.message || '保存失败')
  }
}

// 打印：二次确认 → 服务端事务级联锁定（BR-303/BR-304/BR-401）
function submitPrint() {
  if (!title.value.trim()) return showToast('请填写清单标题')
  if (!items.value.length) return showToast('清单明细为空')
  if (submitting.value) return
  showConfirmDialog({
    title: '确认打印清单？',
    message: `打印只记录打印时间，不再锁定票据；审核通过后票据才会标记为「已使用」。共 ${items.value.length} 张，确认打印？`,
    confirmButtonText: '确认打印',
    cancelButtonText: '再检查下',
  }).then(async () => {
    submitting.value = true
    try {
      const list = await listStore.createList(buildPayload())
      await listStore.printList(list.id)
      showToast('清单已保存并打印，可继续提交审核')
      setTimeout(() => router.replace(`/list/${list.id}`), 900)
    } catch (e) {
      showToast(e.message || '打印失败')
    } finally {
      submitting.value = false
    }
  }).catch(() => {})
}

function goBack() {
  if (step.value > 1) step.value--
  else router.back()
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="goBack()">← 返回</button>
      <h1>创建费用清单</h1>
    </div>

    <div class="page-body">
      <!-- 第一步：筛选票据 -->
      <template v-if="step === 1">
        <div class="step-section">
          <div class="step-header"><span class="step-num">1</span>筛选票据</div>
        </div>
        <div class="card" style="margin-bottom:10px">
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">关联行程（可多选，确定后自动带出国家/日期并进入下一步）</label>
            <input
              class="form-input" readonly
              :value="tripSummary"
              @click="openTripSheet"
            >
          </div>
        </div>
        <div class="card">
          <div class="form-group">
            <label class="form-label">出差国家（单币种清单）</label>
            <input
              class="form-input" readonly :value="`${cur.flag} ${cur.name}（${cur.currency}）`"
              @click="countryPickerShow = true"
            >
          </div>
          <div class="form-row">
            <div class="form-group">
              <label class="form-label">开始日期</label>
              <input v-model="filters.from" type="date" class="form-input">
            </div>
            <div class="form-group">
              <label class="form-label">结束日期</label>
              <input v-model="filters.to" type="date" class="form-input">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">费用类型（多选）</label>
            <div class="type-tabs">
              <button
                v-for="t in EXPENSE_TYPES" :key="t.key" type="button"
                class="type-tab" :class="{ active: filters.types.includes(t.key) }"
                @click="toggleType(t.key)"
              >{{ t.label }}</button>
            </div>
          </div>
        </div>

        <div class="fixed-bottom-bar">
          <div class="text-secondary">可入单票据 {{ candidates.filter(r => r.status === 'confirmed').length }} 张</div>
          <button class="btn btn-primary btn-sm" style="padding:10px 20px" @click="goStep2">下一步：选择票据</button>
        </div>
      </template>

      <!-- 第二步：选择票据 -->
      <template v-if="step === 2">
        <div class="step-section">
          <div class="step-header"><span class="step-num done">✓</span>筛选票据 · {{ cur.flag }} {{ cur.name }}</div>
          <div class="step-header"><span class="step-num">2</span>选择票据</div>
        </div>
        <div class="card" style="padding:4px 0">
          <label
            v-for="r in candidates" :key="r.id"
            class="check-row" :class="{ used: r.status === 'used' || (r.tripId && !inSelectedTrip(r)) }"
          >
            <input
              type="checkbox"
              :checked="selectedIds.includes(r.id)"
              :disabled="r.status === 'used' || (r.tripId && !inSelectedTrip(r))"
              @change="toggleSelect(r)"
            >
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.desc }}</div>
              <div style="font-size:11px;color:var(--text-secondary);margin-top:2px">
                {{ r.date }} · {{ r.num }}
                <span v-if="inSelectedTrip(r)" class="badge badge-primary" style="margin-left:2px">本行程</span>
                <span v-else-if="r.tripId" class="badge badge-gray" style="margin-left:2px">已归行程</span>
                <span v-if="r.status === 'used'" style="color:var(--danger)">已用于 {{ r.usedIn }}，不可重复报销</span>
              </div>
            </div>
            <div class="ck-price tnum">{{ fmtForeign(r.total, r.country) }}</div>
          </label>
          <div v-if="!candidates.length" class="empty-state">
            <div class="empty-icon">🗂️</div>
            <div class="empty-text">没有符合条件的票据</div>
          </div>
        </div>

        <div class="fixed-bottom-bar">
          <div style="font-size:13px">
            <span>{{ selectedIds.length }}</span>张 · 合计 <strong class="tnum">{{ fmtForeign(selectedForeignTotal, filters.country) }}</strong>
          </div>
          <button class="btn btn-primary btn-sm" style="padding:10px 20px" :disabled="!selectedIds.length" @click="goStep3">下一步：编辑清单</button>
        </div>
      </template>

      <!-- 第三步：编辑清单 -->
      <template v-if="step === 3">
        <div class="step-section">
          <div class="step-header"><span class="step-num done">✓</span>选择票据 · {{ items.length }}张</div>
          <div class="step-header"><span class="step-num">3</span>编辑清单</div>
        </div>

        <div class="card">
          <label class="form-label">清单标题</label>
          <input v-model="title" class="form-input" placeholder="如：2026年9月德国出差报销">
        </div>

        <div class="biz-table-wrap">
          <table class="biz-table">
            <thead>
              <tr><th>日期</th><th>明细</th><th>总价</th><th>汇率</th><th>人民币</th><th>备注</th></tr>
            </thead>
            <tbody>
              <tr v-for="it in items" :key="it.receiptId">
                <td class="tnum">{{ it.date.slice(5) }}</td>
                <td style="max-width:88px;overflow:hidden;text-overflow:ellipsis" :title="it.desc">{{ it.desc }}</td>
                <td class="tnum">{{ fmtForeign(it.totalPrice, filters.country) }}</td>
                <td><input v-model="it.rate" type="number" step="0.0001" inputmode="decimal" @input="onRateInput(it)"></td>
                <td class="tnum" style="color:var(--primary);font-weight:600">{{ fmtRmb(it.rmb) }}</td>
                <td><input v-model="it.remark" type="text" placeholder="备注"></td>
              </tr>
              <tr class="total-row">
                <td colspan="2">合计</td>
                <td class="tnum">{{ fmtForeign(foreignTotal, filters.country) }}</td>
                <td></td>
                <td class="tnum" style="color:var(--primary)">{{ fmtRmb(rmbTotal) }}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="fixed-bottom-bar">
          <div style="font-size:13px">
            共{{ items.length }}条 · 人民币合计 <strong class="tnum" style="color:var(--primary)">{{ fmtRmb(rmbTotal) }}</strong>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-outline btn-sm" style="padding:10px 16px" @click="saveDraft">保存草稿</button>
            <button class="btn btn-primary btn-sm" style="padding:10px 16px" :disabled="submitting" @click="submitPrint">🖨️ 打印清单</button>
          </div>
        </div>
      </template>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="filters.country" />

    <!-- 关联行程多选 -->
    <van-popup v-model:show="tripSheetShow" position="bottom" round style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div class="trip-sheet">
        <div class="ts-head">
          <span class="ts-title">选择行程（可多选）</span>
          <button class="ts-close" type="button" @click="tripSheetShow = false">✕</button>
        </div>
        <div v-if="!tripStore.trips.length" class="ts-empty">暂无行程，请先在「我的行程」创建</div>
        <div v-else class="ts-list">
          <label v-for="t in tripStore.trips" :key="t.id" class="check-row">
            <input type="checkbox" :checked="draftTripIds.includes(t.id)" @change="toggleDraftTrip(t.id)">
            <div style="flex:1;min-width:0">
              <div style="font-size:14px;font-weight:500">{{ t.title }}</div>
              <div style="font-size:11px;color:var(--text-secondary)">{{ t.num }} · {{ t.count }}张</div>
            </div>
          </label>
        </div>
        <div class="ts-foot">
          <button v-if="draftTripIds.length" class="ts-clear" type="button" @click="draftTripIds = []">不关联行程</button>
          <span v-else></span>
          <button class="btn btn-primary ts-confirm" type="button" @click="confirmTrips">确定</button>
        </div>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
/* 行程多选弹层 */
.trip-sheet { padding: 16px 16px calc(16px + env(safe-area-inset-bottom)); }
.ts-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.ts-title { font-size: 16px; font-weight: 600; }
.ts-close { border: none; background: none; font-size: 16px; color: var(--text-tertiary); padding: 4px; cursor: pointer; }
.ts-empty { padding: 24px 0; text-align: center; color: var(--text-tertiary); font-size: 13px; }
.ts-list { margin: 0 -12px; max-height: 40vh; overflow-y: auto; }
.ts-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; }
.ts-clear { border: none; background: none; color: var(--danger); font-size: 13px; padding: 8px 0; cursor: pointer; }
.ts-confirm { padding: 10px 28px; }
</style>
