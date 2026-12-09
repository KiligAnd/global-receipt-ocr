// 全局常量：演示账号
// 真实环境接入账号体系后，owner_id 由登录态决定，这里只作为演示与迁移的兜底

export const DEFAULT_OWNER_ID = 'u-staff-01'
export const DEFAULT_FINANCE_ID = 'u-finance-01'

export const DEMO_USERS = [
  { id: DEFAULT_OWNER_ID, email: 'staff@demo.local', name: '张明', role: 'staff' },
  { id: DEFAULT_FINANCE_ID, email: 'finance@demo.local', name: '李财务', role: 'finance' },
]
