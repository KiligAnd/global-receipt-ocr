// 清单导出
// 用 SpreadsheetML 2003（Excel 可直接打开）生成，不引入第三方依赖
// 入参是 mapper.mapList 的输出（金额已是主单位小数），这里只负责排版与转义

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EXPORT_DIR } from './db.js'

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

function row(cells) {
  return `<Row>${cells.join('')}</Row>`
}

// 明细表：首部清单信息 + 字段表头 + 逐票明细 + 合计行
export function buildExportXml(list, options = {}) {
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
      cell(it.receiptNum || it.invoiceNo || it.num),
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
