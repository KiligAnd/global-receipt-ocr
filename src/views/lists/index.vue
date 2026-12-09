<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { useExpenseListStore } from '@/stores/expenseList'
import { useTripStore } from '@/stores/trip'
import { api } from '@/services/api'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const listStore = useExpenseListStore()
const tripStore = useTripStore()

// ===== 查询区 =====
// 第一行：状态、行程、币种 + 一键清除；第二行：创建日期、模糊查询、查询
const status = ref('all')
const tripFilter = ref('all')
const currency = ref('')
const keyword = ref('')
const appliedKeyword = ref('')
const dateFrom = ref('')
const dateTo = ref('')

const showStatusFilter = ref(false)
const showTripFilter = ref(false)
const showCurrencyFilter = ref(false)
const showDatePop = ref(false)
const dateDraft = reactive({ from: '', to: '' })

onMounted(async () => {
  await listStore.fetchLists(true)
  tripStore.fetchTrips()
})

watch(keyword, (v) => {
  if (!v.trim()) appliedKeyword.value = ''
})

function runQuery() {
  appliedKeyword.value = keyword.value.trim()
}

// ===== 选项 =====
const STATUS_OPTIONS = [
  { text: '全部状态', value: 'all' },
  { text: '保存', value: 'draft' },
  { text: '待审核', value: 'pending_review' },
  { text: '已驳回', value: 'rejected' },
  { text: '审核通过', value: 'approved' },
  { text: '已推送', value: 'pushed' },
]

const tripOptions = computed(() => [
  { text: '不限行程', value: 'all' },
  { text: '未关联行程', value: 'none' },
  ...tripStore.trips.map((t) => ({ text: t.title, value: t.id })),
])

// 币种选项只列清单里真实出现过的，避免一长串用不到的值
const currencyOptions = computed(() => {
  const set = new Set(listStore.lists.map((l) => l.currency).filter(Boolean))
  return ['', ...[...set].sort()]
})

const statusLabel = computed(() => STATUS_OPTIONS.find((o) => o.value === status.value)?.text || '全部状态')
const tripLabel = computed(() => tripOptions.value.find((o) => o.value === tripFilter.value)?.text || '不限行程')
const currencyLabel = computed(() => currency.value || '全部币种')

const statusActions = computed(() =>
  STATUS_OPTIONS.map((o) => ({ name: o.value === status.value ? `${o.text} ✓` : o.text, value: o.value }))
)
const tripFilterActions = computed(() =>
  tripOptions.value.map((o) => ({ name: o.value === tripFilter.value ? `${o.text} ✓` : o.text, value: o.value }))
)
const currencyActions = computed(() =>
  currencyOptions.value.map((c) => {
    const isCurrent = c === currency.value
    const base = c === '' ? '全部币种' : c
    return { name: isCurrent ? `${base} ✓` : base, value: c }
  })
)

function pickStatus(action) {
  status.value = action.value
  showStatusFilter.value = false
}
function pickTripFilter(action) {
  tripFilter.value = action.value
  showTripFilter.value = false
}
function pickCurrency(action) {
  currency.value = action.value
  showCurrencyFilter.value = false
}

// ===== 日期筛选（按创建时间）=====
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

function pickQuickRange(days) {
  const today = new Date()
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (days === 0) {
    dateDraft.from = fmt(new Date(today.getFullYear(), today.getMonth(), 1))
    dateDraft.to = fmt(today)
    return
  }
  dateDraft.from = fmt(new Date(today.getTime() - (days - 1) * 86400000))
  dateDraft.to = fmt(today)
}

