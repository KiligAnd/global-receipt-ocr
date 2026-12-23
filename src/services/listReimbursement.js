import { normalizeWalletPushStatus } from './walletPush.js'

const COMMON_OPTIONAL_TEXT_FIELDS = ['manageOrg', 'project', 'reason', 'busimemo']
const TRAVEL_OPTIONAL_TEXT_FIELDS = ['travelApplyNo', 'placeReason', 'startCity', 'destCity']
const REQUIRED_FIELDS = [
  ['org', '费用承担组织'],
  ['dept', '部门'],
  ['costDept', '费用承担部门（利润中心）'],
]

function text(value) {
  return value == null ? '' : String(value).trim()
}

function optionalBoolean(value, label, errors) {
  if (value === '' || value == null) return undefined
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  errors.push(`${label}请选择“是”或“否”`)
  return undefined
}

export function reimbursementTypeFor(list) {
  if (list?.bizType === 'TRAVEL') return 'RBSM006'
  if (list?.bizType === 'PRIVATE') return 'RBSM005'
  return ''
}

export function reimbursementTitleFor(list) {
  if (list?.bizType === 'TRAVEL') return '差旅费报销单'
  if (list?.bizType === 'PRIVATE') return '通用报销单（对私）'
  return '报销单'
}

export function createReimbursementForm(list, profile = {}) {
  const org = text(profile.orgCode)
  const dept = text(profile.deptCode)
  return {
    org,
    dept,
    costDept: text(profile.costDeptCode),
    manageOrg: dept,
    project: text(list?.projectNo) || 'GGXM',
    reason: text(list?.title),
    busimemo: '0107',
    travelApplyNo: '',
    placeReason: '',
    startCity: '',
    destCity: '',
    overStd: false,
    packaged: false,
    lunchDays: 0,
  }
}

export function buildListReimbursementRequest(list, form = {}) {
  const reimburseType = reimbursementTypeFor(list)
  const errors = []
  if (!reimburseType) {
    return {
      ok: false,
      errors: [{ field: 'bizType', message: '当前清单类型不支持生成报销单' }],
      message: '当前清单类型不支持生成报销单',
    }
  }

  for (const [field, label] of REQUIRED_FIELDS) {
    if (!text(form[field])) {
      errors.push({ field, message: `请填写${label}` })
    }
  }

  const reimbursement = {
    org: text(form.org),
    dept: text(form.dept),
    costDept: text(form.costDept),
    manageOrg: text(form.manageOrg),
    project: text(form.project),
    reason: text(form.reason),
    busimemo: text(form.busimemo),
  }

  for (const field of COMMON_OPTIONAL_TEXT_FIELDS) {
    if (!text(reimbursement[field])) delete reimbursement[field]
  }

  if (list?.bizType === 'TRAVEL') {
    for (const field of TRAVEL_OPTIONAL_TEXT_FIELDS) {
      const value = text(form[field])
      if (value) reimbursement[field] = value
    }

    const overStd = optionalBoolean(form.overStd, '是否超标', errors)
    if (overStd !== undefined) reimbursement.overStd = overStd

    const packaged = optionalBoolean(form.packaged, '是否包干', errors)
    if (packaged !== undefined) reimbursement.packaged = packaged

    if (form.lunchDays !== '' && form.lunchDays != null) {
      const lunchDays = Number(form.lunchDays)
      if (!Number.isInteger(lunchDays) || lunchDays < 0) {
        errors.push({ field: 'lunchDays', message: '免费午餐天数应为不小于 0 的整数' })
      } else {
        reimbursement.lunchDays = lunchDays
      }
    }
  }

  if (errors.length) {
    return {
      ok: false,
      errors,
      message: errors[0].message,
    }
  }

  return {
    ok: true,
    errors: [],
    body: {
      walletOnly: false,
      reimburseType,
      reimbursement,
    },
  }
}

export function isReimbursementPreflightRejection(error) {
  if (!error) return false
  const status = Number(error.status)
  return status === 400
    || status === 422
    || error.code === 'VALIDATION_FAILED'
}

export function isReimbursementDefinitiveFailure(error) {
  if (isReimbursementPreflightRejection(error)) return true
  return [
    'ATTACH_LINK_FAILED',
    'ATTACH_UPLOAD_FAILED',
    'TOKEN_FAILED',
    'TOKEN_MISSING',
    'CONFIG_MISSING',
    'REIMBURSE_NOT_SENT',
  ].includes(error?.code)
}

function uncertainReimbursementState(status, requestError = '') {
  return {
    ...status,
    kind: 'uncertain',
    error: status.reimburseError || status.error || requestError,
    message: '报销单结果无法确认，请先核对 BIP 或查询推送状态，暂不可重复生成',
  }
}

export function resolveReimbursementPushState(raw, {
  afterAttempt = false,
  requestError = '',
  preflightRejected = false,
  ambiguousAttempt = false,
} = {}) {
  const status = normalizeWalletPushStatus(raw)

  if (status.reimburseStatus === 'UNKNOWN') {
    return uncertainReimbursementState(status, requestError)
  }

  if (status.reimburseStatus === 'RUNNING' || status.listStatus === 'PUSHING') {
    return {
      ...status,
      kind: 'running',
      error: status.reimburseError || status.error || requestError,
      message: '报销单正在生成，请稍候查询状态，暂不可重复提交',
    }
  }

  const generated = (
    status.reimburseStatus === 'SUCCESS'
    && Boolean(status.reimburseNo || status.reimburseId)
  ) || (
    status.listStatus === 'PUSHED'
    && Boolean(status.reimburseNo)
  )
  if (generated) {
    return {
      ...status,
      kind: 'success',
      error: '',
      message: '报销单已生成',
    }
  }

  if (ambiguousAttempt) {
    return {
      ...uncertainReimbursementState(status, requestError),
      error: requestError || status.reimburseError || status.error,
    }
  }

  if (
    status.reimburseStatus === 'FAILED'
    && ['SAVED', 'REJECTED'].includes(status.listStatus)
  ) {
    return {
      ...status,
      kind: 'failed',
      error: status.reimburseError || status.error || requestError || '报销单生成失败',
      message: '上次报销单未生成成功，可修改信息后由人工重新提交',
    }
  }

  const hasReimbursementAttempt = Boolean(
    status.reimburseId
    || status.reimburseNo
    || status.reimburseStatus
    || status.reimburseError
  )
  if (!hasReimbursementAttempt) {
    if (!afterAttempt) {
      return {
        ...status,
        kind: 'ready',
        error: '',
        message: '',
      }
    }
    if (preflightRejected) {
      return {
        ...status,
        kind: 'failed',
        error: requestError || '报销单信息未通过校验',
        message: '报销单未提交，请修改信息后重新确认',
      }
    }
    return uncertainReimbursementState(status, requestError)
  }

  return uncertainReimbursementState(status, requestError)
}

export function resolveReimbursementSubmitResult(result) {
  const hasGeneratedIds = Boolean(result?.reimburseNo || result?.reimburseId)
  return resolveReimbursementPushState({
    ...(result && typeof result === 'object' ? result : {}),
    reimburseStatus: hasGeneratedIds ? 'SUCCESS' : '',
  }, { afterAttempt: true })
}

export function isReimbursementPushLocked(state) {
  if (!state) return false
  return ['checking', 'submitting', 'running', 'success', 'uncertain'].includes(state.kind)
}
