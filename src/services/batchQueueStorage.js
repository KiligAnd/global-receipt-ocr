const DB_NAME = 'ocr_batch_queue'
const STORE_NAME = 'tasks'
const DB_VERSION = 1

let dbPromise = null

function openDatabase() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('当前浏览器不支持本地队列存储'))
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'queueId' })
        }
      }
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      request.onerror = () => {
        dbPromise = null
        reject(request.error || new Error('打开本地队列存储失败'))
      }
    })
  }
  return dbPromise
}

function serializeTask(task) {
  if (task.kind === 'image') {
    return {
      queueId: task.queueId,
      kind: 'image',
      fileName: task.fileName || '',
      clientBatchId: task.clientBatchId || '',
      createdAt: Number(task.createdAt) || Date.now(),
      entries: (task.entries || []).map((entry) => ({
        clientKey: entry.clientKey || '',
        fileName: entry.fileName || 'receipt.jpg',
        blob: entry.blob || null,
      })),
    }
  }
  return {
    queueId: task.queueId,
    kind: 'pdf',
    fileName: task.fileName || 'receipt.pdf',
    clientBatchId: task.clientBatchId || '',
    clientPdfKey: task.clientPdfKey || '',
    splitId: task.splitId || '',
    createdAt: Number(task.createdAt) || Date.now(),
    blob: task.blob || null,
  }
}

export async function saveQueueTasks(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) return
  const db = await openDatabase()
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    for (const task of tasks) store.put(serializeTask(task))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('保存本地队列失败'))
    tx.onabort = () => reject(tx.error || new Error('保存本地队列失败'))
  })
}

export async function loadQueueTasks(queueIds = null) {
  const db = await openDatabase()
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const request = tx.objectStore(STORE_NAME).getAll()
    let result = []
    request.onsuccess = () => {
      result = Array.isArray(request.result) ? request.result : []
    }
    request.onerror = () => reject(request.error || new Error('读取本地队列失败'))
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error || new Error('读取本地队列失败'))
    tx.onabort = () => reject(tx.error || new Error('读取本地队列失败'))
  })
  if (!Array.isArray(queueIds)) return rows
  const idSet = new Set(queueIds)
  return rows.filter((row) => idSet.has(row.queueId))
}

export async function deleteQueueTask(queueId) {
  if (!queueId) return
  const db = await openDatabase()
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(queueId)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('删除本地队列失败'))
    tx.onabort = () => reject(tx.error || new Error('删除本地队列失败'))
  })
}

export async function clearQueueTasks() {
  const db = await openDatabase()
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).clear()
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('清理本地队列失败'))
    tx.onabort = () => reject(tx.error || new Error('清理本地队列失败'))
  })
}
