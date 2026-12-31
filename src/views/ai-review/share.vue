<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { showImagePreview } from 'vant'
import { getAiReviewShare } from '@/services/aiReviewShareApi'
import { resolveGatewayUrl } from '@/services/gateway'
import { decodePayload } from '@/utils/aiReviewShare'
import { COUNTRIES } from '@/config/countries'
import { CURRENCY_INFO, fmtMoney, fmtRmb, fmtTs } from '@/utils/format'

const route = useRoute()
const payload = ref(null)
const error = ref('')
const selectedIndex = ref(0)

onMounted(async () => {
  try {
    // 优先读路由参数 /#/ai-review/{token}，兼容老的 ?token= 形式
    const token = route.params.token || route.query.token
    if (token) {
      // 后端分享服务直接返回票据快照对象
      payload.value = await getAiReviewShare(String(token))
    } else {
      payload.value = await decodePayload(route.query.d)
    }
    selectedIndex.value = 0
  } catch (e) {
    error.value = e.message || '分享链接无效或已损坏'
  }
})

// 把后端单票快照适配成页面使用的结构。
// 后端金额是最小货币单位（分），这里按币种小数位换算成元，再交给 fmtMoney 展示。
const adapted = computed(() => {
  const p = payload.value
  if (!p) return null
  const item = (p.items || [])[0] || {}
  const decimals = CURRENCY_INFO[item.currency]?.decimals ?? 2
  const toYuan = (minor) => (minor == null ? null : Number(minor) / Math.pow(10, decimals))
  return {
    scope: p.scope,
    generatedAt: p.generatedAt,
    receipt: {
      id: item.receiptId,
      num: item.receiptNum,
      billDate: item.billDate,
      merchant: item.merchant,
      description: item.description,
      bizType: item.bizType,
      currency: item.currency,
      total: toYuan(item.totalAmount),
      taxAmount: toYuan(item.taxAmount),
      projectNo: item.projectNo,
      participants: item.participants,
      status: item.receiptStatus,
      warnings: item.warnings || [],
      confidenceLevel: item.confidenceLevel,
      // 快照目前没返回这些字段，先按常见命名都兼容一遍，后端补上后页面自动就能显示
      rate: item.exchangeRate ?? item.rate ?? null,
      amountCny: item.amountCny == null ? null : Number(item.amountCny) / 100,
      expenseTypeLabel: item.expenseTypeName ?? item.expenseTypeLabel ?? item.expenseType ?? null,
      countryLabel: item.countryName ?? item.countryLabel ?? item.country ?? null,
      invoiceNo: item.invoiceNo ?? null,
      remark: item.remark ?? null,
      // 票级单价与数量：票据表里是"元"口径的字符串，直接转数字展示
      unitPrice: item.unitPrice == null ? null : Number(item.unitPrice),
      quantity: item.quantity == null ? null : Number(item.quantity),
    },
    details: (item.lineItems || []).map((line) => ({
      lineNo: line.lineNo,
      name: line.name,
      nameZh: line.nameZh ?? null,
      quantity: line.quantity,
      unitPrice: line.unitPrice == null ? null : Number(line.unitPrice),
      amount: toYuan(line.amount),
      // 人民币金额固定 2 位小数，不跟原币小数位走
      amountCny: line.amountCny == null ? null : Number(line.amountCny) / 100,
      modified: line.modified === true || line.modified === 1,
    })),
    images: (item.images || []).map((image) => ({ page: image.page, url: image.url })),
    checks: normalizeChecks(p.aiCheck && p.aiCheck.items),
    duplicates: item.duplicates || [],
    // 后端暂不提供修改留痕与字段级提示，页面按空数据处理
    history: [],
    notes: [],
    fieldHints: [],
    fieldChanges: {},
    fieldConfidence: {},
    people: {},
  }
})

// 当前只支持单票分享，清单模式不再使用
const isList = computed(() => false)
const receiptItems = computed(() => [])
const current = computed(() => adapted.value || {})

const list = computed(() => ({}))
const summary = computed(() => ({}))
const receipt = computed(() => current.value.receipt || {})
const details = computed(() => current.value.details || [])
const history = computed(() => current.value.history || [])
// 后端返回的是 https://网关域名/iuap-api-gateway/... 绝对地址，
// 浏览器直连会因为没有 access_token 取不到图（实测返回「access_token不能为空」），
// 所以这里只保留路径部分，再统一补上网关前缀与 access_token
function toGatewayPath(url) {
  if (!url) return ''
  const matched = /^https?:\/\/[^/]+(\/.*)$/i.exec(url)
  return matched ? matched[1] : url
}

