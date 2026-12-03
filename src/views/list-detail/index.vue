<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { fmtForeign, fmtRmb, fmtTs } from '@/utils/format'
import { api, saveBlob } from '@/services/api'
import StatusBadge from '@/components/common/StatusBadge.vue'

const route = useRoute()
const router = useRouter()

const list = ref(null)
const loadError = ref('')
const exporting = ref(false)
const dissolving = ref(false)

onMounted(async () => {
  try {
    list.value = await api.getList(route.params.id)
  } catch (e) {
    loadError.value = e.message || '清单不存在'
  }
})

const foreignTotal = computed(() => list.value?.items.reduce((s, it) => s + it.totalPrice, 0) || 0)
const rmbTotal = computed(() => list.value?.items.reduce((s, it) => s + it.rmb, 0) || 0)

// 导出Excel：草稿=确认导出（锁定票据+下载）；已锁定=重复导出
const onExport = async () => {
  if (exporting.value) return
  exporting.value = true
  try {
    const file = list.value.status === 'draft'
      ? await api.exportList(list.value.id)
      : await api.reexportList(list.value.id)
    saveBlob(file)
    showToast(list.value.status === 'draft' ? '已导出并锁定，票据标记为已使用' : '已重复导出')
    if (list.value.status === 'draft') list.value = await api.getList(route.params.id)
  } catch (e) {
    showToast(e.message || '导出失败')
  } finally {
    exporting.value = false
  }
}

// 解散清单：票据解锁回可修改，二次确认
const onDissolve = () => {
  if (dissolving.value) return
  showConfirmDialog({
    title: '确认解散清单？',
    message: `解散后清单不可再导出，${list.value.items.length}张票据将解锁为「已确认」可重新修改，需重新组单导出。`,
    confirmButtonText: '确认解散',
    cancelButtonText: '再想想',
  }).then(async () => {
    dissolving.value = true
    try {
      await api.dissolveList(list.value.id)
      showToast('清单已解散，票据已解锁')
      list.value = await api.getList(route.params.id)
    } catch (e) {
      showToast(e.message || '解散失败')
    } finally {
      dissolving.value = false
    }
  }).catch(() => {})
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>费用清单详情</h1>
    </div>

    <div v-if="list" class="page-body">
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
          <div style="font-weight:700" class="tnum">{{ list.num }}</div>
          <StatusBadge :status="list.status" />
        </div>
        <div style="font-size:15px;font-weight:600;margin-bottom:6px">{{ list.title }}</div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.9">
          <div>👤 张明</div>
          <div>🌍 出差国家：{{ COUNTRIES[list.country].flag }} {{ COUNTRIES[list.country].name }}（{{ COUNTRIES[list.country].currency }}）</div>
          <div>📅 创建日期：{{ fmtTs(list.createdAt) }}　导出日期：{{ fmtTs(list.printedAt) }}</div>
          <div>🧾 票据张数：{{ list.items.length }}张</div>
        </div>
      </div>

      <div class="biz-table-wrap">
        <table class="biz-table">
          <thead>
            <tr><th>#</th><th>日期</th><th>消费明细</th><th>总价</th><th>票据编号</th><th>汇率</th><th>人民币</th><th>备注</th></tr>
          </thead>
          <tbody>
            <tr v-for="(it, i) in list.items" :key="it.receiptId">
              <td>{{ i + 1 }}</td>
              <td class="tnum">{{ it.date.slice(5) }}</td>
              <td style="max-width:96px;overflow:hidden;text-overflow:ellipsis" :title="it.desc">{{ it.desc }}</td>
              <td class="tnum">{{ fmtForeign(it.totalPrice, list.country) }}</td>
              <td class="tnum" style="font-size:10px">{{ it.num }}</td>
              <td class="tnum">{{ it.rate }}</td>
              <td class="tnum">{{ fmtRmb(it.rmb) }}</td>
              <td style="font-size:10px;color:var(--text-secondary)">{{ it.remark }}</td>
            </tr>
            <tr class="total-row">
              <td colspan="3">合计</td>
              <td class="tnum">{{ fmtForeign(foreignTotal, list.country) }}</td>
              <td></td><td></td>
              <td class="tnum">{{ fmtRmb(rmbTotal) }}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="upload-actions no-print">
        <button v-if="list.status !== 'dissolved'" class="btn btn-outline" :disabled="exporting" @click="onExport">
          📊 {{ list.status === 'draft' ? '导出Excel' : '重复导出Excel' }}
        </button>
        <button v-if="list.status !== 'dissolved'" class="btn btn-outline" :disabled="dissolving" @click="onDissolve">
          🗑️ 解散清单
        </button>
        <button class="btn btn-outline" @click="showToast('演示功能：链接已复制')">📤 分享</button>
      </div>
      <div v-if="list.status === 'draft'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 草稿状态：票据尚未锁定，确认导出Excel后清单锁定、票据将标记为「已使用」
      </div>
      <div v-else-if="list.status === 'dissolved'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 清单已解散：票据已解锁为「已确认」，修改后可重新组单导出
      </div>
    </div>

    <div v-else-if="loadError" class="page-body">
      <div class="card empty-state">
        <div class="empty-icon">🔍</div>
        <div class="empty-text">{{ loadError }}</div>
      </div>
    </div>
    <div v-else class="page-body">
      <div class="card text-center text-secondary" style="padding:36px 0">加载中…</div>
    </div>
  </div>
</template>
