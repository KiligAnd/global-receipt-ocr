<script setup>
import { computed } from 'vue'

const props = defineProps({ status: { type: String, required: true } })

const MAP = {
  pending: ['待确认', 'badge-warning'],
  confirmed: ['已确认', 'badge-success'],
  used: ['已使用', 'badge-gray'],
  draft: ['草稿', 'badge-gray'],
  printed: ['已导出', 'badge-primary'],
  dissolved: ['已解散', 'badge-gray'],
  reviewing: ['审核中', 'badge-warning'],
  archived: ['已归档', 'badge-success'],
}
const item = computed(() => MAP[props.status] || [props.status, 'badge-gray'])
</script>

<template>
  <span class="badge" :class="item[1]">{{ item[0] }}</span>
</template>
