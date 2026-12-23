// 清单生成个人账单（第一阶段）：状态归一化、结果判定与有限轮询
export const WALLET_POLL_INTERVAL_MS = 2000
export const WALLET_MAX_POLLS = 15

function text(value) {
  return value == null ? '' : String(value).trim()
}

function idText(value) {
  return value == null ? '' : String(value)
}

export function normalizeWalletPushStatus(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    listStatus: text(source.listStatus),
    pushTaskId: typeof source.pushTaskId === 'string' || Number.isSafeInteger(source.pushTaskId)
      ? text(source.pushTaskId)
      : '',
    taskStatus: text(source.taskStatus).toUpperCase(),
    safeToRetry: source.safeToRetry === true,
    reimburseId: idText(source.reimburseId),
    reimburseNo: idText(source.reimburseNo),
    reimburseStatus: text(source.reimburseStatus).toUpperCase(),
    reimburseError: text(source.reimburseError),
    error: text(source.error),
    bills: Array.isArray(source.bills)
      ? source.bills.map((bill) => {
          const item = bill && typeof bill === 'object' ? bill : {}
          return {
            receiptId: idText(item.receiptId),
            billId: idText(item.billId),
            billNo: idText(item.billNo),
            status: text(item.status).toUpperCase(),
            error: text(item.error),
          }
        })
      : [],
  }
}

function uncertainState(status, requestError = '') {
  const bills = status.bills
  const billErrors = bills.map((bill) => bill.error).filter(Boolean)
  const hasLinked = bills.some((bill) => Boolean(bill.billId))
  const hasSuccess = bills.some((bill) => bill.status === 'SUCCESS')
  const hasRunning = bills.some((bill) => bill.status === 'RUNNING')
  const hasUnknown = bills.some((bill) => bill.status === 'UNKNOWN' || !bill.status)
  let message = '个人账单状态无法确认，请先核对推送记录，暂不可重复推送'
  if (hasLinked || hasSuccess) {
    message = '已有个人账单生成或可能已生成，请先核对，暂不可重复推送'
  } else if (hasUnknown) {
    message = '个人账单生成结果未明，请先核对 BIP，暂不可重复推送'
  } else if (hasRunning) {
    message = '个人账单仍在处理中，请先核对状态，暂不可重复推送'
  } else if (status.taskStatus === 'FAILED' && bills.length === 0) {
    message = '个人账单任务失败且无逐票结果，请先核对推送记录，暂不可直接重试'
  }
  return {
    ...status,
    kind: 'uncertain',
    error: status.error || billErrors.join('；') || requestError,
    message,
  }
}

export function resolveWalletPushState(raw, { afterAttempt = false, requestError = '' } = {}) {
  const status = normalizeWalletPushStatus(raw)
  const { bills } = status
  const explicitlyEmpty = Array.isArray(raw?.bills) && raw.bills.length === 0

  if (!status.taskStatus && bills.length === 0) {
    if (
      status.pushTaskId
      || status.safeToRetry
      || status.error
      || status.reimburseId
      || status.reimburseNo
      || status.reimburseStatus
      || status.reimburseError
      || !explicitlyEmpty
    ) {
      return uncertainState(status, requestError)
    }
    if (afterAttempt) {
      return {
        ...status,
        kind: 'uncertain',
        error: requestError,
        message: '未查询到个人账单任务，请先核对推送记录，暂不可重复推送',
      }
    }
    return {
      ...status,
      kind: 'ready',
      error: '',
      message: '',
    }
  }

  if (status.taskStatus === 'RUNNING') {
    return {
      ...status,
      kind: 'running',
      message: '个人账单生成中，请稍候…',
    }
  }

  if (
    status.taskStatus === 'SUCCESS'
    && bills.length > 0
    && bills.every((bill) => bill.status === 'SUCCESS')
  ) {
    return {
      ...status,
      kind: 'success',
      message: '个人账单已生成，尚未生成报销单',
    }
  }

  if (
    status.taskStatus === 'FAILED'
    && ['SAVED', 'REJECTED'].includes(status.listStatus)
    && status.pushTaskId
    && status.safeToRetry
    && explicitlyEmpty
  ) {
    return {
      ...status,
      kind: 'failed',
      message: '上次推送在生成个人账单前停止，可核对后重新推送原清单',
    }
  }

  if (
    status.taskStatus === 'FAILED'
    && bills.length > 0
    && bills.every((bill) => bill.status === 'FAILED' && !bill.billId)
  ) {
    const billErrors = bills.map((bill) => bill.error).filter(Boolean)
    return {
      ...status,
      kind: 'failed',
      error: status.error || billErrors.join('；') || '个人账单生成失败',
      message: '个人账单生成失败，可确认后重新推送',
    }
  }

  return uncertainState(status, requestError)
}

export function isWalletPushLocked(state) {
  if (!state) return false
  return ['checking', 'submitting', 'running', 'success', 'uncertain'].includes(state.kind)
}

function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitForWalletPushStatus({
  initial = null,
  fetchStatus,
  maxPolls = WALLET_MAX_POLLS,
  intervalMs = WALLET_POLL_INTERVAL_MS,
  wait = defaultWait,
  afterAttempt = false,
  requestError = '',
  isCurrent = () => true,
  onState = () => {},
} = {}) {
  let raw = initial
  let lastError = ''
  let state = null

  for (let attempt = 0; attempt <= maxPolls; attempt++) {
    if (!isCurrent()) return null
    if (!raw) {
      try {
        raw = await fetchStatus()
        lastError = ''
      } catch (error) {
        raw = null
        lastError = error?.message || '查询个人账单状态失败'
      }
    }
    if (!isCurrent()) return null
    if (raw) {
      state = resolveWalletPushState(raw, {
        afterAttempt,
        requestError: lastError || requestError,
      })
      onState(state)
      if (state.kind !== 'running') return state
    }
    if (attempt === maxPolls) break
    await wait(intervalMs)
    raw = null
  }

  if (!isCurrent()) return null
  const fallback = resolveWalletPushState(raw || {}, {
    afterAttempt: true,
    requestError: lastError || requestError,
  })
  const finalState = {
    ...fallback,
    kind: 'uncertain',
    message: lastError
      ? '无法确认个人账单状态，请稍后重新查询，暂不可重复推送'
      : '个人账单仍在处理中，请稍后重新查询状态，暂不可重复推送',
    error: lastError || fallback.error || '',
  }
  onState(finalState)
  return finalState
}
