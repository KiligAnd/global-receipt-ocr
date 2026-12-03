<script setup>
import { computed, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { typeInfo } from '@/config/expenseTypes'
import { api } from '@/services/api'
import { useReceiptStore } from '@/stores/receipt'

const router = useRouter()
const receiptStore = useReceiptStore()

const draft = computed(() => receiptStore.draft)
if (!draft.value) {
  router.replace('/receipt/new')
}

const ocr = computed(() => draft.value?.ocr || {})
const cur = computed(() => COUNTRIES[draft.value?.country || 'JP'])
const typeLabel = computed(() => typeInfo(draft.value?.type).label)

// 分段图集（首段为展示主图；多段时可点开横滑查看，顺序=拼接顺序）
const segUrls = computed(() => {
  const d = draft.value
  if (Array.isArray(d?.imageUrls) && d.imageUrls.length) return d.imageUrls
  return d?.imageUrl ? [d.imageUrl] : []
})
const firstUrl = computed(() => segUrls.value[0] || null)
const showSegViewer = ref(false)

// 可编辑表单（核心字段；date为null时置空由用户补填；单价不入表单，由识别值透传）
const form = reactive({
  date: ocr.value.date || '',
  desc: ocr.value.description || '',
  total: ocr.value.total ?? '',
})
const reRecognizing = ref(false)
const submitting = ref(false)

// ===== 置信度三档（v2 confidence_level：high/medium/low → 映射分值） =====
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
  return { cls: LEVEL_INFO[level.value].badge.cls, text: LEVEL_INFO[level.value].badge.text }
})

const warnings = computed(() => (Array.isArray(ocr.value.warnings) ? ocr.value.warnings : []))

// ===== 明细人工编辑（展示态列表 + 底部抽屉编辑，modified=人工修改标记） =====
const editableDetails = ref(
  (Array.isArray(ocr.value.details) ? ocr.value.details : []).map((d) => ({
    name: d.name || '', quantity: d.quantity ?? '', unit: d.unit || '',
    unitPrice: d.unitPrice ?? '', amount: d.amount ?? '', modified: false,
  })),
)

const showEditSheet = ref(false)
const editIndex = ref(-1)
const editRow = reactive({ name: '', quantity: '', unit: '', unitPrice: '', amount: '' })
let editSnapshot = ''

function openEdit(i) {
  const d = editableDetails.value[i]
  editIndex.value = i
  Object.assign(editRow, {
    name: d.name ?? '', quantity: d.quantity ?? '', unit: d.unit ?? '',
    unitPrice: d.unitPrice ?? '', amount: d.amount ?? '',
  })
  editSnapshot = JSON.stringify(editRow)
  showEditSheet.value = true
}

function addRow() {
  editableDetails.value.push({ name: '', quantity: '', unit: '', unitPrice: '', amount: '', modified: true })
  openEdit(editableDetails.value.length - 1)
}

// 数量/单价变化时自动重算小计（两者均有效才联动，小计也可手动覆盖）
function syncAmount() {
  const q = parseFloat(editRow.quantity)
  const p = parseFloat(editRow.unitPrice)
  if (Number.isFinite(q) && Number.isFinite(p)) {
    editRow.amount = Math.round(q * p * 100) / 100
  }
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
  return editableDetails.value.map((d) => ({
    name: String(d.name || '').trim(),
    quantity: num(d.quantity),
    unit: d.unit || null,
    unitPrice: num(d.unitPrice),
    amount: num(d.amount),
  }))
}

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

// 重新识别：复用已落盘分段图（imageUrls），服务端重读转发8080拼接识别
async function reRecognize() {
  if (!segUrls.value.length || reRecognizing.value) return
  reRecognizing.value = true
  try {
    const data = await api.recognize({
      imageUrls: segUrls.value,
      country: draft.value.country,
      type: draft.value.type,
      currency: cur.value.currency,
    })
    receiptStore.setDraft({ ...draft.value, ocr: data.ocr, imageUrl: data.imageUrl, imageUrls: data.imageUrls })
    form.date = data.ocr.date || ''
    form.desc = data.ocr.description || ''
    form.total = data.ocr.total ?? ''
    // 明细同步为最新识别结果（覆盖人工修改，清除已修改标记）
    editableDetails.value = (Array.isArray(data.ocr.details) ? data.ocr.details : []).map((d) => ({
      name: d.name || '', quantity: d.quantity ?? '', unit: d.unit || '',
      unitPrice: d.unitPrice ?? '', amount: d.amount ?? '', modified: false,
    }))
    showToast('重新识别完成')
  } catch (e) {
    showToast(e.message || '识别失败')
  } finally {
    reRecognizing.value = false
  }
}

