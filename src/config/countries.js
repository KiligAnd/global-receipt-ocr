// 国家-币种映射（BR-101：选国家自动关联币种，币种不可编辑）
// kw：搜索关键词（拼音/英文），供国家选择弹层搜索匹配
export const COUNTRIES = {
  CN: { flag: '🇨🇳', name: '中国', currency: 'CNY', symbol: '¥', kw: 'zhongguo china' },
  PH: { flag: '🇵🇭', name: '菲律宾', currency: 'PHP', symbol: '₱', kw: 'feilvbin philippines' },
  TR: { flag: '🇹🇷', name: '土耳其', currency: 'TRY', symbol: '₺', kw: 'tudierqi turkey turkiye' },
  ID: { flag: '🇮🇩', name: '印度尼西亚', currency: 'IDR', symbol: 'Rp', kw: 'yindunixiya indonesia yinni' },
  JP: { flag: '🇯🇵', name: '日本', currency: 'JPY', symbol: '¥', kw: 'riben japan nippon' },
  US: { flag: '🇺🇸', name: '美国', currency: 'USD', symbol: '$', kw: 'meiguo usa america' },
  DE: { flag: '🇩🇪', name: '德国', currency: 'EUR', symbol: '€', kw: 'deguo germany deguo' },
  GB: { flag: '🇬🇧', name: '英国', currency: 'GBP', symbol: '£', kw: 'yingguo uk britain england' },
  FR: { flag: '🇫🇷', name: '法国', currency: 'EUR', symbol: '€', kw: 'faguo france' },
}
