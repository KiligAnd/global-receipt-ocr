// 票据指纹：判定"是否同一张物理票据"的唯一事实源
// 三层精确命中（L1票号 / L2强内容全等 / L3同图）= 百分百重复 → 卡点②硬拦截
// 弱指纹命中（同国家/类型/日期/商户/总额但明细不同）= 高度疑似 → 软警告+force留痕供财务提示
// POST入库与PATCH重算共用本模块，保证指纹口径完全一致
import { createHash } from 'node:crypto'

const sha256 = (input) => createHash('sha256').update(input).digest('hex')

// 全角字母数字 → 半角
const toHalfWidth = (s) => s.replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))

// 票号归一化：全角→半角、统一大写、去空格/横线/斜杠/点（防格式差异漏比对）
export function normNo(v) {
  return toHalfWidth(String(v ?? '')).toUpperCase().replace(/[\s\-_/\\.·]/g, '')
}

// 文本归一化（商户名/明细名比对用）：全角→半角、大写、去空白与标点
export function normText(v) {
  return toHalfWidth(String(v ?? '')).toUpperCase().replace(/[\s\p{P}]/gu, '')
}

// 金额归一化：固定两位小数字符串（防 100 与 100.00 漏比对）
const money = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v).toFixed(2))
// 数量归一化：数字字符串（1 与 1.0 归一）
const qty = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : String(Number(v)))

// L1 票号指纹：country|type|归一化票号（明文可读，便于409文案引用与排障）；无票号返回null（L1退位）
export function buildFpNo(country, type, invoiceNo) {
  const n = normNo(invoiceNo)
  if (!n) return null
  return `${String(country || '').toUpperCase()}|${String(type || '')}|${n}`
}

// L2 强内容指纹：国家+类型+日期+商户+币种+总额+全部明细行（名称/数量/金额）全等才命中
// 不含 description（展示文案非身份要素）；items 仅取 [name, quantity, amount]
export function buildFpContent({ country, type, date, merchantName, currency, total, items }) {
  const rows = (Array.isArray(items) ? items : []).map((d) => [
    normText(d?.name), qty(d?.quantity), money(d?.amount),
  ])
  return sha256(JSON.stringify([
    String(country || '').toUpperCase(), String(type || ''), date || '',
    normText(merchantName), String(currency || '').toUpperCase(), money(total), rows,
  ]))
}

// 弱内容指纹：国家|类型|日期|商户|总额（不含明细）——高度疑似判定，仅提示不拦截
// 单份存储（随PATCH重算）；"同图不同编辑"场景由L3文件哈希兜底，链条闭环
export function buildFpWeak({ country, type, date, merchantName, total }) {
  return [
    String(country || '').toUpperCase(), String(type || ''), date || '',
    normText(merchantName), money(total),
  ].join('|')
}

// L3 图像指纹：分段按顺序拼接后整体哈希（同图同序重传命中；翻拍/换截图不命中，M2 pHash兜底）
export function hashSegments(buffers) {
  return sha256(Buffer.concat(buffers))
}

// 明细行归一化键：与 buildFpContent 同口径（名称/数量/金额），保证相似度比对与强指纹不分叉
function lineKey(d) {
  return `${normText(d?.name)}|${qty(d?.quantity)}|${money(d?.amount)}`
}

// 明细多重集相似度：交集行数（含重复次数计数）/ max(两边行数)
// 用于弱指纹命中后的分级：≥0.8 判定同一张物理票据（硬拦），<0.8 疑似（软警告可force）
// 任一边无明细行返回 null（无法判定，走疑似档）——两次OCR行粒度抖动是常态，这正是P10案例的落点
export function itemsSimilarity(rowsA, rowsB) {
  const a = (Array.isArray(rowsA) ? rowsA : []).map(lineKey)
  const b = (Array.isArray(rowsB) ? rowsB : []).map(lineKey)
  if (!a.length || !b.length) return null
  const pool = new Map()
  for (const k of a) pool.set(k, (pool.get(k) || 0) + 1)
  let inter = 0
  for (const k of b) {
    const n = pool.get(k) || 0
    if (n > 0) { inter++; pool.set(k, n - 1) }
  }
  return inter / Math.max(a.length, b.length)
}
