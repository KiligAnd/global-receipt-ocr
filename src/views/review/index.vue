<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { fmtRmb, fmtTs } from '@/utils/format'
import { api } from '@/services/api'
import StatusBadge from '@/components/common/StatusBadge.vue'

const router = useRouter()
const queue = ref([])
const loading = ref(true)

onMounted(async () => {
  try {
    queue.value = await api.reviewQueue()
  } catch (e) {
    showToast(e.message || '加载失败')
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>财务审核</h1>
    </div>

    <div class="page-body">
      <div class="card text-center text-secondary" v-if="loading" style="padding:30px 0">加载中…</div>

      <template v-else>
        <div class="card empty-state" v-if="!queue.length">
          <div class="empty-icon">✅</div>
          <div class="empty-text">暂无待审核清单</div>
        </div>

        <div
          v-for="item in queue"
          :key="item.id"
          class="card fade-up"
          style="cursor:pointer"
          @click="router.push(`/review/${item.id}`)"
        >
          <div style="display:flex;justify-content:space-between;align-items:center">
            <div style="font-weight:700" class="tnum">{{ item.num }}</div>
            <StatusBadge :status="item.status" />
          </div>
          <div style="font-size:14px;font-weight:600;margin:6px 0">{{ item.title }}</div>
          <div style="font-size:12px;color:var(--text-secondary)">
            {{ item.ownerName }} · {{ item.items.length }}张 · {{ item.currency }}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
            <div style="font-size:12px;color:var(--text-secondary)">
              提交 {{ fmtTs(item.submittedAt) }}
            </div>
            <div style="font-size:14px;font-weight:700;color:var(--primary)" class="tnum">
              {{ fmtRmb(item.totalRmb) }}
            </div>
          </div>
          <div style="margin-top:8px;display:flex;gap:6px">
            <span v-if="item.blockCount" class="badge badge-danger">阻断 {{ item.blockCount }}</span>
            <span v-if="item.warnCount" class="badge badge-warning">关注 {{ item.warnCount }}</span>
            <span v-if="!item.blockCount && !item.warnCount" class="badge badge-success">无异常</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
