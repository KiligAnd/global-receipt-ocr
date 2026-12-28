<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import RegionPicker from '@/components/common/RegionPicker.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import { fmtRmb } from '@/utils/format'
import { api, resolveImageUrl } from '@/services/api'
import {
  isDuplicateInvoiceError,
  isRequestIdConflict,
  receiptDraftToSavePayload,
} from '@/services/contract'
import { useReceiptStore } from '@/stores/receipt'
import { useTripStore } from '@/stores/trip'
import { useConsumptionTypeStore } from '@/stores/consumptionType'

const route = useRoute()
const router = useRouter()
const receiptStore = useReceiptStore()
const tripStore = useTripStore()
const typeStore = useConsumptionTypeStore()

// 票据详情统一走这个页面：
// 从票据库点卡片带 id 进入时以该票为准；批量录入队列没有 id 时用队列当前票
const id = computed(() => String(route.query.id || receiptStore.confirmId || ''))
const isDraft = computed(() => !route.query.id && !receiptStore.confirmId && !!receiptStore.draft)
const receipt = ref(null)

const ocr = computed(() => receipt.value || {})
// 国家字典里没有该代码时退回空对象，避免页面因 undefined 报错
const countryInfo = computed(() => COUNTRIES[receipt.value?.country] || null)
// 币种只读展示：新接口里币种与国家相互独立（菲律宾可以开美元票），不允许按国家推导覆盖
const currencyCode = computed(() => receipt.value?.currency || countryInfo.value?.currency || '')
// 已确认且未入清单的票据允许再修改；已使用/已入清单的只能看
const editing = ref(false)
const canEdit = computed(() => receipt.value?.status === 'confirmed' && !receipt.value?.listId)
// 已生成或结果未知的个人账单会锁定关键字段；UNKNOWN（结果待核对）不允许删除
const walletLocked = computed(() => ['SUCCESS', 'UNKNOWN'].includes(receipt.value?.walletStatus))
const walletState = computed(() => {
  const status = receipt.value?.walletStatus
  if (status === 'SUCCESS') {
    return { text: `个人账单已生成${receipt.value.walletBillId ? `，账单ID ${receipt.value.walletBillId}` : ''}`, cls: 'ok' }
  }
  if (status === 'UNKNOWN') return { text: '个人账单结果待核对，请先核对 BIP', cls: 'warn' }
  if (status === 'FAILED') return { text: '个人账单生成失败，可重试', cls: 'fail' }
  return null
})
// 库内数据展示态（待确认之外、且没点修改）
const storedView = computed(() => !!receipt.value && receipt.value.status !== 'pending' && !editing.value)
// 只读：不能编辑与提交
const readonly = computed(() => !!receipt.value && receipt.value.status !== 'pending' && !editing.value)
const pageTitle = computed(() => (readonly.value ? '票据详情' : editing.value ? '修改票据' : '确认识别结果'))

const sourceSegUrls = computed(() => {
  const r = receipt.value
  if (Array.isArray(r?.imageUrls) && r.imageUrls.length) return r.imageUrls.filter(Boolean)
  return r?.imageUrl ? [r.imageUrl] : []
})
const segFallback = ref({})
// 已保存票据优先走新原图接口，失败时回退详情接口里的旧图片地址
const segUrls = computed(() => sourceSegUrls.value.map((url, index) => {
  const r = receipt.value
  if (r?.id && !r.draft && /^\/api\/files\//.test(url)) return api.receiptImageUrl(r.id, index + 1)
  return resolveImageUrl(url)
}))
const segSrc = (index) => segFallback.value[index] || segUrls.value[index] || ''
function onSegError(index) {
  const fallback = sourceSegUrls.value[index]
  if (fallback && fallback !== segUrls.value[index]) {
    segFallback.value = { ...segFallback.value, [index]: resolveImageUrl(fallback) }
  }
}
const firstUrl = computed(() => segFallback.value[0] || segUrls.value[0] || null)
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
  // 报销类型：TRAVEL=差旅费，PRIVATE=材料费；消费类型映射不出时由业务员手选
  bizType: '',
  // 报销辅助信息：系统还没对接人事与项目库，由业务员按票手工填写
  participants: '',
  projectNo: '',
})
const submitting = ref(false)
const showTypePicker = ref(false)
const showCountryPicker = ref(false)
const startCity = ref(null)
const destCity = ref(null)
const showCityPicker = ref(false)
const cityPickerTarget = ref('start')

onMounted(async () => {
  // 先加载消费类型字典，保证新识别结果的 BIP 编码能映射成名称
  await typeStore.fetchTypes()
  if (isDraft.value) {
    receipt.value = receiptStore.draft
    applyDraft()
    return
  }
  if (!id.value) return router.replace('/receipt/new')
  if (!receiptStore.receipts.some((r) => r.id === id.value)) {
    await receiptStore.fetchReceipts()
  }
  await loadReceipt(id.value)
  if (!receipt.value) return router.replace('/receipt/new')
  applyDraft()
  // 只读票据需要显示所属行程名称，待确认流程不额外拉接口
  if (readonly.value) tripStore.fetchTrips()
})

// ===== 汇率：服务端取，业务员只读 =====
// 汇率日期由接口返回，周末/节假日会早于票据日期
const rateInfo = ref(null)
const rateLoading = ref(false)
const rateError = ref('')
const manualRate = ref('')
const manualRateDate = ref('')
let rateTimer = null
let rateSeq = 0

// 自动汇率查询失败才允许手填；自动取到时仍由服务端查询并锁定
const rateMissing = computed(() =>
  currencyCode.value !== 'CNY' && !storedView.value && !rateLoading.value && !rateInfo.value && !!rateError.value
)

const manualRateData = computed(() => {
  if (!rateMissing.value) return null
  const rate = Number(manualRate.value)
  if (!Number.isFinite(rate) || rate <= 0 || !manualRateDate.value) return null
  return { rate, rateDate: manualRateDate.value, source: 'MANUAL', warning: null }
})

// 库内展示态直接用确认时存下的汇率，不再请求
const rateData = computed(() => {
  if (storedView.value) {
    const r = receipt.value
    if (!r || r.rate == null) return null
    return { rate: r.rate, rateDate: r.rateDate, source: r.rateSource, warning: null }
  }
  return rateInfo.value || manualRateData.value
})

const rateDisplay = computed(() => {
  if (!currencyCode.value) return '—'
  if (currencyCode.value === 'CNY') return '1'
  if (rateLoading.value && !rateData.value) return '获取中…'
  const data = rateData.value
  return data ? String(data.rate) : '—'
})

