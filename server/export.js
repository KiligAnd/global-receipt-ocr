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

  rows.push(row([cell('清单编号'), cell(list.num), cell('清单标题'), cell(list.title)]))
  rows.push(row([
    cell('币种'), cell(list.currency),
    cell('汇率'), cell(Number(list.rate || 0).toFixed(6), 'Number'),
    cell('票据张数'), cell(list.items.length, 'Number'),
  ]))
  rows.push(row([
    cell('外币合计'), cell(list.totalForeign || 0, 'Number'),
    cell('人民币合计'), cell(list.totalRmb || 0, 'Number'),
    cell('导出版本'), cell(options.version || 1, 'Number'),
  ]))
  rows.push(row([]))
  rows.push(row([
    cell('序号', 'String', 'hdr'),
    cell('日期', 'String', 'hdr'),
    cell('商户', 'String', 'hdr'),
    cell('消费明细', 'String', 'hdr'),
    cell('总价', 'String', 'hdr'),
    cell('币种', 'String', 'hdr'),
    cell('汇率', 'String', 'hdr'),
    cell('人民币金额', 'String', 'hdr'),
    cell('票据编号', 'String', 'hdr'),
    cell('备注', 'String', 'hdr'),
  ]))

  list.items.forEach((it, i) => {
    rows.push(row([
      cell(i + 1, 'Number'),
      cell(it.date || ''),
      cell(it.merchant || ''),
      cell(it.desc || ''),
      cell(it.totalPrice, 'Number'),
      cell(it.currency || list.currency),
      cell(it.rate, 'Number'),
      cell(it.rmb, 'Number'),
      cell(it.num),
      cell(it.remark || ''),
    ]))
  })

  rows.push(row([
    cell('合计', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
    cell(list.totalForeign || 0, 'Number', 'total'),
    cell(list.currency, 'String', 'total'),
    cell('', 'String', 'total'),
    cell(list.totalRmb || 0, 'Number', 'total'),
    cell('', 'String', 'total'),
    cell('', 'String', 'total'),
  ]))

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="hdr">
   <Font ss:Bold="1"/>
   <Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="total">
   <Font ss:Bold="1"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="费用清单">
  <Table>
   <Column ss:Width="60"/>
   <Column ss:Width="90"/>
   <Column ss:Width="140"/>
   <Column ss:Width="200"/>
   <Column ss:Width="90"/>
   <Column ss:Width="60"/>
   <Column ss:Width="80"/>
   <Column ss:Width="100"/>
   <Column ss:Width="130"/>
   <Column ss:Width="120"/>
   ${rows.join('\n   ')}
  </Table>
 </Worksheet>
</Workbook>`
}

export function writeExportFile(list, version) {
  const fileName = `${list.num}_v${version}.xls`
  const fullPath = resolve(EXPORT_DIR, fileName)
  writeFileSync(fullPath, buildExportXml(list, { version }), 'utf8')
  return { fileName, fullPath }
}
