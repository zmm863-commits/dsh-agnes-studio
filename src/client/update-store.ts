/**
 * 1.4.0 · A5 更新状态共享 store。
 *
 * 面板顶条（panel-chrome 的 TitlebarUpdateChip）、插件详情页徽标 / 设置页徽标
 * （update-badge.tsx）以及侧栏入口小圆点（P5 在 index.ts 接入）共用同一份
 * `/agnes-studio/api/update-check` 结果，避免多处各自请求、状态互相矛盾。
 *
 * 对外 API：
 *  - getUpdateInfo(): UpdateInfo | null —— 当前缓存（null = 还没查过 / 失败）
 *  - subscribeUpdateInfo(fn): () => void —— 状态变化订阅（含 dismiss / applied）
 *  - refreshUpdateInfo(force?): Promise<UpdateInfo | null> —— 拉一次（同页只查一次，
 *    force=true 强制重查；并发调用共享同一个 in-flight Promise）
 *  - dismissUpdate(): void —— 「稍后」忽略本次会话（写 sessionStorage；hasUpdate 置 false，
 *    侧栏圆点/顶条 chip 读 store 即自动隐藏）
 *  - applyUpdateFromUi(): Promise<UpdateApplyOutcome> —— 一键更新（POST update-apply），
 *    成功后把 applied / application / restartRequired 写入 store
 *  - isUpdateReady(info?): boolean —— 是否该显示更新入口（hasUpdate 且未忽略）
 *
 * 组成字段沿用宿主 `/api/update-check` 的响应（UpdateCheckView），并额外记录
 * 客户端写入的 applied / dismissed / restartRequired / application / message。
 */
export interface UpdateInfo {
  current: string
  latest: string | null
  hasUpdate: boolean
  canUpdate?: boolean
  restartRequired?: boolean
  checkedAt?: number
  changelogHead?: string
  command?: string
  changelogNote?: string
  channel?: 'registry' | 'npm'
  /** 客户端状态：本轮已成功应用更新（等待重启或刷新）。 */
  applied?: boolean
  /** 客户端状态：用户点了「稍后」，本次会话不再提示。 */
  dismissed?: boolean
  /** update-apply 成功响应里的 application（applied / restart-required / …）。 */
  application?: string
  /** update-apply 成功响应里的 message。 */
  message?: string
}

/** 一键更新的结果（永不 reject：失败一律转成可读字段）。 */
export interface UpdateApplyOutcome {
  ok: boolean
  status: number
  error?: string
  message?: string
  restartRequired?: boolean
  application?: string
  /** 404 / 501：宿主没有一键更新路由或插件管理器服务。 */
  unsupported?: boolean
}

/** 「稍后」按版本记在 sessionStorage：刷新同一标签页仍忽略，重开标签页恢复。 */
const DISMISS_KEY = 'agnes-update-dismissed'

let info: UpdateInfo | null = null
let inflight: Promise<UpdateInfo | null> | null = null
let loadedOnce = false
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[dsh-agnes-studio] update listener failed:', error)
    }
  }
}

