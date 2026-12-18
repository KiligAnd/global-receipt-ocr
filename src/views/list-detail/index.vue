<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { fmtRmb, fmtMoney, fmtTs } from '@/utils/format'
import { useConsumptionTypeStore } from '@/stores/consumptionType'
import { api, ERP_MODE } from '@/services/api'
import { REIMBURSE_TYPES } from '@/services/contract'
import StatusBadge from '@/components/common/StatusBadge.vue'

const route = useRoute()
const router = useRouter()
const typeStore = useConsumptionTypeStore()

const list = ref(null)
const loadError = ref('')
const review = ref(null) // 审核意见（待审核/已审核时展示）
const exporting = ref(false)
const reimburseType = ref('RBSM006')
const pushTypeShow = ref(false)
const pushing = ref(false)
const withdrawing = ref(false)
const pushInfo = ref(null)
const reimburseActions = REIMBURSE_TYPES.map((t) => ({ name: t.label, code: t.code }))

function onPickReimburse(action) {
  reimburseType.value = action.code
  pushTypeShow.value = false
  pushToBip()
}

onMounted(async () => {
  // 报销类型字典只用来显示名称，失败时用本地兜底，不阻塞详情
  typeStore.fetchTypes()
  await load()
  // 从列表卡片点“打印”进入时，等页面渲染完成后直接调起打印
  if (route.query.print === '1' && list.value) {
    await nextTick()
    confirmPrint()
  }
})

async function load() {
  try {
    list.value = await api.getList(route.params.id)
    if (['pending_review', 'approved', 'rejected'].includes(list.value.status)) {
      review.value = await api.reviewDetail(list.value.id).catch(() => null)
    }
  } catch (e) {
    loadError.value = e.message || '清单不存在'
  }
}

// 推送 BIP：一次生成 n 张账单 + 1 张报销单，全成功才算成功
async function pushBip() {
  if (pushing.value) return
  try {
    await showConfirmDialog({
      title: '推送 BIP？',
      message: `将为清单内 ${list.value.itemCount} 张票据生成账单，并生成 1 张${bipName.value}。推送成功后生成 BIP 账单与报销单。`,
      confirmButtonText: '推送',
      cancelButtonText: '取消',
    })
  } catch { return }
  pushing.value = true
  try {
    const r = await api.pushListBip(list.value.id)
    await load()
    showToast(`推送成功：报销单 ${r.reportNo}，账单 ${r.billCount} 张`)
  } catch (e) {
    await load()
    showToast(e.message || '推送失败')
  } finally {
    pushing.value = false
  }
}

// 收回 BIP：删除对应报销单与账单，全部成功后才回滚本地
async function withdrawBip() {
  if (withdrawing.value) return
  try {
    await showConfirmDialog({
      title: '收回 BIP 单据？',
      message: `将删除 BIP 中的 1 张报销单与对应账单，BIP 里手工修改过的内容会一并丢失。收回成功后可重新编辑并推送。`,
      confirmButtonText: '收回',
      confirmButtonColor: '#F53F3F',
      cancelButtonText: '取消',
    })
  } catch { return }
  withdrawing.value = true
  try {
    const r = await api.withdrawListBip(list.value.id)
    await load()
    showToast(`已收回，删除账单 ${r.billCount} 张`)
  } catch (e) {
    showToast(e.message || '收回失败')
  } finally {
    withdrawing.value = false
  }
}

const foreignTotal = computed(() => list.value?.items.reduce((s, it) => s + it.totalPrice, 0) || 0)
const rmbTotal = computed(() => list.value?.items.reduce((s, it) => s + it.rmb, 0) || 0)

// 清单详情接口只保证返回 currencies/items，不一定带顶层 currency，这里统一取单币种代码
const listCurrencyCode = computed(() => {
  if (list.value?.currency && list.value.currency !== 'MULTI') return list.value.currency
  return (list.value?.items || []).find((it) => it.currency)?.currency
    || (list.value?.currencies || []).find((c) => c.currency)?.currency
    || (list.value?.country && COUNTRIES[list.value.country]?.currency)
    || ''
})

