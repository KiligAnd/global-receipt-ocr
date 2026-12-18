<script setup>
import { computed, ref, watch } from 'vue'
import { receiptThumbUrl } from '@/services/api'

// 票据缩略图：列表接口不返回图片字段，统一按票据 id 取原图
// 取图失败后回退成占位图标，避免列表出现裂图；失败标记只作用于当前这一张
const props = defineProps({
  receipt: { type: Object, default: null },
})

const failed = ref(false)
const src = computed(() => (failed.value ? '' : receiptThumbUrl(props.receipt)))

// 同一个组件实例可能被列表复用，换票时清掉上一张的失败标记
watch(
  () => props.receipt?.id,
  () => {
    failed.value = false
  },
)
</script>

<template>
  <span class="thumb-box">
    <img v-if="src" :src="src" loading="lazy" alt="" @error="failed = true">
    <span v-else>🧾</span>
  </span>
</template>

<style scoped>
/* 外层容器由页面控制尺寸，这里只负责把图片填满容器 */
.thumb-box {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.thumb-box img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
