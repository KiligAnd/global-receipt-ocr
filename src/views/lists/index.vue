<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { COUNTRIES } from '@/config/countries'
import { fmtTs } from '@/utils/format'
import { useExpenseListStore } from '@/stores/expenseList'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const listStore = useExpenseListStore()

onMounted(() => listStore.fetchLists(true))

const keyword = ref('')

const lists = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return listStore.lists
  return listStore.lists.filter((l) =>
    l.title.toLowerCase().includes(kw) || (l.num || '').toLowerCase().includes(kw)
  )
})
</script>

<template>
  <div class="page-body with-tab">
    <input v-model="keyword" class="form-input" placeholder="🔍 搜索清单标题 / 编号...">

    <div>
      <div v-for="l in lists" :key="l.id" class="card" style="cursor:pointer;margin-bottom:10px" @click="router.push(`/list/${l.id}`)">
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;font-size:14px">{{ l.title }}</div>
            <div class="tnum" style="font-size:11px;color:var(--text-secondary);margin-top:4px">{{ l.num }} · {{ fmtTs(l.createdAt) }}</div>
          </div>
          <StatusBadge :status="l.status" />
        </div>
        <div style="display:flex;gap:16px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-light);font-size:12px;align-items:center">
          <span>🧾 {{ l.items.length }}张</span>
          <span style="color:var(--text-secondary)">🌍 {{ COUNTRIES[l.country].name }}</span>
          <span class="tnum" style="margin-left:auto;color:var(--primary);font-weight:600">
            ¥{{ l.items.reduce((s, it) => s + it.rmb, 0).toLocaleString(undefined, { minimumFractionDigits: 2 }) }}
          </span>
        </div>
      </div>

      <div v-if="!lists.length" class="card empty-state">
        <div class="empty-icon">📋</div>
        <div class="empty-text">暂无费用清单</div>
        <button class="btn btn-primary btn-sm mt-md" @click="router.push('/list/new')">去创建</button>
      </div>
    </div>

    <button class="btn-float no-print" type="button" @click="router.push('/list/new')">+</button>
  </div>
</template>
