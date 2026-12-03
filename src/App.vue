<script setup>
import AppTabbar from '@/components/common/AppTabbar.vue'

// Vant主题对齐产品蓝
const themeVars = {
  primaryColor: '#2F6BFF',
  toastBackgroundColor: '#2A2F3A',
}
</script>

<template>
  <van-config-provider :theme-vars="themeVars">
    <router-view />
    <AppTabbar v-if="$route.meta.tab" />
  </van-config-provider>
</template>