// 时间戳 → 本地日期（用于和日期区间比较）
function localDate(ts) {
  const d = new Date(Number(ts))
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ===== 过滤（本地过滤，清单数量少）=====
const filtered = computed(() => {
  const kw = appliedKeyword.value.toLowerCase()
  return listStore.lists.filter((l) => {
    if (status.value !== 'all' && l.status !== status.value) return false

    const tripIds = l.tripIds || []
    if (tripFilter.value === 'none' && tripIds.length) return false
    if (tripFilter.value !== 'all' && tripFilter.value !== 'none' && !tripIds.includes(tripFilter.value)) return false

    if (currency.value && l.currency !== currency.value) return false
    if (dateFrom.value && localDate(l.createdAt) < dateFrom.value) return false
    if (dateTo.value && localDate(l.createdAt) > dateTo.value) return false

    if (kw) {
      const text = `${l.num || ''} ${l.title || ''}`.toLowerCase()
      if (!text.includes(kw)) return false
    }
    return true
  })
})

const hasActiveQuery = computed(() => {
  return status.value !== 'all' ||
    tripFilter.value !== 'all' ||
    !!currency.value ||
    !!dateFrom.value ||
    !!dateTo.value ||
    !!appliedKeyword.value
})

function clearAllQuery() {
  status.value = 'all'
  tripFilter.value = 'all'
  currency.value = ''
  dateFrom.value = ''
  dateTo.value = ''
  keyword.value = ''
  appliedKeyword.value = ''
}

// ===== 展示辅助 =====
const ZERO_DECIMAL = ['JPY', 'IDR', 'VND', 'KRW']

function fmtForeign(value, cur) {
  if (value == null) return '—'
  const digits = ZERO_DECIMAL.includes(cur) ? 0 : 2
  return Number(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

const fmtRmb = (value) => `¥${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// 卡片时间：保存状态看创建时间，已提交看提交时间，驳回/通过看审核时间
function cardTime(l) {
  const ts = l.status === 'draft'
    ? l.createdAt
    : (l.reviewedAt || l.submittedAt || l.updatedAt || l.createdAt)
  return fmtDateTime(ts)
}

function fmtDateTime(ts) {
  if (!ts) return '—'
  const d = new Date(Number(ts))
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const tripNames = (l) => (l.trips || []).map((t) => t.title).join('、')

// ===== 卡片操作 =====
async function submitList(l) {
  try {
    await showConfirmDialog({
      title: '提交审核？',
      message: '提交后清单进入待审核，财务审核通过后票据才会锁定为已使用。',
      confirmButtonText: '提交',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    await api.submitList(l.id)
    await listStore.fetchLists(true)
    showToast('已提交审核')
  } catch (e) {
    // 有阻断项时后端会返回第一条原因
    showToast(e.message || '提交失败')
  }
}

function exportList(l) {
  const a = document.createElement('a')
  a.href = api.listExportUrl(l.id)
  a.download = ''
  a.click()
  showToast('已导出清单明细')
}

function openDetail(l) {
  router.push(`/list/${l.id}`)
}
</script>

<template>
  <div class="page-body with-tab">
    <!-- 第一行：状态 / 行程 / 币种 + 清除 -->
    <div class="query-row1">
      <button class="dd-btn" :class="{ active: status !== 'all' }" type="button" @click="showStatusFilter = true">
        <span class="dd-text">{{ statusLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: tripFilter !== 'all' }" type="button" @click="showTripFilter = true">
        <span class="dd-text">{{ tripLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button class="dd-btn" :class="{ active: !!currency }" type="button" @click="showCurrencyFilter = true">
        <span class="dd-text">{{ currencyLabel }}</span><span class="dd-arrow">▾</span>
      </button>
      <button
        class="dd-clear"
        type="button"
        title="清除全部筛选"
        :disabled="!hasActiveQuery"
        @click="clearAllQuery"
      >✕</button>
    </div>

    <!-- 第二行：创建日期 + 模糊查询 + 查询 -->
    <div class="query-row2">
      <button class="date-btn" :class="{ active: !!dateFrom || !!dateTo }" type="button" @click="openDatePop">
        <span class="date-ico">📅</span>{{ dateLabel }}
      </button>
      <input
        v-model="keyword"
        class="search-input"
        placeholder="清单编号 / 标题"
        @keyup.enter="runQuery"
      >
      <button class="search-btn" type="button" @click="runQuery">查询</button>
    </div>

    <!-- 条件摘要 -->
    <div v-if="hasActiveQuery" class="active-filters">
      <button v-if="status !== 'all'" class="af-chip" type="button" @click="status = 'all'">{{ statusLabel }} ✕</button>
      <button v-if="tripFilter !== 'all'" class="af-chip" type="button" @click="tripFilter = 'all'">{{ tripLabel }} ✕</button>
      <button v-if="currency" class="af-chip" type="button" @click="currency = ''">{{ currency }} ✕</button>
      <button v-if="dateFrom || dateTo" class="af-chip" type="button" @click="dateFrom = ''; dateTo = ''">{{ dateLabel }} ✕</button>
      <button v-if="appliedKeyword" class="af-chip" type="button" @click="keyword = ''; appliedKeyword = ''">{{ appliedKeyword }} ✕</button>
      <button class="af-reset" type="button" @click="clearAllQuery">重置</button>
    </div>

    <div class="list-head">
      <span class="list-count">共 {{ filtered.length }} 张清单</span>
    </div>

    <!-- 清单卡片 -->
    <div>
      <div v-for="l in filtered" :key="l.id" class="lc" @click="openDetail(l)">
        <div class="lc-top">
          <span class="lc-num tnum">{{ l.num }}</span>
          <StatusBadge :status="l.status" />
        </div>

        <div class="lc-title">{{ l.title }}</div>

        <div class="lc-meta">
          <template v-if="tripNames(l)">
            <span class="lc-trip">{{ tripNames(l) }}</span>
            <span class="dot">·</span>
          </template>
          <span>{{ l.itemCount }} 张票</span>
          <span class="dot">·</span>
          <span>{{ l.currency }}</span>
        </div>

        <div v-if="l.status === 'rejected'" class="lc-reject">
          驳回：{{ l.rejectNote || '请查看详情' }}
        </div>

        <div class="lc-money">
          <span class="lc-rmb tnum">{{ fmtRmb(l.totalRmb) }}</span>
          <span class="lc-fore tnum">{{ fmtForeign(l.totalForeign, l.currency) }} {{ l.currency }}</span>
          <span v-if="l.rate" class="lc-rate">汇率 {{ l.rate }}</span>
        </div>

        <div class="lc-foot">
          <span class="lc-time">{{ cardTime(l) }}</span>
          <span class="lc-badges">
            <span v-if="l.blockCount" class="badge badge-danger">阻断 {{ l.blockCount }}</span>
            <span v-if="l.warnCount" class="badge badge-warning" style="margin-left:4px">关注 {{ l.warnCount }}</span>
            <button v-if="l.status === 'draft'" class="lc-btn" type="button" @click.stop="submitList(l)">提交审核</button>
            <button v-else-if="l.status === 'approved'" class="lc-btn" type="button" @click.stop="exportList(l)">导出</button>
            <button v-else-if="l.status === 'rejected'" class="lc-btn danger" type="button" @click.stop="openDetail(l)">去修改</button>
            <button v-else-if="l.status === 'pending_review'" class="lc-btn" type="button" @click.stop="openDetail(l)">查看进度</button>
            <button v-else-if="l.status === 'pushed'" class="lc-btn" type="button" @click.stop="openDetail(l)">查看单据</button>
          </span>
        </div>
      </div>

      <div v-if="!filtered.length" class="card empty-state">
        <div class="empty-icon">📋</div>
        <div class="empty-text">{{ hasActiveQuery ? '没有符合筛选条件的清单' : '还没有费用清单' }}</div>
        <button v-if="!hasActiveQuery" class="btn btn-primary btn-sm mt-md" @click="router.push('/list/new')">去创建</button>
      </div>
    </div>

    <button class="btn-float no-print" type="button" @click="router.push('/list/new')">+</button>

    <!-- 筛选选择器 -->
    <van-action-sheet
      v-model:show="showStatusFilter"
      :actions="statusActions"
      cancel-text="取消"
      description="按清单状态筛选"
      @select="pickStatus"
    />
    <van-action-sheet
      v-model:show="showTripFilter"
      :actions="tripFilterActions"
      cancel-text="取消"
      description="按所属行程筛选"
      @select="pickTripFilter"
    />
    <van-action-sheet
      v-model:show="showCurrencyFilter"
      :actions="currencyActions"
      cancel-text="取消"
      description="按清单币种筛选"
      @select="pickCurrency"
    />

    <!-- 日期弹层（按创建时间） -->
    <van-popup v-model:show="showDatePop" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div class="pop-body">
        <div class="pop-title">按创建日期筛选</div>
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
  </div>
</template>

<style scoped>
/* ===== 查询区（与票据库保持同一套视觉） ===== */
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
.date-btn.active {
  color: var(--primary);
  border-color: var(--primary);
  background: var(--primary-light);
}
.search-btn {
  color: var(--primary);
  border-color: var(--primary);
  font-weight: 600;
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

/* ===== 条件摘要 ===== */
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

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 2px 8px;
}
.list-count { font-size: 12px; color: var(--text-secondary); }

/* ===== 清单卡片 ===== */
.lc {
  padding: 12px;
  margin-bottom: 10px;
  background: var(--card);
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  box-shadow: var(--shadow-xs);
  cursor: pointer;
  transition: transform var(--transition);
}
.lc:active { transform: scale(0.99); }

.lc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.lc-num {
  font-size: 11px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lc-title {
  margin-top: 4px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lc-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  white-space: nowrap;
}
.lc-meta .dot { color: var(--text-tertiary); }
.lc-trip { overflow: hidden; text-overflow: ellipsis; }

.lc-reject {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  background: #fdecec;
  color: var(--danger);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lc-money {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.lc-rmb {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}
.lc-fore { font-size: 12px; color: var(--text-secondary); }
.lc-rate { font-size: 11px; color: var(--text-tertiary); }

.lc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-light);
}
.lc-time { font-size: 11px; color: var(--text-tertiary); }
.lc-badges { display: flex; align-items: center; gap: 4px; }
.lc-btn {
  height: 26px;
  padding: 0 12px;
  border: 1px solid var(--primary);
  border-radius: 13px;
  background: none;
  color: var(--primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.lc-btn.danger {
  border-color: var(--danger);
  color: var(--danger);
}

/* ===== 弹层 ===== */
.pop-body { padding: 18px 16px calc(18px + env(safe-area-inset-bottom)); }
.pop-title { font-size: 16px; font-weight: 600; margin-bottom: 14px; }
.quick-row { display: flex; gap: 8px; margin-bottom: 12px; }
.date-row { display: flex; align-items: center; gap: 8px; }
.date-sep { font-size: 12px; color: var(--text-secondary); }
</style>
