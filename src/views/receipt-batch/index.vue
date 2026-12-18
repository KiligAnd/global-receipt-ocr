<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import {
  dataUrlToBlob, fileToCompressedWithHash, isAcceptedFile, isPdfFile,
  MAX_UPLOAD_BYTES,
} from '@/utils/image'
import { api } from '@/services/api'
import {
  clearQueueTasks, deleteQueueTask, loadQueueTasks, saveQueueTasks,
} from '@/services/batchQueueStorage'
import {
  isDuplicateInvoiceError,
  isRequestIdConflict,
  newRequestId,
  receiptDraftToSavePayload,
  recognitionToDraft,
} from '@/services/contract'
import { isRecognitionTerminal } from '@/services/recognition'
import { useReceiptStore } from '@/stores/receipt'

const router = useRouter()
const receiptStore = useReceiptStore()

const STORAGE_KEY = 'ocr_batch_state_v2'
const BATCH_LIMIT = 50
const MAX_IMAGE_BATCH_BYTES = 25 * 1024 * 1024

const images = ref([])
const batchJobs = ref([])
const batchItems = ref([])
const pendingQueue = ref([])
const submitting = ref(false)
const cancelling = ref(false)
const polling = ref(false)
const queueProcessing = ref(false)
const payloadCache = new Map()
let timer = null
let pollRun = 0
let queueRun = 0
let keySeq = 0
let restoredWhileSubmitting = false
let pageActive = true

const hasActiveJob = computed(() => batchJobs.value.some((job) => !isRecognitionTerminal(job.status)))
const hasBatchWork = computed(() => (
  batchJobs.value.length > 0 || batchItems.value.length > 0 || pendingQueue.value.length > 0
))
const batchNo = computed(() => {
  const ids = batchJobs.value.map((job) => job.jobId).filter(Boolean)
  if (ids.length > 1) return `${ids[0]} 等 ${ids.length} 个任务`
  if (ids[0]) return ids[0]
  return pendingQueue.value.length ? '待识别队列' : '提交结果'
})
const queuedUnitCount = computed(() => pendingQueue.value.reduce((sum, task) => {
  if (task.kind === 'image') return sum + Math.max(1, task.entries?.length || task.imageCount || 1)
  return sum + 1
}, 0))
const total = computed(() => batchItems.value.length + queuedUnitCount.value)
const savedCount = computed(() => batchItems.value.filter((item) => item.saveStatus === 'saved').length)
const failedCount = computed(() => batchItems.value.filter((item) => (
  item.status === 'FAILED' || item.status === 'CANCELLED' || item.saveStatus === 'failed'
)).length)
const doneCount = computed(() => batchItems.value.filter((item) => (
  item.saveStatus === 'saved' ||
  item.saveStatus === 'failed' ||
  item.status === 'FAILED' ||
  item.status === 'CANCELLED'
)).length)
const percent = computed(() => (total.value ? Math.round((doneCount.value / total.value) * 100) : 0))
const totalMs = computed(() => batchJobs.value.reduce((sum, job) => sum + (Number(job.totalMs) || 0), 0))
const allTerminal = computed(() => (
  batchJobs.value.every((job) => isRecognitionTerminal(job.status))
))
const hasPendingSave = computed(() => batchItems.value.some((item) => (
  item.status === 'SUCCESS' && (item.saveStatus === 'idle' || item.saveStatus === 'saving')
)))
const finished = computed(() => (
  hasBatchWork.value &&
  allTerminal.value &&
  !pendingQueue.value.length &&
  !hasPendingSave.value &&
  !submitting.value &&
  !queueProcessing.value
))
const batchStateText = computed(() => {
  if (finished.value) return failedCount.value ? '部分完成' : '已完成'
  if (polling.value || hasActiveJob.value) return '识别中'
  if (queueProcessing.value) return '提交中'
  if (pendingQueue.value.length) return '排队中'
  return '处理中'
})
const selectedImageBytes = computed(() => images.value
  .filter((item) => !item.isPdf)
  .reduce((sum, item) => sum + entrySize(item), 0))

function dataUrlBytes(dataUrl) {
  const text = String(dataUrl || '')
  const comma = text.indexOf(',')
  return comma < 0 ? 0 : Math.floor((text.length - comma - 1) * 0.75)
}

function entrySize(entry) {
  if (entry?.blob instanceof Blob) return entry.blob.size
  return dataUrlBytes(entry?.dataUrl)
}

function randomToken(length = 6) {
  return Math.random().toString(36).slice(2, 2 + length).padEnd(length, '0')
}

