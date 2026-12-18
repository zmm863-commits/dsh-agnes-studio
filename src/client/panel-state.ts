/**
 * 面板壳状态机（1.4.0 · A2）：**面板相关状态的唯一来源**。
 *
 * 1.1.8 的浮层 / 停靠两套壳、1.2.2 的三处自愈，各自都在维护「面板是不是可见 /
 * 当前 main 面板是谁 / 停靠页挂没挂上」的一部分，拼起来才出现「点了没反应」的
 * 三种前置状态。这里把它们收进一个 store，所有组件只读这里推导出的快照：
 *
 *   mode              用户偏好：overlay（默认浮层）/ dock（DSH main 整页）
 *   visible           浮层开关（命令式入口、互斥、关闭动作写的都是它）
 *   activePanelId     宿主 layout 的当前 main 选中态；undefined = 宿主没提供该信号
 *   dockPageMounted   我们自己的停靠页锚点是否已挂载（无 activePanelId 时的降级信号）
 *
 * 派生态：
 *   dockActive  mode === 'dock' 且（有官方选中态时选中本面板 / 没有时停靠页已挂载）
 *   shell       'dock' | 'overlay' | 'hidden' —— 座位只按它决定怎么画
 *   open        shell !== 'hidden'
 *
 * 关键修正：mode 仍停在 dock、停靠页却没展示、而用户已经把 visible 打开时，
 * 旧实现仍然按 dock 壳渲染，几何 effect 把容器 display:none 卡死。现在派生态
 * 直接给出 overlay 壳（用户能看到面板），seat 的 400ms 自愈再把 mode 落回
 * overlay（放回命令式入口）—— 既不再有「点了没反应」，也不丢既有兜底。
 *
 * 兼容面：index.ts（不在本包写作用域）仍从 panel-chrome 引入 getMountMode /
 * setMountMode / subscribeMountMode / toggleMountMode / MOUNT_MODE_KEY / PANEL_KEY；
 * panel-chrome 改为从本文件转出，值完全一致。
 */

/** 面板在 DSH 里的身份：master 页面 key 与侧栏入口 id 同名。 */
export const PANEL_KEY = 'agnes-studio'

/** 显示方式：浮层（默认）/ 停靠（DSH main 区整页）。 */
export type MountMode = 'overlay' | 'dock'

/** 显示方式持久化 key（浏览器本地，不进插件配置）。 */
export const MOUNT_MODE_KEY = 'agnes-panel-mount'

/** 座位该用哪副壳渲染。 */
export type PanelShell = 'hidden' | 'overlay' | 'dock'

/** 面板壳的派生快照（每次变化换新对象，便于 React 比较）。 */
export interface PanelStateSnapshot {
  mode: MountMode
  visible: boolean
  activePanelId: string | null | undefined
  dockPageMounted: boolean
  /** 停靠页正在作为 main 面板展示（过渡帧含 selected 但尚未挂载的情况）。 */
  dockActive: boolean
  /** 实际渲染的壳。 */
  shell: PanelShell
  /** 面板是否实际可见（浮层或停靠）。 */
  open: boolean
}

function readStoredMode(): MountMode {
  try {
    return localStorage.getItem(MOUNT_MODE_KEY) === 'dock' ? 'dock' : 'overlay'
  } catch {
    return 'overlay'
  }
}

let mode: MountMode = readStoredMode()
let visible = false
let activePanelId: string | null | undefined = undefined
let dockPageMounted = false
let cachedSnapshot: PanelStateSnapshot | null = null

const stateListeners = new Set<() => void>()
const modeListeners = new Set<() => void>()

/** 当前状态快照（派生值在读取时计算，无副作用）。 */
export function getPanelState(): PanelStateSnapshot {
  if (cachedSnapshot !== null) return cachedSnapshot
  const selected = activePanelId === undefined ? dockPageMounted : activePanelId === PANEL_KEY
  const dockActive = mode === 'dock' && selected
  let shell: PanelShell
  if (mode === 'overlay') shell = visible ? 'overlay' : 'hidden'
  else if (dockActive) shell = 'dock'
  else shell = visible ? 'overlay' : 'hidden'
  cachedSnapshot = {
    mode,
    visible,
    activePanelId,
    dockPageMounted,
    dockActive,
    shell,
    open: shell !== 'hidden',
  }
  return cachedSnapshot
}

