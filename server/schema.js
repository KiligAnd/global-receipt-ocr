// 数据库表结构（v2）
// 冻结期结束后的正式模型：金额整数化、批次/图片/识别记录独立成表、留痕与审核落库
// 设计要点见方案：
//   1) 金额一律存最小货币单位整数，汇率存 ×1e6 整数
//   2) 图片独立成 receipt_images 表，指纹可索引，支持多段拼接与多票共享原图
//   3) 每次识别尝试写 ocr_runs，保留原始响应用于错误归因与评测
//   4) 审核意见独立成 review_opinions，可统计哪类规则从不触发

export const SCHEMA_SQL = `
-- ===== 基础主数据 =====
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('staff','finance','admin')),
  status     TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS currencies (
  code     TEXT PRIMARY KEY,
  exponent INTEGER NOT NULL,
  symbol   TEXT NOT NULL,
  name     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rates (
  id             TEXT PRIMARY KEY,
  currency       TEXT NOT NULL REFERENCES currencies(code),
  rate_int       INTEGER NOT NULL,
  effective_date TEXT NOT NULL,
  source         TEXT NOT NULL,
  updated_by     TEXT,
  created_at     INTEGER NOT NULL,
  UNIQUE (currency, effective_date, source)
);

CREATE TABLE IF NOT EXISTS expense_standards (
  id             TEXT PRIMARY KEY,
  country        TEXT NOT NULL,
  expense_type   TEXT NOT NULL,
  currency       TEXT NOT NULL,
  limit_amount   INTEGER NOT NULL,
  period         TEXT NOT NULL CHECK (period IN ('per_item','per_day','per_trip')),
  effective_from TEXT NOT NULL,
  effective_to   TEXT,
  note           TEXT
);

-- ===== 采集与识别 =====
CREATE TABLE IF NOT EXISTS batches (
  id           TEXT PRIMARY KEY,
  num          TEXT NOT NULL UNIQUE,
  owner_id     TEXT NOT NULL REFERENCES users(id),
  country      TEXT NOT NULL,
  expense_type TEXT NOT NULL,
  total_count  INTEGER NOT NULL,
  done_count   INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  -- 自动重试用掉没有：0=还没用（失败后允许自动重提一次），1=已用过
  auto_retry_used INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','finished','aborted')),
  created_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

-- 批量识别任务（对接 invoice-ocr /voucher/recognition/batch）
-- 一次提交一行；重试会产生新 job，票据用 ocr_job_id 指回“当前生效”的任务，
-- 旧 job 晚到的结果靠它校验丢弃，避免覆盖用户已改过的票
CREATE TABLE IF NOT EXISTS batch_jobs (
  id               TEXT PRIMARY KEY,
  batch_id         TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  job_id           TEXT NOT NULL UNIQUE,
  client_batch_id  TEXT NOT NULL,
  attempt          INTEGER NOT NULL DEFAULT 0,
  -- image=图片批量接口 / pdf=PDF 专用接口（一次一份 PDF）
  source           TEXT,
  -- PDF 拆出的页数；图片 job 等于文件数
  page_count       INTEGER,
  provider_status  TEXT,
  total            INTEGER NOT NULL DEFAULT 0,
  success          INTEGER NOT NULL DEFAULT 0,
  failed           INTEGER NOT NULL DEFAULT 0,
  total_ms         INTEGER,
  poll_fail_count  INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  finished_at      INTEGER,
  last_poll_at     INTEGER
);

CREATE TABLE IF NOT EXISTS trips (
  id         TEXT PRIMARY KEY,
  num        TEXT NOT NULL UNIQUE,
  owner_id   TEXT NOT NULL REFERENCES users(id),
  title      TEXT NOT NULL,
  purpose    TEXT,
  date_from  TEXT NOT NULL,
  date_to    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','grouped','pushed','archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (date_from <= date_to)
);

CREATE TABLE IF NOT EXISTS trip_countries (
  trip_id      TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  seq          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (trip_id, country_code)
);

CREATE TABLE IF NOT EXISTS expense_lists (
  id            TEXT PRIMARY KEY,
  num           TEXT NOT NULL UNIQUE,
  owner_id      TEXT NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  -- 报销类型：TRAVEL=差旅费，PRIVATE=报账单-对私（材料费）；决定可入单的消费类型与导出模板
  biz_type      TEXT NOT NULL DEFAULT 'TRAVEL' CHECK (biz_type IN ('TRAVEL','PRIVATE')),
  -- 项目或课题号：清单级默认值，票据级可覆盖（材料费模板用）
  project_no    TEXT,
  country       TEXT,
  currency      TEXT NOT NULL REFERENCES currencies(code),
  rate_int      INTEGER NOT NULL,
  rate_source   TEXT NOT NULL DEFAULT 'manual' CHECK (rate_source IN ('manual','reference','service')),
  rate_date     TEXT,
  rate_ref_int  INTEGER,
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft','pending_review','approved','rejected','pushing','pushed')),
  total_foreign INTEGER NOT NULL DEFAULT 0,
  total_rmb     INTEGER NOT NULL DEFAULT 0,
  submitted_at  INTEGER,
  reviewed_at   INTEGER,
  reviewer_id   TEXT REFERENCES users(id),
  printed_at    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  -- BIP 推送（清单粒度 = 报销单）
  bip_report_id TEXT,
  bip_report_no TEXT,
  external_ref  TEXT,
  push_status   TEXT NOT NULL DEFAULT 'not_pushed'
                CHECK (push_status IN ('not_pushed','pushing','pushed','failed')),
  bip_state     TEXT,
  push_attempt  INTEGER NOT NULL DEFAULT 0,
  pushed_at     INTEGER
);

-- country 仅用于列表展示（主国家），币种以 currency 为准
CREATE TABLE IF NOT EXISTS receipts (
  id                TEXT PRIMARY KEY,
  num               TEXT NOT NULL UNIQUE,
  owner_id          TEXT NOT NULL REFERENCES users(id),
  batch_id          TEXT REFERENCES batches(id),
  trip_id           TEXT REFERENCES trips(id) ON DELETE SET NULL,
  list_id           TEXT REFERENCES expense_lists(id) ON DELETE SET NULL,

  country           TEXT NOT NULL,
  currency          TEXT NOT NULL REFERENCES currencies(code),
  expense_type      TEXT NOT NULL,

  bill_date         TEXT,
  merchant          TEXT,
  description       TEXT NOT NULL DEFAULT '',
  unit_price        INTEGER,
  quantity          REAL,
  total_amount      INTEGER,
  tax_amount        INTEGER,
  invoice_no        TEXT,

  -- v4：新识别接口（/voucher/recognition）扩展字段
  merchant_zh             TEXT,
  receipt_num             TEXT,
  date_raw                TEXT,
  tax_id                  TEXT,
  tax_id_type             TEXT,
  tax_id_valid            INTEGER,
  payment_method          TEXT,
  handwritten_notes       TEXT,   -- JSON 数组
  purpose                 TEXT,   -- 用途说明：业务员填写
  remark                  TEXT,   -- 备注：业务员填写
  tax_source              TEXT,   -- printed=票面逐行税额 / none=无税
  tax_rounding_diff       REAL,   -- 逐行税额合计与票级税额的差额
  tax_info                TEXT,   -- JSON {vat_amount, net_amount, exempt_amount}
  document_type           TEXT,   -- invoice/receipt/e_invoice/order_screenshot/bank_slip/other
  country_confidence      TEXT,
  country_evidence        TEXT,   -- JSON 数组：判定依据
  expense_type_ocr        TEXT,   -- 模型建议的消费类型
  expense_type_selected   TEXT,   -- 暂存时业务员选择的消费类型（用于对比提示）
  expense_type_confidence TEXT,

  -- v5：报销辅助信息（票据级，手工填写）
  participants            TEXT,   -- 主要人员，顿号/逗号分隔
  participant_count       INTEGER, -- 人数（按主要人员去重计数）
  project_no              TEXT,   -- 项目或课题号（材料费模板用，默认带出清单级）

  -- v6：票据级报销类型（TRAVEL=差旅费，PRIVATE=材料费）
  -- 消费类型能映射时自动写入；「其他」由业务员在确认页手选
  biz_type                TEXT,

  -- v7：汇率快照（确认时由服务端取，业务员只读）
  rate_int                INTEGER, -- 汇率 ×1e6（人民币/单位外币）
  rate_date               TEXT,    -- 接口返回的汇率日期，周末/节假日会早于票据日期
  rate_source             TEXT,    -- API / LOCAL / LOCAL_FALLBACK
  -- v8：人民币总价（分），确认时按汇率换算后落库
  rmb_amount              INTEGER,
  -- v9：识别接口返回的金额口径与差额（判断明细是否遗漏时用）
  amount_layer            TEXT,    -- gross=明细金额含税 / net=明细金额未税（税只写在票级）
  amount_gap              REAL,    -- 接口按各自口径算好的明细与票面差额（主单位）
  tax_gap                 REAL,    -- 逐行税额合计与票级税额的差额

  status            TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued','recognizing','pending','confirmed','used','failed')),
  -- 批量识别：当前生效的任务号、批次内序号与页码
  -- 图片恒为第 1 页；PDF 由识别服务按页拆票，第 2 页起会补建本地票据并共用同一个 PDF
  ocr_job_id        TEXT,
  ocr_index         INTEGER,
  ocr_page          INTEGER,
  fail_reason       TEXT,
  retry_count       INTEGER NOT NULL DEFAULT 0,
  next_retry_at     INTEGER,

  confidence_doc    TEXT CHECK (confidence_doc IN ('high','medium','low')),
  confidence_score  INTEGER,
  confidence_source TEXT CHECK (confidence_source IN ('field','document')),
  confidence_fields TEXT,
  review_status     TEXT,
  warnings          TEXT,
  details           TEXT,

  dup_level         TEXT CHECK (dup_level IN ('block','warn')),
  dup_ref_num       TEXT,
  dup_note          TEXT,

  parent_receipt_id TEXT REFERENCES receipts(id) ON DELETE CASCADE,
  split_index       INTEGER,

  recognized_at     INTEGER,
  confirmed_at      INTEGER,
  used_at           INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  deleted_at        INTEGER
);

CREATE TABLE IF NOT EXISTS receipt_images (
  id         TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  file_name  TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width      INTEGER,
  height     INTEGER,
  sha256     TEXT NOT NULL,
  phash      TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (receipt_id, seq)
);

CREATE TABLE IF NOT EXISTS ocr_runs (
  id           TEXT PRIMARY KEY,
  receipt_id   TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  attempt      INTEGER NOT NULL,
  engine       TEXT NOT NULL DEFAULT 'extract-v2',
  status       TEXT NOT NULL CHECK (status IN ('success','failed')),
  error_code   TEXT,
  error_msg    TEXT,
  duration_ms  INTEGER,
  request_meta TEXT,
  response_raw TEXT,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS list_trips (
  list_id TEXT NOT NULL REFERENCES expense_lists(id) ON DELETE CASCADE,
  trip_id TEXT NOT NULL REFERENCES trips(id),
  PRIMARY KEY (list_id, trip_id)
);

CREATE TABLE IF NOT EXISTS expense_items (
  id           TEXT PRIMARY KEY,
  list_id      TEXT NOT NULL REFERENCES expense_lists(id) ON DELETE CASCADE,
  receipt_id   TEXT NOT NULL REFERENCES receipts(id),
  seq          INTEGER NOT NULL,
  bill_date    TEXT,
  description  TEXT,
  unit_price   INTEGER,
  quantity     REAL,
  total_amount INTEGER NOT NULL,
  currency     TEXT NOT NULL,
  rate_int     INTEGER NOT NULL,
  rmb_amount   INTEGER NOT NULL,
  remark       TEXT,
  -- v5：报销辅助信息快照（入单时从票据带过来，之后不受票据改动影响）
  participants      TEXT,
  participant_count INTEGER,
  project_no        TEXT,
  -- v6：报销类型快照（TRAVEL/PRIVATE）
  biz_type          TEXT,
  -- v7：汇率日期快照（汇率本身在 rate_int）
  rate_date         TEXT,
  -- BIP 推送（明细粒度 = 一张票 = 一张账单）
  bip_bill_id    TEXT,
  bip_bill_no    TEXT,
  bip_invoice_id TEXT,
  bip_invoice_no TEXT,
  external_ref   TEXT,
  pushed_at      INTEGER,
  UNIQUE (list_id, receipt_id)
);

-- 票内明细行：账单里的明细，对应发票明细主键
CREATE TABLE IF NOT EXISTS receipt_details (
  id                     TEXT PRIMARY KEY,
  receipt_id             TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  line_no                INTEGER NOT NULL,
  name                   TEXT NOT NULL DEFAULT '',
  quantity               REAL,
  unit                   TEXT,
  unit_price_minor       INTEGER,
  amount_minor           INTEGER,
  bip_bill_detail_id     TEXT,
  bip_invoice_detail_id  TEXT,
  created_at             INTEGER NOT NULL,
  UNIQUE (receipt_id, line_no)
);

-- 推送批次：每次推送一个版本（rev1/rev2…）
CREATE TABLE IF NOT EXISTS push_batches (
  id          TEXT PRIMARY KEY,
  list_id     TEXT NOT NULL REFERENCES expense_lists(id) ON DELETE CASCADE,
  rev         INTEGER NOT NULL,
  action      TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('success','failed','voided')),
  report_id   TEXT,
  report_no   TEXT,
  bill_count  INTEGER NOT NULL DEFAULT 0,
  error_msg   TEXT,
  operator    TEXT,
  created_at  INTEGER NOT NULL
);

-- 推送流水：逐票逐行的调用结果
CREATE TABLE IF NOT EXISTS push_logs (
  id          TEXT PRIMARY KEY,
  batch_id    TEXT,
  list_id     TEXT NOT NULL,
  stage       TEXT NOT NULL,
  item_id     TEXT,
  external_ref TEXT,
  bip_id      TEXT,
  bip_no      TEXT,
  status      TEXT NOT NULL CHECK (status IN ('success','failed')),
  error_code  TEXT,
  error_msg   TEXT,
  duration_ms INTEGER,
  created_at  INTEGER NOT NULL
);

-- ===== 质量与风控 =====
CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  ts         INTEGER NOT NULL,
  actor_id   TEXT,
  entity     TEXT NOT NULL CHECK (entity IN ('receipt','list','trip','batch','review')),
  entity_id  TEXT NOT NULL,
  entity_num TEXT,
  action     TEXT NOT NULL,
  field      TEXT,
  before     TEXT,
  after      TEXT,
  source     TEXT,
  extra      TEXT,
  request_id TEXT
);

CREATE TABLE IF NOT EXISTS reviews (
  id               TEXT PRIMARY KEY,
  list_id          TEXT NOT NULL REFERENCES expense_lists(id) ON DELETE CASCADE,
  round            INTEGER NOT NULL,
  reviewer_id      TEXT NOT NULL REFERENCES users(id),
  decision         TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  opinion_snapshot TEXT,
  reject_code      TEXT,
  reject_note      TEXT,
  created_at       INTEGER NOT NULL,
  UNIQUE (list_id, round)
);

CREATE TABLE IF NOT EXISTS review_opinions (
  id         TEXT PRIMARY KEY,
  list_id    TEXT NOT NULL REFERENCES expense_lists(id) ON DELETE CASCADE,
  round      INTEGER NOT NULL,
  receipt_id TEXT REFERENCES receipts(id),
  type       TEXT NOT NULL,
  level      TEXT NOT NULL CHECK (level IN ('block','warn')),
  title      TEXT NOT NULL,
  detail     TEXT,
  evidence   TEXT,
  field_name TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS list_checks (
  id          TEXT PRIMARY KEY,
  list_id     TEXT NOT NULL REFERENCES expense_lists(id) ON DELETE CASCADE,
  result      TEXT NOT NULL,
  block_count INTEGER NOT NULL,
  warn_count  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reject_reasons (
  code   TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  sort   INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

-- ===== 工程表 =====
CREATE TABLE IF NOT EXISTS idempotency (
  key        TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  response   TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

-- ===== 索引 =====
CREATE INDEX IF NOT EXISTS idx_receipts_owner_status ON receipts(owner_id, status);
CREATE INDEX IF NOT EXISTS idx_receipts_trip         ON receipts(trip_id);
CREATE INDEX IF NOT EXISTS idx_receipts_batch        ON receipts(batch_id);
CREATE INDEX IF NOT EXISTS idx_batch_jobs_batch      ON batch_jobs(batch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_receipts_list         ON receipts(list_id);
CREATE INDEX IF NOT EXISTS idx_receipts_dup          ON receipts(bill_date, total_amount, country);
CREATE INDEX IF NOT EXISTS idx_receipts_invoice      ON receipts(invoice_no);
CREATE INDEX IF NOT EXISTS idx_receipts_merchant     ON receipts(merchant);
CREATE INDEX IF NOT EXISTS idx_receipts_retry        ON receipts(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_images_sha            ON receipt_images(sha256);
CREATE INDEX IF NOT EXISTS idx_images_receipt        ON receipt_images(receipt_id, seq);
CREATE INDEX IF NOT EXISTS idx_items_list            ON expense_items(list_id);
CREATE INDEX IF NOT EXISTS idx_items_receipt         ON expense_items(receipt_id);
CREATE INDEX IF NOT EXISTS idx_audit_entity          ON audit_log(entity, entity_id, ts);
CREATE INDEX IF NOT EXISTS idx_opinions_list         ON review_opinions(list_id, round);
CREATE INDEX IF NOT EXISTS idx_rates_lookup          ON rates(currency, effective_date DESC);
CREATE INDEX IF NOT EXISTS idx_ocr_receipt           ON ocr_runs(receipt_id, created_at);
CREATE INDEX IF NOT EXISTS idx_receipt_details       ON receipt_details(receipt_id);
CREATE INDEX IF NOT EXISTS idx_items_external_ref    ON expense_items(external_ref);
CREATE INDEX IF NOT EXISTS idx_push_logs_list        ON push_logs(list_id, created_at);
CREATE INDEX IF NOT EXISTS idx_push_batches_list     ON push_batches(list_id, rev);
`

