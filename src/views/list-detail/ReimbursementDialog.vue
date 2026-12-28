<script setup>
import { reactive, ref, watch } from 'vue'
import { fmtRmb } from '@/utils/format'
import {
  buildListReimbursementRequest,
  createReimbursementForm,
  reimbursementTitleFor,
} from '@/services/listReimbursement'
import { ownerStorage } from '@/utils/owner'

const props = defineProps({
  show: { type: Boolean, default: false },
  list: { type: Object, required: true },
  busy: { type: Boolean, default: false },
  submitError: { type: String, default: '' },
})
const emit = defineEmits(['update:show', 'submit'])

function currentFormDefaults() {
  return createReimbursementForm(props.list, ownerStorage.getProfile() || {})
}

const form = reactive(currentFormDefaults())
const formError = ref('')
const manageOrgTouched = ref(false)

watch(
  () => props.list?.id,
  () => {
    Object.assign(form, currentFormDefaults())
    formError.value = ''
    manageOrgTouched.value = false
  },
)

watch(
  () => form.dept,
  (dept) => {
    if (!manageOrgTouched.value) form.manageOrg = dept
  },
)

watch(
  () => props.show,
  (show) => {
    if (show) formError.value = ''
  },
)

function close() {
  if (!props.busy) emit('update:show', false)
}

function submit() {
  if (props.busy) return
  const built = buildListReimbursementRequest(props.list, form)
  if (!built.ok) {
    formError.value = built.message
    return
  }
  formError.value = ''
  emit('submit', built.body)
}
</script>

<template>
  <van-popup
    :show="show"
    position="bottom"
    round
    :close-on-click-overlay="!busy"
    :style="{ maxWidth: '420px', left: '50%', transform: 'translateX(-50%)' }"
    @update:show="(value) => { if (!busy) emit('update:show', value) }"
  >
    <form class="report-sheet" novalidate @submit.prevent="submit">
      <div class="report-sheet-head">
        <div>
          <div class="report-sheet-kicker">{{ list.num }}</div>
          <h2>生成{{ reimbursementTitleFor(list) }}</h2>
        </div>
        <button type="button" class="report-close" :disabled="busy" aria-label="关闭" @click="close">×</button>
      </div>

      <div class="report-summary">
        {{ list.items?.length || 0 }} 张票据 · 人民币合计 {{ fmtRmb(list.totalRmb) }}
      </div>
      <div class="report-tip">
        金额和汇率沿用清单内每张票据已锁定的值。本次仅保存报销单，不提交审批。
      </div>

      <section class="report-section">
        <div class="report-section-title">确认必要信息</div>
        <div class="report-section-tip">默认值取自当前登录用户的员工档案，均可修改。</div>
        <label class="form-group">
          <span class="form-label">费用承担组织<span class="req-star">*</span></span>
          <input v-model="form.org" class="form-input" maxlength="180" placeholder="组织编码或名称" :disabled="busy">
        </label>
        <label class="form-group">
          <span class="form-label">部门<span class="req-star">*</span></span>
          <input v-model="form.dept" class="form-input" maxlength="180" placeholder="部门编码或名称" :disabled="busy">
        </label>
        <label class="form-group">
          <span class="form-label">费用承担部门（利润中心）<span class="req-star">*</span></span>
          <input v-model="form.costDept" class="form-input" maxlength="180" placeholder="利润中心编码或名称，不等于员工部门" :disabled="busy">
        </label>
      </section>

      <details class="report-details">
        <summary>已按清单带出其他信息，可展开调整</summary>
        <div class="report-details-body">
          <label class="form-group">
            <span class="form-label">内部管理单位</span>
            <input
              v-model="form.manageOrg"
              class="form-input"
              maxlength="180"
              placeholder="默认同部门"
              :disabled="busy"
              @input="manageOrgTouched = true"
            >
          </label>
          <label class="form-group">
            <span class="form-label">项目</span>
            <input v-model="form.project" class="form-input" maxlength="180" :disabled="busy">
          </label>
          <label class="form-group">
            <span class="form-label">摘要和用途</span>
            <input v-model="form.reason" class="form-input" maxlength="180" :disabled="busy">
          </label>
          <label class="form-group">
            <span class="form-label">费用项目</span>
            <input v-model="form.busimemo" class="form-input" maxlength="180" placeholder="默认 0107" :disabled="busy">
          </label>
        </div>
      </details>

      <details v-if="list.bizType === 'TRAVEL'" class="report-details">
        <summary>差旅信息（选填）</summary>
        <div class="report-details-body">
          <label class="form-group">
            <span class="form-label">出差申请单号</span>
            <input v-model="form.travelApplyNo" class="form-input" maxlength="180" :disabled="busy">
          </label>
          <label class="form-group">
            <span class="form-label">地点和事由</span>
            <input v-model="form.placeReason" class="form-input" maxlength="180" :disabled="busy">
          </label>
          <div class="form-row">
            <label class="form-group">
              <span class="form-label">出发城市</span>
              <input v-model="form.startCity" class="form-input" maxlength="180" :disabled="busy">
            </label>
            <label class="form-group">
              <span class="form-label">到达城市</span>
              <input v-model="form.destCity" class="form-input" maxlength="180" :disabled="busy">
            </label>
          </div>
          <div class="form-row">
            <label class="form-group">
              <span class="form-label">是否超标</span>
              <select v-model="form.overStd" class="form-input" :disabled="busy">
                <option value="">不填写</option>
                <option :value="false">否</option>
                <option :value="true">是</option>
              </select>
            </label>
            <label class="form-group">
              <span class="form-label">是否包干</span>
              <select v-model="form.packaged" class="form-input" :disabled="busy">
                <option value="">不填写</option>
                <option :value="false">否</option>
                <option :value="true">是</option>
              </select>
            </label>
          </div>
          <label class="form-group">
            <span class="form-label">免费午餐天数</span>
            <input
              v-model="form.lunchDays"
              class="form-input"
              type="number"
              min="0"
              step="1"
              inputmode="numeric"
              placeholder="选填，不可为负数"
              :disabled="busy"
            >
          </label>
        </div>
      </details>

      <div v-if="formError || submitError" class="report-error" role="alert">
        {{ formError || submitError }}
      </div>

      <div class="report-actions">
        <button type="button" class="btn btn-outline" :disabled="busy" @click="close">取消</button>
        <button type="submit" class="btn btn-primary" :disabled="busy">
          {{ busy ? '生成中…' : '确认生成报销单' }}
        </button>
      </div>
    </form>
  </van-popup>
