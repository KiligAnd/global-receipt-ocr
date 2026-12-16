<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import { fileToCompressedWithHash, isAcceptedFile, isPdfDataUrl, MAX_UPLOAD_BYTES } from '@/utils/image'
import { api } from '@/services/api'
import { useReceiptStore } from '@/stores/receipt'
import { useConsumptionTypeStore } from '@/stores/consumptionType'

const router = useRouter()
const receiptStore = useReceiptStore()
const typeStore = useConsumptionTypeStore()

const country = ref('PH')
// 消费类型默认不选：识别后由模型判定，业务员也可手动指定
const type = ref('')
// 批量上限与方案一致：50 张/次
const BATCH_LIMIT = 50
// 单批请求体上限（PDF 不压缩，按原始体积累计）：超过就提示分批，避免网关直接 413
const MAX_BATCH_BYTES = 25 * 1024 * 1024
// 每张图 = 一张独立票据，同时带上感知指纹供服务端查重
const images = ref([]) // [{ dataUrl, phash }]
const submitting = ref(false)
const countryPickerShow = ref(false)
const typePickerShow = ref(false)

// 批次进度：由服务端统计，离开页面也会继续识别
const batchNo = ref('')
const progress = ref({ total: 0, done: 0, failed: 0, pending: 0, finished: false, items: [] })
const cancelling = ref(false)
let timer = null

const cur = computed(() => COUNTRIES[country.value])
// 进页面就确保消费类型字典已加载
onMounted(() => typeStore.fetchTypes())
const typeLabel = computed(() => (
  type.value ? `${typeStore.iconOf(type.value)} ${typeStore.labelOf(type.value)}` : '未选择（识别后自动判定）'
))
const percent = computed(() =>
  progress.value.total ? Math.round((progress.value.done / progress.value.total) * 100) : 0
)

// 多选/追加上传（可多次选择累计，超限截断提示）
async function onPickImage(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = '' // 允许重复选择同一文件
  if (!files.length) return

  const remain = BATCH_LIMIT - images.value.length
  if (remain <= 0) return showToast(`批量上限：最多${BATCH_LIMIT}张`)
  if (files.length > remain) showToast(`超出上限已截取前${remain}张（最多${BATCH_LIMIT}张）`)

  // 逐个校验格式与大小，不符合的直接跳过并提示，避免整批提交时才失败
  const picked = []
  for (const file of files.slice(0, remain)) {
    // 支持图片与 PDF：PDF 由识别服务逐页拆成多张票，前端只做体积校验
    if (!isAcceptedFile(file)) {
      showToast(`${file.name} 格式不支持（仅支持 jpg / png / bmp / pdf）`)
      continue
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast(`${file.name} 超过 10MB，请压缩后再传`)
      continue
    }
    picked.push(file)
  }
  if (!picked.length) return

  const results = await Promise.all(picked.map((f) => fileToCompressedWithHash(f, 1280, 0.85)))
  images.value.push(...results)
  showToast(`已添加${results.length}张（共${images.value.length}张）`)
}

function removeImage(i) {
  images.value.splice(i, 1)
}

// 提交批次：服务端立刻受理并返回批次号，识别在服务端后台进行
// 所以这里不需要遮罩等待，用户可以离开页面
async function startBatch() {
  if (!images.value.length || submitting.value) return
  // PDF 不做压缩，原样上传；一次性提交太多容易触发网关体积上限，按总量兜底提示
  const totalBytes = images.value.reduce((sum, img) => sum + Math.round(img.dataUrl.length * 0.75), 0)
  if (totalBytes > MAX_BATCH_BYTES) {
    return showToast('本批文件过大（超过 25MB），请分批提交')
  }
  submitting.value = true
  try {
    const d = await api.createBatch({
      images: images.value.map((i) => i.dataUrl),
      phashes: images.value.map((i) => i.phash),
      country: country.value,
      type: type.value,
    })
    batchNo.value = d.batchNo
    const tickets = d.ticketCount || d.acceptedCount || 0
    progress.value = { total: tickets, done: 0, failed: 0, pending: tickets, finished: false, items: [] }
    for (const r of d.receipts) receiptStore.applyReceipt(r)
    // PDF 会被拆成多张票：文件数与票数不一致时说清楚，避免业务员以为少传了
    const splitHint = tickets > (d.fileCount || 0) ? `（${d.fileCount} 个文件，PDF 按页拆成 ${tickets} 张票）` : ''
    if (d.rejected?.length) {
      showToast(`已受理 ${tickets} 张${splitHint}，${d.rejected.length} 个文件被拒：${d.rejected[0].reason}`)
    } else {
      showToast(`已提交 ${tickets} 张${splitHint}，识别在后台进行`)
    }
    startPolling(d.batchNo)
  } catch (e) {
    showToast(e.message || '提交失败')
  } finally {
    submitting.value = false
  }
}

