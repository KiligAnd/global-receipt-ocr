import ExcelJS from 'exceljs'

// 费用清单Excel导出（对齐客户参考《发票明细表》格式）
// 纯函数模块：不访问数据库，输入清单聚合对象，输出工作簿/Buffer，便于单元测试
//
// 清单对象契约（lists.js toExcelPayload 组装）：
// {
//   num, title, userName, country(中文名), currency, status: 'draft'|'printed', printedAt,
//   lines:    行级明细（每张发票的物品行全部展开；无明细回退票据行）
//             [{ num, invoiceNo, date, name, quantity, unit, unitPrice, amount, rate, rmb, remark }]
//   receipts: 票据级汇总（供汇总Sheet按费用类型聚合，金额为锁定口径）
//             [{ num, invoiceNo, date, typeLabel, total, rate, rmb, remark }]
// }

const SHEET_DETAIL = '费用明细'
const SHEET_SUMMARY = '汇总'
// 明细表12列：序号/发票编号(票面invoice_no)/票据号(系统RC单号)/日期/名称/数量/单位/单价/金额（外币）/汇率/人民币金额/备注
const HEADER_DETAIL = ['序号', '发票编号', '票据号', '日期', '名称', '数量', '单位', '单价', '金额', '汇率', '人民币金额', '备注']
// 汇总表7列：序号/费用类型/金额（外币）/币种/汇率/人民币金额/备注
const HEADER_SUMMARY = ['序号', '费用类型', '金额', '币种', '汇率', '人民币金额', '备注']

const FMT_AMOUNT = '#,##0.00'
const FMT_RATE = '0.0000'

// 明细表列（1-based）：1序号 2发票编号 3票据号 4日期 8单价 9金额 10汇率 11人民币
const D_COL_SEQ = 1
const D_COL_INV = 2
const D_COL_NUM = 3
const D_COL_DATE = 4
const D_COL_UNIT_PRICE = 8
const D_COL_AMOUNT = 9
const D_COL_RATE = 10
const D_COL_RMB = 11
// 明细数据起始行：1标题 2信息一 3信息二 4表头
const R_FIRST_LINE = 5
// 汇总表列：3金额 5汇率 6人民币
const S_COL_AMOUNT = 3
const S_COL_RATE = 5
const S_COL_RMB = 6

const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100