const rateDateDisplay = computed(() => {
  if (!currencyCode.value) return '—'
  if (currencyCode.value === 'CNY') return form.date || '—'
  return rateData.value?.rateDate || '—'
})

// 人民币总价：外币按汇率换算，人民币就是票面金额
const rateRmbDisplay = computed(() => {
  if (storedView.value) {
    const r = receipt.value
    return r?.amountCny != null ? fmtRmb(r.amountCny) : '—'
  }
  const rate = currencyCode.value === 'CNY' ? 1 : rateData.value?.rate
  const total = Number(form.total)
  if (!rate || !Number.isFinite(total) || total <= 0) return '—'
  return fmtRmb(Math.round(total * rate * 100) / 100)
})

// 汇率日期与票据日期不同要说明取的是哪一天；接口回退本地台账时把 warning 显示出来
const rateHint = computed(() => {
  if (currencyCode.value === 'CNY') return ''
  const data = rateData.value
  if (!data) return rateMissing.value ? '未查到自动汇率，请手工填写汇率和汇率日期' : rateError.value
  if (data.rateDate && form.date && data.rateDate !== form.date) {
    return `票据日期 ${form.date}，采用 ${data.rateDate} 的汇率`
  }
  return data.warning || ''
})

async function loadRate() {
  if (readonly.value) return
  const currency = currencyCode.value
  const date = form.date
  if (!currency || !date) return
  if (currency === 'CNY') {
    rateInfo.value = { rate: 1, rateDate: date, source: 'LOCAL', warning: null }
    return
  }
  const seq = ++rateSeq
  rateLoading.value = true
  rateError.value = ''
  try {
    const data = await api.exchangeRate(currency, date)
    if (seq !== rateSeq) return
    rateInfo.value = data
  } catch (e) {
    if (seq !== rateSeq) return
    rateInfo.value = null
    rateError.value = e.message || '汇率获取失败，请稍后重试'
  } finally {
    if (seq === rateSeq) rateLoading.value = false
  }
}

watch(rateMissing, (missing) => {
  if (!missing) return
  if (!manualRateDate.value) manualRateDate.value = form.date || ''
})

// 票据日期或币种变化后重新取汇率；防抖避免选日期时连续请求
watch([() => form.date, currencyCode], () => {
  if (readonly.value || !receipt.value) return
  rateInfo.value = null
  if (rateMissing.value) manualRateDate.value = form.date || ''
  clearTimeout(rateTimer)
  rateTimer = setTimeout(loadRate, 300)
})

// ===== 已确认票据的修改 =====
// 点“修改”后回到可编辑态；取消则还原成库内值
function startEdit() {
  if (!canEdit.value) return
  editing.value = true
  // 先用库里存的汇率顶上，改票据日期或币种后再重新取
  rateInfo.value = receipt.value?.rate != null
    ? { rate: receipt.value.rate, rateDate: receipt.value.rateDate, source: receipt.value.rateSource, warning: null }
    : null
  rateError.value = ''
  // 老票据没有存汇率时补取一次，否则外币无法保存
  if (!rateInfo.value && currencyCode.value !== 'CNY') loadRate()
}

function cancelEdit() {
  applyDraft()
  editing.value = false
  rateInfo.value = null
  rateError.value = ''
  manualRate.value = ''
  manualRateDate.value = ''
}

async function retryWallet() {
  if (!receipt.value || retryWallet.busy) return
  retryWallet.busy = true
  try {
    const updated = await api.retryWallet(receipt.value.id)
    receipt.value = updated
    receiptStore.applyReceipt(updated)
    applyDraft()
    showToast(updated.walletStatus === 'SUCCESS' ? '个人账单已生成' : '个人账单重试已提交')
  } catch (e) {
    showToast(e.message || '个人账单重试失败')
  } finally {
    retryWallet.busy = false
  }
}

// ===== 只读票据的行程与删除操作（原票据弹层能力，迁到这里）=====
const showTripSheet = ref(false)
const assigning = ref(false)
const deleting = ref(false)
const retrying = ref(false)

const assignableTrips = computed(() => tripStore.trips.filter((t) => t.status === 'active'))
const tripName = computed(() => tripStore.trips.find((t) => t.id === receipt.value?.tripId)?.title || '')
const tripActions = computed(() => {
  const r = receipt.value
  if (!r) return []
  const acts = []
  if (r.tripId) acts.push({ name: '移出当前行程', tripId: 'REMOVE', color: '#e8463a' })
  for (const t of assignableTrips.value) {
    if (t.id === r.tripId) continue
    acts.push({ name: t.title, subname: `${t.num} · ${t.count}张`, tripId: t.id })
  }
  acts.push({ name: '➕ 新建行程', tripId: 'NEW' })
  return acts
})

function openTripSheet() {
  const s = receipt.value?.status
  if (s !== 'confirmed' && s !== 'used') return showToast('票据确认核算后才可归集行程')
  showTripSheet.value = true
}

async function onTripSelect(action) {
  showTripSheet.value = false
  if (!action?.tripId || assigning.value || !receipt.value) return
  if (action.tripId === 'NEW') {
    router.push(`/trip/new?receiptId=${receipt.value.id}`)
    return
  }
  assigning.value = true
  try {
    if (action.tripId === 'REMOVE') {
      await api.removeTripReceipt(receipt.value.tripId, receipt.value.id)
      receipt.value.tripId = null
      showToast('已移出行程')
    } else {
      const res = await api.addTripReceipts(action.tripId, [receipt.value.id])
      receipt.value.tripId = action.tripId
      showToast(res.movedFrom?.length ? `已归集（从${res.movedFrom.length}个行程移入）` : '已归集')
    }
    tripStore.fetchTrips(true)
  } catch (e) {
    showToast(e.message || '操作失败')
  } finally {
    assigning.value = false
  }
}

async function deleteReceipt() {
  if (!receipt.value || deleting.value) return
  if (receipt.value.walletStatus === 'UNKNOWN') {
    showToast('个人账单结果待核对，请先核对 BIP')
    return
  }
  try {
    await showConfirmDialog({
      title: '删除票据？',
      message: `将删除 ${receipt.value.num}（${receipt.value.desc || '未命名'}），删除后不可恢复。`,
      confirmButtonText: '删除',
      confirmButtonColor: '#F53F3F',
      cancelButtonText: '取消',
    })
  } catch { return }
  deleting.value = true
  try {
    await api.deleteReceipt(receipt.value.id)
    receiptStore.removeReceipt(receipt.value.id)
    showToast('已删除')
    router.replace('/receipts')
  } catch (e) {
    showToast(e.message || '删除失败')
  } finally {
    deleting.value = false
  }
}

