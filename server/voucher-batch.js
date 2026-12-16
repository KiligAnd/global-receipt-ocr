// 批量识别接口客户端（invoice-ocr /voucher/recognition/batch 系列）
// 职责只有两件：按文档的 multipart 约定提交/查询，以及把单张详情映射成内部结构
// 业务编排（建票、轮询、写库）放在 batch-poller.js，这里保持“薄”
//
// 与单张接口的关键差异（见 docs/voucher-batch-api.md）：
//   1) 提交是 multipart，files 同 key 重复 append，clientKeys 必须是 JSON 字符串一次 append
//   2) 业务失败也是 HTTP 200，必须看响应体里的 code
//   3) 批量只收图片（jpg/jpeg/png/bmp），不支持 PDF

import { mapExtract } from './ocr-core.js'
import { loadEnv } from './env.js'

// 模块级的地址/超时在 import 期就读取，这里先补一次 env（与 erp-gateway 同样的处理）
loadEnv()

const BATCH_URL = (process.env.OCR_BATCH_URL || 'http://localhost:8080/voucher/recognition/batch')
  .replace(/\/$/, '')
// PDF 走独立提交接口：一次只收一份 PDF，按页拆票；轮询/详情/取消仍复用批量接口
const PDF_URL = (process.env.OCR_PDF_URL || BATCH_URL.replace(/\/batch$/, '/pdf')).replace(/\/$/, '')
// 提交整批可能上传上百 MB，超时给足；查询只是 3KB 摘要，单独用短超时
const SUBMIT_TIMEOUT = Number(process.env.OCR_BATCH_SUBMIT_TIMEOUT || 180000)
const QUERY_TIMEOUT = Number(process.env.OCR_BATCH_QUERY_TIMEOUT || 20000)

function authHeader(token) {
  if (!token) return undefined
  return { Authorization: token.startsWith('Bearer') ? token : `Bearer ${token}` }
}

// 统一读响应包：401 单独抛（调用方要求重新登录），业务失败取 msg 作为错误文案
async function readJson(res) {
  if (res.status === 401) {
    const err = new Error('登录已过期，请重新登录')
    err.status = 401
    throw err
  }
  const json = await res.json().catch(() => null)
  if (!json) {
    const err = new Error(`批量识别服务响应异常(HTTP ${res.status})`)
    err.status = res.status
    throw err
  }
  if (json.code !== 200) {
    const err = new Error(json.msg || `批量识别服务错误(${json.code})`)
    err.code = json.code
    err.status = res.status
    throw err
  }
  return json.data || {}
}

/**
 * 提交批次
 * @param {Array<{clientKey: string, filename: string, mime: string, buf: Buffer}>} entries
 * @param {{clientBatchId?: string, token?: string}} options
 * @returns {Promise<{job_id: string, reused: boolean, total: number, accepted: any[], rejected: any[]}>}
 */
export async function submitVoucherBatch(entries, { clientBatchId, token } = {}) {
  const form = new FormData()
  for (const entry of entries) {
    form.append('files', new Blob([entry.buf], { type: entry.mime }), entry.filename)
  }
  // 必须是 JSON 字符串一次 append：逐条 append 会让后端解析失败
  form.append('clientKeys', JSON.stringify(entries.map((entry) => entry.clientKey)))
  if (clientBatchId) form.append('clientBatchId', clientBatchId)

  const res = await fetch(BATCH_URL, {
    method: 'POST',
    body: form,
    headers: authHeader(token),
    signal: AbortSignal.timeout(SUBMIT_TIMEOUT),
  })
  return readJson(res)
}

/**
 * 提交一份 PDF：后端在请求内同步拆页并裁剪，一页一条明细
 * 与图片批量的差别：只收一份 PDF、没有 rejected（失败整份报错）、返回 page_count
 * @param {{clientKey: string, filename: string, buf: Buffer}} entry clientKey 即 clientPdfKey
 * @param {{clientBatchId?: string, crop?: boolean, token?: string}} options
 */
export async function submitVoucherPdf(entry, { clientBatchId, crop, token } = {}) {
  const form = new FormData()
  form.append('pdf', new Blob([entry.buf], { type: 'application/pdf' }), entry.filename)
  form.append('clientPdfKey', entry.clientKey)
  if (clientBatchId) form.append('clientBatchId', clientBatchId)
  if (crop != null) form.append('crop', String(crop))

  const res = await fetch(PDF_URL, {
    method: 'POST',
    body: form,
    headers: authHeader(token),
    signal: AbortSignal.timeout(SUBMIT_TIMEOUT),
  })
  return readJson(res)
}

// 批次进度摘要：轮询只拿这一个，不要逐张查
export async function fetchVoucherJob(jobId, token) {
  const res = await fetch(`${BATCH_URL}/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    headers: authHeader(token),
    signal: AbortSignal.timeout(QUERY_TIMEOUT),
  })
  return readJson(res)
}

/**
 * 单张完整结果：结构与单张接口 /voucher/recognition 的 data 一致
 * 只对 SUCCESS 的票据调用；映射复用 ocr-core 的 mapExtract，保证与同步识别同一套字段
 */
export async function fetchVoucherItem(jobId, index, token) {
  const res = await fetch(`${BATCH_URL}/${encodeURIComponent(jobId)}/items/${index}`, {
    method: 'GET',
    headers: authHeader(token),
    signal: AbortSignal.timeout(QUERY_TIMEOUT),
  })
  const ocr = mapExtract(await readJson(res))
  // 与同步识别保持同样的兜底校验：没有票、没有金额都不算识别成功
  if (!ocr.invoices.length) throw new Error('识别服务未返回票据')
  if (ocr.invoices[0].total == null) throw new Error('识别服务未返回总金额')
  return ocr
}

// 取消批次：未开始的部分置 CANCELLED，已在跑的不受影响
export async function cancelVoucherJob(jobId, token) {
  const res = await fetch(`${BATCH_URL}/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
    headers: authHeader(token),
    signal: AbortSignal.timeout(QUERY_TIMEOUT),
  })
  return readJson(res)
}
