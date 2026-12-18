<script setup>
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import {
  blobToDataUrl, dataUrlToBlob, fileToCompressedDataUrl, fileToDataUrl, isAcceptedFile, isPdfDataUrl, isPdfFile,
  isPdfUrl, MAX_UPLOAD_BYTES, stitchDataUrls,
} from '@/utils/image'
import { api, ERP_MODE } from '@/services/api'
import { recognitionToDraft } from '@/services/contract'
import { waitForRecognitionJob } from '@/services/recognition'
import { useReceiptStore } from '@/stores/receipt'

const router = useRouter()
const receiptStore = useReceiptStore()

// 国家作为暂存兜底；消费类型不在录入页选择，统一由识别结果判定、确认页可更正
const country = ref('PH')
const SEGMENT_LIMIT = 5
const images = ref([])          // 压缩后的dataURL数组（顺序=拼接顺序 top→bottom）
const staged = ref(null)        // 已暂存的queued票据（识别失败重试不重复暂存；图片变更时重置）
const recognizing = ref(false)
const countryPickerShow = ref(false)
const uploadExt = ref('jpg')

const cur = computed(() => COUNTRIES[country.value])

// 多选/追加分段（可多次选择累计，超限截断提示）
// PDF 只能单独上传（多页按同一张票据识别），不能与拍照分段混用
async function onPickImage(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = '' // 允许重复选择同一文件
  if (!files.length) return
  const picked = []
  for (const file of files) {
    if (!isAcceptedFile(file)) {
      showToast(`${file.name} 格式不支持（仅 jpg / png / bmp / pdf）`)
      continue
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast(`${file.name} 超过 10MB，请压缩或重新导出`)
      continue
    }
    picked.push(file)
  }
  if (!picked.length) return

  // PDF 分支：独占一张票
  if (picked.some(isPdfFile)) {
    if (picked.length > 1 || images.value.length) {
      showToast('PDF 只能单独上传，请先删除已选文件')
      return
    }
    images.value = [await fileToDataUrl(picked[0])]
    uploadExt.value = 'pdf'
    staged.value = null
    showToast(ERP_MODE ? '已添加 PDF（按页识别）' : '已添加 PDF（多页按同一张票据识别）')
    return
  }

  // 已选 PDF 时不能再追加图片分段
  if (images.value.length && isPdfDataUrl(images.value[0])) {
    showToast('已选择 PDF，如需分段拍照请先删除')
    return
  }

  const remain = SEGMENT_LIMIT - images.value.length
  if (remain <= 0) return showToast(`分段文件超出上限：最多支持${SEGMENT_LIMIT}张`)
  if (picked.length > remain) showToast(`超出上限已截取前${remain}张（最多${SEGMENT_LIMIT}张）`)

  const urls = await Promise.all(picked.slice(0, remain).map((f) => fileToCompressedDataUrl(f, 1280, 0.85)))
  images.value.push(...urls)
  uploadExt.value = 'jpg'
  staged.value = null // 图片已变更：下次识别将重新暂存（原queued票据留存票据库可重试）
  showToast(`已添加${urls.length}张（共${images.value.length}张分段）`)
}

function removeImage(i) {
  images.value.splice(i, 1)
  staged.value = null
}

// 开始识别（识别管线：上传即入库）：暂存queued票据 → 服务端识别流转 → 进确认页
// 识别失败票据保持queued，重试只走识别不重复暂存
async function startRecognize() {
  if (!images.value.length || recognizing.value) return
  recognizing.value = true
  try {
    if (ERP_MODE) {
      await startErpRecognize()
      return
    }
    let receipt = staged.value
    if (!receipt) {
      const d = await api.stageReceipts({ images: images.value, country: country.value, each: false })
      receipt = d.receipts[0]
      staged.value = receipt
      receiptStore.applyReceipt(receipt)
    }
    receipt = await api.recognizeReceipt(receipt.id)
    receiptStore.applyReceipt(receipt)
    receiptStore.startConfirm(receipt.id)
    router.push('/receipt/confirm')
  } catch (e) {
    showToast(e.message || '识别失败，可重试（票据已暂存）')
  } finally {
    recognizing.value = false
  }
}

