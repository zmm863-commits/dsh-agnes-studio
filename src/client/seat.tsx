/**
 * 影视工具面板的 slot 座位（seat）+ 停靠页（dock page）+ 官方侧栏图标。
 *
 * 为什么面板必须由 slot 渲染树渲染 —— 这是实测出来的硬约束，不是风格选择：
 * DSH 的 renderer host 通过 React context(`HostContext`) 传给组件，
 * `useHost()` 在 context 为 null 时抛
 *   SlotAssemblyError: slot machinery rendered outside the installed renderer tree
 * 也就是说用 `ReactDOM.createRoot` 自建的树，**无论挂在 DOM 的哪个位置**都拿不到
 * 槽位运行时。
 *
 * 因此面板整体作为 `shell.overlay` 的一个 occupant 渲染：由运行时挂载，位于
 * slot 渲染树内，能拿到运行时通过 props 交给它的东西。
 *
 * 【1.1.8 的两套壳，一个实例】
 * 同一个 `StudioPanel` 要能在「浮层」与「停靠（DSH main 整页）」两种壳里出现，
 * 而且**切壳不丢用户当前页签与输入**。做法不是把 state 提到壳外（state 在
 * panel.tsx 里，本轮不可改），而是让**两套壳共用同一棵组件树**：
 *
 *   shell.overlay 的 occupant（本文件 AgnesSeat）永远是 StudioPanel 的 React 父级，
 *   停靠只是给它换一副「皮」—— 容器改成贴合 main 区锚点矩形的 fixed 盒子，
 *   遮罩渲染成 null，面板根节点挂 data-ag-dock="main" 让 32-shell 的规则生效。
 *
 * 元素结构始终是 container > backdrop? > frame > StudioPanel：切壳时只有
 * backdrop 在「有 / null」之间切换（同一个位置），frame 与 StudioPanel 的
 * fiber 不动 —— React 只改属性，不卸载重挂，state 因此原样保留。
 *
 * 为什么不把面板真的搬进 main 槽里渲染：那需要 React portal（换容器）或
 * 命令式搬家（React 卸载时会 removeChild 到错误的父节点直接抛错），两条路都
 * 比「量一个自己渲染的锚点」脆弱得多；而锚点是我们自己的元素，不是宿主私有 DOM。
 */

import { React, useState, useEffect, useRef, createElement } from './react-shim.ts'

import { StudioPanel } from './panel.tsx'
import {
  getPanelState,
  subscribePanelState,
  syncMainPanel,
  syncDockPageMounted,
  hidePanel,
  isPanelVisible,
  setMountMode,
  getMountMode,
  type PanelStateSnapshot,
} from './panel-state.ts'
import { type PanelSender, getPanelSender, setPanelSender, subscribePanelSender } from './panel-bridge.ts'
import { PANEL_KEY, sidebarIconAt } from './panel-chrome.tsx'
import { installTaskNotifications } from './notifications.ts'

/** Props the slot runtime hands to an occupant of `shell.overlay`. */
export interface SeatProps {
  renderSlot?: (name: string, props: Record<string, unknown>) => unknown
  /**
   * ui-layout 注册到**所有作用域**的标准 prop（见 docs/subsystems/slots.zh.md
   * 的「框架提供的 hooks」表）。用来订阅「中央面板选中态」，是互斥逻辑的官方来源。
   * 运行时可能不给（老版本 / 直接调用组件），所以全部按可选处理。
   */
  usePanelInfo?: (selector: (info: { activePanelId?: string | null }) => unknown) => unknown
  [key: string]: unknown
}

/**
 * React 的 layout effect：在浏览器绘制**之前**同步执行。
 * 停靠几何必须用它 —— 用普通 useEffect 会先画一帧旧位置（切壳瞬间闪一下）。
 *
 * react-shim 不导出 useLayoutEffect，这里从 React 运行时取；取不到就退化为
 * useEffect。退化路径必须存在：smoke 的 React stub 只有 createElement/useState/
 * useEffect/useCallback/useRef，取不到就抛错会让整个 bundle 加载失败。
 */
