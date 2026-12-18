import { api } from './api'

export const RECOGNITION_TERMINAL = new Set(['DONE', 'PARTIAL', 'FAILED', 'CANCELLED'])

export function isRecognitionTerminal(status) {
  return RECOGNITION_TERMINAL.has(String(status || '').toUpperCase())
}

export async function waitForRecognitionJob(jobId, {
  onProgress,
  intervalMs = 2000,
  timeoutMs = 20 * 60 * 1000,
} = {}) {
  const startedAt = Date.now()
  while (true) {
    const job = await api.getRecognitionBatch(jobId)
    onProgress?.(job)
    if (isRecognitionTerminal(job?.status)) return job
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('识别超时，请稍后到票据库查看结果')
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
