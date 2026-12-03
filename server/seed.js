// 演示种子数据：首次启动空库自动写入，保证打开即有完整数据与故事
// confidence统一0-100（confidence_level三档映射）；R1为完整增强示例（含明细/分档/警告）
const now = Date.now()
const day = 86400000

const RECEIPTS = [
  { id: 'R1', num: 'RC-20260815-001', country: 'JP', type: 'lodging', date: '2026-08-15', desc: '东京新宿华盛顿酒店 住宿费', unitPrice: 15000, total: 15000, status: 'confirmed', usedIn: null, confidence: 90, createdAt: now - 20 * day,
    merchantName: '東京新宿ワシントンホテル',
    confidenceLevel: 'high', reviewStatus: 'PASS', warnings: '[]' },
  { id: 'R2', num: 'RC-20260815-002', country: 'JP', type: 'transport', date: '2026-08-15', desc: '东京站-新干线（东京→京都）', unitPrice: 13800, total: 13800, status: 'confirmed', usedIn: null, confidence: 94, createdAt: now - 20 * day },
  { id: 'R3', num: 'RC-20260816-001', country: 'JP', type: 'meal', date: '2026-08-16', desc: '涩谷寿司三味 晚餐', unitPrice: 4200, total: 4200, status: 'confirmed', usedIn: null, confidence: 92, createdAt: now - 19 * day },
  { id: 'R4', num: 'RC-20260816-002', country: 'JP', type: 'meal', date: '2026-08-16', desc: '7-Eleven便利店 早餐', unitPrice: 850, total: 850, status: 'pending', usedIn: null, confidence: 78, createdAt: now - 19 * day },
  { id: 'R5', num: 'RC-20260810-001', country: 'DE', type: 'lodging', date: '2026-08-10', desc: '法兰克福万豪酒店 住宿费', unitPrice: 120, total: 120, status: 'used', usedIn: 'EL-20260820-001', confidence: 95, createdAt: now - 26 * day },
  { id: 'R6', num: 'RC-20260810-002', country: 'DE', type: 'transport', date: '2026-08-10', desc: '法兰克福机场出租车', unitPrice: 35, total: 35, status: 'confirmed', usedIn: null, confidence: 91, createdAt: now - 26 * day },
  { id: 'R7', num: 'RC-20260811-001', country: 'DE', type: 'meal', date: '2026-08-11', desc: '慕尼黑HB啤酒屋 餐饮', unitPrice: 48, total: 48, status: 'confirmed', usedIn: null, confidence: 89, createdAt: now - 25 * day },
  { id: 'R8', num: 'RC-20260811-002', country: 'DE', type: 'transport', date: '2026-08-11', desc: 'DB铁路 法兰克福→慕尼黑', unitPrice: 89, total: 89, status: 'confirmed', usedIn: null, confidence: 93, createdAt: now - 25 * day },
  { id: 'R9', num: 'RC-20260720-001', country: 'US', type: 'lodging', date: '2026-07-20', desc: '纽约曼哈顿希尔顿酒店', unitPrice: 320, total: 320, status: 'used', usedIn: 'EL-20260801-001', confidence: 95, createdAt: now - 45 * day },
  { id: 'R10', num: 'RC-20260720-002', country: 'US', type: 'meal', date: '2026-07-20', desc: 'Shake Shack 午餐', unitPrice: 18, total: 18, status: 'confirmed', usedIn: null, confidence: 90, createdAt: now - 45 * day },
]

// R1（日本住宿）明细行：明细独立成表后由receipt_items承载
const R1_ITEMS = [
  { receiptId: 'R1', name: '标准双床房 1晚', quantity: 1, unit: '晚', unitPrice: 15000, amount: 15000 },
]

