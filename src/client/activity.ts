/**
 * 1.4.0 · 会话面板活动源（`sessionPanelActivities`）：把生成队列的图片/视频任务
 * 上报成会话面板 / 会话岛里的「影视生成」一栏。
 *
 * 映射（与宿主状态一一对应）：
 *   running → running、queued → waiting、done → done、failed → failed、
 *   canceled → canceled、interrupted → failed。
 * `observe()` 返回的 store 是全进程共享的队列投影（不按会话区分）：
 *  - `getSnapshot()` 引用稳定：队列内容不变时返回上一次的同一个数组；
 *  - `subscribe(cb)` 同时订阅 `queue.subscribe` 与 i18n 变化。
 *
 * 停止语义：图片任务 = 中断 fetch；视频任务 = 停止等待（平台侧任务可能仍
 * 在生成，界面用悬停详情与停止态文案如实说明）。`onStop` 调 `queue.cancel(id)`
 * 并等状态离开 running；超时返回 false 让宿主显示「无法停止」。
 */
import { queue, type JobRecord, type JobStatus } from './queue.ts'
import { getLocaleTag, subscribeI18n, t } from './i18n.ts'
import { openPanelPage } from './nav-bus.ts'

export type StudioActivityStatus = 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive'

export interface StudioActivityDetails {
  readonly title?: string | null
  readonly statusText?: string
  readonly description?: readonly string[]
}

export interface StudioActivityItem {
  readonly id: string
  readonly status: StudioActivityStatus
  readonly text: string
  readonly time?: number | string | null
  readonly action?: { readonly kind: 'goto'; readonly onClick: () => void }
  readonly onStop?: () => Promise<boolean>
  readonly details?: StudioActivityDetails
  readonly weight?: number
}

/** 面板/会话岛只展示最近 ~10 条，避免把整个历史塞进去。 */
export const MAX_ACTIVITY_ITEMS = 10
/** 停止等待上限：超过就返回 false（宿主显示「无法停止」）。 */
const STOP_TIMEOUT_MS = 30_000

let cachedItems: readonly StudioActivityItem[] = []
let cachedSignature = ''
const stopHandlers = new Map<string, () => Promise<boolean>>()

/** 点击活动行右上角箭头：打开影视工具到生图页（队列 dock 在那里）。 */
const openImageAction: { readonly kind: 'goto'; readonly onClick: () => void } = {
  kind: 'goto',
  onClick: () => {
    try {
      openPanelPage('image')
    } catch (error) {
      console.warn('[dsh-agnes-studio] open panel from activity failed:', error)
    }
  },
}

/** 把队列状态映射成会话活动状态。 */
export function mapJobStatus(status: JobStatus): StudioActivityStatus {
  switch (status) {
    case 'running': return 'running'
    case 'queued': return 'waiting'
    case 'done': return 'done'
    case 'failed': return 'failed'
    case 'canceled': return 'canceled'
    case 'interrupted': return 'failed'
    default: return 'failed'
  }
}

function kindLabel(job: JobRecord): string {
  return job.kind === 'video' ? t('视频') : t('图片')
}

function modelOf(job: JobRecord): string {
  const params = job.params as { model?: unknown } | undefined
  if (params !== null && params !== undefined && typeof params === 'object' && typeof params.model === 'string') {
    return params.model
  }
  return ''
}

function timeOf(job: JobRecord, status: StudioActivityStatus): number | undefined {
  const candidates = status === 'running'
    ? [job.startedAt, job.createdAt]
    : status === 'waiting'
      ? [job.createdAt]
      : [job.finishedAt, job.startedAt, job.createdAt]
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }
  return undefined
}

function stopJob(id: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let unsubscribe: (() => void) | undefined
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      try {
        unsubscribe?.()
      } catch { /* ignore */ }
      resolve(ok)
    }
    const check = (): void => {
      try {
        const job = queue.snapshot().find(candidate => candidate.id === id)
        // 任务消失了 / 已离开 running（canceled、done、failed…）都算停止流程结束。
        if (job === undefined || job.status !== 'running') finish(true)
      } catch (error) {
        console.warn('[dsh-agnes-studio] stop job check failed:', error)
        finish(false)
      }
    }
    try {
      unsubscribe = queue.subscribe(check)
      // 队列对视频只请求停止等待：平台侧任务可能仍在生成，这里如实等待本页状态。
      queue.cancel(id)
      check()
      if (!settled) {
        timer = setTimeout(() => { finish(false) }, STOP_TIMEOUT_MS)
      }
    } catch (error) {
      console.warn('[dsh-agnes-studio] queue.cancel failed:', error)
      finish(false)
    }
  })
}

