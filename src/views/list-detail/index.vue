<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { fmtRmb, fmtMoney, fmtTs } from '@/utils/format'
import { useConsumptionTypeStore } from '@/stores/consumptionType'
import { ownerStorage } from '@/utils/owner'
import { api } from '@/services/api'
import {
  isWalletPushLocked,
  waitForWalletPushStatus,
} from '@/services/walletPush'
import { REIMBURSE_TYPES } from '@/services/contract'
/* 本地临时停用，待 AI 审核分享依赖补齐后恢复。
import { publishAiReviewShare, rememberRevokeToken } from '@/services/aiReviewShareApi'
import {
  buildAiReviewListPayload,
  buildAiReviewPayload,
  copyToClipboard,
  ensurePayloadWithinLimit,
  loadReceiptImages,
} from '@/utils/aiReviewShare'
*/
import {
  isReimbursementDefinitiveFailure,
  isReimbursementPreflightRejection,
  reimbursementTitleFor,
  resolveReimbursementPushState,
  resolveReimbursementSubmitResult,
} from '@/services/listReimbursement'
import StatusBadge from '@/components/common/StatusBadge.vue'
import ReimbursementDialog from './ReimbursementDialog.vue'

const route = useRoute()
const router = useRouter()
const typeStore = useConsumptionTypeStore()

const list = ref(null)
const loadError = ref('')
const exporting = ref(false)
// 正在生成 AI 审核分享链接的票据 id，避免同一行重复点击
const aiReviewLoadingId = ref('')
// 清单级 AI 审核生成中
const aiReviewListLoading = ref(false)
const reimburseType = ref('RBSM006')
const pushTypeShow = ref(false)
const pushing = ref(false)
const pushInfo = ref(null)
const walletState = ref({
  kind: 'checking',
  listStatus: '',
  pushTaskId: '',
  taskStatus: '',
  reimburseNo: '',
  error: '',
  message: '',
  bills: [],
})
const walletStatusRefreshing = ref(false)
const pushActionBusy = ref(false)
const walletAttempted = ref(false)
const reportState = ref({
  kind: 'checking',
  reimburseStatus: '',
  reimburseNo: '',
  reimburseId: '',
  reimburseError: '',
  error: '',
  message: '',
})
const reportDialogOpen = ref(false)
const reportSubmitting = ref(false)
const reportStatusRefreshing = ref(false)
const reportSubmitError = ref('')
let walletCheckSeq = 0
let reportCheckSeq = 0

onMounted(async () => {
  // 报销类型字典只用来显示名称，失败时用本地兜底，不阻塞详情
  typeStore.fetchTypes()
  await load()
  // 从列表卡片点“打印”进入时，等页面渲染完成后直接调起打印
  if (route.query.print === '1' && list.value) {
    await nextTick()
    confirmPrint()
  }
  void restoreWalletPushStatus()
})

onBeforeUnmount(() => {
  walletCheckSeq += 1
  reportCheckSeq += 1
})

async function load() {
  try {
    list.value = await api.getList(route.params.id)
  } catch (e) {
    loadError.value = e.message || '清单不存在'
  }
}

const foreignTotal = computed(() => list.value?.items.reduce((s, it) => s + it.totalPrice, 0) || 0)
const rmbTotal = computed(() => list.value?.items.reduce((s, it) => s + it.rmb, 0) || 0)

// 清单详情接口只保证返回 currencies/items，不一定带顶层 currency，这里统一取单币种代码
const listCurrencyCode = computed(() => {
  if (list.value?.currency && list.value.currency !== 'MULTI') return list.value.currency
  return (list.value?.items || []).find((it) => it.currency)?.currency
    || (list.value?.currencies || []).find((c) => c.currency)?.currency
    || (list.value?.country && COUNTRIES[list.value.country]?.currency)
    || ''
})

const multiCurrency = computed(() => {
  if (list.value?.currency === 'MULTI') return true
  const itemCurrencies = new Set(
    (list.value?.items || []).map((it) => it.currency).filter(Boolean),
  )
  if (itemCurrencies.size > 1) return true
  const summaryCurrencies = new Set(
    (list.value?.currencies || []).map((c) => c.currency).filter(Boolean),
  )
  return summaryCurrencies.size > 1
})

const currencyLabel = computed(() => (
  multiCurrency.value ? '多币种' : (listCurrencyCode.value || '—')
))

// 按币种分组：多币种清单里不同币种不能直接相加，每种币种单独小计
const groupedItems = computed(() => {
  const groups = []
  const byCurrency = new Map()
  for (const item of list.value?.items || []) {
    const currency = item.currency || listCurrencyCode.value || 'CNY'
    if (!byCurrency.has(currency)) {
      const group = { currency, items: [], foreignSubtotal: 0, rmbSubtotal: 0 }
      byCurrency.set(currency, group)
      groups.push(group)
    }
    const group = byCurrency.get(currency)
    group.items.push(item)
    group.foreignSubtotal += Number(item.totalPrice) || 0
    group.rmbSubtotal += Number(item.rmb) || 0
  }
  // 浮点累加后保留两位，避免小计出现 120.49999999
  for (const group of groups) {
    group.foreignSubtotal = Math.round(group.foreignSubtotal * 100) / 100
    group.rmbSubtotal = Math.round(group.rmbSubtotal * 100) / 100
  }
  return groups
})

