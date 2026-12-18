/**
 * 1.4.0 · 右侧栏产物查看：用官方 `ctx.sidebarRight.openContent` + tab 类型注册，
 * 把图片/视频产物开进 DSH 右侧 Sidebar（可停靠、可浮窗、可拖拽移动）。
 *
 * 分两层：
 *  - `openMediaInSidebar(url, kind, name)`：由 media-library-panel 等调用；服务
 *    不存在（旧宿主 / 精简 profile）或停靠态无会话（`openContent` 会 throw）时
 *    返回 false，调用方回退现有面板内查看器，绝不抛。
 *  - `MediaTabBody`：注册进 keyed slot `sidebar.right.pane.tab`（key 为 tab 类型
 *    id）。框架注入的 `useTabInfo()` 给出 `tab.navigation.params`（即
 *    `openContent` 传入的正文），据此渲染 `<img>` / `<video controls>` + 下载按钮。
 *
 * tab 类型定义与正文两阶段注册都在 client/index.ts 的 `ctx.inject` 就绪后完成；
 * 这里的模块只保存服务引用与渲染组件。
 */
import { createElement } from './react-shim.ts'
import { t, useI18n } from './i18n.ts'
import { AgnesImage } from './drag-image.tsx'
import { downloadViaFileActions } from './file-actions'

/** tab 类型实现的唯一 id，同时也是 keyed slot 的 key。 */
export const MEDIA_TAB_ID = '@dsh-agnes-studio/media'
/** tab 类型判别名：`openContent(MEDIA_TAB_KIND, ...)`。 */
export const MEDIA_TAB_KIND = 'agnes-media'

export interface MediaTabParams {
  url: string
  kind: 'image' | 'video'
  name: string
}

interface SidebarRightLike {
  openContent?: (kind: string, content: unknown, options?: { key?: string }) => void
}

let sidebarRightService: SidebarRightLike | undefined
let sidebarRightHost: unknown

/** 注入/清除官方 `sidebarRight` 服务；返回只清除本次绑定的清理函数。 */
export function setSidebarRight(service: unknown): () => void {
  if (service !== null && typeof service === 'object' && typeof (service as SidebarRightLike).openContent === 'function') {
    sidebarRightService = service as SidebarRightLike
    return () => {
      if (sidebarRightService === service) sidebarRightService = undefined
    }
  }
  return () => {}
}

/** 记录客户端 ctx，作为服务未显式注入时的按需解析入口（同 file-actions 的做法）。 */
export function setSidebarRightHost(host: unknown): void {
  sidebarRightHost = host
}

function resolveSidebarRight(): SidebarRightLike | undefined {
  if (sidebarRightService !== undefined) return sidebarRightService
  const host = sidebarRightHost as { get?: (name: string) => unknown; sidebarRight?: unknown } | undefined
  if (host === undefined || host === null) return undefined
  try {
    const fromGet = typeof host.get === 'function' ? host.get('sidebarRight') : undefined
    if (fromGet !== null && typeof fromGet === 'object' && typeof (fromGet as SidebarRightLike).openContent === 'function') {
      sidebarRightService = fromGet as SidebarRightLike
      return sidebarRightService
    }
  } catch { /* 服务未提供 / 上下文不可读：继续尝试属性访问 */ }
  try {
    const direct = host.sidebarRight
    if (direct !== null && typeof direct === 'object' && typeof (direct as SidebarRightLike).openContent === 'function') {
      sidebarRightService = direct as SidebarRightLike
      return sidebarRightService
    }
  } catch { /* ignore */ }
  return undefined
}

function deriveName(url: string, kind: 'image' | 'video'): string {
  if (typeof url === 'string' && url !== '' && !url.startsWith('data:') && !url.startsWith('blob:')) {
    const clean = (url.split('?')[0] ?? url).split('#')[0] ?? url
    const base = clean.split(/[\\/]/).pop()
    if (base !== undefined && base !== '') {
      try {
        return decodeURIComponent(base)
      } catch {
        return base
      }
    }
  }
  return kind === 'video' ? t('视频产物') : t('图片产物')
}

/**
 * 在官方右侧栏打开一个图片 / 视频产物。
 * @param url - 产物地址（媒体路由 / dataURL / blob URL）。
 * @param kind - `'image'` 或 `'video'`。
 * @param name - 标签与下载文件名。
 * @returns 是否已发起打开；服务缺失 / 无会话 / 调用抛错返回 false（不抛）。
 */
