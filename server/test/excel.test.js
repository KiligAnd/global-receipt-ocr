import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'

import { buildListWorkbook, exportListBuffer } from '../excel.js'

// ===== 测试夹具：对齐 lists.js toExcelPayload 契约 =====
const FIXED_NOW = new Date('2026-10-13T08:00:00+08:00').getTime() // → 打印日期 2026-10-13

function mkLine(over = {}) {
  return {
    num: 'RC-20260918-001',
    invoiceNo: '65330038514260109',
    date: '2026-09-18',
    name: '防锈漆',
    quantity: 3,
    unit: '个',
    unitPrice: 720,
    amount: 2160,
    rate: 0.1695,
    rmb: 366.12,
    remark: '',
    ...over,
  }
}

function mkReceipt(over = {}) {
  return {
    num: 'RC-20260918-001',
    date: '2026-09-18',
    typeLabel: '材料费',
    total: 2706, // 防锈漆2160 + 毛刷546
    rate: 0.1695,
    rmb: 458.67,
    remark: '',
    ...over,
  }
}

function mkList(over = {}) {
  return {
    num: 'EL-20261013-001',
    title: '土耳其1月差旅报销',
    userName: '陈超',
    country: '土耳其',
    currency: 'TRY',
    status: 'printed',
    printedAt: null,
    lines: [mkLine(), mkLine({ name: '毛刷', quantity: 7, unitPrice: 78, amount: 546, rmb: 92.55 })],
    receipts: [mkReceipt()],
    ...over,
  }
}

// 明细Sheet行布局：1标题 2信息一 3信息二 4表头 5..明细行 下一行合计
const R_TITLE = 1
const R_INFO1 = 2
const R_INFO2 = 3
const R_HEADER = 4
const R_FIRST_LINE = 5

test('明细Sheet：抬头信息完整（编号/用户名/国家/币种/打印日期）', () => {
  const ws = buildListWorkbook(mkList(), { now: FIXED_NOW }).getWorksheet('费用明细')
  assert.equal(ws.getCell(R_TITLE, 1).value, '费用报销清单')
  assert.equal(ws.getCell(R_INFO1, 2).value, 'EL-20261013-001')
  assert.equal(ws.getCell(R_INFO1, 4).value, '陈超')
  assert.equal(ws.getCell(R_INFO1, 6).value, '土耳其')
  assert.equal(ws.getCell(R_INFO2, 4).value, 'TRY')
  assert.equal(ws.getCell(R_INFO2, 6).value, '2026-10-13')
})

test('草稿清单：两个Sheet标题均带（草稿）标注', () => {
  const wb = buildListWorkbook(mkList({ status: 'draft' }), { now: FIXED_NOW })
  assert.equal(wb.getWorksheet('费用明细').getCell(R_TITLE, 1).value, '费用报销清单（草稿）')
  assert.equal(wb.getWorksheet('汇总').getCell(R_TITLE, 1).value, '费用报销清单（草稿）')
})

test('打印日期：已打印清单固定用首次打印时间', () => {
  const printedAt = new Date('2026-09-01T10:00:00+08:00').getTime()
  const ws = buildListWorkbook(mkList({ printedAt }), { now: FIXED_NOW }).getWorksheet('费用明细')
  assert.equal(ws.getCell(R_INFO2, 6).value, '2026-09-01')
})

test('明细行：每张发票的物品行全部列出，12列齐全且序号连续', () => {
  const lines = [
    mkLine(), // 发票1 物品1
    mkLine({ name: '毛刷', quantity: 7, unitPrice: 78, amount: 546, rmb: 92.55 }), // 发票1 物品2
    mkLine({ num: 'RC-20260918-002', invoiceNo: null, name: '出租车费', quantity: null, unit: '', unitPrice: null, amount: 900, rmb: 152.55 }), // 发票2 回退行（无票号留空）
  ]
  const ws = buildListWorkbook(mkList({ lines }), { now: FIXED_NOW }).getWorksheet('费用明细')

  const header = ['序号', '发票编号', '票据号', '日期', '名称', '数量', '单位', '单价', '金额', '汇率', '人民币金额', '备注']
  for (let c = 1; c <= header.length; c++) {
    assert.equal(ws.getCell(R_HEADER, c).value, header[c - 1])
  }
  // 同发票两物品共享序号、发票编号与票据号（序号数票不数行）
  assert.equal(ws.getCell(R_FIRST_LINE, 1).value, 1)
  assert.equal(ws.getCell(R_FIRST_LINE, 2).value, '65330038514260109')
  assert.equal(ws.getCell(R_FIRST_LINE, 3).value, 'RC-20260918-001')
  assert.equal(ws.getCell(R_FIRST_LINE + 1, 3).value, 'RC-20260918-001')
  assert.equal(ws.getCell(R_FIRST_LINE + 1, 1).value, 1)
  // 发票2：无invoice_no留空，票据号正常，序号按发票递增
  assert.equal(ws.getCell(R_FIRST_LINE + 2, 2).value, '')
  assert.equal(ws.getCell(R_FIRST_LINE + 2, 3).value, 'RC-20260918-002')
  assert.equal(ws.getCell(R_FIRST_LINE + 2, 1).value, 2)
  // 物品行字段
  assert.equal(ws.getCell(R_FIRST_LINE, 5).value, '防锈漆')
  assert.equal(ws.getCell(R_FIRST_LINE, 6).value, 3)
  assert.equal(ws.getCell(R_FIRST_LINE, 7).value, '个')
  assert.equal(ws.getCell(R_FIRST_LINE, 8).value, 720)
  assert.equal(ws.getCell(R_FIRST_LINE, 9).value, 2160)
  assert.equal(ws.getCell(R_FIRST_LINE, 11).value, 366.12)
})