// 云端 /invoice/receipt 报文（snake_case契约）：receipt_num不传由云端生成
function buildInvoicePayload(total) {
  return {
    country: draft.value.country,                    // 必填
    expense_type: typeInfo(draft.value.type).code,   // 必填（8080枚举，通讯/生活映射MEAL）
    receipt_date: form.date,
    merchant_name: ocr.value.merchantName ?? null,
    invoice_no: ocr.value.invoiceNo ?? null,         // L1票号指纹来源（识别不到为null，禁止编造）
    total_price: total,                              // 必填
    description: form.desc.trim(),
    items: cleanDetails().map((d) => ({ name: d.name, quantity: d.quantity, unit_price: d.unitPrice, amount: d.amount })),
    confidence_level: level.value,
    warnings: warnings.value,
  }
}

async function confirmReceipt() {
  const total = parseFloat(form.total)
  if (!form.desc.trim()) return showToast('请填写消费明细')
  if (!Number.isFinite(total) || total <= 0) return showToast('请填写正确的总价')
  if (!form.date) return showToast('请选择日期')
  if (submitting.value) return
  submitting.value = true
  try {
    // 1. 云端入库：前端直连 /invoice/receipt（Bearer token，本地后端无法替前端保存）
    // 契约：疑似重复时云端暂不入库（need_confirm=true、receipt_id=null），用户确认后带confirm_duplicate重提才真正入库
    let inv = await api.submitReceipt(buildInvoicePayload(total))
    if (inv && inv.need_confirm) {
      const c = (Array.isArray(inv.duplicate_candidates) ? inv.duplicate_candidates : [])[0] || {}
      try {
        await showConfirmDialog({
          title: '疑似重复报销',
          message: `该票据与已有票据（${c.receipt_num || '—'} / ${c.receipt_date || '—'} / 金额 ${c.total_price ?? '—'}）高度相似。\n确认仍要报销？`,
          confirmButtonText: '仍然报销',
          cancelButtonText: '取消入库',
        })
      } catch {
        return showToast('已取消入库')
      }
      inv = await api.submitReceipt({ ...buildInvoicePayload(total), confirm_duplicate: true })
    }
    // 2. 本地双写：云端receipt_id作关联字段入库（票据库/清单/Excel导出仍走本地链路）
    const payload = {
      country: draft.value.country,
      type: draft.value.type,
      date: form.date,
      desc: form.desc.trim(),
      unitPrice: ocr.value.unitPrice ?? null, // 识别值透传（单行明细时为行单价，多行为null）
      total,
      imageUrl: draft.value.imageUrl,
      imageUrls: segUrls.value, // 服务端据此读盘计算L3图像指纹（同图重传拦截）
      currency: cur.value.currency,
      invoiceNo: ocr.value.invoiceNo ?? null, // L1票号指纹来源（引擎识别不到为null，禁止编造）
      // 识别扩展字段透传入库（v2核心要素；low档允许人工修正后入库）
      confidenceScore: score.value,
      merchantName: ocr.value.merchantName ?? null,
      details: cleanDetails(),
      confidenceLevel: level.value,
      reviewStatus: ocr.value.reviewStatus ?? null, // 服务端按 level 推导（PASS/WARNING/MANUAL_REVIEW）
      warnings: warnings.value,
      operator: '张明', // 演示账号（疑似重复强制入库留痕用）
      externalReceiptId: inv?.receipt_id ?? null, // 云端票据关联（双写）
    }
    // 不走 store.confirmDraft：本地疑似重复时首次请求返回dup提示而非票据，须先弹窗确认再force重提，避免重复入库
    let receipt = await api.createReceipt(payload)
    // 高度疑似重复（未达百分百全等）：二次确认；坚持报销则force入库，信息留痕随清单提示财务
    if (receipt && receipt.dup) {
      const d = receipt.dup
      try {
        await showConfirmDialog({
          title: '疑似重复报销',
          message: `该票据与 ${d.matchedNum}（${d.date || '—'} / 金额 ${d.total}）高度相似。\n确认仍要报销？确认后该提示将随导出清单保留给财务核查。`,
          confirmButtonText: '仍然报销',
          cancelButtonText: '取消入库',
        })
      } catch {
        return showToast('已取消入库')
      }
      receipt = await api.createReceipt({ ...payload, force: true })
    }
    receiptStore.receipts.unshift(receipt)
    receiptStore.draft = null
    showToast(`核算成功！票据编号 ${receipt.num}`)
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
          <img v-if="firstUrl" :src="firstUrl" style="width:100%;height:100%;object-fit:cover" alt="">
          <span v-else>🧾</span>
          <span v-if="segUrls.length > 1" class="seg-badge">分段×{{ segUrls.length }}</span>
        </div>
        <div>
          <div style="font-size:12px;color:var(--success);font-weight:600">✓ AI已识别以下内容</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">{{ typeLabel }} · 请核对并修改后确认</div>
        </div>
        <span class="badge" :class="confBadge.cls" style="margin-left:auto">{{ confBadge.text }}</span>
      </div>

      <!-- 识别分档状态条（high自动通过 / medium建议核对 / low请仔细核对；warnings非空列出） -->
      <div v-if="level === 'high'" class="review-bar pass fade-up">
        ✓ 识别清晰 · 字段完整可快速确认
      </div>
      <div v-else-if="level === 'medium'" class="review-bar warn fade-up">
        <div>⚠ 识别一般 · 建议逐项核对后确认<template v-if="warnings.length">：</template></div>
        <ul v-if="warnings.length" class="warn-list">
          <li v-for="(w, i) in warnings" :key="i">{{ w }}</li>
        </ul>
      </div>
      <div v-else-if="level === 'low'" class="review-bar danger fade-up">
        <div>✋ 识别模糊 · 请仔细核对票面并修正为空/异常字段后确认</div>
        <ul v-if="warnings.length" class="warn-list">
          <li v-for="(w, i) in warnings" :key="i">{{ w }}</li>
        </ul>
      </div>

      <!-- 可编辑表单（核心4字段） -->
      <div class="card fade-up d1">
        <div class="form-group">
          <label class="form-label">日期 *</label>
          <input v-model="form.date" type="date" class="form-input">
          <div v-if="!form.date" style="font-size:11px;color:var(--warning);margin-top:4px">
            未识别到票面日期，请手动选择
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">商户名称</label>
          <input class="form-input plain" :value="dash(ocr.merchantName)" readonly>
        </div>
        <div class="form-group">
          <label class="form-label">消费明细 *</label>
          <input v-model="form.desc" class="form-input" placeholder="商家名称 + 消费内容">
        </div>
        <div class="form-group">
          <label class="form-label">总价 *</label>
          <input v-model="form.total" type="number" inputmode="decimal" class="form-input tnum" placeholder="必填">
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label class="form-label">币种</label>
          <input class="form-input plain" :value="`${cur.currency} ${cur.name}`" readonly>
        </div>
      </div>

      <!-- 明细（展示态卡片 + 底部抽屉编辑） -->
      <div class="card fade-up d2">
        <div class="card-title">📋 识别明细（{{ editableDetails.length }}项）</div>

        <div v-for="(d, i) in editableDetails" :key="i" class="mi-row">
          <div class="mi-main">
            <div class="mi-name">{{ d.name || '未填写名称' }}</div>
            <div v-if="subText(d) || d.modified" class="mi-sub">
              <span v-if="subText(d)">{{ subText(d) }}</span>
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

      <div class="upload-actions fade-up d2">
        <button class="btn btn-outline" :disabled="reRecognizing" @click="reRecognize">
          {{ reRecognizing ? '识别中…' : '重新识别' }}
        </button>
        <button class="btn btn-primary" :disabled="submitting" @click="confirmReceipt">确认并核算</button>
      </div>
    </div>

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
            <input v-model="editRow.quantity" type="number" inputmode="decimal" class="form-input tnum" placeholder="—" @input="syncAmount">
          </div>
          <div class="sfield">
            <label class="slabel">单位</label>
            <input v-model="editRow.unit" class="form-input" placeholder="—">
          </div>
        </div>
        <div class="srow">
          <div class="sfield">
            <label class="slabel">单价（{{ cur.symbol }}）</label>
            <input v-model="editRow.unitPrice" type="number" inputmode="decimal" class="form-input tnum" placeholder="—" @input="syncAmount">
          </div>
          <div class="sfield">
            <label class="slabel">小计（{{ cur.symbol }}）</label>
            <input v-model="editRow.amount" type="number" inputmode="decimal" class="form-input tnum" placeholder="自动计算，可修改">
          </div>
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
            <img :src="u" :alt="`分段${i + 1}`">
            <span class="sv-idx">第{{ i + 1 }}段</span>
          </div>
        </div>
      </div>
    </van-popup>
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

/* 明细行卡片（展示态） */
.mi-row { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--border-light); }
.mi-row:last-of-type { border-bottom: none; }
.mi-main { flex: 1; min-width: 0; }
.mi-name { font-size: 13px; font-weight: 500; color: var(--text-primary); word-break: break-all; }
.mi-sub { font-size: 11px; color: var(--text-tertiary); margin-top: 3px; display: flex; align-items: center; gap: 6px; }
.mi-modified { font-size: 10px; color: var(--primary); background: var(--primary-light, #eef4ff); border-radius: 4px; padding: 1px 5px; }
.mi-right { text-align: right; flex-shrink: 0; }
.mi-amount { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.mi-edit { border: none; background: none; color: var(--primary); font-size: 12px; padding: 4px 0 0; cursor: pointer; }
.mi-add {
  width: 100%; border: 1.5px dashed var(--border-light); border-radius: 10px;
  background: none; color: var(--text-tertiary); font-size: 13px;
  padding: 10px; margin-top: 10px; cursor: pointer;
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
.sv-idx { position: absolute; left: 6px; bottom: 6px; background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 10px; border-radius: 4px; padding: 1px 6px; }
</style>
