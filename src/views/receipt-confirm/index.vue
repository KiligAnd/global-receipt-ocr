<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { EXPENSE_TYPES, typeInfo, typeActions } from '@/config/expenseTypes'
import CountryPicker from '@/components/common/CountryPicker.vue'
import { api, ERP_MODE } from '@/services/api'
import { useReceiptStore } from '@/stores/receipt'
import { isPdfUrl } from '@/utils/image'

const route = useRoute()
const router = useRouter()
const receiptStore = useReceiptStore()

// 确认目标票据：批量队列推进(store.confirmId)优先，支持 /receipt/confirm?id= 深链
const id = computed(() => receiptStore.confirmId || String(route.query.id || ''))
const receipt = ref(null)

const ocr = computed(() => receipt.value || {})
// 国家字典里没有该代码时退回空对象，避免页面因 undefined 报错
const countryInfo = computed(() => COUNTRIES[receipt.value?.country] || null)
// 币种只读展示：新接口里币种与国家相互独立（菲律宾可以开美元票），不允许按国家推导覆盖
const currencyCode = computed(() => receipt.value?.currency || countryInfo.value?.currency || '')

// 分段图集（首段为展示主图；多段时可点开横滑查看，顺序=拼接顺序）
const segUrls = computed(() => {
  const r = receipt.value
  if (Array.isArray(r?.imageUrls) && r.imageUrls.length) return r.imageUrls
  return r?.imageUrl ? [r.imageUrl] : []
})
const firstUrl = computed(() => segUrls.value[0] || null)
// 原图地址没有扩展名，PDF 要靠 MIME 判断
const isPdfSeg = (i, url) =>
  receipt.value?.imageMimes?.[i] === 'application/pdf' || isPdfUrl(url)
const isPdfFirst = computed(() => isPdfSeg(0, firstUrl.value))
const showSegViewer = ref(false)

// 可编辑表单：金额三列中的票级金额；purpose/remark 由业务员填写（接口恒为空）
const form = reactive({
  date: '',
  desc: '',
  total: '',
  taxAmount: '',
  purpose: '',
  remark: '',
  country: '',
  expenseType: 'other',
})
const typePickerShow = ref(false)
const canConfirm = computed(() => !ERP_MODE || ['pending', 'confirmed'].includes(receipt.value?.status))
const reRecognizing = ref(false)
const submitting = ref(false)
const showTypePicker = ref(false)
const showCountryPicker = ref(false)

onMounted(async () => {
  if (!id.value) return router.replace('/receipt/new')
  await receiptStore.fetchReceipts()
  await loadReceipt(id.value)
  if (!receipt.value) return router.replace('/receipt/new')
  applyDraft()
})

async function loadReceipt(rid) {
  const local = receiptStore.receipts.find((r) => r.id === rid)
  try {
    receipt.value = local || await api.getReceipt(rid)
  } catch {
    receipt.value = null
  }
}

// ===== 置信度与复核路由 =====
// confidence_level 是模型自评；review_status 才是后端复核建议（可能因缺字段/有修正留痕而降级）
const LEVEL_INFO = {
  high: { score: 90, badge: { cls: 'badge-success', text: '识别清晰 · 高' } },
  medium: { score: 70, badge: { cls: 'badge-warning', text: '识别一般 · 中' } },
  low: { score: 40, badge: { cls: 'badge-danger', text: '识别模糊 · 低' } },
}
const level = computed(() => ocr.value.confidenceLevel || null)
const score = computed(() => {
  if (ocr.value.confidenceScore != null) return Math.round(ocr.value.confidenceScore)
  return LEVEL_INFO[level.value]?.score ?? null
})
const confBadge = computed(() => {
  if (!level.value) return { cls: 'badge-gray', text: '识别置信度 —' }
  return LEVEL_INFO[level.value].badge
})

// 复核路由：优先用后端结论，老接口没给时按清晰度兜底
const reviewStatus = computed(() => {
  const s = ocr.value.reviewStatus
  if (s === 'PASS' || s === 'WARNING' || s === 'MANUAL_REVIEW') return s
  if (level.value === 'high') return 'PASS'
  if (level.value === 'medium') return 'WARNING'
  if (level.value === 'low') return 'MANUAL_REVIEW'
  return null
})
const REVIEW_BAR = {
  PASS: { cls: 'pass', text: '✓ 识别清晰，字段完整，可直接确认' },
  WARNING: { cls: 'warn', text: '⚠ 识别存在需核对项，请逐项确认后提交' },
  MANUAL_REVIEW: { cls: 'danger', text: '✋ 建议人工复核：请核对票面并修正异常字段' },
}
const reviewBar = computed(() => REVIEW_BAR[reviewStatus.value] || null)

