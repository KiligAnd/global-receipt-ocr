<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import DateField from '@/components/common/DateField.vue'
import ExpenseTypePicker from '@/components/common/ExpenseTypePicker.vue'
import { fmtForeign, fmtRmb, fmtMoney, currencyOf } from '@/utils/format'
import { useReceiptStore } from '@/stores/receipt'
import { useExpenseListStore } from '@/stores/expenseList'
import { useTripStore } from '@/stores/trip'
import { useConsumptionTypeStore } from '@/stores/consumptionType'

const route = useRoute()
const router = useRouter()
const receiptStore = useReceiptStore()
const listStore = useExpenseListStore()
const tripStore = useTripStore()
const typeStore = useConsumptionTypeStore()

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

const steps = [
  { no: 1, label: '筛选票据' },
  { no: 2, label: '选择票据' },
  { no: 3, label: '编辑清单' },
]
const step = ref(1)
const countryPickerShow = ref(false)
// 消费类型下拉弹层：只展示当前报销类型允许选择的类型
const typePickerShow = ref(false)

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
// 出差国家默认不选，由业务员手动选择；从行程进入时由行程自动带出
const filters = ref({ country: '', from: '', to: '', types: [] })
const cur = computed(() => COUNTRIES[filters.value.country] || null)

// 报销类型：差旅费 TRAVEL（多币种、票据级汇率）/ 材料费 PRIVATE（单币种）
const bizType = ref('TRAVEL')
const projectNo = ref('')
const isTravel = computed(() => bizType.value === 'TRAVEL')

// 下拉框里展示已选消费类型的名称，未选择时显示占位文案
const selectedTypeText = computed(() => {
  if (!filters.value.types.length) return ''
  return typeStore
    .optionsOfBiz(bizType.value)
    .filter((t) => filters.value.types.includes(t.value))
    .map((t) => t.label)
    .join('、')
})

// 切换报销类型：清空已选类型与票据，避免把不匹配的票带进清单
function changeBizType(next) {
  if (bizType.value === next) return
  bizType.value = next
  filters.value.types = []
  selectedIds.value = []
  items.value = []
  projectNo.value = ''
}

// 单张票的折算汇率：只用票据确认时存下的汇率（本地台账已下线）
function rateOf(receipt) {
  return receipt.rate ?? null
}

function toggleType(key) {
  const arr = filters.value.types
  const i = arr.indexOf(key)
  i >= 0 ? arr.splice(i, 1) : arr.push(key)
}

const typeOptions = computed(() => typeStore.optionsOfBiz(bizType.value))
const allTypesSelected = computed(() =>
  typeOptions.value.length > 0 && typeOptions.value.every((t) => filters.value.types.includes(t.value))
)

function selectAllTypes() {
  filters.value.types = typeOptions.value.map((t) => t.value)
}

function resetTypes() {
  filters.value.types = []
}

