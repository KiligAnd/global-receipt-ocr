// 上传约束（与识别接口口径一致：jpg/jpeg/png/bmp/pdf，单文件≤10MB）
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const ACCEPTED_MIME = ['image/jpeg', 'image/jpg', 'image/png', 'image/bmp', 'application/pdf']

export function isPdfFile(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')
}

export function isPdfDataUrl(dataUrl) {
  return String(dataUrl || '').startsWith('data:application/pdf')
}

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
