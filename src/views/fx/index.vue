<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { COUNTRIES } from '@/config/countries'
import CountryPicker from '@/components/common/CountryPicker.vue'
import { api } from '@/services/api'

const router = useRouter()

// 筛选：国家（必选）+ 日期（可选，精确查某天生效的记录）
const country = ref('PH')
const countryPickerShow = ref(false)
const dateFilter = ref('')
const cur = ref(null) // { currency, current, records }
const loading = ref(false)

const SOURCE_LABELS = { CFETS_MIDDLE: '央行中间价', CFETS_REFERENCE: '中心参考汇率', BOC: '中行折算价', BASE: '本币' }
const sourceLabel = (s) => SOURCE_LABELS[s] || s
const fmtRate = (n) => Number(n).toFixed(n < 0.01 ? 6 : 4)

async function load() {
  loading.value = true
  try {
    cur.value = await api.listFxRates({
      country: country.value,
      ...(dateFilter.value ? { date: dateFilter.value } : {}),
    })
  } catch (e) {
    cur.value = null
    showToast(e.message || '查询失败')
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>汇率档案</h1>
    </div>

    <div class="page-body">
      <!-- 筛选：国家 + 日期 -->
      <div class="card">
        <div class="form-row">
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">国家（币种）</label>
            <input
              class="form-input" readonly
              :value="`${COUNTRIES[country].flag} ${COUNTRIES[country].name}（${COUNTRIES[country].currency}）`"
              @click="countryPickerShow = true"
            >
          </div>
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">生效日期（可选）</label>
            <input v-model="dateFilter" type="date" class="form-input" @change="load">
          </div>
        </div>
      </div>

      <!-- 当前生效值 -->
      <div v-if="cur?.current" class="card" style="display:flex;align-items:center;gap:12px">
        <div style="font-size:30px">{{ COUNTRIES[country].flag }}</div>
        <div style="flex:1">
          <div style="font-size:12px;color:var(--text-secondary)">当前生效 · 1 {{ cur.currency }} 兑人民币</div>
          <div class="tnum" style="font-size:24px;font-weight:700;color:var(--primary)">{{ fmtRate(cur.current.rate) }}</div>
          <div style="font-size:11px;color:var(--text-secondary)">
            {{ sourceLabel(cur.current.source) }} · {{ cur.current.rate_date }}
            <span v-if="cur.current.fallback_days > 0">· T-{{ cur.current.fallback_days }}</span>
          </div>
        </div>
      </div>

      <!-- 档案列表 -->
      <div class="biz-table-wrap">
        <table class="biz-table">
          <thead>
            <tr><th>生效日期</th><th>1 {{ cur?.currency || '' }} = ? CNY</th><th>来源</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in cur?.records || []" :key="r.rate_date + r.source">
              <td class="tnum">{{ r.rate_date }}</td>
              <td class="tnum" style="font-weight:600">{{ fmtRate(r.rate_to_cny) }}</td>
              <td><span class="src-tag">{{ sourceLabel(r.source) }}</span></td>
            </tr>
            <tr v-if="cur && !cur.records.length">
              <td colspan="3" class="empty-text" style="padding:24px 0;text-align:center">
                {{ dateFilter ? `该日期（${dateFilter}）无生效记录` : '暂无汇率记录（尚未同步）' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="loading" class="text-center text-secondary" style="font-size:12px;margin-top:8px">查询中…</div>

      <div class="text-center" style="color:var(--text-tertiary);font-size:11px;margin-top:10px">
        来源优先级：央行中间价 ＞ 中行折算价 ＞ 交易中心参考汇率（同日重复取权威源）
      </div>
    </div>

    <CountryPicker v-model:show="countryPickerShow" v-model="country" @update:model-value="load" />
  </div>
</template>

<style scoped>
.src-tag {
  display: inline-block;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-secondary, #f2f3f5);
  color: var(--text-secondary);
  white-space: nowrap;
}
</style>