</template>

<style scoped>
.report-sheet {
  max-height: 88vh;
  overflow-y: auto;
  padding: 18px 16px calc(18px + env(safe-area-inset-bottom));
  background: #fff;
}
.report-sheet-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.report-sheet-kicker {
  margin-bottom: 2px;
  color: var(--text-secondary);
  font-size: 11px;
}
.report-sheet h2 {
  font-size: 17px;
  line-height: 1.35;
}
.report-close {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 50%;
  background: #f2f4f7;
  color: var(--text-secondary);
  font-size: 20px;
  line-height: 28px;
  cursor: pointer;
}
.report-summary {
  margin-top: 10px;
  font-size: 12px;
  font-weight: 600;
}
.report-tip {
  margin-top: 5px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.report-section {
  margin-top: 16px;
  padding: 13px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: #fafbfc;
}
.report-section-title {
  margin-bottom: 4px;
  font-size: 13px;
  font-weight: 700;
}
.report-section-tip {
  margin-bottom: 10px;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.5;
}
.report-section .form-group:last-child {
  margin-bottom: 0;
}
.report-details {
  margin-top: 10px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: #fff;
}
.report-details summary {
  padding: 12px 13px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.report-details-body {
  padding: 2px 13px 13px;
  border-top: 1px solid var(--border-light);
}
.report-details-body .form-group:first-child {
  margin-top: 11px;
}
.report-details-body .form-row {
  align-items: end;
}
.report-error {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--danger-light);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}
.report-actions {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}
.report-actions .btn {
  flex: 1;
}
</style>
