// 费用清单导出
// 两种报销类型两套模板：
//   差旅费（TRAVEL）——一张票一行，按模板大类（住宿费/生活费/交通费/杂费）排序汇总，含主要人员与人均
//   材料费（PRIVATE）——按票内明细逐行展开，含项目或课题号、单位、数量、单价
// 用 SpreadsheetML 2003（Excel 可直接打开）生成，不引入第三方依赖

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EXPORT_DIR } from './db.js'
import { fromMinor, toRmbMinor } from './money.js'
import { groupOf } from './consumption-types.js'
import { COUNTRIES } from '../src/config/countries.js'

// XML 转义：文本里可能出现 & < > 等字符
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function cell(value, type = 'String', style = '') {
  const styleAttr = style ? ` ss:StyleID="${style}"` : ''
  const numAttr = type === 'Number' ? ' ss:Type="Number"' : ' ss:Type="String"'
  return `<Cell${styleAttr}><Data${numAttr}>${esc(value)}</Data></Cell>`
}

// 数值单元格：空值改按文本输出，避免 Excel 把空数值显示成 0
function numCell(value, style = '') {
  if (value === '' || value == null) return cell('', 'String', style)
  return cell(value, 'Number', style)
}

// 跨列单元格：用于标题行
function mergedCell(value, span, style = 'title') {
  return `<Cell ss:MergeAcross="${span - 1}" ss:StyleID="${style}"><Data ss:Type="String">${esc(value)}</Data></Cell>`
}

function row(cells) {
  return `<Row>${cells.join('')}</Row>`
}

// ===== 人民币大写：材料费模板底部“金额合计（大写）”需要 =====
const RMB_DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖']
const RMB_UNITS = ['', '拾', '佰', '仟']
const RMB_SECTIONS = ['', '万', '亿']

function sectionToChinese(section) {
  let text = ''
  let pendingZero = false
  for (let i = 3; i >= 0; i--) {
    const digit = Math.floor(section / 10 ** i) % 10
    if (digit === 0) {
      if (text) pendingZero = true
      continue
    }
    if (pendingZero) {
      text += '零'
      pendingZero = false
    }
    text += RMB_DIGITS[digit] + RMB_UNITS[i]
  }
  return text
}

function integerToChinese(value) {
  let num = Math.floor(value)

  // 按四位一节从低位切开：10001 → [1, 1]（低位在前）
  const sections = []
  while (num > 0) {
    sections.push(num % 10000)
    num = Math.floor(num / 10000)
  }

  let text = ''
  let pendingZero = false // 中间有整节为 0，拼下一个非零节前要补“零”
  for (let i = sections.length - 1; i >= 0; i--) {
    const section = sections[i]
    if (section === 0) {
      if (text) pendingZero = true
      continue
    }
    // 本节不足四位（如 10001 的低位节 1），或中间整节为 0，都要补一个“零”
    if (text && (pendingZero || section < 1000)) text += '零'
    text += sectionToChinese(section) + RMB_SECTIONS[i]
    pendingZero = false
  }
  return text
}

export function rmbUpper(amount) {
  const cents = Math.round(Number(amount || 0) * 100)
  if (!cents) return '零元整'
  const yuan = Math.floor(cents / 100)
  const jiao = Math.floor((cents % 100) / 10)
  const fen = cents % 10
  const integerPart = yuan > 0 ? `${integerToChinese(yuan)}元` : ''
  if (!jiao && !fen) return `${integerPart}整`
  let decimalPart = ''
  if (jiao) decimalPart += `${RMB_DIGITS[jiao]}角`
  else if (integerPart) decimalPart += '零'
  if (fen) decimalPart += `${RMB_DIGITS[fen]}分`
  return integerPart + decimalPart
}

// 模板大类的固定顺序：差旅费模板的发票编号与汇总都按这个顺序
const TRAVEL_GROUPS = ['住宿费', '生活费', '交通费', '杂费']

function groupOrder(group) {
  const index = TRAVEL_GROUPS.indexOf(group)
  return index < 0 ? TRAVEL_GROUPS.length : index
}