const useLayoutEffect: typeof useEffect =
  (React as { useLayoutEffect?: typeof useEffect } | null)?.useLayoutEffect ?? useEffect

// ── 停靠锚点：AgnesDockPage（main 槽 occupant）↔ AgnesSeat 之间的桥 ─────────
//
// 锚点是**我们自己渲染**的元素（[data-agnes-dock-anchor]），它铺满 main 区，
// 位置由官方布局算出。座位量它的矩形，就知道该把自己贴到哪 —— 不碰宿主的
// 私有 class / data 属性，宿主改版不会让停靠错位。
let dockAnchor: HTMLElement | null = null
const dockAnchorListeners = new Set<() => void>()

/** 发布停靠锚点（AgnesDockPage 挂载时调用）。 */
function publishDockAnchor(element: HTMLElement | null): void {
  dockAnchor = element
  // 1.4.0 · A2：停靠页是否挂载也交给 panel-state 统一推导（宿主不提供
  // usePanelInfo 时它是唯一的停靠信号）。
  syncDockPageMounted(element !== null)
  for (const listener of [...dockAnchorListeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[dsh-agnes-studio] dock anchor listener failed:', error)
    }
  }
}

function subscribeDockAnchor(listener: () => void): () => void {
  dockAnchorListeners.add(listener)
  return () => { dockAnchorListeners.delete(listener) }

}

/**
 * 解析当前该用哪个锚点。
 *
 * 优先用订阅到的状态；状态还没落地时（跨 React 树的挂载时序：座位与停靠页
 * 分属两个 fiber 子树，layout effect 的先后取决于渲染顺序）退回一次按我们自己
 * 的属性查询 —— 仍然是本插件自己的元素，不是宿主私有 DOM。
 */
function resolveDockAnchor(subscribed: HTMLElement | null): HTMLElement | null {
  if (subscribed !== null && subscribed.isConnected) return subscribed
  try {
    return document.querySelector<HTMLElement>('[data-agnes-dock-anchor]')
  } catch {
    return null
  }
}

/** 订阅锚点（座位用）。 */
function useDockAnchor(): HTMLElement | null {
  const [anchor, setAnchor] = useState(dockAnchor)
  useEffect(() => subscribeDockAnchor(() => { setAnchor(dockAnchor) }), [])
  return anchor
}

// ── 停靠页的关闭动作 ────────────────────────────────────────────────────────
//
// 关停靠页要调 ctx.layout.selectPanel(null)，而组件拿不到 ctx（槽位运行时
// 绝不把 ctx 交给组件）。index.ts 在 apply 里注入这个回调。
// 用模块变量而不是槽位 inject face：overlay座位的注册规格一个字段都不想动
// （smoke 有 6 条断言围着它），且注入面在老运行时上可能根本不传。
let dockCloser: (() => void) | undefined

/** index.ts 注入「停靠页关闭」动作；卸载时传 undefined。 */
export function setDockCloser(closer: (() => void) | undefined): void {
  dockCloser = closer
}

/**
 * 面板的关闭动作，浮层 / 停靠两态通用，且**身份稳定**（StudioPanel 会把它当
 * prop 一直拿着，每次渲染换新函数会污染依赖它的 effect）。
 * 浮层态 = 关浮层；停靠态 = 回到对话（selectPanel(null)），两者都顺手复位浮层开关。
 */
function closePanel(): void {
  hidePanel()
  if (typeof dockCloser !== 'function') return
  try {
    dockCloser()
  } catch (error) {
    console.warn('[dsh-agnes-studio] failed to close the docked page:', error)
  }
}

