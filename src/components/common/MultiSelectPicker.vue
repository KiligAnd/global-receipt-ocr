<script setup>
import { computed, ref, watch } from 'vue'

// 通用多选弹层：底部弹出 + 搜索 + 多选 + 确定
// 与消费类型选择器保持同一套交互与视觉，避免同类筛选手感不一致
const props = defineProps({
  show: Boolean,
  modelValue: { type: Array, default: () => [] },
  title: { type: String, default: '请选择' },
  placeholder: { type: String, default: '搜索' },
  // options: [{ value, label, icon?, extra? }]
  options: { type: Array, default: () => [] },
  emptyText: { type: String, default: '没有匹配项' },
})
const emit = defineEmits(['update:show', 'update:modelValue'])

const keyword = ref('')
const draft = ref([])

// 每次打开时同步外部值并清空搜索
watch(
  () => props.show,
  (visible) => {
    if (!visible) return
    keyword.value = ''
    draft.value = [...props.modelValue]
  },
)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return props.options
  return props.options.filter((o) => `${o.label} ${o.value} ${o.extra || ''}`.toLowerCase().includes(kw))
})

function toggle(value) {
  const i = draft.value.indexOf(value)
  if (i >= 0) draft.value.splice(i, 1)
  else draft.value.push(value)
}

function clearAll() {
  draft.value = []
}

function confirm() {
  emit('update:modelValue', [...draft.value])
  emit('update:show', false)
}
</script>

<template>
  <van-popup :show="show" round position="bottom" @update:show="(v) => emit('update:show', v)">
    <div class="ms-header">{{ title }}</div>
    <van-search v-model="keyword" :placeholder="placeholder" />

    <div class="ms-list">
      <button
        v-for="o in filtered"
        :key="o.value"
        type="button"
        class="ms-item"
        :class="{ active: draft.includes(o.value) }"
        @click="toggle(o.value)"
      >
        <span v-if="o.icon" class="ms-icon">{{ o.icon }}</span>
        <span class="ms-name">{{ o.label }}</span>
        <span v-if="o.extra" class="ms-extra">{{ o.extra }}</span>
        <span v-if="draft.includes(o.value)" class="ms-check">✓</span>
      </button>
      <div v-if="!filtered.length" class="ms-empty">{{ emptyText }}</div>
    </div>

    <div class="ms-footer">
      <button class="btn btn-outline" style="flex:1" type="button" @click="clearAll">清空</button>
      <button class="btn btn-primary" style="flex:2" type="button" @click="confirm">确定</button>
    </div>
  </van-popup>
</template>

<style scoped>
.ms-header {
  padding: 14px 16px 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-secondary);
}
.ms-list {
  max-height: 46vh;
  overflow-y: auto;
}
.ms-item {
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
.ms-item:active {
  background: var(--primary-light);
}
.ms-item.active .ms-name {
  color: var(--primary);
  font-weight: 600;
}
.ms-icon {
  font-size: 18px;
}
.ms-name {
  flex: 1;
  text-align: left;
}
.ms-extra {
  font-size: 12px;
  color: var(--text-tertiary);
}
.ms-check {
  color: var(--primary);
  font-weight: 700;
  font-size: 14px;
}
.ms-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
}
.ms-footer {
  display: flex;
  gap: 10px;
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-light);
}
</style>
