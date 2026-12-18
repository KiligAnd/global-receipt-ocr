<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { useReceiptStore } from '@/stores/receipt'
import { useTripStore } from '@/stores/trip'
import { useConsumptionTypeStore } from '@/stores/consumptionType'
import { api, ERP_MODE, receiptThumbUrl } from '@/services/api'
import MultiSelectPicker from '@/components/common/MultiSelectPicker.vue'
import ExpenseTypePicker from '@/components/common/ExpenseTypePicker.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import FloatAddButton from '@/components/common/FloatAddButton.vue'

const router = useRouter()
const receiptStore = useReceiptStore()
const tripStore = useTripStore()
const typeStore = useConsumptionTypeStore()

// ===== 顶部查询区 =====
// 第一行：状态、行程、国家、一键清除；第二行：日期、消费类型、模糊查询、查询按钮
// 四个筛选项都支持多选，交互统一为“底部弹层 + 搜索 + 勾选 + 确定”
const statuses = ref([])
const tripFilters = ref([])
const countriesFilter = ref([])
const types = ref([])

const dateFrom = ref('')
const dateTo = ref('')
const keyword = ref('') // 输入框内容
const appliedKeyword = ref('') // 点“查询”后才生效，避免边输边闪

const showDatePop = ref(false)
const showTypeFilter = ref(false)
const showStatusPicker = ref(false)
const showTripFilterPicker = ref(false)
const showCountryFilter = ref(false)
const dateDraft = reactive({ from: '', to: '' })

// 年月日滚轮选择：点“开始日期/结束日期”后弹出，替代原生日期输入框
const showDayPicker = ref(false)
const pickerTarget = ref('from') // 当前在选的是开始日期还是结束日期
const pickerValue = ref(['2026', '01', '01']) // van-date-picker 需要字符串数组
const DAY_PICKER_MIN = new Date(2000, 0, 1)
const DAY_PICKER_MAX = new Date(2035, 11, 31)

// 输入框被清空时同步清掉已生效的查询词，避免列表还停在上一次结果
watch(keyword, (v) => {
  if (!v.trim()) appliedKeyword.value = ''
})

function runQuery() {
  appliedKeyword.value = keyword.value.trim()
}

// 是否还有任何生效的筛选条件（决定清除按钮的可用状态）
const hasActiveQuery = computed(() => {
  return statuses.value.length > 0 ||
    tripFilters.value.length > 0 ||
    countriesFilter.value.length > 0 ||
    types.value.length > 0 ||
    !!dateFrom.value ||
    !!dateTo.value ||
    !!appliedKeyword.value
})

// 一键清除全部条件：状态、行程、国家、类型、日期、关键字
function clearAllQuery() {
  statuses.value = []
  tripFilters.value = []
  countriesFilter.value = []
  types.value = []
  dateFrom.value = ''
  dateTo.value = ''
  keyword.value = ''
  appliedKeyword.value = ''
}

// 本地汇率台账已下线：卡片只展示票据确认时存下的人民币总价

// 缩略图：列表接口不返回图片字段，统一在这里按票据 id 取原图
// 加载失败后记下这张票，回退成占位图标，避免列表出现裂图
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

onMounted(async () => {
  receiptStore.fetchReceipts(true)
  tripStore.fetchTrips()
})

// ===== 下拉选项（统一多选）=====
const STATUS_FILTER_OPTIONS = [
  { value: 'recognizing', label: '识别中' },
  { value: 'pending', label: '待确认' },
  { value: 'failed', label: '识别失败' },
  { value: 'confirmed', label: '已确认' },
  { value: 'used', label: '已使用' },
]

const tripFilterOptions = computed(() => [
  { value: 'none', label: '未归集' },
  ...tripStore.trips.map((t) => ({ value: t.id, label: t.title })),
])

const countryFilterOptions = computed(() => Object.entries(COUNTRIES).map(([key, c]) => ({
  value: key,
  label: c.name,
  icon: c.flag,
  extra: c.currency,
})))

