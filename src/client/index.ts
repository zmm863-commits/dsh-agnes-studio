/**
 * dsh-agnes-studio client entry.
 *
 * Two pieces:
 *
 * 1. The **sidebar entry** — imperative, self-healing DOM injection (the shell
 *    owns that column and re-renders it, so a plain React mount would be
 *    evicted).
 * 2. The **panel seat** — registered as an occupant of `shell.overlay` so the
 *    slot runtime renders it. That is mandatory, not stylistic: the renderer
 *    host arrives through React context, so a tree mounted with our own
 *    `createRoot` can never render slot content.
 *    See seat.tsx.
 *
 * Registered through DSH's client module loader:
 *   window.__ModuleLoader__.load({ id, factory: (require) => ... })
 * Static imports below are inlined into this single bundle at build time —
 * a dynamic import() would resolve relative to the PAGE url, not this file.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { injectStyles } from './styles.ts'
import { registerUpdateBadgeSlot } from './update-badge.tsx'
import { AgnesNewSessionAction, AgnesPanelTrailing, AgnesWorkspaceHeaderAction, setStudioOpener } from './shell-slots.tsx'
import { queue } from './queue.ts'
import { AgnesDockPage, AgnesPanelIcon, AgnesSeat, SessionBridge, setDockCloser } from './seat.tsx'
import { hidePanel, isPanelVisible, subscribePanel, showPanel, togglePanel } from './panel-state.ts'
import {
  PANEL_KEY,
  PRODUCT_NAME,
  SIDEBAR_ICON,
  getMountMode,
  setMountMode,
  subscribeMountMode,
  type MountMode,
} from './panel-chrome.tsx'
import { setFileActionsContext } from './file-actions'
import { installI18n, subscribeI18n, t } from './i18n.ts'
import { AgnesImageToolView } from './tool-view.tsx'
import { activityStore } from './activity.ts'
import { registerImageContextMenu } from './context-menu.ts'
import { registerStudioCommand } from './commands.ts'
import { registerStudioShortcut } from './shortcuts.ts'
import { setWorkspaceStarter } from './workspace-sender.ts'
import { setFileDragActions } from './drag-image.tsx'
import { MEDIA_TAB_ID, MediaTabBody, setSidebarRight, setSidebarRightHost } from './sidebar-tab.tsx'
import { setColorScheme } from './theme-store.ts'
import { getUpdateInfo, refreshUpdateInfo, subscribeUpdateInfo } from './update-store.ts'

/** Required services. */
// sessions / uiConversation 是为了「从面板发起创作任务」：
// 槽位注册支持 inject(sessionId)，据此可以拿到该会话的 uiConversation.send。
//
// ⚠ 服务名以宿主实际注册的为准：DSH 0.2.x 里是 **uiConversation**，不是 conversation。
// 名字写错时 apply() 永远不会执行 —— 插件"装好了但侧边栏没有入口、点了没反应"，
// 而且控制台不报错（只是插件一直在等服务）。issue #7 的 P0-2 指的就是这类问题。
// 只硬性依赖 slots：它是插件注册浮层与入口的唯一必需服务。
// sessions / uiConversation 改为**运行时按需获取**（ctx.sessions / ctx.get(...)），
// 不写进 inject —— 服务名在 DSH 各版本间变过（conversation → uiConversation），
// 写错或该版本没有时，apply() 会被无限期挂起：入口与浮层都不注册、控制台无报错。
//
// `layout` 必须写进 inject：它是 ui-layout 通过 provide 暴露的服务，官方插件
// （open-in-app / sidebar / workspace）无一例外都在 inject 里声明了它，
// 只做 `ctx.layout` 属性访问拿不到 —— 2026-12-14 真机实测，
// 不声明时停靠模式恒报「layout service unavailable」并回滚浮层。
// 风险可控：ui-layout 是 DSH 核心 UI（必装），不是可选插件。
export const inject = ['slots', 'layout']

/** The slice of the client slot service this plugin uses. */
interface SlotService {
  inject: (name: string, register: () => unknown) => unknown
  register: (
    spec: {
      name: string
      /** list 槽（如 shell.overlay / sidebar.panellist）用 id 寻址。 */
      id?: string
      /**
       * keyed 槽（`main` 是 keyed）用 key 寻址，且必须与 sidebar.panellist 的
       * id 同名 —— 官方侧栏行点下去调的就是 layout.selectPanel(id)。
       */
      key?: string
      order?: number
      /** sidebar.panellist 的行标题；侧栏用 resolveSlotLabel 解析函数或字符串。 */
      label?: string | (() => string)
      children?: Record<string, { kind: string; scope?: string }>
      /** 槽位运行时会把 sessionId 传进来；返回的对象成为组件的 props。 */
      inject?: (sessionId: string) => Record<string, unknown>
    },
    component: unknown,
  ) => unknown
}

/** Slot this panel occupies. */
const SHELL_OVERLAY = 'shell.overlay'

/**
 * 会话作用域的 list 槽：我们在这里挂一个**无渲染**的占用者，
 * 只为拿 inject(sessionId)，把"往当前会话发消息"的能力发布给面板。
 * 会话头部真正的动作按钮不受影响（list 槽是叠加的，不是替换）。
 */
const SESSION_ACTIONS_SLOT = 'conversation.session.header.actions'