function startPolling(no) {
  stopPolling()
  timer = setInterval(async () => {
    try {
      const p = await api.getBatch(no)
      progress.value = p
      if (p.finished) {
        stopPolling()
        await receiptStore.fetchReceipts(true)
        showToast(p.failed ? `识别完成：成功${p.total - p.failed}张，失败${p.failed}张` : '识别完成，请逐张确认')
      }
    } catch {
      stopPolling()
    }
  }, 3000)
}

function stopPolling() {
  if (timer) clearInterval(timer)
  timer = null
}

onUnmounted(stopPolling)

// 重试批次内失败项：服务端换新的幂等键重新提交，票据编号不变
async function retryFailed() {
  try {
    const r = await api.retryBatch(batchNo.value)
    // PDF 拆页失败无法单独重传单页，服务端会把这类文件跳过并给出原因
    if (r.skipped?.length) {
      showToast(`已重提 ${r.retried} 个文件；${r.skipped.length} 个 PDF 需删除后重新上传`)
    } else {
      showToast(`已重新提交 ${r.retried} 个文件`)
    }
    startPolling(batchNo.value)
  } catch (e) {
    showToast(e.message || '重试失败')
  }
}

// 取消整批：未开始的票据置“已取消”，已在识别的会跑完
async function cancelCurrentBatch() {
  if (cancelling.value || progress.value.finished) return
  try {
    await showConfirmDialog({
      title: '取消本批次？',
      message: '还未开始识别的票据会被取消并标记为失败，正在识别的会继续跑完。',
      confirmButtonText: '取消批次',
      cancelButtonText: '再等等',
    })
  } catch {
    return
  }
  cancelling.value = true
  try {
    await api.cancelBatch(batchNo.value)
    await receiptStore.fetchReceipts(true)
    showToast('已取消未开始的票据')
  } catch (e) {
    showToast(e.message || '取消失败')
  } finally {
    cancelling.value = false
  }
}

function resetBatch() {
  stopPolling()
  batchNo.value = ''
  progress.value = { total: 0, done: 0, failed: 0, pending: 0, finished: false, items: [] }
  images.value = []
}
</script>

