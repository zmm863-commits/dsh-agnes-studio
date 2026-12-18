/**
 * 1.4.0 · A10 长任务完成提醒。
 *
 * 队列任务跑完时用户常常已经切去聊天或别的页面 —— 这里在**不随面板卸载**的
 * 座位层（seat.tsx）订阅 `queue.subscribe`，记录上一份快照，只在任务从
 * `running` / `queued` 变成 `done` / `failed` 且（面板不可见 或 页面被切到后台）
 * 时提醒一次：
 *   1. 优先浏览器 Notification（需要用户授权；设置页有申请按钮）；
 *   2. 不可用 / 未授权时回退：document.title 前缀（✓ / ●）+ WebAudio 提示音。
 *
 * 同一 job.id 只提醒一次；排队本身不提醒。设置（完成 / 失败开关、声音开关）
 * 存 localStorage，设置页的「任务提醒」卡读写这里。
 */
import { getPanelState, subscribePanelState } from './panel-state.ts'
import { queue, type JobRecord, type JobStatus } from './queue.ts'
import { t } from './i18n.ts'

/** 任务提醒设置。 */
export interface TaskNotificationSettings {
  /** 任务成功时提醒。 */
  onDone: boolean
  /** 任务失败时提醒。 */
  onFailed: boolean
  /** 提示音（回退路径的 WebAudio；系统通知时也作为 silent 开关）。 */
  sound: boolean
}

/** localStorage 键。 */
export const NOTIFY_SETTINGS_KEY = 'agnes-task-notify'

const DEFAULT_SETTINGS: TaskNotificationSettings = { onDone: true, onFailed: true, sound: true }

