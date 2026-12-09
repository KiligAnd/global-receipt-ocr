<script setup>
import { computed } from 'vue'

const props = defineProps({ status: { type: String, required: true } })

// 状态 → 文案与样式
// 新增：failed（识别失败）、pending_review/approved/rejected（清单审核）、grouped（行程已组单）
const MAP = {
  // 票据
  queued: ['待识别', 'badge-gray'],
  recognizing: ['识别中', 'badge-warning'],
  pending: ['待确认', 'badge-warning'],
  confirmed: ['已确认', 'badge-success'],
  used: ['已使用', 'badge-gray'],
  failed: ['识别失败', 'badge-danger'],
  // 清单
  draft: ['草稿', 'badge-gray'],
  pending_review: ['待审核', 'badge-warning'],
  approved: ['审核通过', 'badge-success'],
  rejected: ['已驳回', 'badge-danger'],
  pushing: ['推送中', 'badge-warning'],
  pushed: ['已推送', 'badge-primary'],
  printed: ['已打印', 'badge-primary'],
  // 行程
  active: ['进行中', 'badge-primary'],
  grouped: ['已组单', 'badge-warning'],
  archived: ['已归档', 'badge-gray'],
}
const item = computed(() => MAP[props.status] || [props.status, 'badge-gray'])
</script>

<template>
  <span class="badge" :class="item[1]">{{ item[0] }}</span>
</template>
