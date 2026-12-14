<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { COUNTRIES } from '@/config/countries'
import { fmtForeign, fmtRmb, fmtMoney, fmtTs } from '@/utils/format'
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
      message: `将为清单内 ${list.value.itemCount} 张票据生成账单，并生成 1 张${bipName.value}。推送成功后票据将锁定为已使用。`,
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

// 差旅费清单固定是多币种：清单本身没有汇率，汇率跟着每张票走
const isMulti = computed(() => list.value?.currency === 'MULTI')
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

// 明细金额：单币种沿用国家符号，多币种按票据自己的币种显示
function itemMoney(item) {
  if (isMulti.value) return fmtMoney(item.totalPrice, item.currency)
  return fmtForeign(item.totalPrice, list.value.country)
}

// 明细里的辅助信息：主要人员与项目或课题号按票填写，有就显示一行
function itemExtra(item) {
  const rows = []
  if (item.participants) rows.push(`👤 ${item.participants}`)
  if (item.projectNo) rows.push(`🔖 ${item.projectNo}`)
  return rows
}

// 提交审核：提交后由财务审核，通过才锁票
async function submitReview() {
  try {
    await showConfirmDialog({
      title: '提交审核？',
      message: '提交后清单进入待审核，财务审核通过后票据才会锁定为已使用。',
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

// 打印：只记录打印时间，不再锁票
async function confirmPrint() {
  try {
    // 接口存在时记录打印时间，缺失或失败都不影响打印
    const updated = await api.printList?.(list.value.id)
    if (updated) list.value = updated
  } catch {
    // 忽略记录失败
  }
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
          <div v-if="list.country && COUNTRIES[list.country]">
            🌍 出差国家：{{ COUNTRIES[list.country].flag }} {{ COUNTRIES[list.country].name }}（{{ isMulti ? '多币种' : list.currency }}）
          </div>
          <div v-else>💱 币种：{{ isMulti ? '多币种' : list.currency }}</div>
          <div>🏷️ 报销类型：{{ bizLabel }}</div>
          <div v-if="list.projectNo">🔖 项目或课题号：{{ list.projectNo }}</div>
          <div v-if="list.trips && list.trips.length">🧳 来源行程：{{ list.trips.map(t => t.title).join('、') }}</div>
          <div>📅 创建日期：{{ fmtTs(list.createdAt) }}</div>
          <div v-if="!isMulti">🧾 票据张数：{{ list.items.length }}张　汇率：{{ list.rate }}</div>
          <div v-else>🧾 票据张数：{{ list.items.length }}张　汇率：按每张票据当天汇率折算</div>
          <div>📅 创建日期：{{ fmtTs(list.createdAt) }}　打印日期：{{ fmtTs(list.printedAt) }}</div>
          <div>
            🧾 票据张数：{{ list.items.length }}张　汇率：{{ list.rate }}
            <template v-if="ERP_MODE">　人民币合计：{{ fmtRmb(erpRmbTotal) }}</template>
          </div>
          <div v-if="list.pushStatus === 'pushed'" style="color:var(--primary)">
            📤 BIP 报销单：{{ list.bipReportNo }}（{{ list.bipState === 'saved' ? '保存' : list.bipState || '已推送' }}）
          </div>
          <div v-else-if="list.pushStatus === 'failed'" style="color:var(--danger)">
            ⚠ 上次推送失败，可重新推送
          </div>
        </div>
      </div>

      <!-- 多币种汇总：一张清单可含多国票据，人民币合计由汇率换算 -->
      <div v-if="erpCurrencies.length" class="card">
        <div class="card-title">💱 分币种合计</div>
        <div
          v-for="c in erpCurrencies"
          :key="c.currency"
          style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0;border-bottom:1px solid var(--border-light)"
        >
          <span>{{ c.currency }} · {{ c.itemCount }}张</span>
          <span class="tnum">{{ fmtForeign(c.foreignTotal, null) }} → {{ fmtRmb(c.rmbTotal) }}</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:600;padding-top:8px">
          <span>人民币合计</span>
          <span class="tnum" style="color:var(--primary)">{{ fmtRmb(erpRmbTotal) }}</span>
        </div>
      </div>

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
            <tr><th>#</th><th>日期</th><th>消费明细</th><th>总价</th><th>票据编号</th><th>汇率</th><th>人民币</th><th>报账辅助信息</th><th>备注</th></tr>
          </thead>
          <tbody>
            <tr v-for="(it, i) in list.items" :key="it.receiptId">
              <td>{{ i + 1 }}</td>
              <td class="tnum">{{ (it.date || '').slice(5) }}</td>
              <td style="max-width:96px;overflow:hidden;text-overflow:ellipsis" :title="it.desc">{{ it.desc }}</td>
              <td class="tnum">{{ fmtForeign(it.totalPrice, list.country) }}</td>
              <td class="tnum" style="font-size:10px">{{ it.receiptNum || it.invoiceNo || it.num }}</td>
              <td class="tnum">{{ it.rate }}</td>
              <td class="tnum">{{ fmtRmb(it.rmb) }}</td>
              <td style="font-size:10px;color:var(--text-secondary)">{{ assistText(it) }}</td>
              <td style="font-size:10px;color:var(--text-secondary)">{{ it.remark }}</td>
            </tr>
            <tr class="total-row">
              <td colspan="3">合计</td>
              <td class="tnum">{{ fmtForeign(foreignTotal, list.country) }}</td>
              <td></td><td></td>
              <td class="tnum">{{ fmtRmb(rmbTotal) }}</td>
              <td></td>
              <td></td>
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
        💡 审核通过：可推送 BIP 生成账单与报销单，推送后票据锁定为已使用
      </div>
      <div v-else-if="!ERP_MODE && list.pushStatus === 'pushed'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 已推送 BIP：如需修改，先「收回 BIP」删除单据，再编辑重推
      </div>

      <div v-else-if="list.status === 'draft'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 保存状态：票据已被本清单占用，但状态不变；删除清单即可释放
      </div>
      <div v-else-if="!ERP_MODE && list.status === 'pending_review'" class="card no-print text-center text-secondary" style="padding:10px">
        💡 待审核：财务审核通过后票据才会锁定为已使用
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
