// 入口参数解析：BIP 工作台跳转会带 yht_code，通用 code 单点方案带 code
// 这里只负责把 code 取出来，不判断运行环境，也不发起任何请求

// hash 路由下参数可能拼在 #/ 之前（?yht_code=x#/path），也可能拼在 #/ 之后（#/path?yht_code=x），两处都读
export function readQueryParams() {
  const params = new URLSearchParams(location.search || '')
  const hash = location.hash || ''
  const queryIndex = hash.indexOf('?')
  if (queryIndex < 0) return params

  const hashParams = new URLSearchParams(hash.slice(queryIndex + 1))
  for (const [key, value] of hashParams) {
    if (!params.has(key)) params.set(key, value)
  }
  return params
}

// BIP 跳转用 yht_code，通用 code 方案用 code，两种都认，优先 yht_code
// serviceCode / locale / refimestamp 只在排查问题时展示，不参与业务
export function readLoginCode() {
  const params = readQueryParams()
  return {
    code: params.get('yht_code') || params.get('code') || '',
    codeFrom: params.get('yht_code') ? 'yht_code' : (params.get('code') ? 'code' : ''),
    serviceCode: params.get('serviceCode') || '',
    locale: params.get('locale') || '',
    all: Object.fromEntries(params),
  }
}