/**
 * 停靠模式才注册的两个槽（浮层模式一个都不注册 —— 这是「默认浮层行为与改造前
 * 完全一致」这条验收红线的实现基础）：
 *  - `main` 是 keyed 槽，key = PANEL_KEY；它就是 DSH 主区里「一个真正的页面」，
 *    页面本体由 seat.tsx 的 AgnesDockPage 承载（内容贴在它上面，见该文件头）。
 *  - `sidebar.panellist` 是 list 槽，id 必须与上面的 key 同名，否则侧栏行点下去
 *    `layout.selectPanel(id)` 会因为「main 里没有这个 key」直接抛错。
 */
const MAIN_SLOT = 'main'
const PANELLIST_SLOT = 'sidebar.panellist'
/** 侧栏图标行的排序：官方插件页 0、计划任务 10，我们排在其后。 */
const PANELLIST_ORDER = 20

/** 本插件用到的 ctx.layout 子集（只声明用得上的两个成员，见 ui-layout 的 ILayout）。 */
interface LayoutFace {
  selectPanel?: (id: string | null) => void
  panelInfo?: { getSnapshot?: () => { activePanelId?: string | null } }
}

// 侧栏入口图标（16px nav-icon 观感）已迁到 panel-chrome.tsx：浮层态的命令式
// 入口与停靠态的官方图标行要用同一枚图形，两处各写一份迟早会走样。

/**
 * 把一段文本发进指定会话。
 *
 * 走 `ctx.sessions.retain()`（ISessions 的公开面）拿会话作用域，
 * 再从它的 ctx 上取 conversation 服务 —— 旧实现用的 `sessions.binding(id)`
 * 在现行 ISessions 上并不存在，所以那条通道其实一直是空的。
 * 任何一步失败都只吞掉并告警：面板不能因为发不出去而崩。
 */
function sendIntoSession(ctx: ClientContext, sessionId: string, text: string): void {
  // 防御：历史上这里收到过 undefined（React 把 sender 当 updater 调用），
  // 一个类型判断就能把那条崩溃路径彻底关掉。
  if (typeof text !== 'string' || text.trim() === '') return
  const sessions = (ctx as unknown as {
    sessions?: {
      retain?: (id: string, options: { source: string }) => {
        binding?: { ctx?: { get?: (key: string) => unknown } }
        release?: () => void
      }
    }
  }).sessions
  if (typeof sessions?.retain !== 'function') {
    console.warn('[dsh-agnes-studio] sessions service unavailable; task not sent')
    return
  }
  let released = false
  try {
    const reference = sessions.retain(sessionId, { source: 'gateway' })
    try {
      const conversation = (reference.binding?.ctx?.get?.('uiConversation')
        ?? reference.binding?.ctx?.get?.('conversation')) as { send?: (t: string) => unknown } | undefined
      if (typeof conversation?.send === 'function') void conversation.send(text)
      else console.warn('[dsh-agnes-studio] uiConversation service unavailable; task not sent')
    } finally {
      reference.release?.()
      released = true
    }
  } catch (error) {
    console.warn('[dsh-agnes-studio] failed to send task into session:', error)
  } finally {
    if (!released) { /* nothing else to release */ }
  }
}

/**
 * 1.4.0 可选官方服务接入的公共护栏：
 * `ctx.inject([...], onReady)` 等服务就绪后注册；服务缺失时回调不执行（不挂起、
 * 不抛错），回调自身或子 fiber 的异常也一律吞成告警。
 * 所有依赖都不写进顶层 inject：可选服务缺失不能拖住整个插件。
 * @param ctx - 客户端根上下文。
 * @param services - 需要的官方服务名。
 * @param label - 告警里的功能名。
 * @param onReady - 服务就绪后的注册回调（scope 上可直接取服务）。
 */
function injectSafely(
  ctx: ClientContext,
  services: string[],
  label: string,
  onReady: (scope: Record<string, any>) => void,
): void {
  try {
    const inject = (ctx as unknown as {
      inject?: (deps: string[], callback: (scope: Record<string, any>) => void) => unknown
    }).inject
    if (typeof inject !== 'function') return
    const fiber = inject.call(ctx, services, (scope: Record<string, any>) => {
      try {
        onReady(scope)
      } catch (error) {
        console.warn('[dsh-agnes-studio] ' + label + ' registration failed:', error)
      }
    })
    // 子 fiber 启动失败（声明冲突等）也不该冒泡成未处理的 rejection。
    try {
      if (fiber !== null && typeof fiber === 'object' && typeof (fiber as PromiseLike<unknown>).then === 'function') {
        (fiber as PromiseLike<unknown>).then(undefined, (error: unknown) => {
          console.warn('[dsh-agnes-studio] ' + label + ' injection failed:', error)
        })
      }
    } catch { /* thenable 形状异常：忽略 */ }
  } catch (error) {
    console.warn('[dsh-agnes-studio] ' + label + ' unavailable:', error)
  }
}

/**
 * 在注入作用域里登记一个 effect（拿不到 scope.effect 的降级环境直接执行一次）。
 * @param scope - `ctx.inject` 给出的子作用域。
 * @param label - effect 标签。
 * @param fn - effect 体（可返回清理函数）。
 */
function scopeEffect(scope: Record<string, any>, label: string, fn: () => unknown): void {
  try {
    if (scope !== null && typeof scope === 'object' && typeof scope.effect === 'function') {
      scope.effect(fn, label)
      return
    }
    fn()
  } catch (error) {
    console.warn('[dsh-agnes-studio] ' + label + ' failed:', error)
  }
}