// 分组后仍显示连续序号：当前行号 = 前面所有分组的票数 + 组内序号
function rowNo(groupIndex, itemIndex) {
  let n = itemIndex + 1
  for (let i = 0; i < groupIndex; i++) n += groupedItems.value[i].items.length
  return n
}

// 分组折叠：只记录“被收起的币种”，默认全部展开；点分组表头即可收起/展开
const collapsedCurrencies = ref([])
function isGroupCollapsed(currency) {
  return collapsedCurrencies.value.includes(currency)
}
function toggleGroup(currency) {
  const index = collapsedCurrencies.value.indexOf(currency)
  if (index >= 0) collapsedCurrencies.value.splice(index, 1)
  else collapsedCurrencies.value.push(currency)
}

// 按币种分组返回合计，页面不再自己算汇率
const erpCurrencies = computed(() => list.value?.currencies || [])
const erpRmbTotal = computed(() =>
  list.value?.totalRmb != null ? list.value.totalRmb : erpCurrencies.value.reduce((s, c) => s + (c.rmbTotal || 0), 0),
)

const isLegacyPushed = computed(() => list.value?.status === 'pushed' || list.value?.pushStatus === 'pushed')

function notifyWalletResult(state) {
  if (!state) return
  if (state.kind === 'success') {
    showToast('个人账单已生成，尚未生成报销单')
    return
  }
  if (state.kind === 'failed' || state.kind === 'uncertain') {
    showToast(state.error || state.message || '个人账单处理未完成，请核对状态')
  }
}

function setWalletChecking(message = '正在核对个人账单状态…', requestError = '') {
  walletState.value = {
    ...walletState.value,
    kind: 'checking',
    error: requestError,
    message,
  }
}

async function checkWalletStatus({ afterAttempt = false, requestError = '', notify = false } = {}) {
  if (!list.value) return
  const listId = list.value.id
  const seq = ++walletCheckSeq
  const current = () => seq === walletCheckSeq && list.value?.id === listId
  walletStatusRefreshing.value = true
  try {
    const finalState = await waitForWalletPushStatus({
      fetchStatus: async () => {
        const status = await api.listPushStatus(listId)
        if (current()) pushInfo.value = status
        return status
      },
      afterAttempt,
      requestError,
      isCurrent: current,
      onState: (next) => {
        if (!current()) return
        if (next.pushTaskId || next.taskStatus || next.bills.length) walletAttempted.value = true
        walletState.value = next
      },
    })
    if (finalState?.kind === 'success' && current()) syncReportStatus(finalState)
    if (notify && finalState && current()) notifyWalletResult(finalState)
    return finalState
  } finally {
    if (seq === walletCheckSeq) walletStatusRefreshing.value = false
  }
}

async function restoreWalletPushStatus() {
  if (!list.value) return
  if (isLegacyPushed.value || list.value.status === 'pushing') {
    pushInfo.value = await api.listPushStatus(list.value.id).catch(() => null)
    if (pushInfo.value) syncReportStatus(pushInfo.value)
    return
  }
  if (!['draft', 'rejected'].includes(list.value.status)) return
  setWalletChecking()
  await checkWalletStatus({ afterAttempt: false })
}

async function refreshWalletStatus() {
  if (!list.value || walletStatusRefreshing.value || pushActionBusy.value) return
  if (walletState.value.kind !== 'uncertain') return
  setWalletChecking('正在重新核对个人账单状态…')
  await checkWalletStatus({ afterAttempt: walletAttempted.value, notify: true })
}

function syncReportStatus(raw, options = {}) {
  const next = resolveReimbursementPushState(raw, options)
  reportState.value = next
  return next
}

async function fetchReportStatus({
  afterAttempt = false,
  requestError = '',
  preflightRejected = false,
  ambiguousAttempt = false,
} = {}) {
  if (!list.value) return reportState.value
  const listId = list.value.id
  const seq = ++reportCheckSeq
  const current = () => seq === reportCheckSeq && list.value?.id === listId
  try {
    const raw = await api.listPushStatus(listId)
    if (!current()) return reportState.value
    pushInfo.value = raw
    const next = syncReportStatus(raw, {
      afterAttempt,
      requestError,
      preflightRejected,
      ambiguousAttempt,
    })
    if (
      (next.kind === 'success' && list.value.status !== 'pushed')
      || next.kind === 'failed'
    ) await load()
    return next
  } catch (queryError) {
    if (!current()) return reportState.value
    const combinedError = [requestError, queryError?.message]
      .filter(Boolean)
      .join('；')
    if (preflightRejected) {
      return syncReportStatus({}, {
        afterAttempt: true,
        preflightRejected: true,
        requestError: combinedError,
      })
    }
    if (reportState.value.kind !== 'success') {
      reportState.value = {
        ...reportState.value,
        kind: 'uncertain',
        error: combinedError || '查询报销单状态失败',
        message: '无法确认报销单状态，请稍后查询，暂不可重复生成',
      }
    }
    return reportState.value
  }
}

