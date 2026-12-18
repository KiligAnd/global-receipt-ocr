import { defineStore } from 'pinia'
import { api } from '@/services/api'

// 票据store：状态机 queued→recognizing→pending→confirmed→used 由服务端管理，此处为缓存层
export const useReceiptStore = defineStore('receipt', {
  state: () => ({
    receipts: [],
    loaded: false,
    confirmId: null, // 当前确认核算的票据id（确认页加载目标）
    batchQueue: [], // 批量录入：待确认票据id队列（当前张在confirmId，其余排队）
    draft: null,
    draftQueue: [],
  }),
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
    },
    setDraftQueue(drafts) {
      const list = Array.isArray(drafts) ? drafts : []
      this.confirmId = null
      this.batchQueue = []
      this.draft = list[0] || null
      this.draftQueue = list.slice(1)
    },
    advanceDraft() {
      this.draft = this.draftQueue.shift() ?? null
      return this.draft
    },
    clearDraft() {
      this.draft = null
      this.draftQueue = []
    },
  },
})
