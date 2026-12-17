/**
 * 「有更新」徽标（客户端）—— 面板标题栏 + 插件详情页各一处。
 *
 * 【数据从哪来】宿主的 `GET /agnes-studio/api/update-check`。npm 查询在宿主侧
 * 做（24h 一次、5s 超时、失败静默），这个模块只读本机接口，所以刷新页面是
 * 零外网成本的；拿不到 / 没有更新就**什么都不显示**，绝不打扰用户。
 *
 * 【为什么用原生 DOM 而不是纯 React】
 *  - 标题栏 `.agnes-titlebar` 由 panel-chrome.tsx 渲染，本模块改不了那个文件，
 *    只能像侧边栏入口那样「自愈式插入」：MutationObserver 发现节点被 React
 *    重渲染掉就补回去（与 src/client/index.ts 里 sidebar entry 的做法一致）。
 *  - 徽标本体做成一个可复用的原生节点，React 侧只需要一个 <span> 占位 +
 *    useEffect 挂进去，两处共用同一份 DOM 构建逻辑，样式只写一遍。
 *
 * 【为什么可以安全地往 React 管理的节点里塞东西】React 只会增删**自己创建**的
 * 节点，不会清理陌生兄弟节点；被清掉时我们的 observer 会立刻补回。
 */
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t, useI18n, getLocaleTag } from './i18n.ts'

/** 宿主更新检查接口的响应形状（与 src/update-check.ts 的 UpdateCheckView 对齐）。 */
export interface UpdateInfo {
  current: string
  latest: string | null
  hasUpdate: boolean
  checkedAt: number
  changelogHead: string
  command: string
  changelogNote: string
  /** 是否支持宿主一键更新（老宿主没这个字段时按 false 处理，只展示可复制的命令）。 */
  canUpdate?: boolean
  /** 这次更新信息来自哪条检查通道。 */
  channel?: 'registry' | 'npm'
}

/** npm 包页（「去 npm 看看」按钮的目标）。 */
const NPM_URL = 'https://www.npmjs.com/package/dsh-agnes-studio'

let inflight: Promise<UpdateInfo | null> | null = null

/**
 * 读一次更新信息；同一次页面生命周期内只请求一次。
 *
 * 失败一律返回 null —— 检查更新失败**不该**在界面上留任何痕迹。
 */
export function fetchUpdateInfo(): Promise<UpdateInfo | null> {
  if (inflight !== null) return inflight
  inflight = (async () => {
    try {
      const resp = await fetch('/agnes-studio/api/update-check', { headers: { accept: 'application/json' } })
      if (!resp.ok) return null
      const data = await resp.json() as Partial<UpdateInfo>
      if (typeof data !== 'object' || data === null || data.hasUpdate !== true) return null
      if (typeof data.latest !== 'string' || data.latest === '') return null
      return {
        current: String(data.current ?? ''),
        latest: data.latest,
        hasUpdate: true,
        checkedAt: Number(data.checkedAt ?? 0),
        changelogHead: String(data.changelogHead ?? ''),
        command: String(data.command ?? ''),
        changelogNote: String(data.changelogNote ?? ''),
        canUpdate: data.canUpdate === true,
        channel: data.channel === 'registry' ? 'registry' : 'npm',
      }
    } catch {
      return null
    }
  })()
  return inflight
}

/** 复制文字：优先 Clipboard API，不可用（非安全上下文）时退回 execCommand。 */
function copyText(text: string): boolean {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function button(label: string, onClick: () => void, primary = false): HTMLButtonElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = primary ? 'agnes-upd-btn agnes-upd-btn-primary' : 'agnes-upd-btn'
  el.textContent = label
  el.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    onClick()
  })
  return el
}

/**
 * 构建徽标节点：一个可点的 chip + 点开后的详情块（CHANGELOG 前几行 + 复制更新命令）。
 * @param info - 宿主返回的更新信息。
 * @returns 可直接插入 DOM 的容器（chip 常驻，详情默认隐藏）。
 */
