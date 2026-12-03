// 指纹模块单测：归一化规则 / 三层指纹稳定性 / 误伤控制口径
import test from 'node:test'
import assert from 'node:assert/strict'
import { normNo, buildFpNo, buildFpContent, buildFpWeak, hashSegments, itemsSimilarity } from '../fingerprint.js'

test('normNo：全角→半角、统一大写、去空格/横线/斜杠/点', () => {
  assert.equal(normNo(' 1234-5678 '), '12345678')
  assert.equal(normNo('ａｂｃ-１２３'), 'ABC123')
  assert.equal(normNo('TR/2024·001'), 'TR2024001')
  assert.equal(normNo(null), '')
})

test('buildFpNo：无票号返回null（L1退位）；同号不同格式归一为同一指纹', () => {
  assert.equal(buildFpNo('PH', 'meal', null), null)
  assert.equal(buildFpNo('PH', 'meal', ''), null)
  assert.equal(buildFpNo('PH', 'meal', '1234-5678'), buildFpNo('ph', 'meal', ' 1234 5678 '))
  // 国家/类型不同视为不同票据
  assert.notEqual(buildFpNo('PH', 'meal', '1234'), buildFpNo('TR', 'meal', '1234'))
  assert.notEqual(buildFpNo('PH', 'meal', '1234'), buildFpNo('PH', 'transport', '1234'))
})

test('buildFpContent：金额/数量/商户名归一化后同指纹；任一要素差异则不同', () => {
  const base = {
    country: 'PH', type: 'meal', date: '2026-01-10', merchantName: 'SM Market',
    currency: 'PHP', total: 100, items: [{ name: 'Coffee', quantity: 1, amount: 100 }],
  }
  // 100 与 '100.00'、大小写/空格商户名、数量 1 与 '1.0' → 同一张票
  assert.equal(buildFpContent(base), buildFpContent({ ...base, total: '100.00' }))
  assert.equal(buildFpContent(base), buildFpContent({
    ...base, merchantName: ' sm market ', items: [{ name: 'coffee ', quantity: '1.0', amount: '100.00' }],
  }))
  // 明细金额差一分 / 日期差一天 / 商户不同 → 不同票
  assert.notEqual(buildFpContent(base), buildFpContent({ ...base, items: [{ name: 'Coffee', quantity: 1, amount: 99.99 }] }))
  assert.notEqual(buildFpContent(base), buildFpContent({ ...base, date: '2026-01-11' }))
  assert.notEqual(buildFpContent(base), buildFpContent({ ...base, merchantName: 'Other Market' }))
})

test('buildFpWeak：全等要素稳定；总额差异则不同（不含明细→同额同日不同明细仍弱命中）', () => {
  const a = buildFpWeak({ country: 'PH', type: 'meal', date: '2026-01-10', merchantName: 'SM Market', total: 100 })
  assert.equal(a, buildFpWeak({ country: 'PH', type: 'meal', date: '2026-01-10', merchantName: 'sm market', total: '100.00' }))
  assert.notEqual(a, buildFpWeak({ country: 'PH', type: 'meal', date: '2026-01-10', merchantName: 'SM Market', total: 101 }))
})

test('hashSegments：同序同内容同哈希；顺序不同哈希不同（分段顺序参与身份）', () => {
  const x = Buffer.from('aaa')
  const y = Buffer.from('bbb')
  assert.equal(hashSegments([x, y]), hashSegments([Buffer.from('aaa'), Buffer.from('bbb')]))
  assert.notEqual(hashSegments([x, y]), hashSegments([y, x]))
})

test('itemsSimilarity：全等=1；5行对4行=0.8（硬拦边界含等号）；行归一化后视为相同', () => {
  const five = [
    { name: 'Coffee', quantity: 1, amount: 100 },
    { name: 'Milk', quantity: 2, amount: 50 },
    { name: 'Tea', quantity: 1, amount: 30 },
    { name: 'Cake', quantity: 1, amount: 80 },
    { name: 'Water', quantity: 3, amount: 15 },
  ]
  assert.equal(itemsSimilarity(five, five), 1)
  assert.equal(itemsSimilarity(five, five.slice(0, 4)), 0.8)
  // 归一化：大小写/空格/数量格式/金额格式不影响行匹配（OCR抖动口径）
  const variant = five.map((d, i) => (i === 1 ? { name: ' milk ', quantity: '2.0', amount: '50.00' } : d))
  assert.equal(itemsSimilarity(five, variant), 1)
})

test('itemsSimilarity：多重集计数；完全不同=0；任一边无明细=null（走疑似档）', () => {
  assert.equal(itemsSimilarity(
    [{ name: 'A', quantity: 1, amount: 10 }, { name: 'A', quantity: 1, amount: 10 }, { name: 'B', quantity: 1, amount: 5 }],
    [{ name: 'A', quantity: 1, amount: 10 }, { name: 'B', quantity: 1, amount: 5 }, { name: 'B', quantity: 1, amount: 5 }],
  ), 2 / 3)
  assert.equal(itemsSimilarity([{ name: 'X', quantity: 1, amount: 1 }], [{ name: 'Y', quantity: 1, amount: 2 }]), 0)
  assert.equal(itemsSimilarity([], [{ name: 'Y', quantity: 1, amount: 2 }]), null)
  assert.equal(itemsSimilarity([{ name: 'X', quantity: 1, amount: 1 }], []), null)
})