const LISTS = [
  {
    id: 'L1', num: 'EL-20260825-001', title: '2026年8月日本出差报销', country: 'JP', status: 'draft',
    createdAt: now - 12 * day, printedAt: null, rate: 0.048,
    receiptIds: ['R1', 'R2', 'R3'],
  },
  {
    id: 'L2', num: 'EL-20260820-001', title: '2026年8月德国出差报销', country: 'DE', status: 'printed',
    createdAt: now - 15 * day, printedAt: now - 14 * day, rate: 7.85,
    receiptIds: ['R5', 'R6', 'R7', 'R8'], remarks: { R6: '机场到酒店' },
  },
  {
    id: 'L3', num: 'EL-20260801-001', title: '2026年7月美国出差报销', country: 'US', status: 'printed',
    createdAt: now - 40 * day, printedAt: now - 39 * day, rate: 7.25,
    receiptIds: ['R9'],
  },
]

function insertSeed(db) {
  const insReceipt = db.prepare(`
    INSERT INTO receipts (id, num, country, expense_type, date, description, unit_price, total_price, status, used_in, image_url, ocr_confidence,
      merchant_name, confidence_level, review_status, warnings, created_at)
    VALUES (@id, @num, @country, @type, @date, @desc, @unitPrice, @total, @status, @usedIn, NULL, @confidence,
      @merchantName, @confidenceLevel, @reviewStatus, @warnings, @createdAt)
  `)
  // 明细行独立成表：R1的房费行写入receipt_items（当前值=OCR原值）
  const insReceiptItem = db.prepare(`
    INSERT INTO receipt_items (id, receipt_id, line_no, name, quantity, unit, unit_price, amount,
      ocr_name, ocr_quantity, ocr_unit, ocr_unit_price, ocr_amount, confidence, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const insList = db.prepare(`
    INSERT INTO expense_lists (id, num, title, country, status, created_at, printed_at)
    VALUES (@id, @num, @title, @country, @status, @createdAt, @printedAt)
  `)
  const insItem = db.prepare(`
    INSERT INTO expense_items (id, list_id, receipt_id, date, description, unit_price, total_price, receipt_num, exchange_rate, rmb_amount, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  db.transaction(() => {
    for (const r of RECEIPTS) {
      insReceipt.run({
        ...r,
        // 扩展字段缺省补null（better-sqlite3不接受undefined绑定）
        merchantName: r.merchantName ?? null,
        confidenceLevel: r.confidenceLevel ?? null, reviewStatus: r.reviewStatus ?? null,
        warnings: r.warnings ?? null,
      })
    }
    if (R1_ITEMS.length) {
      R1_ITEMS.forEach((it, i) => {
        insReceiptItem.run(`${it.receiptId}-L${i + 1}`, it.receiptId, i + 1,
          it.name, it.quantity, it.unit, it.unitPrice, it.amount,
          it.name, it.quantity, it.unit, it.unitPrice, it.amount, 95, Date.now())
      })
    }
    for (const l of LISTS) {
      insList.run(l)
      l.receiptIds.forEach((rid, i) => {
        const r = RECEIPTS.find((x) => x.id === rid)
        const rmb = Math.round(r.total * l.rate * 100) / 100
        insItem.run(`${l.id}-I${i + 1}`, l.id, r.id, r.date, r.desc, r.unitPrice, r.total, r.num, l.rate, rmb, l.remarks?.[rid] || '')
      })
    }
  })()
}

export function seedIfEmpty(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM receipts').get().c
  if (count === 0) {
    insertSeed(db)
    console.log('[db] 空库已写入演示种子数据')
  }
}

// 演示重置：清空并重新播种
export function resetDemo(db) {
  db.transaction(() => {
    // 按外键依赖顺序清理：留痕/明细行 → 清单明细 → 清单 → 票据
    db.prepare('DELETE FROM receipt_changes').run()
    db.prepare('DELETE FROM receipt_items').run()
    db.prepare('DELETE FROM expense_items').run()
    db.prepare('DELETE FROM expense_lists').run()
    db.prepare('DELETE FROM receipts').run()
  })()
  insertSeed(db)
}