test('同一发票多行：编号三列与日期列纵向合并，一张发票一个视觉块', () => {
  const lines = [
    mkLine(),
    mkLine({ name: '毛刷', quantity: 7, unitPrice: 78, amount: 546, rmb: 92.55 }),
    mkLine({ num: 'RC-20260918-002', name: '剪刀', quantity: 1, unit: '把', unitPrice: 540, amount: 540, rmb: 91.53 }),
  ]
  const ws = buildListWorkbook(mkList({ lines }), { now: FIXED_NOW }).getWorksheet('费用明细')
  const merges = ws.model.merges.map(String)
  assert.ok(merges.includes('A5:A6'), '序号列纵向合并 A5:A6，实际: ' + merges.join(','))
  assert.ok(merges.includes('B5:B6'), '发票编号列纵向合并 B5:B6，实际: ' + merges.join(','))
  assert.ok(merges.includes('C5:C6'), '票据号列纵向合并 C5:C6')
  assert.ok(merges.includes('D5:D6'), '日期列纵向合并 D5:D6')
  // 合并区块主单元格值保留
  assert.equal(ws.getCell(5, 1).value, 1)
  assert.equal(ws.getCell(5, 2).value, '65330038514260109')
  assert.equal(ws.getCell(5, 3).value, 'RC-20260918-001')
  // 第三行独立发票（单行）不参与合并
  assert.equal(ws.getCell(7, 1).value, 2)
  assert.equal(ws.getCell(7, 3).value, 'RC-20260918-002')
  assert.ok(!merges.some((m) => m.includes('A7') || m.includes('B7') || m.includes('C7') || m.includes('D7')), '单行发票不合并')
})

test('明细合计：Σ物品行金额，浮点误差收敛到2位', () => {
  const lines = [
    mkLine({ amount: 1100.1, rmb: 1250.1 }),
    mkLine({ amount: 2200.22, rmb: 825.05 }),
    mkLine({ amount: 0.33, rmb: 412.55 }),
  ]
  const ws = buildListWorkbook(mkList({ lines }), { now: FIXED_NOW }).getWorksheet('费用明细')
  const sumRow = R_FIRST_LINE + lines.length
  assert.equal(ws.getCell(sumRow, 1).value, '合计')
  assert.equal(ws.getCell(sumRow, 9).value, 3300.65)
  assert.equal(ws.getCell(sumRow, 11).value, 2487.7)
})

test('空值容错：amount为null的明细行留空且不进合计', () => {
  const lines = [mkLine({ amount: null, rmb: null }), mkLine({ amount: 100, rmb: 16.95 })]
  const ws = buildListWorkbook(mkList({ lines }), { now: FIXED_NOW }).getWorksheet('费用明细')
  assert.equal(ws.getCell(R_FIRST_LINE, 9).value, null)
  assert.equal(ws.getCell(R_FIRST_LINE, 11).value, null)
  const sumRow = R_FIRST_LINE + 2
  assert.equal(ws.getCell(sumRow, 9).value, 100)
  assert.equal(ws.getCell(sumRow, 11).value, 16.95)
})

test('签名区：合计后含报账人/部门领导/日期', () => {
  const ws = buildListWorkbook(mkList(), { now: FIXED_NOW }).getWorksheet('费用明细')
  const sumRow = R_FIRST_LINE + 2
  assert.equal(ws.getCell(sumRow + 2, 2).value, '报 账 人：')
  assert.equal(ws.getCell(sumRow + 3, 2).value, '部门领导：')
  assert.equal(ws.getCell(sumRow + 4, 2).value.startsWith('日'), true)
})

