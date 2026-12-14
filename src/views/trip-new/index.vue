<script setup>
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import DateField from '@/components/common/DateField.vue'
import { useTripStore } from '@/stores/trip'
import { useReceiptStore } from '@/stores/receipt'
import { api } from '@/services/api'

const route = useRoute()
const router = useRouter()
const tripStore = useTripStore()
const receiptStore = useReceiptStore()

const title = ref('')
const country = ref('ID')
const dateFrom = ref('')
const dateTo = ref('')
const countryPickerShow = ref(false)
const submitting = ref(false)

const cur = computed(() => COUNTRIES[country.value])

// 提交创建（从票据详情「新建行程」进入时带receiptId，创建后自动归集该票据）
async function submit() {
  if (!title.value.trim()) return showToast('请填写行程标题')
  // 后端按起止日期入库，缺日期会抛空指针，这里先拦住并给明确提示
  if (!dateFrom.value || !dateTo.value) return showToast('请选择行程起止日期')
  if (dateFrom.value > dateTo.value) return showToast('开始日期不能晚于结束日期')
  if (submitting.value) return
  submitting.value = true
  try {
    const trip = await tripStore.createTrip({
      title: title.value.trim(),
      country: country.value,
      dateFrom: dateFrom.value || null,
      dateTo: dateTo.value || null,
    })
    const rid = route.query.receiptId
    if (rid) {
      try {
        await api.addTripReceipts(trip.id, [String(rid)])
        const r = receiptStore.receipts.find((x) => x.id === String(rid))
        if (r) r.tripId = trip.id
        showToast('行程已创建，票据已归集')
      } catch (e) {
        showToast(`行程已创建，归集失败：${e.message}`)
      }
    } else {
      showToast('行程已创建')
    }
    router.replace(`/trip/${trip.id}`)
  } catch (e) {
    showToast(e.message || '创建失败')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div>
    <div class="page-header">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>创建行程</h1>
    </div>

    <div class="page-body">
      <div class="card fade-up">
        <div class="form-group">
          <label class="form-label">行程标题 <span class="req-star">*</span></label>
          <input v-model="title" class="form-input" placeholder="如：2026年12月印尼出差">
        </div>
        <div class="form-group">
          <label class="form-label">国家（决定清单币种，可选）</label>
          <input
            class="form-input" readonly
            :value="`${cur.flag} ${cur.name}（${cur.currency}）`"
            @click="countryPickerShow = true"
          >
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">开始日期</label>
            <DateField v-model="dateFrom" title="选择开始日期" placeholder="开始日期" />
          </div>
          <div class="form-group">
            <label class="form-label">结束日期</label>
            <DateField v-model="dateTo" title="选择结束日期" placeholder="结束日期" />
          </div>
        </div>
      </div>

      <div class="fixed-bottom-bar">
        <div class="text-secondary">行程仅用于归集票据，不影响票据报销状态</div>
        <button class="btn btn-primary btn-sm" style="padding:10px 20px" :disabled="submitting" @click="submit">
          {{ submitting ? '创建中…' : '创建行程' }}
        </button>
      </div>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="country" />
  </div>
</template>
