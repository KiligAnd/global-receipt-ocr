// 审核引擎使用的同步汇率读取。ERP 模式汇率走 BIP 网关，本地审核没有远程缓存时跳过偏离校验
export function peekExchangeRate(currency, date) {
  const code = String(currency || '').toUpperCase()
  const day = String(date || '').slice(0, 10)
  if (!code || !day) return null
  if (code === 'CNY') return 1
  return null
}