const warnings = computed(() => (Array.isArray(ocr.value.warnings) ? ocr.value.warnings : []))
const handwrittenNotes = computed(() => (Array.isArray(ocr.value.handwrittenNotes) ? ocr.value.handwrittenNotes : []))

// 字段级证据：fields[field].confidence（后端按确定性校验推导，比整体自评可信）
function fieldConf(field) {
  const c = ocr.value.confidenceFields?.[field]?.confidence
  return typeof c === 'number' ? Math.round(c) : null
}
// 低分标黄、极低标红，提醒业务员重点核对
function fieldConfClass(field) {
  const c = fieldConf(field)
  if (c == null) return ''
  if (c < 60) return 'conf-low'
  if (c < 80) return 'conf-mid'
  return 'conf-high'
}

// 文档形态中文名，直接展示给业务员
const DOC_TYPE_LABELS = {
  invoice: '发票',
  receipt: '收据/小票',
  e_invoice: '电子发票',
  order_screenshot: '订单截图',
  bank_slip: '银行回单',
  other: '其它凭证',
}
const documentTypeLabel = computed(() => DOC_TYPE_LABELS[ocr.value.documentType] || null)

// ===== 国家 / 消费类型 =====
const countryLabel = computed(() => {
  if (!form.country) return '未识别，请选择'
  const c = COUNTRIES[form.country]
  return c ? `${c.flag} ${c.name}` : form.country
})
const typeLabel = computed(() => typeInfo(form.expenseType).label)
const suggestedType = computed(() => ocr.value.expenseTypeOcr || ocr.value.expenseType || null)
const suggestedTypeLabel = computed(() => (suggestedType.value ? typeInfo(suggestedType.value).label : '—'))
const stagedTypeLabel = computed(() => (ocr.value.expenseTypeSelected ? typeInfo(ocr.value.expenseTypeSelected).label : ''))

// 识别建议与当前选择不一致时提示，避免业务员漏掉模型判断
const typeDiffersFromSuggestion = computed(() =>
  !!suggestedType.value && !!form.expenseType && form.expenseType !== suggestedType.value
)
const typeDiffersFromStage = computed(() =>
  !!ocr.value.expenseTypeSelected && !!form.expenseType && form.expenseType !== ocr.value.expenseTypeSelected
)

// ===== 明细人工编辑（展示态列表 + 底部抽屉编辑） =====
// 明细按后端口径保留三列：netAmount(不含税) / taxAmount(税额) / amount(价税合计)
const editableDetails = ref([])

const showEditSheet = ref(false)
const editIndex = ref(-1)
const editRow = reactive({ name: '', quantity: '', unit: '', unitPrice: '', netAmount: '', taxAmount: '', amount: '' })
let editSnapshot = ''

function openEdit(i) {
  const d = editableDetails.value[i]
  editIndex.value = i
  Object.assign(editRow, {
    name: d.name ?? '',
    quantity: d.quantity ?? '',
    unit: d.unit ?? '',
    unitPrice: d.unitPrice ?? '',
    netAmount: d.netAmount ?? '',
    taxAmount: d.taxAmount ?? '',
    amount: d.amount ?? '',
  })
  editSnapshot = JSON.stringify(editRow)
  showEditSheet.value = true
}

function addRow() {
  editableDetails.value.push({
    name: '', quantity: '', unit: '', unitPrice: '', netAmount: '', taxAmount: '', amount: '', modified: true,
  })
  openEdit(editableDetails.value.length - 1)
}

// 价税合计 = 金额 + 税额：只在人工编辑时联动，识别结果永远原样展示不改写
function syncAmount() {
  const net = parseFloat(editRow.netAmount)
  const tax = parseFloat(editRow.taxAmount)
  const hasNet = Number.isFinite(net)
  const hasTax = Number.isFinite(tax)
  if (!hasNet && !hasTax) return
  editRow.amount = Math.round(((hasNet ? net : 0) + (hasTax ? tax : 0)) * 100) / 100
}

// 数量 × 单价只用来辅助填“金额”，不反过来改数量与单价
function fillNetFromPrice() {
  const q = parseFloat(editRow.quantity)
  const p = parseFloat(editRow.unitPrice)
  if (!Number.isFinite(q) || !Number.isFinite(p)) return
  editRow.netAmount = Math.round(q * p * 100) / 100
  syncAmount()
}

