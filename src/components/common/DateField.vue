<script setup>
import { ref } from 'vue'

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '请选择日期' },
  title: { type: String, default: '选择日期' },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue'])

const show = ref(false)
const pickerValue = ref(['2026', '01', '01'])
const minDate = new Date(2000, 0, 1)
const maxDate = new Date(2100, 11, 31)

function open() {
  if (props.disabled) return
  const current = props.modelValue ? new Date(`${props.modelValue}T00:00:00`) : new Date()
  const base = Number.isNaN(current.getTime()) ? new Date() : current
  pickerValue.value = [
    String(base.getFullYear()),
    String(base.getMonth() + 1).padStart(2, '0'),
    String(base.getDate()).padStart(2, '0'),
  ]
  show.value = true
}

function confirm({ selectedValues }) {
  emit('update:modelValue', selectedValues.join('-'))
  show.value = false
}
</script>

<template>
  <button
    type="button"
    class="form-input date-field"
    :class="{ empty: !modelValue }"
    :disabled="disabled"
    @click="open"
  >
    {{ modelValue || placeholder }}
  </button>
  <van-popup v-model:show="show" round position="bottom" style="max-width:420px;left:50%;transform:translateX(-50%)">
    <van-date-picker
      v-model="pickerValue"
      :title="title"
      :min-date="minDate"
      :max-date="maxDate"
      @confirm="confirm"
      @cancel="show = false"
    />
  </van-popup>
</template>

<style scoped>
.date-field {
  text-align: left;
  cursor: pointer;
}

.date-field.empty {
  color: var(--text-tertiary);
}

.date-field:disabled {
  cursor: not-allowed;
  opacity: 0.7;
}
</style>