function emitState(): void {
  cachedSnapshot = null
  for (const listener of [...stateListeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[dsh-agnes-studio] panel state listener failed:', error)
    }
  }
}

function emitMode(): void {
  for (const listener of [...modeListeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[dsh-agnes-studio] mount mode listener failed:', error)
    }
  }
}

/** 订阅面板壳状态（可见性 / 模式 / main 选中态 / 停靠页挂载）。 */
export function subscribePanelState(listener: () => void): () => void {
  stateListeners.add(listener)
  return () => { stateListeners.delete(listener) }
}

/** 兼容旧接口：订阅浮层开关相关状态变化。 */
export function subscribePanel(listener: () => void): () => void {
  return subscribePanelState(listener)
}

/** 当前浮层开关（兼容 index.ts 的入口点击判定）。 */
export function isPanelVisible(): boolean {
  return visible
}

/** 面板是否实际可见（浮层打开，或停靠页正在展示）。 */
export function isPanelShowing(): boolean {
  return getPanelState().open
}

/** 浮层是否处于「正在打开」的意图（停靠过渡帧也会用到）。 */
export function isOverlayRequested(): boolean {
  return visible
}

/** 打开浮层（停靠态下由 index.leaveDockMode 调用，作为过渡帧兜底）。 */
export function showPanel(): void {
  if (visible) return
  visible = true
  emitState()
}

/** 关闭浮层。 */
export function hidePanel(): void {
  if (!visible) return
  visible = false
  emitState()
}

/** 切换浮层。 */
export function togglePanel(): void {
  if (visible) hidePanel()
  else showPanel()
}

// ── 显示方式（浮层 / 停靠）─────────────────────────────────────────────────

/** 当前显示方式偏好。 */
export function getMountMode(): MountMode {
  // 每次读一下存储：别的标签页改了偏好时至少这里能跟上（不主动广播）。
  const stored = readStoredMode()
  if (stored !== mode) mode = stored
  return mode
}

/** 订阅显示方式变化。 */
export function subscribeMountMode(listener: () => void): () => void {
  modeListeners.add(listener)
  return () => { modeListeners.delete(listener) }
}

/**
 * 切换显示方式并落盘（行为与 1.1.8 保持一致：先落盘、再改内存、再通知）。
 * @param next - 目标显示方式。
 */
export function setMountMode(next: MountMode): void {
  try {
    localStorage.setItem(MOUNT_MODE_KEY, next)
  } catch { /* 隐私模式下写不进去：本次会话内仍然生效，刷新后回到浮层 */ }
  const changed = mode !== next
  mode = next
  emitState()
  if (changed || modeListeners.size > 0) emitMode()
}

/** 浮层 ⟷ 停靠 互切。 */
export function toggleMountMode(): void {
  setMountMode(getMountMode() === 'dock' ? 'overlay' : 'dock')
}

// ── 宿主 / 停靠页信号 ───────────────────────────────────────────────────────

/**
 * 同步宿主 layout 的当前 main 选中态。
 *
 * @param id - `usePanelInfo` 给出的 activePanelId；宿主没有该信号时传 undefined。
 */
export function syncMainPanel(id: string | null | undefined): void {
  if (id === activePanelId) return
  activePanelId = id
  // 停靠页确认在展示后，把浮层开关复位（否则下次切壳会算错）。
  if (mode === 'dock' && id === PANEL_KEY && visible) visible = false
  emitState()
}

/**
 * 同步「我们自己的停靠页是否已挂载」。
 * 官方选中态缺失时（精简运行时 / 直接渲染组件）这是唯一的停靠信号。
 */
export function syncDockPageMounted(mounted: boolean): void {
  if (mounted === dockPageMounted) return
  dockPageMounted = mounted
  emitState()
}

/**
 * 真实停靠页卸载（例如用户关闭停靠页 / 切到别的 main 面板）时清掉挂载标记。
 * 由 seat.tsx 的锚点发布/清理路径调用。
 */
export function setDockPageMounted(mounted: boolean): void {
  syncDockPageMounted(mounted)
}
