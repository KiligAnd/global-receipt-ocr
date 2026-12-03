// 汇率收敛存储层：模块自治建表（不动 db.js 主DDL，零影响现有业务表）
// 模型：每币种每日一行（UNIQUE(currency_code, rate_date)），写入时按优先级裁决
//   priority: CFETS_MIDDLE(1) > BOC(2) > CFETS_REFERENCE(3)，数字小者优先
import { db } from '../db.js'

db.exec(`
-- 汇率主表（收敛后最终值，业务直接消费，零查询期裁决）
CREATE TABLE IF NOT EXISTS currency_rate (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  currency_code TEXT    NOT NULL,             -- ISO 4217
  rate_date     TEXT    NOT NULL,             -- 生效日 YYYY-MM-DD（源返回lastDate，非抓取时间）
  rate_to_cny   REAL    NOT NULL,             -- 统一口径：1 外币 = X CNY
  source        TEXT    NOT NULL,             -- CFETS_MIDDLE / CFETS_REFERENCE / BOC
  quote_type    TEXT    NOT NULL,             -- MIDDLE / REFERENCE / BOC_CONVERT
  priority      INTEGER NOT NULL,
  published_at  TEXT,                         -- 源标注发布时间
  fetched_at    INTEGER NOT NULL,             -- 抓取时间戳(ms)
  raw_value     TEXT,                         -- 源原始报价串（审计留痕）
  UNIQUE (currency_code, rate_date)
);
CREATE INDEX IF NOT EXISTS idx_rate_pick ON currency_rate(currency_code, rate_date DESC);

-- 国家→币种映射（国家维度查询的桥；欧元区多国→EUR）
CREATE TABLE IF NOT EXISTS country_currency (
  country_code  TEXT PRIMARY KEY,             -- 与前端country参数同域（PH/TR/ID/CN...）
  currency_code TEXT NOT NULL
);

-- 抓取留档（原始响应全文，审计+排障）
CREATE TABLE IF NOT EXISTS fx_fetch_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source       TEXT NOT NULL,
  biz_date     TEXT,                          -- 源返回的业务日期
  status       TEXT NOT NULL,                 -- SUCCESS / FAILED / PARTIAL
  record_count INTEGER,                       -- 源返回记录数
  kept_count   INTEGER,                       -- 过守卫后落库数
  http_status  INTEGER,
  resp_body    TEXT,                          -- 原始响应（截断1MB）
  error_msg    TEXT,
  cost_ms      INTEGER,
  started_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fxlog_src ON fx_fetch_log(source, started_at);

-- 告警记录（P1源结构异常/P2量级拦截与双源偏差/P3环比波动）
CREATE TABLE IF NOT EXISTS fx_alert (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  level         TEXT NOT NULL,
  alert_type    TEXT NOT NULL,
  currency_code TEXT,
  detail        TEXT,
  created_at    INTEGER NOT NULL
);
`)

// 国家→币种映射初始化（幂等）。与前端 src/config/countries.js 同域，另补充常用出海目的地
const COUNTRY_CURRENCY = {
  CN: 'CNY', PH: 'PHP', TR: 'TRY', ID: 'IDR', JP: 'JPY', US: 'USD',
  DE: 'EUR', FR: 'EUR', GB: 'GBP', IT: 'EUR', ES: 'EUR', NL: 'EUR',
  SG: 'SGD', MY: 'MYR', TH: 'THB', VN: 'VND', KR: 'KRW', HK: 'HKD',
  MO: 'MOP', TW: 'TWD', AE: 'AED', SA: 'SAR', AU: 'AUD', CA: 'CAD',
  NZ: 'NZD', CH: 'CHF', RU: 'RUB', IN: 'INR', MX: 'MXN', BR: 'BRL',
  ZA: 'ZAR', KH: 'KHR', MM: 'MMK', LA: 'LAK', KZ: 'KZT', MN: 'MNT',
  PK: 'PKR', BD: 'BDT', LK: 'LKR', NP: 'NPR', EG: 'EGP', NG: 'NGN',
  KE: 'KES', TZ: 'TZS', ET: 'ETB', QA: 'QAR', KW: 'KWD', BH: 'BHD',
  OM: 'OMR', PL: 'PLN', CZ: 'CZK', HU: 'HUF', RO: 'RON', SE: 'SEK',
  NO: 'NOK', DK: 'DKK', FI: 'EUR', GR: 'EUR', PT: 'EUR', IE: 'EUR',
  AT: 'EUR', BE: 'EUR', LU: 'EUR',
}
{
  const ins = db.prepare('INSERT INTO country_currency (country_code, currency_code) VALUES (?, ?)')
  const run = db.transaction((entries) => {
    for (const [c, cc] of entries) {
      try { ins.run(c, cc) } catch { /* 已存在忽略（INSERT OR IGNORE 语义） */ }
    }
  })
  run(Object.entries(COUNTRY_CURRENCY))
}