// 差旅清单只汇总住宿费/生活费/交通费/杂费四类
// 如果票据被手工定为差旅费但消费类型落在材料费（如“其他”），归到杂费，避免合计对不上
function travelGroupOf(expenseType) {
  const group = groupOf(expenseType)
  return TRAVEL_GROUPS.includes(group) ? group : '杂费'
}

// ===== 差旅费：一张票一行 =====
export function buildTravelXml(list) {
  const items = (list.items || []).map((it) => ({ ...it, group: travelGroupOf(it.expenseType) }))
  items.sort((a, b) => (
    groupOrder(a.group) - groupOrder(b.group) || String(a.date || '').localeCompare(String(b.date || ''))
  ))

  // 发票编号 = 大类序号.行号（1.1、2.1…）
  const seqByGroup = new Map()
  for (const it of items) {
    const next = (seqByGroup.get(it.group) || 0) + 1
    seqByGroup.set(it.group, next)
    it.code = `${groupOrder(it.group) + 1}.${next}`
  }

  const rows = []
  rows.push(row([mergedCell('差旅费报销费用明细清单', 12)]))
  rows.push(row([
    cell('发票号码/收据号码', 'String', 'hdr'),
    cell('发票编号', 'String', 'hdr'),
    cell('日期', 'String', 'hdr'),
    cell('名称', 'String', 'hdr'),
    cell('消费类型', 'String', 'hdr'),
    cell('金额', 'String', 'hdr'),
    cell('币种', 'String', 'hdr'),
    cell('人民币（元）', 'String', 'hdr'),
    cell('主要人员', 'String', 'hdr'),
    cell('人均（人民币）', 'String', 'hdr'),
    cell('汇率', 'String', 'hdr'),
    cell('备注', 'String', 'hdr'),
  ]))

  for (const it of items) {
    const perCapita = it.participantCount ? Math.round((it.rmb / it.participantCount) * 100) / 100 : ''
    rows.push(row([
      cell(it.invoiceNo || ''),
      cell(it.code),
      cell(it.date || ''),
      cell(it.merchant || it.desc || ''),
      cell(it.group),
      cell(it.totalPrice, 'Number'),
      cell(it.currency || ''),
      cell(it.rmb, 'Number'),
      cell(it.participants || ''),
      numCell(perCapita),
      cell(it.rate == null ? '' : it.rate),
      cell(it.remark || ''),
    ]))
  }

  rows.push(row([]))

  // 按币种小计
  const totalsByCurrency = new Map()
  for (const it of items) {
    const acc = totalsByCurrency.get(it.currency) || { foreign: 0, rmb: 0 }
    acc.foreign += Number(it.totalPrice) || 0
    acc.rmb += Number(it.rmb) || 0
    totalsByCurrency.set(it.currency, acc)
  }
  for (const [currency, acc] of totalsByCurrency) {
    rows.push(row([
      cell('合计', 'String', 'total'),
      cell('', 'String', 'total'),
      cell('', 'String', 'total'),
      cell('', 'String', 'total'),
      cell('', 'String', 'total'),
      cell(Math.round(acc.foreign * 100) / 100, 'Number', 'total'),
      cell(currency, 'String', 'total'),
      cell(Math.round(acc.rmb * 100) / 100, 'Number', 'total'),
      cell('', 'String', 'total'),
      cell('', 'String', 'total'),
      cell('', 'String', 'total'),
      cell('', 'String', 'total'),
    ]))
  }

  // 人民币按大类汇总
  const groupTotals = new Map(TRAVEL_GROUPS.map((g) => [g, 0]))
  for (const it of items) {
    groupTotals.set(it.group, (groupTotals.get(it.group) || 0) + (Number(it.rmb) || 0))
  }
  rows.push(row([]))
  rows.push(row([
    cell('汇总（人民币）', 'String', 'hdr'),
    ...TRAVEL_GROUPS.map((g) => cell(g, 'String', 'hdr')),
    cell('合计', 'String', 'hdr'),
  ]))
  rows.push(row([
    cell(''),
    ...TRAVEL_GROUPS.map((g) => cell(Math.round(groupTotals.get(g) * 100) / 100, 'Number', 'total')),
    cell(Math.round(list.totalRmb * 100) / 100, 'Number', 'total'),
  ]))

  rows.push(row([]))
  rows.push(row([cell('财务一支笔：'), cell(''), cell(''), cell(''), cell('归口领导：'), cell(''), cell(''), cell(''), cell('报账人：')]))

  return wrapWorkbook('差旅费', [
    130, 70, 90, 200, 70, 90, 50, 100, 180, 100, 80, 200,
  ], rows)
}