async function refreshReportStatus() {
  if (
    !list.value
    || reportStatusRefreshing.value
    || reportSubmitting.value
    || reportState.value.kind === 'success'
  ) return
  reportStatusRefreshing.value = true
  try {
    const next = await fetchReportStatus({ afterAttempt: true })
    if (next.kind === 'success') showToast('报销单已生成')
    else if (next.kind === 'failed') showToast(next.error || '上次报销单未生成成功')
    else showToast(next.error || next.message || '报销单结果仍需核对')
  } finally {
    reportStatusRefreshing.value = false
  }
}

function openReimbursementDialog() {
  if (!canGenerateReport.value) return
  reportSubmitError.value = ''
  reportDialogOpen.value = true
}

function setReportDialogOpen(show) {
  if (reportSubmitting.value && !show) return
  reportDialogOpen.value = show
  if (!show) reportSubmitError.value = ''
}

async function submitReimbursement(body) {
  if (!list.value || reportSubmitting.value || !canGenerateReport.value) return
  reportSubmitting.value = true
  reportSubmitError.value = ''
  const listId = list.value.id
  let result = null
  let requestError = null
  try {
    result = await api.pushList(listId, body, list.value.version)
  } catch (error) {
    requestError = error
  }

  try {
    let next = null
    if (result) {
      next = resolveReimbursementSubmitResult(result)
      if (next.kind === 'success') {
        pushInfo.value = {
          ...(pushInfo.value || {}),
          ...result,
          reimburseStatus: 'SUCCESS',
        }
        reportState.value = next
        reportDialogOpen.value = false
        showToast('报销单已生成')
        await load()
        return
      }
    }

    const preflightRejected = isReimbursementPreflightRejection(requestError)
    const ambiguousAttempt = Boolean(requestError)
      && !isReimbursementDefinitiveFailure(requestError)
    next = await fetchReportStatus({
      afterAttempt: true,
      requestError: requestError?.message || '保存结果尚未确认，正在查询报销单状态',
      preflightRejected,
      ambiguousAttempt,
    })
    if (next.kind === 'success') {
      reportDialogOpen.value = false
      showToast('报销单已生成')
      return
    }
    if (next.kind === 'failed' && !isLegacyPushed.value) {
      reportSubmitError.value = next.error || requestError?.message || '报销单未生成成功'
      return
    }

    reportDialogOpen.value = false
    showToast(next.error || next.message || '报销单结果待核对，请先查询状态')
  } finally {
    reportSubmitting.value = false
  }
}

async function submitWalletPush() {
  if (!list.value) return
  walletAttempted.value = true
  pushActionBusy.value = true
  walletState.value = {
    ...walletState.value,
    kind: 'submitting',
    error: '',
    message: '正在提交个人账单…',
  }
  const listId = list.value.id
  let requestError = ''
  try {
    await api.pushList(listId, { walletOnly: true }, list.value.version)
  } catch (e) {
    requestError = e?.message || '生成个人账单失败'
    setWalletChecking('正在核对个人账单状态…', requestError)
  }
  const seq = ++walletCheckSeq
  walletStatusRefreshing.value = true
  try {
    const finalState = await waitForWalletPushStatus({
      fetchStatus: () => api.listPushStatus(listId),
      afterAttempt: true,
      requestError,
      isCurrent: () => seq === walletCheckSeq && list.value?.id === listId,
      onState: (next) => {
        if (seq === walletCheckSeq) walletState.value = next
      },
    })
    if (finalState && seq === walletCheckSeq) {
      if (finalState.kind === 'success') syncReportStatus(finalState)
      notifyWalletResult(finalState)
    }
  } finally {
    if (seq === walletCheckSeq) walletStatusRefreshing.value = false
    pushActionBusy.value = false
  }
}

async function pushToBip() {
  if (!list.value || pushActionBusy.value || !canPushWallet.value) return
  const retrying = walletState.value.kind === 'failed'
  const retryMessage = walletState.value.bills.length === 0
    ? `上次推送在建账前停止。确认重新推送清单 ${list.value.num}，仅生成个人账单？`
    : '上次生成个人账单明确失败。将重新提交失败票据，后端会跳过已成功生成个人账单的票据。是否继续？'
  pushActionBusy.value = true
  try {
    await showConfirmDialog({
      title: '推送 BIP',
      message: retrying ? retryMessage : '本阶段仅为本清单生成个人账单，暂不生成报销单，无需选择报销单类型。是否继续？',
      confirmButtonText: retrying ? '重新推送' : '确认推送',
      cancelButtonText: '取消',
    })
  } catch {
    pushActionBusy.value = false
    return
  }
  await submitWalletPush()
}