// 识别失败的票据：重新提交识别（成功后仍是只读，等识别结果回来）
async function retryRecognize() {
  if (!receipt.value || retrying.value) return
  retrying.value = true
  try {
    const updated = await api.retryReceipt(receipt.value.id)
    receipt.value = updated
    receiptStore.applyReceipt(updated)
    applyDraft()
    showToast('已重新提交识别')
  } catch (e) {
    showToast(e.message || '重试失败')
  } finally {
    retrying.value = false
  }
}

async function loadReceipt(rid) {
  const local = receiptStore.receipts.find((r) => r.id === rid)
  try {
    const fetched = await api.getReceipt(rid)
    receipt.value = fetched
    receiptStore.applyReceipt(fetched)
  } catch {
    receipt.value = local || null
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
// 状态条只描述“校验结论”，不评价清晰度：
// 清晰度由右上角徽标按 confidence_level 展示，两边用词分开才不会出现“识别一般”配“识别清晰”
const REVIEW_BAR = {
  PASS: { cls: 'pass', text: '✓ 关键字段齐全，金额勾稽一致，可直接确认' },
  WARNING: { cls: 'warn', text: '⚠ 存在需要核对的字段或差额，请逐项确认后提交' },
  MANUAL_REVIEW: { cls: 'danger', text: '✋ 关键字段缺失或金额不平，请核对票面并修正后提交' },
}
const cityMissingText = computed(() => {
  if (!receipt.value) return ''
  const missing = []
  if (!hasCity(startCity.value)) missing.push('出发城市')
  if (!hasCity(destCity.value)) missing.push('到达城市')
  if (!missing.length) return ''
  return `${readonly.value ? '缺少' : '请补充'}${missing.join('和')}`
})
const reviewBar = computed(() => {
  const base = REVIEW_BAR[reviewStatus.value] || null
  if (!cityMissingText.value) return base
  if (reviewStatus.value === 'MANUAL_REVIEW' && base) {
    return { cls: 'danger', text: `${base.text}；${cityMissingText.value}` }
  }
  return { cls: 'warn', text: `⚠ ${cityMissingText.value}` }
})

const warnings = computed(() => (Array.isArray(ocr.value.warnings) ? ocr.value.warnings : []))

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
const cityPickerTitle = computed(() => (
  cityPickerTarget.value === 'start' ? '选择出发城市' : '选择到达城市'
))
const cityPickerValue = computed(() => (
  cityPickerTarget.value === 'start' ? startCity.value : destCity.value
))
const startCityLabel = computed(() => cityLabel(startCity.value, '请选择出发城市'))
const destCityLabel = computed(() => cityLabel(destCity.value, '请选择到达城市'))

function cityFromReceipt(record, kind) {
  if (!record) return null
  const prefix = kind === 'start' ? 'startCity' : 'destCity'
  const snakePrefix = kind === 'start' ? 'start_city' : 'dest_city'
  const id = record[`${prefix}Id`] ?? record[`${snakePrefix}_id`]
  const code = record[`${prefix}Code`] ?? record[`${snakePrefix}_code`]
  const name = record[`${prefix}Name`] ?? record[`${snakePrefix}_name`]
  if (!id && !code && !name) return null
  return {
    id: id != null ? String(id) : '',
    code: code != null ? String(code) : '',
    name: name != null ? String(name) : '',
  }
}

function cityLabel(city, placeholder) {
  if (city?.name || city?.code || city?.id) {
    return city.name || city.code || city.id
  }
  return readonly.value ? '—' : placeholder
}

function hasCity(city) {
  return Boolean(city && (city.id || city.code || city.name))
}

function openCityPicker(target) {
  if (readonly.value || walletLocked.value) return
  if (!form.country) return showToast('请先选择出差国家')
  cityPickerTarget.value = target
  showCityPicker.value = true
}

function onCityPicked(city) {
  const picked = city && hasCity(city)
    ? {
      id: city.id ? String(city.id) : '',
      code: city.code ? String(city.code) : '',
      name: city.name ? String(city.name) : '',
    }
    : null
  if (cityPickerTarget.value === 'start') startCity.value = picked
  else destCity.value = picked
}

function onCountryChange(country) {
  const next = country || ''
  if (next === form.country) return
  form.country = next
  startCity.value = null
  destCity.value = null
  showCityPicker.value = false
}

const typeLabel = computed(() => typeStore.labelOf(form.expenseType))
// 输入框里展示“图标 + 名称”，与录入页保持一致
const typeDisplay = computed(() => `${typeStore.iconOf(form.expenseType)} ${typeLabel.value}`)

// 报销类型：消费类型能映射就自动定；「其他」映射不明确，需要业务员手动选择并落库
const OTHER_TYPE_VALUES = ['其他', 'other']
const isOtherType = computed(() => OTHER_TYPE_VALUES.includes(form.expenseType))
const bizType = computed(() => form.bizType)
const bizTypeLabel = computed(() => (form.bizType ? typeStore.bizLabelOf(form.bizType) : '请选择'))
const bizTypeMissing = computed(() => !form.bizType)
const showBizPicker = ref(false)
const bizActions = computed(() => typeStore.bizTypes.map((b) => ({
  name: b.code === form.bizType ? `${b.name} ✓` : b.name,
  code: b.code,
})))

// 换消费类型时同步报销类型：除「其他」外都按映射自动定，「其他」清空让业务员手选
function pickExpenseType(action) {
  form.expenseType = action.key
  form.bizType = OTHER_TYPE_VALUES.includes(action.key) ? '' : typeStore.bizTypeOf(action.key)
  showTypePicker.value = false
}

function pickBiz(action) {
  form.bizType = action.code
  showBizPicker.value = false
}

// 报销辅助信息：差旅费只填主要人员，材料费只填项目或课题号，两者都是必填
const assistLabel = computed(() => (bizType.value === 'PRIVATE' ? '项目或课题号' : '主要人员'))
const assistValue = computed(() => (bizType.value === 'PRIVATE' ? form.projectNo : form.participants))
const assistMissing = computed(() => !String(assistValue.value || '').trim())
const showAssistSheet = ref(false)

// 辅助信息默认收起，点箭头展开；报销类型还没定时先让业务员选类型
function openAssist() {
  if (readonly.value) {
    showAssistSheet.value = true
    return
  }
  if (bizTypeMissing.value) {
    showToast('请先选择报销类型')
    showBizPicker.value = true
    return
  }
  showAssistSheet.value = true
}
// 识别建议是模型类别（material 等），展示时翻译成类别名；当前选择是 BIP 消费类型名
const suggestedType = computed(() => ocr.value.expenseTypeOcr || ocr.value.expenseType || null)
const suggestedTypeLabel = computed(() => (suggestedType.value ? typeStore.labelOf(suggestedType.value) : '—'))
const stagedTypeLabel = computed(() => (ocr.value.expenseTypeSelected ? typeStore.labelOf(ocr.value.expenseTypeSelected) : ''))

// 识别建议与当前选择不一致时提示，避免业务员漏掉模型判断（按模型类别比较，同类下换具体条目不算偏离）
const typeDiffersFromSuggestion = computed(() =>
  !!suggestedType.value && !!form.expenseType && typeStore.categoryOf(form.expenseType) !== suggestedType.value
)
const typeDiffersFromStage = computed(() =>
  !!ocr.value.expenseTypeSelected && !!form.expenseType && form.expenseType !== ocr.value.expenseTypeSelected
)
const expenseTypeSource = computed(() => {
  const recognizedCode = String(ocr.value.expenseTypeCode || '').trim().toUpperCase()
  const currentCode = String(typeStore.codeOf(form.expenseType) || '').trim().toUpperCase()
  return recognizedCode && currentCode === recognizedCode ? 'OCR' : 'MANUAL'
})

// 把“消费类型名称或模型类别”统一成下拉里存在的名称
function pickTypeName(value) {
  if (typeStore.isTypeName(value)) return value
  const byCategory = typeStore.options.find((t) => t.category === value)
  if (byCategory) return byCategory.value
  return typeStore.options[0]?.value || '其他'
}

// ===== 明细人工编辑（展示态列表 + 底部抽屉编辑） =====
// 明细按后端口径保留三列：netAmount(不含税) / taxAmount(税额) / amount(价税合计)
const editableDetails = ref([])

const showEditSheet = ref(false)
const editIndex = ref(-1)
const editRow = reactive({ name: '', quantity: '', unit: '', unitPrice: '', netAmount: '', taxAmount: '', amount: '' })
let editSnapshot = ''

const editRmbDisplay = computed(() => {
  const amount = Number(editRow.amount)
  const rate = currencyCode.value === 'CNY' ? 1 : rateData.value?.rate
  if (!editRow.amount || !rate || !Number.isFinite(amount) || amount <= 0) return '—'
  return fmtRmb(Math.round(amount * rate * 100) / 100)
})

function openEdit(i) {
  if (readonly.value) return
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
  if (readonly.value) return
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

// 提交前规整：空串转null、数值转Number
// 注意：modified 不能剥掉，要跟着明细一起入库，否则重新打开票据后“已修改”标识会丢失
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
      modified: d.modified === true,
    }
  })
}