// 按钮文案：未选显示占位，单选显示具体名称，多选显示数量
function multiLabel(selected, options, emptyText, unit) {
  if (!selected.length) return emptyText
  if (selected.length === 1) {
    return options.find((o) => o.value === selected[0])?.label || emptyText
  }
  return `${selected.length} ${unit}`
}

const statusLabel = computed(() => multiLabel(statuses.value, STATUS_FILTER_OPTIONS, '全部状态', '个状态'))
const tripLabel = computed(() => multiLabel(tripFilters.value, tripFilterOptions.value, '不限行程', '个行程'))
const countryLabel = computed(() => multiLabel(countriesFilter.value, countryFilterOptions.value, '全部国家', '个国家'))

const tripNameOf = (id) => tripStore.trips.find((t) => t.id === id)?.title || ''

// ===== 过滤（当前在本地过滤，数据量上来后可切到服务端查询参数）=====
const keywordLower = computed(() => appliedKeyword.value.toLowerCase())

const filtered = computed(() => {
  return receiptStore.receipts.filter((r) => {
    if (statuses.value.length && !statuses.value.includes(r.status)) return false

    // 行程：多选；勾了「未归集」表示只要没有行程的票据
    if (tripFilters.value.length) {
      const includeNone = tripFilters.value.includes('none')
      if (r.tripId) {
        if (!tripFilters.value.includes(r.tripId)) return false
      } else if (!includeNone) {
        return false
      }
    }

    if (countriesFilter.value.length && !countriesFilter.value.includes(r.country)) return false
    if (dateFrom.value && (!r.date || r.date < dateFrom.value)) return false
    if (dateTo.value && (!r.date || r.date > dateTo.value)) return false
    // 消费类型：新数据按中文名精确匹配；老数据存的是类别，按类别归属兜底
    if (types.value.length) {
      const selectedCategories = types.value.map((t) => typeStore.categoryOf(t))
      const hitName = types.value.includes(r.expenseType)
      const hitLegacy = !typeStore.isTypeName(r.expenseType) &&
        selectedCategories.includes(typeStore.categoryOf(r.expenseType))
      if (!hitName && !hitLegacy) return false
    }

    if (keywordLower.value) {
      const text = `${r.merchantName || ''} ${r.desc || ''} ${r.num || ''} ${r.invoiceNo || ''}`.toLowerCase()
      if (!text.includes(keywordLower.value)) return false
    }
    return true
  })
})

// ===== 筛选条件摘要 =====
const hasAnyFilter = computed(() => countriesFilter.value.length > 0 || types.value.length > 0 || !!dateFrom.value || !!dateTo.value)
const typeLabel = computed(() => {
  if (!types.value.length) return '全部消费类型'
  if (types.value.length === 1) return typeStore.labelOf(types.value[0])
  return `${types.value.length} 个类型`
})
const dateLabel = computed(() => {
  if (!dateFrom.value && !dateTo.value) return '日期'
  const short = (d) => (d ? d.slice(5) : '…')
  return `${short(dateFrom.value)}~${short(dateTo.value)}`
})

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
  if (days === 0) {
    const first = new Date(today.getFullYear(), today.getMonth(), 1)
    dateDraft.from = toDateText(first)
    dateDraft.to = toDateText(today)
    return
  }
  const start = new Date(today.getTime() - (days - 1) * 86400000)
  dateDraft.from = toDateText(start)
  dateDraft.to = toDateText(today)
}