// 币种主数据：含小数位与展示符号。新增国家时在这里补一行即可
export const CURRENCY_SEED = [
  ['CNY', 2, '¥', '人民币'],
  ['MULTI', 2, '¤', '多币种'],
  ['USD', 2, '$', '美元'],
  ['EUR', 2, '€', '欧元'],
  ['JPY', 0, '¥', '日元'],
  ['GBP', 2, '£', '英镑'],
  ['PHP', 2, '₱', '菲律宾比索'],
  ['TRY', 2, '₺', '土耳其里拉'],
  ['IDR', 0, 'Rp', '印尼盾'],
  ['THB', 2, '฿', '泰铢'],
  ['VND', 0, '₫', '越南盾'],
  ['KRW', 0, '₩', '韩元'],
  ['SGD', 2, 'S$', '新加坡元'],
  ['MYR', 2, 'RM', '马来西亚林吉特'],
  ['AED', 2, 'د.إ', '阿联酋迪拉姆'],
  ['SAR', 2, '﷼', '沙特里亚尔'],
  ['RUB', 2, '₽', '俄罗斯卢布'],
  ['INR', 2, '₹', '印度卢比'],
  ['AUD', 2, 'A$', '澳元'],
  ['CAD', 2, 'C$', '加元'],
  ['CHF', 2, 'CHF', '瑞士法郎'],
  ['HKD', 2, 'HK$', '港币'],
  ['TWD', 2, 'NT$', '新台币'],
  ['MXN', 2, '$', '墨西哥比索'],
  ['BRL', 2, 'R$', '巴西雷亚尔'],
  ['ZAR', 2, 'R', '南非兰特'],
]

// 驳回原因：财务可在配置层调整，入库后审核统计才有意义
export const REJECT_REASON_SEED = [
  ['amount_error', '金额有误', 10],
  ['duplicate', '重复票据', 20],
  ['missing_attachment', '缺附件', 30],
  ['wrong_type', '消费类型错误', 40],
  ['rate_abnormal', '汇率异常', 50],
  ['other', '其他', 90],
]

// 建表 + 写入主数据（幂等，可重复执行）
export function createSchema(db) {
  db.exec(SCHEMA_SQL)

  const insCurrency = db.prepare('INSERT OR IGNORE INTO currencies (code, exponent, symbol, name) VALUES (?, ?, ?, ?)')
  for (const row of CURRENCY_SEED) insCurrency.run(...row)

  const insReason = db.prepare('INSERT OR IGNORE INTO reject_reasons (code, name, sort) VALUES (?, ?, ?)')
  for (const row of REJECT_REASON_SEED) insReason.run(...row)
}