function readDismissedVersion(): string {
  try {
    return sessionStorage.getItem(DISMISS_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeDismissedVersion(version: string): void {
  try {
    sessionStorage.setItem(DISMISS_KEY, version)
  } catch { /* 隐私模式：仅本次内存生效 */ }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** 当前缓存的更新信息（可能为 null）。 */
export function getUpdateInfo(): UpdateInfo | null {
  return info
}

/** 订阅更新信息变化（dismiss / applied / 新检查结果都会通知）。 */
export function subscribeUpdateInfo(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/**
 * 直接写入 store（保留旧名 setUpdInfo，供测试 / 手工注入）。
 * @param next - 新快照。
 */
export function setUpdInfo(next: UpdateInfo | null): void {
  info = next
  notify()
}

/** 是否应该显示更新提示（有更新且没有被「稍后」忽略）。 */
export function isUpdateReady(input?: UpdateInfo | null): boolean {
  const target = input === undefined ? info : input
  return target !== null && target.hasUpdate === true && target.dismissed !== true
}

function parseUpdateInfo(raw: unknown): UpdateInfo | null {
  const data = asRecord(raw)
  if (typeof data.hasUpdate !== 'boolean') return null
  const latest = typeof data.latest === 'string' && data.latest !== '' ? data.latest : null
  if (typeof data.current !== 'string' || data.current === '') return null
  return {
    current: data.current,
    latest,
    hasUpdate: data.hasUpdate === true && latest !== null,
    canUpdate: data.canUpdate === true,
    checkedAt: Number(data.checkedAt ?? 0),
    changelogHead: typeof data.changelogHead === 'string' ? data.changelogHead : '',
    command: typeof data.command === 'string' ? data.command : '',
    changelogNote: typeof data.changelogNote === 'string' ? data.changelogNote : '',
    channel: data.channel === 'registry' ? 'registry' : 'npm',
  }
}

/**
 * 拉取一次更新信息。
 *
 * 同一页面生命周期内默认只请求一次（与旧 update-badge 的 in-flight 缓存同口径）；
 * 失败静默返回 null（更新检查是锦上添花，界面不留痕迹）。
 * @param force - true 时忽略已加载缓存重新请求。
 */
export async function refreshUpdateInfo(force = false): Promise<UpdateInfo | null> {
  if (!force && loadedOnce && info !== null) return info
  if (inflight !== null) return inflight
  inflight = (async () => {
    try {
      const resp = await fetch('/agnes-studio/api/update-check', {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
      })
      if (!resp.ok) return info
      const parsed = parseUpdateInfo(await resp.json())
      if (parsed === null) return info
      loadedOnce = true
      const previous = info
      // 已应用的更新：宿主清掉了旧检查结果，别用「无更新」覆盖掉「已更新 · 需重启」。
      if (previous !== null && previous.applied === true && parsed.hasUpdate === false) return previous
      const dismissed = readDismissedVersion()
      if (parsed.latest !== null && dismissed === parsed.latest) {
        parsed.hasUpdate = false
        parsed.dismissed = true
      }
      info = parsed
      notify()
      return info
    } catch {
      return info
    } finally {
      inflight = null
    }
  })()
  return inflight
}

/** 「稍后」：忽略本次会话（同一版本的更新不再提示）。 */
export function dismissUpdate(): void {
  if (info === null) return
  if (info.latest !== null) writeDismissedVersion(info.latest)
  info = { ...info, hasUpdate: false, dismissed: true }
  notify()
}

/** 应用成功后写入 store：清掉可更新态，保留「已更新」提示与重启要求。 */
export function markUpdateApplied(patch: {
  restartRequired?: boolean
  application?: string
  message?: string
  latest?: string | null
}): void {
  const base: UpdateInfo = info ?? {
    current: '',
    latest: patch.latest ?? null,
    hasUpdate: false,
  }
  const restart = patch.restartRequired === true || patch.application === 'restart-required'
  info = {
    ...base,
    latest: patch.latest ?? base.latest,
    hasUpdate: false,
    dismissed: false,
    applied: true,
    application: patch.application ?? (restart ? 'restart-required' : 'applied'),
    restartRequired: restart,
    message: patch.message ?? (restart ? '已更新，需完全重启 DSH 后生效' : '已更新，刷新页面后生效'),
  }
  notify()
}

/**
 * 一键更新（面板顶条 chip / 详情页徽标共用）。
 *
 * 前端不信任自己的版本号：请求体只带当前看到的最新版本作为 hint，宿主会重新
 * `listVersions()` 确认。任何失败都转成 `{ ok:false, error, status, unsupported? }`。
 */
export async function applyUpdateFromUi(): Promise<UpdateApplyOutcome> {
  const current = info
  const version = current?.latest ?? ''
  let resp: Response
  try {
    resp = await fetch('/agnes-studio/api/update-apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ version }),
    })
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  let payload: Record<string, unknown> = {}
  try {
    payload = asRecord(await resp.json())
  } catch {
    payload = {}
  }
  if (resp.ok && payload.ok === true) {
    const application = typeof payload.application === 'string' ? payload.application : ''
    const restartRequired = payload.restartRequired === true || application === 'restart-required'
    const latest = typeof payload.to === 'string' && payload.to !== '' ? payload.to : version
    const message = typeof payload.message === 'string' ? payload.message : ''
    markUpdateApplied({ restartRequired, application, message, latest })
    return {
      ok: true,
      status: resp.status,
      application: application === '' ? (restartRequired ? 'restart-required' : 'applied') : application,
      restartRequired,
      message,
    }
  }
  const rawError = typeof payload.error === 'string' ? payload.error.trim() : ''
  return {
    ok: false,
    status: resp.status,
    error: rawError !== '' ? rawError : `更新失败（HTTP ${resp.status}）`,
    unsupported: resp.status === 404 || resp.status === 501,
  }
}

/** 测试用：重置模块状态（不参与运行时逻辑）。 */
export function resetUpdateStoreForTests(): void {
  info = null
  inflight = null
  loadedOnce = false
  notify()
}