// 日期对象 → YYYY-MM-DD（按本地时区，避免 toISOString 在月初/月末偏移一天）
function toDateText(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// 打开滚轮：已有值就定位到已选日期，没选过默认停在今天
function openDayPicker(target) {
  pickerTarget.value = target
  const current = dateDraft[target] ? new Date(`${dateDraft[target]}T00:00:00`) : new Date()
  const base = Number.isNaN(current.getTime()) ? new Date() : current
  pickerValue.value = [
    String(base.getFullYear()),
    String(base.getMonth() + 1).padStart(2, '0'),
    String(base.getDate()).padStart(2, '0'),
  ]
  showDayPicker.value = true
}

// 滚轮确定：把 ['2026','12','09'] 拼回 YYYY-MM-DD 写进草稿
function confirmDay({ selectedValues }) {
  dateDraft[pickerTarget.value] = selectedValues.join('-')
  showDayPicker.value = false
}

// ===== 卡片展示 =====
const rmbText = (value) => `¥${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// 卡片只展示人民币，口径与详情页“人民币总价”一致：
//   1) 优先用票据确认时算好并存下的 totalRmb
//   2) 已入清单但没存总价时用清单金额
//   3) 都没有就显示破折号（本地汇率台账已下线，不再现算）
function rmbOf(r) {
  if (r.total == null) return '—'
  if (r.totalRmb != null) return rmbText(r.totalRmb)
  if (r.listRmb != null) return rmbText(r.listRmb)
  return '—'
}

const merchantOf = (r) => r.merchantName || '未识别商户'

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
  router.push({ path: '/receipt/confirm', query: { id: r.id } })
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
    showToast('已重新提交识别')
  } catch (e) {
    showToast(e.message || '重试失败')
  } finally {
    retryingId.value = ''
  }
}

</script>

<template>
  <div class="page-body with-tab" :class="{ 'has-batch-bar': selectionMode }">
    <!-- 第一行：状态 / 行程 / 国家 / 一键清除 -->
    <div class="query-row1">
      <button class="dd-btn" :class="{ active: statuses.length > 0 }" type="button" @click="showStatusPicker = true">
        <span class="dd-text">{{ statusLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: tripFilters.length > 0 }" type="button" @click="showTripFilterPicker = true">
        <span class="dd-text">{{ tripLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: countriesFilter.length > 0 }" type="button" @click="showCountryFilter = true">
        <span class="dd-text">{{ countryLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button
        class="dd-clear"
        type="button"
        title="清除全部筛选"
        :disabled="!hasActiveQuery"
        @click="clearAllQuery"
      >✕</button>
    </div>

    <!-- 第二行：日期 + 消费类型 + 模糊查询 + 查询 -->
    <div class="query-row2">
      <button class="date-btn" :class="{ active: !!dateFrom || !!dateTo }" type="button" @click="openDatePop">
        <span class="date-ico">📅</span>{{ dateLabel }}
      </button>
      <button class="dd-btn row2-btn" :class="{ active: types.length > 0 }" type="button" @click="showTypeFilter = true">
        <span class="dd-text">{{ typeLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <input
        v-model="keyword"
        class="search-input"
        placeholder="编号 / 商户 / 票号"
        @keyup.enter="runQuery"
      >
      <button class="search-btn" type="button" @click="runQuery">查询</button>
    </div>

    <!-- 第三行已并入第一行，这里保留空位由样式控制间距 -->

    <!-- 已选条件不再单独占一行，筛选结果只体现在按钮文字与计数上 -->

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
          <img
            v-if="thumbSrc(r)"
            :src="thumbSrc(r)"
            loading="lazy"
            alt=""
            @error="onThumbError(r)"
          >
          <span v-else>🧾</span>
          <span v-if="selectionMode" class="rc-check" :class="{ on: selectedIds.includes(r.id) }">
            {{ selectedIds.includes(r.id) ? '✓' : '' }}
          </span>
        </div>

        <div class="rc-main">
          <div class="rc-merchant">{{ merchantOf(r) }}</div>

          <div class="rc-meta">
            <span>{{ r.date || '无日期' }}</span>
            <span class="dot">·</span>
            <span>{{ typeStore.iconOf(r.expenseType) }} {{ typeStore.labelOf(r.expenseType) }}</span>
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
            <button v-if="!ERP_MODE" class="rc-retry" type="button" @click.stop="retryOne(r)">
              {{ retryingId === r.id ? '提交中…' : '重试' }}
            </button>
          </div>
        </div>

        <!-- 状态在上、金额在下，纵向对齐 -->
        <div class="rc-right">
          <StatusBadge :status="r.status" />
          <span class="rc-amt">{{ rmbOf(r) }}</span>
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
      <button class="bb-btn danger" type="button" :disabled="!allEditable || batchBusy" @click="batchDelete">
        <span class="bb-ico">🗑️</span><span>删除</span>
      </button>
    </div>

    <FloatAddButton to="/receipt/new" />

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
          <button class="date-pick" :class="{ empty: !dateDraft.from }" type="button" @click="openDayPicker('from')">
            {{ dateDraft.from || '开始日期' }}
          </button>
          <span class="date-sep">至</span>
          <button class="date-pick" :class="{ empty: !dateDraft.to }" type="button" @click="openDayPicker('to')">
            {{ dateDraft.to || '结束日期' }}
          </button>
        </div>
        <button class="btn btn-primary" style="width:100%;margin-top:14px" type="button" @click="applyDate">确定</button>
      </div>
    </van-popup>

    <!-- 年月日滚轮选择（选完回到日期弹层，再点“确定”才生效） -->
    <van-popup v-model:show="showDayPicker" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
      <van-date-picker
        v-model="pickerValue"
        :title="pickerTarget === 'from' ? '选择开始日期' : '选择结束日期'"
        :min-date="DAY_PICKER_MIN"
        :max-date="DAY_PICKER_MAX"
        @confirm="confirmDay"
        @cancel="showDayPicker = false"
      />
    </van-popup>

    <ExpenseTypePicker v-model:show="showTypeFilter" v-model="types" />
    <!-- 状态 / 行程 / 国家：与消费类型同一套多选弹层 -->
    <MultiSelectPicker
      v-model:show="showStatusPicker"
      v-model="statuses"
      title="按票据状态筛选"
      placeholder="搜索状态"
      :options="STATUS_FILTER_OPTIONS"
      empty-text="没有匹配的状态"
    />
    <MultiSelectPicker
      v-model:show="showTripFilterPicker"
      v-model="tripFilters"
      title="按所属行程筛选"
      placeholder="搜索行程"
      :options="tripFilterOptions"
      empty-text="没有匹配的行程"
    />
    <MultiSelectPicker
      v-model:show="showCountryFilter"
      v-model="countriesFilter"
      title="按国家筛选"
      placeholder="搜索国家 / 币种，如：菲律宾、PHP"
      :options="countryFilterOptions"
      empty-text="没有匹配的国家"
    />

    <!-- 批量归入行程 -->
    <van-action-sheet
      v-model:show="showTripPicker"
      :actions="assignableTrips.map(t => ({ name: t.title, subname: `${t.num} · ${t.count}张`, tripId: t.id }))"
      cancel-text="取消"
      description="选择要归入的行程（仅进行中的行程）"
      @select="(a) => batchAssign(a.tripId)"
    />

    <!-- 批量改消费类型 -->
    <van-action-sheet
      v-model:show="showTypePicker"
      :actions="typeActions"
      cancel-text="取消"
      description="调整选中票据的消费类型"
      @select="(a) => batchChangeType(a.key)"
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

/* 第二行的消费类型按钮：不参与等分，按文字宽度且限制最大宽度 */
.dd-btn.row2-btn {
  flex: none;
  max-width: 116px;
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

/* ===== 日期弹层内的快捷区间按钮 ===== */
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
.af-chip:active { opacity: 0.7; }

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

.rc-merchant {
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

.rc-right {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 6px;
  min-width: 76px;
}
.rc-amt {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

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

/* ===== 弹层通用 ===== */
.pop-body { padding: 18px 16px calc(18px + env(safe-area-inset-bottom)); }
.pop-title { font-size: 16px; font-weight: 600; margin-bottom: 14px; }
.quick-row { display: flex; gap: 8px; margin-bottom: 12px; }
.date-row { display: flex; align-items: center; gap: 8px; }
.date-sep { font-size: 12px; color: var(--text-secondary); }
/* 日期按钮：外观与输入框一致，点击后弹出滚轮 */
.date-pick {
  flex: 1;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
  font-family: inherit;
  font-size: 14px;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.date-pick.empty { color: var(--text-tertiary); }
.has-batch-bar { padding-bottom: 132px; }
/* 多选时底部有批量栏，隐藏悬浮的“+”避免遮挡 */
.has-batch-bar .btn-float { display: none; }
</style>
