<script setup>
import { showToast, showConfirmDialog } from 'vant'
import { useRouter } from 'vue-router'
import { useExpenseListStore } from '@/stores/expenseList'

const router = useRouter()
const listStore = useExpenseListStore()

function resetData() {
  showConfirmDialog({
    title: '重置演示数据',
    message: '将清空数据库当前数据并恢复初始种子状态，确定吗？',
  }).then(async () => {
    try {
      await listStore.resetAll()
      showToast('演示数据已重置')
    } catch (e) {
      showToast(e.message || '重置失败')
    }
  }).catch(() => {})
}
</script>

<template>
  <div class="page-body with-tab">
    <div class="card" style="display:flex;align-items:center;gap:14px;padding:20px 16px">
      <div style="width:56px;height:56px;border-radius:50%;background:var(--primary-gradient);color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700">张</div>
      <div>
        <div style="font-size:17px;font-weight:700">张明</div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">业务人员 · 境外出差</div>
      </div>
    </div>

    <div class="card" style="padding:0 0 4px">
      <div class="menu-row" @click="showToast('演示版：功能开发中')">
        <span style="font-size:18px">🌍</span><span style="flex:1">常用国家与币种</span><span class="arrow">›</span>
      </div>
      <div class="menu-row" @click="router.push('/fx')">
        <span style="font-size:18px">💱</span><span style="flex:1">汇率档案（按国家/日期查询）</span><span class="arrow">›</span>
      </div>
      <div class="menu-row" @click="resetData">
        <span style="font-size:18px">♻️</span><span style="flex:1">重置演示数据</span><span class="arrow">›</span>
      </div>
    </div>

    <div class="text-center" style="color:var(--text-tertiary);font-size:12px;margin-top:8px">
      境外票据处理小助手 · 演示版 V0.2（SQLite）
    </div>
  </div>
</template>
