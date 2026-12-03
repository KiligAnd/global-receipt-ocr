import { defineStore } from 'pinia'
import { api } from '@/services/api'
import { useReceiptStore } from './receipt'

// 费用清单store：确认导出=服务端事务级联锁定票据+下载Excel，完成后刷新票据缓存
export const useExpenseListStore = defineStore('expenseList', {
  state: () => ({
    lists: [],
    loaded: false,
  }),
  actions: {
    async fetchLists(force = false) {
      if (this.loaded && !force) return
      this.lists = await api.listLists()
      this.loaded = true
    },
    async createList(payload) {
      const list = await api.createList(payload)
      this.lists.unshift(list)
      return list
    },
    // 确认导出：锁定票据+返回Excel文件；导出后拉取最新清单状态并刷新票据缓存（已使用置灰）
    async exportList(id) {
      const file = await api.exportList(id)
      const list = await api.getList(id)
      const i = this.lists.findIndex((l) => l.id === id)
      if (i >= 0) this.lists[i] = list
      await useReceiptStore().fetchReceipts(true)
      return file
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