export function openMediaInSidebar(url: string, kind: 'image' | 'video', name: string): boolean {
  try {
    if (typeof url !== 'string' || url === '') return false
    const service = resolveSidebarRight()
    if (service === undefined || typeof service.openContent !== 'function') return false
    const mediaKind: 'image' | 'video' = kind === 'video' ? 'video' : 'image'
    const label = typeof name === 'string' && name !== '' ? name : deriveName(url, mediaKind)
    // key 用 url：同一产物重复打开时复用/聚焦已有 tab，不堆一排重复标签。
    service.openContent(MEDIA_TAB_KIND, { url, kind: mediaKind, name: label }, { key: url })
    return true
  } catch (error) {
    console.warn('[dsh-agnes-studio] sidebarRight.openContent failed; falling back to in-panel viewer:', error)
    return false
  }
}

// ─── 正文渲染 ───────────────────────────────────────────────────────────────

const wrapStyle: Record<string, string> = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: '0',
  padding: '12px',
  gap: '10px',
  boxSizing: 'border-box',
}

const emptyStyle: Record<string, string> = {
  ...wrapStyle,
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-secondary, inherit)',
  fontSize: '12px',
  textAlign: 'center',
}

const viewerStyle: Record<string, string> = {
  flex: '1 1 auto',
  minHeight: '0',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'auto',
  borderRadius: '10px',
  background: 'var(--dsw-alias-card-fill, rgba(127,127,127,0.06))',
}

const mediaStyle: Record<string, string> = {
  maxWidth: '100%',
  maxHeight: '100%',
  objectFit: 'contain',
  borderRadius: '8px',
  display: 'block',
}

const footerStyle: Record<string, string> = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  justifyContent: 'space-between',
  flex: '0 0 auto',
}

const nameStyle: Record<string, string> = {
  fontSize: '12px',
  color: 'var(--dsw-alias-label-secondary, inherit)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: '0',
}

const buttonStyle: Record<string, string> = {
  padding: '4px 10px',
  borderRadius: '8px',
  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
  background: 'var(--dsw-alias-card-fill, transparent)',
  color: 'inherit',
  cursor: 'pointer',
  fontSize: '12px',
  fontFamily: 'inherit',
  flex: '0 0 auto',
}

function readMediaParams(info: unknown): MediaTabParams | null {
  const params = (info as { tab?: { navigation?: { params?: unknown } } } | null | undefined)?.tab?.navigation?.params
  if (params === null || params === undefined || typeof params !== 'object') return null
  const record = params as Record<string, unknown>
  const url = typeof record.url === 'string' ? record.url : ''
  if (url === '') return null
  const kind: 'image' | 'video' = record.kind === 'video' ? 'video' : 'image'
  const name = typeof record.name === 'string' && record.name !== '' ? record.name : deriveName(url, kind)
  return { url, kind, name }
}

/**
 * `sidebar.right.pane.tab` 的正文（key = MEDIA_TAB_ID）。
 * 通过框架注入的 `useTabInfo()` 读取 `tab.navigation.params`。
 */
export function MediaTabBody(props: { useTabInfo?: () => unknown } & Record<string, unknown>): unknown {
  useI18n()
  let info: unknown = null
  try {
    if (props !== null && typeof props === 'object' && typeof props.useTabInfo === 'function') {
      info = props.useTabInfo()
    }
  } catch (error) {
    console.warn('[dsh-agnes-studio] useTabInfo failed in media tab:', error)
  }
  const media = readMediaParams(info)
  if (media === null) {
    return createElement('div', {
      className: 'agnes-sidebar-tab agnes-sidebar-tab-empty',
      'data-agnes-sidebar-media': 'empty',
      style: emptyStyle,
    }, t('无法查看此内容：缺少产物地址'))
  }

  const onDownload = (): void => {
    try {
      void downloadViaFileActions(media.url, media.name, media.kind === 'video' ? 'video/mp4' : undefined)
    } catch (error) {
      console.warn('[dsh-agnes-studio] media tab download failed:', error)
    }
  }

  const mediaNode = media.kind === 'video'
    ? createElement('video', {
      src: media.url,
      controls: true,
      preload: 'metadata',
      style: mediaStyle,
      'data-agnes-sidebar-video': '',
    })
    : createElement(AgnesImage, {
      src: media.url,
      alt: media.name,
      name: media.name,
      style: mediaStyle,
    })

  return createElement('div', {
    className: 'agnes-sidebar-tab',
    'data-agnes-sidebar-media': media.kind,
    style: wrapStyle,
  },
  createElement('div', { className: 'agnes-sidebar-viewer', style: viewerStyle }, mediaNode),
  createElement('div', { className: 'agnes-sidebar-footer', style: footerStyle },
    createElement('span', { className: 'agnes-sidebar-name', title: media.name, style: nameStyle }, media.name),
    createElement('button', {
      type: 'button',
      className: 'agnes-sidebar-download',
      title: t('下载'),
      onClick: onDownload,
      style: buttonStyle,
    }, t('下载')),
  ))
}
