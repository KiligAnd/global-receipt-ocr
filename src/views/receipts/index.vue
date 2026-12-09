<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog, showImagePreview } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { typeInfo, typeActions } from '@/config/expenseTypes'
import { useReceiptStore } from '@/stores/receipt'
import { useTripStore } from '@/stores/trip'
import { api } from '@/services/api'
import CountryPicker from '@/components/common/CountryPicker.vue'
import ExpenseTypePicker from '@/components/common/ExpenseTypePicker.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const receiptStore = useReceiptStore()
const tripStore = useTripStore()

// ===== 顶部查询区 =====
// 第一行：状态、行程；第二行：日期、模糊查询、查询按钮；第三行：国家、消费类型
const status = ref('all')
const tripFilter = ref('all')

const dateFrom = ref('')
const dateTo = ref('')
const keyword = ref('') // 输入框内容
const appliedKeyword = ref('') // 点“查询”后才生效，避免边输边闪

// 国家 + 费用类型（点开弹层，可输入搜索）
const country = ref('')
const types = ref([])

const showDatePop = ref(false)
const showTypeFilter = ref(false)
const countryPickerShow = ref(false)
const dateDraft = reactive({ from: '', to: '' })

// 输入框被清空时同步清掉已生效的查询词，避免列表还停在上一次结果
watch(keyword, (v) => {
  if (!v.trim()) appliedKeyword.value = ''
})

function runQuery() {
  appliedKeyword.value = keyword.value.trim()
}

// 是否还有任何生效的筛选条件（决定清除按钮的可用状态）
const hasActiveQuery = computed(() => {
  return status.value !== 'all' ||
    tripFilter.value !== 'all' ||
    !!country.value ||
    types.value.length > 0 ||
    !!dateFrom.value ||
    !!dateTo.value ||
    !!appliedKeyword.value
})

// 一键清除全部条件：状态、行程、国家、类型、日期、关键字
function clearAllQuery() {
  status.value = 'all'
  tripFilter.value = 'all'
  country.value = ''
  types.value = []
  dateFrom.value = ''
  dateTo.value = ''
  keyword.value = ''
  appliedKeyword.value = ''
}

// 汇率台账：用于未入清单票据的人民币参考金额
const rateMap = ref({})

onMounted(async () => {
  receiptStore.fetchReceipts(true)
  tripStore.fetchTrips()
  try {
    const list = await api.rates()
    const map = {}
    for (const item of list) map[item.currency] = item.rate
    rateMap.value = map
  } catch {
    // 汇率取不到不影响列表，只是不显示参考人民币
  }
})

// ===== 下拉选项 =====
const STATUS_OPTIONS = [
  { text: '全部状态', value: 'all' },
  { text: '识别中', value: 'recognizing' },
  { text: '待确认', value: 'pending' },
  { text: '识别失败', value: 'failed' },
  { text: '已确认', value: 'confirmed' },
  { text: '已使用', value: 'used' },
]

const tripOptions = computed(() => [
  { text: '不限行程', value: 'all' },
  { text: '未归集', value: 'none' },
  ...tripStore.trips.map((t) => ({ text: t.title, value: t.id })),
])

// 第一行两个筛选用紧凑按钮 + 底部选择器
// 不用下拉菜单组件：它会把整条工具栏横向拉满，和下面一行按钮的视觉重量不一致
const showStatusFilter = ref(false)
const showTripFilter = ref(false)

const statusLabel = computed(() => STATUS_OPTIONS.find((o) => o.value === status.value)?.text || '全部状态')
const tripLabel = computed(() => tripOptions.value.find((o) => o.value === tripFilter.value)?.text || '不限行程')

const statusActions = computed(() =>
  STATUS_OPTIONS.map((o) => ({ name: o.value === status.value ? `${o.text} ✓` : o.text, value: o.value }))
)
const tripFilterActions = computed(() =>
  tripOptions.value.map((o) => ({ name: o.value === tripFilter.value ? `${o.text} ✓` : o.text, value: o.value }))
)

function pickStatus(action) {
  status.value = action.value
  showStatusFilter.value = false
}

function pickTripFilter(action) {
  tripFilter.value = action.value
  showTripFilter.value = false
}

const tripNameOf = (id) => tripStore.trips.find((t) => t.id === id)?.title || ''

