<script setup>
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { useReceiptStore } from '@/stores/receipt'
import { useExpenseListStore } from '@/stores/expenseList'
import { useAuthStore } from '@/stores/auth'
import { COUNTRIES } from '@/config/countries'
import { fmtForeign } from '@/utils/format'
import StatusBadge from '@/components/common/StatusBadge.vue'
import { ERP_MODE } from '@/services/api'

const router = useRouter()
const authStore = useAuthStore()
const receiptStore = useReceiptStore()
const listStore = useExpenseListStore()

onMounted(() => {
  receiptStore.fetchReceipts(true)
  listStore.fetchLists(true)
})

const recent = computed(() => receiptStore.receipts.slice(0, 6))
const stats = computed(() => ({
  total: receiptStore.receipts.length,
  pending: receiptStore.pendingCount,
  lists: listStore.lists.length,
}))

function goto(path) {
  // 批量上传仍是本地演示实现，ERP 模式先挡掉
  if (ERP_MODE && path === '/receipt/batch') {
    return showToast('该功能接口未上线')
  }
  router.push(path)
}

const countryMeta = (country, currency) => ({
  ...(COUNTRIES[country] || { flag: '🌐' }),
  currency: currency || COUNTRIES[country]?.currency || '',
})
</script>

<template>
  <div class="page-body with-tab">
    <div class="card">
      <div class="greeting">你好，{{ authStore.displayName }} 👋</div>
      <div class="greet-sub">
        {{ stats.pending ? `今天有${stats.pending}张票据待确认` : '票据均已确认，无待办' }}
      </div>
    </div>

    <div class="quick-grid">
      <div class="quick-btn" @click="router.push('/receipt/new')">
        <div class="q-ico" style="background:var(--primary-light)">📷</div>
        <div class="q-lbl">拍照录入票据</div>
      </div>
      <div class="quick-btn" @click="goto('/receipt/batch')">
        <div class="q-ico" style="background:var(--primary-light)">🗂️</div>
        <div class="q-lbl">批量录入票据</div>
      </div>
      <div class="quick-btn" @click="goto('/list/new')">
        <div class="q-ico" style="background:var(--success-light)">📋</div>
        <div class="q-lbl">创建费用清单</div>
      </div>
      <div class="quick-btn" @click="goto('/trips')">
        <div class="q-ico" style="background:var(--warning-light)">🧳</div>
        <div class="q-lbl">我的行程</div>
      </div>
    </div>

    <div class="stat-grid">
      <div class="stat-cell"><div class="n">{{ stats.total }}</div><div class="l">累计票据</div></div>
      <div class="stat-cell"><div class="n" style="color:var(--warning)">{{ stats.pending }}</div><div class="l">待确认</div></div>
      <div class="stat-cell"><div class="n" style="color:var(--success)">{{ stats.lists }}</div><div class="l">费用清单</div></div>
    </div>

    <div class="section-title">最近票据</div>
    <div class="receipt-scroll">
      <div v-for="r in recent" :key="r.id" class="receipt-mini" @click="router.push('/receipts')">
        <div class="thumb">
          <img v-if="r.imageUrl" :src="r.imageUrl" alt="">
          <span v-else>🧾</span>
        </div>
        <div class="desc">{{ r.desc || r.num }}</div>
        <div class="amt tnum">
          {{ r.total == null ? '—' : fmtForeign(r.total, r.country) }}
          <span style="font-size:11px;color:var(--text-secondary)">{{ countryMeta(r.country, r.currency).currency }}</span>
        </div>
        <div style="margin-top:4px"><StatusBadge :status="r.status" /></div>
      </div>
    </div>
  </div>
</template>
