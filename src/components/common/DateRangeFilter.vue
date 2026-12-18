<script setup>
import { computed, reactive, ref } from 'vue'
import { showToast } from 'vant'

// 日期区间筛选：票据库（按票据日期）与费用清单（按创建日期）共用
// 交互固定为「点按钮 → 弹层选区间 → 确定后生效」；快捷区间与起止日期滚轮都在这一个组件里
// 用法：<DateRangeFilter v-model:from="dateFrom" v-model:to="dateTo" title="按票据日期筛选" />
const props = defineProps({
  from: { type: String, default: '' },
  to: { type: String, default: '' },
  title: { type: String, default: '按日期筛选' },
})
const emit = defineEmits(['update:from', 'update:to'])

const showPop = ref(false)
// 弹层内的临时区间：点确定前不影响列表
const draft = reactive({ from: '', to: '' })

const showDayPicker = ref(false)
const pickerTarget = ref('from') // 当前在选的是开始日期还是结束日期
const pickerValue = ref(['2026', '01', '01']) // van-date-picker 需要字符串数组
const PICKER_MIN = new Date(2000, 0, 1)
const PICKER_MAX = new Date(2035, 11, 31)

// 按钮文案：未选显示「日期」，已选显示 月-日 ~ 月-日
const buttonLabel = computed(() => {
  if (!props.from && !props.to) return '日期'
  const short = (d) => (d ? d.slice(5) : '…')
  return `${short(props.from)}~${short(props.to)}`
})
const hasValue = computed(() => !!props.from || !!props.to)

function open() {
  draft.from = props.from
  draft.to = props.to
  showPop.value = true
}

function apply() {
  if (draft.from && draft.to && draft.from > draft.to) {
    return showToast('开始日期不能晚于结束日期')
  }
  emit('update:from', draft.from)
  emit('update:to', draft.to)
  showPop.value = false
}

// 日期对象 → YYYY-MM-DD（按本地时区，避免 toISOString 在月初/月末偏移一天）
function toDateText(date) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}

// 快捷区间：days=0 表示本月
function pickQuickRange(days) {
  const today = new Date()
  if (days === 0) {
    draft.from = toDateText(new Date(today.getFullYear(), today.getMonth(), 1))
    draft.to = toDateText(today)
    return
  }
  draft.from = toDateText(new Date(today.getTime() - (days - 1) * 86400000))
  draft.to = toDateText(today)
}

function clearDraft() {
  draft.from = ''
  draft.to = ''
}

// 打开滚轮：已有值定位到已选日期，没选过默认停在今天
function openDayPicker(target) {
  pickerTarget.value = target
  const current = draft[target] ? new Date(`${draft[target]}T00:00:00`) : new Date()
  const base = Number.isNaN(current.getTime()) ? new Date() : current
  pickerValue.value = [
    String(base.getFullYear()),
    String(base.getMonth() + 1).padStart(2, '0'),
    String(base.getDate()).padStart(2, '0'),
  ]
  showDayPicker.value = true
}

// 滚轮确定：把 ['2026','12','09'] 拼回 YYYY-MM-DD 写进草稿，仍需点「确定」才生效
function confirmDay({ selectedValues }) {
  draft[pickerTarget.value] = selectedValues.join('-')
  showDayPicker.value = false
}
</script>

<template>
  <button class="date-btn" :class="{ active: hasValue }" type="button" @click="open">
    <span class="date-ico">📅</span>{{ buttonLabel }}
  </button>

  <van-popup v-model:show="showPop" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
    <div class="pop-body">
      <div class="pop-title">{{ title }}</div>
      <div class="quick-row">
        <button class="af-chip" type="button" @click="pickQuickRange(7)">近7天</button>
        <button class="af-chip" type="button" @click="pickQuickRange(30)">近30天</button>
        <button class="af-chip" type="button" @click="pickQuickRange(0)">本月</button>
        <button class="af-chip" type="button" @click="clearDraft">清除</button>
      </div>
      <div class="date-row">
        <button class="date-pick" :class="{ empty: !draft.from }" type="button" @click="openDayPicker('from')">
          {{ draft.from || '开始日期' }}
        </button>
        <span class="date-sep">至</span>
        <button class="date-pick" :class="{ empty: !draft.to }" type="button" @click="openDayPicker('to')">
          {{ draft.to || '结束日期' }}
        </button>
      </div>
      <button class="btn btn-primary" style="width:100%;margin-top:14px" type="button" @click="apply">确定</button>
    </div>
  </van-popup>

  <!-- 滚轮选完先回到区间弹层，再点「确定」才改写列表 -->
  <van-popup v-model:show="showDayPicker" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
    <van-date-picker
      v-model="pickerValue"
      :title="pickerTarget === 'from' ? '选择开始日期' : '选择结束日期'"
      :min-date="PICKER_MIN"
      :max-date="PICKER_MAX"
      @confirm="confirmDay"
      @cancel="showDayPicker = false"
    />
  </van-popup>
</template>

<style scoped>
/* 触发按钮：外观与查询输入框一致 */
.date-btn {
  flex: none;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius);
  background: var(--card);
  color: var(--text-secondary);
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.date-btn.active {
  color: var(--primary);
  border-color: var(--primary);
  background: var(--primary-light);
}
.date-ico { font-size: 13px; }

/* ===== 区间弹层 ===== */
.pop-body { padding: 18px 16px calc(18px + env(safe-area-inset-bottom)); }
.pop-title { font-size: 16px; font-weight: 600; margin-bottom: 14px; }
.quick-row { display: flex; gap: 8px; margin-bottom: 12px; }
.af-chip {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: 14px;
  border: 1px solid var(--primary);
  background: var(--primary-light);
  color: var(--primary);
  font-size: 12px;
  cursor: pointer;
}
.af-chip:active { opacity: 0.7; }
.date-row { display: flex; align-items: center; gap: 8px; }
.date-sep { font-size: 12px; color: var(--text-secondary); }
/* 日期按钮：外观与输入框一致，点击后弹出滚轮 */
.date-pick {
  flex: 1;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
  font-family: inherit;
  font-size: 14px;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.date-pick.empty { color: var(--text-tertiary); }
</style>
