<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, resolveImageUrl } from '@/services/api'

// 已保存票据与详情页一致，优先按票据 ID 取第一页。
// 仅当按页取图失败时，才需要查询或复用旧的首图地址。
const THUMB_CACHE_PREFIX = 'ocr_thumb_file_'
// 缓存 7 天：票据换图的概率很低，但也不能永久信任
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_CONCURRENT = 3

const memoryCache = new Map()   // 票据 id → 首图相对地址（空串表示确实没有图）
const waitQueue = []            // 等待取图的票据 id
const inflight = new Map()      // 同一张票的并发请求只发一次
let running = 0

function readLocalCache(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(THUMB_CACHE_PREFIX + id) || 'null')
    if (!raw || !raw.url) return ''
    if (Date.now() - Number(raw.at || 0) > CACHE_TTL_MS) return ''
    return String(raw.url)
  } catch {
    return ''
  }
}

function writeLocalCache(id, url) {
  try {
    localStorage.setItem(THUMB_CACHE_PREFIX + id, JSON.stringify({ url, at: Date.now() }))
  } catch {
    // 存储满或被禁用时忽略：内存缓存仍然有效
  }
}

// 逐个取图：限制同时在跑的请求数，取完一个再放行下一个
function pumpQueue() {
  while (running < MAX_CONCURRENT && waitQueue.length) {
    const job = waitQueue.shift()
    running++
    api.getReceipt(job.id)
      .then((detail) => {
        const raw = detail?.imageUrl || ''
        memoryCache.set(job.id, raw)
        if (raw) writeLocalCache(job.id, raw)
        job.resolve(raw)
      })
      .catch(() => {
        // 取不到就记为没有图，避免反复重试拖慢整个列表
        memoryCache.set(job.id, '')
        job.resolve('')
      })
      .finally(() => {
        running--
        pumpQueue()
      })
  }
}

function requestFirstImage(id) {
  if (!id) return Promise.resolve('')
  if (memoryCache.has(id)) return Promise.resolve(memoryCache.get(id))
  if (inflight.has(id)) return inflight.get(id)
  const task = new Promise((resolve) => {
    waitQueue.push({ id, resolve })
    pumpQueue()
  }).then((raw) => {
    inflight.delete(id)
    return raw
  })
  inflight.set(id, task)
  return task
}

const props = defineProps({
  receipt: { type: Object, default: null },
})

const boxRef = ref(null)
const failed = ref(false)
const loading = ref(false)
const loadedUrl = ref('')
const visible = ref(false)
const useFallback = ref(false)
let observer = null

// 票据自带的首图地址：详情页用得到，后端将来在列表接口补首图后也会走这里
const inlineUrl = computed(() => {
  const receipt = props.receipt
  if (!receipt) return ''
  return receipt.imageUrl || receipt.images?.[0]?.url || ''
})

const pageUrl = computed(() => {
  const r = props.receipt
  if (!r?.id || r.draft) return ''
  if (inlineUrl.value && !inlineUrl.value.startsWith('/api/files/')) return ''
  return api.receiptImageUrl(r.id, 1)
})

const src = computed(() => {
  if (!visible.value || failed.value) return ''
  if (pageUrl.value && !useFallback.value) return pageUrl.value
  const alternate = inlineUrl.value ? resolveImageUrl(inlineUrl.value) : loadedUrl.value
  return alternate === pageUrl.value ? '' : alternate
})

function onImageError(event) {
  if (event.target.getAttribute('src') !== src.value) return
  if (!pageUrl.value || useFallback.value) {
    failed.value = true
    return
  }
  useFallback.value = true
  if (!inlineUrl.value) loadImage(props.receipt.id)
}

// 回退到旧文件地址：先看内存/本地缓存，都没有才请求详情
async function loadImage(id) {
  if (!id) return
  if (props.receipt?.draft) return
  // 票据自带图片地址时不需要再问详情
  if (inlineUrl.value) return

  // 内存缓存为空串表示"已经确认这张票没有图"，直接显示占位，不再请求
  if (memoryCache.has(id)) {
    const cached = memoryCache.get(id)
    if (cached) loadedUrl.value = resolveImageUrl(cached)
    return
  }

  const localUrl = readLocalCache(id)
  if (localUrl) {
    memoryCache.set(id, localUrl)
    loadedUrl.value = resolveImageUrl(localUrl)
    return
  }

  loading.value = true
  const raw = await requestFirstImage(id)
  if (props.receipt?.id !== id || !useFallback.value) return
  loading.value = false
  if (raw) loadedUrl.value = resolveImageUrl(raw)
}

onMounted(() => {
  if (!boxRef.value) return
  observer = new IntersectionObserver((entries) => {
    const entry = entries[0]
    if (!entry || !entry.isIntersecting) return
    visible.value = true
    // 只需要知道第一次进入视口，之后不再观察
    observer.disconnect()
  }, { rootMargin: '600px 0px' })
  observer.observe(boxRef.value)
})

onBeforeUnmount(() => {
  if (observer) observer.disconnect()
})

// 同一个组件实例可能被列表复用，换票时重置状态；已经可见的新票要立刻补图
watch(
  [() => props.receipt?.id, () => props.receipt?.draft, inlineUrl],
  () => {
    failed.value = false
    useFallback.value = false
    loading.value = false
    loadedUrl.value = ''
  },
)
</script>

<template>
  <span ref="boxRef" class="thumb-box">
    <img v-if="src" class="thumb-img" :src="src" loading="lazy" decoding="async" alt="" @error="onImageError">
    <span v-else-if="loading" class="thumb-skeleton"></span>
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
.thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  animation: thumb-fade 0.18s ease;
}
@keyframes thumb-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
/* 等待图片时的骨架块，比直接留白更不容易让人以为坏了 */
.thumb-skeleton {
  width: 100%;
  height: 100%;
  background: linear-gradient(100deg, #eef0f4 30%, #f7f8fa 50%, #eef0f4 70%);
  background-size: 200% 100%;
  animation: thumb-shine 1.1s linear infinite;
}
@keyframes thumb-shine {
  from { background-position: 160% 0; }
  to { background-position: -60% 0; }
}
</style>
