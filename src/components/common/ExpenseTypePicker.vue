<script setup>
import { computed, ref, watch } from 'vue'
import { EXPENSE_TYPES } from '@/config/expenseTypes'

// 消费类型选择弹层：底部弹出 + 搜索 + 多选
// 与 CountryPicker 保持同样的交互（点开→搜索→勾选→确定），避免两个筛选入口手感不一致
const props = defineProps({
  show: Boolean,
  modelValue: { type: Array, default: () => [] },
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
  }
)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return EXPENSE_TYPES
  return EXPENSE_TYPES.filter((t) => `${t.label} ${t.key} ${t.code || ''}`.toLowerCase().includes(kw))
})

function toggle(key) {
  const i = draft.value.indexOf(key)
  if (i >= 0) draft.value.splice(i, 1)
  else draft.value.push(key)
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
    <div class="tp-header">选择消费类型</div>
    <van-search v-model="keyword" placeholder="搜索类型，如：住宿、餐饮" />

    <div class="tp-list">
      <button
        v-for="t in filtered"
        :key="t.key"
        type="button"
        class="tp-item"
        :class="{ active: draft.includes(t.key) }"
        @click="toggle(t.key)"
      >
        <span class="tp-icon">{{ t.icon }}</span>
        <span class="tp-name">{{ t.label }}</span>
        <span v-if="draft.includes(t.key)" class="tp-check">✓</span>
      </button>
      <div v-if="!filtered.length" class="tp-empty">没有匹配的类型</div>
    </div>

    <div class="tp-footer">
      <button class="btn btn-outline" style="flex:1" type="button" @click="clearAll">清空</button>
      <button class="btn btn-primary" style="flex:2" type="button" @click="confirm">确定</button>
    </div>
  </van-popup>
</template>

<style scoped>
.tp-header {
  padding: 14px 16px 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-secondary);
}
.tp-list {
  max-height: 46vh;
  overflow-y: auto;
}
.tp-item {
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
.tp-item:active {
  background: var(--primary-light);
}
.tp-item.active .tp-name {
  color: var(--primary);
  font-weight: 600;
}
.tp-icon {
  font-size: 18px;
}
.tp-name {
  flex: 1;
  text-align: left;
}
.tp-check {
  color: var(--primary);
  font-weight: 700;
  font-size: 14px;
}
.tp-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
}
.tp-footer {
  display: flex;
  gap: 10px;
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-light);
}
</style>
