<template>
  <button
    v-if="ready"
    class="btn-float no-print"
    :class="{ dragging }"
    type="button"
    :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @click="onClick"
  >+</button>
</template>

<script setup>
// 可拖动的悬浮“+”按钮
// 交互约定：按下后移动超过 6px 视为拖动，松手后记忆位置；未移动则视为点击跳转
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useRouter, useRoute } from 'vue-router'

const props = defineProps({
  to: { type: String, required: true },
})

const router = useRouter()
const route = useRoute()

const SIZE = 52        // 按钮直径，与样式保持一致
const MARGIN = 16      // 距离屏幕边缘的最小间距
const BOTTOM_SAFE = 84 // 默认位置在底部导航栏上方
const DRAG_THRESHOLD = 6

const ready = ref(false)
const dragging = ref(false)
const pos = ref({ x: 0, y: 0 })

let dragState = null
let suppressClick = false

function storageKey() {
  return `receipt-ocr:fab:${route.path}`
}

// 把坐标限制在可视区域内，避免拖出屏幕
function clamp(x, y) {
  const maxX = Math.max(MARGIN, window.innerWidth - SIZE - MARGIN)
  const maxY = Math.max(MARGIN, window.innerHeight - SIZE - MARGIN)
  return {
    x: Math.min(Math.max(x, MARGIN), maxX),
    y: Math.min(Math.max(y, MARGIN), maxY),
  }
}

function defaultPos() {
  return clamp(
    window.innerWidth - SIZE - MARGIN,
    window.innerHeight - BOTTOM_SAFE - SIZE,
  )
}

function readSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) || 'null')
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return saved
  } catch {
    // 存储被禁用或内容损坏时忽略，退回默认位置
  }
  return null
}

onMounted(() => {
  const saved = readSaved()
  pos.value = saved ? clamp(saved.x, saved.y) : defaultPos()
  ready.value = true
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
})

// 窗口尺寸变化后重新夹取，防止按钮跑到屏幕外
function onResize() {
  pos.value = clamp(pos.value.x, pos.value.y)
}

function onPointerDown(event) {
  if (event.button != null && event.button !== 0) return
  dragState = {
    id: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    baseX: pos.value.x,
    baseY: pos.value.y,
    moved: false,
  }
  dragging.value = true
  suppressClick = false
  event.currentTarget.setPointerCapture?.(event.pointerId)
}

function onPointerMove(event) {
  if (!dragging.value || !dragState || event.pointerId !== dragState.id) return
  const dx = event.clientX - dragState.startX
  const dy = event.clientY - dragState.startY

  if (!dragState.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
    dragState.moved = true
  }
  if (!dragState.moved) return

  pos.value = clamp(dragState.baseX + dx, dragState.baseY + dy)
}

function onPointerUp(event) {
  if (!dragState) return
  if (dragState.moved) {
    // 拖动结束才保存位置，且吞掉紧随其后的 click
    suppressClick = true
    localStorage.setItem(storageKey(), JSON.stringify(pos.value))
  }
  dragState = null
  dragging.value = false
  if (event?.currentTarget?.releasePointerCapture && event.pointerId != null) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
}

function onClick() {
  if (suppressClick) {
    suppressClick = false
    return
  }
  router.push(props.to)
}
</script>
