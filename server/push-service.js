// BIP 推送与收回
// 口径：一次推送 = n 张账单 + 1 张报销单，只有全部成功才算成功，没有部分成功
// 失败时尽量补偿删除已建单据；删不掉就留给下次重试，重试前按外部来源号先查后动

import { randomUUID } from 'node:crypto'
import { db } from './db.js'
import { uploadInvoice, createBill, createReport, deleteReport, deleteBill } from './bip-client.js'
import { writeAudit } from './audit.js'
import { fromMinor, fromRateInt } from './money.js'

// 单进程内的清单级锁，防止重复点击与并发推送
const locks = new Set()

function lockList(listId) {
  if (locks.has(listId)) {
    const err = new Error('该清单正在推送或收回，请稍后再试')
    err.status = 409
    throw err
  }
  locks.add(listId)
}

function unlockList(listId) {
  locks.delete(listId)
}

function getList(listId) {
  const row = db.prepare('SELECT * FROM expense_lists WHERE id = ? AND deleted_at IS NULL').get(listId)
  if (!row) {
    const err = new Error('清单不存在')
    err.status = 404
    throw err
  }
  return row
}

function itemsOf(listId) {
  return db.prepare(`
    SELECT i.*, r.num AS receipt_num, r.merchant, r.bill_date, r.currency AS receipt_currency,
           r.invoice_no AS printed_invoice_no, l.num AS list_num
    FROM expense_items i
    JOIN receipts r ON r.id = i.receipt_id
    JOIN expense_lists l ON l.id = i.list_id
    WHERE i.list_id = ? ORDER BY i.seq
  `).all(listId)
}

function detailsOf(receiptId) {
  return db.prepare('SELECT * FROM receipt_details WHERE receipt_id = ? ORDER BY line_no').all(receiptId)
}

