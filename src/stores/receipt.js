import { defineStore } from 'pinia'
import { api } from '@/services/api'
import { newRequestId } from '@/services/contract'

// 草稿只存在内存里，页面刷新就丢：PDF 多页确认到一半刷新，整队识别结果都得重来
// 这里落一份到 sessionStorage 做刷新恢复，保存幂等键跟着草稿一起持久化
const DRAFT_STORAGE_KEY = 'ocr_pending_drafts'

// 预览图是压缩后的 dataURL，体积大且能由 splitId / sourceImageToken 重新取，落盘时剔除
function draftForStorage(draft) {
  return { ...draft, imageUrl: null, imageUrls: [] }
}

function readStoredDrafts() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(DRAFT_STORAGE_KEY) || 'null')
    if (!Array.isArray(raw)) return []
    // 只恢复确认页能用的草稿，其他脏数据直接忽略
    return raw.filter((item) => item && item.draft === true)
  } catch {
    return []
  }
}

function writeStoredDrafts(draft, draftQueue) {
  try {
    const list = [draft, ...(draftQueue || [])].filter(Boolean).map(draftForStorage)
    if (!list.length) sessionStorage.removeItem(DRAFT_STORAGE_KEY)
    else sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(list))
  } catch {
    // 存储空间不足或浏览器禁用存储时忽略：内存里的草稿仍然可用
  }
}

// 票据store：状态机 queued→recognizing→pending→confirmed→used 由服务端管理，此处为缓存层
export const useReceiptStore = defineStore('receipt', {
  state: () => {
    const restoredDrafts = readStoredDrafts()
    return {
      receipts: [],
      loaded: false,
      confirmId: null, // 当前确认核算的票据id（确认页加载目标）
      batchQueue: [], // 批量录入：待确认票据id队列（当前张在confirmId，其余排队）
      draft: restoredDrafts[0] || null,
      draftQueue: restoredDrafts.slice(1),
    }
  },
  getters: {
    pendingCount: (s) => s.receipts.filter((r) => r.status === 'pending').length,
  },
  actions: {
    async fetchReceipts(force = false) {
      if (this.loaded && !force) return
      this.receipts = await api.listReceipts()
      this.loaded = true
    },
    // 单条覆盖（暂存/识别/确认后同步列表，避免整表重拉）
    applyReceipt(r) {
      const i = this.receipts.findIndex((x) => x.id === r.id)
      if (i >= 0) this.receipts.splice(i, 1, r)
      else this.receipts.unshift(r)
    },
    // 删除后本地移除（服务端已校验并删除）
    removeReceipt(id) {
      const i = this.receipts.findIndex((x) => x.id === id)
      if (i >= 0) this.receipts.splice(i, 1)
    },
    // 确认流程入口：单张（识别管线完成）
    startConfirm(id) {
      this.confirmId = id
      this.batchQueue = []
      this.draft = null
      this.draftQueue = []
      writeStoredDrafts(null, [])
    },
    // 批量确认：第1张进confirmId，其余排队
    startBatch(ids) {
      this.batchQueue = ids.slice(1)
      this.confirmId = ids[0]
    },
    // 批量推进：返回下一张id（队列空返回null并清空confirmId）
    advanceBatch() {
      this.confirmId = this.batchQueue.shift() ?? null
      return this.confirmId
    },
    setDraft(draft) {
      this.confirmId = null
      this.batchQueue = []
      this.draft = draft
      this.draftQueue = []
      writeStoredDrafts(draft, [])
    },
    setDraftQueue(drafts) {
      const list = Array.isArray(drafts) ? drafts : []
      this.confirmId = null
      this.batchQueue = []
      this.draft = list[0] || null
      this.draftQueue = list.slice(1)
      writeStoredDrafts(this.draft, this.draftQueue)
    },
    advanceDraft() {
      this.draft = this.draftQueue.shift() ?? null
      writeStoredDrafts(this.draft, this.draftQueue)
      return this.draft
    },
    clearDraft() {
      this.draft = null
      this.draftQueue = []
      writeStoredDrafts(null, [])
    },
    // 保存幂等键：同一次识别结果重试时必须复用同一个 requestId，否则会重复入库
    // 挂在草稿上并随草稿落盘，刷新后继续沿用
    ensureDraftRequestId() {
      if (!this.draft) return ''
      if (!this.draft.saveRequestId) {
        this.draft.saveRequestId = newRequestId()
        writeStoredDrafts(this.draft, this.draftQueue)
      }
      return this.draft.saveRequestId
    },
  },
})