<template>
  <div>
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>批量录入票据</h1>
    </div>

    <div class="page-body">
      <!-- 提交后：显示进度，可随时离开 -->
      <template v-if="batchNo">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <div style="font-weight:700" class="tnum">{{ batchNo }}</div>
            <span class="badge" :class="progress.finished ? 'badge-success' : 'badge-warning'">
              {{ progress.finished ? '已完成' : '识别中' }}
            </span>
          </div>

          <div class="progress-track">
            <div class="progress-fill" :style="{ width: percent + '%' }"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-secondary);margin-top:6px">
            <span>已完成 {{ progress.done }} / {{ progress.total }}</span>
            <span v-if="progress.failed" style="color:var(--danger)">失败 {{ progress.failed }}</span>
          </div>
          <!-- 批次耗时取识别服务统计，不用 HTTP 请求耗时 -->
          <div v-if="progress.totalMs" style="font-size:11px;color:var(--text-tertiary);margin-top:4px">
            识别耗时 {{ (progress.totalMs / 1000).toFixed(1) }} 秒<template v-if="progress.autoRetryUsed"> · 已自动重试 1 次</template>
          </div>

          <div v-if="progress.items?.length" style="margin-top:12px;max-height:40vh;overflow-y:auto">
            <div
              v-for="it in progress.items"
              :key="it.id"
              style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:7px 0;border-bottom:1px solid var(--border-light)"
            >
              <span class="tnum">
                {{ it.num }}<template v-if="it.page > 1"> · 第{{ it.page }}页</template>
              </span>
              <span :style="{ color: it.status === 'failed' ? 'var(--danger)' : 'var(--text-secondary)' }">
                {{ it.status === 'failed' ? (it.failReason || '识别失败') : it.status === 'pending' ? '待确认' : it.status === 'recognizing' ? '识别中' : '排队中' }}
              </span>
            </div>
          </div>

          <div class="upload-actions" style="margin-top:14px">
            <button v-if="progress.failed" class="btn btn-outline" @click="retryFailed">重试失败项</button>
            <button
              v-if="!progress.finished"
              class="btn btn-outline"
              :disabled="cancelling"
              @click="cancelCurrentBatch"
            >{{ cancelling ? '取消中…' : '取消批次' }}</button>
            <button class="btn btn-primary" @click="router.push('/receipts')">去票据库确认</button>
          </div>
          <button class="btn btn-outline" style="width:100%;margin-top:10px" type="button" @click="resetBatch">
            再传一批
          </button>
        </div>

        <div class="card text-center text-secondary" style="padding:10px;font-size:12px">
          💡 识别在服务端进行，可以直接离开本页，稍后到票据库确认
        </div>
      </template>

      <!-- 提交前：选择国家/类型并挑图 -->
      <template v-else>
        <div class="card">
          <div class="form-group">
            <label class="form-label">出差国家（全部票据共用）</label>
            <input
              class="form-input picker-input"
              readonly
              :value="`${cur.flag} ${cur.name}`"
              @click="countryPickerShow = true"
            >
          </div>
          <div class="form-group">
            <label class="form-label">币种（自动填充）</label>
            <input class="form-input plain" :value="`${cur.currency} ${cur.name}`" readonly>
          </div>
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">消费类型（全部票据共用）</label>
            <input
              class="form-input picker-input"
              :class="{ placeholder: !type }"
              readonly
              :value="typeLabel"
              @click="typePickerShow = true"
            >
          </div>
        </div>

        <div class="card">
          <label class="form-label">票据图片（每张=一张独立票据）</label>
          <div v-if="!images.length" class="upload-zone" @click="$refs.fileInput.click()">
            <span class="upload-icon">📷</span>
            <div class="upload-text">批量拍照或上传多张票据</div>
            <div class="upload-hint">支持 JPG / PNG / BMP / PDF，单个文件最大10MB</div>
            <div class="upload-hint">一次最多{{ BATCH_LIMIT }}张，提交后可离开页面</div>
            <div class="upload-hint">PDF 会按页拆成多张票；长票分段拍摄请用「录入票据」</div>
          </div>
          <!-- 票据缩略图（横滑，可删除/追加） -->
          <div v-else class="seg-list">
            <div v-for="(img, i) in images" :key="i" class="seg-item">
              <div v-if="isPdfDataUrl(img.dataUrl)" class="seg-pdf">PDF</div>
              <img v-else :src="img.dataUrl" :alt="`票据${i + 1}`">
              <span class="seg-idx">{{ i + 1 }}</span>
              <button class="seg-del" type="button" @click="removeImage(i)">✕</button>
            </div>
            <button v-if="images.length < BATCH_LIMIT" class="seg-add" type="button" @click="$refs.fileInput.click()">＋</button>
          </div>
          <!-- 不设 capture：手机上会弹出“拍照 / 相册 / 文件”选择，而不是直接强制打开相机 -->
          <input ref="fileInput" type="file" accept="image/*,.pdf" multiple class="hidden" @change="onPickImage">
        </div>

        <button class="btn btn-primary btn-lg" :disabled="!images.length || submitting" @click="startBatch">
          {{ submitting ? '提交中…' : `提交批量识别（${images.length}张）` }}
        </button>
      </template>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="country" />

    <van-action-sheet
      v-model:show="typePickerShow"
      description="选择消费类型"
      :actions="typeStore.actions"
      cancel-text="取消"
      @select="(a) => { type = a.key; typePickerShow = false }"
    />
  </div>
</template>

<style scoped>
/* 缩略图列表（横滑，可删除/追加）——与单票录入同款交互 */
.seg-list {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  padding: 6px 2px 8px;
}
.seg-item { position: relative; flex: 0 0 84px; }
.seg-item img {
  width: 84px; height: 84px; object-fit: cover; display: block;
  border-radius: var(--radius-sm); border: 1px solid var(--border-light);
}
.seg-idx {
  position: absolute; left: 4px; bottom: 4px;
  width: 17px; height: 17px; border-radius: 50%;
  background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 10px;
  display: flex; align-items: center; justify-content: center;
}
.seg-del {
  position: absolute; top: -7px; right: -7px;
  width: 19px; height: 19px; border-radius: 50%; border: none;
  background: rgba(0, 0, 0, 0.6); color: #fff; font-size: 11px; line-height: 1;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
}
.seg-add {
  flex: 0 0 84px; height: 84px;
  border: 1.5px dashed var(--border-light); border-radius: var(--radius-sm);
  background: none; color: var(--text-tertiary); font-size: 24px; cursor: pointer;
}

/* PDF 用文字块占位，img 标签渲染不了 PDF */
.seg-pdf {
  width: 84px; height: 84px; display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-sm); border: 1px solid var(--border-light);
  background: #f5f7fa; color: var(--text-secondary);
  font-size: 13px; font-weight: 700; letter-spacing: 1px;
}

/* 批次进度条 */
.progress-track {
  height: 6px;
  border-radius: 3px;
  background: var(--border-light);
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: var(--primary);
  transition: width 0.3s ease;
}

/* 选择型输入框（下拉箭头视觉） */
.picker-input {
  padding-right: 34px;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%239ca3af' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  cursor: pointer;
}
/* 未选择时用浅色占位文案，和已选状态区分 */
.picker-input.placeholder {
  color: var(--text-tertiary);
}
</style>