const images = computed(() => (current.value.images || [])
  .map((image) => resolveGatewayUrl(toGatewayPath(typeof image === 'string' ? image : image?.url)))
  .filter(Boolean))
const checks = computed(() => current.value.checks || [])
const notes = computed(() => current.value.notes || [])
const duplicates = computed(() => current.value.duplicates || [])
const headerAmountCny = computed(() => (
  isList.value ? summary.value.totalCny : receipt.value.amountCny
))
// 原币标识：总价、税额、明细金额都是原币口径，标题上带出币种，避免和人民币金额混淆
const currencySuffix = computed(() => `（${receipt.value.currency || '原币'}）`)

// 后端检查项契约：{ checkItem, level: BLOCK/WARN, detail }
// 页面统一用 { key, status, label, text }，BLOCK 视为不通过、WARN 视为需核对
const CHECK_STATUS = { PASS: 'pass', WARN: 'warn', FAIL: 'fail' }

function normalizeChecks(rawChecks) {
  return (rawChecks || []).map((check, index) => ({
    key: check.key || check.fieldName || `check-${index}`,
    status: check.status || CHECK_STATUS[check.result] || (check.level === 'BLOCK' ? 'fail' : 'warn'),
    label: check.label || check.checkItem || '检查项',
    text: check.text || [check.detail, check.evidence].filter(Boolean).join(' · '),
  }))
}

const ACTION_LABELS = {
  CREATE: '创建',
  CONFIRM: '确认',
  UPDATE: '修改',
  DELETE: '删除',
}

// 国家后端可能给 TR 这类代码，统一转成中文名再展示
function countryText(value) {
  if (!value) return ''
  const code = String(value).trim().toUpperCase()
  return COUNTRIES[code]?.name || String(value)
}

const fields = computed(() => {
  const r = receipt.value
  return [
    { key: 'date', label: '日期', value: r.billDate || '—' },
    { key: 'merchant', label: '商户', value: r.merchant || '—' },
    { key: 'expenseType', label: '消费类型', value: r.expenseTypeLabel || r.expenseType || '—' },
    { key: 'country', label: '国家', value: countryText(r.countryLabel || r.country) || '—' },
    { key: 'currency', label: '币种', value: r.currency || '—' },
    { key: 'taxAmount', label: `税额${currencySuffix.value}`, value: r.taxAmount != null ? fmtMoney(r.taxAmount, r.currency) : '—' },
    { key: 'unitPrice', label: '单价', value: r.unitPrice != null ? fmtMoney(r.unitPrice, r.currency) : '—' },
    { key: 'quantity', label: '数量', value: r.quantity != null ? r.quantity : '—' },
    { key: 'projectNo', label: '项目或课题号', value: r.projectNo || '—' },
    { key: 'participants', label: '参与人', value: r.participants || '—' },
    { key: 'remark', label: '备注', value: r.remark || '—' },
  ]
})

// 字段级提示、修改留痕、字段置信度
function hintsFor(field) {
  return (current.value?.fieldHints || []).filter((hint) => hint.field === field)
}

function changesFor(field) {
  const change = current.value?.fieldChanges?.[field]
  return change ? [change] : []
}

function confidenceOf(field) {
  return current.value?.fieldConfidence?.[field] ?? null
}

function confidenceClass(score) {
  if (score == null) return ''
  if (score < 60) return 'is-low'
  if (score < 80) return 'is-mid'
  return 'is-high'
}

// 金额相关提示统一放在金额条下面
const amountHints = computed(() => [...hintsFor('rate'), ...hintsFor('total')])

function checkIcon(status) {
  if (status === 'pass') return '✓'
  if (status === 'warn') return '!'
  if (status === 'fail') return '×'
  return '—'
}

function historyText(log) {
  if (log.actionType === 'UPDATE' && log.fieldName) {
    const before = log.beforeValue == null || log.beforeValue === '' ? '空' : log.beforeValue
    const after = log.afterValue == null || log.afterValue === '' ? '空' : log.afterValue
    return `${log.fieldName}：${before} → ${after}`
  }
  const before = log.beforeValue == null || log.beforeValue === '' ? '' : log.beforeValue
  const after = log.afterValue == null || log.afterValue === '' ? '' : log.afterValue
  if (before || after) return `${before || '—'} → ${after || '—'}`
  return '操作记录'
}