function fmtDate(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function addInfoRows(ws, list, now, cols) {
  ws.mergeCells(1, 1, 1, cols)
  const titleCell = ws.getCell(1, 1)
  titleCell.value = `费用报销清单${list.status !== 'printed' ? '（草稿）' : ''}`
  titleCell.font = { bold: true, size: 14 }
  titleCell.alignment = { horizontal: 'center' }
  ws.addRow(['清单编号', list.num || '', '用户名', list.userName || '', '出差国家', list.country || ''])
  ws.addRow(['清单标题', list.title || '', '币种', list.currency || '', '打印日期', fmtDate(list.printedAt || now)])
  for (const r of [2, 3]) {
    for (const c of [1, 3, 5]) ws.getCell(r, c).font = { bold: true }
  }
}

function addSignature(ws) {
  // 对齐参考表签名区：报账人/部门领导/日期（空一行后写在第2列）
  const base = ws.rowCount + 2
  ws.getCell(base, 2).value = '报 账 人：'
  ws.getCell(base + 1, 2).value = '部门领导：'
  ws.getCell(base + 2, 2).value = '日      期：'
  return base
}

function borderRange(ws, fromRow, toRow, cols) {
  const thin = { style: 'thin' }
  for (let r = fromRow; r <= toRow; r++) {
    for (let c = 1; c <= cols; c++) {
      ws.getCell(r, c).border = { top: thin, left: thin, bottom: thin, right: thin }
    }
  }
}

function buildDetailSheet(wb, list, now) {
  const ws = wb.addWorksheet(SHEET_DETAIL)
  ws.columns = [
    { width: 6 }, { width: 20 }, { width: 17 }, { width: 12 }, { width: 34 }, { width: 8 },
    { width: 7 }, { width: 11 }, { width: 13 }, { width: 9 }, { width: 13 }, { width: 14 },
  ]
  addInfoRows(ws, list, now, HEADER_DETAIL.length)

  const headerRow = ws.addRow(HEADER_DETAIL)
  headerRow.eachCell((cell) => {
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDEEAF6' } }
    cell.alignment = { horizontal: 'center' }
  })

  const lines = Array.isArray(list.lines) ? list.lines : []
  // 发票级序号：同一票据号(num)的连续行共享一个序号（序号数票不数行，与合并块对齐）
  const invIdx = []
  let invCount = 0
  lines.forEach((it, i) => {
    if (i === 0 || lines[i - 1].num !== it.num) invCount += 1
    invIdx[i] = invCount
  })
  let fxSum = 0
  let rmbSum = 0
  lines.forEach((it, i) => {
    if (it.amount != null) fxSum += it.amount
    if (it.rmb != null) rmbSum += it.rmb
    const row = ws.addRow([
      invIdx[i], it.invoiceNo || '', it.num || '', it.date || '', it.name || '',
      it.quantity ?? null, it.unit || '',
      it.unitPrice == null ? null : it.unitPrice,
      it.amount == null ? null : it.amount,
      it.rate, it.rmb == null ? null : it.rmb,
      it.remark || '',
    ])
    row.getCell(D_COL_UNIT_PRICE).numFmt = FMT_AMOUNT
    row.getCell(D_COL_AMOUNT).numFmt = FMT_AMOUNT
    row.getCell(D_COL_RATE).numFmt = FMT_RATE
    row.getCell(D_COL_RMB).numFmt = FMT_AMOUNT
  })

  // 同一发票（相同票据号的连续行）纵向合并编号三列与日期列：一张发票一个视觉块，行数一目了然
  let groupStart = 0
  lines.forEach((it, i) => {
    const isGroupEnd = i === lines.length - 1 || lines[i + 1].num !== it.num
    if (!isGroupEnd) return
    const from = R_FIRST_LINE + groupStart
    const to = R_FIRST_LINE + i
    if (to > from) {
      ws.mergeCells(from, D_COL_SEQ, to, D_COL_SEQ)
      ws.mergeCells(from, D_COL_INV, to, D_COL_INV)
      ws.mergeCells(from, D_COL_NUM, to, D_COL_NUM)
      ws.mergeCells(from, D_COL_DATE, to, D_COL_DATE)
      for (const c of [D_COL_SEQ, D_COL_INV, D_COL_NUM, D_COL_DATE]) {
        ws.getCell(from, c).alignment = { horizontal: 'center', vertical: 'middle' }
      }
    }
    groupStart = i + 1
  })

  const sumRow = ws.addRow(['合计', null, null, null, null, null, null, null, round2(fxSum), null, round2(rmbSum), null])
  sumRow.font = { bold: true }
  sumRow.getCell(D_COL_AMOUNT).numFmt = FMT_AMOUNT
  sumRow.getCell(D_COL_RMB).numFmt = FMT_AMOUNT

  borderRange(ws, 4, sumRow.number, HEADER_DETAIL.length)
  addSignature(ws)
  return ws
}

function buildSummarySheet(wb, list, now) {
  const ws = wb.addWorksheet(SHEET_SUMMARY)
  ws.columns = [
    { width: 6 }, { width: 16 }, { width: 15 }, { width: 8 }, { width: 9 }, { width: 14 }, { width: 18 },
  ]
  addInfoRows(ws, list, now, HEADER_SUMMARY.length)

  const headerRow = ws.addRow(HEADER_SUMMARY)
  headerRow.eachCell((cell) => {
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDEEAF6' } }
    cell.alignment = { horizontal: 'center' }
  })

  // 按费用类型聚合（保持首次出现顺序）
  const receipts = Array.isArray(list.receipts) ? list.receipts : []
  const groups = new Map()
  for (const r of receipts) {
    if (!groups.has(r.typeLabel)) groups.set(r.typeLabel, { fx: 0, rmb: 0, rates: new Set() })
    const g = groups.get(r.typeLabel)
    g.fx += Number(r.total) || 0
    g.rmb += Number(r.rmb) || 0
    g.rates.add(r.rate)
  }
  let i = 0
  for (const [type, g] of groups) {
    const rate = g.rates.size === 1 ? [...g.rates][0] : null
    const row = ws.addRow([++i, type, round2(g.fx), list.currency || '', rate, round2(g.rmb), ''])
    row.getCell(S_COL_AMOUNT).numFmt = FMT_AMOUNT
    if (rate != null) row.getCell(S_COL_RATE).numFmt = FMT_RATE
    row.getCell(S_COL_RMB).numFmt = FMT_AMOUNT
  }
  const fxTotal = round2([...groups.values()].reduce((s, g) => s + g.fx, 0))
  const rmbTotal = round2([...groups.values()].reduce((s, g) => s + g.rmb, 0))
  const sumRow = ws.addRow(['合计', null, fxTotal, null, null, rmbTotal, null])
  sumRow.font = { bold: true }
  sumRow.getCell(S_COL_AMOUNT).numFmt = FMT_AMOUNT
  sumRow.getCell(S_COL_RMB).numFmt = FMT_AMOUNT

  borderRange(ws, 4, sumRow.number, HEADER_SUMMARY.length)
  addSignature(ws)
  return ws
}

/**
 * 构建费用清单工作簿：明细Sheet（行级展开）+ 汇总Sheet（按费用类型聚合）
 * @param {object} list 清单聚合对象（契约见文件头）
 * @param {object} [opts] { now?: number|Date } 打印日期基准，缺省当前时间；
 *        已打印清单固定用首次打印时间，重复导出口径一致
 */
export function buildListWorkbook(list, opts = {}) {
  const now = opts.now != null ? new Date(opts.now).getTime() : Date.now()
  const wb = new ExcelJS.Workbook()
  buildDetailSheet(wb, list, now)
  buildSummarySheet(wb, list, now)
  return wb
}

/**
 * 导出xlsx文件Buffer（Express可直接res.send）
 */
export async function exportListBuffer(list, opts) {
  const wb = buildListWorkbook(list, opts)
  return wb.xlsx.writeBuffer()
}
