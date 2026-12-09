import { defineStore } from 'pinia'
import { api } from '@/services/api'

// 行程store：归集桶列表缓存（详情走api.getTrip按需拉取）
export const useTripStore = defineStore('trip', {
  state: () => ({
    trips: [],
    loaded: false,
  }),
  actions: {
    async fetchTrips(force = false) {
      if (this.loaded && !force) return
      this.trips = await api.listTrips()
      this.loaded = true
    },
    async createTrip(data) {
      const trip = await api.createTrip(data)
      this.trips.unshift(trip)
      return trip
    },
    async deleteTrip(id) {
      await api.deleteTrip(id)
      this.trips = this.trips.filter((t) => t.id !== id)
    },
  },
})