/**
 * Register the panel seat, then mount the sidebar entry that toggles it.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  setFileActionsContext(ctx)
  // 右侧栏 tab 正文运行时按需取 sidebarRight（与 file-actions 同一个模式）。
  setSidebarRightHost(ctx)
  // 界面语言跟随 DSH：注册词典并订阅 locale 变化。拿不到 locale 服务时静默保持
  // 中文（离线冒烟 / 精简 profile），绝不因它抛错或阻塞面板。
  ctx.effect(() => installI18n(ctx), 'dsh-agnes-studio: i18n')
  // Styles must exist before the entry row is placed (its own class names).
  injectStyles()

  // 插件详情页标题旁的「x.y.z 可用」徽标。注册函数内部已 try/catch 并判空，
  // 拿不到 slots 只 warn，不会影响面板本身。
  registerUpdateBadgeSlot(ctx)

  const slots = (ctx as unknown as { slots: SlotService }).slots

  // ── 1.4.0 · DSH 官方能力接入（全部可选服务，防御式）──────────────────
  // 以下依赖都不进顶层 inject（smoke 断言锁死 ['slots','layout']，且可选服务
  // 缺失不能让 apply 挂起）：`ctx.inject` 等服务就绪后再注册；服务缺失时回调
  // 静默不执行，服务重启时自动重跑。回调内任何异常只告警，绝不让 apply 抛错。

  // B10 · 主题跟随：ctx.theme → theme-store → panel.tsx 的 data-ag-theme。
  injectSafely(ctx, ['theme'], 'theme', (scope) => {
    const applySnapshot = (snapshot: unknown): void => {
      const scheme = (snapshot as { active?: { colorScheme?: unknown } } | null | undefined)?.active?.colorScheme
      if (scheme === 'light' || scheme === 'dark') setColorScheme(scheme)
    }
    try {
      const theme = scope.theme as { getTheme?: () => unknown } | undefined
      if (typeof theme?.getTheme === 'function') applySnapshot(theme.getTheme())
    } catch (error) {
      console.warn('[dsh-agnes-studio] reading initial theme failed:', error)
    }
    scopeEffect(scope, 'dsh-agnes-studio: theme change', () => {
      if (typeof scope.on !== 'function') return undefined
      const dispose = scope.on('theme/change', (snapshot: unknown) => {
        try {
          applySnapshot(snapshot)
        } catch (error) {
          console.warn('[dsh-agnes-studio] theme change failed:', error)
        }
      })
      return typeof dispose === 'function' ? dispose : undefined
    })
  })

  // B2 · 会话面板活动源：生成队列 → 会话面板 / 会话岛「影视生成」。
  injectSafely(ctx, ['sessionPanelActivities'], 'session panel activity', (scope) => {
    const activities = scope.sessionPanelActivities as { register?: (activity: unknown) => unknown } | undefined
    const registerActivity = activities !== undefined && typeof activities.register === 'function'
      ? activities.register.bind(activities)
      : undefined
    if (registerActivity === undefined) return
    scopeEffect(scope, 'dsh-agnes-studio: activity', () => registerActivity({
      id: 'agnes-studio',
      order: 350,
      title: () => t('影视生成'),
      observe: () => activityStore,
    }))
  })

  // B3 · 聊天图片右键菜单：图生图 / 作为视频首帧。
  injectSafely(ctx, ['contextMenus'], 'image context menu', (scope) => {
    scopeEffect(scope, 'dsh-agnes-studio: image context menu', () => registerImageContextMenu(scope.contextMenus))
  })

  // B4 · /studio 斜杠命令：17 个页面选择器。
  injectSafely(ctx, ['commandUi'], 'studio command', (scope) => {
    scopeEffect(scope, 'dsh-agnes-studio: studio command', () => registerStudioCommand(scope.commandUi))
  })

  // B5 · 全局快捷键：studio.toggle 打开/关闭面板（冲突自动跳过）。
  injectSafely(ctx, ['shortcuts'], 'studio shortcut', (scope) => {
    scopeEffect(scope, 'dsh-agnes-studio: studio shortcut', () => registerStudioShortcut(scope.shortcuts, togglePanel))
  })

  // B6 · 无会话发送出口：uiWorkspace.startSession 把提示词放进新会话草稿。
  injectSafely(ctx, ['uiWorkspace'], 'workspace sender', (scope) => {
    scopeEffect(scope, 'dsh-agnes-studio: workspace sender', () => setWorkspaceStarter(scope.uiWorkspace))
  })

  // B8 · 产物图可拖拽：fileDrag.actions 交给 AgnesImage（缺 DraggableImage 回退 img）。
  injectSafely(ctx, ['fileDrag'], 'file drag', (scope) => {
    scopeEffect(scope, 'dsh-agnes-studio: file drag', () => {
      setFileDragActions((scope.fileDrag as { actions?: unknown } | undefined)?.actions)
      return () => { setFileDragActions(undefined) }
    })
  })

  // B9 · 右侧栏产物查看：tab 类型 + keyed 正文；openContent 走 sidebarRight 服务。
  injectSafely(ctx, ['sidebarRight'], 'sidebar right', (scope) => {
    scopeEffect(scope, 'dsh-agnes-studio: sidebar right service', () => setSidebarRight(scope.sidebarRight))
  })
  injectSafely(ctx, ['sidebarRightTabs', 'slots'], 'media sidebar tab', (scope) => {
    const tabs = scope.sidebarRightTabs as { register?: (definition: unknown) => unknown } | undefined
    const slotService = scope.slots as SlotService | undefined
    const registerTab = tabs !== undefined && typeof tabs.register === 'function'
      ? tabs.register.bind(tabs)
      : undefined
    if (registerTab !== undefined) {
      scopeEffect(scope, 'dsh-agnes-studio: media sidebar type', () => registerTab({
        id: MEDIA_TAB_ID,
        kind: 'agnes-media',
        title: () => t('影视产物'),
        keepMounted: true,
      }))
    }
    if (slotService !== undefined && typeof slotService.inject === 'function') {
      scopeEffect(scope, 'dsh-agnes-studio: media sidebar body', () => slotService.inject('sidebar.right.pane.tab', () => slotService.register({
        name: 'sidebar.right.pane.tab',
        key: MEDIA_TAB_ID,
      }, MediaTabBody)))
    }
  })

  // B1 · 生图工具卡：keyed slot `tool.call.toolview`（不声明 tool.call.images 子槽）。
  try {
    ctx.effect(() => slots.inject('tool.call.toolview', () => slots.register({
      name: 'tool.call.toolview',
      key: 'agnes_generate_image',
    }, AgnesImageToolView)) as () => void, 'dsh-agnes-studio: image tool view')
  } catch (error) {
    console.warn('[dsh-agnes-studio] image tool view registration failed:', error)
  }

  // ── The panel seat ──────────────────────────────────────────────────
  // ① 面板座位。`shell.overlay` 是 root 作用域，所以**不能**在这里声明
  //    session 作用域的子槽：DSH 的槽运行时对此是硬报错
  //    （strict session slot … rendered without a scope binding），
  //    面板会整片空白。发送通道改走 ② 的独立占用者，见 panel-bridge.ts。
  ctx.effect(
    () => slots.inject(SHELL_OVERLAY, () => slots.register({
      name: SHELL_OVERLAY,
      id: 'agnes-studio',
      order: 100,
    }, AgnesSeat)),
    'dsh-agnes-studio: panel seat',
  )

  // ② 发送通道：挂在会话头部的 actions list 槽上，渲染 null。
  //    slots.inject 会等这个槽被别的插件声明出来；没有会话界面时它就静静等着，
  //    面板照常可用，只是"发送到会话"按钮是禁用态。
  ctx.effect(
    () => slots.inject(SESSION_ACTIONS_SLOT, () => slots.register({
      name: SESSION_ACTIONS_SLOT,
      id: 'agnes-studio-session-bridge',
      order: 900,
      inject: (sessionId: string) => ({
        sendTask: (text: string) => { sendIntoSession(ctx, sessionId, text) },
      }),
    }, SessionBridge)),
    'dsh-agnes-studio: session bridge',
  )

  // ── 1.7.0 · DSH 0.4 官方侧栏插槽（可选）──────────────────────────────
  // 新建会话行的快捷入口、侧栏折叠按钮徽标、我方面板行尾队列数。旧宿主没有
  // 这些槽时 slots.inject 只是等待，不报错、不影响面板本身。
  function openStudioFromSlot(): void {
    try {
      if (isPanelVisible()) return
      const active = readActivePanelId()
      if (getMountMode() === 'dock' && active !== PANEL_KEY) {
        // 停靠态但当前不是我们：切回浮层会顺带 showPanel()（见 leaveDockMode）
        setMountMode('overlay')
        return
      }
      if (active !== null && active !== undefined && active !== PANEL_KEY) selectPanelSafely(null)
      showPanel()
    } catch (error) {
      console.warn('[dsh-agnes-studio] open from sidebar slot failed:', error)
    }
  }
  setStudioOpener(openStudioFromSlot)
  try {
    ctx.effect(
      () => slots.inject('sidebar.session.action', () => slots.register({
        name: 'sidebar.session.action',
        id: 'agnes-studio-quick-open',
        order: 20,
      }, AgnesNewSessionAction)) as () => void,
      'dsh-agnes-studio: sidebar session action',
    )
  } catch (error) {
    console.warn('[dsh-agnes-studio] sidebar.session.action registration failed:', error)
  }
  try {
    ctx.effect(
      () => slots.inject('sidebar.workspaces.header.action', () => slots.register({
        name: 'sidebar.workspaces.header.action',
        id: 'agnes-studio-open',
        order: 30,
      }, AgnesWorkspaceHeaderAction)) as () => void,
      'dsh-agnes-studio: workspace header action',
    )
  } catch (error) {
    console.warn('[dsh-agnes-studio] sidebar.workspaces.header.action registration failed:', error)
  }
  try {
    ctx.effect(
      () => slots.inject('sidebar.panellist.trailing', () => slots.register({
        name: 'sidebar.panellist.trailing',
        id: PANEL_KEY,
        order: PANELLIST_ORDER,
      }, AgnesPanelTrailing)) as () => void,
      'dsh-agnes-studio: sidebar panel trailing',
    )
  } catch (error) {
    console.warn('[dsh-agnes-studio] sidebar.panellist.trailing registration failed:', error)
  }

  // ── 停靠模式（T1）：main 页面 + 官方侧栏图标行 ─────────────────────────
  //
  // 只有停靠态才注册这两个槽；浮层态（默认）一个字节都不多注册。
  // 全部包 try/catch：注册失败只告警 + 回滚到浮层，**绝不能让 apply() 抛错**
  // （历史踩过：服务名写错导致 apply 无限期挂起、控制台无报错）。
  const layoutFace = (): LayoutFace | undefined => {
    // ctx.layout 由 ui-layout 通过 reflect.provide 提供；本插件的 inject 只写
    // ['slots']（smoke 断言锁死了这一条），所以只能运行时按需取，取不到就降级。
    try {
      return (ctx as unknown as { layout?: LayoutFace }).layout
    } catch {
      return undefined
    }
  }

  /** 读当前选中的 main 面板；官方接口不可用时返回 undefined。 */
  function readActivePanelId(): string | null | undefined {
    try {
      return layoutFace()?.panelInfo?.getSnapshot?.()?.activePanelId
    } catch {
      return undefined
    }
  }

  /** 选中一个 main 面板（null = 回到对话）。失败只告警，绝不往上抛。 */
  function selectPanelSafely(id: string | null): boolean {
    const face = layoutFace()
    if (typeof face?.selectPanel !== 'function') {
      console.warn('[dsh-agnes-studio] layout service unavailable; dock mode stays off')
      return false
    }
    try {
      // 必须**链式**调用：解构出来单独调会丢 this，而 ui-layout 的 selectPanel
      // 内部读 this.hasMainPanel / this.navigation —— 2026-12-14 真机实测报
      // 「Cannot read properties of undefined (reading 'hasMainPanel')」。
      face.selectPanel(id)
      return true
    } catch (error) {
      console.warn('[dsh-agnes-studio] selectPanel failed:', error)
      return false
    }
  }

  let disposeDockSlots: (() => void) | null = null
  let dockRetryTimer: ReturnType<typeof setTimeout> | null = null
  // 内层两个注册单独留一份句柄：外层 inject 的回调返回值由槽运行时负责回收，
  // 但「运行时到底会不会调它」不该是我们唯一的依靠 —— 漏回收会让侧栏留下一个
  // 指向已注销页面的死图标（点一下 selectPanel 直接抛）。
  let disposeDockPage: (() => void) | null = null
  let disposeDockIcon: (() => void) | null = null

  const clearDockRetry = (): void => {
    if (dockRetryTimer !== null) {
      clearTimeout(dockRetryTimer)
      dockRetryTimer = null
    }
  }

  /** 释放内层注册：先撤图标行（不能让图标指向正在消失的页面），再撤页面。 */
  const releaseInnerDockSlots = (): void => {
    const icon = disposeDockIcon
    const page = disposeDockPage
    disposeDockIcon = null
    disposeDockPage = null
    for (const [name, dispose] of [['panellist', icon], ['main page', page]] as const) {
      if (typeof dispose !== 'function') continue
      try {
        dispose()
      } catch (error) {
        console.warn('[dsh-agnes-studio] ' + name + ' release failed:', error)
      }
    }
  }

  /**
   * 注册停靠模式的两个槽。
   *
   * 顺序是安全的关键：先把 `main` 注册进去，**再**注册 sidebar.panellist ——
   * 官方侧栏行点下去无条件调 `layout.selectPanel(id)`，而它会校验同名 main key
   * 已经注册；图标先于页面存在，用户点一下就是控制台报错。嵌套注册（在 main 的
   * inject 回调里再 inject 图标行）让这个顺序由结构保证，不靠调用时机。
   *
   * 成功与否只看**有没有抛**，不看返回值：inject/register 的返回值（清理函数）
   * 各版本不一定是函数，拿它当判据会把好好的注册判成失败。
   * @returns 是否已经挂上。
   */
  function registerDockSlots(): boolean {
    if (disposeDockSlots !== null) return true
    try {
      const asDisposer = (value: unknown): (() => void) | null =>
        typeof value === 'function' ? (value as () => void) : null
      const disposeMain = asDisposer(slots.inject(MAIN_SLOT, () => {
        disposeDockPage = asDisposer(slots.register({ name: MAIN_SLOT, key: PANEL_KEY }, AgnesDockPage))
        disposeDockIcon = asDisposer(slots.inject(PANELLIST_SLOT, () => slots.register({
          name: PANELLIST_SLOT,
          id: PANEL_KEY,
          order: PANELLIST_ORDER,
          label: () => t(PRODUCT_NAME),
        }, AgnesPanelIcon)))
        return () => { releaseInnerDockSlots() }
      }))
      if (disposeMain === null) {
        // 理论上不会发生：ctx.slots.inject 返回清理函数（本文件开头那两处
        // ctx.effect(() => slots.inject(...)) 就是靠它才成立的，且 Cordis 明确
        // 「execute 返回无效形状会抛 TypeError」）。真出现也不算失败 —— 内层两个
        // 注册的句柄在自己手里，释放时照样撤得干净，只是少一层自动回收。
        console.warn('[dsh-agnes-studio] slots.inject returned no disposer; relying on manual release')
      }
      disposeDockSlots = () => {
        releaseInnerDockSlots()
        if (disposeMain === null) return
        try {
          disposeMain()
        } catch (error) {
          console.warn('[dsh-agnes-studio] dock slot release failed:', error)
        }
      }
      return true
    } catch (error) {
      console.warn('[dsh-agnes-studio] dock slot registration failed:', error)
      // 半途失败也要收干净：留着注册到一半的 main 页面，下次进停靠会撞重复注册。
      releaseInnerDockSlots()
      disposeDockSlots = null
      return false
    }
  }

  function disposeDockSlotsNow(): void {
    clearDockRetry()
    const dispose = disposeDockSlots
    disposeDockSlots = null
    if (dispose === null) {
      releaseInnerDockSlots()
      return
    }
    try {
      dispose()
    } catch (error) {
      console.warn('[dsh-agnes-studio] dock slot release failed:', error)
    }
  }

  /** 回滚到浮层：停靠没做成，也不能把用户留在「哪儿都看不到面板」的状态。 */
  function revertToOverlay(reason: string): void {
    console.warn('[dsh-agnes-studio] dock mode unavailable (' + reason + '); staying on the overlay')
    setMountMode('overlay')
  }

  /**
   * 进入停靠态：注册槽 → 选中页面 → 撤掉命令式侧栏入口。
   * 选中失败退一拍再试一次（槽注册可能晚一帧落地），仍失败就回滚。
   */
  function enterDockMode(): void {
    if (!registerDockSlots()) {
      revertToOverlay('slot registration failed')
      return
    }
    const landed = (): boolean =>
      selectPanelSafely(PANEL_KEY) && readActivePanelId() === PANEL_KEY
    if (landed()) {
      removeImperativeEntry()
      return
    }
    clearDockRetry()
    dockRetryTimer = setTimeout(() => {
      dockRetryTimer = null
      if (getMountMode() !== 'dock') return
      if (landed()) {
        removeImperativeEntry()
        return
      }
      revertToOverlay('main panel never became active')
    }, 80)
  }

  /**
   * 回到浮层态。
   *
   * 顺序不能换：**先** showPanel()（把浮层开关打开），再让出 main、注销停靠槽。
   * 座位的渲染条件是「停靠页在展示 或 浮层开着」，反过来做会让过渡帧返回 null，
   * 面板被卸载 —— 用户当前页签与输入就丢了（1.1.8 的硬要求）。
   */
  function leaveDockMode(): void {
    showPanel()
    selectPanelSafely(null)
    disposeDockSlotsNow()
    tryPlaceEntry()
  }

  /** 显示方式变化的总入口。任何异常都吞掉并告警：壳的失败不能带走面板。 */
  function applyMountMode(mode: MountMode): void {
    try {
      if (mode === 'dock') enterDockMode()
      else leaveDockMode()
    } catch (error) {
      console.warn('[dsh-agnes-studio] mount mode change failed:', error)
      try {
        if (mode === 'dock') revertToOverlay('unexpected error')
      } catch { /* 已经告警过了，不再抛 */ }
    }
  }

  // 面板标题栏的关闭按钮在停靠态要能「回到对话」，组件拿不到 ctx，走这个注入点。
  setDockCloser(() => {
    if (getMountMode() !== 'dock') return
    selectPanelSafely(null)
  })

  // ── Sidebar entry (self-healing DOM injection) ──────────────────────
  const entry = document.createElement('button')
  entry.type = 'button'
  entry.dataset.dshAgnesStudioEntry = ''
  entry.className = 'agnes-entry'
  // 入口文案跟随界面语言（中文原文作 key，见 i18n.ts）；默认中文时与改造前逐字一致。
  const entryLabel = t('泡泡猫的影视工具')
  const entryTitle = t('泡泡猫的影视工具 — AI 生图 / 生视频 / 短剧 / 口播 / 画布 / 封面')
  entry.setAttribute('aria-label', entryLabel)
  entry.setAttribute('title', entryTitle)
  entry.innerHTML =
    '<span class="agnes-entry-icon">' + SIDEBAR_ICON + '</span>' +
    '<span class="agnes-entry-label">' + entryLabel + '</span>'

  // 1.4.0 · 侧栏入口更新圆点：订阅 update-store（P4）；有更新才加小圆点，
  // 点击入口照常开面板。圆点用原生 DOM 挂进入口按钮，不改变其点击逻辑。
  const updateDot = document.createElement('span')
  updateDot.className = 'agnes-entry-dot'
  updateDot.dataset.agnesUpdateDot = ''
  updateDot.setAttribute('aria-hidden', 'true')
  updateDot.style.width = '7px'
  updateDot.style.height = '7px'
  updateDot.style.borderRadius = '50%'
  updateDot.style.background = 'var(--dsw-alias-brand-primary, #f59e0b)'
  updateDot.style.flex = '0 0 7px'
  updateDot.style.marginLeft = 'auto'
  updateDot.style.display = 'inline-block'
  const syncUpdateDot = (): void => {
    try {
      const info = getUpdateInfo()
      // hasUpdate 才亮圆点；P4 store 的「稍后」（dismissed）与「已应用待刷新」（applied）
      // 不应再提示（字段缺失时按未设置处理，保持旧宿主兼容）。
      const flags = info as (typeof info & { dismissed?: unknown; applied?: unknown }) | null
      const hasUpdate = info !== null && info !== undefined && info.hasUpdate === true
        && flags?.dismissed !== true && flags?.applied !== true
      if (hasUpdate) {
        const latest = typeof info.latest === 'string' && info.latest !== '' ? info.latest : ''
        updateDot.setAttribute('title', latest !== '' ? t('{0} 可用', [latest]) : t('有新版本可用'))
        if (updateDot.parentElement !== entry) entry.appendChild(updateDot)
        entry.dataset.agnesUpdate = 'true'
      } else {
        if (updateDot.parentElement === entry) updateDot.remove()
        delete entry.dataset.agnesUpdate
      }
    } catch { /* 更新状态不可读时保持现状 */ }
  }
  let unsubscribeUpdateInfo: (() => void) | null = null
  try {
    unsubscribeUpdateInfo = subscribeUpdateInfo(syncUpdateDot)
    syncUpdateDot()
    try {
      if (typeof refreshUpdateInfo === 'function') {
        Promise.resolve(refreshUpdateInfo()).then(() => { syncUpdateDot() }, () => {})
      }
    } catch { /* 更新检查不可用：圆点保持隐藏 */ }
  } catch (error) {
    console.warn('[dsh-agnes-studio] update dot unavailable:', error)
  }

  // 1.7.0 · 入口上的队列计数徽标（运行中 + 排队中）：关着面板也能看到还有任务在跑。
  // 折叠态下官方 `sidebar.toggle.badge` 已被 settings-general 占用（single 槽同优先级
  // 会冲突），所以挂在我们自己的入口上：展开、折叠都可见。
  const queueBadge = document.createElement('span')
  queueBadge.className = 'agnes-entry-queue'
  queueBadge.dataset.agnesQueueCount = ''
  queueBadge.setAttribute('aria-hidden', 'true')
  queueBadge.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:var(--dsw-alias-brand-primary,#f59e0b);color:#1b1b1b;font-size:9px;font-weight:700;line-height:16px;flex:0 0 auto;'
  let unsubscribeQueue: (() => void) | null = null
  const syncQueueBadge = (): void => {
    let n = 0
    try {
      const c = queue.counts()
      n = (Number(c.running) || 0) + (Number(c.queued) || 0)
    } catch { n = 0 }
    if (n > 0) {
      queueBadge.textContent = n > 99 ? '99+' : String(n)
      queueBadge.title = t('{0} 个生成任务进行中 / 排队中', [n])
      if (queueBadge.parentElement !== entry) {
        // 放在更新圆点之前；圆点原来用 margin-left:auto 推到最右，这里改成与徽标相邻
        if (updateDot.parentElement === entry) entry.insertBefore(queueBadge, updateDot)
        else entry.appendChild(queueBadge)
        queueBadge.style.marginLeft = updateDot.parentElement === entry ? '0' : 'auto'
        if (updateDot.parentElement === entry) updateDot.style.marginLeft = '6px'
      }
    } else {
      if (queueBadge.parentElement === entry) queueBadge.remove()
      if (updateDot.parentElement === entry) updateDot.style.marginLeft = 'auto'
    }
  }
  try {
    unsubscribeQueue = queue.subscribe(syncQueueBadge)
    syncQueueBadge()
  } catch (error) {
    console.warn('[dsh-agnes-studio] queue badge unavailable:', error)
  }
  ctx.effect(() => () => {
    try { unsubscribeQueue?.() } catch { /* ignore */ }
  }, 'dsh-agnes-studio: entry queue badge')

  // 语言切换后这个命令式 DOM 不会自己重建：订阅一次，就地改文案。
  ctx.effect(() => subscribeI18n(() => {
    const lab = t('泡泡猫的影视工具')
    entry.setAttribute('aria-label', lab)
    entry.setAttribute('title', t('泡泡猫的影视工具 — AI 生图 / 生视频 / 短剧 / 口播 / 画布 / 封面'))
    const span = entry.querySelector('.agnes-entry-label')
    if (span !== null) span.textContent = lab
    syncUpdateDot()
  }), 'dsh-agnes-studio: entry i18n')

  const onEntryClick = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    // 【1.2.2】自愈：点入口 = 用户明确要求看到面板，先把两个「点了等于没点」的
    // 前置状态清掉，再交给 togglePanel。
    // ① 卡在停靠态、停靠页却没展示（关停靠页只让出了选区，mode 仍是 dock）：
    //    此时命令式入口被 placeEntry 的闸门撤着、座位又把容器 display:none，
    //    怎么点都出不来 —— 先回浮层，leaveDockMode 会顺带 showPanel + 放回入口。
    //    注意这条要抢在 togglePanel 之前 return：leaveDockMode 已经把面板打开了，
    //    再 toggle 一次反而把它关掉。
    // ② 别的 main 面板还占着选区：座位的互斥 effect 会在浮层刚打开的那一帧就
    //    收起它，表现同样是「点了没反应」。要打开时才让出选区 —— 关闭路径不该
    //    去动别人的选区。
    if (!isPanelVisible()) {
      if (getMountMode() === 'dock' && readActivePanelId() !== PANEL_KEY) {
        setMountMode('overlay')
        return
      }
      const active = readActivePanelId()
      if (active !== null && active !== undefined && active !== PANEL_KEY) selectPanelSafely(null)
    }
    togglePanel()
  }
  entry.addEventListener('click', onEntryClick)

  function syncEntryActive(): void {
    if (isPanelVisible()) entry.dataset.active = 'true'
    else delete entry.dataset.active
  }
  const unsubscribeEntry = subscribePanel(syncEntryActive)

  /**
   * 侧边栏容器：不依赖 DSH 的私有 class 名。
   *
   * 旧实现只认 '[class*="sidebarCol"]'，DSH 一改样式入口就消失（issue #7 P1-4）。
   * 现在按「语义」找：先试 data-pane / 常见 class，再退回到「新建会话按钮的祖先」。
   */
  function sidebarRoot(): HTMLElement | undefined {
    const direct = document.querySelector<HTMLElement>(
      '[data-pane="sidebar"], [class*="sidebarCol"], [class*="sidebar"], aside[class*="col"]',
    )
    if (direct !== null) {
      const logoOwner = direct.querySelector<HTMLElement>('[class*="logoRow"]')?.parentElement
      const found = logoOwner ?? (direct.firstElementChild as HTMLElement | undefined)
      if (found) return found
    }
    // 语义兜底：任何写着「New Session / 新建会话」的按钮，向上找到它的列容器
    const label = /new\s*session|新建会话|新建对话/i
    const buttons = Array.from(document.querySelectorAll<HTMLElement>('button'))
    for (const button of buttons) {
      if (!label.test(button.textContent ?? '')) continue
      let node: HTMLElement | null = button.parentElement
      for (let depth = 0; node !== null && depth < 4; depth += 1) {
        // 列容器：至少有 2 个子节点，且宽度够（排除按钮自身的包装层）
        if (node.children.length >= 2 && node.getBoundingClientRect().width >= 140) return node
        node = node.parentElement
      }
    }
    return undefined
  }

  function anchorRow(root: HTMLElement): HTMLElement | undefined {
    const nested = root.querySelector<HTMLElement>('button[class*="newSession"], button[class*="logoRow"]')
    if (nested !== null) return nested.closest<HTMLElement>('[class*="logoRow"]') ?? nested
    const label = /new\s*session|新建会话|新建对话/i
    for (const button of Array.from(root.querySelectorAll<HTMLElement>('button'))) {
      if (label.test(button.textContent ?? '')) return button.closest<HTMLElement>('[class*="logoRow"]') ?? button
    }
    for (const child of Array.from(root.children)) {
      if (child.tagName === 'BUTTON') return child as HTMLElement
    }
    return undefined
  }

  function placeEntry(root: HTMLElement): boolean {
    // rootObserver 会绕过 tryPlace 直接调这里，所以停靠这道闸必须设在这一层：
    // 否则 React 一重渲染侧栏，观察器就把入口又塞回去了（官方图标行 + 我们这行
    // 并排出现）。摘不摘都安全，元素与监听器都留着，回浮层原样复用。
    if (getMountMode() !== 'overlay') {
      if (entry.parentElement !== null) entry.remove()
      return false
    }
    const anchor = anchorRow(root)
    if (anchor === undefined) return false
    if (entry.parentElement !== root) {
      root.insertBefore(entry, anchor.nextElementSibling)
    }
    return true
  }

  let rootEl: HTMLElement | undefined
  let placed = false

  const rootObserver = new MutationObserver(() => {
    if (rootEl === undefined || !rootEl.isConnected) {
      placed = false
      tryPlace()
      return
    }
    if (!rootEl.contains(entry)) placed = placeEntry(rootEl)
  })

  function tryPlace(): void {
    // 停靠态：官方 `sidebar.panellist` 图标行接管入口，命令式入口必须撤掉，
    // 否则侧栏里会出现两个一模一样的图标。回浮层时由 leaveDockMode() 主动调
    // tryPlaceEntry() 重新放置（不等 MutationObserver，避免肉眼可见的空档）。
    if (getMountMode() !== 'overlay') {
      removeImperativeEntry()
      return
    }
    if (rootEl !== undefined && !rootEl.isConnected) {
      rootObserver.disconnect()
      rootEl = undefined
      placed = false
    }
    if (placed) {
      if (document.body.contains(entry)) return
      rootObserver.disconnect()
      rootEl = undefined
      placed = false
    }
    rootEl ??= sidebarRoot()
    if (rootEl === undefined) return
    placed = placeEntry(rootEl)
    if (placed) rootObserver.observe(rootEl, { childList: true, subtree: true })
  }

  /**
   * 撤掉命令式侧栏入口并停止自愈。
   * 只是把元素摘下来，不销毁它 —— 回浮层时同一个元素（连着监听器与 active
   * 高亮状态）原样放回去。
   */
  function removeImperativeEntry(): void {
    if (entry.parentElement !== null) entry.remove()
    placed = false
    rootEl = undefined
    rootObserver.disconnect()
  }

  /** 回浮层时重新放置入口。 */
  function tryPlaceEntry(): void {
    tryPlace()
  }

  const waitObserver = new MutationObserver(() => { tryPlace() })
  waitObserver.observe(document.body, { childList: true, subtree: true })

  // Clicking a session row hands the screen back to the conversation.
  // 跨面板互斥（降级/兼容通道）：`dsh-panel-activate` 是本插件与兄弟插件
  // （骰子大作战 / 任务板 / ssh）之间的约定事件，宿主并不派发它。官方
  // activePanelId 订阅在座位里（覆盖 DSH 自己的 main 面板），这条覆盖的是
  // **没有**注册成 main 面板的兄弟浮层，两条都要留。
  const onOtherActivate = (event: Event): void => {
    const detail = (event as CustomEvent).detail
    if (detail === 'agnes-studio') return
    // 浮层：与改造前完全一致 —— 只关浮层。
    if (isPanelVisible()) {
      hidePanel()
      return
    }
    // 停靠：让出 main 选区。不停靠时这里什么都不做（readActivePanelId 不是我们的
    // key），兄弟面板才不会被我们盖住、我们也不会盖在它上面。
    if (getMountMode() === 'dock' && readActivePanelId() === PANEL_KEY) selectPanelSafely(null)
  }
  document.addEventListener('dsh-panel-activate', onOtherActivate)

  tryPlace()

  // ── 显示方式（浮层 / 停靠）────────────────────────────────────────────
  // 必须放在入口就位**之后**：进停靠的第一步就是撤掉命令式入口，而那要等
  // entry / rootObserver 这些 const 初始化完（TDZ）。
  // 订阅在 apply 期间注册一次，之后每次标题栏上的切换都会走 applyMountMode。
  const unsubscribeMountMode = subscribeMountMode(() => { applyMountMode(getMountMode()) })
  if (getMountMode() === 'dock') applyMountMode('dock')

  // ── Teardown ────────────────────────────────────────────────────────
  ctx.effect(() => () => {
    unsubscribeMountMode()
    setDockCloser(undefined)
    disposeDockSlotsNow()
    waitObserver.disconnect()
    rootObserver.disconnect()
    unsubscribeEntry()
    document.removeEventListener('dsh-panel-activate', onOtherActivate)
    entry.removeEventListener('click', onEntryClick)
    try { unsubscribeUpdateInfo?.() } catch { /* ignore */ }
    try { updateDot.remove() } catch { /* ignore */ }
    entry.remove()
    hidePanel()
  }, 'dsh-agnes-studio: sidebar entry')
}