const walletPushLocked = computed(() => isWalletPushLocked(walletState.value))
const canPushWallet = computed(() => (
  ['draft', 'rejected'].includes(list.value?.status)
  && !isLegacyPushed.value
  && !pushActionBusy.value
  && ['ready', 'failed'].includes(walletState.value.kind)
))
const pushButtonDisabled = computed(() => pushActionBusy.value || !canPushWallet.value)
const pushButtonLabel = computed(() => {
  if (walletState.value.kind === 'submitting' || walletState.value.kind === 'running') return '推送处理中…'
  if (walletState.value.kind === 'checking') return '检查状态中…'
  if (walletState.value.kind === 'success') return '个人账单已生成'
  if (walletState.value.kind === 'uncertain') return '待核对状态'
  if (walletState.value.kind === 'failed') return '重新推送 BIP'
  return '🚀 推送 BIP'
})

const supportsReimbursement = computed(() => ['TRAVEL', 'PRIVATE'].includes(list.value?.bizType))
const reportTitle = computed(() => reimbursementTitleFor(list.value))
const walletAllSucceeded = computed(() => walletState.value.kind === 'success')
const canGenerateReport = computed(() => (
  supportsReimbursement.value
  && walletAllSucceeded.value
  && ['draft', 'rejected'].includes(list.value?.status)
  && !isLegacyPushed.value
  && !reportSubmitting.value
  && !reportStatusRefreshing.value
  && ['ready', 'failed'].includes(reportState.value.kind)
))
const showReportCard = computed(() => (
  supportsReimbursement.value
  && (
    walletAllSucceeded.value
    || ['submitting', 'running', 'success', 'uncertain', 'failed'].includes(reportState.value.kind)
  )
))
const reportStatusClass = computed(() => {
  const kind = reportState.value.kind
  if (kind === 'success') return 'is-success'
  if (kind === 'failed' || kind === 'uncertain') return 'is-danger'
  if (['checking', 'submitting', 'running'].includes(kind)) return 'is-warning'
  return ''
})
const reportBadgeText = computed(() => {
  if (reportState.value.kind === 'success') return '已生成'
  if (reportState.value.kind === 'failed') return '生成失败'
  if (reportState.value.kind === 'uncertain') return '待核对'
  if (['checking', 'submitting', 'running'].includes(reportState.value.kind)) return '处理中'
  return '待生成'
})
const reportButtonLabel = computed(() => (
  reportState.value.kind === 'failed' ? `重新填写${reportTitle.value}` : `填写${reportTitle.value}`
))
const canQueryReport = computed(() => (
  ['running', 'uncertain'].includes(reportState.value.kind)
  && !reportStatusRefreshing.value
  && !reportSubmitting.value
))

const walletStatusText = computed(() => (isLegacyPushed.value ? '' : walletState.value.message))
const walletStatusClass = computed(() => {
  const kind = walletState.value.kind
  if (kind === 'success') return 'is-success'
  if (kind === 'failed' || kind === 'uncertain') return 'is-danger'
  if (['checking', 'submitting', 'running'].includes(kind)) return 'is-warning'
  return ''
})
const showWalletCard = computed(() => (
  ['draft', 'rejected'].includes(list.value?.status)
  && !isLegacyPushed.value
  && (walletState.value.kind !== 'ready' || walletState.value.bills.length > 0)
))

const walletBillRows = computed(() => {
  const bills = walletState.value.bills || []
  if (!bills.length) return []
  const byReceipt = new Map(bills.map((bill) => [bill.receiptId, bill]))
  const rows = (list.value?.items || []).map((item) => {
    const receiptId = item.receiptId == null ? '' : String(item.receiptId)
    const bill = byReceipt.get(receiptId)
    return {
      receiptId,
      receiptNum: item.num || item.receiptNum || receiptId || '—',
      billId: bill?.billId || '',
      billNo: bill?.billNo || '',
      status: bill?.status || '',
      error: bill?.error || '',
      exists: Boolean(bill),
    }
  })
  const known = new Set(rows.map((row) => row.receiptId))
  for (const bill of bills) {
    if (known.has(bill.receiptId)) continue
    rows.push({
      receiptId: bill.receiptId,
      receiptNum: bill.receiptId || '—',
      billId: bill.billId || '',
      billNo: bill.billNo || '',
      status: bill.status || '',
      error: bill.error || '',
      exists: true,
    })
  }
  return rows
})

function billStatusText(row) {
  if (!row.exists) return '待生成'
  if (row.status === 'SUCCESS') return '已生成'
  if (row.status === 'FAILED') return '生成失败'
  if (row.status === 'RUNNING') return '生成中'
  if (row.status === 'UNKNOWN') return '结果待核对'
  return '待核对'
}

