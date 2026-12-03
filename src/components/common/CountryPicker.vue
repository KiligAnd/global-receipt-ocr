<script setup>
import { computed, ref, watch } from 'vue'
import { COUNTRIES } from '@/config/countries'

// 国家选择弹层：底部弹出 + 搜索（名称/拼音/英文/币种/代码）+ 点选
// 用法：<CountryPicker v-model:show="show" v-model="country" />
const props = defineProps({
  show: Boolean,
  modelValue: { type: String, default: '' },
})
const emit = defineEmits(['update:show', 'update:modelValue'])

const keyword = ref('')
// 每次打开重置搜索
watch(
  () => props.show,
  (v) => {
    if (v) keyword.value = ''
  }
)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const entries = Object.entries(COUNTRIES)
  if (!kw) return entries
  return entries.filter(([key, c]) =>
    `${key} ${c.name} ${c.currency} ${c.kw || ''}`.toLowerCase().includes(kw)
  )
})

function pick(key) {
  emit('update:modelValue', key)
  emit('update:show', false)
}
</script>

<template>
  <van-popup :show="show" round position="bottom" @update:show="(v) => emit('update:show', v)">
    <div class="cp-header">选择出差国家</div>
    <van-search v-model="keyword" placeholder="搜索国家 / 币种，如：中国、TRY" />
    <div class="cp-list">
      <button
        v-for="[key, c] in filtered"
        :key="key"
        type="button"
        class="cp-item"
        :class="{ active: key === modelValue }"
        @click="pick(key)"
      >
        <span class="cp-flag">{{ c.flag }}</span>
        <span class="cp-name">{{ c.name }}</span>
        <span class="cp-cur">{{ c.currency }}</span>
        <span v-if="key === modelValue" class="cp-check">✓</span>
      </button>
      <div v-if="!filtered.length" class="cp-empty">没有匹配的国家</div>
    </div>
  </van-popup>
</template>

<style scoped>
.cp-header {
  padding: 14px 16px 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-secondary);
}
.cp-list {
  max-height: 52vh;
  overflow-y: auto;
  padding-bottom: 14px;
}
.cp-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 12px 16px;
  border: none;
  background: #fff;
  font-family: inherit;
  font-size: 15px;
  cursor: pointer;
  transition: background 0.15s;
}
.cp-item:active {
  background: var(--primary-light);
}
.cp-item.active .cp-name {
  color: var(--primary);
  font-weight: 600;
}
.cp-flag {
  font-size: 20px;
}
.cp-name {
  flex: 1;
  text-align: left;
}
.cp-cur {
  font-size: 12px;
  color: var(--text-tertiary);
}
.cp-check {
  color: var(--primary);
  font-weight: 700;
  font-size: 14px;
}
.cp-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
}
</style>
