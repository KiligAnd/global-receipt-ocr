<script setup>
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useReceiptStore } from '@/stores/receipt'
import { useExpenseListStore } from '@/stores/expenseList'
import { ownerStorage } from '@/utils/owner'
import ReceiptThumb from '@/components/common/ReceiptThumb.vue'
import { COUNTRIES } from '@/config/countries'
import { fmtForeign } from '@/utils/format'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const receiptStore = useReceiptStore()
const listStore = useExpenseListStore()

// 问候语用登录时缓存的用户资料，取不到就退回手机号
const ownerProfile = ownerStorage.getProfile() || {}
const displayName = ownerProfile.ownerName || ownerProfile.name || ownerProfile.userName || ownerStorage.getMobile() || ''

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

const countryMeta = (country, currency) => ({
  ...(COUNTRIES[country] || { flag: '🌐' }),
  currency: currency || COUNTRIES[country]?.currency || '',
})
</script>

<template>
  <div class="page-body with-tab">
    <div class="card">
      <div class="greeting">你好，{{ displayName }} 👋</div>
      <div class="greet-sub">
        {{ stats.pending ? `今天有${stats.pending}张票据待确认` : '票据均已确认，无待办' }}
      </div>
    </div>

    <div class="quick-grid">
      <div class="quick-btn" @click="router.push('/receipt/new')">
        <div class="q-ico" style="background:var(--primary-light)">📷</div>
        <div class="q-lbl">拍照录入票据</div>
      </div>
      <div class="quick-btn" @click="router.push('/receipt/batch')">
        <div class="q-ico" style="background:var(--primary-light)">🗂️</div>
        <div class="q-lbl">批量录入票据</div>
      </div>
      <div class="quick-btn" @click="router.push('/list/new')">
        <div class="q-ico" style="background:var(--success-light)">📋</div>
        <div class="q-lbl">创建费用清单</div>
      </div>
      <div class="quick-btn" @click="router.push('/trips')">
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
          <ReceiptThumb :receipt="r" />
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
