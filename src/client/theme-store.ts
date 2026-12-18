/**
 * 1.4.0 · DSH 主题色系跟随：client/index.ts 订阅 `ctx.theme` 后写入，
 * panel.tsx 读取并设置 `data-ag-theme`。
 *
 * 默认 dark：theme 服务缺失（离线冒烟 / 精简 profile）时保持改造前的暗色面板，
 * 绝不因为拿不到主题而抛错。
 */
export type ColorScheme = 'light' | 'dark'

let scheme: ColorScheme = 'dark'
const listeners = new Set<() => void>()

export function getColorScheme(): ColorScheme {
  return scheme
}

/** 订阅色系变化；返回退订函数。 */
export function subscribeColorScheme(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/**
 * 写入当前色系。只接受 `'light' | 'dark'`（`'system'` 由宿主解析后再传进来），
 * 其它值忽略；值没变时不通知。
 * @param next - 解析后的色系。
 */
export function setColorScheme(next: ColorScheme): void {
  if (next !== 'light' && next !== 'dark') return
  if (scheme === next) return
  scheme = next
  for (const fn of [...listeners]) {
    try {
      fn()
    } catch (error) {
      console.warn('[dsh-agnes-studio] color-scheme listener failed:', error)
    }
  }
}