// ===== 金额汇总：明细合计 vs 票面总额 =====
const round2 = (n) => Math.round(Number(n) * 100) / 100
const sumOf = (key) => editableDetails.value.reduce((sum, d) => {
  const v = Number(d[key])
  return Number.isFinite(v) ? sum + v : sum
}, 0)

// 金额口径：gross=明细金额已含税；net=明细金额未税，税只写在票级
// 老票据没有这个字段（null），判定时退回接口给的差额
const amountLayer = computed(() => receipt.value?.amountLayer || null)

// 票级税额：net 口径下它就是明细之外单独列出的那部分税
const receiptTax = computed(() => {
  const tax = Number(form.taxAmount)
  return Number.isFinite(tax) ? tax : 0
})

const detailsGross = computed(() => round2(sumOf('amount')))
// 与票面总额比较的明细合计：未税口径先把票级税额加回来，否则会误报“相差税额”
const detailsWithTax = computed(() => {
  if (amountLayer.value === 'net') return round2(detailsGross.value + receiptTax.value)
  return detailsGross.value
})

// 实时差额：人工改过总价或明细后依然准确
const grossDiff = computed(() => {
  if (form.total === '' || form.total == null) return null
  const total = Number(form.total)
  if (!Number.isFinite(total)) return null
  return round2(total - detailsWithTax.value)
})

// 识别时接口按各自口径算好的差额：没有口径字段的老票据用它判断
const apiAmountGap = computed(() => {
  const gap = receipt.value?.amountGap
  if (gap == null || !Number.isFinite(Number(gap))) return null
  return Number(gap)
})

// 是否提示漏明细：新票据按实时差额；老票据优先信任接口差额
const grossDiffVisible = computed(() => {
  if (amountLayer.value) return grossDiff.value != null && Math.abs(grossDiff.value) > 0.01
  if (apiAmountGap.value != null) return Math.abs(apiAmountGap.value) > 0.01
  if (grossDiff.value == null) return false
  // 兜底：差额刚好等于票级税额，说明税单独列示，不是漏明细
  const diff = Math.abs(grossDiff.value)
  if (receiptTax.value > 0 && Math.abs(diff - receiptTax.value) <= 0.01) return false
  return diff > 0.01
})

// 提示里展示的差额：与上面的判定口径保持一致
const shownGap = computed(() => {
  if (!amountLayer.value && apiAmountGap.value != null) return apiAmountGap.value
  return grossDiff.value
})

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

// 明细标题上的口径标注：让业务员知道明细金额是含税还是未税
const detailLayerLabel = computed(() => {
  if (amountLayer.value === 'net') return ' · 未税金额'
  if (amountLayer.value === 'gross') return ' · 含税金额'
  return ''
})

// 漏明细提示文案：未税口径把换算过程写出来，避免业务员看不懂差额从哪来
const diffNote = computed(() => {
  if (amountLayer.value === 'net') {
    return `明细未税金额 ${fmtAmt(detailsGross.value)} + 票级税额 ${fmtAmt(receiptTax.value)} = ${fmtAmt(detailsWithTax.value)}，与票面总额相差 ${shownGap.value}，请核对是否有遗漏明细`
  }
  return `明细价税合计与票面总额相差 ${shownGap.value}，请核对是否有遗漏明细`
})