function saveRow() {
  if (!String(editRow.name).trim()) return showToast('请填写明细名称')
  const changed = JSON.stringify(editRow) !== editSnapshot
  Object.assign(editableDetails.value[editIndex.value], {
    ...editRow,
    modified: changed || editableDetails.value[editIndex.value].modified,
  })
  showEditSheet.value = false
}

function removeRow() {
  editableDetails.value.splice(editIndex.value, 1)
  showEditSheet.value = false
}

// 提交前规整：剥离modified标记、空串转null、数值转Number
function cleanDetails() {
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v))
  return editableDetails.value.map((d) => {
    const amount = num(d.amount)
    let netAmount = num(d.netAmount)
    let taxAmount = num(d.taxAmount)
    // 老数据只有含税金额：净额按金额兜底、税额按 0 兜底，保证三列口径一致
    if (netAmount == null && amount != null) netAmount = amount
    if (taxAmount == null) taxAmount = 0
    const gross = amount ?? Math.round(((netAmount || 0) + taxAmount) * 100) / 100
    return {
      name: String(d.name || '').trim(),
      quantity: num(d.quantity),
      unit: d.unit || null,
      unitPrice: num(d.unitPrice),
      netAmount,
      taxAmount,
      amount: gross,
    }
  })
}

// ===== 金额汇总：明细三列合计 vs 票面总额 =====
const round2 = (n) => Math.round(Number(n) * 100) / 100
const sumOf = (key) => editableDetails.value.reduce((sum, d) => {
  const v = Number(d[key])
  return Number.isFinite(v) ? sum + v : sum
}, 0)

const detailsGross = computed(() => round2(sumOf('amount')))
// 明细合计与票面总额的差额（允许 0.01 分位舍入，超过才提示核对）
const grossDiff = computed(() => {
  if (form.total === '' || form.total == null) return null
  const total = Number(form.total)
  if (!Number.isFinite(total)) return null
  return round2(total - detailsGross.value)
})
const grossDiffVisible = computed(() => grossDiff.value != null && Math.abs(grossDiff.value) > 0.01)

// null统一显示"—"（规范：null=无法辨认或票面不存在，禁止默认填0或空串）
const dash = (v) => (v == null || v === '' ? '—' : v)
const fmtAmt = (n) => (n == null || n === '' ? '—' : Number(n).toLocaleString())
const fmtQty = (d) => (d.quantity == null || d.quantity === '' ? '—' : `${d.quantity}${d.unit || ''}`)
// 副标题自适应：数量×单价齐全显示完整；仅一项显示单项；均无返回空（交通费等票面无数量/单价）
function subText(d) {
  const hasQ = d.quantity != null && d.quantity !== ''
  const hasP = d.unitPrice != null && d.unitPrice !== ''
  if (hasQ && hasP) return `${fmtQty(d)} × ${fmtAmt(d.unitPrice)}`
  if (hasQ) return fmtQty(d)
  if (hasP) return `单价 ${fmtAmt(d.unitPrice)}`
  return ''
}

// 明细行下方的三列小字：有税额才显示，避免零税票据噪音太大
function taxText(d) {
  const tax = Number(d.taxAmount)
  if (!Number.isFinite(tax) || tax === 0) return ''
  return `净额 ${fmtAmt(d.netAmount)} · 税额 ${fmtAmt(d.taxAmount)}`
}

// 重新识别：服务端读库内图集重识别（queued管线），完成后刷新表单与明细
async function reRecognize() {
  if (!receipt.value || reRecognizing.value) return
  reRecognizing.value = true
  try {
    const updated = await api.recognizeReceipt(receipt.value.id)
    receipt.value = updated
    receiptStore.applyReceipt(updated)
    applyDraft()
    showToast('重新识别完成')
  } catch (e) {
    showToast(e.message || '识别失败')
  } finally {
    reRecognizing.value = false
  }
}

