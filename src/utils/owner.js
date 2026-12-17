const ERP_MODE = import.meta.env.VITE_ERP_MODE === '1'

const OWNER_KEY = 'ocr_owner_id'
const MOBILE_KEY = 'ocr_owner_mobile'
const PROFILE_KEY = 'ocr_owner_profile'

function read(key) {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

function write(key, value) {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* 本地存储不可用时忽略 */
  }
}

export const ownerStorage = {
  get: () => read(OWNER_KEY),
  set: (id) => write(OWNER_KEY, id),
  getMobile: () => read(MOBILE_KEY),
  setMobile: (mobile) => write(MOBILE_KEY, mobile),
  getProfile: () => {
    try {
      return JSON.parse(read(PROFILE_KEY) || 'null')
    } catch {
      return null
    }
  },
  setProfile: (profile) => write(PROFILE_KEY, profile ? JSON.stringify(profile) : ''),
  clearOwner: () => {
    write(OWNER_KEY, '')
    write(PROFILE_KEY, '')
  },
  clear: () => {
    write(OWNER_KEY, '')
    write(MOBILE_KEY, '')
    write(PROFILE_KEY, '')
  },
}

export function withOwnerParam(url, ownerId) {
  if (!ERP_MODE || !url || typeof url !== 'string') return url
  if (!url.startsWith('/api/')) return url
  const id = ownerId || ownerStorage.get()
  if (!id) return url
  if (/[?&]ownerId=/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}ownerId=${encodeURIComponent(id)}`
}
