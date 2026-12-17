/**
 * 下载 / 复制的统一出口：优先走 DSH 官方 fileActions，服务不存在时回退旧行为。
 *
 * 为什么要这一层：
 *  - 官方 `@deepseek-ai/dsh-client-ui-file-actions` 的 `ctx.fileActions` 负责
 *    「原始字节下载 / 图片复制到剪贴板」，Desktop 上还能拿到真实保存路径；
 *    直接在面板里造 `<a download>` 在 Desktop 壳里不会进入官方下载链路。
 *  - 但它是**可选服务**：精简 profile、离线 smoke、旧宿主里可能没有。历史教训
 *    是别把可选服务写进 client/index.ts 的 `inject`（缺失时 apply 会被无限期
 *    挂起，插件「装好了却没入口」），所以这里运行时按需取，取不到/调用失败
 *    一律回退到原来的 anchor 下载 / clipboard 写文本。
 *
 * ctx 的传递：面板组件是槽位渲染出来的，拿不到客户端 Cordis ctx（见 index.ts
 * 里 setDockCloser 同款问题）。因此 index.ts 的 apply 只调一次
 * `setFileActionsContext(ctx)` 注册上下文，其余组件只调本模块的函数。
 * 本文件不 import React / cordis 运行时，可在 Node 里直接加载做 smoke 测试。
 */

/** 官方 fileActions 服务里本模块用到的那部分（对齐 dsh-client-ui-file-actions 的 FileActions）。 */
export interface HostFileActions {
  save(
    source: { url: string; name?: string; mediaType?: string; read?: (signal: AbortSignal) => Promise<Blob> },
    mode: 'download' | 'saveAs',
  ): Promise<{ status: 'cancelled' } | { status: 'requested' } | { status: 'saved'; path: string }>
  copyImage(source: { url: string; name?: string; mediaType?: string }): Promise<void>
  readonly canSaveAs?: boolean
}

interface ContextLike {
  get?: (name: string) => unknown
  fileActions?: unknown
}

/** apply 时注册的客户端上下文（仅用于运行时按需解析 fileActions）。 */
let hostContext: ContextLike | undefined

/**
 * 注册客户端 Cordis 上下文，供组件运行时按需拿 fileActions。
 * 传 undefined 可清除（测试用 / 卸载清理）。
 * @param ctx - client/index.ts apply 收到的 ctx。
 */
export function setFileActionsContext(ctx: unknown): void {
  hostContext = ctx !== null && typeof ctx === 'object' ? ctx as ContextLike : undefined
}

/**
 * 运行时解析官方 fileActions 服务。
 *
 * 先走 `ctx.get('fileActions')`（Cordis 官方取值方式），拿不到再看属性
 * `ctx.fileActions`。任何一步抛错都当作服务不可用，绝不往外抛。
 * @returns 服务对象（至少有一个可用方法时）；不可用返回 undefined。
 */
export function getHostFileActions(): HostFileActions | undefined {
  const ctx = hostContext
  if (ctx === undefined) return undefined
  let service: unknown
  try {
    service = typeof ctx.get === 'function' ? ctx.get('fileActions') : undefined
    if (service === undefined || service === null) service = ctx.fileActions
  } catch {
    return undefined
  }
  if (service === null || typeof service !== 'object') return undefined
  const actions = service as Partial<HostFileActions>
  if (typeof actions.save !== 'function' && typeof actions.copyImage !== 'function') return undefined
  return service as HostFileActions
}

/** 把相对地址转成绝对地址（官方 fileActions 需要可 fetch 的同源 URL）。 */
function absoluteUrl(url: string): string {
  try {
    const href = typeof location !== 'undefined' ? location?.href : undefined
    if (typeof href === 'string' && href !== '') return new URL(url, href).href
  } catch { /* 非法 URL / 不可用：原样交给下游 */ }
  return url
}

/**
 * 旧的 anchor 下载兜底。
 *
 * 保留原因：离线 smoke、精简 profile、旧宿主里没有官方 fileActions 服务；
 * 此时必须还能把文件交给浏览器下载。用临时 `<a download>` 点击，不导航当前页。
 */
function fallbackAnchorDownload(url: string, name?: string): boolean {
  try {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false
    const a = document.createElement('a')
    a.href = url
    if (name !== undefined && name !== '') a.download = name
    a.target = '_blank'
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    return true
  } catch {
    return false
  }
}

/**
 * 下载文件：有官方 fileActions 时调 `save(source, 'download')`，否则回退 anchor。
 * 官方调用失败（源不可 fetch / 服务抛错）也回退，不让「官方下载挂了」变成
 * 「点了下载没反应」。用户主动取消（cancelled）不算失败，不回退。
 * @param url - 文件地址（可相对，按当前页面解析为绝对地址）。
 * @param name - 建议文件名。
 * @param mediaType - 可选 MIME。
 * @returns 是否已发起下载（取消 / 失败返回 false）。
 */
export async function downloadViaFileActions(url: string, name?: string, mediaType?: string): Promise<boolean> {
  const target = absoluteUrl(url)
  const actions = getHostFileActions()
  if (actions !== undefined && typeof actions.save === 'function') {
    try {
      const source: { url: string; name?: string; mediaType?: string } = { url: target }
      if (name !== undefined && name !== '') source.name = name
      if (mediaType !== undefined && mediaType !== '') source.mediaType = mediaType
      const result = await actions.save(source, 'download')
      if (result !== null && typeof result === 'object' && result.status === 'cancelled') return false
      return true
    } catch (error) {
      console.warn('[dsh-agnes-studio] fileActions.save failed; falling back to anchor download', error)
    }
  }
  return fallbackAnchorDownload(target, name)
}

/**
 * 写文本到剪贴板。
 *
 * 官方 fileActions 只提供**图片**复制（copyImage），没有文本复制接口，所以
 * 文本类复制（诊断信息 / SRT / rel 路径 / 提示词）仍然用浏览器 Clipboard API；
 * 统一收在这里便于替换与检查，也避免各处重复判空。
 * @param text - 要复制的文本。
 * @returns 是否写入成功（非安全上下文 / 权限被拒返回 false）。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * 复制图片到剪贴板（可粘贴为 PNG）：有官方 fileActions 时调 copyImage，
 * 失败或不可用时回退到旧行为 —— 用 clipboard.writeText 复制原始地址文本。
 *
 * 兜底保留原因：官方 copyImage 需要 fetch 源并解码成 PNG，厂商图可能被 CORS
 * 拒绝或环境没有 ClipboardItem；此时「复制链接」仍可用。
 * @param url - 原始图片地址（可相对；回退路径保持原行为，复制传入的原始字符串）。
 * @param name - 可选文件名，便于官方修正格式后缀。
 * @returns 是否成功。
 */
export async function copyImageViaFileActions(url: string, name?: string): Promise<boolean> {
  const actions = getHostFileActions()
  if (actions !== undefined && typeof actions.copyImage === 'function') {
    try {
      const source: { url: string; name?: string } = { url: absoluteUrl(url) }
      if (name !== undefined && name !== '') source.name = name
      await actions.copyImage(source)
      return true
    } catch (error) {
      console.warn('[dsh-agnes-studio] fileActions.copyImage failed; falling back to link copy', error)
    }
  }
  return copyTextToClipboard(url)
}
