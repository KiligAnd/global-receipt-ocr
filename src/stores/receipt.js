import { defineStore } from 'pinia'
import { api } from '@/services/api'

// 票据store：状态机 pending→confirmed→used 由服务端管理，此处为缓存层
export const useReceiptStore = defineStore('receipt', {
  state: () => ({
    receipts: [],
    loaded: false,
    draft: null, // M2→M3 传递中的识别草稿（imageUrl + 识别结果）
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
    setDraft(d) {
      this.draft = d
    },
    // M3人工确认入库（编号由服务端生成 BR-108）
    async confirmDraft(form) {
      const receipt = await api.createReceipt(form)
      this.receipts.unshift(receipt)
      this.draft = null
      return receipt
    },
  },
})