// ===== 材料费：按票内明细逐行 =====
// 核算单位显示国家中文名，导出给人看，不显示国家代码
export function buildMaterialXml(list, details = []) {
  const rows = []
  const countryName = COUNTRIES[list.country]?.name || list.country || ''
  rows.push(row([mergedCell(`材料（物品）领用、验收单　清单编号：${list.num}`, 12)]))
  rows.push(row([cell(`核算单位：${countryName}　项目或课题号：${list.projectNo || ''}`)]))
  rows.push(row([
    cell('发票号码/收据号码', 'String', 'hdr'),
    cell('发票号', 'String', 'hdr'),
    cell('项目或课题号', 'String', 'hdr'),
    cell('日期', 'String', 'hdr'),
    cell('材料（物品）名称', 'String', 'hdr'),
    cell('单位', 'String', 'hdr'),
    cell('数量', 'String', 'hdr'),
    cell('单价', 'String', 'hdr'),
    cell('消费类型', 'String', 'hdr'),
    cell('总价', 'String', 'hdr'),
    cell('人民币（元）', 'String', 'hdr'),
    cell('备注', 'String', 'hdr'),
  ]))

  // 明细金额存的是票据币种最小单位，人民币按该票据汇率折算
  let seq = 0
  for (const d of details) {
    seq++
    const unitPrice = fromMinor(d.unit_price_minor, d.currency)
    const amount = fromMinor(d.amount_minor, d.currency)
    const rmb = fromMinor(toRmbMinor(d.amount_minor, d.rate_int, d.currency), 'CNY')
    rows.push(row([
      cell(d.invoice_no || ''),
      cell(`${list.bizType === 'PRIVATE' ? '4' : '1'}.${seq}`),
      cell(d.project_no || list.projectNo || ''),
      cell(d.bill_date || ''),
      cell(d.name || ''),
      cell(d.unit || ''),
      numCell(d.quantity),
      numCell(unitPrice),
      cell('材料费'),
      numCell(amount),
      numCell(rmb),
      // 备注列留空给手工填写；明细汇率在人民币金额里已体现，不再单独占列
      cell(''),
    ]))
  }

  rows.push(row([
    cell('小计', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell(Math.round(list.totalRmb * 100) / 100, 'Number', 'total'),
    cell('', 'String', 'total'),
  ]))
  rows.push(row([
    cell('金额合计（大写）', 'String', 'total'),
    cell(rmbUpper(list.totalRmb)),
  ]))
  rows.push(row([]))
  rows.push(row([cell('负责人：'), cell(''), cell(''), cell('会计：'), cell(''), cell(''), cell('领用：'), cell(''), cell(''), cell('经办人：')]))

  return wrapWorkbook('材料费', [
    130, 70, 130, 90, 200, 50, 60, 80, 70, 90, 100, 160,
  ], rows)
}

// 统一套一层 SpreadsheetML 外壳，列宽按模板顺序给
function wrapWorkbook(sheetName, widths, rows) {
  const columns = widths.map((w) => `<Column ss:Width="${w}"/>`).join('\n   ')
  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="title">
   <Font ss:Bold="1" ss:Size="14"/>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
  </Style>
  <Style ss:ID="hdr">
   <Font ss:Bold="1"/>
   <Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="total">
   <Font ss:Bold="1"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="${sheetName}">
  <Table>
   ${columns}
   ${rows.join('\n   ')}
  </Table>
 </Worksheet>
</Workbook>`
}

// 固定文件名：重复导出直接覆盖同一个文件，不再生成 v1/v2 版本
// 差旅费按票级导出，材料费需要传入票内明细（details）
export function writeExportFile(list, options = {}) {
  const xml = list.bizType === 'PRIVATE'
    ? buildMaterialXml(list, options.details || [])
    : buildTravelXml(list)
  const fileName = `${list.num}.xls`
  const fullPath = resolve(EXPORT_DIR, fileName)
  writeFileSync(fullPath, xml, 'utf8')
  return { fileName, fullPath }
}