function billStatusClass(row) {
  if (row.status === 'SUCCESS') return 'is-success'
  if (row.status === 'FAILED') return 'is-danger'
  if (row.status === 'RUNNING') return 'is-warning'
  return 'is-uncertain'
}

const bizLabel = computed(() => typeStore.bizLabelOf(list.value?.bizType))

// 报账辅助信息：材料费显示项目或课题号，差旅费显示主要人员
function assistText(item) {
  const biz = item.bizType || list.value?.bizType || 'TRAVEL'
  if (biz === 'PRIVATE') return item.projectNo || list.value?.projectNo || ''
  return item.participants || ''
}

/* 本地临时停用 AI 审核分享。
function receiptIdOf(item) {
  return item?.receiptId || item?.id || ''
}

function isAiReviewLoading(item) {
  return !!aiReviewLoadingId.value && aiReviewLoadingId.value === receiptIdOf(item)
}

// 后端没有按 ID 查用户的接口时，至少把当前登录人的 userId / ownerId 映射成姓名
function buildPeopleMap() {
  const profile = ownerStorage.getProfile() || {}
  const name = profile.userName || profile.staffName || ''
  const people = {}
  if (!name) return people
  if (profile.userId) people[profile.userId] = name
  if (profile.ownerId) people[profile.ownerId] = name
  return people
}

// 生成成功后统一打开短链并复制
async function openPublishedShare(result, newTab) {
  rememberRevokeToken(result.id, result.revokeToken)
  let copied = false
  try {
    await copyToClipboard(result.shortUrl)
    copied = true
  } catch {
    // 复制失败不影响打开页面
  }
  if (newTab && !newTab.closed) newTab.location.href = result.shortUrl
  else window.open(result.shortUrl, '_blank', 'noopener')
  showToast(copied ? '已复制分享链接并打开审核页' : '已打开审核页，请从地址栏复制链接')
}

// 票据级 AI 审核：先拉票据详情、历史、图片，再发布到 8080 分享服务
async function openAiReview(item) {
  const receiptId = receiptIdOf(item)
  if (!receiptId || aiReviewLoadingId.value) return
  if (!list.value?.id) {
    showToast('清单信息缺失，无法生成分享')
    return
  }

  // 先开空白页，避免异步生成后被浏览器当成弹窗拦截
  const newTab = window.open('', '_blank')
  aiReviewLoadingId.value = receiptId
  try {
    const [receipt, history] = await Promise.all([
      api.getReceipt(receiptId),
      api.getReceiptHistory(receiptId).catch(() => []),
    ])
    const images = await loadReceiptImages(receipt)

    const countryCode = receipt.country || item.country || ''
    const country = COUNTRIES[countryCode]
    const countryLabel = country ? `${country.flag} ${country.name}` : countryCode
    const expenseTypeLabel = typeStore.labelOf(
      receipt.expenseType || receipt.expenseTypeCode || item.expenseType || '',
    )
    const bizTypeLabel = typeStore.bizLabelOf(receipt.bizType || item.bizType)

    const payload = buildAiReviewPayload({
      list: list.value,
      item,
      receipt,
      history: Array.isArray(history) ? history : [],
      images,
      people: buildPeopleMap(),
      expenseTypeLabel,
      bizTypeLabel,
      countryLabel,
    })
    // 票据级上限 2MB，超限先丢图片
    ensurePayloadWithinLimit(payload, 2 * 1024 * 1024)

    const result = await publishAiReviewShare({
      scope: 'RECEIPT',
      receiptId,
      listId: list.value?.id,
      title: list.value?.title
        ? `${list.value.title} / ${receipt.num || receipt.id}`
        : `AI审核 / ${receipt.num || receipt.id}`,
      payload,
    })
    await openPublishedShare(result, newTab)
    if (payload.imagesOmitted) showToast('图片过大已省略，已生成文字版分享')
  } catch (e) {
    if (newTab && !newTab.closed) newTab.close()
    showToast(e.message || '生成审核页失败')
  } finally {
    aiReviewLoadingId.value = ''
  }
}

// 清单级 AI 审核：只带文字信息，控制在 300KB 内
async function openListAiReview() {
  if (!list.value?.id || aiReviewListLoading.value) return

  const newTab = window.open('', '_blank')
  aiReviewListLoading.value = true
  try {
    const payload = buildAiReviewListPayload({
      list: list.value,
      items: list.value.items || [],
      labelOf: (code) => typeStore.labelOf(code),
      bizLabelOf: (code) => typeStore.bizLabelOf(code),
      countryLabelOf: (code) => {
        const country = COUNTRIES[code]
        return country ? `${country.flag} ${country.name}` : code
      },
    })
    ensurePayloadWithinLimit(payload, 300 * 1024)

    const result = await publishAiReviewShare({
      scope: 'LIST',
      listId: list.value.id,
      title: list.value.title || '费用清单',
      payload,
    })
    await openPublishedShare(result, newTab)
  } catch (e) {
    if (newTab && !newTab.closed) newTab.close()
    showToast(e.message || '生成清单审核页失败')
  } finally {
    aiReviewListLoading.value = false
  }
}
*/
// 明细里的辅助信息由 assistText 统一处理，不再单独维护金额与辅助信息函数