const multiCurrency = computed(() => {
  if (list.value?.currency === 'MULTI') return true
  const itemCurrencies = new Set(
    (list.value?.items || []).map((it) => it.currency).filter(Boolean),
  )
  if (itemCurrencies.size > 1) return true
  const summaryCurrencies = new Set(
    (list.value?.currencies || []).map((c) => c.currency).filter(Boolean),
  )
  return summaryCurrencies.size > 1
})

const currencyLabel = computed(() => (
  multiCurrency.value ? '多币种' : (listCurrencyCode.value || '—')
))

// 按币种分组：多币种清单里不同币种不能直接相加，每种币种单独小计
const groupedItems = computed(() => {
  const groups = []
  const byCurrency = new Map()
  for (const item of list.value?.items || []) {
    const currency = item.currency || listCurrencyCode.value || 'CNY'
    if (!byCurrency.has(currency)) {
      const group = { currency, items: [], foreignSubtotal: 0, rmbSubtotal: 0 }
      byCurrency.set(currency, group)
      groups.push(group)
    }
    const group = byCurrency.get(currency)
    group.items.push(item)
    group.foreignSubtotal += Number(item.totalPrice) || 0
    group.rmbSubtotal += Number(item.rmb) || 0
  }
  // 浮点累加后保留两位，避免小计出现 120.49999999
  for (const group of groups) {
    group.foreignSubtotal = Math.round(group.foreignSubtotal * 100) / 100
    group.rmbSubtotal = Math.round(group.rmbSubtotal * 100) / 100
  }
  return groups
})

// 分组后仍显示连续序号：当前行号 = 前面所有分组的票数 + 组内序号
function rowNo(groupIndex, itemIndex) {
  let n = itemIndex + 1
  for (let i = 0; i < groupIndex; i++) n += groupedItems.value[i].items.length
  return n
}

// 分组折叠：只记录“被收起的币种”，默认全部展开；点分组表头即可收起/展开
const collapsedCurrencies = ref([])
function isGroupCollapsed(currency) {
  return collapsedCurrencies.value.includes(currency)
}
function toggleGroup(currency) {
  const index = collapsedCurrencies.value.indexOf(currency)
  if (index >= 0) collapsedCurrencies.value.splice(index, 1)
  else collapsedCurrencies.value.push(currency)
}

const blockCount = computed(() => review.value?.opinions?.filter((o) => o.level === 'block').length || 0)
const warnCount = computed(() => review.value?.opinions?.filter((o) => o.level === 'warn').length || 0)
const lastReject = computed(() => review.value?.reviews?.find((r) => r.decision === 'rejected') || null)
// ERP 契约：按币种分组返回合计，页面不再自己算汇率
const erpCurrencies = computed(() => list.value?.currencies || [])
const erpRmbTotal = computed(() =>
  list.value?.totalRmb != null ? list.value.totalRmb : erpCurrencies.value.reduce((s, c) => s + (c.rmbTotal || 0), 0),
)

// 推送 BIP：先建报销单，再轮询进度
async function pushToBip() {
  if (!list.value || pushing.value) return
  pushing.value = true
  try {
    pushInfo.value = await api.pushList(list.value.id, { reimburseType: reimburseType.value })
    list.value.status = 'pushing'
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      const s = await api.listPushStatus(list.value.id)
      pushInfo.value = { ...pushInfo.value, ...s }
      if (s.listStatus === 'PUSHED' || s.listStatus === 'REJECTED') {
        list.value.status = s.listStatus === 'PUSHED' ? 'pushed' : 'rejected'
        showToast(s.listStatus === 'PUSHED' ? `已生成报销单 ${s.reimburseNo || ''}` : (s.error || '推送失败'))
        return
      }
    }
    showToast('推送处理中，请稍后刷新查看')
  } catch (e) {
    showToast(e.message || '推送失败')
  } finally {
    pushing.value = false
  }
}

const bizLabel = computed(() => typeStore.bizLabelOf(list.value?.bizType))

// 报账辅助信息：材料费显示项目或课题号，差旅费显示主要人员
function assistText(item) {
  const biz = item.bizType || list.value?.bizType || 'TRAVEL'
  if (biz === 'PRIVATE') return item.projectNo || list.value?.projectNo || ''
  return item.participants || ''
}
// 推送提示里的单据名跟报销类型走：差旅费用报销单 / 报账单-对私
const bipName = computed(() => {
  const biz = list.value?.bizType || 'TRAVEL'
  return typeStore.bizTypes.find((b) => b.code === biz)?.bipName || '差旅费用报销单'
})