// 候选票据：已确认可勾选；已使用置灰演示锁定（BR-202/BR-402）；关联行程时行程票据置顶
const candidates = computed(() => {
  const ids = new Set(selectedTripIds.value)
  const hasTrip = ids.size > 0
  return receiptStore.receipts
    .filter((r) => {
      if (r.status === 'pending') return false
      // 只出当前报销类型对应的票据：优先用票据上已定的报销类型，老数据按消费类型映射兜底
      if ((r.bizType || typeStore.bizTypeOf(r.expenseType)) !== bizType.value) return false
      // 手动筛选条件（国家/日期/类型），未选行程或未归集票据时使用
      // 消费类型按中文名匹配；老数据是小写类别时按类别归属兜底
      const typeHit = !filters.value.types.length ||
        filters.value.types.includes(r.expenseType) ||
        (!typeStore.isTypeName(r.expenseType) &&
          filters.value.types.some((t) => typeStore.categoryOf(t) === typeStore.categoryOf(r.expenseType)))
      const matchManual =
        r.country === filters.value.country &&
        (!filters.value.from || r.date >= filters.value.from) &&
        (!filters.value.to || r.date <= filters.value.to) &&
        typeHit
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
  // 国家决定清单币种与候选票据范围，未选择时不允许进入下一步
  if (!filters.value.country) return showToast('请选择出差国家')
  if (!candidates.value.length) return showToast('该筛选条件下没有可用票据')
  const ids = new Set(selectedTripIds.value)
  selectedIds.value = candidates.value
    .filter((r) => r.status === 'confirmed' && (!ids.size || (r.tripId && ids.has(r.tripId))))
    .map((r) => r.id)
  step.value = 2
}

function canSelect(r) {
  return r.status !== 'used' && !(r.tripId && !inSelectedTrip(r))
}

const selectableIds = computed(() =>
  candidates.value.filter(canSelect).map((r) => r.id)
)

const allSelectableSelected = computed(() =>
  selectableIds.value.length > 0 && selectableIds.value.every((id) => selectedIds.value.includes(id))
)

function toggleSelect(r) {
  if (!canSelect(r)) return
  const i = selectedIds.value.indexOf(r.id)
  i >= 0 ? selectedIds.value.splice(i, 1) : selectedIds.value.push(r.id)
}

function toggleSelectAll() {
  if (!selectableIds.value.length) return
  if (allSelectableSelected.value) {
    selectedIds.value = selectedIds.value.filter((id) => !selectableIds.value.includes(id))
  } else {
    selectedIds.value = Array.from(new Set([...selectedIds.value, ...selectableIds.value]))
  }
}

const selectedForeignTotal = computed(() =>
  candidates.value.filter((r) => selectedIds.value.includes(r.id)).reduce((s, r) => s + r.total, 0)
)

// 第三步：编辑清单（汇率行内编辑，实时计算人民币 BR-204/BR-207）
const round2 = (n) => Math.round(n * 100) / 100
const items = ref([])
const title = ref('')

function goStep3() {
  if (!selectedIds.value.length) return showToast('请至少勾选一张票据')
  // 汇率用票据确认时存下的值（业务员不能改），缺失才用参考值兜底展示；服务端入单时同样以票据汇率优先
  items.value = candidates.value
    .filter((r) => selectedIds.value.includes(r.id))
    .map((r) => {
      const rate = rateOf(r)
      return {
        receiptId: r.id,
        date: r.date,
        desc: r.desc,
        currency: r.currency,
        totalPrice: r.total,
        rate,
        rmb: rate ? round2(r.total * rate) : 0,
        remark: '',
      }
    })
  if (!title.value) {
    const ts = selectedTrips.value
    if (ts.length === 1) {
      title.value = `${ts[0].title}·报销清单`
    } else if (ts.length > 1) {
      title.value = `${ts[0].title}等${ts.length}个行程·报销清单`
    } else {
      const monthText = `${new Date().getFullYear()}年${new Date().getMonth() + 1}月`
      title.value = cur.value ? `${monthText}${cur.value.name}出差报销` : `${monthText}出差报销`
    }
  }
  step.value = 3
}

const foreignTotal = computed(() => items.value.reduce((s, it) => s + it.totalPrice, 0))
const rmbTotal = computed(() => items.value.reduce((s, it) => s + it.rmb, 0))

function buildPayload() {
  return {
    title: title.value.trim(),
    // 报销类型决定可入单的消费类型与导出模板；差旅费多币种，不传清单币种与汇率
    bizType: bizType.value,
    projectNo: bizType.value === 'PRIVATE' ? projectNo.value.trim() : null,
    currency: bizType.value === 'PRIVATE' ? currencyOf(filters.value.country) : undefined,
    country: filters.value.country,
    tripIds: selectedTripIds.value.length ? selectedTripIds.value : null, // 来源行程（多选，追溯展示）
    items: items.value.map(({ receiptId, rate, rmb, remark }) => ({ receiptId, rate, rmb, remark })),
  }
}

// 保存：票据不锁定
async function saveDraft() {
  if (!title.value.trim()) return showToast('请填写清单标题')
  if (!items.value.length) return showToast('清单明细为空')
  try {
    const list = await listStore.createList(buildPayload())
    showToast(`已保存 ${list.num}`)
    router.replace(`/list/${list.id}`)
  } catch (e) {
    showToast(e.message || '保存失败')
  }
}

function goBack() {
  if (step.value > 1) step.value--
  else router.back()
}

function goToStep(target) {
  if (target >= step.value) return
  step.value = target
}
</script>

<template>
  <div>
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="goBack()">← 返回</button>
      <h1>创建费用清单</h1>
    </div>

    <div class="page-body">
      <div class="wizard-steps" aria-label="创建费用清单步骤">
        <template v-for="(s, idx) in steps" :key="s.no">
          <button
            type="button"
            class="wizard-step"
            :class="{ done: step > s.no, current: step === s.no }"
            :disabled="s.no >= step"
            :aria-current="step === s.no ? 'step' : undefined"
            @click="goToStep(s.no)"
          >
            <span class="wizard-dot">{{ step > s.no ? '✓' : s.no }}</span>
            <span>{{ s.label }}</span>
          </button>
          <span v-if="idx < steps.length - 1" class="wizard-line" :class="{ done: step > s.no }"></span>
        </template>
      </div>

      <!-- 第一步：筛选票据 -->
      <template v-if="step === 1">
        <!-- 报销类型：决定哪些消费类型可以进这张清单 -->
        <div class="card" style="margin-bottom:10px">
          <label class="form-label">报销类型</label>
          <div class="type-tabs">
            <button
              v-for="b in typeStore.bizTypes" :key="b.code" type="button"
              class="type-tab" :class="{ active: bizType === b.code }"
              @click="changeBizType(b.code)"
            >{{ b.name }}</button>
          </div>
          <div v-if="!isTravel" class="form-group" style="margin:10px 0 0">
            <label class="form-label">项目或课题号（清单默认值，票据可覆盖）</label>
            <input v-model="projectNo" class="form-input" placeholder="如：PGTP2024000022K">
          </div>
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
            <label class="form-label">出差国家</label>
            <input
              class="form-input" readonly
              :value="cur ? `${cur.flag} ${cur.name}（${cur.currency}）` : ''"
              placeholder="请选择出差国家"
              @click="countryPickerShow = true"
            >
          </div>
          <div class="form-row">
            <div class="form-group">
              <label class="form-label">开始日期</label>
              <DateField v-model="filters.from" title="选择开始日期" placeholder="开始日期" />
            </div>
            <div class="form-group">
              <label class="form-label">结束日期</label>
              <DateField v-model="filters.to" title="选择结束日期" placeholder="结束日期" />
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0">
            <div class="type-head">
              <label class="form-label">消费类型（多选）</label>
              <div class="type-actions">
                <span class="type-selected">{{ filters.types.length ? `已选 ${filters.types.length} 项` : '全部类型' }}</span>
                <button
                  class="inline-action" type="button"
                  :disabled="!typeOptions.length || allTypesSelected"
                  @click="selectAllTypes"
                >全选</button>
                <button
                  class="inline-action" type="button"
                  :disabled="!filters.types.length"
                  @click="resetTypes"
                >重置</button>
              </div>
            </div>
            <div class="type-tabs">
              <button
                v-for="t in typeOptions" :key="t.value" type="button"
                class="type-tab" :class="{ active: filters.types.includes(t.value) }"
                @click="toggleType(t.value)"
              >{{ t.label }}</button>
            </div>
            <label class="form-label">消费类型（可多选）</label>
            <input
              class="form-input"
              readonly
              :value="selectedTypeText"
              placeholder="请选择消费类型"
              @click="typePickerShow = true"
            >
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
          <div class="step-header"><span class="step-num done">✓</span>筛选票据 · {{ cur ? `${cur.flag} ${cur.name}` : '未选择国家' }}</div>
          <div class="step-header"><span class="step-num">2</span>选择票据</div>
        <div class="select-toolbar">
          <span class="select-count">
            {{ cur.flag }} {{ cur.name }} · 已选 <strong>{{ selectedIds.length }}</strong> / 可选 {{ selectableIds.length }}
          </span>
          <button
            class="inline-action" type="button"
            :disabled="!selectableIds.length"
            @click="toggleSelectAll"
          >{{ allSelectableSelected ? '取消全选' : '全选可用' }}</button>
        </div>
        <div class="card" style="padding:4px 0">
          <label
            v-for="r in candidates" :key="r.id"
            class="check-row" :class="{ used: !canSelect(r) }"
          >
            <input
              type="checkbox"
              :checked="selectedIds.includes(r.id)"
              :disabled="!canSelect(r)"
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
            <!-- 差旅费按票据自己的币种显示，材料费清单是单币种，沿用清单国家币种 -->
            <div class="ck-price tnum">{{ isTravel ? fmtMoney(r.total, r.currency) : fmtForeign(r.total, r.country) }}</div>
          </label>
          <div v-if="!candidates.length" class="empty-state">
            <div class="empty-icon">🗂️</div>
            <div class="empty-text">没有符合条件的票据</div>
          </div>
        </div>

        <div class="fixed-bottom-bar">
          <div style="font-size:13px">
            <span>{{ selectedIds.length }}</span>张 · 合计 <strong class="tnum">{{ isTravel ? '多币种' : fmtForeign(selectedForeignTotal, filters.country) }}</strong>
          </div>
          <button class="btn btn-primary btn-sm" style="padding:10px 20px" :disabled="!selectedIds.length" @click="goStep3">下一步：编辑清单</button>
        </div>
      </template>

      <!-- 第三步：编辑清单 -->
      <template v-if="step === 3">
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
                <td class="tnum">{{ isTravel ? fmtMoney(it.totalPrice, it.currency) : fmtForeign(it.totalPrice, filters.country) }}</td>
                <td class="tnum">{{ it.rate ?? '—' }}</td>
                <td class="tnum" style="color:var(--primary);font-weight:600">{{ it.rate ? fmtRmb(it.rmb) : '—' }}</td>
                <td><input v-model="it.remark" type="text" placeholder="备注"></td>
              </tr>
              <tr class="total-row">
                <td colspan="2">合计</td>
                <td class="tnum">{{ isTravel ? '多币种' : fmtForeign(foreignTotal, filters.country) }}</td>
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
            <button class="btn btn-outline btn-sm" style="padding:10px 16px" @click="saveDraft">保存</button>
          </div>
        </div>
      </template>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="filters.country" />
    <ExpenseTypePicker
      v-model:show="typePickerShow"
      v-model="filters.types"
      :options="typeStore.optionsOfBiz(bizType)"
    />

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
/* 三步进度条 */
.wizard-steps { display: flex; align-items: center; padding: 2px 2px 0; }
.wizard-step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-tertiary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: default;
}
.wizard-step:disabled { opacity: 1; }
.wizard-step.done { color: var(--text-secondary); cursor: pointer; }
.wizard-step.current { color: var(--text); font-weight: 600; }
.wizard-dot {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 1.5px solid var(--border);
  background: var(--bg);
  color: var(--text-tertiary);
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-sizing: border-box;
}
.wizard-step.done .wizard-dot { background: var(--success); border-color: var(--success); color: #fff; }
.wizard-step.current .wizard-dot {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
  box-shadow: 0 2px 6px rgba(47, 107, 255, 0.25);
}
.wizard-line {
  flex: 1;
  min-width: 12px;
  height: 2px;
  margin: 0 7px;
  border-radius: 2px;
  background: var(--border);
}
.wizard-line.done { background: var(--success); }

/* 消费类型快捷操作 */
.type-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.type-head .form-label { margin-bottom: 0; }
.type-actions { display: flex; align-items: center; gap: 8px; }
.type-selected { font-size: 11px; color: var(--text-tertiary); white-space: nowrap; }
.inline-action {
  border: none;
  background: none;
  padding: 4px 0;
  color: var(--primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.inline-action:disabled { color: var(--text-tertiary); cursor: default; }

/* 第二步选择票据工具栏 */
.select-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 0 2px 2px;
}
.select-count { font-size: 12px; color: var(--text-secondary); }
.select-count strong { color: var(--primary); font-weight: 600; }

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
