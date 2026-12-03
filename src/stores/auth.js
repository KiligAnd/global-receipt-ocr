import { defineStore } from 'pinia'
import { api, authStorage } from '@/services/api'

// 认证store：邮箱验证码登录态（token + 用户/租户信息 本地持久化 会话恢复）
const USER_KEY = 'ocr_user'

function loadUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null')
  } catch {
    return null
  }
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: authStorage.get(),
    user: loadUser(),
  }),
  getters: {
    isLogin: (s) => !!s.token,
    role: (s) => s.user?.role || '',
    isPlatform: (s) => s.user?.role === 'PLATFORM',
    isEntAdmin: (s) => s.user?.role === 'ADMIN' && s.user?.tenantType === 'ENTERPRISE',
    isPersonal: (s) => s.user?.role === 'ADMIN' && s.user?.tenantType === 'PERSONAL',
    /** 提示词直发权：平台 或 企业ADMIN（个人/普通用户提交走审批） */
    canDirectPublish: (s) => s.user?.role === 'PLATFORM' || (s.user?.role === 'ADMIN' && s.user?.tenantType === 'ENTERPRISE'),
    displayName: (s) => (s.user?.email || '').split('@')[0] || '',
  },
  actions: {
    async sendCode(email) {
      await api.sendCode(email)
    },
    async login(email, code) {
      const d = await api.login(email, code)
      this.token = d.token
      this.user = {
        email: d.email,
        role: d.role,
        tenantId: d.tenantId,
        tenantType: d.tenantType,
        tenantName: d.tenantName,
        tenantCode: d.tenantCode,
      }
      authStorage.set(d.token)
      localStorage.setItem(USER_KEY, JSON.stringify(this.user))
    },
    async register(payload) {
      await api.register(payload)
    },
    async logout() {
      try {
        await api.logout()
      } catch {
        /* 登出失败也本地清理 */
      }
      this.token = null
      this.user = null
      authStorage.set(null)
      localStorage.removeItem(USER_KEY)
    },
  },
})
