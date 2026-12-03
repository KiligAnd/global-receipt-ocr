// 轻量调度器（零依赖，不引入node-cron）：每分钟tick，HH:mm匹配触发点
// 计划（对齐数据源的发布节奏）：
//   交易日 09:30  CFETS中间价（源9:15发布后）
//   交易日 09:45  CFETS参考汇率（月频源每日跑幂等，lastDate不变则无新行）
//   每日 10:30 / 16:30  中行牌价（当日多次刷新，同源同日后值覆盖前值）
// 服务启动30s后补跑：当日计划时刻已过但该源今日无成功记录 → 补跑一次（新鲜度自愈）
import { syncSource } from './sync.js'
import { hasSyncedToday } from './store.js'

const JOBS = [
  { name: 'ccpr', at: '09:30', weekdaysOnly: true, source: 'CFETS_MIDDLE' },
  { name: 'crr', at: '09:45', weekdaysOnly: true, source: 'CFETS_REFERENCE' },
  { name: 'boc-am', at: '10:30', weekdaysOnly: false, source: 'BOC' },
  { name: 'boc-pm', at: '16:30', weekdaysOnly: false, source: 'BOC' },
]

const lastRun = new Map() // jobName → 'YYYY-MM-DD'（进程内防重入；重启后靠补跑+fetch_log去重）

function hhmm(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function runJob(job) {
  const today = ymd(new Date())
  if (lastRun.get(job.name) === today) return
  lastRun.set(job.name, today) // 先占位防重入，失败靠下个时点/次日补
  try {
    const r = await syncSource(job.source)
    console.log(`[fx:scheduler] ${job.name}(${job.source}) → ${r.status} rows=${r.recordCount} kept=${r.keptCount} bizDate=${r.bizDate}`)
  } catch (e) {
    console.error(`[fx:scheduler] ${job.name} 执行异常:`, e.message)
  }
}

function tick() {
  const now = new Date()
  const isWeekday = now.getDay() >= 1 && now.getDay() <= 5
  const cur = hhmm(now)
  for (const job of JOBS) {
    if (job.at === cur && (!job.weekdaysOnly || isWeekday)) runJob(job)
  }
}

/** 启动调度：每分钟tick + 30s后启动补跑（错过的当日计划自愈） */
export function startFxScheduler() {
  setInterval(tick, 60 * 1000)
  setTimeout(async () => {
    const now = new Date()
    const isWeekday = now.getDay() >= 1 && now.getDay() <= 5
    const cur = hhmm(now)
    for (const job of JOBS) {
      if (job.at <= cur && (!job.weekdaysOnly || isWeekday) && !hasSyncedToday(job.source)) {
        console.log(`[fx:scheduler] 补跑错过计划: ${job.name}(${job.source})`)
        await runJob(job)
      }
    }
  }, 30 * 1000).unref?.()
  console.log('[fx:scheduler] 已启动（09:30中间价/09:45参考汇率/10:30+16:30中行牌价，启动自愈补跑）')
}
