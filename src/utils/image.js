// 上传约束（与识别接口口径一致：jpg/jpeg/png/bmp/pdf，单文件≤10MB）
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const ACCEPTED_MIME = ['image/jpeg', 'image/jpg', 'image/png', 'image/bmp', 'application/pdf']

export function isPdfFile(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')
}

export function isPdfDataUrl(dataUrl) {
  return String(dataUrl || '').startsWith('data:application/pdf')
}

// 图片地址可能是 /api/files/xxx，没有扩展名，PDF 只能靠 dataURL 或 MIME 判断
export const isPdfUrl = (url) =>
  /^data:application\/pdf/i.test(url || '') || /\.pdf(?:[?#]|$)/i.test(url || '')

// 是否支持的文件：优先看 MIME，拿不到时按扩展名兜底（部分安卓浏览器 type 为空）
export function isAcceptedFile(file) {
  if (ACCEPTED_MIME.includes(file.type)) return true
  return /\.(jpe?g|png|bmp|pdf)$/i.test(file.name || '')
}

// 原样读成 dataURL：PDF 不能走 canvas 压缩，只能原样上传
export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.onload = () => resolve(reader.result)
    reader.readAsDataURL(file)
  })
}

// 图片压缩为dataURL（控制传给识别API的体积，同时避免localStorage超限）
export function fileToCompressedDataUrl(file, maxSide = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => resolve(reader.result) // 无法解码时退回原图（PDF 走这里）
      img.onload = () => {
        try {
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
          const w = Math.round(img.width * scale)
          const h = Math.round(img.height * scale)
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          canvas.getContext('2d').drawImage(img, 0, 0, w, h)
          resolve(canvas.toDataURL('image/jpeg', quality))
        } catch {
          resolve(reader.result)
        }
      }
      img.src = reader.result
    }
    reader.readAsDataURL(file)
  })
}

// 把 64 位比特串拼成 16 位十六进制
function bitsToHex(bits) {
  let hex = ''
  for (let i = 0; i < 64; i += 4) {
    let value = 0
    for (let j = 0; j < 4; j++) value = (value << 1) | bits[i + j]
    hex += value.toString(16)
  }
  return hex
}

// 压缩 + 感知指纹（aHash）
// 复用的是已经解码好的图片对象，所以只多一次 8x8 绘制，成本可以忽略
// 指纹用于识别“重拍/截图/压缩后的同一张票”，服务端只存不算，避免引入图像解码依赖
export function fileToCompressedWithHash(file, maxSide = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => resolve({ dataUrl: reader.result, phash: null })
      img.onload = () => {
        try {
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
          const w = Math.round(img.width * scale)
          const h = Math.round(img.height * scale)
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          canvas.getContext('2d').drawImage(img, 0, 0, w, h)
          const dataUrl = canvas.toDataURL('image/jpeg', quality)

          // 8x8 灰度 → 与均值比较得到 64 位比特
          const small = document.createElement('canvas')
          small.width = 8
          small.height = 8
          const smallCtx = small.getContext('2d')
          smallCtx.drawImage(img, 0, 0, 8, 8)
          const pixels = smallCtx.getImageData(0, 0, 8, 8).data
          const gray = []
          for (let i = 0; i < pixels.length; i += 4) {
            gray.push(pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114)
          }
          const avg = gray.reduce((sum, v) => sum + v, 0) / gray.length
          const bits = gray.map((v) => (v >= avg ? 1 : 0))
          resolve({ dataUrl, phash: bitsToHex(bits) })
        } catch {
          resolve({ dataUrl: reader.result, phash: null })
        }
      }
      img.src = reader.result
    }
    reader.readAsDataURL(file)
  })
}

// 多段票据纵向拼接成一张图：ERP 上传接口只收单个文件
export function stitchDataUrls(dataUrls) {
  const load = (url) =>
    new Promise((resolve, reject) => {
      const img = new Image()
      img.onerror = () => reject(new Error('图片解析失败，无法拼接'))
      img.onload = () => resolve(img)
      img.src = url
    })
  return Promise.all(dataUrls.map(load)).then((imgs) => {
    const width = Math.max(...imgs.map((i) => i.width))
    const height = imgs.reduce((sum, i) => sum + i.height, 0)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    let top = 0
    for (const img of imgs) {
      ctx.drawImage(img, Math.round((width - img.width) / 2), top)
      top += img.height
    }
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
  })
}

// dataURL 转 Blob：ERP 上传接口收 multipart 文件，不能直接传 dataURL
export function dataUrlToBlob(dataUrl) {
  const [head, body] = String(dataUrl).split(',')
  const mime = /data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream'
  const binary = atob(body)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.onload = () => resolve(reader.result)
    reader.readAsDataURL(blob)
  })
}