// 打印：仅调用浏览器打印；BIP 清单没有打印状态接口，不做落库
function confirmPrint() {
  window.print()
}

// 导出：服务端生成 Excel 文件并记录版本，浏览器直接下载
function exportDetail() {
  if (!list.value || exporting.value) return
  exporting.value = true
  const url = api.listExportUrl(list.value.id)
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  a.click()
  setTimeout(() => {
    exporting.value = false
    showToast('已导出清单明细')
  }, 1200)
}

// 删除：仅保存状态/已驳回可删，删除后释放票据占用
async function removeList() {
  if (walletPushLocked.value || ['pushing', 'pushed'].includes(list.value?.status)) {
    showToast('个人账单处理中、已生成或状态待核对，暂不可删除清单')
    return
  }
  try {
    await showConfirmDialog({
      title: '删除清单？',
      message: '删除后清单明细清除，票据解除占用（票据本身不受影响）。',
      confirmButtonText: '删除',
      confirmButtonColor: '#F53F3F',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    await api.deleteList(list.value.id)
    showToast('清单已删除')
    router.replace('/lists')
  } catch (e) {
    showToast(e.message || '删除失败')
  }
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>费用清单详情</h1>
    </div>

    <div v-if="list" class="page-body">
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
          <div style="font-weight:700" class="tnum">{{ list.num }}</div>
          <StatusBadge :status="list.status" />
        </div>
        <div style="font-size:15px;font-weight:600;margin-bottom:6px">{{ list.title }}</div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.9">
          <!-- 短信息两列排布：一行两个；汇率不放在表头，因为每张票的汇率不同 -->
          <div class="ld-meta">
            <div v-if="list.country && COUNTRIES[list.country]" class="ld-meta-cell">
              🌍 出差国家：{{ COUNTRIES[list.country].flag }} {{ COUNTRIES[list.country].name }}
            </div>
            <div v-else class="ld-meta-cell">🌍 出差国家：—</div>
            <div class="ld-meta-cell">💱 币种：{{ currencyLabel }}</div>
            <div class="ld-meta-cell">🏷️ 报销类型：{{ bizLabel }}</div>
            <div class="ld-meta-cell">📅 创建日期：{{ fmtTs(list.createdAt) }}</div>
            <div class="ld-meta-cell">🧾 票据张数：{{ list.items.length }}张</div>
            <div class="ld-meta-cell">💰 人民币合计：{{ fmtRmb(erpRmbTotal) }}</div>
          </div>
          <div v-if="list.projectNo">🔖 项目或课题号：{{ list.projectNo }}</div>
          <div v-if="list.trips && list.trips.length">🧳 来源行程：{{ list.trips.map(t => t.title).join('、') }}</div>
          <div v-if="list.pushStatus === 'pushed'" style="color:var(--primary)">
            📤 BIP 报销单：{{ list.bipReportNo }}（{{ list.bipState === 'saved' ? '保存' : list.bipState || '已推送' }}）
          </div>
          <div v-else-if="list.pushStatus === 'failed'" style="color:var(--danger)">
            ⚠ 上次推送失败，可重新推送
          </div>
          <div v-if="walletStatusText" class="wallet-state-line" :class="walletStatusClass">
            {{ walletStatusText }}
          </div>
        </div>
      </div>

      <!-- 分币种合计已合并进下方明细表：每种币种一个分组，组内小计，避免同一份数据展示两次 -->

      <div class="biz-table-wrap">
        <table class="biz-table">
          <thead>
            <tr><th>#</th><th>日期</th><th>消费明细</th><th>总价</th><th>汇率</th><th>人民币</th><th>报账辅助信息</th><th>备注</th></tr>
          </thead>
          <tbody>
            <!-- 按币种分组：每种币种单独一块并可折叠；块内小计，避免不同币种直接相加 -->
            <template v-for="(group, gi) in groupedItems" :key="group.currency">
              <tr v-if="groupedItems.length > 1" class="group-row" @click="toggleGroup(group.currency)">
                <td colspan="8">
                  <span class="group-caret">{{ isGroupCollapsed(group.currency) ? '▸' : '▾' }}</span>
                  {{ group.currency }} · {{ group.items.length }} 张
                  <span class="group-sum">
                    {{ fmtMoney(group.foreignSubtotal, group.currency) }} → {{ fmtRmb(group.rmbSubtotal) }}
                  </span>
                </td>
              </tr>
              <template v-if="!isGroupCollapsed(group.currency)">
                <tr v-for="(it, ii) in group.items" :key="it.receiptId">
                  <td>{{ rowNo(gi, ii) }}</td>
                  <td class="tnum">{{ (it.date || '').slice(5) }}</td>
                  <td style="max-width:96px;overflow:hidden;text-overflow:ellipsis" :title="it.desc">{{ it.desc }}</td>
                  <td class="tnum">{{ fmtMoney(it.totalPrice, group.currency) }}</td>
                  <td class="tnum">{{ it.rate }}</td>
                  <td class="tnum">{{ fmtRmb(it.rmb) }}</td>
                  <td style="font-size:10px;color:var(--text-secondary)">{{ assistText(it) }}</td>
                  <td style="font-size:10px;color:var(--text-secondary)">{{ it.remark }}</td>
                  <!-- 本地临时停用单票 AI 审核
                  <td class="ai-review-cell">
                    <button
                      class="ai-review-link"
                      type="button"
                      :disabled="isAiReviewLoading(it)"
                      @click="openAiReview(it)"
                    >{{ isAiReviewLoading(it) ? '生成中…' : 'AI审核' }}</button>
                  </td>
                  -->
                </tr>
                <tr v-if="groupedItems.length > 1" class="group-total">
                  <td colspan="3">小计（{{ group.currency }}）</td>
                  <td class="tnum">{{ fmtMoney(group.foreignSubtotal, group.currency) }}</td>
                  <td></td>
                  <td class="tnum">{{ fmtRmb(group.rmbSubtotal) }}</td>
                  <td colspan="2"></td>
                </tr>
              </template>
            </template>
            <tr class="total-row">
              <td colspan="3">合计</td>
              <!-- 多币种没有统一的外币口径，只展示人民币合计 -->
              <td class="tnum">{{ multiCurrency ? '多币种' : fmtMoney(foreignTotal, listCurrencyCode) }}</td>
              <td></td>
              <td class="tnum">{{ fmtRmb(rmbTotal) }}</td>
              <td colspan="2"></td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 已推送：逐票账单 -->
      <div v-if="list.pushStatus === 'pushed' && list.items.length" class="card">
        <div style="font-size:13px;font-weight:600;margin-bottom:6px">BIP 账单</div>
        <div
          v-for="it in list.items" :key="it.receiptId"
          style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:6px 0;border-top:1px solid var(--border-light)"
        >
          <span class="tnum">{{ it.num }}</span>
          <span class="tnum" style="color:var(--text-secondary)">{{ it.bipBillNo || '—' }}</span>
        </div>
      </div>

      <div v-if="showWalletCard" class="card wallet-card">
        <div class="wallet-card-head">
          <div class="wallet-card-title">🧾 个人账单</div>
          <span class="wallet-card-badge" :class="walletStatusClass">{{ walletState.kind === 'success' ? '已生成' : '处理状态' }}</span>
        </div>
        <div v-if="walletState.message" class="wallet-note" :class="walletStatusClass">
          {{ walletState.message }}
        </div>
        <div v-if="walletState.error" class="wallet-error">
          {{ walletState.error }}
        </div>
        <div v-if="walletState.kind === 'uncertain'" class="wallet-recheck">
          <button class="btn btn-sm btn-outline" type="button" :disabled="walletStatusRefreshing" @click="refreshWalletStatus">
            {{ walletStatusRefreshing ? '查询中…' : '查询推送状态' }}
          </button>
        </div>
        <div v-if="walletBillRows.length" class="wallet-bills">
          <div v-for="row in walletBillRows" :key="row.receiptId" class="wallet-bill-row">
            <div class="wallet-bill-main">
              <span class="tnum">{{ row.receiptNum }}</span>
              <span class="wallet-bill-status" :class="billStatusClass(row)">{{ billStatusText(row) }}</span>
            </div>
            <div v-if="row.billNo || row.billId" class="wallet-bill-id">
              账单：{{ row.billNo || row.billId }}
            </div>
            <div v-if="row.error" class="wallet-bill-error">{{ row.error }}</div>
          </div>
        </div>
      </div>

      <div v-if="showReportCard" class="card report-card">
        <div class="wallet-card-head">
          <div class="wallet-card-title">📄 {{ reportTitle }}</div>
          <span class="wallet-card-badge" :class="reportStatusClass">{{ reportBadgeText }}</span>
        </div>
        <div
          v-if="reportState.message || walletAllSucceeded"
          class="wallet-note"
          :class="reportStatusClass"
        >
          {{ reportState.message || '个人账单已全部生成，请确认报销单信息' }}
        </div>
        <div v-if="reportState.error" class="wallet-error">{{ reportState.error }}</div>
        <div v-if="reportState.kind === 'success'" class="report-number">
          报销单编号：{{ reportState.reimburseNo || reportState.reimburseId || '已生成' }}
        </div>
        <div v-if="canQueryReport || canGenerateReport" class="report-card-actions">
          <button
            v-if="canQueryReport"
            class="btn btn-outline btn-sm"
            type="button"
            :disabled="reportStatusRefreshing"
            @click="refreshReportStatus"
          >
            {{ reportStatusRefreshing ? '查询中…' : '查询报销单状态' }}
          </button>
          <button
            v-if="canGenerateReport"
            class="btn btn-primary btn-sm"
            type="button"
            @click="openReimbursementDialog"
          >
            {{ reportButtonLabel }}
          </button>
        </div>
      </div>

      <div class="upload-actions no-print">
        <button
          v-if="['draft', 'rejected'].includes(list.status)"
          class="btn btn-primary"
          :disabled="pushButtonDisabled"
          @click="pushToBip"
        >{{ pushButtonLabel }}</button>
        <button v-if="list.status === 'pushed'" class="btn btn-outline" disabled>已推送 {{ pushInfo?.reimburseNo || '' }}</button>
        <button
          v-if="['draft', 'rejected'].includes(list.status)"
          class="btn btn-outline"
          style="color:var(--danger);border-color:var(--danger)"
          @click="removeList()"
        >🗑️ 删除清单</button>
        <!-- 本地临时停用整单 AI 审核
        <button class="btn btn-outline" :disabled="aiReviewListLoading" @click="openListAiReview">
          {{ aiReviewListLoading ? 'AI审核生成中…' : '🤖 AI辅助审核（整单）' }}
        </button>
        -->
        <button class="btn btn-outline" :disabled="exporting" @click="exportDetail()">
          {{ exporting ? '导出中…' : '⬇️ 导出明细' }}
        </button>
      </div>

      <div v-if="list.status === 'draft'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 保存状态：票据已被本清单占用，但状态不变
      </div>
      <div v-else-if="list.status === 'rejected'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 已驳回：按驳回原因修改后可重新推送
      </div>
    </div>

    <div v-else-if="loadError" class="page-body">
      <div class="card empty-state">
        <div class="empty-icon">🔍</div>
        <div class="empty-text">{{ loadError }}</div>
      </div>
    </div>
    <div v-else class="page-body">
      <div class="card text-center text-secondary" style="padding:36px 0">加载中…</div>
    </div>

    <ReimbursementDialog
      v-if="list"
      :show="reportDialogOpen"
      :list="list"
      :busy="reportSubmitting"
      :submit-error="reportSubmitError"
      @update:show="setReportDialogOpen"
      @submit="submitReimbursement"
    />
  </div>
</template>

<style scoped>
/* 清单头部：短信息两列排布，一行两个；过长内容省略号，避免撑破卡片 */
.ld-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 12px;
}
.ld-meta-cell {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 多币种分组：分组标题可点击折叠，展开时显示组内小计 */
.group-row td {
  background: var(--bg-subtle, #f5f6f8);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
  user-select: none;
}
.group-caret {
  display: inline-block;
  width: 12px;
  color: var(--text-tertiary);
}
/* 收起时表头直接显示该币种小计，不用展开也能看合计 */
.group-sum {
  float: right;
  font-weight: 600;
  color: var(--text, #1f2329);
}
.group-total td {
  font-weight: 600;
  border-top: 1px dashed var(--border-light, #e5e6eb);
  font-size: 11px;
}
.wallet-state-line {
  font-size: 12px;
  font-weight: 600;
  margin-top: 4px;
}
.wallet-state-line.is-success,
.wallet-note.is-success,
.wallet-card-badge.is-success,
.wallet-bill-status.is-success {
  color: var(--success);
}
.wallet-state-line.is-danger,
.wallet-note.is-danger,
.wallet-card-badge.is-danger,
.wallet-bill-status.is-danger {
  color: var(--danger);
}
.wallet-state-line.is-warning,
.wallet-note.is-warning,
.wallet-card-badge.is-warning,
.wallet-bill-status.is-warning {
  color: var(--warning);
}
.wallet-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.wallet-card-title {
  font-size: 13px;
  font-weight: 600;
}
.wallet-card-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}
.wallet-note {
  font-size: 12px;
  line-height: 1.6;
}
.wallet-error {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-light);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.wallet-recheck {
  margin-top: 8px;
}
.wallet-bills {
  margin-top: 10px;
  border-top: 1px solid var(--border-light);
}
.wallet-bill-row {
  padding: 8px 0;
  border-bottom: 1px solid var(--border-light);
  font-size: 12px;
}
.wallet-bill-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.wallet-bill-main {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.wallet-bill-status {
  flex-shrink: 0;
  font-weight: 600;
}
.wallet-bill-id {
  margin-top: 4px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.wallet-bill-error {
  margin-top: 4px;
  color: var(--danger);
  overflow-wrap: anywhere;
}

/* 每行 AI 审核入口 */
.ai-review-cell {
  text-align: center;
}
.ai-review-link {
  border: none;
  background: none;
  padding: 2px 0;
  color: var(--primary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.ai-review-link:disabled {
  color: var(--text-tertiary);
  cursor: default;
}
.report-number {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--success-light);
  color: var(--success);
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.report-card-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.report-card-actions .btn {
  flex: 1;
}
</style>
