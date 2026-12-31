<script setup>
// 环境异常页：自动换人失败时展示，不提供登录入口
// 失败原因由路由守卫里的换人结果写入，没有结果时用通用提示
import { computed } from 'vue'
import { getEntryResult } from '@/services/entryAuth'

const result = getEntryResult()
const reason = computed(() => result?.message || '未能获取当前账号信息，请联系管理员确认账号已开通')

function reload() {
  location.reload()
}
</script>

<template>
  <div class="page-body" style="padding-top: 48px">
    <div class="card error-card">
      <div class="error-icon">⚠️</div>
      <div class="error-title">环境异常</div>
      <div class="error-reason">{{ reason }}</div>
      <button class="btn btn-primary btn-lg" type="button" @click="reload">重新加载</button>
      <div class="error-hint">请从工作台重新进入；若持续失败，请把该提示截图给管理员。</div>
    </div>
  </div>
</template>

<style scoped>
.error-card {
  padding: 30px 20px;
  text-align: center;
}
.error-icon {
  font-size: 42px;
}
.error-title {
  margin-top: 8px;
  font-size: 18px;
  font-weight: 700;
}
.error-reason {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-secondary);
  word-break: break-all;
}
.error-hint {
  margin-top: 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-tertiary);
}
</style>
