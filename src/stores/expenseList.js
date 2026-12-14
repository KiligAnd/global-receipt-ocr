import { defineStore } from 'pinia'
import { api } from '@/services/api'
import { useReceiptStore } from './receipt'

// 费用清单store：清单列表只拉汇总，创建后回写本地缓存
export const useExpenseListStore = defineStore('expenseList', {
  state: () => ({
    lists: [],
    loaded: false,
  }),
  actions: {
    async fetchLists(force = false) {
      if (this.loaded && !force) return
      // 列表页只用汇总，不拉明细，避免清单多了以后响应过重
      this.lists = await api.listLists(true)
      this.loaded = true
    },
    async createList(payload) {
      const list = await api.createList(payload)
      this.lists.unshift(list)
      return list
    },
    // 演示重置：服务端清库重播，前端双store强制刷新
    async resetAll() {
      await api.resetDemo()
      this.loaded = false
      const rs = useReceiptStore()
      rs.loaded = false
      await Promise.all([this.fetchLists(true), rs.fetchReceipts(true)])
    },
  },
})