// ─── 收敛 upsert：裁决写在SQL里，不依赖任务执行顺序（防重试乱序覆盖CFETS）───
// 规则：excluded.priority <= 旧priority → 覆盖（更高优先级源到达 / 同源当日刷新）
const upsertRate = db.prepare(`
INSERT INTO currency_rate
  (currency_code, rate_date, rate_to_cny, source, quote_type, priority, published_at, fetched_at, raw_value)
VALUES
  (@code, @date, @rate, @source, @quoteType, @priority, @publishedAt, @fetchedAt, @rawValue)
ON CONFLICT (currency_code, rate_date) DO UPDATE SET
  rate_to_cny  = CASE WHEN excluded.priority <= currency_rate.priority THEN excluded.rate_to_cny  ELSE currency_rate.rate_to_cny  END,
  source       = CASE WHEN excluded.priority <= currency_rate.priority THEN excluded.source       ELSE currency_rate.source       END,
  quote_type   = CASE WHEN excluded.priority <= currency_rate.priority THEN excluded.quote_type   ELSE currency_rate.quote_type   END,
  priority     = MIN(currency_rate.priority, excluded.priority),
  published_at = CASE WHEN excluded.priority <= currency_rate.priority THEN excluded.published_at ELSE currency_rate.published_at END,
  fetched_at   = CASE WHEN excluded.priority <= currency_rate.priority THEN excluded.fetched_at   ELSE currency_rate.fetched_at   END,
  raw_value    = CASE WHEN excluded.priority <= currency_rate.priority THEN excluded.raw_value    ELSE currency_rate.raw_value    END
`)

/** 批量落库（事务）：rows = [{code,date,rate,source,quoteType,priority,publishedAt,rawValue}] */
export function saveRates(rows) {
  const now = Date.now()
  const tx = db.transaction((list) => {
    for (const r of list) {
      upsertRate.run({
        code: r.code, date: r.date, rate: r.rate, source: r.source,
        quoteType: r.quoteType, priority: r.priority,
        publishedAt: r.publishedAt ?? null, fetchedAt: now, rawValue: r.rawValue ?? null,
      })
    }
  })
  tx(rows)
  return rows.length
}