// 图片点击放大：用 Vant 的图片预览，支持双指缩放、双击放大与左右切换
function openImagePreview(index) {
  if (!images.value.length) return
  showImagePreview({
    images: images.value,
    startPosition: index,
    closeable: true,
  })
}

// 历史接口返回 actorName 时直接用；没有时用登录人 userId/ownerId 映射兜底
function actorName(log) {
  if (log.actorName) return log.actorName
  const people = current.value?.people || payload.value?.people || {}
  return people[log.actorId] || '未知用户'
}
</script>

<template>
  <div class="ai-page">
    <div v-if="error" class="ai-error">
      <div class="ai-error-title">无法打开审核页</div>
      <div class="ai-error-text">{{ error }}</div>
    </div>

    <div v-else-if="adapted" class="ai-shell">
      <header class="ai-header">
        <div class="ai-header-main">
          <div class="ai-list-title">{{ list.title || (isList ? '费用清单' : '票据辅助审核') }}</div>
          <div class="ai-list-meta">
            <span v-if="list.num">{{ list.num }}</span>
            <span v-if="isList">共 {{ receiptItems.length }} 张票</span>
            <span v-else-if="receipt.num">{{ receipt.num }}</span>
            <span>生成于 {{ fmtTs(adapted.generatedAt) }}</span>
          </div>
        </div>
        <div class="ai-amount">
          <div class="ai-amount-label">人民币总价</div>
          <div class="ai-amount-value">{{ headerAmountCny != null ? fmtRmb(headerAmountCny) : '—' }}</div>
        </div>
      </header>

      <section v-if="isList" class="ai-card ai-receipt-selector">
        <div class="ai-card-title">票据列表（{{ receiptItems.length }}）</div>
        <div class="ai-receipt-list">
          <div
            v-for="(item, index) in receiptItems"
            :key="item.receipt?.id || index"
            class="ai-receipt-item"
            :class="{ active: index === selectedIndex }"
            @click="selectedIndex = index"
          >
            <span class="ai-receipt-num">{{ item.receipt?.num || `#${index + 1}` }}</span>
            <span class="ai-receipt-merchant">{{ item.receipt?.merchant || item.receipt?.description || '—' }}</span>
            <span class="ai-receipt-amount">
              {{ item.receipt?.total != null ? fmtMoney(item.receipt.total, item.receipt.currency) : '—' }}
            </span>
          </div>
        </div>
      </section>

      <div class="ai-grid">
        <section class="ai-card ai-images">
          <div class="ai-card-title">票据原图</div>
          <div v-if="images.length" class="ai-image-list">
            <img
              v-for="(image, index) in images"
              :key="index"
              :src="image"
              :alt="`票据原图 ${index + 1}`"
              class="ai-image"
              title="点击放大"
              @click="openImagePreview(index)"
            >
            <div class="ai-image-note">点击图片可放大查看</div>
          </div>
          <div v-else class="ai-empty">
            {{ isList ? '清单级分享暂不携带图片' : '未获取到票据图片' }}
          </div>
        </section>

        <section class="ai-card">
          <div class="ai-card-title">票据明细</div>
          <div class="ai-amount-strip">
            <div class="ai-amount-item">
              <span>总价{{ currencySuffix }}</span>
              <strong>{{ receipt.total != null ? fmtMoney(receipt.total, receipt.currency) : '—' }}</strong>
            </div>
            <div class="ai-amount-item">
              <span>汇率</span>
              <strong>{{ receipt.rate != null ? receipt.rate : '—' }}</strong>
            </div>
            <div class="ai-amount-item ai-amount-item-rmb">
              <span>人民币金额</span>
              <strong>{{ receipt.amountCny != null ? fmtRmb(receipt.amountCny) : '—' }}</strong>
            </div>
          </div>
          <div v-if="amountHints.length" class="ai-amount-hints">
            <div
              v-for="hint in amountHints"
              :key="hint.text"
              class="ai-field-hint"
              :class="`is-${hint.level}`"
            >{{ hint.text }}</div>
          </div>
          <dl class="ai-fields">
            <template v-for="field in fields" :key="field.key">
              <dt>
                {{ field.label }}
                <span
                  v-if="confidenceOf(field.key) != null"
                  class="ai-field-conf"
                  :class="confidenceClass(confidenceOf(field.key))"
                >置信 {{ confidenceOf(field.key) }}</span>
              </dt>
              <dd :class="{ 'ai-muted': field.value === '—' }">
                {{ field.value }}
                <span v-if="changesFor(field.key).length" class="ai-field-modified">已修改</span>
                <div
                  v-for="hint in hintsFor(field.key)"
                  :key="hint.text"
                  class="ai-field-hint"
                  :class="`is-${hint.level}`"
                >{{ hint.text }}</div>
                <div v-for="change in changesFor(field.key)" :key="change.logTs" class="ai-field-change">
                  原值 {{ change.before == null || change.before === '' ? '空' : change.before }}
                  → {{ change.after == null || change.after === '' ? '空' : change.after }}
                  <span v-if="change.actorName"> · {{ change.actorName }}</span>
                </div>
              </dd>
            </template>
          </dl>
        </section>

        <section class="ai-card ai-checks">
          <div class="ai-card-title">AI 辅助审核</div>
          <div class="ai-check-list">
            <div v-for="check in checks" :key="check.key" class="ai-check" :class="`is-${check.status}`">
              <span class="ai-check-icon">{{ checkIcon(check.status) }}</span>
              <div class="ai-check-body">
                <div class="ai-check-label">{{ check.label }}</div>
                <div class="ai-check-text">{{ check.text }}</div>
              </div>
            </div>
          </div>

          <div v-if="duplicates.length" class="ai-sub-block">
            <div class="ai-sub-title">疑似重复</div>
            <ul class="ai-warning-list">
              <li v-for="(duplicate, index) in duplicates" :key="duplicate.receiptNum || index">
                疑似与票据 {{ duplicate.receiptNum || '—' }} 重复
                （{{ (duplicate.matchedFields || []).join('、') }}<template v-if="duplicate.merchantMatched === false">，商户名不一致</template>）
              </li>
            </ul>
          </div>

          <div v-if="receipt.warnings && receipt.warnings.length" class="ai-sub-block">
            <div class="ai-sub-title">复核提示</div>
            <ul class="ai-warning-list">
              <li v-for="(warning, index) in receipt.warnings" :key="index">{{ warning }}</li>
            </ul>
          </div>

          <details v-if="notes.length" class="ai-sub-block ai-notes">
            <summary class="ai-sub-title">数据完整度说明</summary>
            <ul class="ai-note-list">
              <li v-for="(note, index) in notes" :key="index">{{ note }}</li>
            </ul>
          </details>
        </section>
      </div>

      <section class="ai-card ai-details">
        <div class="ai-card-title">消费明细行</div>
        <div v-if="details.length" class="ai-table-wrap">
          <table class="ai-table">
            <thead>
              <tr>
                <th>#</th>
                <th>明细</th>
                <th>数量</th>
                <th>单价</th>
                <th>金额{{ currencySuffix }}</th>
                <th>人民币金额</th>
                <th>修改标记</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="detail in details" :key="detail.lineNo">
                <td>{{ detail.lineNo }}</td>
                <td>{{ detail.name }}{{ detail.nameZh ? `（${detail.nameZh}）` : '' }}</td>
                <td>{{ detail.quantity ?? '—' }}</td>
                <td>{{ detail.unitPrice != null ? fmtMoney(detail.unitPrice, receipt.currency) : '—' }}</td>
                <td class="ai-strong">{{ fmtMoney(detail.amount, receipt.currency) }}</td>
                <td>{{ detail.amountCny != null ? fmtRmb(detail.amountCny) : '—' }}</td>
                <td>{{ detail.modified ? '已修改' : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="ai-empty">没有明细行</div>
      </section>

      <section class="ai-card ai-history">
        <div class="ai-card-title">修改记录</div>
        <div v-if="history.length" class="ai-timeline">
          <div v-for="log in history" :key="log.id" class="ai-timeline-item">
            <div class="ai-timeline-time">{{ fmtTs(log.logTs) }}</div>
            <div class="ai-timeline-body">
              <div class="ai-timeline-head">
                <span class="ai-action">{{ ACTION_LABELS[log.actionType] || log.actionType }}</span>
                <span class="ai-actor">操作人 {{ actorName(log) }}</span>
              </div>
              <div class="ai-timeline-text">{{ historyText(log) }}</div>
            </div>
          </div>
        </div>
        <div v-else class="ai-empty">暂无修改记录</div>
      </section>

      <footer class="ai-footer">
        本页为只读辅助审核材料，数据来自票据详情与修改历史；缺失项已在“数据说明”中标注。
      </footer>
    </div>

    <div v-else class="ai-loading">正在解析审核数据…</div>
  </div>
</template>

<style scoped>
.ai-page {
  position: fixed;
  inset: 0;
  z-index: 1000;
  overflow-y: auto;
  background: #f4f6fa;
  color: #1f2329;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
}
.ai-shell {
  max-width: 1180px;
  margin: 0 auto;
  padding: 24px 20px 40px;
}
.ai-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 18px 20px;
  background: #fff;
  border-radius: 14px;
  box-shadow: 0 2px 10px rgba(23, 43, 77, 0.06);
}
.ai-list-title {
  font-size: 20px;
  font-weight: 700;
}
.ai-list-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 8px;
  font-size: 12px;
  color: #6b7280;
}
.ai-amount {
  text-align: right;
}
.ai-amount-value {
  font-size: 22px;
  font-weight: 700;
  color: #2f6bff;
}
.ai-amount-label {
  margin-bottom: 2px;
  font-size: 11px;
  color: #6b7280;
}
.ai-grid {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr) 330px;
  gap: 16px;
  margin-top: 16px;
  align-items: start;
}
.ai-card {
  background: #fff;
  border-radius: 14px;
  padding: 16px;
  box-shadow: 0 2px 10px rgba(23, 43, 77, 0.06);
}
/* 清单级：票据选择列表 */
.ai-receipt-selector {
  margin-top: 16px;
}
.ai-receipt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
}
.ai-receipt-item {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr) 110px;
  gap: 10px;
  align-items: center;
  padding: 9px 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  cursor: pointer;
  font-size: 12px;
  color: #4b5563;
}
.ai-receipt-item:hover {
  background: #f7f9ff;
}
.ai-receipt-item.active {
  background: #eef4ff;
  border-color: #cfe0ff;
  color: #1f2329;
}
.ai-receipt-num {
  font-weight: 600;
  color: #2f6bff;
  white-space: nowrap;
}
.ai-receipt-merchant {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-receipt-amount {
  text-align: right;
  font-weight: 600;
  white-space: nowrap;
}
.ai-card-title {
  margin-bottom: 12px;
  font-size: 14px;
  font-weight: 700;
}
.ai-image-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ai-image-list img {
  width: 100%;
  height: auto;
  border-radius: 10px;
  border: 1px solid #edf0f5;
  background: #fafbfc;
}
/* 可点击放大：鼠标手型 + 悬停轻微反馈，提示这张图能点 */
.ai-image {
  cursor: zoom-in;
  transition: box-shadow 0.15s ease, transform 0.15s ease;
}
.ai-image:hover {
  box-shadow: 0 6px 18px rgba(23, 43, 77, 0.14);
  transform: translateY(-1px);
}
.ai-image-note {
  margin-top: 8px;
  font-size: 11px;
  color: #9ca3af;
}
.ai-amount-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
  padding: 12px;
  border-radius: 10px;
  background: #f7f9ff;
  border: 1px solid #e5edff;
}
.ai-amount-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ai-amount-item span {
  font-size: 11px;
  color: #6b7280;
}
.ai-amount-item strong {
  font-size: 15px;
  font-weight: 700;
  color: #1f2329;
  word-break: break-all;
}
.ai-amount-item-rmb strong {
  color: #2f6bff;
  font-size: 18px;
}
.ai-fields {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  row-gap: 10px;
  margin: 0;
  font-size: 13px;
}
.ai-fields dt {
  color: #6b7280;
}
.ai-fields dd {
  margin: 0;
  word-break: break-word;
}
.ai-muted {
  color: #9ca3af;
}
/* 字段级提示：汇率日期、报销类型、金额差异、字段修改留痕 */
.ai-amount-hints {
  margin: -4px 0 12px;
}
.ai-field-hint {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.55;
}
.ai-field-hint.is-info {
  color: #6b7280;
}
.ai-field-hint.is-warn {
  color: #c77700;
}
.ai-field-hint.is-fail {
  color: #f53f3f;
}
.ai-field-modified {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 4px;
  background: #fff3e0;
  color: #c77700;
  font-size: 10px;
  font-weight: 600;
}
.ai-field-change {
  margin-top: 3px;
  font-size: 11px;
  color: #9ca3af;
}
.ai-field-conf {
  display: inline-block;
  margin-left: 6px;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 500;
}
.ai-field-conf.is-high {
  background: #e9f8f1;
  color: #16a37b;
}
.ai-field-conf.is-mid {
  background: #fff6e8;
  color: #c77700;
}
.ai-field-conf.is-low {
  background: #fdecec;
  color: #f53f3f;
}
.ai-check-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ai-check {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid transparent;
}
.ai-check.is-pass {
  background: #e9f8f1;
  border-color: #c8eedf;
}
.ai-check.is-warn {
  background: #fff6e8;
  border-color: #ffe2b8;
}
.ai-check.is-fail {
  background: #fdecec;
  border-color: #f8c9c9;
}
.ai-check.is-unknown {
  background: #f5f7fa;
  border-color: #e5e7eb;
}
.ai-check-icon {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  color: #fff;
  background: #9ca3af;
}
.ai-check.is-pass .ai-check-icon { background: #16a37b; }
.ai-check.is-warn .ai-check-icon { background: #ff9800; }
.ai-check.is-fail .ai-check-icon { background: #f53f3f; }
.ai-check-label {
  font-size: 13px;
  font-weight: 600;
}
.ai-check-text {
  margin-top: 3px;
  font-size: 12px;
  color: #4b5563;
  line-height: 1.55;
}
.ai-sub-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid #edf0f5;
}
.ai-sub-title {
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  color: #374151;
}
.ai-notes summary {
  list-style: none;
  cursor: pointer;
  user-select: none;
}
.ai-notes summary::-webkit-details-marker {
  display: none;
}
.ai-notes summary::before {
  content: '▸ ';
  color: #9ca3af;
}
.ai-notes[open] summary::before {
  content: '▾ ';
}
.ai-warning-list,
.ai-note-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  color: #6b7280;
  line-height: 1.7;
}
.ai-details,
.ai-history {
  margin-top: 16px;
}
.ai-table-wrap {
  overflow-x: auto;
}
.ai-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.ai-table th,
.ai-table td {
  padding: 9px 8px;
  border-bottom: 1px solid #edf0f5;
  text-align: left;
  white-space: nowrap;
}
.ai-table th {
  color: #6b7280;
  font-weight: 600;
  background: #f8fafc;
}
.ai-table td:nth-child(2) {
  white-space: normal;
  min-width: 220px;
}
.ai-strong {
  font-weight: 700;
  color: #2f6bff;
}
.ai-timeline {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ai-timeline-item {
  display: flex;
  gap: 14px;
}
.ai-timeline-time {
  flex: none;
  width: 86px;
  font-size: 12px;
  color: #9ca3af;
}
.ai-timeline-body {
  flex: 1;
  min-width: 0;
  padding-left: 12px;
  border-left: 2px solid #e5e7eb;
}
.ai-timeline-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ai-action {
  font-size: 12px;
  font-weight: 600;
  color: #2f6bff;
}
.ai-actor {
  font-size: 11px;
  color: #9ca3af;
}
.ai-timeline-text {
  margin-top: 3px;
  font-size: 12px;
  color: #4b5563;
  word-break: break-word;
}
.ai-footer {
  margin-top: 18px;
  text-align: center;
  font-size: 11px;
  color: #9ca3af;
}
.ai-empty {
  padding: 28px 0;
  text-align: center;
  font-size: 13px;
  color: #9ca3af;
}
.ai-error,
.ai-loading {
  max-width: 560px;
  margin: 80px auto;
  padding: 28px;
  background: #fff;
  border-radius: 14px;
  text-align: center;
  box-shadow: 0 2px 10px rgba(23, 43, 77, 0.06);
}
.ai-error-title {
  font-size: 16px;
  font-weight: 700;
}
.ai-error-text,
.ai-loading {
  margin-top: 8px;
  font-size: 13px;
  color: #6b7280;
}
@media (max-width: 1000px) {
  .ai-grid {
    grid-template-columns: 1fr;
  }
  .ai-shell {
    padding: 16px 12px 32px;
  }
}
</style>