export function buildUpdateBadge(info: UpdateInfo): HTMLElement {
  const wrap = document.createElement('span')
  wrap.className = 'agnes-upd'
  wrap.dataset.dshAgnesUpdate = ''

  const chip = document.createElement('button')
  chip.type = 'button'
  chip.className = 'agnes-upd-chip'
  chip.title = t('dsh-agnes-studio {0} → {1}（点击查看更新内容）', [info.current, info.latest])
  chip.textContent = t('{0} 可用', [info.latest])

  const detail = document.createElement('span')
  detail.className = 'agnes-upd-detail'
  detail.hidden = true

  const body = document.createElement('span')
  body.className = 'agnes-upd-body'

  const title = document.createElement('span')
  title.className = 'agnes-upd-title'
  title.textContent = t('更新到 dsh-agnes-studio {0}（当前 {1}）', [info.latest, info.current])
  body.appendChild(title)

  const pre = document.createElement('pre')
  pre.className = 'agnes-upd-changelog'
  // CHANGELOG.md 不在发布包里，读不到时给一句兜底说明，不留空白框。
  pre.textContent = info.changelogHead.trim() !== ''
    ? info.changelogHead
    : info.changelogNote || t('完整更新记录见 npm 页面。')
  body.appendChild(pre)

  const actions = document.createElement('span')
  actions.className = 'agnes-upd-actions'

  // 服务端状态行：更新进度 / 成功 / 错误都写在这里（aria-live 让读屏也能听到）。
  const status = document.createElement('span')
  status.className = 'agnes-upd-status'
  status.setAttribute('aria-live', 'polite')

  let applying = false
  let applied = false

  // 只有宿主明确回报「走 pluginManager registry 一键更新」时才给按钮；
  // 老宿主 / npm 兜底通道没有 update-apply 能力，保持原有的复制命令路径。
  let applyBtn: HTMLButtonElement | null = null
  const runApply = async (): Promise<void> => {
    const btn = applyBtn
    if (btn === null || applying || applied) return
    applying = true
    btn.disabled = true
    btn.textContent = t('更新中…')
    status.textContent = t('正在更新，请稍候…')
    try {
      const resp = await fetch('/agnes-studio/api/update-apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ version: info.latest }),
      })
      let payload: { ok?: unknown; error?: unknown; message?: unknown } = {}
      try {
        payload = await resp.json() as typeof payload
      } catch {
        payload = {}
      }
      if (resp.ok && payload.ok === true) {
        applied = true
        btn.textContent = t('已更新，刷新页面后生效')
        btn.disabled = true
        status.textContent = t('已更新，刷新页面后生效')
        chip.textContent = t('已更新 · 刷新页面')
        chip.title = t('dsh-agnes-studio 已更新到 {0}，刷新页面后生效', [info.latest])
        applying = false
        return
      }
      const rawError = typeof payload.error === 'string' ? payload.error.trim() : ''
      if (resp.status === 404 || resp.status === 501) {
        // 宿主没有一键更新路由/服务：降级为不可点，并提示改用手动更新命令。
        btn.disabled = true
        btn.textContent = t('请手动更新')
        status.textContent = rawError !== '' ? rawError : t('当前宿主不支持一键更新，请复制更新命令手动更新。')
        applying = false
        return
      }
      status.textContent = rawError !== '' ? rawError : t('更新失败（HTTP {0}）', [resp.status])
      btn.disabled = false
      btn.textContent = t('重试更新')
      applying = false
    } catch (error) {
      status.textContent = t('更新失败：{0}', [error instanceof Error ? error.message : String(error)])
      btn.disabled = false
      btn.textContent = t('重试更新')
      applying = false
    }
  }
  if (info.canUpdate === true) {
    applyBtn = button(t('一键更新'), () => { void runApply() }, true)
    applyBtn.className = 'agnes-upd-btn agnes-upd-btn-primary agnes-upd-apply'
    actions.appendChild(applyBtn)
  }

  const copied = button(t('复制更新命令'), () => {
    const ok = copyText(info.command || 'dsh plugin add dsh-agnes-studio@latest')
    copied.textContent = ok ? t('已复制 ✓') : t('复制失败')
    copied.classList.toggle('agnes-upd-btn-primary', ok)
    window.setTimeout(() => {
      copied.textContent = t('复制更新命令')
      copied.classList.remove('agnes-upd-btn-primary')
    }, 2000)
  }, applyBtn === null)
  actions.appendChild(copied)

  const link = document.createElement('a')
  link.className = 'agnes-upd-btn'
  link.href = NPM_URL
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = t('去 npm 看看')
  actions.appendChild(link)

  const cmd = document.createElement('code')
  cmd.className = 'agnes-upd-cmd'
  cmd.textContent = info.command || 'dsh plugin add dsh-agnes-studio@latest'
  actions.appendChild(cmd)

  body.appendChild(actions)
  body.appendChild(status)
  detail.appendChild(body)

  const toggle = (): void => {
    detail.hidden = !detail.hidden
    chip.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true')
  }
  chip.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    toggle()
  })

  wrap.appendChild(chip)
  wrap.appendChild(detail)
  return wrap
}

// ─── 插件详情页徽标（plugins.detail.badge）──────────────────────────────

/** 槽位注册表的最小结构面（不 import dsh-client-ui-slots，避免新增依赖）。 */
interface SlotsServiceLike {
  inject(name: string, register: () => unknown): unknown
  register(spec: Record<string, unknown>, component: unknown): unknown
}

/** 详情页槽位给到的 subject（见 dsh-client-ui-plugin-manager 的 slot-contract）。 */
interface PluginSubject {
  kind?: string
  pkg?: { name?: string }
}

/**
 * 徽标组件：**有更新才渲染**占位节点，挂载后把原生徽标塞进去。
 *
 * 「没更新就不占位」是有意的：设置页的包装层用 `:empty` 收起自己，
 * 若这里永远渲染一个空 <span>，那行就会一直留着一条空白。
 */