function readSettings(): TaskNotificationSettings {
  try {
    const raw = localStorage.getItem(NOTIFY_SETTINGS_KEY)
    if (raw === null) return { ...DEFAULT_SETTINGS }
    const data = JSON.parse(raw) as Partial<TaskNotificationSettings> | null
    if (data === null || typeof data !== 'object') return { ...DEFAULT_SETTINGS }
    return {
      onDone: data.onDone !== false,
      onFailed: data.onFailed !== false,
      sound: data.sound !== false,
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

let settings: TaskNotificationSettings = readSettings()
const settingsListeners = new Set<() => void>()

/** 当前设置快照。 */
export function getNotificationSettings(): TaskNotificationSettings {
  return { ...settings }
}

/** 订阅设置变化。 */
export function subscribeNotificationSettings(fn: () => void): () => void {
  settingsListeners.add(fn)
  return () => { settingsListeners.delete(fn) }
}

/**
 * 更新设置并落盘（局部更新）。
 * @param patch - 要改的开关。
 * @returns 更新后的完整设置。
 */
export function setNotificationSettings(patch: Partial<TaskNotificationSettings>): TaskNotificationSettings {
  settings = {
    onDone: patch.onDone ?? settings.onDone,
    onFailed: patch.onFailed ?? settings.onFailed,
    sound: patch.sound ?? settings.sound,
  }
  try {
    localStorage.setItem(NOTIFY_SETTINGS_KEY, JSON.stringify(settings))
  } catch { /* 隐私模式：仅本次会话生效 */ }
  for (const listener of [...settingsListeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[dsh-agnes-studio] notification settings listener failed:', error)
    }
  }
  return { ...settings }
}

/** 浏览器通知权限状态；环境不支持时返回 'unsupported'。 */
export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

/** 读当前通知权限（不弹授权框）。 */
export function getNotificationPermission(): NotificationPermissionState {
  try {
    if (typeof Notification !== 'function') return 'unsupported'
    const value = Notification.permission
    if (value === 'granted' || value === 'denied' || value === 'default') return value
    return 'default'
  } catch {
    return 'unsupported'
  }
}

/**
 * 请求浏览器通知权限（必须由用户点击触发）。
 * @returns 请求后的权限状态。
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (getNotificationPermission() === 'unsupported') return 'unsupported'
  try {
    const maybe = Notification.requestPermission()
    const result = typeof (maybe as Promise<NotificationPermission> | undefined)?.then === 'function'
      ? await maybe
      : await new Promise<NotificationPermission>((resolve) => {
          try {
            Notification.requestPermission((value: NotificationPermission) => resolve(value))
          } catch {
            resolve(getNotificationPermission() === 'unsupported' ? 'denied' : (Notification.permission as NotificationPermission))
          }
        })
    if (result === 'granted' || result === 'denied' || result === 'default') return result
    return getNotificationPermission()
  } catch {
    return getNotificationPermission()
  }
}

// ── 回退：标题角标 + WebAudio 提示音 ────────────────────────────────────────

let titleBase: string | null = null
let audioContext: AudioContext | null = null

/** 在 document.title 前加 ✓ / ● 角标（保留原标题，重复调用不叠加前缀）。 */
export function setTaskTitleBadge(mark: '✓' | '●'): void {
  if (typeof document === 'undefined') return
  if (titleBase === null) titleBase = document.title
  document.title = `${mark} ${titleBase}`
}

/** 清除标题角标（用户回到页面 / 打开面板时调用）。 */
export function clearTaskTitleBadge(): void {
  if (typeof document === 'undefined') return
  if (titleBase === null) return
  document.title = titleBase
  titleBase = null
}

function audioCtor(): typeof AudioContext | null {
  try {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
    return w.AudioContext ?? w.webkitAudioContext ?? null
  } catch {
    return null
  }
}

/**
 * 播放一段短提示音（success 上行两音，失败下行一音）。任何环境限制都静默忽略。
 * @param kind - 'done' | 'failed'
 */
export function playNotificationTone(kind: 'done' | 'failed'): void {
  try {
    if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') {
      const Ctor = audioCtor()
      if (Ctor === null) return
    }
    const Ctor = audioCtor()
    if (Ctor === null) return
    if (audioContext === null) audioContext = new Ctor()
    const ctx = audioContext
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const now = ctx.currentTime
    const tones: Array<{ freq: number; at: number; dur: number }> = kind === 'done'
      ? [{ freq: 880, at: 0, dur: 0.12 }, { freq: 1174.66, at: 0.14, dur: 0.16 }]
      : [{ freq: 329.63, at: 0, dur: 0.24 }]
    for (const tone of tones) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = tone.freq
      gain.gain.setValueAtTime(0.0001, now + tone.at)
      gain.gain.exponentialRampToValueAtTime(0.12, now + tone.at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.at + tone.dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + tone.at)
      osc.stop(now + tone.at + tone.dur + 0.02)
    }
  } catch { /* 无音频设备 / 自动播放被拦：静默 */ }
}

// ── 系统通知 ───────────────────────────────────────────────────────────────

function showSystemNotification(job: JobRecord): boolean {
  const permission = getNotificationPermission()
  if (permission !== 'granted') return false
  try {
    const title = job.status === 'done' ? t('任务完成') : t('任务失败')
    const head = t(job.kind === 'video' ? '视频任务' : '图片任务')
    const detail = job.status === 'failed' && (job.error ?? '') !== ''
      ? `${job.label} · ${job.error}`
      : job.label
    const notification = new Notification(title, {
      body: `${head}：${detail}`.slice(0, 200),
      tag: `agnes-job-${job.id}`,
      silent: !settings.sound,
    })
    notification.onclick = () => {
      try {
        window.focus()
        notification.close()
      } catch { /* ignore */ }
    }
    return true
  } catch {
    return false
  }
}

/**
 * 对一个刚刚从 running/queued 变为 done/failed 的任务发出提醒。
 * 优先系统通知；不可用 / 未授权时回退标题角标 + 提示音。
 * @param job - 刚结束的任务。
 */
export function notifyTaskFinished(job: JobRecord): void {
  if (job.status !== 'done' && job.status !== 'failed') return
  const current = getNotificationSettings()
  if (job.status === 'done' && !current.onDone) return
  if (job.status === 'failed' && !current.onFailed) return
  if (showSystemNotification(job)) return
  setTaskTitleBadge(job.status === 'done' ? '✓' : '●')
  if (current.sound) playNotificationTone(job.status === 'done' ? 'done' : 'failed')
}

/**
 * 安装队列监听（seat.tsx 调用；不随 Panel 卸载）。
 *
 * @returns 卸载函数：取消队列订阅与窗口/面板监听。
 */
export function installTaskNotifications(): () => void {
  const previous = new Map<string, JobStatus>()
  const notified = new Set<string>()
  const rememberNotified = (id: string): void => {
    notified.add(id)
    // 防止长时间运行后无限增长：只保留最近 500 个 id（旧任务不会再被重放）。
    if (notified.size > 500) {
      const first = notified.values().next().value
      if (typeof first === 'string') notified.delete(first)
    }
  }
  const seed = (): void => {
    for (const job of queue.snapshot()) previous.set(job.id, job.status)
  }
  seed()

  const handleSnapshot = (): void => {
    let snapshot: JobRecord[]
    try {
      snapshot = queue.snapshot()
    } catch {
      return
    }
    const alive = new Set<string>()
    for (const job of snapshot) {
      alive.add(job.id)
      const prev = previous.get(job.id)
      previous.set(job.id, job.status)
      if (prev !== 'running' && prev !== 'queued') continue
      if (job.status !== 'done' && job.status !== 'failed') continue
      if (notified.has(job.id)) continue
      const panelOpen = getPanelState().open
      const pageHidden = typeof document !== 'undefined' && document.hidden === true
      if (panelOpen && !pageHidden) continue
      rememberNotified(job.id)
      notifyTaskFinished(job)
    }
    for (const id of [...previous.keys()]) {
      if (!alive.has(id)) previous.delete(id)
    }
  }

  const unsubscribeQueue = queue.subscribe(handleSnapshot)

  // 用户回到页面 / 打开面板时清掉标题角标。
  const onFocus = (): void => { clearTaskTitleBadge() }
  const onVisibility = (): void => {
    if (typeof document !== 'undefined' && !document.hidden) clearTaskTitleBadge()
  }
  const unsubscribePanel = subscribePanelState(() => {
    if (getPanelState().open) clearTaskTitleBadge()
  })
  try {
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
  } catch { /* ignore */ }

  return () => {
    try { unsubscribeQueue() } catch { /* ignore */ }
    try { unsubscribePanel() } catch { /* ignore */ }
    try {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    } catch { /* ignore */ }
  }
}

/** 测试用：重新从 localStorage 读设置。 */
export function reloadNotificationSettings(): TaskNotificationSettings {
  settings = readSettings()
  return { ...settings }
}