// 明细里的辅助信息由 assistText 统一处理，不再单独维护金额与辅助信息函数

// 提交审核：提交后票据立即锁定，财务只做审核
async function submitReview() {
  try {
    await showConfirmDialog({
      title: '提交审核？',
      message: '提交后清单进入待审核，关联票据立即锁定为已使用。',
      confirmButtonText: '提交审核',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    list.value = await api.submitList(list.value.id)
    await load()
    showToast('已提交审核')
  } catch (e) {
    // 有阻断项时把第一条原因告诉用户
    showToast(e.message || '提交失败')
  }
}

// 收回审核：回到保存状态继续修改
async function recallReview() {
  try {
    await showConfirmDialog({
      title: '收回审核？',
      message: '收回后清单回到保存状态，可继续修改后再提交。',
      confirmButtonText: '收回',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    list.value = await api.recallList(list.value.id)
    showToast('已收回，清单回到保存状态')
  } catch (e) {
    showToast(e.message || '收回失败')
  }
}

// 打印：仅调用浏览器打印；BIP 清单没有打印状态接口，不做落库
function confirmPrint() {
  window.print()
}

// 导出：服务端生成 Excel 文件并记录版本，浏览器直接下载
function exportDetail() {
  if (!list.value || exporting.value) return
  exporting.value = true
  const url = api.listExportUrl(list.value.id)
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  a.click()
  setTimeout(() => {
    exporting.value = false
    showToast('已导出清单明细')
  }, 1200)
}

// 删除：仅保存状态/已驳回可删，删除后释放票据占用
async function removeList() {
  try {
    await showConfirmDialog({
      title: '删除清单？',
      message: '删除后清单明细清除，票据解除占用（票据本身不受影响）。',
      confirmButtonText: '删除',
      confirmButtonColor: '#F53F3F',
      cancelButtonText: '取消',
    })
  } catch { return }
  try {
    await api.deleteList(list.value.id)
    showToast('清单已删除')
    router.replace('/lists')
  } catch (e) {
    showToast(e.message || '删除失败')
  }
}
</script>

<template>
  <div>
    <div class="page-header no-print">
      <button class="btn btn-sm btn-outline back-btn" type="button" @click="router.back()">← 返回</button>
      <h1>费用清单详情</h1>
    </div>

    <div v-if="list" class="page-body">
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
          <div style="font-weight:700" class="tnum">{{ list.num }}</div>
          <StatusBadge :status="list.status" />
        </div>
        <div style="font-size:15px;font-weight:600;margin-bottom:6px">{{ list.title }}</div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.9">
          <!-- 短信息两列排布：一行两个；汇率不放在表头，因为每张票的汇率不同 -->
          <div class="ld-meta">
            <div v-if="list.country && COUNTRIES[list.country]" class="ld-meta-cell">
              🌍 出差国家：{{ COUNTRIES[list.country].flag }} {{ COUNTRIES[list.country].name }}
            </div>
            <div v-else class="ld-meta-cell">🌍 出差国家：—</div>
            <div class="ld-meta-cell">💱 币种：{{ currencyLabel }}</div>
            <div class="ld-meta-cell">🏷️ 报销类型：{{ bizLabel }}</div>
            <div class="ld-meta-cell">📅 创建日期：{{ fmtTs(list.createdAt) }}</div>
            <div class="ld-meta-cell">🧾 票据张数：{{ list.items.length }}张</div>
            <div v-if="ERP_MODE" class="ld-meta-cell">💰 人民币合计：{{ fmtRmb(erpRmbTotal) }}</div>
          </div>
          <div v-if="list.projectNo">🔖 项目或课题号：{{ list.projectNo }}</div>
          <div v-if="list.trips && list.trips.length">🧳 来源行程：{{ list.trips.map(t => t.title).join('、') }}</div>
          <div v-if="list.pushStatus === 'pushed'" style="color:var(--primary)">
            📤 BIP 报销单：{{ list.bipReportNo }}（{{ list.bipState === 'saved' ? '保存' : list.bipState || '已推送' }}）
          </div>
          <div v-else-if="list.pushStatus === 'failed'" style="color:var(--danger)">
            ⚠ 上次推送失败，可重新推送
          </div>
        </div>
      </div>

      <!-- 分币种合计已合并进下方明细表：每种币种一个分组，组内小计，避免同一份数据展示两次 -->

      <!-- 审核信息：意见计数与驳回原因 -->
      <div v-if="!ERP_MODE && review && (blockCount || warnCount || lastReject)" class="card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:13px;font-weight:600">审核意见</span>
          <span style="font-size:12px">
            <span v-if="blockCount" class="badge badge-danger">阻断 {{ blockCount }}</span>
            <span v-if="warnCount" class="badge badge-warning" style="margin-left:6px">关注 {{ warnCount }}</span>
          </span>
        </div>
        <div v-if="lastReject" style="margin-top:8px;font-size:12px;color:var(--danger)">
          驳回原因：{{ lastReject.rejectNote || lastReject.rejectCode }}
        </div>
        <div
          v-for="op in review.opinions.slice(0, 6)"
          :key="op.id"
          style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border-light);font-size:12px"
        >
          <div :style="{ color: op.level === 'block' ? 'var(--danger)' : 'var(--warning)', fontWeight: 600 }">{{ op.title }}</div>
          <div style="color:var(--text-secondary);margin-top:2px">{{ op.detail }}</div>
        </div>
      </div>

      <div class="biz-table-wrap">
        <table class="biz-table">
          <thead>
            <tr><th>#</th><th>日期</th><th>消费明细</th><th>总价</th><th>汇率</th><th>人民币</th><th>报账辅助信息</th><th>备注</th></tr>
          </thead>
          <tbody>
            <!-- 按币种分组：每种币种单独一块并可折叠；块内小计，避免不同币种直接相加 -->
            <template v-for="(group, gi) in groupedItems" :key="group.currency">
              <tr v-if="groupedItems.length > 1" class="group-row" @click="toggleGroup(group.currency)">
                <td colspan="8">
                  <span class="group-caret">{{ isGroupCollapsed(group.currency) ? '▸' : '▾' }}</span>
                  {{ group.currency }} · {{ group.items.length }} 张
                  <span class="group-sum">
                    {{ fmtMoney(group.foreignSubtotal, group.currency) }} → {{ fmtRmb(group.rmbSubtotal) }}
                  </span>
                </td>
              </tr>
              <template v-if="!isGroupCollapsed(group.currency)">
                <tr v-for="(it, ii) in group.items" :key="it.receiptId">
                  <td>{{ rowNo(gi, ii) }}</td>
                  <td class="tnum">{{ (it.date || '').slice(5) }}</td>
                  <td style="max-width:96px;overflow:hidden;text-overflow:ellipsis" :title="it.desc">{{ it.desc }}</td>
                  <td class="tnum">{{ fmtMoney(it.totalPrice, group.currency) }}</td>
                  <td class="tnum">{{ it.rate }}</td>
                  <td class="tnum">{{ fmtRmb(it.rmb) }}</td>
                  <td style="font-size:10px;color:var(--text-secondary)">{{ assistText(it) }}</td>
                  <td style="font-size:10px;color:var(--text-secondary)">{{ it.remark }}</td>
                </tr>
                <tr v-if="groupedItems.length > 1" class="group-total">
                  <td colspan="3">小计（{{ group.currency }}）</td>
                  <td class="tnum">{{ fmtMoney(group.foreignSubtotal, group.currency) }}</td>
                  <td></td>
                  <td class="tnum">{{ fmtRmb(group.rmbSubtotal) }}</td>
                  <td colspan="2"></td>
                </tr>
              </template>
            </template>
            <tr class="total-row">
              <td colspan="3">合计</td>
              <!-- 多币种没有统一的外币口径，只展示人民币合计 -->
              <td class="tnum">{{ multiCurrency ? '多币种' : fmtMoney(foreignTotal, listCurrencyCode) }}</td>
              <td></td>
              <td class="tnum">{{ fmtRmb(rmbTotal) }}</td>
              <td colspan="2"></td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 已推送：逐票账单 -->
      <div v-if="list.pushStatus === 'pushed' && list.items.length" class="card">
        <div style="font-size:13px;font-weight:600;margin-bottom:6px">BIP 账单</div>
        <div
          v-for="it in list.items" :key="it.receiptId"
          style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:6px 0;border-top:1px solid var(--border-light)"
        >
          <span class="tnum">{{ it.num }}</span>
          <span class="tnum" style="color:var(--text-secondary)">{{ it.bipBillNo || '—' }}</span>
        </div>
      </div>

      <div class="upload-actions no-print">
        <template v-if="ERP_MODE">
          <button
            v-if="['draft', 'rejected'].includes(list.status)"
            class="btn btn-primary"
            :disabled="pushing"
            @click="pushTypeShow = true"
          >{{ pushing ? '推送中…' : '🚀 推送 BIP' }}</button>
          <button v-if="list.status === 'pushed'" class="btn btn-outline" disabled>已推送 {{ pushInfo?.reimburseNo || '' }}</button>
        </template>
        <template v-else>
          <button v-if="list.status === 'draft'" class="btn btn-primary" @click="submitReview()">📤 提交审核</button>
          <button v-if="list.status === 'pending_review'" class="btn btn-outline" @click="recallReview()">↩️ 收回修改</button>
          <button
            v-if="list.status === 'approved' && list.pushStatus !== 'pushed'"
            class="btn btn-primary" :disabled="pushing" @click="pushBip()"
          >{{ pushing ? '推送中…' : '📤 推送 BIP' }}</button>
          <button
            v-if="list.pushStatus === 'pushed'"
            class="btn btn-outline" :disabled="withdrawing" @click="withdrawBip()"
          >{{ withdrawing ? '收回中…' : '↩️ 收回 BIP' }}</button>
          <button v-if="['draft', 'rejected'].includes(list.status)" class="btn btn-outline" @click="removeList()">🗑️ 删除清单</button>
        </template>
        <button class="btn btn-outline" @click="confirmPrint()">🖨️ 打印清单</button>
        <button class="btn btn-outline" :disabled="exporting" @click="exportDetail()">
          {{ exporting ? '导出中…' : '⬇️ 导出明细' }}
        </button>
      </div>

      <div v-if="!ERP_MODE && list.status === 'approved' && list.pushStatus === 'not_pushed'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 审核通过：可推送 BIP 生成账单与报销单；票据在提交审核时已锁定
      </div>
      <div v-else-if="!ERP_MODE && list.pushStatus === 'pushed'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 已推送 BIP：如需修改，先「收回 BIP」删除单据，再编辑重推
      </div>

      <div v-else-if="list.status === 'draft'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 保存状态：票据已被本清单占用，但状态不变；删除清单即可释放
      </div>
      <div v-else-if="!ERP_MODE && list.status === 'pending_review'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 待审核：关联票据已锁定为已使用，等待财务审核
      </div>
      <div v-else-if="list.status === 'rejected'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 已驳回：按驳回原因修改后可重新提交审核
      </div>
    </div>

    <div v-else-if="loadError" class="page-body">
      <div class="card empty-state">
        <div class="empty-icon">🔍</div>
        <div class="empty-text">{{ loadError }}</div>
      </div>
    </div>
    <div v-else class="page-body">
      <div class="card text-center text-secondary" style="padding:36px 0">加载中…</div>
    </div>
    <van-action-sheet
      v-model:show="pushTypeShow"
      description="选择报销单类型"
      :actions="reimburseActions"
      cancel-text="取消"
      @select="onPickReimburse"
    />
  </div>
</template>

<style scoped>
/* 清单头部：短信息两列排布，一行两个；过长内容省略号，避免撑破卡片 */
.ld-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 12px;
}
.ld-meta-cell {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 多币种分组：分组标题可点击折叠，展开时显示组内小计 */
.group-row td {
  background: var(--bg-subtle, #f5f6f8);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
  user-select: none;
}
.group-caret {
  display: inline-block;
  width: 12px;
  color: var(--text-tertiary);
}
/* 收起时表头直接显示该币种小计，不用展开也能看合计 */
.group-sum {
  float: right;
  font-weight: 600;
  color: var(--text, #1f2329);
}
.group-total td {
  font-weight: 600;
  border-top: 1px dashed var(--border-light, #e5e6eb);
  font-size: 11px;
}
</style>