// ===== 过滤（当前在本地过滤，数据量上来后可切到服务端查询参数）=====
const keywordLower = computed(() => appliedKeyword.value.toLowerCase())

const filtered = computed(() => {
  return receiptStore.receipts.filter((r) => {
    if (status.value !== 'all' && r.status !== status.value) return false

    if (tripFilter.value === 'none' && r.tripId) return false
    if (tripFilter.value !== 'all' && tripFilter.value !== 'none' && r.tripId !== tripFilter.value) return false

    if (country.value && r.country !== country.value) return false
    if (dateFrom.value && (!r.date || r.date < dateFrom.value)) return false
    if (dateTo.value && (!r.date || r.date > dateTo.value)) return false
    if (types.value.length && !types.value.includes(r.expenseType)) return false

    if (keywordLower.value) {
      const text = `${r.merchantName || ''} ${r.desc || ''} ${r.num || ''} ${r.invoiceNo || ''}`.toLowerCase()
      if (!text.includes(keywordLower.value)) return false
    }
    return true
  })
})

// ===== 筛选条件摘要 =====
const hasAnyFilter = computed(() => !!country.value || !!types.value.length || !!dateFrom.value || !!dateTo.value)
const typeLabel = computed(() => {
  if (!types.value.length) return '全部类型'
  if (types.value.length === 1) return typeInfo(types.value[0]).label
  return `${types.value.length} 个类型`
})
const dateLabel = computed(() => {
  if (!dateFrom.value && !dateTo.value) return '日期'
  const short = (d) => (d ? d.slice(5) : '…')
  return `${short(dateFrom.value)}~${short(dateTo.value)}`
})

const countryName = computed(() => (country.value ? COUNTRIES[country.value]?.name || country.value : ''))
const countryLabel = computed(() => (country.value ? COUNTRIES[country.value]?.name || country.value : '全部国家'))

function toggleType(key) {
  const i = types.value.indexOf(key)
  if (i >= 0) types.value.splice(i, 1)
  else types.value.push(key)
}

function resetFilters() {
  country.value = ''
  types.value = []
  dateFrom.value = ''
  dateTo.value = ''
}

function openDatePop() {
  dateDraft.from = dateFrom.value
  dateDraft.to = dateTo.value
  showDatePop.value = true
}

function applyDate() {
  if (dateDraft.from && dateDraft.to && dateDraft.from > dateDraft.to) {
    return showToast('开始日期不能晚于结束日期')
  }
  dateFrom.value = dateDraft.from
  dateTo.value = dateDraft.to
  showDatePop.value = false
}

// 快捷区间：近7天 / 近30天 / 本月
function pickQuickRange(days) {
  const today = new Date()
  const fmt = (d) => d.toISOString().slice(0, 10)
  if (days === 0) {
    const first = new Date(today.getFullYear(), today.getMonth(), 1)
    dateDraft.from = fmt(first)
    dateDraft.to = fmt(today)
    return
  }
  const start = new Date(today.getTime() - (days - 1) * 86400000)
  dateDraft.from = fmt(start)
  dateDraft.to = fmt(today)
}

// ===== 卡片展示 =====
const currencyOf = (r) => r.currency || COUNTRIES[r.country]?.currency || ''

// 金额按币种小数位展示（JPY/IDR 等零小数位币种不显示 .00）
function amountText(r) {
  if (r.total == null) return '—'
  const zeroDecimal = ['JPY', 'IDR', 'VND', 'KRW'].includes(currencyOf(r))
  return Number(r.total).toLocaleString(undefined, {
    minimumFractionDigits: zeroDecimal ? 0 : 2,
    maximumFractionDigits: zeroDecimal ? 0 : 2,
  })
}

