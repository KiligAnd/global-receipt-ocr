import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildListReimbursementRequest,
  createReimbursementForm,
  isReimbursementDefinitiveFailure,
  isReimbursementPushLocked,
  resolveReimbursementPushState,
  resolveReimbursementSubmitResult,
} from '../src/services/listReimbursement.js'

const travelList = {
  bizType: 'TRAVEL',
  num: 'EL-20261222-001',
  title: '2026年12月境外差旅报销',
  projectNo: 'PRJ-001',
}

const profile = {
  userId: 'user-1',
  ownerId: 'owner-1',
  staffName: '倪颖',
  orgCode: 'CE',
  deptCode: 'D04',
  costDeptCode: '100',
  costDeptName: '总部综合',
}

const walletSuccess = {
  listStatus: 'SAVED',
  pushTaskId: 'wallet-task-1',
  taskStatus: 'SUCCESS',
  bills: [{ receiptId: 'r1', status: 'SUCCESS', billId: 'b1' }],
  safeToRetry: false,
}

test('默认从登录档案和清单带出组织、部门、利润中心及差旅默认值', () => {
  const form = createReimbursementForm(travelList, profile)

  const built = buildListReimbursementRequest(travelList, form)

  assert.equal(built.ok, true)
  assert.deepEqual(built.body, {
    walletOnly: false,
    reimburseType: 'RBSM006',
    reimbursement: {
      org: 'CE',
      dept: 'D04',
      costDept: '100',
      manageOrg: 'D04',
      project: 'PRJ-001',
      reason: '2026年12月境外差旅报销',
      busimemo: '0107',
      overStd: false,
      packaged: false,
      lunchDays: 0,
    },
  })
})

test('清单没有项目号时项目默认取 GGXM', () => {
  const form = createReimbursementForm({ ...travelList, projectNo: '' }, profile)
  assert.equal(form.project, 'GGXM')
})

test('档案默认值全部可修改，选填项清空后不再发送', () => {
  const form = {
    ...createReimbursementForm(travelList, profile),
    org: 'CE-NEW',
    dept: 'D05',
    costDept: '200',
    manageOrg: 'M01',
    project: '',
    reason: '',
    busimemo: '',
    overStd: true,
    packaged: false,
    lunchDays: 2,
  }

  const built = buildListReimbursementRequest(travelList, form)

  assert.equal(built.ok, true)
  assert.equal(built.body.reimbursement.org, 'CE-NEW')
  assert.equal(built.body.reimbursement.dept, 'D05')
  assert.equal(built.body.reimbursement.costDept, '200')
  assert.equal(built.body.reimbursement.manageOrg, 'M01')
  assert.equal('project' in built.body.reimbursement, false)
  assert.equal('reason' in built.body.reimbursement, false)
  assert.equal('busimemo' in built.body.reimbursement, false)
  assert.equal(built.body.reimbursement.overStd, true)
  assert.equal(built.body.reimbursement.packaged, false)
  assert.equal(built.body.reimbursement.lunchDays, 2)
})

test('仅组织、部门、费用承担部门为必填', () => {
  const form = createReimbursementForm(travelList, profile)
  form.org = 'ORG-01'
  form.dept = 'DEPT-01'
  form.costDept = ''

  const missingCostDept = buildListReimbursementRequest(travelList, form)
  assert.equal(missingCostDept.ok, false)
  assert.equal(missingCostDept.errors[0].field, 'costDept')

  form.costDept = 'COST-01'
  const valid = buildListReimbursementRequest(travelList, form)
  assert.equal(valid.ok, true)
})

test('通用报销单不携带任何差旅字段', () => {
  const privateList = { ...travelList, bizType: 'PRIVATE' }
  const form = {
    ...createReimbursementForm(privateList, profile),
    travelApplyNo: 'TA-01',
    placeReason: '出差',
    startCity: '南京',
    destCity: '上海',
    overStd: false,
    packaged: true,
    lunchDays: 0,
  }

  const built = buildListReimbursementRequest(privateList, form)

  assert.equal(built.ok, true)
  assert.equal(built.body.reimburseType, 'RBSM005')
  assert.equal('travelApplyNo' in built.body.reimbursement, false)
  assert.equal('overStd' in built.body.reimbursement, false)
  assert.equal('packaged' in built.body.reimbursement, false)
  assert.equal('lunchDays' in built.body.reimbursement, false)
})