// 票据切换/刷新（批量推进下一张或重新识别后）：表单与明细重置为该张识别结果
function applyDraft() {
  const r = ocr.value
  segFallback.value = {}
  form.date = r.date || ''
  form.desc = r.desc || ''
  form.total = r.total ?? ''
  form.taxAmount = r.taxAmount ?? ''
  form.purpose = r.purpose || ''
  form.remark = r.remark || ''
  form.participants = r.participants || ''
  form.projectNo = r.projectNo || ''
  form.country = r.country || ''
  startCity.value = cityFromReceipt(r, 'start')
  destCity.value = cityFromReceipt(r, 'dest')
  // 消费类型：优先库里已落的中文名，其次识别建议，最后暂存值
  // 老数据存的是类别（material），转成该类别下第一个可选名称，保证下拉能匹配到选项
  const exactName = typeStore.nameOfCode(r.expenseTypeCode) || r.expenseTypeName || ''
  const candidate = exactName || r.expenseType || r.expenseTypeOcr || r.expenseTypeSelected
  form.expenseType = pickTypeName(candidate)
  // 报销类型放在消费类型之后算：库里已存的优先；老数据按消费类型映射；
  // “其他”且没存过就留空，等业务员手动选择
  form.bizType = r.bizType || (OTHER_TYPE_VALUES.includes(form.expenseType) ? '' : typeStore.bizTypeOf(form.expenseType))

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
      // 已修改标识跟随明细一起入库，重新打开时继续展示
      modified: d.modified === true,
    }
  })
}

async function checkConsumptionType() {
  const code = typeStore.codeOf(form.expenseType)
  if (!code || !form.bizType) return true
  try {
    const result = await api.checkConsumptionType(form.bizType, code)
    if (result && result.valid === false) {
      showToast(result.message || '当前消费类型不适用于所选报销类型')
      return false
    }
  } catch (e) {
    console.warn('[consumption-type-check] 校验接口不可用，继续保存', e?.message || e)
  }
  return true
}

async function handleRequestIdConflict() {
  try {
    await showConfirmDialog({
      title: '上次保存已处理',
      message: '该保存请求可能已写入票据库。请先到票据库刷新核对；如已入库请在票据库修改，不要重复保存。',
      confirmButtonText: '去票据库核对',
      cancelButtonText: '留在本页',
    })
    router.replace('/receipts')
  } catch {
    /* 留在本页，不自动换请求号重试 */
  }
}

async function saveDraftReceipt(payload, requestId) {
  try {
    return await api.saveRecognizedReceipt(payload, { requestId })
  } catch (e) {
    if (isRequestIdConflict(e)) {
      await handleRequestIdConflict()
      return null
    }
    if (!isDuplicateInvoiceError(e)) throw e
  }
  try {
    await showConfirmDialog({
      title: '发票号码已存在',
      message: '当前账号下已有相同发票号码的票据，是否仍要保存？',
      confirmButtonText: '继续保存',
      cancelButtonText: '取消',
    })
  } catch {
    return null
  }
  try {
    return await api.saveRecognizedReceipt({ ...payload, confirm_duplicate: true }, { requestId })
  } catch (e) {
    if (isRequestIdConflict(e)) {
      await handleRequestIdConflict()
      return null
    }
    throw e
  }
}