const rmbText = (value) => `¥${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// 汇率单价：小额币种（IDR 等）需要更多小数位，否则会显示成 ¥0.00
function rateValueText(rate) {
  const n = Number(rate)
  const digits = n >= 1 ? 4 : 6
  const text = n.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')
  return `¥${text}`
}

// 金额展示：人民币为主，外币为辅
// 已入清单用清单换算金额；未入清单用参考汇率折算并标注；两者都没有时退回外币
function moneyOf(r) {
  if (r.total == null) return { primary: '—', foreign: '', rate: '', ref: false }

  const foreign = `${amountText(r)} ${currencyOf(r)}`

  if (r.listRmb != null) {
    return { primary: rmbText(r.listRmb), foreign, rate: '', ref: false }
  }

  const rate = rateMap.value[currencyOf(r)]
  if (!rate) return { primary: foreign, foreign: '', rate: '', ref: false }

  const rmb = Math.round(Number(r.total) * Number(rate) * 100) / 100
  return {
    primary: rmbText(rmb),
    foreign,
    rate: `1 ${currencyOf(r)}≈${rateValueText(rate)} · 参考`,
    ref: true,
  }
}

const merchantOf = (r) => r.merchantName || '未识别商户'

// ===== 详情弹层 =====
const active = ref(null)

function openDetail(r) {
  active.value = r
}

function previewActiveImage() {
  const r = active.value
  if (!r) return
  const images = (Array.isArray(r.imageUrls) && r.imageUrls.length) ? r.imageUrls : (r.imageUrl ? [r.imageUrl] : [])
  if (!images.length) return
  showImagePreview({ images, startPosition: 0 })
}

const REVIEW_BADGES = {
  PASS: { cls: 'badge-success', text: '自动通过' },
  WARNING: { cls: 'badge-warning', text: '识别警告' },
  MANUAL_REVIEW: { cls: 'badge-danger', text: '转人工' },
}
const activeDetails = computed(() => (Array.isArray(active.value?.details) ? active.value.details : []))
const dash = (v) => (v == null || v === '' ? '—' : v)

// ===== 长按进入多选 =====
const selectionMode = ref(false)
const selectedIds = ref([])
const longPressAt = ref(0)
let pressTimer = null

function cancelPress() {
  if (pressTimer) {
    clearTimeout(pressTimer)
    pressTimer = null
  }
}

function onTouchStart(r) {
  if (selectionMode.value) return
  pressTimer = setTimeout(() => {
    longPressAt.value = Date.now()
    enterSelection(r)
  }, 450)
}

function enterSelection(r) {
  selectionMode.value = true
  if (r && !selectedIds.value.includes(r.id)) selectedIds.value.push(r.id)
}

function exitSelection() {
  selectionMode.value = false
  selectedIds.value = []
}

function toggleSelect(r) {
  const i = selectedIds.value.indexOf(r.id)
  if (i >= 0) selectedIds.value.splice(i, 1)
  else selectedIds.value.push(r.id)
}

// 全选只覆盖可操作的票据，已使用的不参与，避免一按就全部按钮置灰
function selectAll() {
  selectedIds.value = filtered.value.filter((r) => r.status !== 'used').map((r) => r.id)
}

// 长按后浏览器还会补一次 click，这里按时间戳忽略，避免刚选中又被切掉
function onCardClick(r) {
  if (Date.now() - longPressAt.value < 700) return
  if (selectionMode.value) {
    toggleSelect(r)
    return
  }
  openDetail(r)
}

const selectedReceipts = computed(() =>
  receiptStore.receipts.filter((r) => selectedIds.value.includes(r.id))
)
const allPending = computed(() =>
  selectedReceipts.value.length > 0 && selectedReceipts.value.every((r) => r.status === 'pending')
)
const allAssignable = computed(() =>
  selectedReceipts.value.length > 0 &&
  selectedReceipts.value.every((r) => r.status === 'confirmed' && !r.listId)
)
const allEditable = computed(() =>
  selectedReceipts.value.length > 0 &&
  selectedReceipts.value.every((r) => r.status !== 'used' && !r.listId)
)

// ===== 批量操作 =====
const batchBusy = ref(false)

async function batchConfirm() {
  if (!allPending.value || batchBusy.value) return
  batchBusy.value = true
  try {
    const res = await api.batchConfirmReceipts(selectedIds.value)
    await receiptStore.fetchReceipts(true)
    if (res.failed.length) {
      showToast(`已确认 ${res.ok.length} 张，${res.failed.length} 张需逐张处理：${res.failed[0].reason}`)
    } else {
      showToast(`已确认 ${res.ok.length} 张`)
    }
    exitSelection()
  } catch (e) {
    showToast(e.message || '批量确认失败')
  } finally {
    batchBusy.value = false
  }
}

// 归入行程：只列进行中的行程，已推送/已归档不允许再加票
const showTripPicker = ref(false)
const assignableTrips = computed(() => tripStore.trips.filter((t) => t.status === 'active'))

async function batchAssign(tripId) {
  showTripPicker.value = false
  if (!tripId || batchBusy.value) return
  batchBusy.value = true
  try {
    const res = await api.addTripReceipts(tripId, selectedIds.value)
    await Promise.all([receiptStore.fetchReceipts(true), tripStore.fetchTrips(true)])
    showToast(`已归集 ${res.added} 张${res.movedFrom?.length ? `，${res.movedFrom.length} 张从其它行程移入` : ''}`)
    exitSelection()
  } catch (e) {
    showToast(e.message || '归集失败')
  } finally {
    batchBusy.value = false
  }
}

const showTypePicker = ref(false)

async function batchChangeType(key) {
  showTypePicker.value = false
  if (!key || batchBusy.value) return
  batchBusy.value = true
  try {
    const res = await api.batchExpenseType(selectedIds.value, key)
    await receiptStore.fetchReceipts(true)
    showToast(res.skipped?.length
      ? `已调整 ${res.updated} 张，${res.skipped.length} 张因已入清单被跳过`
      : `已调整 ${res.updated} 张`)
    exitSelection()
  } catch (e) {
    showToast(e.message || '调整失败')
  } finally {
    batchBusy.value = false
  }
}

function batchDelete() {
  if (!allEditable.value || batchBusy.value) return
  showConfirmDialog({
    title: '批量删除票据？',
    message: `将删除 ${selectedIds.value.length} 张票据，已使用或已入清单的会被跳过。`,
    confirmButtonText: '删除',
    confirmButtonColor: '#F53F3F',
    cancelButtonText: '取消',
  }).then(async () => {
    batchBusy.value = true
    try {
      const res = await api.deleteReceipts(selectedIds.value)
      await receiptStore.fetchReceipts(true)
      exitSelection()
      showToast(res.skipped ? `已删除 ${res.deleted} 张，跳过 ${res.skipped} 张` : `已删除 ${res.deleted} 张`)
    } catch (e) {
      showToast(e.message || '删除失败')
    } finally {
      batchBusy.value = false
    }
  }).catch(() => {})
}

// 失败票据重试识别
const retryingId = ref('')

async function retryOne(r) {
  if (retryingId.value) return
  retryingId.value = r.id
  try {
    const updated = await api.retryReceipt(r.id)
    receiptStore.applyReceipt(updated)
    if (active.value?.id === r.id) active.value = updated
    showToast('已重新提交识别')
  } catch (e) {
    showToast(e.message || '重试失败')
  } finally {
    retryingId.value = ''
  }
}

// ===== 单张：归入行程 / 删除 =====
const tripSheetShow = ref(false)
const assigning = ref(false)
const tripActions = computed(() => {
  const acts = []
  const r = active.value
  if (r?.tripId) acts.push({ name: '移出当前行程', tripId: 'REMOVE', color: '#e8463a' })
  for (const t of assignableTrips.value) {
    if (t.id === r?.tripId) continue
    acts.push({ name: t.title, subname: `${t.num} · ${t.count}张`, tripId: t.id })
  }
  acts.push({ name: '➕ 新建行程', tripId: 'NEW' })
  return acts
})

function openTripSheet() {
  const s = active.value?.status
  if (s !== 'confirmed' && s !== 'used') return showToast('票据确认核算后才可归集行程')
  tripSheetShow.value = true
}

async function onTripSelect(action) {
  tripSheetShow.value = false
  if (!action?.tripId || assigning.value) return
  if (action.tripId === 'NEW') {
    router.push(`/trip/new?receiptId=${active.value.id}`)
    return
  }
  assigning.value = true
  try {
    if (action.tripId === 'REMOVE') {
      await api.removeTripReceipt(active.value.tripId, active.value.id)
      active.value.tripId = null
      showToast('已移出行程')
    } else {
      const res = await api.addTripReceipts(action.tripId, [active.value.id])
      active.value.tripId = action.tripId
      showToast(res.movedFrom?.length ? `已归集（从${res.movedFrom.length}个行程移入）` : '已归集')
    }
    tripStore.fetchTrips(true)
  } catch (e) {
    showToast(e.message || '操作失败')
  } finally {
    assigning.value = false
  }
}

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
</script>

<template>
  <div class="page-body with-tab" :class="{ 'has-batch-bar': selectionMode }">
    <!-- 第一行：状态 / 行程 / 国家 / 消费类型 -->
    <div class="query-row1">
      <button class="dd-btn" :class="{ active: status !== 'all' }" type="button" @click="showStatusFilter = true">
        <span class="dd-text">{{ statusLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: tripFilter !== 'all' }" type="button" @click="showTripFilter = true">
        <span class="dd-text">{{ tripLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: !!country }" type="button" @click="countryPickerShow = true">
        <span class="dd-text">{{ countryLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: types.length > 0 }" type="button" @click="showTypeFilter = true">
        <span class="dd-text">{{ typeLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button
        class="dd-clear"
        type="button"
        title="清除全部筛选"
        :disabled="!hasActiveQuery"
        @click="clearAllQuery"
      >✕</button>
    </div>

    <!-- 第二行：日期 + 模糊查询 + 查询 -->
    <div class="query-row2">
      <button class="date-btn" :class="{ active: !!dateFrom || !!dateTo }" type="button" @click="openDatePop">
        <span class="date-ico">📅</span>{{ dateLabel }}
      </button>
      <input
        v-model="keyword"
        class="search-input"
        placeholder="编号 / 商户 / 票号，如 20261209"
        @keyup.enter="runQuery"
      >
      <button class="search-btn" type="button" @click="runQuery">查询</button>
    </div>

    <!-- 第三行已并入第一行，这里保留空位由样式控制间距 -->

    <!-- 命中的筛选条件（只在有筛选时出现） -->
    <div v-if="hasAnyFilter" class="active-filters">
      <button v-if="country" class="af-chip" type="button" @click="country = ''">{{ countryName }} ✕</button>
      <button v-if="dateFrom || dateTo" class="af-chip" type="button" @click="dateFrom = ''; dateTo = ''">{{ dateLabel }} ✕</button>
      <button v-for="t in types" :key="t" class="af-chip" type="button" @click="toggleType(t)">{{ typeInfo(t).label }} ✕</button>
      <button class="af-reset" type="button" @click="resetFilters">重置</button>
    </div>

    <!-- 计数 / 多选入口 -->
    <div class="list-head">
      <span class="list-count">共 {{ filtered.length }} 张</span>
      <span class="list-actions">
        <template v-if="selectionMode">
          <button class="link-btn" type="button" @click="selectAll">全选</button>
          <button class="link-btn" type="button" @click="exitSelection">取消</button>
        </template>
        <button v-else class="link-btn" type="button" @click="enterSelection(null)">选择</button>
      </span>
    </div>

    <!-- 卡片流 -->
    <div>
      <div
        v-for="r in filtered"
        :key="r.id"
        class="rc"
        :class="{ used: r.status === 'used', selecting: selectionMode, checked: selectedIds.includes(r.id) }"
        @click="onCardClick(r)"
        @touchstart.passive="onTouchStart(r)"
        @touchmove.passive="cancelPress"
        @touchend="cancelPress"
        @touchcancel="cancelPress"
      >
        <div class="rc-thumb">
          <img v-if="r.imageUrl" :src="r.imageUrl" alt="">
          <span v-else>🧾</span>
          <span v-if="selectionMode" class="rc-check" :class="{ on: selectedIds.includes(r.id) }">
            {{ selectedIds.includes(r.id) ? '✓' : '' }}
          </span>
        </div>

        <div class="rc-main">
          <div class="rc-top">
            <span class="rc-merchant">{{ merchantOf(r) }}</span>
            <StatusBadge :status="r.status" />
          </div>

          <div class="rc-meta">
            <span>{{ r.date || '无日期' }}</span>
            <span class="dot">·</span>
            <span>{{ typeInfo(r.expenseType).label }}</span>
            <template v-if="r.tripId">
              <span class="dot">·</span>
              <span class="rc-trip">{{ tripNameOf(r.tripId) }}</span>
            </template>
            <template v-if="r.status === 'used' && r.usedIn">
              <span class="dot">·</span>
              <span class="rc-listno">{{ r.usedIn }}</span>
            </template>
          </div>

          <div class="rc-num">{{ r.num }}</div>

          <div v-if="r.status === 'failed'" class="rc-fail">
            <span class="rc-fail-text">{{ r.failReason || '识别失败' }}</span>
            <button class="rc-retry" type="button" @click.stop="retryOne(r)">
              {{ retryingId === r.id ? '提交中…' : '重试' }}
            </button>
          </div>
          <div v-else class="rc-money">
            <span class="rc-amt">{{ moneyOf(r).primary }}</span>
            <span v-if="moneyOf(r).foreign" class="rc-cur">{{ moneyOf(r).foreign }}</span>
            <span v-if="moneyOf(r).rate" class="rc-ref is-ref">{{ moneyOf(r).rate }}</span>
          </div>
        </div>
      </div>

      <div v-if="!filtered.length" class="card empty-state">
        <div class="empty-icon">🗂️</div>
        <div class="empty-text">{{ hasAnyFilter ? '没有符合筛选条件的票据' : '票据库还是空的，先去录入票据' }}</div>
      </div>
    </div>

    <!-- 批量操作栏 -->
    <div v-if="selectionMode" class="batch-bar">
      <button class="bb-btn" type="button" :disabled="!allPending || batchBusy" @click="batchConfirm">
        <span class="bb-ico">✅</span><span>确认</span>
      </button>
      <button class="bb-btn" type="button" :disabled="!allAssignable || batchBusy" @click="showTripPicker = true">
        <span class="bb-ico">🧳</span><span>归入行程</span>
      </button>
      <button class="bb-btn" type="button" :disabled="!allEditable || batchBusy" @click="showTypePicker = true">
        <span class="bb-ico">🏷️</span><span>改类型</span>
      </button>
      <button class="bb-btn danger" type="button" :disabled="!allEditable || batchBusy" @click="batchDelete">
        <span class="bb-ico">🗑️</span><span>删除</span>
      </button>
    </div>

    <button class="btn-float no-print" type="button" @click="router.push('/receipt/new')">+</button>

    <!-- 详情弹层 -->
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
          class="detail-img"
          @click="previewActiveImage"
        >
          <img :src="active.imageUrl" alt="">
          <span class="detail-img-tip">🔍 点击放大</span>
        </div>

        <div class="detail-row"><span class="dl">日期</span><span class="dv">{{ dash(active.date) }}</span></div>
        <div class="detail-row"><span class="dl">商户名称</span><span class="dv">{{ dash(active.merchantName) }}</span></div>
        <div class="detail-row"><span class="dl">消费明细</span><span class="dv">{{ active.desc }}</span></div>
        <div class="detail-row">
          <span class="dl">票面金额</span>
          <span class="dv tnum">{{ amountText(active) }} {{ currencyOf(active) }}</span>
        </div>
        <div v-if="moneyOf(active).foreign" class="detail-row">
          <span class="dl">人民币{{ moneyOf(active).ref ? '（参考）' : '' }}</span>
          <span class="dv tnum" style="font-weight:700;color:var(--primary)">{{ moneyOf(active).primary }}</span>
        </div>
        <div v-if="active.confidenceLevel" class="detail-row">
          <span class="dl">识别分档</span>
          <span class="dv">{{ { high: '清晰（高）', medium: '一般（中）', low: '模糊（低）' }[active.confidenceLevel] || active.confidenceLevel }}</span>
        </div>
        <div v-if="active.tripId" class="detail-row">
          <span class="dl">所属行程</span><span class="dv" style="color:var(--primary)">{{ tripNameOf(active.tripId) }}</span>
        </div>

        <div v-if="activeDetails.length" style="margin-top:12px">
          <div style="font-size:12px;font-weight:600;margin-bottom:6px">📋 识别明细（{{ activeDetails.length }}项）</div>
          <div
            v-for="(d, i) in activeDetails"
            :key="i"
            class="detail-item"
          >
            <div style="flex:1;min-width:0;word-break:break-all">{{ dash(d.name) }}</div>
            <div style="text-align:right;white-space:nowrap;color:var(--text-secondary)">
              <div>{{ d.quantity == null ? '—' : `x${d.quantity}` }}</div>
              <div class="tnum" style="color:var(--text-primary);font-weight:500">{{ d.amount == null ? '—' : Number(d.amount).toLocaleString() }}</div>
            </div>
          </div>
        </div>

        <button
          v-if="active.status === 'failed'"
          class="btn btn-outline no-print" style="width:100%;margin-top:16px" type="button"
          :disabled="!!retryingId" @click="retryOne(active)"
        >{{ retryingId === active.id ? '提交中…' : '🔄 重试识别' }}</button>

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

    <!-- 日期弹层 -->
    <van-popup v-model:show="showDatePop" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div class="pop-body">
        <div class="pop-title">按票据日期筛选</div>
        <div class="quick-row">
          <button class="af-chip" type="button" @click="pickQuickRange(7)">近7天</button>
          <button class="af-chip" type="button" @click="pickQuickRange(30)">近30天</button>
          <button class="af-chip" type="button" @click="pickQuickRange(0)">本月</button>
          <button class="af-chip" type="button" @click="dateDraft.from = ''; dateDraft.to = ''">清除</button>
        </div>
        <div class="date-row">
          <input v-model="dateDraft.from" class="form-input" type="date">
          <span class="date-sep">至</span>
          <input v-model="dateDraft.to" class="form-input" type="date">
        </div>
        <button class="btn btn-primary" style="width:100%;margin-top:14px" type="button" @click="applyDate">确定</button>
      </div>
    </van-popup>

    <CountryPicker v-model:show="countryPickerShow" v-model="country" />
    <ExpenseTypePicker v-model:show="showTypeFilter" v-model="types" />

    <!-- 批量归入行程 -->
    <van-action-sheet
      v-model:show="showTripPicker"
      :actions="assignableTrips.map(t => ({ name: t.title, subname: `${t.num} · ${t.count}张`, tripId: t.id }))"
      cancel-text="取消"
      description="选择要归入的行程（仅进行中的行程）"
      @select="(a) => batchAssign(a.tripId)"
    />

    <!-- 批量改费用类型 -->
    <van-action-sheet
      v-model:show="showTypePicker"
      :actions="typeActions"
      cancel-text="取消"
      description="调整选中票据的费用类型"
      @select="(a) => batchChangeType(a.key)"
    />

    <!-- 状态 / 行程 选择器 -->
    <van-action-sheet
      v-model:show="showStatusFilter"
      :actions="statusActions"
      cancel-text="取消"
      description="按票据状态筛选"
      @select="pickStatus"
    />
    <van-action-sheet
      v-model:show="showTripFilter"
      :actions="tripFilterActions"
      cancel-text="取消"
      description="按所属行程筛选"
      @select="pickTripFilter"
    />

    <!-- 单张归入行程 -->
    <van-action-sheet
      v-model:show="tripSheetShow"
      :actions="tripActions"
      cancel-text="取消"
      @select="onTripSelect"
    />
  </div>
</template>

<style scoped>
/* ===== 顶部两行查询区 ===== */
.query-row1 {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
.dd-btn {
  flex: 1 1 0;
  min-width: 0;
  height: 36px;
  padding: 0 8px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: var(--card);
  color: var(--text-primary);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  cursor: pointer;
}
.dd-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dd-btn.active {
  color: var(--primary);
  border-color: var(--primary);
  background: var(--primary-light);
}
.dd-arrow {
  flex: none;
  font-size: 10px;
  color: var(--text-tertiary);
}
/* 一键清除：无筛选条件时置灰，避免误以为可点 */
.dd-clear {
  flex: none;
  width: 32px;
  height: 36px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: var(--card);
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
}
.dd-clear:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.query-row2 {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 6px;
}
.date-btn,
.search-btn {
  flex: none;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: var(--card);
  color: var(--text-secondary);
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.search-btn {
  color: var(--primary);
  border-color: var(--primary);
  font-weight: 600;
}
.date-btn.active {
  color: var(--primary);
  border-color: var(--primary);
  background: var(--primary-light);
}
.date-ico { font-size: 13px; }
.search-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: var(--card);
  font-size: 13px;
  color: var(--text-primary);
}
.search-input::placeholder { color: var(--text-tertiary); }

/* ===== 筛选摘要 ===== */
.active-filters {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 2px 0 6px;
  -webkit-overflow-scrolling: touch;
}
.af-chip {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: 14px;
  border: 1px solid var(--primary);
  background: var(--primary-light);
  color: var(--primary);
  font-size: 12px;
  cursor: pointer;
}
.af-reset {
  flex: none;
  height: 28px;
  padding: 0 8px;
  border: none;
  background: none;
  color: var(--text-tertiary);
  font-size: 12px;
  cursor: pointer;
}

/* ===== 计数行 ===== */
.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 2px 8px;
}
.list-count { font-size: 12px; color: var(--text-secondary); }
.list-actions { display: flex; gap: 12px; }
.link-btn {
  border: none;
  background: none;
  padding: 0;
  font-size: 12px;
  color: var(--primary);
  cursor: pointer;
}

/* ===== 票据卡片 ===== */
.rc {
  display: flex;
  gap: 12px;
  padding: 12px;
  margin-bottom: 10px;
  background: var(--card);
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  box-shadow: var(--shadow-xs);
  cursor: pointer;
  transition: transform var(--transition), background var(--transition);
}
.rc:active { transform: scale(0.99); }
.rc.used { background: #fafbfc; }
.rc.selecting { padding-left: 10px; }
.rc.checked { border-color: var(--primary); background: var(--primary-light); }

.rc-thumb {
  position: relative;
  width: 60px;
  height: 60px;
  flex: none;
  border-radius: var(--radius-sm);
  background: #f0f2f5;
  border: 1px solid var(--border-light);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
}
.rc-thumb img { width: 100%; height: 100%; object-fit: cover; }
.rc.used .rc-thumb img { filter: grayscale(1); opacity: 0.75; }

.rc-check {
  position: absolute;
  left: 3px;
  top: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1.5px solid #fff;
  background: rgba(0, 0, 0, 0.35);
  color: #fff;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}
.rc-check.on { background: var(--primary); }

.rc-main { flex: 1; min-width: 0; }

.rc-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rc-merchant {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc.used .rc-merchant { color: var(--text-secondary); }

.rc-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  white-space: nowrap;
}
.rc-meta .dot { color: var(--text-tertiary); }
.rc-trip { overflow: hidden; text-overflow: ellipsis; }
.rc-listno {
  padding: 0 6px;
  border-radius: 8px;
  background: #eef1f5;
  color: var(--text-secondary);
  font-size: 11px;
}

.rc-num {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}

.rc-money {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 4px;
  flex-wrap: wrap;
}
.rc-amt {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}
.rc-cur { font-size: 11px; color: var(--text-secondary); }
.rc-ref {
  font-size: 11px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.rc-ref.is-ref { color: var(--text-tertiary); }

.rc-fail {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.rc-fail-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--danger);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-retry {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--danger);
  border-radius: 12px;
  background: none;
  color: var(--danger);
  font-size: 12px;
  cursor: pointer;
}

/* ===== 批量操作栏 ===== */
.batch-bar {
  position: fixed;
  left: 50%;
  bottom: 72px;
  transform: translateX(-50%);
  width: min(100%, 420px);
  display: flex;
  align-items: center;
  justify-content: space-around;
  gap: 4px;
  padding: 8px 10px;
  background: var(--card);
  border-top: 1px solid var(--border-light);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  z-index: 100;
}
.bb-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px 0;
  border: none;
  background: none;
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}
.bb-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.bb-btn.danger { color: var(--danger); }
.bb-ico { font-size: 17px; line-height: 1; }

/* ===== 详情弹层 ===== */
.detail-img {
  position: relative;
  height: 160px;
  margin-bottom: 12px;
  border-radius: var(--radius);
  overflow: hidden;
  border: 1px solid var(--border-light);
  background: var(--bg);
  cursor: pointer;
}
.detail-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
.detail-img-tip {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 8px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 11px;
}
.detail-item {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  padding: 7px 0;
  border-bottom: 1px solid var(--border-light);
}

/* ===== 弹层通用 ===== */
.pop-body { padding: 18px 16px calc(18px + env(safe-area-inset-bottom)); }
.pop-title { font-size: 16px; font-weight: 600; margin-bottom: 14px; }
.quick-row { display: flex; gap: 8px; margin-bottom: 12px; }
.date-row { display: flex; align-items: center; gap: 8px; }
.date-sep { font-size: 12px; color: var(--text-secondary); }
.has-batch-bar { padding-bottom: 132px; }
</style>