/**
 * 往当前会话发消息的**无渲染**占用者。
 *
 * 它注册在 `conversation.session.header.actions`（会话作用域的 list 槽）上，
 * 唯一职责是把 `inject(sessionId)` 拿到的发送能力发布到 panel-bridge，
 * 自己渲染 null —— 不会在会话头部留下任何视觉痕迹。
 *
 * @param props - sendTask 由该子槽的 inject 注入。
 */
export function SessionBridge(props: { sendTask?: (text: string) => void }): unknown {
  useEffect(() => {
    setPanelSender(props.sendTask)
    return () => { setPanelSender(undefined) }
  }, [props.sendTask])
  return null
}

/**
 * 官方 `sidebar.panellist` 的图标占用者。
 *
 * 只画图标：按钮、tooltip、label、active 高亮都归侧栏所有
 * （见 ui-sidebar 的 `SidebarPanelIconOwnerProps` 与 PanelRow）。
 * 这一行只在停靠模式下注册 —— 浮层模式的入口仍是命令式注入的那一行，
 * 两套入口并存会在侧栏里出现两个一样的图标。
 *
 * @param props - size（字形边长）/ active（是否选中）由侧栏传入。
 */
export function AgnesPanelIcon(props: { size?: number; active?: boolean; [key: string]: unknown }): unknown {
  const size = typeof props.size === 'number' && props.size > 0 ? props.size : 16
  return createElement('span', {
    'data-dsh-agnes-panel-icon': '',
    'aria-hidden': 'true',
    style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size },
    dangerouslySetInnerHTML: { __html: sidebarIconAt(size) },
  })
}

/**
 * 停靠页（`main` 槽 occupant）。
 *
 * 它本身几乎是空的：内容由座位贴在它上面（见文件头的说明）。它的职责只有三件：
 *  1. 铺满 main 区，作为座位测量用的锚点；
 *  2. 把锚点发布给座位；
 *  3. 在停住期间接管 Esc —— 与浮层同一条契约：Esc = 关面板。
 *     面板内部「生成中 Esc = 停止等待」挂在 capture 阶段并 stopPropagation，
 *     所以不会被这里吃掉（见 panel.tsx 的说明）。
 */
