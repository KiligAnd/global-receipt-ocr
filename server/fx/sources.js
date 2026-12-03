// 三源适配器：抓取 + 解析 + 归一化（统一口径 1 外币 = X CNY）
// 全部接口已实测（2026-10）：
//   CFETS 中间价  GET /r/cms/www/chinamoney/data/fx/ccpr.json  日频9:15  25记录 vrtEName判方向
//   CFETS 参考汇率 GET /r/cms/www/chinamoney/data/fx/crr.json  月频     64记录 全部CNY/XXX取倒数
//   中行牌价      GET https://www.boc.cn/sourcedb/whpj/        日频多次  服务端渲染HTML 取折算价÷100

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const TIMEOUT_MS = 15000

/** 带超时的 GET，返回 {status, text}；HTTP非200带status抛错（供重试判断），网络异常抛错 */
async function httpGet(url, referer) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) },
      signal: ctrl.signal,
    })
    const text = await resp.text()
    if (resp.status !== 200) throw Object.assign(new Error(`HTTP ${resp.status}`), { status: resp.status })
    return { status: resp.status, text }
  } finally {
    clearTimeout(timer)
  }
}

// ─── 量级守卫：1外币=X CNY 白名单区间（2026年量级），防倒数/÷100算错导致量级差百倍 ───
const RATE_BOUNDS = {
  USD: [6, 9], EUR: [7, 11], JPY: [0.03, 0.09], HKD: [0.75, 1.05], GBP: [8, 12],
  AUD: [4, 6.5], NZD: [3, 6], SGD: [4.5, 6.5], CHF: [7, 11], CAD: [4.5, 6.5],
  MOP: [0.75, 1.05], MYR: [1.2, 2.0], RUB: [0.05, 0.2], ZAR: [0.25, 0.6],
  KRW: [0.003, 0.01], AED: [1.5, 2.2], SAR: [1.5, 2.2], HUF: [0.01, 0.04],
  PLN: [1.2, 2.2], DKK: [0.8, 1.3], SEK: [0.5, 0.9], NOK: [0.5, 0.9],
  TRY: [0.08, 0.25], MXN: [0.25, 0.5], THB: [0.15, 0.25], PHP: [0.08, 0.18],
  VND: [0.0001, 0.0005], IDR: [0.0001, 0.0006], TWD: [0.15, 0.3], INR: [0.06, 0.12],
  KHR: [0.001, 0.003], KZT: [0.01, 0.03], MNT: [0.001, 0.003], MMK: [0.002, 0.005],
  LAK: [0.0003, 0.0008], PKR: [0.02, 0.04], BDT: [0.05, 0.09], LKR: [0.02, 0.05],
  NPR: [0.03, 0.06], EGP: [0.1, 0.25], NGN: [0.003, 0.006], KES: [0.05, 0.08],
  TZS: [0.002, 0.004], ETB: [0.05, 0.1], QAR: [1.6, 2.2], KWD: [18, 25],
  BHD: [15, 20], OMR: [16, 21], BRL: [1, 2], RSD: [0.05, 0.1], RON: [1.2, 2.0],
  CZK: [0.3, 0.45], BND: [4.5, 6.5], ILS: [1.5, 2.5],
  MUR: [0.1, 0.2], MVR: [0.4, 0.6], MWK: [0.003, 0.006], LYD: [1, 2.5],
  MAD: [0.5, 1.0], MDL: [0.3, 0.5], MKD: [0.1, 0.16], PEN: [1.5, 2.2],
  PYG: [0.001, 0.002], SDG: [0.01, 0.02], SLE: [0.2, 0.5], SRD: [0.1, 0.3],
  SSP: [0.0005, 0.003], SYP: [0.03, 0.08], TND: [1.8, 2.5], UAH: [0.1, 0.2],
  UGX: [0.001, 0.003], UYU: [0.15, 0.25], UZS: [0.0005, 0.001],
  XAF: [0.005, 0.02], YER: [0.02, 0.04], ZMW: [0.2, 0.5], ALL: [0.06, 0.1],
  AOA: [0.002, 0.01], ARS: [0.002, 0.01], BAM: [3, 5], BWP: [0.3, 0.7],
  BYN: [1.5, 3], CLP: [0.004, 0.012], COP: [0.001, 0.004], DZD: [0.05, 0.08],
  GHS: [0.5, 0.7], GYD: [0.03, 0.05], IQD: [0.005, 0.008], ISK: [0.05, 0.09],
  IRR: [0.000001, 0.00001], VEF: [0.00001, 0.0001], JOD: [8, 11], SDR: [8, 11],
}
const GENERIC_BOUNDS = [0.000005, 30] // 未配置币种的兜底区间

/** 量级守卫：通过返回true */
export function inBounds(code, rate) {
  const [lo, hi] = RATE_BOUNDS[code] || GENERIC_BOUNDS
  return Number.isFinite(rate) && rate > 0 && rate >= lo && rate <= hi
}

// ─── 源1：CFETS 人民币汇率中间价（日频）───
export async function fetchCcpr() {
  const { status, text } = await httpGet(
    'https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/ccpr.json',
    'https://www.chinamoney.com.cn/chinese/bkccpr/',
  )
  if (status !== 200) throw new Error(`HTTP ${status}`)
  const json = JSON.parse(text)
  const rows = []
  for (const r of json.records || []) {
    const code = r.foreignCName                       // 直接给ISO代码（实测）
    const pair = r.vrtEName || ''                     // "USD/CNY" | "100JPY/CNY" | "CNY/TRY"
    const price = parseFloat(r.price)
    if (!code || !pair || !Number.isFinite(price) || price <= 0) continue
    let rate
    if (pair.startsWith('CNY/')) rate = 1 / price     // 人民币/外币 → 取倒数
    else if (pair.startsWith('100')) rate = price / 100 // 100日元/人民币 → ÷100
    else rate = price                                 // 外币/人民币 → 直接用
    rows.push({ code, rate, raw: `${pair}=${r.price}` })
  }
  return { bizDate: (json.data?.lastDate || '').split(' ')[0] || null, publishedAt: json.data?.lastDate || null, rows, raw: text }
}