test('差旅选填字段保留 false 和 0，空值不发送', () => {
  const form = {
    ...createReimbursementForm(travelList, profile),
    org: ' ORG-01 ',
    dept: 'DEPT-01',
    costDept: 'COST-01',
    travelApplyNo: ' TA-01 ',
    placeReason: '',
    startCity: '南京',
    destCity: '',
    overStd: false,
    packaged: true,
    lunchDays: 0,
  }

  const built = buildListReimbursementRequest(travelList, form)

  assert.equal(built.ok, true)
  assert.equal(built.body.reimbursement.org, 'ORG-01')
  assert.equal(built.body.reimbursement.travelApplyNo, 'TA-01')
  assert.equal(built.body.reimbursement.overStd, false)
  assert.equal(built.body.reimbursement.packaged, true)
  assert.equal(built.body.reimbursement.lunchDays, 0)
  assert.equal('placeReason' in built.body.reimbursement, false)
  assert.equal('destCity' in built.body.reimbursement, false)
})

test('免费午餐天数禁止负数，也不发送小数', () => {
  const form = {
    ...createReimbursementForm(travelList, profile),
    org: 'ORG-01',
    dept: 'DEPT-01',
    costDept: 'COST-01',
  }

  for (const value of [-1, 1.5]) {
    const built = buildListReimbursementRequest(travelList, { ...form, lunchDays: value })
    assert.equal(built.ok, false)
    assert.equal(built.errors[0].field, 'lunchDays')
  }
})

test('个人账单成功且没有报销任务时可填写', () => {
  const state = resolveReimbursementPushState(walletSuccess)
  assert.equal(state.kind, 'ready')
  assert.equal(isReimbursementPushLocked(state), false)
})

test('报销任务明确未发送失败时允许人工重新提交', () => {
  const state = resolveReimbursementPushState({
    ...walletSuccess,
    reimburseStatus: 'FAILED',
    reimburseError: '利润中心不存在',
  })

  assert.equal(state.kind, 'failed')
  assert.equal(state.error, '利润中心不存在')
  assert.equal(isReimbursementPushLocked(state), false)
})

test('结果未知或处理中时禁止重复生成报销单', () => {
  const unknown = resolveReimbursementPushState({
    ...walletSuccess,
    listStatus: 'PUSHING',
    reimburseStatus: 'UNKNOWN',
  })
  assert.equal(unknown.kind, 'uncertain')
  assert.equal(isReimbursementPushLocked(unknown), true)

  const running = resolveReimbursementPushState({
    ...walletSuccess,
    listStatus: 'PUSHING',
    reimburseStatus: 'RUNNING',
  })
  assert.equal(running.kind, 'running')
  assert.equal(isReimbursementPushLocked(running), true)
})

test('提交结果只有明确返回报销单 ID 或编号才算成功', () => {
  const success = resolveReimbursementSubmitResult({
    listStatus: 'PUSHED',
    reimburseId: '9001',
    reimburseNo: 'CL-001',
  })
  assert.equal(success.kind, 'success')

  const missingResult = resolveReimbursementSubmitResult({
    listStatus: 'PUSHED',
    pushTaskId: 'task-1',
  })
  assert.equal(missingResult.kind, 'uncertain')
  assert.equal(isReimbursementPushLocked(missingResult), true)
})

test('POST 结果不明且查询不到任务时保持锁定，不直接判定为可重试', () => {
  const state = resolveReimbursementPushState(walletSuccess, {
    afterAttempt: true,
    requestError: '请求超时，请重试',
  })

  assert.equal(state.kind, 'uncertain')
  assert.equal(isReimbursementPushLocked(state), true)
})

test('网络中断后即使立即查到旧失败记录也保持锁定', () => {
  const state = resolveReimbursementPushState({
    ...walletSuccess,
    reimburseStatus: 'FAILED',
    reimburseError: '上一次明确失败',
  }, {
    afterAttempt: true,
    ambiguousAttempt: true,
    requestError: '提交时网络中断',
  })

  assert.equal(state.kind, 'uncertain')
  assert.equal(state.error, '提交时网络中断')
  assert.equal(isReimbursementPushLocked(state), true)
})

test('只有收到明确的未发送失败响应才允许按失败处理', () => {
  assert.equal(isReimbursementDefinitiveFailure({ status: 422 }), true)
  assert.equal(isReimbursementDefinitiveFailure({ code: 'VALIDATION_FAILED' }), true)
  assert.equal(isReimbursementDefinitiveFailure({ code: 'ATTACH_UPLOAD_FAILED' }), true)
  assert.equal(isReimbursementDefinitiveFailure(new Error('Failed to fetch')), false)
  assert.equal(isReimbursementDefinitiveFailure({ status: 502 }), false)
})

test('后端在占位前明确返回 422 校验失败时可由用户修改后重交', () => {
  const state = resolveReimbursementPushState(walletSuccess, {
    afterAttempt: true,
    preflightRejected: true,
    requestError: '缺少费用承担部门',
  })

  assert.equal(state.kind, 'failed')
  assert.equal(state.error, '缺少费用承担部门')
  assert.equal(isReimbursementPushLocked(state), false)
})