export function AgnesDockPage(): unknown {
  // 不写 useRef<HTMLDivElement | null>：react-shim 的 useRef 是 any，带类型实参
  // 会多出一条 TS2347（本项目历史告警里已经有一批，能不添就不添）。
  const containerRef = useRef(null) as { current: HTMLDivElement | null }

  useLayoutEffect(() => {
    publishDockAnchor(containerRef.current)
    return () => { publishDockAnchor(null) }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closePanel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [])

  return createElement('div', {
    ref: containerRef,
    'data-agnes-dock-anchor': '',
    style: { width: '100%', height: '100%', position: 'relative' },
  })
}

export function AgnesSeat(props: SeatProps): unknown {
  // ① 面板壳状态：单一状态源在 panel-state.ts（1.4.0 · A2）。可见性、显示方式、
  //    当前 main 选中态、停靠页是否挂载、派生出的 shell 全部从这里读。
  //    切壳时本组件重渲染，但返回的元素结构不变（见文件头），StudioPanel 不会
  //    重新挂载 —— 页签与输入不丢。
  // 用「直接值」而不是惰性初始化函数：冒烟桩的 useState 不会调用函数初始化器
  // （真实 React 两者等价），旧代码同样传的是值。
  const [panelState, setPanelState] = useState<PanelStateSnapshot>(getPanelState())
  const mode = panelState.mode
  const visible = panelState.visible
  const open = panelState.open
  const shell = panelState.shell
  const dockActive = panelState.dockActive
  useEffect(() => subscribePanelState(() => { setPanelState(getPanelState()) }), [])

  // 注意：getPanelSender() 返回的是**函数**（PanelSender）。直接把它传给 useState 时，
  // React 会把这个函数当成「惰性初始化器」调用一次 —— 于是 sendTask() 被无参调用，
  // 内部 props.sendTask(undefined) 抛错，整个 AgnesSeat 渲染失败，侧栏入口点了没反应。
  // 包一层箭头函数，让被保存的是「函数本身」而不是它的调用结果。
  const [sendTask, setSendTask] = useState<PanelSender | undefined>(() => getPanelSender())
  const containerRef = useRef<HTMLDivElement | null>(null)

  // 任务完成提醒（1.4.0 · A10）：挂在座位上，不随面板关闭卸载。
  useEffect(() => installTaskNotifications(), [])
  // 同一类陷阱在「订阅回调」里还有一份：setSendTask(getPanelSender()) 时，
  // 若当时已有发送函数，React 会把它当成 updater 调用一次（sender(prevState)），
  // 于是 sendIntoSession(undefined) → text.trim() 抛错 → 面板在这次更新后崩掉。
  // 表现就是「刚刷新能用，用一会儿又打不开」。包一层箭头函数，存进去的是函数本身。
  useEffect(() => subscribePanelSender(() => { setSendTask(() => getPanelSender()) }), [])

  // ② 官方：中央面板选中态（root 作用域标准 prop）。拿不到时退化为恒 undefined
  //    的同名函数 —— 钩子数量在两次渲染之间必须一致，React 不允许条件钩子。
  const usePanelInfo = typeof props.usePanelInfo === 'function'
    ? props.usePanelInfo
    : () => undefined
  const hostActivePanelId = usePanelInfo((info) => (info as { activePanelId?: string | null } | undefined)?.activePanelId ?? null) as string | null
  const hasPanelInfo = typeof props.usePanelInfo === 'function'
  // 把官方选中态同步进 panel-state（它是「当前 main 面板是谁」的唯一来源）。
  useEffect(() => {
    syncMainPanel(hasPanelInfo ? hostActivePanelId : undefined)
  }, [hasPanelInfo, hostActivePanelId])

  // 用于互斥判断的选中态：有官方信号时用官方值（避免 store 同步前的一帧延迟），
  // 否则用 store 里的值（undefined = 没信号）。
  const activePanelId = hasPanelInfo ? hostActivePanelId : panelState.activePanelId

  // ③ 停靠页是否正在展示。官方信号优先；连 usePanelInfo 都没有时（降级），
  //    退回「自己的锚点挂上了没有」。
  const subscribedAnchor = useDockAnchor()

  // 官方互斥：别的 DSH main 面板被选中时收起浮层。
  // 改造前只有自定义 document 事件这一条路（那条路只覆盖同样走事件约定的兄弟
  // 插件），现在以官方选中态为准；事件那条保留为降级/兼容通道（见下）。
  //
  // 【1.2.2】只认「选中态发生变化」，不认「打开时就带着别人的选区」：
  // 命令式入口只翻 visible、不改 activePanelId，所以从骰子大作战这类 main 面板
  // 切回来点入口时，activePanelId 仍然停在对方身上 —— 旧逻辑在浮层刚打开的那一帧
  // 就 hidePanel()，用户看到的就是「点了浮层没反应、回不去」。真正该收起的时刻是
  // 用户在浮层开着时**又去选了别的面板**（选中态变了），那一下照旧收。
  // 不写 useRef<unknown>(...)：react-shim 的 useRef 是 any，带类型实参会多出
  // 一条 TS2347（与本文件 containerRef 同一个理由）。
  const prevActiveRef = useRef(activePanelId)
  useEffect(() => {
    const prev = prevActiveRef.current
    prevActiveRef.current = activePanelId
    if (!visible || shell !== 'overlay') return
    if (activePanelId === null || activePanelId === undefined || activePanelId === PANEL_KEY) return
    if (prev === activePanelId) return
    hidePanel()
  }, [visible, shell, activePanelId])

  // 【1.2.2】停靠态卡死自愈：停靠页并没展示、浮层开关却开着（典型于关停靠页后
  // mode 仍停在 dock，再从入口把面板打开）—— 几何 effect 此时会把容器
  // `display:none`，用户看到的同样是「点了没反应」。给切壳的过渡帧留 400ms，
  // 仍没落地就自动回浮层（leaveDockMode 会 showPanel + 放回命令式入口）。
  const dockActiveRef = useRef(dockActive)
  dockActiveRef.current = dockActive
  useEffect(() => {
    if (mode !== 'dock' || !visible || dockActive) return undefined
    const timer = setTimeout(() => {
      if (getMountMode() !== 'dock' || dockActiveRef.current || !isPanelVisible()) return
      setMountMode('overlay')
    }, 400)
    return () => { clearTimeout(timer) }
  }, [mode, visible, dockActive])

  // 停靠页确认在展示后，把浮层开关复位（不复位会在下次切壳时算错）。
  // 必须等 dockActive 为真再复位：先复位会让过渡帧返回 null → 面板被卸载。
  useEffect(() => {
    if (mode === 'dock' && dockActive && isPanelVisible()) hidePanel()
  }, [mode, dockActive])

  // ── 跨面板互斥（降级/兼容通道）────────────────────────────────────────
  // `dsh-panel-activate` 是本插件与兄弟插件（骰子大作战 / 任务板 / ssh）之间的
  // 约定事件，宿主并不派发它 —— 官方 activePanelId 覆盖不到那些**没有**注册成
  // main 面板的浮层，所以这条必须留着。官方通道见上面的 usePanelInfo。
  useEffect(() => {
    if (!visible) return undefined
    document.dispatchEvent(new CustomEvent('dsh-panel-activate', { detail: PANEL_KEY }))
    const onOtherActivate = (event: Event): void => {
      // closePanel = hidePanel + （停靠态才生效的）让出 main：浮层态与改造前
      // 逐字一致（dockCloser 在浮层态是空操作），停靠态多一条互斥。
      if ((event as CustomEvent).detail !== PANEL_KEY) closePanel()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') hidePanel()
    }
    document.addEventListener('dsh-panel-activate', onOtherActivate)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('dsh-panel-activate', onOtherActivate)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [visible])

  // Keep the floating studio clear of the shell sidebar so the entry row behind
  // it stays reachable. A missing style hook must never stop the panel opening.
  //
  // 【官方接口不可用时的降级 ·全项目唯一实现】
  // ctx.layout / usePanelInfo 只暴露 activePanelId（见 ui-layout 的 ILayout /
  // PanelInfo），没有列宽；带 width 的 `sidebar` 槽 owner props 被 ui-sidebar
  // 独占（注册进去会替换整列）。所以宽度只能量 DOM。**全项目只有这一处**读
  // 侧栏宽度 —— 官方哪天补上列宽，只改这一个函数，别在别处再写第二遍。
  // 只在浮层态量：停靠态面板贴着 main 区，用不上这个变量。
  useEffect(() => {
    if (shell !== 'overlay' || containerRef.current === null) return
    const sidebar = document.querySelector<HTMLElement>('[data-pane="sidebar"], [class*="sidebarCol"]')
    const width = sidebar?.getBoundingClientRect().width ?? 0
    containerRef.current.style.setProperty?.('--agnes-sidebar-w', Math.round(width) + 'px')
  }, [shell, open])

  // ── 停靠几何：把自己贴到 main 区锚点的矩形上 ─────────────────────────────
  // 用 layout effect：绘制前同步完成，切壳那一帧不会闪出旧位置。
  //
  // 几何与 display 全部命令式写进 DOM、**不进 React 的 style**，两个理由：
  //  1. 窗口拖动时不必让整个 StudioPanel 重渲染（浮层态本来也是纯 CSS 管几何，
  //     两边行为对齐）；
  //  2. 同一个属性不能同时归 React 和命令式管 —— React 只在「前后两次 style
  //     对象有差异」时才写，命令式改过的值它并不知道，来回切几次就对不上了。
  //     所以停靠态的 style 对象只有一个（两个分支完全相同），display 归这里独占。
  useLayoutEffect(() => {
    const container = containerRef.current
    if (container === null) return undefined
    const clearGeometry = (): void => {
      container.style.left = ''
      container.style.top = ''
      container.style.width = ''
      container.style.height = ''
    }
    if (shell !== 'dock') {
      // 回浮层：inline width 会压过 01-tokens 里 min(...) 的宽度规则，必须清干净，
      // 否则回到浮层后面板宽度会停在停靠页那一档。
      clearGeometry()
      container.style.display = ''
      return undefined
    }
    if (!dockActive) {
      // 过渡帧（切壳瞬间官方选中态还没落地）：先藏着，绝不能露在错误的位置上。
      clearGeometry()
      container.style.display = 'none'
      return undefined
    }
    const target = resolveDockAnchor(subscribedAnchor)
    if (target === null) {
      // 锚点没挂上（停靠页没渲染出来）：宁可什么都不显示，也不要一个 auto 尺寸
      // 的 fixed 盒子盖在左上角 —— 面板内容会从里面溢出来。
      clearGeometry()
      container.style.display = 'none'
      return undefined
    }
    const apply = (): void => {
      const rect = target.getBoundingClientRect()
      container.style.left = Math.round(rect.left) + 'px'
      container.style.top = Math.round(rect.top) + 'px'
      container.style.width = Math.round(rect.width) + 'px'
      container.style.height = Math.round(rect.height) + 'px'
      container.style.display = ''
    }
    apply()
    // 侧栏宽度变化、右栏展开、窗口缩放都会改到锚点的盒子 —— ResizeObserver 全包。
    // 浏览器太老没有 ResizeObserver 时退化为「初始一次 + 窗口缩放」，停靠位置
    // 最多在拖侧栏分隔线时滞后，不会错位到看不见。
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(apply)
      observer.observe(target)
    }
    const onWindowResize = (): void => { apply() }
    window.addEventListener('resize', onWindowResize)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', onWindowResize)
      clearGeometry()
      container.style.display = 'none'
    }
  }, [shell, dockActive, subscribedAnchor])

  if (!open) return null

  // 容器的两态。浮层态的字段与改造前逐字段一致（验收红线：默认浮层行为不变）；
  // 停靠态不写 inset/display/几何 —— 那些归上面的 layout effect 独占。
  const containerStyle: Record<string, string | number> = shell === 'dock'
    ? { position: 'fixed', zIndex: 9998, pointerEvents: 'auto' }
    : { position: 'fixed', inset: 0, zIndex: 9998, pointerEvents: 'auto' }

  return createElement('div', {
    ref: containerRef,
    'data-dsh-agnes-studio-container': '',
    // 32-shell 的停靠规则靠这个属性命中；浮层态不写这个属性。
    'data-ag-dock': shell === 'dock' ? 'main' : undefined,
    style: containerStyle,
  },
    // The vanilla overlay layer owns the ONLY scrim, and this wrapper must not
    // carry the attribute the stylesheet positions: a transformed wrapper would
    // become the containing block for the fixed panel inside it.
    // 停靠态渲染 null（同一个槽位）：结构不变 → frame 与面板不重挂。
    shell === 'overlay'
      ? createElement('div', { 'data-dsh-agnes-backdrop': '', onClick: closePanel })
      : null,
    createElement('div', { 'data-dsh-agnes-studio-frame': '' },
      // 面板本体由座位直接渲染。
      // 曾经这里 renderSlot('agnes.workspace')：那是 root 父槽下的 session 子槽，
      // DSH 会直接抛 SlotAssemblyError，整个面板空白。详见 panel-bridge.ts 的说明。
      createElement(StudioPanel, { onClose: closePanel, sendTask }),
    ),
  )
}
