<script setup>
import { computed, ref, watch } from 'vue'
import { useConsumptionTypeStore } from '@/stores/consumptionType'

// 消费类型选择弹层：底部弹出 + 搜索 + 多选
// 选项来自接口字典（中文名），已选值也是中文名
// options 可由调用方传入：例如创建清单时只允许当前报销类型下的消费类型
const props = defineProps({
  show: Boolean,
  modelValue: { type: Array, default: () => [] },
  options: { type: Array, default: null },
})
const emit = defineEmits(['update:show', 'update:modelValue'])

const typeStore = useConsumptionTypeStore()
const keyword = ref('')
const draft = ref([])

// 每次打开时同步外部值并清空搜索，同时确保类型字典已加载（首次可能还没拉到）
watch(
  () => props.show,
  (visible) => {
    if (!visible) return
    typeStore.fetchTypes()
    keyword.value = ''
    draft.value = [...props.modelValue]
  }
)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  // 传了 options 就用调用方的范围，避免把其他报销类型的消费类型也显示出来
  const list = props.options || typeStore.options
  if (!kw) return list
  return list.filter((t) => `${t.label} ${t.value} ${t.code || ''}`.toLowerCase().includes(kw))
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
        :key="t.value"
        type="button"
        class="tp-item"
        :class="{ active: draft.includes(t.value) }"
        @click="toggle(t.value)"
      >
        <span class="tp-icon">{{ typeStore.iconOf(t.value) }}</span>
        <span class="tp-name">{{ t.label }}</span>
        <span v-if="draft.includes(t.value)" class="tp-check">✓</span>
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