function stopHandlerFor(id: string): () => Promise<boolean> {
  let handler = stopHandlers.get(id)
  if (handler === undefined) {
    handler = () => stopJob(id)
    stopHandlers.set(id, handler)
  }
  return handler
}

function buildItem(job: JobRecord): StudioActivityItem {
  const status = mapJobStatus(job.status)
  const active = status === 'running' || status === 'waiting'
  const kind = kindLabel(job)
  const label = typeof job.label === 'string' ? job.label.trim() : ''
  const text = label === '' ? kind : `${kind} · ${label}`
  const model = modelOf(job)

  const descriptions: string[] = []
  if (model !== '') descriptions.push(t('模型') + '：' + model)
  if (job.kind === 'video') {
    if (job.status === 'canceled') descriptions.push(t('已停止等待；平台侧任务可能仍在生成'))
    else if (status === 'running' || status === 'waiting' || job.canceling === true) {
      descriptions.push(t('停止只会停止等待，平台侧任务可能仍在生成'))
    }
  }
  if (typeof job.error === 'string' && job.error.trim() !== '') {
    descriptions.push(t('失败原因') + '：' + job.error.trim())
  }

  const details: StudioActivityDetails = {
    title: label === '' ? kind : label,
    ...(job.canceling === true
      ? { statusText: job.kind === 'video' ? t('正在停止等待（平台侧任务可能仍在生成）') : t('正在取消') }
      : {}),
    ...(descriptions.length > 0 ? { description: descriptions } : {}),
  }

  const item: StudioActivityItem = {
    id: job.id,
    status,
    text,
    time: timeOf(job, status),
    action: openImageAction,
    details,
    weight: 1,
  }
  if (!active) return item
  return { ...item, onStop: stopHandlerFor(job.id) }
}

function signatureOf(jobs: readonly JobRecord[]): string {
  const rows = jobs.map(job => [
    job.id,
    job.kind,
    job.status,
    job.canceling === true ? '1' : '0',
    job.label,
    job.createdAt ?? '',
    job.startedAt ?? '',
    job.finishedAt ?? '',
    job.error ?? '',
    modelOf(job),
  ].join('\u001f'))
  return getLocaleTag() + '\u001e' + rows.join('\u001d')
}

/** 读取当前队列投影（引用稳定：队列内容不变时返回同一对象）。 */
export function getActivitySnapshot(): readonly StudioActivityItem[] {
  try {
    const all = queue.snapshot()
    const recent = all.length > MAX_ACTIVITY_ITEMS ? all.slice(all.length - MAX_ACTIVITY_ITEMS) : all
    const signature = signatureOf(recent)
    if (signature === cachedSignature) return cachedItems
    cachedItems = recent.map(buildItem)
    cachedSignature = signature
    // 掉出最近窗口的任务不再需要停止回调缓存。
    const alive = new Set(recent.map(job => job.id))
    for (const id of [...stopHandlers.keys()]) {
      if (!alive.has(id)) stopHandlers.delete(id)
    }
    return cachedItems
  } catch (error) {
    console.warn('[dsh-agnes-studio] activity snapshot failed:', error)
    return cachedItems
  }
}

/** 订阅队列与界面语言变化；只有投影引用真的变了才通知监听者。 */
export function subscribeActivity(listener: () => void): () => void {
  if (typeof listener !== 'function') return () => {}
  let active = true
  const offs: Array<() => void> = []
  const onChange = (): void => {
    if (!active) return
    const previous = cachedItems
    getActivitySnapshot()
    if (cachedItems === previous) return
    try {
      listener()
    } catch (error) {
      console.warn('[dsh-agnes-studio] activity listener failed:', error)
    }
  }
  try {
    offs.push(queue.subscribe(onChange))
  } catch { /* ignore */ }
  try {
    offs.push(subscribeI18n(onChange))
  } catch { /* ignore */ }
  return () => {
    active = false
    for (const off of offs) {
      try {
        off()
      } catch { /* ignore */ }
    }
  }
}

/** `sessionPanelActivities` 的 `observe()` 返回的 ObservableSnapshot。 */
export const activityStore = {
  getSnapshot: getActivitySnapshot,
  subscribe: subscribeActivity,
}
