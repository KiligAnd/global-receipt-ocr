<script setup>
const tabs = [
  { to: '/', label: '首页', icon: '🏠' },
  { to: '/receipts', label: '票据', icon: '🧾' },
  { to: '/lists', label: '清单', icon: '📋' },
  { to: '/me', label: '我的', icon: '👤' },
]
</script>

<template>
  <van-tabbar route class="no-print">
    <van-tabbar-item v-for="t in tabs" :key="t.to" :to="t.to">
      <span>{{ t.label }}</span>
      <template #icon>
        <span class="tab-ico">{{ t.icon }}</span>
      </template>
    </van-tabbar-item>
  </van-tabbar>
</template>