// ─── 查询：收敛表红利=纯索引单行读取，日期回退取最近一期 ───
const CACHE_TTL = 10 * 60 * 1000
const cache = new Map() // key: `${code}|${date}` → { data, at }

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 按币种取汇率：date缺省今天；回退到 rate_date<=date 的最近一期；返回null=无数据 */
export function pickRateByCurrency(code, date) {
  if (!code) return null
  if (code === 'CNY') return { currency: 'CNY', rate: 1, rate_date: date || today(), source: 'BASE', quote_type: 'BASE', fallback_days: 0 }
  const day = (date || today()).slice(0, 10)
  const key = `${code}|${day}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data
  const row = db.prepare(`
    SELECT currency_code, rate_date, rate_to_cny, source, quote_type
    FROM currency_rate WHERE currency_code = ? AND rate_date <= ?
    ORDER BY rate_date DESC LIMIT 1
  `).get(code, day)
  const data = row ? {
    currency: row.currency_code, rate: row.rate_to_cny, rate_date: row.rate_date,
    source: row.source, quote_type: row.quote_type,
    fallback_days: Math.round((new Date(day) - new Date(row.rate_date)) / 86400000),
  } : null
  cache.set(key, { data, at: Date.now() })
  return data
}

/** 按国家取汇率：country→currency 映射后走币种查询；未知国家返回null */
export function pickRateByCountry(country, date) {
  if (!country) return null
  const map = db.prepare('SELECT currency_code FROM country_currency WHERE country_code = ?')
    .get(country.trim().toUpperCase())
  if (!map) return null
  return pickRateByCurrency(map.currency_code, date)
}

/**
 * 汇率档案列表（按币种倒序）：date 可选精确过滤某天生效记录
 * 返回 [{rate_date, rate_to_cny, source, quote_type, published_at, fetched_at}]
 */
export function listRates(code, { date, limit = 60 } = {}) {
  if (!code) return []
  return db.prepare(`
    SELECT rate_date, rate_to_cny, source, quote_type, published_at, fetched_at
    FROM currency_rate
    WHERE currency_code = ? AND (? IS NULL OR rate_date = ?)
    ORDER BY rate_date DESC
    LIMIT ?
  `).all(code, date ?? null, date ?? null, Math.min(Number(limit) || 60, 365))
}

/** 使某币种缓存失效（同步成功后调用，保证查询新鲜度） */
export function invalidateCache(code) {
  if (code) for (const k of cache.keys()) if (k.startsWith(code + '|')) cache.delete(k)
  else cache.clear()
}

// ─── 留档与告警 ───
export function logFetch(entry) {
  db.prepare(`
    INSERT INTO fx_fetch_log (source, biz_date, status, record_count, kept_count, http_status, resp_body, error_msg, cost_ms, started_at)
    VALUES (@source, @bizDate, @status, @recordCount, @keptCount, @httpStatus, @respBody, @errorMsg, @costMs, @startedAt)
  `).run({
    bizDate: entry.bizDate ?? null, recordCount: entry.recordCount ?? null,
    keptCount: entry.keptCount ?? null, httpStatus: entry.httpStatus ?? null,
    respBody: entry.respBody ? String(entry.respBody).slice(0, 1_048_576) : null,
    errorMsg: entry.errorMsg ?? null, costMs: entry.costMs ?? null,
    source: entry.source, status: entry.status, startedAt: entry.startedAt,
  })
}

export function raiseAlert(level, alertType, currencyCode, detail) {
  const tag = `[fx:${level}] ${alertType}${currencyCode ? ' ' + currencyCode : ''}`
  if (level === 'P1') console.error(tag, detail)
  else console.warn(tag, detail)
  db.prepare('INSERT INTO fx_alert (level, alert_type, currency_code, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(level, alertType, currencyCode ?? null, detail ?? null, Date.now())
}

/** 今日(自然日)该源是否已有成功同步记录（调度器补跑判断用） */
export function hasSyncedToday(source) {
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0)
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM fx_fetch_log
    WHERE source = ? AND started_at >= ? AND status IN ('SUCCESS','PARTIAL')
  `).get(source, dayStart.getTime())
  return row.n > 0
}

/** 双源交叉校验：某币种当日/最近一期 BOC 值与 CFETS 值偏差>2% 告警（最灵敏的源异常信号） */
export function crossCheck(code, bocRate, bizDate) {
  const cfets = db.prepare(`
    SELECT rate_to_cny, source, rate_date FROM currency_rate
    WHERE currency_code = ? AND rate_date <= ? AND source LIKE 'CFETS%'
    ORDER BY rate_date DESC LIMIT 1
  `).get(code, bizDate)
  if (!cfets) return
  const diff = Math.abs(bocRate - cfets.rate_to_cny) / cfets.rate_to_cny
  if (diff > 0.02) {
    raiseAlert('P2', 'CROSS_SOURCE_DEVIATION', code,
      `BOC ${bocRate} vs ${cfets.source}@${cfets.rate_date} ${cfets.rate_to_cny} 偏差${(diff * 100).toFixed(2)}%`)
  }
}