function writeLog(entry) {
  db.prepare(`
    INSERT INTO push_logs (id, batch_id, list_id, stage, item_id, external_ref, bip_id, bip_no,
      status, error_code, error_msg, duration_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(), entry.batchId || null, entry.listId, entry.stage,
    entry.itemId || null, entry.externalRef || null,
    entry.bipId || null, entry.bipNo || null,
    entry.status, entry.errorCode || null, entry.errorMsg || null,
    entry.durationMs == null ? null : Math.round(entry.durationMs), Date.now(),
  )
}

function createBatch(listId, rev, action, operator) {
  const id = randomUUID()
  db.prepare(`
    INSERT INTO push_batches (id, list_id, rev, action, status, bill_count, operator, created_at)
    VALUES (?, ?, ?, ?, 'failed', 0, ?, ?)
  `).run(id, listId, rev, action, operator || null, Date.now())
  return id
}

function nextRev(listId) {
  return (db.prepare('SELECT MAX(rev) AS r FROM push_batches WHERE list_id = ?').get(listId).r || 0) + 1
}

function itemExternalRef(listNum, receiptNum) {
  return `${listNum}-${receiptNum}`
}

/**
 * 推送清单到 BIP
 * 前置：审核通过、未推送或上次失败
 */
export async function pushListToBip(listId, actor) {
  const list = getList(listId)
  if (list.status !== 'approved') {
    const err = new Error('仅审核通过的清单可推送 BIP')
    err.status = 409
    throw err
  }
  if (!['not_pushed', 'failed'].includes(list.push_status)) {
    const err = new Error(`当前推送状态为 ${list.push_status}，不可重复推送`)
    err.status = 409
    throw err
  }

  lockList(listId)
  const rev = nextRev(listId)
  const batchId = createBatch(listId, rev, 'push', actor?.id)
  const createdBills = []
  let reportId = null

  try {
    db.prepare("UPDATE expense_lists SET push_status = 'pushing', push_attempt = push_attempt + 1, updated_at = ? WHERE id = ?")
      .run(Date.now(), listId)

    const items = itemsOf(listId)
    if (!items.length) throw new Error('清单没有明细，无法推送')

    for (const item of items) {
      const started = Date.now()
      const externalRef = item.external_ref || itemExternalRef(item.list_num, item.receipt_num)
      let bill = null

      // 重试时先复用已建好的账单
      if (item.bip_bill_id) {
        bill = { id: item.bip_bill_id, no: item.bip_bill_no, detailIds: [] }
        writeLog({ batchId, listId, stage: 'bill', itemId: item.id, externalRef, bipId: bill.id, bipNo: bill.no, status: 'success', durationMs: 0 })
      } else {
        // 1. 先上传发票
        const invoice = await uploadInvoice({
          listNo: item.list_num,
          receiptNo: item.receipt_num,
          invoiceNo: item.printed_invoice_no,
          amount: item.total_amount,
          currency: item.currency,
        })
        writeLog({ batchId, listId, stage: 'invoice', itemId: item.id, externalRef, bipId: invoice.id, bipNo: invoice.no, status: 'success', durationMs: Date.now() - started })

        // 2. 建账单（含票内明细行）
        const details = detailsOf(item.receipt_id).map((d) => ({
          name: d.name,
          quantity: d.quantity,
          unit: d.unit,
          unitPrice: fromMinor(d.unit_price_minor, item.currency),
          amount: fromMinor(d.amount_minor, item.currency),
        }))
        bill = await createBill({
          listNo: item.list_num,
          receiptNo: item.receipt_num,
          externalRef,
          invoiceId: invoice.id,
          invoiceNo: invoice.no,
          amount: fromMinor(item.total_amount, item.currency),
          currency: item.currency,
          merchant: item.merchant,
          billDate: item.bill_date,
          details,
        })
        createdBills.push(bill)

        db.transaction(() => {
          db.prepare(`
            UPDATE expense_items SET bip_bill_id = ?, bip_bill_no = ?, bip_invoice_id = ?, bip_invoice_no = ?,
              external_ref = ?, pushed_at = ? WHERE id = ?
          `).run(bill.id, bill.no, invoice.id, invoice.no, externalRef, Date.now(), item.id)

          // 账单明细主键按行回写
          const lines = detailsOf(item.receipt_id)
          lines.forEach((line, index) => {
            db.prepare('UPDATE receipt_details SET bip_bill_detail_id = ?, bip_invoice_detail_id = ? WHERE id = ?')
              .run(bill.detailIds?.[index] || null, null, line.id)
          })
        })()
        writeLog({ batchId, listId, stage: 'bill', itemId: item.id, externalRef, bipId: bill.id, bipNo: bill.no, status: 'success', durationMs: Date.now() - started })
      }
    }

    // 3. 建报销单（表体每行对应一张账单）
    const bills = items.map((item) => {
      const row = db.prepare('SELECT bip_bill_id, bip_bill_no FROM expense_items WHERE id = ?').get(item.id)
      return { id: row.bip_bill_id, no: row.bip_bill_no }
    })

    // 多币种差旅清单：报销单按人民币口径，账单仍用各自票据币种
    const isMultiCurrency = list.currency === 'MULTI'
    const report = await createReport({
      listNo: list.num,
      externalRef: list.num,
      // 报销类型：TRAVEL=差旅费用报销单，PRIVATE=报账单-对私
      bizType: list.biz_type || 'TRAVEL',
      amount: fromMinor(list.total_rmb, 'CNY'),
      rate: isMultiCurrency ? 1 : fromRateInt(list.rate_int),
      currency: isMultiCurrency ? 'CNY' : list.currency,
      bills,
    })
    reportId = report.id

    db.prepare(`
      UPDATE expense_lists SET bip_report_id = ?, bip_report_no = ?, bip_state = 'saved',
        push_status = 'pushed', pushed_at = ?, updated_at = ? WHERE id = ?
    `).run(report.id, report.no, Date.now(), Date.now(), listId)

    db.prepare(`
      UPDATE receipts SET status = 'used', used_at = ?, updated_at = ?
      WHERE id IN (SELECT receipt_id FROM expense_items WHERE list_id = ?)
    `).run(Date.now(), Date.now(), listId)

    db.prepare("UPDATE push_batches SET status = 'success', report_id = ?, report_no = ?, bill_count = ? WHERE id = ?")
      .run(report.id, report.no, bills.length, batchId)

    writeLog({ batchId, listId, stage: 'report', externalRef: list.num, bipId: report.id, bipNo: report.no, status: 'success' })

    writeAudit(db, {
      actorId: actor?.id, entity: 'list', entityId: listId, entityNum: list.num,
      action: 'push_bip', after: `${report.no} / ${bills.length} 张账单`, source: 'system',
      extra: { batchId, rev },
    })

    return { reportNo: report.no, reportId: report.id, billCount: bills.length, batchId }
  } catch (e) {
    // 补偿：把本轮已建的报销单与账单删掉，删不掉就留给重试清理
    if (reportId) {
      await deleteReport(reportId).catch(() => {})
    }
    for (const bill of createdBills) {
      await deleteBill(bill.id).catch(() => {})
    }

    db.prepare("UPDATE expense_lists SET push_status = 'failed', updated_at = ? WHERE id = ?").run(Date.now(), listId)
    db.prepare("UPDATE push_batches SET status = 'failed', error_msg = ? WHERE id = ?")
      .run(String(e.message || e), batchId)
    writeLog({ batchId, listId, stage: 'push', status: 'failed', errorCode: e.code, errorMsg: e.message })

    const err = new Error(e.message || '推送失败')
    err.status = e.status || 502
    throw err
  } finally {
    unlockList(listId)
  }
}

/**
 * 收回：删除 BIP 侧报销单与账单，全部成功后才回滚本地
 * 任一单据删除失败则整体失败，本地保持已推送
 */
export async function withdrawListFromBip(listId, actor) {
  const list = getList(listId)
  if (list.push_status !== 'pushed') {
    const err = new Error('仅已推送的清单可收回')
    err.status = 409
    throw err
  }

  lockList(listId)
  const batchId = createBatch(listId, nextRev(listId), 'withdraw', actor?.id)

  try {
    const items = itemsOf(listId)

    // 先删报销单，再删账单（表体引用账单，顺序不能反）
    await deleteReport(list.bip_report_id)
    writeLog({ batchId, listId, stage: 'delete_report', externalRef: list.num, bipId: list.bip_report_id, bipNo: list.bip_report_no, status: 'success' })

    for (const item of items) {
      if (!item.bip_bill_id) continue
      await deleteBill(item.bip_bill_id)
      writeLog({ batchId, listId, stage: 'delete_bill', itemId: item.id, externalRef: item.external_ref, bipId: item.bip_bill_id, bipNo: item.bip_bill_no, status: 'success' })
    }

    // 全部删除成功才回滚本地
    db.transaction(() => {
      db.prepare(`
        UPDATE expense_lists SET bip_report_id = NULL, bip_report_no = NULL, bip_state = NULL,
          push_status = 'not_pushed', pushed_at = NULL, updated_at = ? WHERE id = ?
      `).run(Date.now(), listId)

      db.prepare(`
        UPDATE expense_items SET bip_bill_id = NULL, bip_bill_no = NULL,
          bip_invoice_id = NULL, bip_invoice_no = NULL, pushed_at = NULL WHERE list_id = ?
      `).run(listId)

      db.prepare(`
        UPDATE receipt_details SET bip_bill_detail_id = NULL, bip_invoice_detail_id = NULL
        WHERE receipt_id IN (SELECT receipt_id FROM expense_items WHERE list_id = ?)
      `).run(listId)

      db.prepare(`
        UPDATE receipts SET status = 'confirmed', used_at = NULL, updated_at = ?
        WHERE id IN (SELECT receipt_id FROM expense_items WHERE list_id = ?)
      `).run(Date.now(), listId)

      db.prepare("UPDATE push_batches SET status = 'voided' WHERE list_id = ? AND status = 'success'").run(listId)
      db.prepare("UPDATE push_batches SET status = 'success' WHERE id = ?").run(batchId)

      writeAudit(db, {
        actorId: actor?.id, entity: 'list', entityId: listId, entityNum: list.num,
        action: 'withdraw_bip', after: '已收回', source: 'manual_input',
      })
    })()

    return { withdrawn: true, billCount: items.filter((i) => i.bip_bill_id).length }
  } catch (e) {
    db.prepare("UPDATE push_batches SET status = 'failed', error_msg = ? WHERE id = ?")
      .run(String(e.message || e), batchId)
    writeLog({ batchId, listId, stage: 'withdraw', status: 'failed', errorCode: e.code, errorMsg: e.message })

    const err = new Error(e.message || '收回失败')
    err.status = e.status || 502
    throw err
  } finally {
    unlockList(listId)
  }
}