function makeBatchId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomToken(6)}`
}

function makeClientKey(prefix) {
  keySeq += 1
  return `${prefix}-${Date.now().toString(36)}-${keySeq}`
}

function imageFileName(file) {
  const name = String(file?.name || 'receipt.jpg')
  return /\.(jpe?g)$/i.test(name) ? name : `${name.replace(/\.[^.]+$/, '') || 'receipt'}.jpg`
}

function entryBlob(entry) {
  if (entry?.blob instanceof Blob) return entry.blob
  return dataUrlToBlob(entry?.dataUrl || '')
}

function entryFile(entry) {
  const blob = entryBlob(entry)
  const type = entry.isPdf ? 'application/pdf' : (blob.type || 'image/jpeg')
  const fallback = entry.isPdf ? 'receipt.pdf' : 'receipt.jpg'
  return new File([blob], entry.fileName || fallback, { type })
}

function queueMetaOf(task) {
  return {
    queueId: task.queueId,
    kind: task.kind,
    fileName: task.fileName || '',
    clientBatchId: task.clientBatchId || '',
    clientPdfKey: task.clientPdfKey || '',
    imageCount: task.kind === 'image'
      ? Math.max(1, task.entries?.length || task.imageCount || 0)
      : 1,
    status: task.status || 'QUEUED',
    splitId: task.splitId || '',
    createdAt: Number(task.createdAt) || 0,
  }
}

function persistState() {
  try {
    if (!batchJobs.value.length && !batchItems.value.length && !pendingQueue.value.length) {
      localStorage.removeItem(STORAGE_KEY)
      return
    }
    const jobs = batchJobs.value.map((job) => ({
      jobId: job.jobId,
      kind: job.kind,
      splitId: job.splitId || '',
      clientBatchId: job.clientBatchId || '',
      status: job.status || 'PENDING',
      error: job.error || '',
      totalMs: job.totalMs ?? null,
      pollFailures: Number(job.pollFailures) || 0,
      splitDeleted: job.splitDeleted === true,
    }))
    const items = batchItems.value.map((item) => ({
      key: item.key,
      jobId: item.jobId,
      jobKind: item.jobKind,
      index: item.index,
      clientKey: item.clientKey || '',
      fileName: item.fileName || '',
      status: item.status || 'PENDING',
      merchant: item.merchant || '',
      date: item.date || '',
      totalAmount: item.totalAmount ?? null,
      reviewStatus: item.reviewStatus || '',
      error: item.error || '',
      saveStatus: item.saveStatus === 'saving' ? 'idle' : (item.saveStatus || 'idle'),
      saveError: item.saveError || '',
      duplicate: item.duplicate === true,
      requestIdConflict: item.requestIdConflict === true,
      requestId: item.requestId || '',
      receiptId: item.receiptId || '',
      receiptStatus: item.receiptStatus || '',
    }))
    const queue = pendingQueue.value.map(queueMetaOf)
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ jobs, items, queue }))
  } catch {
    /* 本地恢复信息写入失败不影响当前识别流程 */
  }
}

function restoreState() {
  restoredWhileSubmitting = false
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (!raw) return false
    const rawJobs = Array.isArray(raw.jobs) ? raw.jobs : []
    const rawItems = Array.isArray(raw.items) ? raw.items : []
    const rawQueue = Array.isArray(raw.queue) ? raw.queue : []
    if (!rawJobs.length && !rawItems.length && !rawQueue.length) return false
    batchJobs.value = rawJobs.map((job) => ({
      jobId: job.jobId,
      kind: job.kind === 'pdf' ? 'pdf' : 'image',
      splitId: job.splitId || '',
      clientBatchId: job.clientBatchId || '',
      status: String(job.status || 'PENDING').toUpperCase(),
      error: job.error || '',
      totalMs: job.totalMs ?? null,
      pollFailures: Number(job.pollFailures) || 0,
      splitDeleted: job.splitDeleted === true,
    }))
    batchItems.value = rawItems.map((item) => ({
      ...item,
      status: String(item.status || 'PENDING').toUpperCase(),
      saveStatus: item.saveStatus === 'saving' ? 'idle' : (item.saveStatus || 'idle'),
      requestIdConflict: item.requestIdConflict === true,
      saving: false,
    }))
    pendingQueue.value = rawQueue.map((task) => {
      if (String(task.status || '').toUpperCase() === 'SUBMITTING') {
        restoredWhileSubmitting = true
      }
      return {
        queueId: task.queueId,
        kind: task.kind === 'pdf' ? 'pdf' : 'image',
        fileName: task.fileName || '',
        clientBatchId: task.clientBatchId || '',
        clientPdfKey: task.clientPdfKey || '',
        imageCount: Number(task.imageCount) || 0,
        status: 'QUEUED',
        error: '',
        splitId: task.splitId || '',
        createdAt: Number(task.createdAt) || 0,
        entries: [],
        blob: null,
      }
    })
    return true
  } catch {
    localStorage.removeItem(STORAGE_KEY)
    return false
  }
}

function normalizeStoredTask(stored, meta = {}) {
  if (!stored) return null
  const kind = stored.kind === 'pdf' || meta.kind === 'pdf' ? 'pdf' : 'image'
  const createdAt = Number(stored.createdAt ?? meta.createdAt) || 0
  if (kind === 'image') {
    const entries = (Array.isArray(stored.entries) ? stored.entries : [])
      .filter((entry) => entry?.clientKey && entry?.blob instanceof Blob)
    if (!entries.length) return null
    return {
      queueId: stored.queueId || meta.queueId,
      kind: 'image',
      fileName: stored.fileName || meta.fileName || `图片批次（${entries.length}张）`,
      clientBatchId: stored.clientBatchId || meta.clientBatchId || '',
      imageCount: entries.length,
      status: 'QUEUED',
      error: '',
      splitId: '',
      createdAt,
      entries: entries.map((entry) => ({
        clientKey: entry.clientKey,
        fileName: entry.fileName || 'receipt.jpg',
        blob: entry.blob,
      })),
    }
  }
  const blob = stored.blob instanceof Blob ? stored.blob : null
  const splitId = stored.splitId || meta.splitId || ''
  const clientPdfKey = stored.clientPdfKey || meta.clientPdfKey || ''
  const clientBatchId = stored.clientBatchId || meta.clientBatchId || ''
  if ((!blob && !splitId) || !clientPdfKey || !clientBatchId) return null
  return {
    queueId: stored.queueId || meta.queueId,
    kind: 'pdf',
    fileName: stored.fileName || meta.fileName || 'receipt.pdf',
    clientPdfKey,
    clientBatchId,
    blob,
    splitId,
    status: 'QUEUED',
    error: '',
    createdAt,
  }
}

async function hydratePendingQueue() {
  const hadMeta = pendingQueue.value.length > 0
  const ids = hadMeta ? pendingQueue.value.map((task) => task.queueId) : null
  let stored = []
  try {
    stored = await loadQueueTasks(ids)
  } catch {
    if (hadMeta) showToast('无法读取本地待识别文件，请重新添加')
    return
  }

  const byId = new Map(stored.map((task) => [task.queueId, task]))
  if (!hadMeta) {
    pendingQueue.value = stored
      .map((task) => normalizeStoredTask(task))
      .filter(Boolean)
      .sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0))
  } else {
    const submittedClientIds = new Set(
      batchJobs.value.map((job) => job.clientBatchId).filter(Boolean),
    )
    const restored = []
    for (const meta of pendingQueue.value) {
      if (submittedClientIds.has(meta.clientBatchId)) continue
      const task = normalizeStoredTask(byId.get(meta.queueId) || meta, meta)
      if (task) restored.push(task)
      else addLocalFailure(meta.fileName || '排队票据', '本地待识别文件已丢失，请重新添加')
    }
    pendingQueue.value = restored
  }

  const submittedClientIds = new Set(
    batchJobs.value.map((job) => job.clientBatchId).filter(Boolean),
  )
  pendingQueue.value = pendingQueue.value.filter((task) => (
    !submittedClientIds.has(task.clientBatchId)
  ))
  persistState()
}

function addBatchItem(seed) {
  const key = seed.key || `${seed.jobId}:${seed.index}`
  if (batchItems.value.some((item) => item.key === key)) return
  batchItems.value.push({
    key,
    jobId: seed.jobId,
    jobKind: seed.jobKind || '',
    index: seed.index ?? null,
    clientKey: seed.clientKey || '',
    fileName: seed.fileName || '',
    status: String(seed.status || 'PENDING').toUpperCase(),
    merchant: seed.merchant || '',
    date: seed.date || '',
    totalAmount: seed.totalAmount ?? null,
    reviewStatus: seed.reviewStatus || '',
    error: seed.error || '',
    saveStatus: 'idle',
    saveError: '',
    duplicate: false,
    requestIdConflict: false,
    requestId: '',
    receiptId: '',
    receiptStatus: '',
    saving: false,
  })
}

function addLocalFailure(fileName, error) {
  const key = `local:${Date.now().toString(36)}:${randomToken(4)}`
  addBatchItem({
    key,
    jobId: 'local',
    jobKind: 'local',
    index: null,
    fileName,
    status: 'FAILED',
    error: error || '提交失败',
  })
}

function registerJob({ jobId, kind, splitId = '', clientBatchId = '' }, accepted = [], rejected = [], entries = [], fileName = '') {
  if (!batchJobs.value.some((job) => job.jobId === jobId)) {
    batchJobs.value.push({
      jobId,
      kind,
      splitId,
      clientBatchId,
      status: 'PENDING',
      error: '',
      totalMs: null,
      pollFailures: 0,
      splitDeleted: false,
    })
  }
  const entryByClientKey = new Map(entries.map((entry) => [entry.clientKey, entry]))
  for (const item of accepted) {
    const entry = entryByClientKey.get(item.clientKey)
    addBatchItem({
      key: `${jobId}:${item.index}`,
      jobId,
      jobKind: kind,
      index: item.index,
      clientKey: item.clientKey,
      fileName: fileName || entry?.fileName || `票据${item.index}`,
      status: 'PENDING',
    })
  }
  for (const item of rejected) {
    addBatchItem({
      key: `${jobId}:rejected:${item.clientKey}`,
      jobId,
      jobKind: kind,
      index: null,
      clientKey: item.clientKey,
      fileName: item.fileName || `票据`,
      status: 'FAILED',
      error: item.reason || '文件被拒绝',
    })
  }
}

function mergeJobItems(job, summaries) {
  for (const summary of summaries) {
    const index = summary.index
    const key = `${job.jobId}:${index}`
    let item = batchItems.value.find((entry) => entry.key === key)
    if (!item) {
      addBatchItem({
        key,
        jobId: job.jobId,
        jobKind: job.kind,
        index,
        clientKey: summary.client_key || summary.clientKey || '',
        fileName: summary.file_name || summary.fileName || `票据${index}`,
        status: summary.status,
      })
      item = batchItems.value.find((entry) => entry.key === key)
    }
    if (!item) continue
    item.status = String(summary.status || item.status || 'PENDING').toUpperCase()
    item.clientKey = summary.client_key || summary.clientKey || item.clientKey
    item.fileName = summary.file_name || summary.fileName || item.fileName
    item.merchant = summary.merchant || item.merchant
    item.date = summary.date || item.date
    item.totalAmount = summary.total_amount ?? summary.totalAmount ?? item.totalAmount
    item.reviewStatus = summary.review_status || summary.reviewStatus || item.reviewStatus
    item.error = summary.error || ''
  }
}

function fillTerminalItems(job) {
  for (const item of batchItems.value) {
    if (item.jobId !== job.jobId || item.index == null) continue
    if (['SUCCESS', 'FAILED', 'CANCELLED'].includes(item.status)) continue
    item.status = job.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED'
    item.error = item.error || job.error || '未返回识别结果'
  }
}

async function onPickImage(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  if (!files.length) return

  const remain = BATCH_LIMIT - images.value.length
  if (remain <= 0) return showToast(`批量上限：最多${BATCH_LIMIT}张`)
  if (files.length > remain) showToast(`超出上限已截取前${remain}张（最多${BATCH_LIMIT}张）`)

  const picked = []
  for (const file of files.slice(0, remain)) {
    if (!isAcceptedFile(file)) {
      showToast(`${file.name} 格式不支持（仅支持 jpg / png / bmp / pdf）`)
      continue
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast(`${file.name} 超过 10MB，请压缩后再传`)
      continue
    }
    picked.push(file)
  }
  if (!picked.length) return

  const results = []
  for (const file of picked) {
    if (isPdfFile(file)) {
      results.push({
        blob: file,
        fileName: file.name || 'receipt.pdf',
        isPdf: true,
        clientKey: makeClientKey('pdf'),
        clientPdfKey: makeClientKey('pdfkey'),
        clientBatchId: makeBatchId('pdf'),
        splitId: '',
      })
      continue
    }
    const { dataUrl } = await fileToCompressedWithHash(file, 1280, 0.85)
    results.push({
      dataUrl,
      fileName: imageFileName(file),
      isPdf: false,
      clientKey: makeClientKey('img'),
      splitId: '',
    })
  }
  images.value.push(...results)
  showToast(`已添加${results.length}张（共${images.value.length}张）`)
}

function removeImage(index) {
  images.value.splice(index, 1)
}

function taskLabel(task) {
  if (!task) return '票据'
  if (task.kind === 'image') {
    const count = task.entries?.length || task.imageCount || 0
    return task.fileName || `图片批次（${count}张）`
  }
  return task.fileName || 'receipt.pdf'
}

function taskStatusText(task) {
  return task?.status === 'SUBMITTING' ? '提交中…' : '排队中'
}

function canRemoveQueuedTask(task) {
  return Boolean(task) && task.status !== 'SUBMITTING'
}

function removePendingTask(queueId) {
  const index = pendingQueue.value.findIndex((task) => task.queueId === queueId)
  if (index >= 0) pendingQueue.value.splice(index, 1)
}

async function removeQueuedTask(queueId) {
  const task = pendingQueue.value.find((entry) => entry.queueId === queueId)
  if (!task || task.status === 'SUBMITTING') return
  removePendingTask(queueId)
  persistState()
  try {
    await deleteQueueTask(queueId)
  } catch {
    /* 本地删除失败不影响当前队列 */
  }
  if (!hasBatchWork.value && pageActive) {
    localStorage.removeItem(STORAGE_KEY)
  }
}

async function submitImageTask(task) {
  const entries = Array.isArray(task.entries) ? task.entries : []
  if (!entries.length) throw new Error('待识别的图片文件已丢失')
  const files = entries.map(entryFile)
  const clientKeys = entries.map((entry) => entry.clientKey)
  const result = await api.submitRecognitionBatch(files, {
    clientKeys,
    clientBatchId: task.clientBatchId,
  })
  if (!result?.jobId) throw new Error('图片批量识别未返回任务编号')
  return { result, entries }
}

async function submitPdfTask(task) {
  let splitId = task.splitId || ''
  if (!splitId) {
    if (!task.blob) throw new Error('待识别的PDF文件已丢失')
    const file = entryFile({ blob: task.blob, isPdf: true, fileName: task.fileName })
    const split = await api.splitPdf(file, { fileName: task.fileName, crop: 'true' })
    if (!split?.splitId) throw new Error('PDF 拆页失败')
    splitId = split.splitId
    task.splitId = splitId
    persistState()
    try {
      await saveQueueTasks([task])
    } catch {
      /* 拆页编号写入失败时仍沿用内存中的任务状态 */
    }
  }
  const result = await api.submitPdfRecognition(null, {
    clientPdfKey: task.clientPdfKey,
    clientBatchId: task.clientBatchId,
    crop: 'true',
    splitId,
  })
  if (!result?.jobId) throw new Error('PDF 批量识别未返回任务编号')
  return { result, splitId }
}

async function processQueue() {
  if (queueProcessing.value || hasActiveJob.value || !pendingQueue.value.length) return
  queueProcessing.value = true
  const run = ++queueRun
  const failures = []
  try {
    while (run === queueRun && pendingQueue.value.length && !hasActiveJob.value) {
      const task = pendingQueue.value[0]
      task.status = 'SUBMITTING'
      task.error = ''
      persistState()
      try {
        if (task.kind === 'image') {
          const submitted = await submitImageTask(task)
          if (run !== queueRun) return
          registerJob({
            jobId: submitted.result.jobId,
            kind: 'image',
            clientBatchId: task.clientBatchId,
          }, submitted.result.accepted || [], submitted.result.rejected || [], submitted.entries)
        } else {
          const submitted = await submitPdfTask(task)
          if (run !== queueRun) return
          registerJob({
            jobId: submitted.result.jobId,
            kind: 'pdf',
            splitId: submitted.splitId,
            clientBatchId: task.clientBatchId,
          }, submitted.result.accepted || [], [], [], submitted.result.fileName || task.fileName)
        }
        persistState()
        try {
          await deleteQueueTask(task.queueId)
        } catch {
          /* 队列元数据已能防止重复恢复 */
        }
        if (run !== queueRun) return
        removePendingTask(task.queueId)
        persistState()
      } catch (e) {
        if (run !== queueRun) return
        const message = e?.message || '提交失败'
        if (task.kind === 'pdf' && task.splitId) {
          api.deletePdfSplit(task.splitId).catch(() => {})
        }
        failures.push(`${taskLabel(task)}：${message}`)
        addLocalFailure(taskLabel(task), message)
        removePendingTask(task.queueId)
        try {
          await deleteQueueTask(task.queueId)
        } catch {
          /* 本地删除失败不影响后续队列 */
        }
        persistState()
      }
    }
  } finally {
    queueProcessing.value = false
  }
  if (run !== queueRun) {
    if (pageActive && pendingQueue.value.length && !hasActiveJob.value) {
      setTimeout(processQueue, 0)
    }
    return
  }
  persistState()
  if (failures.length) {
    showToast(failures.length === 1 ? `提交失败：${failures[0]}` : `${failures.length} 项任务提交失败`)
  }
  if (!pageActive) return
  if (batchJobs.value.length) {
    pollJobs()
  } else if (pendingQueue.value.length) {
    processQueue()
  }
}

async function startBatch() {
  if (!images.value.length || submitting.value) return
  if (selectedImageBytes.value > MAX_IMAGE_BATCH_BYTES) {
    return showToast('图片合计超过 25MB，请分批提交')
  }
  const selected = images.value.slice()
  const imageEntries = selected.filter((entry) => !entry.isPdf)
  const pdfEntries = selected.filter((entry) => entry.isPdf)
  submitting.value = true
  let added = false
  try {
    const tasks = []
    if (imageEntries.length) {
      tasks.push({
        queueId: makeBatchId('queue-img'),
        kind: 'image',
        fileName: `图片批次（${imageEntries.length}张）`,
        clientBatchId: makeBatchId('img'),
        imageCount: imageEntries.length,
        entries: imageEntries.map((entry) => ({
          clientKey: entry.clientKey,
          fileName: entry.fileName,
          blob: dataUrlToBlob(entry.dataUrl),
        })),
        status: 'QUEUED',
        error: '',
        splitId: '',
        createdAt: Date.now(),
      })
    }
    for (const entry of pdfEntries) {
      tasks.push({
        queueId: makeBatchId('queue-pdf'),
        kind: 'pdf',
        fileName: entry.fileName,
        clientPdfKey: entry.clientPdfKey,
        clientBatchId: entry.clientBatchId,
        blob: entry.blob || dataUrlToBlob(entry.dataUrl),
        splitId: '',
        status: 'QUEUED',
        error: '',
        createdAt: Date.now(),
      })
    }
    pendingQueue.value.push(...tasks)
    images.value = []
    persistState()
    let storageFailed = false
    try {
      await saveQueueTasks(tasks)
    } catch {
      storageFailed = true
    }
    const parts = []
    if (imageEntries.length) parts.push(`图片 ${imageEntries.length} 张`)
    if (pdfEntries.length) parts.push(`PDF ${pdfEntries.length} 份`)
    showToast(storageFailed
      ? '已加入识别队列，但浏览器无法保存刷新恢复信息'
      : `已加入识别队列（${parts.join('、')}），将按顺序自动提交`)
    added = true
  } finally {
    submitting.value = false
    persistState()
  }
  if (added) processQueue()
}

function stableRequestId(item) {
  const jobPart = String(item.jobId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(-40)
  return `b-${jobPart}-${item.index}`.slice(0, 64)
}

async function saveItem(item, job, { confirmDuplicate = false } = {}) {
  if (!item || item.saving || item.saveStatus === 'saved') return
  item.saving = true
  item.saveStatus = 'saving'
  if (!item.requestId) item.requestId = stableRequestId(item)
  const requestId = item.requestId
  try {
    let payload = payloadCache.get(item.key)
    if (!payload) {
      const result = await api.getRecognitionBatchItem(item.jobId, item.index)
      const draft = recognitionToDraft(result, {
        splitId: job?.kind === 'pdf' ? job.splitId : null,
        page: job?.kind === 'pdf' ? item.index : null,
      })
      payload = receiptDraftToSavePayload({
        ...draft,
        autoConfirm: false,
        sourceImageToken: draft.sourceImageToken,
      })
      payloadCache.set(item.key, payload)
      if (!item.merchant && draft.merchantName) item.merchant = draft.merchantName
      if (!item.date && draft.date) item.date = draft.date
      if (item.totalAmount == null && draft.total != null) item.totalAmount = draft.total
    }
    if (confirmDuplicate) {
      payload = { ...payload, confirm_duplicate: true }
      payloadCache.set(item.key, payload)
    }
    const saved = await api.saveRecognizedReceipt(payload, { requestId })
    item.receiptId = saved?.receiptId ? String(saved.receiptId) : ''
    item.receiptStatus = String(saved?.receiptStatus || 'PENDING').toUpperCase()
    item.saveStatus = 'saved'
    item.saveError = ''
    item.duplicate = false
    item.requestIdConflict = false
  } catch (e) {
    const conflict = isRequestIdConflict(e)
    item.saveStatus = 'failed'
    item.requestIdConflict = conflict
    item.duplicate = !conflict && isDuplicateInvoiceError(e)
    item.saveError = conflict ? '上次保存可能已入库，请核对' : (e?.message || '保存失败')
  } finally {
    item.saving = false
    persistState()
  }
}

async function saveSuccessfulItems(job, run) {
  const items = batchItems.value.filter((item) => (
    item.jobId === job.jobId &&
    item.status === 'SUCCESS' &&
    item.saveStatus !== 'saved' &&
    item.saveStatus !== 'failed'
  ))
  for (const item of items) {
    if (run !== pollRun) return
    await saveItem(item, job)
  }
}

function cleanupFinishedSplits() {
  for (const job of batchJobs.value) {
    if (job.kind !== 'pdf' || !job.splitId || job.splitDeleted || !isRecognitionTerminal(job.status)) continue
    const unresolved = batchItems.value.some((item) => (
      item.jobId === job.jobId && item.status === 'SUCCESS' && item.saveStatus !== 'saved'
    ))
    if (unresolved) continue
    job.splitDeleted = true
    api.deletePdfSplit(job.splitId).catch(() => {
      job.splitDeleted = false
    })
  }
}

function hasPollableJob() {
  return batchJobs.value.some((job) => (
    !isRecognitionTerminal(job.status) ||
    batchItems.value.some((item) => (
      item.jobId === job.jobId &&
      item.status === 'SUCCESS' &&
      (item.saveStatus === 'idle' || item.saveStatus === 'saving')
    ))
  ))
}

async function pollJobs() {
  clearTimeout(timer)
  timer = null
  if (!batchJobs.value.length) {
    polling.value = false
    if (pageActive && pendingQueue.value.length) processQueue()
    return
  }
  const run = ++pollRun
  polling.value = true
  let needMore = false
  const jobsToPoll = batchJobs.value.filter((job) => (
    !isRecognitionTerminal(job.status) ||
    batchItems.value.some((item) => (
      item.jobId === job.jobId &&
      item.status === 'SUCCESS' &&
      (item.saveStatus === 'idle' || item.saveStatus === 'saving')
    ))
  ))
  for (const job of jobsToPoll) {
    if (run !== pollRun) return
    try {
      const status = await api.getRecognitionBatch(job.jobId)
      if (run !== pollRun) return
      job.pollFailures = 0
      job.error = ''
      job.status = String(status?.status || job.status || 'PENDING').toUpperCase()
      job.totalMs = status?.total_ms ?? status?.totalMs ?? job.totalMs ?? null
      mergeJobItems(job, Array.isArray(status?.items) ? status.items : [])
      if (isRecognitionTerminal(job.status)) {
        fillTerminalItems(job)
        await saveSuccessfulItems(job, run)
      } else {
        needMore = true
      }
    } catch (e) {
      if (run !== pollRun) return
      job.pollFailures = (Number(job.pollFailures) || 0) + 1
      job.error = e?.message || '进度查询失败'
      const gone = /不存在|过期|404/.test(job.error)
      if (!gone && job.pollFailures < 3) needMore = true
      else {
        job.status = 'FAILED'
        fillTerminalItems(job)
        await saveSuccessfulItems(job, run)
      }
    }
  }
  if (run !== pollRun) return
  persistState()
  await receiptStore.fetchReceipts(true).catch(() => {})
  if (run !== pollRun) return
  cleanupFinishedSplits()
  persistState()
  polling.value = false
  if (!pageActive) return
  if (hasActiveJob.value || needMore) {
    timer = setTimeout(pollJobs, 2000)
    return
  }
  if (pendingQueue.value.length) {
    await processQueue()
    return
  }
  if (hasPendingSave.value) {
    timer = setTimeout(pollJobs, 2000)
    return
  }
  if (failedCount.value) showToast(`识别处理完成，${failedCount.value} 张需处理`)
  else showToast('识别完成，票据已入库待确认')
}

async function retrySave(item) {
  const job = batchJobs.value.find((entry) => entry.jobId === item.jobId)
  await saveItem(item, job, { confirmDuplicate: false })
  cleanupFinishedSplits()
  persistState()
  if (item.saveStatus === 'saved') receiptStore.fetchReceipts(true).catch(() => {})
}

async function conflictResave(item) {
  try {
    await showConfirmDialog({
      title: '确认重新保存',
      message: '该保存请求之前已处理过。请先到票据库刷新核对，确认这笔票据没有入库后再重新保存。',
      confirmButtonText: '确认未入库，重新保存',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  const job = batchJobs.value.find((entry) => entry.jobId === item.jobId)
  item.requestId = newRequestId()
  item.requestIdConflict = false
  persistState()
  await saveItem(item, job, { confirmDuplicate: false })
  cleanupFinishedSplits()
  persistState()
  if (item.saveStatus === 'saved') receiptStore.fetchReceipts(true).catch(() => {})
}

async function forceSave(item) {
  try {
    await showConfirmDialog({
      title: '发票号码已存在',
      message: '当前账号下已有相同发票号码的票据，是否仍要保存？',
      confirmButtonText: '继续保存',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  const job = batchJobs.value.find((entry) => entry.jobId === item.jobId)
  await saveItem(item, job, { confirmDuplicate: true })
  cleanupFinishedSplits()
  persistState()
  if (item.saveStatus === 'saved') receiptStore.fetchReceipts(true).catch(() => {})
}

function canRetrySave(item) {
  return item.status === 'SUCCESS' && item.saveStatus === 'failed' && !item.saving
}

function itemLabel(item) {
  const base = item.fileName || (item.index != null ? `第${item.index}张` : '票据')
  if (item.merchant && item.totalAmount != null) return `${base} · ${item.merchant} · ${item.totalAmount}`
  if (item.merchant) return `${base} · ${item.merchant}`
  return base
}

function itemStatusText(item) {
  if (item.saveStatus === 'saved') return item.receiptStatus === 'PENDING' ? '已入库待确认' : '已入库'
  if (item.saveStatus === 'saving') return '保存中…'
  if (item.saveStatus === 'failed') {
    if (item.requestIdConflict) return item.saveError || '上次保存可能已入库，请核对'
    return item.duplicate ? '发票号重复' : `保存失败：${item.saveError || '请重试'}`
  }
  const status = String(item.status || '').toUpperCase()
  if (status === 'SUCCESS') return '识别成功，待入库'
  if (status === 'FAILED') return item.error || '识别失败'
  if (status === 'CANCELLED') return '已取消'
  if (status === 'RUNNING') return '识别中'
  return '排队中'
}

function itemStatusColor(item) {
  if (item.saveStatus === 'saved') return 'var(--success)'
  if (
    item.saveStatus === 'failed' ||
    item.status === 'FAILED' ||
    item.status === 'CANCELLED'
  ) return 'var(--danger)'
  return 'var(--text-secondary)'
}

async function cancelCurrentBatch() {
  if (cancelling.value) return
  const active = batchJobs.value.filter((job) => !isRecognitionTerminal(job.status))
  if (!active.length) return
  try {
    await showConfirmDialog({
      title: '取消本批次？',
      message: pendingQueue.value.length
        ? '当前批次会尽快取消，排队中的任务会继续自动提交。'
        : '当前批次会尽快取消，已经完成的识别结果会保留。',
      confirmButtonText: '取消批次',
      cancelButtonText: '再等等',
    })
  } catch {
    return
  }
  cancelling.value = true
  try {
    const results = await Promise.allSettled(active.map((job) => api.cancelRecognitionBatch(job.jobId)))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) showToast(failed.reason?.message || '部分任务取消失败')
    else showToast('已取消尚未开始的票据')
    if (pageActive) await pollJobs()
  } finally {
    cancelling.value = false
  }
}

async function resetBatch() {
  if (hasActiveJob.value || hasPendingSave.value || pendingQueue.value.length) {
    try {
      await showConfirmDialog({
        title: '结束当前批次？',
        message: '未完成、排队中或尚未入库的任务将全部清除，确认后开始新一批。',
        confirmButtonText: '重新开始',
        cancelButtonText: '取消',
      })
    } catch {
      return
    }
  }
  clearTimeout(timer)
  timer = null
  pollRun += 1
  queueRun += 1
  polling.value = false
  const jobs = batchJobs.value.slice()
  await Promise.allSettled(jobs
    .filter((job) => job.kind !== 'local' && !isRecognitionTerminal(job.status))
    .map((job) => api.cancelRecognitionBatch(job.jobId)))
  await Promise.allSettled(jobs
    .filter((job) => job.kind === 'pdf' && job.splitId && !job.splitDeleted)
    .map((job) => api.deletePdfSplit(job.splitId)))
  try {
    await clearQueueTasks()
  } catch {
    /* 浏览器不支持本地队列时忽略 */
  }
  batchJobs.value = []
  batchItems.value = []
  pendingQueue.value = []
  images.value = []
  payloadCache.clear()
  localStorage.removeItem(STORAGE_KEY)
}

async function recoverLatestBatch() {
  try {
    const latest = await api.getLatestRecognitionBatch()
    if (!latest?.jobId) return false
    const kind = String(latest.jobId).startsWith('pb-') ? 'pdf' : 'image'
    let job = batchJobs.value.find((entry) => entry.jobId === latest.jobId)
    if (!job) {
      registerJob({ jobId: latest.jobId, kind })
      job = batchJobs.value.find((entry) => entry.jobId === latest.jobId)
    }
    if (!job) return false
    job.status = String(latest.status || 'PENDING').toUpperCase()
    job.totalMs = latest.total_ms ?? latest.totalMs ?? null
    mergeJobItems(job, Array.isArray(latest.items) ? latest.items : [])
    persistState()
    return true
  } catch {
    return false
  }
}

async function initBatch() {
  restoreState()
  await hydratePendingQueue()
  if (!pageActive) return
  if (hasActiveJob.value) {
    showToast('已恢复上次未完成的批量识别')
    pollJobs()
    return
  }
  if (restoredWhileSubmitting && pendingQueue.value.length) {
    showToast('已恢复等待提交的识别任务')
    processQueue()
    return
  }
  if (!batchJobs.value.length) {
    const recovered = await recoverLatestBatch()
    if (!pageActive) return
    if (recovered) {
      showToast('已恢复最近未完成的批量识别')
      pollJobs()
      return
    }
  }
  if (pendingQueue.value.length) {
    showToast('已恢复排队中的识别任务')
    processQueue()
    return
  }
  if (batchJobs.value.length) {
    cleanupFinishedSplits()
    persistState()
    if (hasPollableJob()) pollJobs()
  }
}

onMounted(() => {
  pageActive = true
  initBatch()
})
onUnmounted(() => {
  pageActive = false
  clearTimeout(timer)
  pollRun += 1
  queueRun += 1
  polling.value = false
  persistState()
})
</script>

<template>
  <div>
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>批量录入票据</h1>
    </div>

    <div class="page-body">
      <!-- 提交后：显示进度，可随时离开 -->
      <template v-if="hasBatchWork">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <div style="font-weight:700" class="tnum">{{ batchNo }}</div>
            <span class="badge" :class="finished ? (failedCount ? 'badge-warning' : 'badge-success') : 'badge-warning'">
              {{ batchStateText }}
            </span>
          </div>

          <div class="progress-track">
            <div class="progress-fill" :style="{ width: percent + '%' }"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-secondary);margin-top:6px">
            <span>已入库 {{ savedCount }} / {{ total }}</span>
            <span v-if="pendingQueue.length" style="color:var(--text-secondary)">排队 {{ pendingQueue.length }}</span>
            <span v-else-if="failedCount" style="color:var(--danger)">异常 {{ failedCount }}</span>
          </div>
          <!-- 批次耗时取识别服务统计，不用 HTTP 请求耗时 -->
          <div v-if="totalMs" style="font-size:11px;color:var(--text-tertiary);margin-top:4px">
            识别耗时 {{ (totalMs / 1000).toFixed(1) }} 秒
          </div>

          <div v-if="batchItems.length || pendingQueue.length" style="margin-top:12px;max-height:40vh;overflow-y:auto">
            <div
              v-for="it in batchItems"
              :key="it.key"
              style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:7px 0;border-bottom:1px solid var(--border-light)"
            >
              <span class="tnum" style="min-width:0;overflow:hidden;text-overflow:ellipsis">
                {{ itemLabel(it) }}
              </span>
              <span style="display:flex;align-items:center;gap:6px;flex-shrink:0">
                <span :style="{ color: itemStatusColor(it) }">
                  {{ itemStatusText(it) }}
                </span>
                <button
                  v-if="canRetrySave(it)"
                  class="btn btn-sm btn-outline"
                  type="button"
                  :disabled="it.saving"
                  @click="it.requestIdConflict ? conflictResave(it) : (it.duplicate ? forceSave(it) : retrySave(it))"
                >
                  {{ it.requestIdConflict ? '重新保存' : (it.duplicate ? '仍要保存' : '重试保存') }}
                </button>
              </span>
            </div>
            <div
              v-for="task in pendingQueue"
              :key="task.queueId"
              style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:7px 0;border-bottom:1px solid var(--border-light)"
            >
              <span class="tnum" style="min-width:0;overflow:hidden;text-overflow:ellipsis">
                {{ taskLabel(task) }}
              </span>
              <span style="display:flex;align-items:center;gap:6px;flex-shrink:0">
                <span style="color:var(--text-secondary)">{{ taskStatusText(task) }}</span>
                <button
                  v-if="canRemoveQueuedTask(task)"
                  class="btn btn-sm btn-outline"
                  type="button"
                  @click="removeQueuedTask(task.queueId)"
                >
                  移除
                </button>
              </span>
            </div>
          </div>

          <div class="upload-actions" style="margin-top:14px">
            <button
              v-if="hasActiveJob"
              class="btn btn-outline"
              :disabled="cancelling"
              @click="cancelCurrentBatch"
            >{{ cancelling ? '取消中…' : '取消当前批次' }}</button>
            <button class="btn btn-primary" @click="router.push('/receipts')">去票据库确认</button>
          </div>
          <button class="btn btn-outline" style="width:100%;margin-top:10px" type="button" @click="resetBatch">
            再传一批
          </button>
        </div>

        <div class="card text-center text-secondary" style="padding:10px;font-size:12px">
          💡 多份 PDF 会依次提交；识别完成后自动写入票夹并标记为“待确认”，可离开本页，再次进入会自动恢复
        </div>
      </template>

      <!-- 提交前：选择票据 -->
      <template v-else>
        <div class="card">
          <div class="form-hint" style="margin:0">
            国家、币种和消费类型由识别自动判定；识别完成后自动入库为“待确认”，可到票据库继续核对。
          </div>
        </div>

        <div class="card">
          <label class="form-label">票据图片 / PDF（每张=一张独立票据）</label>
          <div v-if="!images.length" class="upload-zone" @click="$refs.fileInput.click()">
            <span class="upload-icon">📷</span>
            <div class="upload-text">批量拍照或上传多张票据</div>
            <div class="upload-hint">支持 JPG / PNG / BMP / PDF，单个文件最大10MB</div>
            <div class="upload-hint">一次最多{{ BATCH_LIMIT }}张，提交后可离开页面</div>
            <div class="upload-hint">多份 PDF 会按顺序逐份识别；长票分段拍摄请用「录入票据」</div>
          </div>
          <!-- 票据缩略图（横滑，可删除/追加） -->
          <div v-else class="seg-list">
            <div v-for="(img, i) in images" :key="i" class="seg-item">
              <div v-if="img.isPdf" class="seg-pdf">PDF</div>
              <img v-else :src="img.dataUrl" :alt="img.fileName || `票据${i + 1}`">
              <span class="seg-idx">{{ i + 1 }}</span>
              <button class="seg-del" type="button" @click="removeImage(i)">✕</button>
            </div>
            <button v-if="images.length < BATCH_LIMIT" class="seg-add" type="button" @click="$refs.fileInput.click()">＋</button>
          </div>
          <!-- 不设 capture：手机上会弹出“拍照 / 相册 / 文件”选择，而不是直接强制打开相机 -->
          <input ref="fileInput" type="file" accept="image/*,.pdf" multiple class="hidden" @change="onPickImage">
        </div>

        <button class="btn btn-primary btn-lg" :disabled="!images.length || submitting" @click="startBatch">
          {{ submitting ? '提交中…' : `提交批量识别（${images.length}张）` }}
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 缩略图列表（横滑，可删除/追加）——与单票录入同款交互 */
.seg-list {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  padding: 6px 2px 8px;
}
.seg-item { position: relative; flex: 0 0 84px; }
.seg-item img {
  width: 84px; height: 84px; object-fit: cover; display: block;
  border-radius: var(--radius-sm); border: 1px solid var(--border-light);
}
.seg-idx {
  position: absolute; left: 4px; bottom: 4px;
  width: 17px; height: 17px; border-radius: 50%;
  background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 10px;
  display: flex; align-items: center; justify-content: center;
}
.seg-del {
  position: absolute; top: -7px; right: -7px;
  width: 19px; height: 19px; border-radius: 50%; border: none;
  background: rgba(0, 0, 0, 0.6); color: #fff; font-size: 11px; line-height: 1;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
}
.seg-add {
  flex: 0 0 84px; height: 84px;
  border: 1.5px dashed var(--border-light); border-radius: var(--radius-sm);
  background: none; color: var(--text-tertiary); font-size: 24px; cursor: pointer;
}

/* PDF 用文字块占位，img 标签渲染不了 PDF */
.seg-pdf {
  width: 84px; height: 84px; display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-sm); border: 1px solid var(--border-light);
  background: #f5f7fa; color: var(--text-secondary);
  font-size: 13px; font-weight: 700; letter-spacing: 1px;
}

/* 批次进度条 */
.progress-track {
  height: 6px;
  border-radius: 3px;
  background: var(--border-light);
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: var(--primary);
  transition: width 0.3s ease;
}

/* 选择型输入框（下拉箭头视觉） */
.picker-input {
  padding-right: 34px;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%239ca3af' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  cursor: pointer;
}
/* 未选择时用浅色占位文案，和已选状态区分 */
.picker-input.placeholder {
  color: var(--text-tertiary);
}
</style>