// 确认核算：草稿走保存识别票据接口，已有票据走原确认流程
async function confirmReceipt() {
  if (readonly.value) return showToast('已入库票据不可修改')
  const total = parseFloat(form.total)
  if (!form.desc.trim()) return showToast('请填写消费明细')
  if (!Number.isFinite(total) || total <= 0) return showToast('请填写正确的总价')
  if (!form.date) return showToast('请选择日期')
  if (!form.country) return showToast('请选择出差国家')
  if (!hasCity(startCity.value)) return showToast('出发城市不能为空')
  if (!hasCity(destCity.value)) return showToast('到达城市不能为空')
  // 消费类型必填：字典异常导致空值时拦截，让业务员先选类型
  if (!form.expenseType) {
    showToast('请选择消费类型')
    showTypePicker.value = true
    return
  }
  // 报销类型必填：消费类型为“其他”时必须由业务员手动选择
  if (bizTypeMissing.value) {
    showToast('请选择报销类型')
    showBizPicker.value = true
    return
  }
  // 辅助信息必填：差旅费必须有主要人员，材料费必须有项目或课题号
  if (assistMissing.value) {
    showToast(`请填写${assistLabel.value}`)
    showAssistSheet.value = true
    return
  }
  if (currencyCode.value !== 'CNY' && !rateData.value) {
    if (rateMissing.value) {
      const rate = Number(manualRate.value)
      if (!Number.isFinite(rate) || rate <= 0) {
        showToast('未查到自动汇率，请手工填写汇率')
        return
      }
      if (!manualRateDate.value) {
        manualRateDate.value = form.date
        showToast('请选择汇率日期')
        return
      }
    } else {
      showToast(rateError.value || '汇率获取中，请稍候重试')
      if (!rateLoading.value) loadRate()
      return
    }
  }
  if (!await checkConsumptionType()) return
  if (submitting.value) return
  submitting.value = true
  try {
    if (isDraft.value) {
      const payload = receiptDraftToSavePayload({
        country: form.country,
        currency: currencyCode.value,
        expenseType: form.expenseType,
        expenseTypeCategory: typeStore.categoryOf(form.expenseType),
        expenseTypeCode: typeStore.codeOf(form.expenseType),
        date: form.date,
        merchantName: ocr.value.merchantName,
        invoiceNo: ocr.value.invoiceNo,
        total,
        taxAmount: form.taxAmount === '' ? null : Number(form.taxAmount),
        quantity: ocr.value.quantity,
        desc: form.desc.trim(),
        details: cleanDetails(),
        confidenceLevel: level.value,
        confidenceScore: score.value,
        confidenceFields: ocr.value.confidenceFields,
        reviewStatus: reviewStatus.value,
        documentType: ocr.value.documentType,
        countryConfidence: ocr.value.countryConfidence,
        expenseTypeConfidence: ocr.value.expenseTypeConfidence,
        expenseTypeSource: expenseTypeSource.value,
        warnings: warnings.value,
        sourceImageToken: receipt.value.sourceImageToken,
        // 附件上传后的 OSS 文件标识，保存时回传给后端写 OCR_RECEIPT_IMAGE
        fileKey: receipt.value.fileKey || ocr.value.fileKey || receipt.value.images?.[0]?.fileKey,
        // 影像内容哈希，和 fileKey 是两个值，后端图片行 SHA256 列需要它
        imageSha256: receipt.value.imageSha256 || ocr.value.imageSha256 || receipt.value.images?.[0]?.sha256,
        attachmentAss: receipt.value.attachmentAss || 'ocr',
        splitId: receipt.value.splitId,
        page: receipt.value.page,
        exchangeRate: manualRateData.value?.rate ?? null,
        exchangeRateDate: manualRateData.value?.rateDate ?? null,
        startCityId: startCity.value?.id || null,
        startCityCode: startCity.value?.code || null,
        startCityName: startCity.value?.name || null,
        destCityId: destCity.value?.id || null,
        destCityCode: destCity.value?.code || null,
        destCityName: destCity.value?.name || null,
        bizType: form.bizType,
        projectNo: bizType.value === 'PRIVATE' ? form.projectNo.trim() : null,
        participants: bizType.value === 'TRAVEL' ? form.participants.trim() : null,
        autoConfirm: true,
      })
      // 幂等键由 store 统一管理：同一次识别结果重试复用同一个，刷新后也不会变
      const requestId = receiptStore.ensureDraftRequestId()
      const saved = await saveDraftReceipt(payload, requestId)
      if (!saved) return
      const savedId = saved.receiptId || saved.receipt_id
      if (!savedId) throw new Error('保存成功但未返回票据编号')
      const confirmed = await api.getReceipt(savedId).catch(() => ({
        ...receipt.value,
        id: savedId,
        draft: false,
        status: String(saved.receiptStatus || '').toUpperCase() === 'PENDING' ? 'pending' : 'confirmed',
      }))
      const savedSplitId = receipt.value.splitId
      receiptStore.applyReceipt(confirmed)
      if (confirmed.walletStatus === 'FAILED') showToast('个人账单生成失败，可重试')
      else if (confirmed.walletStatus === 'UNKNOWN') showToast('个人账单结果待核对')
      else if (confirmed.walletStatus === 'SUCCESS') showToast('个人账单已生成')
      const nextDraft = receiptStore.advanceDraft()
      if (nextDraft) {
        if (savedSplitId && nextDraft.splitId !== savedSplitId) {
          api.deletePdfSplit(savedSplitId).catch(() => {})
        }
        receipt.value = nextDraft
        rateError.value = ''
        applyDraft()
        showToast(`已保存 ${confirmed.num || '当前票据'}，还剩${receiptStore.draftQueue.length + 1}张待确认`)
        return
      }
      if (savedSplitId) api.deletePdfSplit(savedSplitId).catch(() => {})
      receiptStore.clearDraft()
      showToast(`核算成功！票据编号 ${confirmed.num || ''}`)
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
      expenseTypeCode: typeStore.codeOf(form.expenseType) || typeStore.categoryOf(form.expenseType),
      // 报销类型：差旅费/材料费，服务端按它决定入哪类清单
      bizType: form.bizType,
      purpose: form.purpose.trim(),
      remark: form.remark.trim(),
      // 只提交当前报销类型对应的那一项，避免切换类型后残留旧值
      participants: bizType.value === 'TRAVEL' ? form.participants.trim() : '',
      projectNo: bizType.value === 'PRIVATE' ? form.projectNo.trim() : '',
      confidenceScore: score.value,
      merchantName: ocr.value.merchantName ?? null,
      // 已有票据编辑时也带上附件标识，避免新增/替换图片时丢失
      fileKey: receipt.value.fileKey || receipt.value.images?.[0]?.fileKey || null,
      imageSha256: receipt.value.imageSha256 || receipt.value.images?.[0]?.sha256 || null,
      attachmentAss: receipt.value.attachmentAss || 'ocr',
      details: cleanDetails(),
      // PUT /update 只允许给未锁定汇率的票据补填；已锁定由后端返回 RATE_LOCKED
      exchangeRate: rateMissing.value ? Number(manualRate.value) : null,
      exchangeRateDate: rateMissing.value ? manualRateDate.value : null,
      startCityId: startCity.value?.id || null,
      startCityCode: startCity.value?.code || null,
      startCityName: startCity.value?.name || null,
      destCityId: destCity.value?.id || null,
      destCityCode: destCity.value?.code || null,
      destCityName: destCity.value?.name || null,
      confidenceLevel: level.value,
      reviewStatus: ocr.value.reviewStatus ?? null,
      warnings: warnings.value,
    })
    receiptStore.applyReceipt(confirmed)
    if (!editing.value && confirmed.walletStatus === 'FAILED') showToast('个人账单生成失败，可重试')
    else if (!editing.value && confirmed.walletStatus === 'UNKNOWN') showToast('个人账单结果待核对')
    else if (!editing.value && confirmed.walletStatus === 'SUCCESS') showToast('个人账单已生成')
    // 已确认票据的修改：保存后留在本页，回到只读展示
    if (editing.value) {
      receipt.value = confirmed
      applyDraft()
      editing.value = false
      rateInfo.value = null
      rateError.value = ''
      showToast('修改已保存')
      return
    }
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
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>{{ pageTitle }}</h1>
    </div>

    <div class="page-body">
      <div class="card fade-up" style="display:flex;align-items:center;gap:10px">
        <div
          style="position:relative;width:60px;height:60px;background:#f0f2f5;border-radius:var(--radius-sm);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:28px;flex-shrink:0"
          :style="segUrls.length > 1 ? 'cursor:pointer' : ''"
          @click="segUrls.length > 1 && (showSegViewer = true)"
        >
          <img
            v-if="firstUrl"
            :src="firstUrl"
            style="width:100%;height:100%;object-fit:cover"
            alt=""
            @error="onSegError(0)"
          >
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
            <template v-if="editing">修改中 · 保存后按新金额重新核算</template>
            <template v-else-if="readonly">已入库 · 只读查看</template>
            <template v-else>
              请核对并修改后确认
              <template v-if="receiptStore.batchQueue.length">· 批量录入还剩{{ receiptStore.batchQueue.length }}张</template>
            </template>
          </div>
        </div>
        <span style="margin-left:auto;display:flex;align-items:center;gap:6px">
          <StatusBadge v-if="readonly || editing" :status="receipt.status" />
          <span class="badge" :class="confBadge.cls">{{ confBadge.text }}</span>
        </span>
      </div>

      <!-- 已入库且已归集行程时，仅补充所属行程；人民币统一看顶部“人民币总价” -->
      <div v-if="readonly && tripName" class="card fade-up">
        <div class="detail-item">
          <span class="di-label">所属行程</span><span class="di-value" style="color:var(--primary)">{{ tripName }}</span>
        </div>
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
        <!-- 第一排：出差国家 + 币种 -->
        <div class="srow">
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
              @click="!readonly && (showCountryPicker = true)"
            >
          </div>
          <div class="form-group">
            <label class="form-label">币种（不可编辑）</label>
            <input class="form-input plain" :value="currencyCode || '—'" readonly>
          </div>
        </div>

        <div class="srow">
          <div class="form-group">
            <label class="form-label">出发城市 <span class="req-star">*</span></label>
            <input
              class="form-input picker-input"
              readonly
              :value="startCityLabel"
              @click="openCityPicker('start')"
            >
          </div>
          <div class="form-group">
            <label class="form-label">到达城市 <span class="req-star">*</span></label>
            <input
              class="form-input picker-input"
              readonly
              :value="destCityLabel"
              @click="openCityPicker('dest')"
            >
          </div>
        </div>

        <!-- 第二排：消费类型 + 报销类型 -->
        <div class="srow">
          <div class="form-group">
            <label class="form-label">
              消费类型 <span class="req-star">*</span>
              <span v-if="ocr.expenseTypeConfidence" class="conf-tag" :class="`conf-${ocr.expenseTypeConfidence}`">
                建议置信 {{ ocr.expenseTypeConfidence }}
              </span>
            </label>
            <input class="form-input picker-input" readonly :value="typeDisplay" @click="!readonly && !walletLocked && (showTypePicker = true)">
            <div v-if="stagedTypeLabel && typeDiffersFromStage" class="type-diff">
              暂存时选择「{{ stagedTypeLabel }}」，识别为「{{ suggestedTypeLabel }}」，已按识别结果填写
            </div>
            <div v-else-if="typeDiffersFromSuggestion" class="type-diff">
              识别建议「{{ suggestedTypeLabel }}」，已改为「{{ typeLabel }}」，请确认无误
            </div>
          </div>
          <!-- 报销类型：除“其他”外都由消费类型自动定；为“其他”时需要业务员手动选择 -->
          <div class="form-group">
            <label class="form-label">
              报销类型 <span class="req-star">*</span>
              <span v-if="isOtherType && !readonly" class="conf-tag conf-mid">请手动选择</span>
            </label>
            <input
              class="form-input picker-input"
              readonly
              :value="bizTypeLabel"
              @click="!readonly && isOtherType && (showBizPicker = true)"
            >
            <div v-if="isOtherType && bizTypeMissing && !readonly" class="type-diff">
              消费类型为其他，确认前必须先选择差旅费或材料费
            </div>
          </div>
        </div>

        <!-- 第三排：汇率 + 汇率日期（自动查不到时允许手工补录） -->
        <div class="srow">
          <div class="form-group">
            <label class="form-label">汇率 <span class="req-star">*</span></label>
            <input
              v-if="rateMissing"
              v-model="manualRate"
              class="form-input tnum"
              type="number"
              min="0"
              step="any"
              placeholder="请填写当日汇率"
              :disabled="walletLocked"
            >
            <div v-else class="static-field tnum">{{ rateDisplay }}</div>
          </div>
          <div class="form-group">
            <label class="form-label">汇率日期 <span class="req-star">*</span></label>
            <input
              v-if="rateMissing"
              v-model="manualRateDate"
              class="form-input"
              type="date"
              :disabled="walletLocked"
            >
            <div v-else class="static-field tnum">{{ rateDateDisplay }}</div>
          </div>
        </div>

        <!-- 第四排：人民币总价，重点金额放大展示 -->
        <div class="form-group" style="margin-bottom:0">
          <label class="form-label">人民币总价 <span class="req-star">*</span></label>
          <div class="static-field tnum rmb-highlight">{{ rateRmbDisplay }}</div>
          <div v-if="rateHint" class="type-diff">{{ rateHint }}</div>
        </div>
      </div>

      <!-- 核心字段（日期/商户/明细/金额/用途备注） -->
      <div class="card fade-up d1">
        <div v-if="walletState" class="wallet-state" :class="walletState.cls">{{ walletState.text }}</div>
        <div class="form-group">
          <label class="form-label">
            日期 <span class="req-star">*</span>
            <span v-if="fieldConf('date') != null" class="conf-tag" :class="fieldConfClass('date')">
              字段置信 {{ fieldConf('date') }}
            </span>
          </label>
          <input v-model="form.date" type="date" class="form-input" :disabled="readonly || walletLocked">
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
          <label class="form-label">消费明细 <span class="req-star">*</span></label>
          <input v-model="form.desc" class="form-input" placeholder="商家名称 + 消费内容" :disabled="readonly">
        </div>

        <div class="srow">
          <div class="form-group">
            <label class="form-label">
              总价（{{ currencyCode }}）<span class="req-star">*</span>
              <span v-if="fieldConf('total') != null" class="conf-tag" :class="fieldConfClass('total')">
                置信 {{ fieldConf('total') }}
              </span>
            </label>
            <input v-model="form.total" type="number" inputmode="decimal" class="form-input tnum" placeholder="必填" :disabled="readonly || walletLocked">
          </div>
          <div class="form-group">
            <label class="form-label">票级税额</label>
            <input v-model="form.taxAmount" type="number" inputmode="decimal" class="form-input tnum" placeholder="—" :disabled="readonly || walletLocked">
          </div>
        </div>

        <div class="srow">
          <div class="form-group">
            <label class="form-label">用途说明</label>
            <input v-model="form.purpose" class="form-input" placeholder="选填" :disabled="readonly">
          </div>
          <div class="form-group">
            <label class="form-label">备注</label>
            <input v-model="form.remark" class="form-input" placeholder="选填" :disabled="readonly">
          </div>
        </div>

        <!-- 报销辅助信息默认收起，点箭头才展开；差旅费填主要人员，材料费填项目或课题号 -->
        <div
          class="assist-row"
          :class="{ warn: assistMissing && !readonly }"
          @click="openAssist"
        >
          <span class="assist-name">
            报销辅助信息<span class="assist-field">（{{ assistLabel }}）</span><span class="req-star">*</span>
          </span>
          <span class="assist-state">{{ assistMissing ? '待填写' : '已填写' }}</span>
          <span class="assist-arrow">▾</span>
        </div>
      </div>

      <!-- 明细（展示态卡片 + 底部抽屉编辑） -->
      <div class="card fade-up d2">
        <div class="card-title">📋 识别明细（{{ editableDetails.length }}项{{ detailLayerLabel }}）</div>

        <!-- 明细合计与票面总额不一致时才提示，正常情况不占空间 -->
        <div v-if="grossDiffVisible" class="diff-note">
          {{ diffNote }}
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
            <button v-if="!readonly" class="mi-edit" type="button" @click="openEdit(i)">编辑</button>
          </div>
        </div>

        <button v-if="!readonly" class="mi-add" type="button" @click="addRow">＋ 添加明细</button>
      </div>

      <!-- 待确认：可重新识别并核算；已入库：可修改（未入清单时）以及重试、行程、删除 -->
      <div class="upload-actions fade-up d2">
        <template v-if="editing">
          <button class="btn btn-outline" :disabled="submitting" @click="cancelEdit">取消修改</button>
          <button class="btn btn-primary" :disabled="submitting" @click="confirmReceipt">
            {{ submitting ? '保存中…' : '保存修改' }}
          </button>
        </template>
        <template v-else-if="readonly">
          <button v-if="canEdit" class="btn btn-primary" @click="startEdit">✏️ 修改</button>
          <button
            v-if="receipt.status === 'failed'"
            class="btn btn-outline"
            :disabled="retrying"
            @click="retryRecognize"
          >
            {{ retrying ? '提交中…' : '🔄 重试识别' }}
          </button>
          <button
            v-if="receipt.status === 'confirmed' || receipt.status === 'used'"
            class="btn btn-outline" :disabled="assigning" @click="openTripSheet"
          >🧳 {{ receipt.tripId ? '更换行程 / 移出' : '归入行程' }}</button>
          <button
            v-if="receipt.walletStatus === 'FAILED'"
            class="btn btn-outline"
            :disabled="retryWallet.busy"
            @click="retryWallet"
          >{{ retryWallet.busy ? '重试中…' : '💳 重试个人账单' }}</button>
          <button
            v-if="receipt.status !== 'used'"
            class="btn btn-outline" style="color:var(--danger);border-color:var(--danger)"
            :disabled="deleting" @click="deleteReceipt"
          >🗑️ 删除票据</button>
        </template>
        <template v-else>
          <button class="btn btn-primary" :disabled="submitting" @click="confirmReceipt">确认并核算</button>
        </template>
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
        <div class="srow">
          <div class="sfield">
            <label class="slabel">价税合计（{{ currencyCode }}）</label>
            <input v-model="editRow.amount" type="number" inputmode="decimal" class="form-input tnum" placeholder="自动计算">
          </div>
          <div class="sfield">
            <label class="slabel">人民币换算</label>
            <div class="sheet-rmb tnum">{{ editRmbDisplay }}</div>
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
            <img :src="segSrc(i)" :alt="`分段${i + 1}`" @error="onSegError(i)">
            <span class="sv-idx">第{{ i + 1 }}段</span>
          </div>
        </div>
      </div>
    </van-popup>

    <RegionPicker
      v-model:show="showCityPicker"
      :country="form.country"
      :title="cityPickerTitle"
      :model-value="cityPickerValue"
      @update:model-value="onCityPicked"
    />
    <CountryPicker
      v-model:show="showCountryPicker"
      :model-value="form.country"
      @update:model-value="onCountryChange"
    />

    <!-- 报销辅助信息：默认收起，点小箭头弹出；按报销类型只显示需要填的那一项 -->
    <van-popup v-model:show="showAssistSheet" position="bottom" round style="max-width:420px;left:50%;transform:translateX(-50%)">
      <div class="sheet">
        <div class="sheet-head">
          <span class="sheet-title">报销辅助信息</span>
          <button class="sheet-close" type="button" @click="showAssistSheet = false">✕</button>
        </div>

        <div class="sfield">
          <label class="slabel">{{ assistLabel }} <span class="req-star">*</span></label>
          <input
            v-if="bizType === 'TRAVEL'"
            v-model="form.participants"
            class="form-input"
            placeholder="多人用顿号分隔，如：张三、李四"
            :disabled="readonly"
          >
          <input
            v-else
            v-model="form.projectNo"
            class="form-input"
            placeholder="如：PGTP2024000022K"
            :disabled="readonly"
          >
          <div class="evidence">
            {{ bizType === 'TRAVEL'
              ? '差旅费必填：按姓名去重后统计清单人数与人均费用'
              : '材料费必填：入清单时会自动带出清单默认值，可在此覆盖' }}
          </div>
        </div>

        <div class="sheet-foot">
          <span></span>
          <button class="btn btn-primary sheet-save" type="button" @click="showAssistSheet = false">完成</button>
        </div>
      </div>
    </van-popup>

    <van-action-sheet
      v-model:show="showTypePicker"
      description="选择消费类型"
      :actions="typeStore.actions"
      cancel-text="取消"
      @select="pickExpenseType"
    />

    <!-- 报销类型：消费类型为“其他”时由业务员手动选择 -->
    <van-action-sheet
      v-model:show="showBizPicker"
      description="选择报销类型"
      :actions="bizActions"
      cancel-text="取消"
      @select="pickBiz"
    />

    <!-- 只读票据：归入/移出行程 -->
    <van-action-sheet
      v-model:show="showTripSheet"
      :actions="tripActions"
      cancel-text="取消"
      description="选择要归入的行程"
      @select="onTripSelect"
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

/* 只读展示字段：用文本块而不是输入框，避免业务员以为可以改 */
.static-field {
  min-height: 38px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #f7f8fa;
  font-size: 14px;
  color: var(--text-primary);
  word-break: break-all;
}

/* 人民币总价：重点金额，字号加大并高亮 */
.rmb-highlight {
  font-size: 20px;
  font-weight: 700;
  color: var(--primary);
  background: var(--primary-light, #eef4ff);
}

/* 报销辅助信息入口：默认收起，点右侧箭头弹出填写 */
.assist-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.assist-row.warn { border-color: var(--warning); background: #fff9ec; }
.assist-name { color: var(--text-primary); }
.assist-field { color: var(--text-secondary); font-weight: 400; }
.assist-state { margin-left: auto; font-size: 11px; color: var(--text-tertiary); }
.assist-row.warn .assist-state { color: var(--warning); }
.assist-arrow { font-size: 12px; color: var(--text-tertiary); }

/* 个人账单自动生成结果提示 */
.wallet-state {
  margin-bottom: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}
.wallet-state.ok { background: #e8f7ee; color: #0f9d58; }
.wallet-state.warn { background: #fff7e6; color: #b45309; }
.wallet-state.fail { background: #fdeceb; color: #dc2626; }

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

/* 只读信息行（已入库票据的编号 / 人民币 / 行程） */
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

/* 编辑抽屉 */
.sheet { padding: 16px 16px calc(16px + env(safe-area-inset-bottom)); }
.sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.sheet-title { font-size: 16px; font-weight: 600; }
.sheet-close { border: none; background: none; font-size: 16px; color: var(--text-tertiary); padding: 4px; cursor: pointer; }
.srow { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.sfield { margin-bottom: 12px; }
.slabel { display: block; font-size: 12px; color: var(--text-secondary); margin-bottom: 5px; }
.sheet-rmb {
  display: flex;
  align-items: center;
  min-height: 39px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--primary-light, #eef4ff);
  color: var(--primary);
  font-size: 14px;
  font-weight: 600;
}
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
.sv-idx { position: absolute; left: 6px; bottom: 6px; background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 10px; border-radius: 4px; padding: 1px 6px; }
</style>
