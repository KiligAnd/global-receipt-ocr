// 重复票据比对（第一道：确认时查本地库）
// 分四层，力度从硬到软：
//   L1 文件哈希完全一致 → 阻断，不给强制保存出口
//   L2 视觉指纹相似     → 阻断，阈值可配
//   L3 票号 / 四元组     → 阻断，可填说明强制保存
//   L4 弱要素（商户+日期+金额）→ 警告，确认后可存
// 比对范围为本人的票据；财务角色可传 ownerId = null 做全局比对

// 汉明距离：两个 64bit 十六进制指纹不同的位数
export function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 64
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    let xor = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (xor) {
      diff += xor & 1
      xor >>= 1
    }
  }
  return diff
}

// 相似度：0~1
export function similarity(a, b) {
  return 1 - hammingHex(a, b) / 64
}

// 批量取指纹：一次查询覆盖全部候选，避免逐条查库
function fingerprintsMap(db, ids) {
  const map = new Map()
  if (!ids.length) return map
  const rows = db.prepare(`
    SELECT receipt_id, sha256, phash FROM receipt_images
    WHERE receipt_id IN (${ids.map(() => '?').join(',')})
  `).all(...ids)
  for (const r of rows) {
    if (!map.has(r.receipt_id)) map.set(r.receipt_id, { sha256: [], phash: [] })
    const item = map.get(r.receipt_id)
    if (r.sha256) item.sha256.push(r.sha256)
    if (r.phash) item.phash.push(r.phash)
  }
  return map
}

// 候选集：排除自身与同一原图拆分出来的兄弟票据
function candidatesOf(db, { ownerId, excludeIds }) {
  const args = []
  let sql = `
    SELECT r.id, r.num, r.status, r.bill_date, r.total_amount, r.country, r.invoice_no, r.merchant
    FROM receipts r
    WHERE r.deleted_at IS NULL
  `
  if (ownerId) {
    sql += ' AND r.owner_id = ?'
    args.push(ownerId)
  }
  if (excludeIds.length) {
    sql += ` AND r.id NOT IN (${excludeIds.map(() => '?').join(',')})`
    args.push(...excludeIds)
  }
  return db.prepare(sql).all(...args)
}

// 相似图候选按金额与日期收窄，避免全表两两比对
function narrowCandidates(db, candidates, base) {
  const amount = Number(base.total_amount)
  if (!Number.isFinite(amount)) return candidates
  // 金额 ±1% 或同一天，任一命中即进入指纹比对
  return candidates.filter((c) => {
    const sameDay = base.bill_date && c.bill_date === base.bill_date
    const nearAmount = c.total_amount != null && Math.abs(c.total_amount - amount) <= Math.max(1, amount * 0.01)
    return sameDay || nearAmount
  })
}

/**
 * 比对主入口
 * @returns {{ level: 'block'|'warn'|null, layer: string|null, hits: Array }}
 */
export function findDuplicates(db, { receipt, ownerId, phashThreshold = 0.9 }) {
  if (!receipt) return { level: null, layer: null, hits: [] }

  // 同一张图拆分出来的票据互为兄弟，不算重复
  const siblingIds = db.prepare('SELECT id FROM receipts WHERE parent_receipt_id = ? OR id = ?')
    .all(receipt.parent_receipt_id || receipt.id, receipt.parent_receipt_id || receipt.id)
    .map((r) => r.id)
  const excludeIds = [...new Set([receipt.id, ...siblingIds])]

  const candidates = candidatesOf(db, { ownerId, excludeIds })
  const prints = fingerprintsMap(db, [receipt.id, ...candidates.map((c) => c.id)])
  const target = prints.get(receipt.id) || { sha256: [], phash: [] }

  // L1 文件哈希
  if (target.sha256.length) {
    for (const c of candidates) {
      const other = prints.get(c.id)?.sha256 || []
      if (other.some((h) => target.sha256.includes(h))) {
        return { level: 'block', layer: 'L1', hits: [{ ...c, reason: 'same_file' }] }
      }
    }
  }

  // L2 视觉指纹
  if (target.phash.length && candidates.length) {
    const narrowed = narrowCandidates(db, candidates, receipt)
    for (const c of narrowed) {
      const other = prints.get(c.id)?.phash || []
      for (const a of target.phash) {
        for (const b of other) {
          const sim = similarity(a, b)
          if (sim >= phashThreshold) {
            return { level: 'block', layer: 'L2', hits: [{ ...c, reason: 'similar_image', similarity: Number(sim.toFixed(3)) }] }
          }
        }
      }
    }
  }

  // L3 票号：号码相同即视为同一张票（票号唯一）
  if (receipt.invoice_no) {
    const same = candidates.filter((c) => c.invoice_no && c.invoice_no === receipt.invoice_no)
    if (same.length) return { level: 'block', layer: 'L3', hits: same.map((c) => ({ ...c, reason: 'same_invoice_no' })) }
  }

  // L3 四元组：日期 + 金额 + 国家（无票号时退化为三项）
  // 这类命中允许填说明强制保存，处置在路由层决定
  if (receipt.bill_date && receipt.total_amount != null) {
    const same = candidates.filter((c) =>
      c.bill_date === receipt.bill_date &&
      c.total_amount === receipt.total_amount &&
      c.country === receipt.country
    )
    if (same.length) {
      return { level: 'block', layer: 'L3', hits: same.map((c) => ({ ...c, reason: 'same_date_amount_country' })) }
    }
  }

  // L4 弱要素：商户 + 日期 + 金额相同但票号不同
  // 同商户同日同额的多笔消费是合法的，所以只警告不阻断
  if (receipt.merchant && receipt.bill_date && receipt.total_amount != null) {
    const same = candidates.filter((c) =>
      c.merchant === receipt.merchant &&
      c.bill_date === receipt.bill_date &&
      c.total_amount === receipt.total_amount
    )
    if (same.length) {
      return { level: 'warn', layer: 'L4', hits: same.map((c) => ({ ...c, reason: 'same_merchant_date_amount' })) }
    }
  }

  return { level: null, layer: null, hits: [] }
}

// 把比对结论写回票据，并留痕
export function applyDupResult(db, receiptId, result, note) {
  if (!result.level) {
    db.prepare('UPDATE receipts SET dup_level = NULL, dup_ref_num = NULL, dup_note = NULL WHERE id = ?').run(receiptId)
    return
  }
  const ref = result.hits[0]?.num || null
  db.prepare('UPDATE receipts SET dup_level = ?, dup_ref_num = ?, dup_note = ? WHERE id = ?')
    .run(result.level, ref, note || result.hits[0]?.reason || null, receiptId)
}
