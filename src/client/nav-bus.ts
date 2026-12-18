/**
 * 1.4.0 · 面板导航总线：让「/studio 命令、图片右键菜单、全局快捷键、活动面板」
 * 等外部入口能打开面板并切到指定页 / 带着种子（参考图、首帧）进面板。
 *
 * 面板本体挂在 `shell.overlay`（root 作用域），外部入口与面板之间没有 props
 * 通路，所以用这个进程内小 store 当唯一协议：
 *  - `openPanelPage(page)`：先把浮层打开，再广播目标页；
 *  - `openPanelWithSeed(seed)`：先把浮层打开，再保存种子并通知；
 *  - 面板挂载时用 `subscribePanelPage` / `subscribePanelSeed` 订阅；订阅发生在
 *    `openPanelPage` 之后（面板隐藏态不挂载）时，待处理值在订阅瞬间补发一次，
 *    不会丢。
 * 所有通知都逐个 try/catch：某个订阅者抛错不能拖垮其它订阅者与面板开关。
 */
import { showPanel } from './panel-state.ts'

/** 带进面板的初始数据（图片右键菜单 → 图生图 / 作为视频首帧）。 */
export interface PanelSeed {
  page?: string
  refImages?: string[]
  firstFrame?: string
  videoMode?: string
}

const pageListeners = new Set<(page: string) => void>()
const seedListeners = new Set<() => void>()
/** 最近一次尚未被消费的目标页（面板还没挂载时留着补发）。 */
let pendingPage: string | null = null
/** 最近一次尚未被 `takePanelSeed()` 取走的种子。 */
let pendingSeed: PanelSeed | null = null

function warn(label: string, error: unknown): void {
  console.warn('[dsh-agnes-studio] ' + label + ':', error)
}

/** 打开面板并切到指定页。空值忽略。 */
export function openPanelPage(page: string): void {
  if (typeof page !== 'string' || page === '') return
  try {
    showPanel()
  } catch (error) {
    warn('showPanel failed', error)
  }
  pendingPage = page
  const listeners = [...pageListeners]
  if (listeners.length === 0) return
  // 已经有人接住了：不再留着补发，避免下次挂载又跳一次。
  pendingPage = null
  for (const listener of listeners) {
    try {
      listener(page)
    } catch (error) {
      warn('page listener failed', error)
    }
  }
}

/**
 * 订阅目标页变化。
 * @param fn - 收到要切换的页 id。
 * @returns 退订函数。若订阅时已有待处理页，会立刻补发一次。
 */
export function subscribePanelPage(fn: (page: string) => void): () => void {
  if (typeof fn !== 'function') return () => {}
  pageListeners.add(fn)
  if (pendingPage !== null) {
    const page = pendingPage
    pendingPage = null
    try {
      fn(page)
    } catch (error) {
      warn('page listener failed', error)
    }
  }
  return () => { pageListeners.delete(fn) }
}

function cloneSeed(seed: PanelSeed): PanelSeed {
  const next: PanelSeed = { ...seed }
  if (Array.isArray(seed.refImages)) next.refImages = seed.refImages.slice()
  return next
}

/** 打开面板并带上种子（参考图 / 首帧 / 目标页）。 */
export function openPanelWithSeed(seed: PanelSeed): void {
  if (seed === null || seed === undefined || typeof seed !== 'object') return
  try {
    showPanel()
  } catch (error) {
    warn('showPanel failed', error)
  }
  pendingSeed = cloneSeed(seed)
  for (const listener of [...seedListeners]) {
    try {
      listener()
    } catch (error) {
      warn('seed listener failed', error)
    }
  }
}

/** 取出并清空待处理种子（没有时返回 null）。 */
export function takePanelSeed(): PanelSeed | null {
  const seed = pendingSeed
  pendingSeed = null
  return seed === null ? null : cloneSeed(seed)
}

/**
 * 订阅种子到达。
 * @param fn - 收到通知后调用 `takePanelSeed()` 取走。
 * @returns 退订函数。若订阅时已有待处理种子，会立刻补发一次。
 */
export function subscribePanelSeed(fn: () => void): () => void {
  if (typeof fn !== 'function') return () => {}
  seedListeners.add(fn)
  if (pendingSeed !== null) {
    try {
      fn()
    } catch (error) {
      warn('seed listener failed', error)
    }
  }
  return () => { seedListeners.delete(fn) }
}
