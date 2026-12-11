<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { fmtTs, fmtForeign } from '@/utils/format'
import { useTripStore } from '@/stores/trip'

const router = useRouter()
const tripStore = useTripStore()

onMounted(() => {
  tripStore.fetchTrips(true)
})

const countryMeta = (country, currency) => ({
  ...(COUNTRIES[country] || { name: country || '未设定', flag: '🌐' }),
  currency: currency || COUNTRIES[country]?.currency || '',
})

// 顶部筛选：进行中(active) / 已推送(pushed) / 全部
const STATUS_TABS = [
  { key: 'active', label: '进行中' },
  { key: 'grouped', label: '已组单' },
  { key: 'pushed', label: '已推送' },
  { key: 'all', label: '全部' },
]
const tripFilter = ref('all')
const filteredTrips = computed(() => {
  if (tripFilter.value === 'all') return tripStore.trips
  return tripStore.trips.filter((t) => t.status === tripFilter.value)
})

// 删除行程：二次确认；后端会解除行程内票据的归集（票据本身不受影响）
function removeTrip(t) {
  showConfirmDialog({
    title: '删除行程？',
    message: `将删除「${t.title}」，行程内的票据会解除归集（票据本身不受影响）。`,
    confirmButtonText: '删除',
    confirmButtonColor: '#F53F3F',
    cancelButtonText: '取消',
  }).then(async () => {
    try {
      await tripStore.deleteTrip(t.id)
      showToast('已删除')
    } catch (e) {
      showToast(e.message || '删除失败')
    }
  }).catch(() => {})
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>我的行程</h1>
      <button class="btn btn-sm btn-primary" style="position:absolute;right:0;top:50%;transform:translateY(-50%)" type="button" @click="router.push('/trip/new')">+ 新增</button>
    </div>

    <div class="page-body">
      <div class="filter-tags" style="margin:0 0 10px">
        <button
          v-for="tab in STATUS_TABS"
          :key="tab.key"
          class="filter-tag"
          :class="{ active: tripFilter === tab.key }"
          type="button"
          @click="tripFilter = tab.key"
        >{{ tab.label }}</button>
      </div>

      <div
        v-for="t in filteredTrips" :key="t.id"
        class="card" style="cursor:pointer;margin-bottom:10px" @click="router.push(`/trip/${t.id}`)"
      >
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;font-size:14px">{{ t.title }}</div>
            <div class="tnum" style="font-size:11px;color:var(--text-secondary);margin-top:4px">
              {{ t.num }} · {{ t.dateFrom || t.dateTo ? `${t.dateFrom || '…'} ~ ${t.dateTo || '…'}` : fmtTs(t.createdAt) }}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
            <span class="badge" :class="t.count ? 'badge-primary' : 'badge-gray'">{{ t.count ? `${t.count}张` : '空行程' }}</span>
            <button type="button" style="border:none;background:none;font-size:16px;padding:0;color:var(--text-tertiary);cursor:pointer" @click.stop="removeTrip(t)">🗑️</button>
          </div>
        </div>
        <div style="display:flex;gap:16px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-light);font-size:12px;align-items:center">
          <span>🌍 {{ countryMeta(t.country).name }}</span>
          <span v-if="t.usedCount" style="color:var(--warning)">已报销 {{ t.usedCount }}张</span>
          <span class="badge" :class="t.status === 'pushed' ? 'badge-gray' : 'badge-success'">{{ t.status === 'pushed' ? '已推送' : '进行中' }}</span>
          <span v-if="t.country && t.total" class="tnum" style="margin-left:auto;color:var(--primary);font-weight:600">
            {{ fmtForeign(t.total, t.country) }} {{ countryMeta(t.country).currency }}
          </span>
        </div>
      </div>

      <div v-if="!filteredTrips.length" class="card empty-state">
        <div class="empty-icon">🧳</div>
        <div class="empty-text">{{ tripStore.trips.length ? '该筛选条件下无行程' : '暂无行程，创建后可归集票据' }}</div>
        <button v-if="!tripStore.trips.length" class="btn btn-primary btn-sm mt-md" @click="router.push('/trip/new')">去创建</button>
      </div>

    </div>
  </div>
</template>
