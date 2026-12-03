<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { api } from '@/services/api'
import { COUNTRIES } from '@/config/countries'

const router = useRouter()
const list = ref([])
const loading = ref(true)

onMounted(async () => {
  try {
    list.value = await api.promptCountries()
  } catch (e) {
    showToast(e.message)
  } finally {
    loading.value = false
  }
})

function nameOf(code) {
  return COUNTRIES[code]?.name || code
}
function flagOf(code) {
  return COUNTRIES[code]?.flag || '🏳️'
}
</script>

<template>
  <div class="page-body">
    <div class="page-header">
      <button class="back-btn" @click="router.back()">‹</button>
      <h1>国家提示词中心</h1>
    </div>

    <div class="card hint-card">
      未覆写的国家自动跟随<b>官方基线</b>升级；修改本租户生效的提示词请进入对应国家。
    </div>

    <div v-if="loading" class="empty-state">
      <div class="spinner" />
      <div class="empty-text">加载中...</div>
    </div>

    <div v-else class="card" style="padding: 0 0 4px">
      <div
        v-for="c in list"
        :key="c.country"
        class="menu-row"
        @click="router.push(`/prompts/${c.country}`)"
      >
        <span style="font-size:20px">{{ flagOf(c.country) }}</span>
        <div style="flex:1;min-width:0">
          <div style="font-size:14px;font-weight:600">{{ nameOf(c.country) }} <span class="text-secondary">{{ c.country }}</span></div>
          <div style="font-size:11px;color:var(--text-tertiary);margin-top:2px">当前生效：{{ c.effectiveVersion }}</div>
        </div>
        <span :class="['badge', c.hasOverride ? 'badge-warning' : 'badge-gray']">
          {{ c.hasOverride ? '自定义覆写' : '跟随基线' }}
        </span>
        <span class="arrow">›</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hint-card {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
  padding: 10px 14px;
}
</style>