// 票据切换/刷新（批量推进下一张或重新识别后）：表单与明细重置为该张识别结果
function applyDraft() {
  const r = ocr.value
  form.date = r.date || ''
  form.desc = r.desc || ''
  form.total = r.total ?? ''
  form.taxAmount = r.taxAmount ?? ''
  form.purpose = r.purpose || ''
  form.remark = r.remark || ''
  form.country = r.country || ''
  // 消费类型：优先模型建议，其次暂存值，最后兜底“其它”
  const candidate = r.expenseType || r.expenseTypeOcr || r.expenseTypeSelected
  form.expenseType = EXPENSE_TYPES.some((t) => t.key === candidate) ? candidate : 'other'

  editableDetails.value = (Array.isArray(r.details) ? r.details : []).map((d) => {
    // 老数据只有含税金额（没有 netAmount/taxAmount）：净额按金额兜底，保证三列合计不为 0
    const netAmount = d.netAmount ?? d.amount ?? ''
    const taxAmount = d.taxAmount ?? ''
    const hasNet = netAmount !== ''
    const hasTax = taxAmount !== ''
    const amount = d.amount ?? (hasNet || hasTax
      ? Math.round(((Number(netAmount) || 0) + (Number(taxAmount) || 0)) * 100) / 100
      : '')
    return {
      name: d.name || '',
      quantity: d.quantity ?? '',
      unit: d.unit || '',
      unitPrice: d.unitPrice ?? '',
      netAmount,
      taxAmount,
      amount,
      confidence: d.confidence ?? null,
      modified: false,
    }
  })
}