export function UpdateBadgeSlot(props: { subject?: PluginSubject } & Record<string, unknown>): unknown {
  useI18n()
  const subject = props.subject
  const mine = subject?.pkg?.name === 'dsh-agnes-studio'
  const info = useUpdateInfo(mine)
  const ref = useRef(null)
  const locale = getLocaleTag()

  useEffect(() => {
    const host = ref.current
    if (!mine || info === null || host === null || host === undefined) return
    const badge = buildUpdateBadge(info)
    host.appendChild(badge)
    return () => { badge.remove() }
  }, [mine, info, locale])

  if (!mine || info === null) return null
  return createElement('span', { ref, className: 'agnes-upd-slot' })
}

/**
 * 一次页面生命周期内的更新信息（并发调用共享同一个请求）。
 * @param enabled - false 时直接不发请求（例如详情页不是本插件）。
 */
function useUpdateInfo(enabled: boolean): UpdateInfo | null {
  const [info, setInfo] = useState(null)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void fetchUpdateInfo().then((value) => { if (!cancelled) setInfo(value) })
    return () => { cancelled = true }
  }, [enabled])
  return info
}

/**
 * 把徽标注册进 `plugins.detail.badge`（插件详情页标题旁）。
 *
 * ⚠ 需要**客户端**的 `ctx`，而 ctx 只在插件 client 入口的 `apply(ctx)` 里可得。
 * 本模块拿不到它，所以导出这个函数，由 `src/client/index.ts` 的 apply 调用：
 *
 * ```ts
 * import { registerUpdateBadgeSlot } from './update-badge.tsx'
 * // apply(ctx) 内，注册 slot 的位置加一行：
 * registerUpdateBadgeSlot(ctx)
 * ```
 *
 * 注册失败只告警：徽标少一个位置，绝不能影响面板本身。
 */
export function registerUpdateBadgeSlot(ctx: unknown): void {
  try {
    const slots = (ctx as { slots?: SlotsServiceLike } | undefined)?.slots
    if (slots === undefined || typeof slots.inject !== 'function') return
    slots.inject('plugins.detail.badge', () => slots.register(
      { name: 'plugins.detail.badge', id: 'agnes-studio-update' },
      UpdateBadgeSlot,
    ))
  } catch (error) {
    console.warn('[dsh-agnes-studio] 插件详情页徽标注册失败（不影响面板）:', error)
  }
}

// ─── 面板标题栏徽标 ──────────────────────────────────────────────────────

let titlebarInstalled = false

/**
 * 往面板标题栏塞一枚「x.y.z 可用」，紧跟当前版本号之后。
 *
 * 幂等：重复调用只装一次；节点被 React 重渲染掉时由 MutationObserver 补回。
 * 没有更新 / 接口失败 → 不装，也不留空占位。
 */
export function installTitlebarBadge(): void {
  if (typeof document === 'undefined' || titlebarInstalled) return
  titlebarInstalled = true

  let disposed = false
  let badge: HTMLElement | null = null

  const place = (): void => {
    if (disposed || badge === null) return
    if (badge.isConnected) return
    const bar = document.querySelector<HTMLElement>('.agnes-titlebar')
    if (bar === null) return
    const anchor = bar.querySelector<HTMLElement>('.agnes-badge-version')
    if (anchor !== null && anchor.parentElement === bar) {
      anchor.insertAdjacentElement('afterend', badge)
    } else {
      bar.appendChild(badge)
    }
  }

  void fetchUpdateInfo().then((info) => {
    if (disposed || info === null) return
    badge = buildUpdateBadge(info)
    place()
    // 补插用**低频轮询**而不是 MutationObserver：面板外还有整个 DSH 聊天界面，
    // 观察 document.body + subtree 会把每一次消息渲染都算进来（侧栏入口当年就是
    // 因为这个改成只观察自己那一列的）。1.5s 一次 querySelector 的代价可以忽略，
    // 而徽标只在「面板被关掉再打开」时才需要重新插入。
    const timer = window.setInterval(() => {
      if (disposed) {
        window.clearInterval(timer)
        return
      }
      if (badge !== null && badge.isConnected) return
      place()
    }, 1500)
    window.addEventListener('pagehide', () => {
      disposed = true
      window.clearInterval(timer)
      badge?.remove()
    }, { once: true })
  })
}

/**
 * 设置页里的徽标挂载点（React 侧入口）。
 *
 * `plugins.detail.badge` 需要 client ctx 才能注册，在那行集成落地之前，
 * 设置页这处保证用户仍然看得到「有更新」+复制更新命令。
 */
export function UpdateBadgeMount(): unknown {
  useI18n()
  const info = useUpdateInfo(true)
  const ref = useRef(null)
  const locale = getLocaleTag()

  useEffect(() => {
    const host = ref.current
    if (info === null || host === null || host === undefined) return
    const badge = buildUpdateBadge(info)
    host.appendChild(badge)
    return () => { badge.remove() }
  }, [info, locale])

  if (info === null) return null
  return createElement('span', { ref, className: 'agnes-upd-slot' })
}