async function startErpRecognize() {
  receiptStore.clearDraft()
  const blob = await buildUploadBlob()
  const fileName = uploadFileName(blob)
  const pdfMode = String(blob.type || '').toLowerCase() === 'application/pdf' || images.value.some(isPdfUrl)

  if (pdfMode) {
    const split = await api.splitPdf(blob, { fileName, crop: 'true' })
    const splitId = split?.splitId
    if (!splitId) throw new Error('PDF 拆页失败，请重新上传')
    try {
      const submitted = await api.submitPdfRecognition(null, {
        clientPdfKey: `pdf-${Date.now()}`,
        clientBatchId: `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        crop: 'true',
        splitId,
      })
      const jobId = submitted?.jobId
      if (!jobId) throw new Error('PDF 识别任务提交失败')
      const job = await waitForRecognitionJob(jobId)
      const successItems = (job?.items || []).filter((item) => item.status === 'SUCCESS')
      if (!successItems.length) throw new Error('PDF 未识别到有效票据')
      const drafts = []
      for (const item of successItems) {
        const result = await api.getRecognitionBatchItem(jobId, item.index)
        drafts.push(recognitionToDraft(result, {
          splitId,
          page: item.index,
          imageUrl: api.pdfSplitPageUrl(splitId, item.index),
        }))
      }
      receiptStore.setDraftQueue(drafts)
      showToast(drafts.length > 1 ? `PDF 识别完成，共${drafts.length}页待确认` : 'PDF 识别完成')
      router.push('/receipt/confirm')
    } catch (e) {
      api.deletePdfSplit(splitId).catch(() => {})
      throw e
    }
    return
  }

  const result = await api.recognizeVoucher(blob, { fileName })
  const preview = images.value.length === 1 ? images.value[0] : await blobToDataUrl(blob)
  receiptStore.setDraft(recognitionToDraft(result, { imageUrl: preview }))
  showToast('识别完成，请确认票据信息')
  router.push('/receipt/confirm')
}

// ERP 上传只收单文件：多段票据先在客户端纵向拼接
async function buildUploadBlob() {
  if (images.value.length === 1) return dataUrlToBlob(images.value[0])
  if (images.value.some(isPdfUrl)) throw new Error('PDF 不支持分段拼接，请单张上传')
  return stitchDataUrls(images.value)
}

function uploadFileName(blob) {
  const mimeExt = {
    'application/pdf': 'pdf',
    'image/png': 'png',
    'image/bmp': 'bmp',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
  }[String(blob.type || '').toLowerCase()]
  return `receipt-${Date.now()}.${mimeExt || uploadExt.value || 'jpg'}`
}
</script>

<template>
  <div>
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>录入票据</h1>
    </div>

    <div class="page-body">
      <div class="card">
        <div class="form-group">
          <label class="form-label">出差国家</label>
          <input
            class="form-input picker-input"
            readonly
            :value="`${cur.flag} ${cur.name}`"
            @click="countryPickerShow = true"
          >
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label class="form-label">币种（自动填充）</label>
          <input class="form-input plain" :value="`${cur.currency} ${cur.name}`" readonly>
        </div>
      </div>

      <div class="card">
        <label class="form-label">票据图片</label>
        <div v-if="!images.length" class="upload-zone" @click="$refs.fileInput.click()">
          <span class="upload-icon">📷</span>
          <div class="upload-text">拍照或上传票据图片</div>
          <div class="upload-hint">支持 JPG / PNG / BMP / PDF，单个文件最大10MB</div>
          <div class="upload-hint">长票据可分段拍摄，最多5张，按添加顺序拼接</div>
          <div class="upload-hint">
            {{ ERP_MODE ? 'PDF 只能单独上传，会按页识别并逐页确认' : 'PDF 只能单独上传，多页会按同一张票据识别' }}
          </div>
        </div>
        <!-- 分段缩略图（横滑，序号=拼接顺序 top→bottom） -->
        <div v-else class="seg-list">
          <div v-for="(img, i) in images" :key="i" class="seg-item">
            <div v-if="isPdfDataUrl(img)" class="seg-pdf">PDF</div>
            <img v-else :src="img" :alt="`分段${i + 1}`">
            <span class="seg-idx">{{ i + 1 }}</span>
            <button class="seg-del" type="button" @click="removeImage(i)">✕</button>
          </div>
          <button v-if="images.length < SEGMENT_LIMIT" class="seg-add" type="button" @click="$refs.fileInput.click()">＋</button>
        </div>
        <!-- 不设 capture：手机上会弹出“拍照 / 相册 / 文件”选择，而不是直接强制打开相机 -->
        <input ref="fileInput" type="file" accept="image/*,.pdf" multiple class="hidden" @change="onPickImage">
      </div>

      <div class="form-hint">未选国家也没关系，识别结果会以票面为准自动更正。</div>

      <div v-if="ERP_MODE" class="upload-hint" style="padding:0 2px 10px">
        上传后调用识别服务，确认票据信息后再写入 BIP 库
      </div>
      <button class="btn btn-primary btn-lg" :disabled="!images.length" @click="startRecognize">
        {{ ERP_MODE ? '⬆️ 上传并识别' : '🔍 开始识别' }}
      </button>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="country" />

    <!-- AI识别中遮罩 -->
    <div v-if="recognizing" class="scan-mask">
      <div class="scan-card">
        <div class="scan-img">
          <img v-if="images[0] && !isPdfUrl(images[0])" :src="images[0]" alt="">
          <div v-else-if="images[0]" class="ph">📄</div>
          <div v-else class="ph">🧾</div>
          <div class="scan-line"></div>
        </div>
        <div class="scan-txt">AI 识别中，请稍候…</div>
        <div class="scan-txt" style="font-size:11px;margin-top:4px">正在提取日期 / 明细 / 金额<template v-if="images.length > 1">（{{ images.length }}段拼接）</template></div>
        <div class="scan-txt" style="font-size:11px;margin-top:4px;color:var(--text-tertiary)">通常 10 秒内完成，请勿关闭页面</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 分段缩略图列表（横滑，序号=拼接顺序） */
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
.pdf-thumb {
  width: 84px; height: 84px; border-radius: var(--radius-sm);
  border: 1px solid var(--border-light); background: var(--bg-page);
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 2px; font-size: 24px; color: var(--text-secondary);
}
.pdf-thumb span { font-size: 10px; letter-spacing: 1px; }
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

/* PDF 用文字块占位，图片标签渲染不了 PDF */
.seg-pdf {
  width: 84px; height: 84px; display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-sm); border: 1px solid var(--border-light);
  background: #f5f7fa; color: var(--text-secondary);
  font-size: 13px; font-weight: 700; letter-spacing: 1px;
}

.form-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  line-height: 1.6;
  margin-top: 4px;
}

/* 选择型输入框（下拉箭头视觉） */
.picker-input {
  padding-right: 34px;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%239ca3af' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  cursor: pointer;
}
</style>
