import { defineStore } from 'pinia'
import { api } from '@/services/api'
import { useReceiptStore } from './receipt'

// 费用清单store：打印=服务端事务级联锁定票据，完成后刷新票据缓存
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
    async printList(id) {
      const list = await api.printList(id)
      const i = this.lists.findIndex((l) => l.id === id)
      if (i >= 0) this.lists[i] = list
      // 级联锁定后刷新票据状态（已使用置灰）
      await useReceiptStore().fetchReceipts(true)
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