// ─── 源2：CFETS 人民币参考汇率（月频，未挂牌货币）───
export async function fetchCrr() {
  const { status, text } = await httpGet(
    'https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/crr.json',
    'https://www.chinamoney.com.cn/chinese/bkcrr/',
  )
  if (status !== 200) throw new Error(`HTTP ${status}`)
  const json = JSON.parse(text)
  const rows = []
  for (const r of json.records || []) {
    const code = r.code
    const price = parseFloat(r.rate)
    if (!code || !Number.isFinite(price) || price <= 0) continue
    // 全部为 CNY/XXX（preCode=CNY 实测恒成立），统一取倒数
    rows.push({ code, rate: 1 / price, raw: `${r.ccypair}=${r.rate}` })
  }
  return { bizDate: (json.data?.lastDate || '').split(' ')[0] || null, publishedAt: json.data?.lastDate || null, rows, raw: text }
}

// ─── 源3：中国银行外汇牌价（日频多次，服务端渲染HTML）───
// 结构（实测）：table#priceTable > tr[data-currency='中文名'] > 8个td
//   [名称, 现汇买入, 现钞买入, 现汇卖出, 现钞卖出, 中行折算价, 发布日期时间, 时间]
// 报价基准：每100外币 → ÷100；取「中行折算价」（语义最接近中间价）
const BOC_NAMES = {
  '阿联酋迪拉姆': 'AED', '澳大利亚元': 'AUD', '文莱元': 'BND', '巴西雷亚尔': 'BRL',
  '加拿大元': 'CAD', '瑞士法郎': 'CHF', '捷克克朗': 'CZK', '丹麦克朗': 'DKK',
  '欧元': 'EUR', '英镑': 'GBP', '港币': 'HKD', '匈牙利福林': 'HUF',
  '印尼卢比': 'IDR', '以色列谢克尔': 'ILS', '印度卢比': 'INR', '日元': 'JPY',
  '柬埔寨瑞尔': 'KHR', '韩国元': 'KRW', '科威特第纳尔': 'KWD', '哈萨克斯坦坚戈': 'KZT',
  '蒙古图格里克': 'MNT', '澳门元': 'MOP', '毛里求斯卢比': 'MUR', '墨西哥比索': 'MXN',
  '林吉特': 'MYR', '挪威克朗': 'NOK', '尼泊尔卢比': 'NPR', '新西兰元': 'NZD',
  '菲律宾比索': 'PHP', '巴基斯坦卢比': 'PKR', '波兰兹罗提': 'PLN', '卡塔尔里亚尔': 'QAR',
  '罗马尼亚列伊': 'RON', '塞尔维亚第纳尔': 'RSD', '卢布': 'RUB', '沙特里亚尔': 'SAR',
  '瑞典克朗': 'SEK', '新加坡元': 'SGD', '泰国铢': 'THB', '土耳其里拉': 'TRY',
  '美元': 'USD', '南非兰特': 'ZAR', '越南盾': 'VND', '台湾元': 'TWD',
  '缅甸缅元': 'MMK', '老挝基普': 'LAK', '泰国货币': 'THB',
  // 常见别名兜底
  '印尼盾': 'IDR', '韩元': 'KRW', '泰铢': 'THB', '俄罗斯卢布': 'RUB',
  '马来西亚林吉特': 'MYR', '港币元': 'HKD',
}

export async function fetchBoc() {
  const { status, text } = await httpGet('https://www.boc.cn/sourcedb/whpj/')
  if (status !== 200) throw new Error(`HTTP ${status}`)
  const rows = []
  let bizDate = null
  const rowRe = /<tr\s+data-currency='([^']+)'>([\s\S]*?)<\/tr>/g
  let m
  while ((m = rowRe.exec(text)) !== null) {
    const name = m[1].trim()
    const code = BOC_NAMES[name]
    const tds = [...m[2].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(x => x[1].trim())
    if (!code || tds.length < 7) continue
    const convert = parseFloat(tds[5])               // 中行折算价（第6列）
    const published = tds[6]                         // "2026/10/15 10:22:01"
    if (!Number.isFinite(convert) || convert <= 0) continue
    const rate = convert / 100                       // 每100外币报价 → ÷100
    const day = published.split(' ')[0].replace(/\//g, '-')
    if (day) bizDate = day                           // 全表同批发布，取最后一个即可
    rows.push({ code, rate, raw: `${name} 折算价=${tds[5]}@${published}` })
  }
  return { bizDate, publishedAt: null, rows, raw: text }
}

export const SOURCES = {
  CFETS_MIDDLE: { fetch: fetchCcpr, priority: 1, source: 'CFETS_MIDDLE', quoteType: 'MIDDLE', minRows: 20 },
  BOC: { fetch: fetchBoc, priority: 2, source: 'BOC', quoteType: 'BOC_CONVERT', minRows: 30 },
  CFETS_REFERENCE: { fetch: fetchCrr, priority: 3, source: 'CFETS_REFERENCE', quoteType: 'REFERENCE', minRows: 50 },
}
