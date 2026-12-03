<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import { EXPENSE_TYPES } from '@/config/expenseTypes'
import { fmtForeign, fmtRmb, DEFAULT_RATES, currencyOf } from '@/utils/format'
import { useReceiptStore } from '@/stores/receipt'
import { useExpenseListStore } from '@/stores/expenseList'
import { saveBlob, api } from '@/services/api'

const router = useRouter()
const receiptStore = useReceiptStore()
const listStore = useExpenseListStore()

onMounted(() => receiptStore.fetchReceipts(true))

const step = ref(1)
const countryPickerShow = ref(false)

// 第一步：筛选（BR-201：国家单选+日期范围+类型多选；一个清单=一个国家=一个币种）
const filters = ref({ country: 'DE', from: '', to: '', types: [] })
const cur = computed(() => COUNTRIES[filters.value.country])

function toggleType(key) {
  const arr = filters.value.types
  const i = arr.indexOf(key)
  i >= 0 ? arr.splice(i, 1) : arr.push(key)
}

// 候选票据：已确认可勾选；已使用置灰演示锁定（BR-202/BR-402）
const candidates = computed(() =>
  receiptStore.receipts
    .filter((r) =>
      r.status !== 'pending' &&
      r.country === filters.value.country &&
      (!filters.value.from || r.date >= filters.value.from) &&
      (!filters.value.to || r.date <= filters.value.to) &&
      (!filters.value.types.length || filters.value.types.includes(r.expenseType))
    )
    .sort((a, b) => (a.date < b.date ? 1 : -1))
)

// 第二步：勾选
const selectedIds = ref([])

function goStep2() {
  if (!candidates.value.length) return showToast('该筛选条件下没有可用票据')
  selectedIds.value = candidates.value.filter((r) => r.status === 'confirmed').map((r) => r.id)
  step.value = 2
}

function toggleSelect(r) {
  if (r.status === 'used') return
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

// 汇率来源中文标注（Excel/财务复核时解释"这个汇率是谁给的"）
const SOURCE_LABELS = { CFETS_MIDDLE: '央行中间价', CFETS_REFERENCE: '中心参考汇率', BOC: '中行折算价', BASE: '本币' }
function rateSourceLabel(info) {
  if (!info) return ''
  const name = SOURCE_LABELS[info.source] || info.source
  const t = info.fallbackDays > 0 ? `·T-${info.fallbackDays}` : ''
  return info.rateDate ? `${name} ${info.rateDate}${t}` : name
}

async function goStep3() {
  if (!selectedIds.value.length) return showToast('请至少勾选一张票据')
  const country = filters.value.country
  const fallback = DEFAULT_RATES[currencyOf(country)] ?? 1
  const rows = candidates.value.filter((r) => selectedIds.value.includes(r.id))
  // 每行按票据日期取官方汇率（BR-204：日期回退到最近一期已发布值；失败回退本地参考值不阻断）
  const rates = await Promise.allSettled(rows.map((r) => api.getFxRate({ country, date: r.date })))
  items.value = rows.map((r, i) => {
    const hit = rates[i].status === 'fulfilled' ? rates[i].value : null
    const rate = hit ? hit.rate : fallback
    return {
      receiptId: r.id,
      date: r.date,
      desc: r.desc,
      totalPrice: r.total,
      rate,
      rmb: round2(r.total * rate),
      remark: '',
      rateInfo: hit
        ? { source: hit.source, rateDate: hit.rate_date, fallbackDays: hit.fallback_days }
        : { source: '本地参考值（汇率服务未同步）', rateDate: null, fallbackDays: null },
    }
  })
  if (!title.value) {
    const now = new Date()
    title.value = `${now.getFullYear()}年${now.getMonth() + 1}月${cur.value.name}出差报销`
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

// 确认导出：二次确认 → 服务端事务级联锁定+下载Excel（BR-303/BR-304/BR-401）
function submitExport() {
  if (!title.value.trim()) return showToast('请填写清单标题')
  if (!items.value.length) return showToast('清单明细为空')
  if (submitting.value) return
  showConfirmDialog({
    title: '确认导出清单？',
    message: `导出Excel后清单将锁定不可编辑，${items.value.length}张票据会标记为「已使用」，不可再次报销。`,
    confirmButtonText: '确认导出',
    cancelButtonText: '再检查下',
  }).then(async () => {
    submitting.value = true
    try {
      const list = await listStore.createList(buildPayload())
      const file = await listStore.exportList(list.id)
      saveBlob(file)
      showToast('Excel已导出！票据已标记为已使用')
      setTimeout(() => router.replace(`/list/${list.id}`), 900)
    } catch (e) {
      showToast(e.message || '导出失败')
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
            class="check-row" :class="{ used: r.status === 'used' }"
          >
            <input
              type="checkbox"
              :checked="selectedIds.includes(r.id)"
              :disabled="r.status === 'used'"
              @change="toggleSelect(r)"
            >
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.desc }}</div>
              <div style="font-size:11px;color:var(--text-secondary);margin-top:2px">
                {{ r.date }} · {{ r.num }}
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
                <td>
                  <input v-model="it.rate" type="number" step="0.0001" inputmode="decimal" @input="onRateInput(it)">
                  <div class="rate-info" :title="rateSourceLabel(it.rateInfo)">{{ rateSourceLabel(it.rateInfo) }}</div>
                </td>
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
            <button class="btn btn-primary btn-sm" style="padding:10px 16px" :disabled="submitting" @click="submitExport">📊 导出Excel</button>
          </div>
        </div>
      </template>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="filters.country" />
  </div>
</template>

<style scoped>
/* 汇率来源小字：财务复核时可追溯"这个汇率是谁给的、哪一期" */
.rate-info {
  font-size: 10px;
  color: var(--text-secondary);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 96px;
}
</style>
