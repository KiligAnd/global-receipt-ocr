<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { api } from '@/services/api'

const props = defineProps({
  show: Boolean,
  country: { type: String, default: '' },
  modelValue: { type: Object, default: null },
  title: { type: String, default: '选择城市' },
})
const emit = defineEmits(['update:show', 'update:modelValue'])

const SEARCH_LIMIT = 50
const keyword = ref('')
const results = ref([])
const loading = ref(false)
const error = ref('')
let searchTimer = null
let searchSeq = 0

function clearSearchTimer() {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
}

function resetSearch() {
  clearSearchTimer()
  searchSeq += 1
  keyword.value = ''
  results.value = []
  loading.value = false
  error.value = ''
}

function scheduleSearch() {
  clearSearchTimer()
  const word = keyword.value.trim()
  if (!props.country || !word) {
    searchSeq += 1
    results.value = []
    loading.value = false
    error.value = ''
    return
  }
  error.value = ''
  loading.value = true
  searchTimer = setTimeout(search, 300)
}

async function search() {
  const word = keyword.value.trim()
  if (!props.country || !word) return
  const seq = ++searchSeq
  loading.value = true
  error.value = ''
  try {
    const rows = await api.regions({
      country: props.country,
      keyword: word,
      limit: SEARCH_LIMIT,
    })
    if (seq !== searchSeq) return
    results.value = rows
  } catch (e) {
    if (seq !== searchSeq) return
    results.value = []
    error.value = e?.message || '地区档案查询失败'
  } finally {
    if (seq === searchSeq) loading.value = false
  }
}

function pick(region) {
  emit('update:modelValue', {
    id: region?.id ? String(region.id) : '',
    code: region?.code ? String(region.code) : '',
    name: region?.name ? String(region.name) : '',
  })
  emit('update:show', false)
}

function isSelected(region) {
  const current = props.modelValue
  if (!current) return false
  if (current.id && region.id) return String(current.id) === String(region.id)
  if (current.code && region.code) return String(current.code) === String(region.code)
  return Boolean(current.name && current.name === region.name)
}

watch(
  () => props.show,
  (visible) => {
    if (visible) resetSearch()
    else clearSearchTimer()
  }
)

watch(
  () => props.country,
  () => resetSearch()
)

watch(keyword, scheduleSearch)

onBeforeUnmount(clearSearchTimer)
</script>

<template>
  <van-popup
    :show="show"
    round
    position="bottom"
    style="max-width:420px;left:50%;transform:translateX(-50%)"
    @update:show="(v) => emit('update:show', v)"
  >
    <div class="rp-header">{{ title }}</div>
    <van-search
      v-model="keyword"
      :placeholder="country ? '输入中文城市名称或编码搜索，如 雅加达 / JK' : '请先选择出差国家'"
    />
    <div v-if="!country" class="rp-empty">请先在票据上选择出差国家</div>
    <div v-else-if="!keyword.trim()" class="rp-empty">
      输入中文城市名称或编码后搜索，如 雅加达 / JK
    </div>
    <div v-else-if="loading" class="rp-empty">搜索中…</div>
    <div v-else-if="error" class="rp-error">
      <span>{{ error }}</span>
      <button type="button" @click="search">重试</button>
    </div>
    <div v-else-if="!results.length" class="rp-empty">没有匹配的城市</div>
    <div v-else class="rp-list">
      <button
        v-for="region in results"
        :key="region.id || region.code || region.name"
        type="button"
        class="rp-item"
        :class="{ active: isSelected(region) }"
        @click="pick(region)"
      >
        <span class="rp-main">
          <span class="rp-name">{{ region.name }}</span>
          <span v-if="region.pathName && region.pathName !== region.name" class="rp-path">
            {{ region.pathName }}
          </span>
          <span v-if="region.code" class="rp-code">{{ region.code }}</span>
        </span>
        <span v-if="isSelected(region)" class="rp-check">✓</span>
      </button>
      <div v-if="results.length >= SEARCH_LIMIT" class="rp-more">
        仅展示前 {{ SEARCH_LIMIT }} 条，请输入更精确的关键词
      </div>
    </div>
  </van-popup>
</template>

<style scoped>
.rp-header {
  padding: 14px 16px 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-secondary);
}
.rp-list {
  max-height: 50vh;
  overflow-y: auto;
  padding-bottom: calc(10px + env(safe-area-inset-bottom));
}
.rp-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 11px 16px;
  border: none;
  background: #fff;
  font-family: inherit;
  font-size: 15px;
  text-align: left;
  cursor: pointer;
}
.rp-item:active {
  background: var(--primary-light);
}
.rp-item.active .rp-name {
  color: var(--primary);
  font-weight: 600;
}
.rp-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.rp-name {
  color: var(--text-primary);
}
.rp-path,
.rp-code {
  font-size: 11px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rp-check {
  flex: none;
  color: var(--primary);
  font-weight: 700;
}
.rp-empty,
.rp-more {
  padding: 22px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
}
.rp-more {
  padding: 10px 16px;
  font-size: 11px;
}
.rp-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 22px 16px;
  font-size: 13px;
  color: var(--danger);
}
.rp-error button {
  border: none;
  background: none;
  color: var(--primary);
  font: inherit;
  cursor: pointer;
}
</style>
