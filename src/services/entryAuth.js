// 入口免登：用工作台带来的 code 换当前登录人，换到了才允许进入业务页面
// code 是一次性临时凭证，同一入口只换一次，结果放内存缓存，避免守卫多次导航时重复消耗
import { fetchUserByLoginCode, isMobileUsable } from './userCode'
import { loginByMobile } from './gateway'
import { readLoginCode } from '@/utils/runtime'

let consumedCode = ''
let consumedResult = null
let pending = null

// 真正执行换人：成功失败都返回结果对象、不向外抛错，守卫只关心 ok
// 手机号不可用时不算通过，因为现有登录链路只认手机号
async function exchange(code) {
  try {
    const profile = await fetchUserByLoginCode(code)
    if (!isMobileUsable(profile.mobile)) {
      return { ok: false, reason: 'mobile-unusable', message: '已换到用户，但手机号为空或非明文', profile }
    }
    await loginByMobile(profile.mobile)
    return { ok: true, profile }
  } catch (error) {
    return { ok: false, reason: 'exchange-failed', message: (error && error.message) || '换取用户信息失败' }
  }
}

export async function resolveEntryLogin() {
  const code = readLoginCode().code
  if (!code) return { ok: false, reason: 'missing-code', message: '未携带登录 code' }
  if (code === consumedCode && consumedResult) return consumedResult
  if (pending) return pending

  pending = exchange(code)
  const result = await pending
  pending = null
  consumedCode = code
  consumedResult = result
  return result
}

// 自检页用：读本次入口已经换过的结果，避免再请求一次把 code 用废
export function getEntryResult() {
  const code = readLoginCode().code
  if (!code || code !== consumedCode) return null
  return consumedResult
}