test('汇总Sheet：按费用类型聚合，同汇率显示、合计正确', () => {
  const receipts = [
    mkReceipt({ typeLabel: '生活费', total: 594.01, rmb: 100.68 }),
    mkReceipt({ num: 'RC-20260918-002', typeLabel: '生活费', total: 900, rmb: 152.55 }),
    mkReceipt({ num: 'RC-20260918-003', typeLabel: '交通费', total: 1200, rate: 0.17, rmb: 204 }),
  ]
  const ws = buildListWorkbook(mkList({ receipts }), { now: FIXED_NOW }).getWorksheet('汇总')
  // 表头
  assert.equal(ws.getCell(R_HEADER, 2).value, '费用类型')
  // 生活费聚合两票
  assert.equal(ws.getCell(R_FIRST_LINE, 2).value, '生活费')
  assert.equal(ws.getCell(R_FIRST_LINE, 3).value, 1494.01)
  assert.equal(ws.getCell(R_FIRST_LINE, 4).value, 'TRY')
  assert.equal(ws.getCell(R_FIRST_LINE, 5).value, 0.1695) // 两票同汇率 → 显示
  assert.equal(ws.getCell(R_FIRST_LINE, 6).value, 253.23)
  // 交通费（不同汇率不影响本行显示）
  assert.equal(ws.getCell(R_FIRST_LINE + 1, 2).value, '交通费')
  assert.equal(ws.getCell(R_FIRST_LINE + 1, 3).value, 1200)
  assert.equal(ws.getCell(R_FIRST_LINE + 1, 5).value, 0.17)
  // 合计
  const sumRow = R_FIRST_LINE + 2
  assert.equal(ws.getCell(sumRow, 1).value, '合计')
  assert.equal(ws.getCell(sumRow, 3).value, 2694.01)
  assert.equal(ws.getCell(sumRow, 6).value, 457.23)
})

test('汇总Sheet：同类型多汇率时汇率列留空', () => {
  const receipts = [
    mkReceipt({ total: 100, rate: 0.1695, rmb: 16.95 }),
    mkReceipt({ num: 'RC-2', total: 100, rate: 0.18, rmb: 18 }),
  ]
  const ws = buildListWorkbook(mkList({ receipts }), { now: FIXED_NOW }).getWorksheet('汇总')
  assert.equal(ws.getCell(R_FIRST_LINE, 5).value, null)
})

test('空明细防御：lines/receipts为空时仅表头+合计0，不抛异常', () => {
  const wb = buildListWorkbook(mkList({ lines: [], receipts: [] }), { now: FIXED_NOW })
  const ws = wb.getWorksheet('费用明细')
  assert.equal(ws.getCell(R_FIRST_LINE, 1).value, '合计')
  assert.equal(ws.getCell(R_FIRST_LINE, 9).value, 0)
  assert.equal(wb.getWorksheet('汇总').getCell(R_FIRST_LINE, 1).value, '合计')
})

test('数字格式：金额千分位两位小数，汇率四位小数', () => {
  const ws = buildListWorkbook(mkList(), { now: FIXED_NOW }).getWorksheet('费用明细')
  const line = ws.getRow(R_FIRST_LINE)
  assert.equal(line.getCell(8).numFmt, '#,##0.00')
  assert.equal(line.getCell(9).numFmt, '#,##0.00')
  assert.equal(line.getCell(10).numFmt, '0.0000')
  assert.equal(line.getCell(11).numFmt, '#,##0.00')
})

test('round-trip：exportListBuffer产物可重新加载，双Sheet内容一致', async () => {
  const lines = [
    mkLine(),
    mkLine({ name: '毛刷', quantity: 7, unitPrice: 78, amount: 546, rmb: 92.55 }),
  ]
  const receipts = [
    mkReceipt(),
    mkReceipt({ num: 'RC-20260918-009', typeLabel: '交通费', total: 900, rmb: 152.55 }),
  ]
  const buf = await exportListBuffer(mkList({ lines, receipts }), { now: FIXED_NOW })
  assert.ok(Buffer.isBuffer(buf) && buf.length > 0)

  const wb2 = new ExcelJS.Workbook()
  await wb2.xlsx.load(buf)
  const detail = wb2.getWorksheet('费用明细')
  const summary = wb2.getWorksheet('汇总')
  assert.ok(detail && summary, '两个工作表均存在')

  assert.equal(detail.getCell(R_TITLE, 1).value, '费用报销清单')
  assert.equal(detail.getCell(R_FIRST_LINE, 5).value, '防锈漆')
  assert.equal(detail.getCell(R_FIRST_LINE + 1, 5).value, '毛刷')
  assert.equal(detail.getCell(R_FIRST_LINE + 2, 9).value, 2706) // 2160+546
  assert.equal(detail.getCell(R_FIRST_LINE + 2, 11).value, 458.67)
  assert.equal(summary.getCell(R_FIRST_LINE, 2).value, '材料费')
  assert.equal(summary.getCell(R_FIRST_LINE + 1, 2).value, '交通费')
  assert.equal(summary.getCell(R_FIRST_LINE + 2, 3).value, 3606) // 2706+900
})