// 确认核算：更新已有票据（pending→confirmed，PUT /:id/confirm）
async function confirmReceipt() {
  const total = parseFloat(form.total)
  if (!form.desc.trim()) return showToast('请填写消费明细')
  if (!Number.isFinite(total) || total <= 0) return showToast('请填写正确的总价')
  if (!form.date) return showToast('请选择日期')
  if (!ERP_MODE && !form.country) return showToast('请选择出差国家')
  if (ERP_MODE && !form.expenseType) return showToast('请选择消费类型')
  if (ERP_MODE && !canConfirm.value) return showToast('当前票据还未识别完成，暂不能确认')
  if (submitting.value) return
  submitting.value = true
  try {
    if (ERP_MODE) {
      await api.updateReceipt(receipt.value.id, {
        billDate: form.date,
        description: form.desc.trim(),
        expenseType: form.expenseType,
        currency: receipt.value.currency,
        total,
      })
      let res
      try {
        res = await api.confirmReceiptV2(receipt.value.id)
      } catch (e) {
        if (e.code !== 'DUPLICATE_WARNING') throw e
        const force = await showConfirmDialog({
          title: '疑似重复票据',
          message: `与 ${e.details?.hitReceiptNum || '已有票据'} 重复，仍要确认吗？`,
          confirmButtonText: '仍要确认',
        }).then(() => true).catch(() => false)
        if (!force) return
        res = await api.confirmReceiptV2(receipt.value.id, { force: true })
      }
      receiptStore.applyReceipt(res.receipt)
      receiptStore.confirmId = null
      showToast(res.duplicate?.flagged ? `已确认，已标记重复：${res.duplicate.refNum}` : `核算成功！票据编号 ${res.receipt.num}`)
      setTimeout(() => router.replace('/receipts'), 900)
      return
    }
    const confirmed = await api.confirmReceipt(receipt.value.id, {
      date: form.date,
      desc: form.desc.trim(),
      unitPrice: ocr.value.unitPrice ?? null,
      total,
      taxAmount: form.taxAmount === '' ? null : Number(form.taxAmount),
      currency: currencyCode.value,
      country: form.country,
      expenseType: form.expenseType,
      purpose: form.purpose.trim(),
      remark: form.remark.trim(),
      confidenceScore: score.value,
      merchantName: ocr.value.merchantName ?? null,
      details: cleanDetails(),
      confidenceLevel: level.value,
      reviewStatus: ocr.value.reviewStatus ?? null,
      warnings: warnings.value,
    })
    receiptStore.applyReceipt(confirmed)
    // 批量录入：队列未空时直接推进下一张确认，不跳转列表
    const next = receiptStore.advanceBatch()
    if (next) {
      await loadReceipt(next)
      applyDraft()
      showToast(`核算成功！${confirmed.num} 已入库，还剩${receiptStore.batchQueue.length + 1}张待确认`)
      return
    }
    receiptStore.confirmId = null
    showToast(`核算成功！票据编号 ${confirmed.num}`)
    setTimeout(() => router.replace('/receipts'), 900)
  } catch (e) {
    showToast(e.message || '入库失败')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>确认识别结果</h1>
    </div>

    <div class="page-body">
      <div class="card fade-up" style="display:flex;align-items:center;gap:10px">
        <div
          style="position:relative;width:60px;height:60px;background:#f0f2f5;border-radius:var(--radius-sm);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:28px;flex-shrink:0"
          :style="segUrls.length > 1 ? 'cursor:pointer' : ''"
          @click="segUrls.length > 1 && (showSegViewer = true)"
        >
          <img v-if="firstUrl && !isPdfFirst" :src="firstUrl" style="width:100%;height:100%;object-fit:cover" alt="">
          <span v-else-if="firstUrl">📄</span>
          <span v-else>🧾</span>
          <span v-if="segUrls.length > 1" class="seg-badge">分段×{{ segUrls.length }}</span>
        </div>
        <div style="min-width:0">
          <div style="font-size:12px;color:var(--success);font-weight:600">✓ AI已识别以下内容</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">
            {{ countryInfo ? `${countryInfo.flag} ${countryInfo.name}` : '国家待确认' }} · {{ currencyCode || '币种—' }}
            <template v-if="documentTypeLabel"> · {{ documentTypeLabel }}</template>
          </div>
          <div style="font-size:11px;color:var(--text-tertiary);margin-top:2px">
            请核对并修改后确认
            <template v-if="receiptStore.batchQueue.length">· 批量录入还剩{{ receiptStore.batchQueue.length }}张</template>
          </div>
        </div>
        <span class="badge" :class="confBadge.cls" style="margin-left:auto">{{ confBadge.text }}</span>
      </div>

      <!-- 复核路由状态条（PASS/WARNING/MANUAL_REVIEW + warnings 逐条列出） -->
      <div v-if="reviewBar" class="review-bar fade-up" :class="reviewBar.cls">
        <div>{{ reviewBar.text }}<template v-if="warnings.length">：</template></div>
        <ul v-if="warnings.length" class="warn-list">
          <li v-for="(w, i) in warnings" :key="i">{{ w }}</li>
        </ul>
      </div>

      <!-- 国家 / 币种 / 消费类型：识别结果优先，允许业务员更正 -->
      <div class="card fade-up d1">
        <div class="form-group">
          <label class="form-label">
            出差国家
            <span v-if="ocr.countryConfidence" class="conf-tag" :class="`conf-${ocr.countryConfidence}`">
              判定置信 {{ ocr.countryConfidence }}
            </span>
          </label>
          <input
            class="form-input picker-input"
            readonly
            :value="countryLabel"
            @click="showCountryPicker = true"
          >
        </div>
        <div class="form-group">
          <label class="form-label">币种（以票面为准，不可编辑）</label>
          <input class="form-input plain" :value="currencyCode || '—'" readonly>
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label class="form-label">
            消费类型
            <span v-if="ocr.expenseTypeConfidence" class="conf-tag" :class="`conf-${ocr.expenseTypeConfidence}`">
              建议置信 {{ ocr.expenseTypeConfidence }}
            </span>
          </label>
          <input class="form-input picker-input" readonly :value="typeLabel" @click="showTypePicker = true">
          <div v-if="stagedTypeLabel && typeDiffersFromStage" class="type-diff">
            暂存时选择「{{ stagedTypeLabel }}」，识别为「{{ suggestedTypeLabel }}」，已按识别结果填写
          </div>
          <div v-else-if="typeDiffersFromSuggestion" class="type-diff">
            识别建议「{{ suggestedTypeLabel }}」，已改为「{{ typeLabel }}」，请确认无误
          </div>
        </div>
      </div>

      <!-- 核心字段（日期/商户/明细/金额/用途备注） -->
      <div class="card fade-up d1">
        <div class="form-group">
          <label class="form-label">
            日期 *
            <span v-if="fieldConf('date') != null" class="conf-tag" :class="fieldConfClass('date')">
              字段置信 {{ fieldConf('date') }}
            </span>
          </label>
          <input v-model="form.date" type="date" class="form-input">
          <div v-if="!form.date" style="font-size:11px;color:var(--warning);margin-top:4px">
            未识别到票面日期，请手动选择
          </div>
        </div>

        <div class="form-group">
          <label class="form-label">
            商户名称
            <span v-if="fieldConf('merchant') != null" class="conf-tag" :class="fieldConfClass('merchant')">
              字段置信 {{ fieldConf('merchant') }}
            </span>
          </label>
          <input class="form-input plain" :value="dash(ocr.merchantName)" readonly>
          <div v-if="ocr.merchantZh" class="evidence">中文译名：{{ ocr.merchantZh }}</div>
        </div>

        <div class="form-group">
          <label class="form-label">消费明细 *</label>
          <input v-model="form.desc" class="form-input" placeholder="商家名称 + 消费内容">
        </div>
        <div v-if="ERP_MODE" class="form-group">
          <label class="form-label">消费类型 *</label>
          <input
            class="form-input picker-input"
            readonly
            :value="typeLabel"
            @click="typePickerShow = true"
          >
        </div>
        <div class="srow">
          <div class="form-group">
            <label class="form-label">
              总价（{{ currencyCode }}）*
              <span v-if="fieldConf('total') != null" class="conf-tag" :class="fieldConfClass('total')">
                置信 {{ fieldConf('total') }}
              </span>
            </label>
            <input v-model="form.total" type="number" inputmode="decimal" class="form-input tnum" placeholder="必填">
          </div>
          <div class="form-group">
            <label class="form-label">票级税额</label>
            <input v-model="form.taxAmount" type="number" inputmode="decimal" class="form-input tnum" placeholder="—">
          </div>
        </div>

        <div class="srow">
          <div class="form-group">
            <label class="form-label">用途说明</label>
            <input v-model="form.purpose" class="form-input" placeholder="如：客户拜访">
          </div>
          <div class="form-group">
            <label class="form-label">备注</label>
            <input v-model="form.remark" class="form-input" placeholder="选填">
          </div>
        </div>
      </div>

      <!-- 明细（展示态卡片 + 底部抽屉编辑）；ERP 契约暂不落明细行 -->
      <div v-if="!ERP_MODE" class="card fade-up d2">
        <div class="card-title">📋 识别明细（{{ editableDetails.length }}项）</div>

        <!-- 明细合计与票面总额不一致时才提示，正常情况不占空间 -->
        <div v-if="grossDiffVisible" class="diff-note">
          明细价税合计与票面总额相差 {{ grossDiff }}，请核对是否有遗漏明细
        </div>

        <div v-for="(d, i) in editableDetails" :key="i" class="mi-row">
          <div class="mi-main">
            <div class="mi-name">
              {{ d.name || '未填写名称' }}
              <span v-if="d.confidence != null && d.confidence < 70" class="conf-tag conf-mid">行置信 {{ d.confidence }}</span>
            </div>
            <div v-if="subText(d) || taxText(d) || d.modified" class="mi-sub">
              <span v-if="subText(d)">{{ subText(d) }}</span>
              <span v-if="taxText(d)">{{ taxText(d) }}</span>
              <span v-if="d.modified" class="mi-modified">已修改</span>
            </div>
          </div>
          <div class="mi-right">
            <div class="mi-amount tnum">{{ fmtAmt(d.amount) }}</div>
            <button class="mi-edit" type="button" @click="openEdit(i)">编辑</button>
          </div>
        </div>

        <button class="mi-add" type="button" @click="addRow">＋ 添加明细</button>
      </div>

      <!-- 票面辅助信息：只读，用于核对与排障 -->
      <div class="card fade-up d2">
        <div class="card-title">🧾 票面信息（只读）</div>
        <div class="detail-item">
          <span class="di-label">发票号</span>
          <span class="di-value">{{ dash(ocr.invoiceNo) }}</span>
        </div>
        <div class="detail-item">
          <span class="di-label">票面流水号</span>
          <span class="di-value">{{ dash(ocr.receiptNum) }}</span>
        </div>
        <div class="detail-item">
          <span class="di-label">税号{{ ocr.taxIdType ? `（${ocr.taxIdType}）` : '' }}</span>
          <span class="di-value">
            {{ dash(ocr.taxId) }}
            <span v-if="ocr.taxIdValid === true" class="conf-tag conf-high">校验通过</span>
            <span v-else-if="ocr.taxIdValid === false" class="conf-tag conf-low">校验不通过</span>
            <span v-else-if="ocr.taxId" class="conf-tag">无公开算法</span>
          </span>
        </div>
        <div class="detail-item">
          <span class="di-label">支付方式</span>
          <span class="di-value">{{ dash(ocr.paymentMethod) }}</span>
        </div>
        <div class="detail-item" style="border-bottom:none">
          <span class="di-label">文档形态</span>
          <span class="di-value">{{ documentTypeLabel || dash(ocr.documentType) }}</span>
        </div>
        <div v-if="handwrittenNotes.length" class="hw-notes">
          <span class="di-label">手写备注（不参与金额）</span>
          <div class="hw-list">
            <span v-for="(n, i) in handwrittenNotes" :key="i" class="hw-chip">{{ n }}</span>
          </div>
        </div>
      </div>

      <div class="upload-actions fade-up d2">
        <div v-if="ERP_MODE && !canConfirm" style="width:100%;font-size:12px;color:var(--warning);margin-bottom:8px">
          票据还在识别中，识别完成转为待确认后才能核算
        </div>
        <button v-if="!ERP_MODE" class="btn btn-outline" :disabled="reRecognizing" @click="reRecognize">
          {{ reRecognizing ? '识别中…' : '重新识别' }}
        </button>
        <button class="btn btn-primary" :disabled="submitting || !canConfirm" @click="confirmReceipt">确认并核算</button>
      </div>
    </div>

    <van-action-sheet
      v-model:show="typePickerShow"
      description="选择消费类型"
      :actions="typeActions"
      cancel-text="取消"
      @select="(a) => { form.expenseType = a.key; typePickerShow = false }"
    />

    <!-- 明细编辑抽屉（Bottom Sheet） -->
    <van-popup v-model:show="showEditSheet" position="bottom" round style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div class="sheet">
        <div class="sheet-head">
          <span class="sheet-title">编辑明细</span>
          <button class="sheet-close" type="button" @click="showEditSheet = false">✕</button>
        </div>

        <div class="sfield">
          <label class="slabel">明细名称</label>
          <input v-model="editRow.name" class="form-input" placeholder="请输入名称">
        </div>
        <div class="srow">
          <div class="sfield">
            <label class="slabel">数量</label>
            <input v-model="editRow.quantity" type="number" inputmode="decimal" class="form-input tnum" placeholder="—" @input="fillNetFromPrice">
          </div>
          <div class="sfield">
            <label class="slabel">单位</label>
            <input v-model="editRow.unit" class="form-input" placeholder="—">
          </div>
        </div>
        <div class="sfield">
          <label class="slabel">单价（{{ currencyCode }}）</label>
          <input v-model="editRow.unitPrice" type="number" inputmode="decimal" class="form-input tnum" placeholder="—" @input="fillNetFromPrice">
        </div>
        <div class="srow">
          <div class="sfield">
            <label class="slabel">金额（不含税）</label>
            <input v-model="editRow.netAmount" type="number" inputmode="decimal" class="form-input tnum" placeholder="—" @input="syncAmount">
          </div>
          <div class="sfield">
            <label class="slabel">税额</label>
            <input v-model="editRow.taxAmount" type="number" inputmode="decimal" class="form-input tnum" placeholder="0" @input="syncAmount">
          </div>
        </div>
        <div class="sfield">
          <label class="slabel">价税合计（金额 + 税额，自动计算）</label>
          <input v-model="editRow.amount" type="number" inputmode="decimal" class="form-input tnum" placeholder="自动计算">
        </div>

        <div class="sheet-foot">
          <button class="mi-del-btn" type="button" @click="removeRow">删除该行</button>
          <button class="btn btn-primary sheet-save" type="button" @click="saveRow">保存明细</button>
        </div>
      </div>
    </van-popup>

    <!-- 分段查看抽屉（横滑全部段，顺序=拼接顺序） -->
    <van-popup v-model:show="showSegViewer" position="bottom" round style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div class="seg-viewer">
        <div class="sv-head">
          <span>票据分段（{{ segUrls.length }}段，按顺序拼接）</span>
          <button class="sv-close" type="button" @click="showSegViewer = false">✕</button>
        </div>
        <div class="sv-scroll">
          <div v-for="(u, i) in segUrls" :key="i" class="sv-item">
            <img v-if="!isPdfSeg(i, u)" :src="u" :alt="`分段${i + 1}`">
            <div v-else class="sv-pdf">📄<span>PDF 第{{ i + 1 }}段</span></div>
            <span class="sv-idx">第{{ i + 1 }}段</span>
          </div>
        </div>
      </div>
    </van-popup>

    <CountryPicker v-model:show="showCountryPicker" v-model="form.country" />

    <van-action-sheet
      v-model:show="showTypePicker"
      description="选择消费类型"
      :actions="typeActions"
      cancel-text="取消"
      @select="(a) => { form.expenseType = a.key; showTypePicker = false }"
    />
  </div>
</template>

<style scoped>
/* 识别分档状态条 */
.review-bar {
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.6;
}
.review-bar.pass { background: #e8f7ee; color: #0f9d58; }
.review-bar.warn { background: #fff7e6; color: #b45309; }
.review-bar.danger { background: #fdeceb; color: #dc2626; }
.warn-list { margin: 4px 0 0; padding-left: 18px; font-size: 12px; }

/* 字段置信 / 证据 / 差异提示 */
.conf-tag {
  display: inline-block;
  margin-left: 6px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--border-light);
  border-radius: 4px;
  padding: 1px 5px;
}
.conf-tag.conf-high, .conf-tag.conf-high { background: #e8f7ee; color: #0f9d58; }
.conf-tag.conf-medium, .conf-tag.conf-mid { background: #fff7e6; color: #b45309; }
.conf-tag.conf-low { background: #fdeceb; color: #dc2626; }
.evidence { font-size: 11px; color: var(--text-tertiary); margin-top: 4px; line-height: 1.5; }
.type-diff { font-size: 11px; color: #b45309; margin-top: 4px; line-height: 1.5; }

/* 明细合计与票面总额不一致时的提示 */
.diff-note {
  font-size: 11px;
  color: #b45309;
  background: #fff7e6;
  border-radius: 6px;
  padding: 6px 8px;
  margin-bottom: 4px;
}

/* 明细行卡片（展示态） */
.mi-row { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--border-light); }
.mi-row:last-of-type { border-bottom: none; }
.mi-main { flex: 1; min-width: 0; }
.mi-name { font-size: 13px; font-weight: 500; color: var(--text-primary); word-break: break-all; }
.mi-sub { font-size: 11px; color: var(--text-tertiary); margin-top: 3px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.mi-modified { font-size: 10px; color: var(--primary); background: var(--primary-light, #eef4ff); border-radius: 4px; padding: 1px 5px; }
.mi-right { text-align: right; flex-shrink: 0; }
.mi-amount { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.mi-edit { border: none; background: none; color: var(--primary); font-size: 12px; padding: 4px 0 0; cursor: pointer; }
.mi-add {
  width: 100%; border: 1.5px dashed var(--border-light); border-radius: 10px;
  background: none; color: var(--text-tertiary); font-size: 13px;
  padding: 10px; margin-top: 10px; cursor: pointer;
}

/* 票面信息只读列表 */
.detail-item {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-light);
}
.di-label { color: var(--text-tertiary); flex-shrink: 0; }
.di-value { color: var(--text-primary); text-align: right; word-break: break-all; }
.hw-notes { padding-top: 10px; }
.hw-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.hw-chip {
  font-size: 11px;
  color: var(--text-secondary);
  background: #f5f7fa;
  border-radius: 10px;
  padding: 3px 8px;
}

/* 编辑抽屉 */
.sheet { padding: 16px 16px calc(16px + env(safe-area-inset-bottom)); }
.sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.sheet-title { font-size: 16px; font-weight: 600; }
.sheet-close { border: none; background: none; font-size: 16px; color: var(--text-tertiary); padding: 4px; cursor: pointer; }
.srow { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.sfield { margin-bottom: 12px; }
.slabel { display: block; font-size: 12px; color: var(--text-secondary); margin-bottom: 5px; }
.sheet-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 4px; }
.mi-del-btn { border: none; background: none; color: var(--danger); font-size: 13px; padding: 10px 4px; cursor: pointer; }
.sheet-save { flex: 0 0 auto; padding: 10px 24px; }

/* 选择型输入框（下拉箭头视觉） */
.picker-input {
  padding-right: 34px;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%239ca3af' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  cursor: pointer;
}

/* 分段角标与查看抽屉 */
.seg-badge {
  position: absolute; left: 0; right: 0; bottom: 0;
  background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 9px;
  text-align: center; padding: 1px 0;
}
.seg-viewer { padding: 14px 14px calc(16px + env(safe-area-inset-bottom)); }
.sv-head { display: flex; align-items: center; justify-content: space-between; font-size: 14px; font-weight: 600; margin-bottom: 10px; }
.sv-close { border: none; background: none; font-size: 15px; color: var(--text-tertiary); cursor: pointer; padding: 4px; }
.sv-scroll { display: flex; gap: 10px; overflow-x: auto; -webkit-overflow-scrolling: touch; padding-bottom: 4px; }
.sv-item { position: relative; flex: 0 0 auto; }
.sv-item img { width: 150px; display: block; border-radius: var(--radius-sm); border: 1px solid var(--border-light); }
.sv-pdf {
  width: 150px; height: 200px; border-radius: var(--radius-sm);
  border: 1px solid var(--border-light); background: var(--bg-page);
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 6px; font-size: 30px; color: var(--text-secondary);
}
.sv-pdf span { font-size: 11px; }
.sv-idx { position: absolute; left: 6px; bottom: 6px; background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 10px; border-radius: 4px; padding: 1px 6px; }
</style>
