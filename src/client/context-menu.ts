/**
 * 1.4.0 · 聊天图片右键菜单（`contextMenus` 服务）：两条动作
 *  - 「图生图」：把被点的图片作为参考图打开面板「生图」页；
 *  - 「作为视频首帧」：把被点的图片作为首帧打开面板「生视频」页（keyframe 模式）。
 *
 * 目标来自官方 image target（`{ url, name?, mediaType?, ... }`）。`url` 可能是
 * `blob:`（附件预览），离开当前页面 / 刷新后失效，所以动作执行时先
 * `fetch(url) → blob → dataURL` 固化；`data:` 原样用，http(s) 能取到字节也固化，
 * 取不到（CORS / 离线）则把原地址直接交给面板。失败时抛错，由菜单用
 * `failureLabel` 给出可读的恢复提示。
 */
import { t } from './i18n.ts'
import { openPanelWithSeed } from './nav-bus.ts'

interface ImageTargetLike {
  sessionId?: string
  url?: string
  name?: string
  mediaType?: string
  path?: string
}

interface MenuActionLike {
  id: string
  label: string
  failureLabel: string
  disabled?: boolean
  run: () => Promise<void>
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    try {
      if (typeof FileReader === 'function') {
        const reader = new FileReader()
        reader.onload = () => {
          const result = reader.result
          if (typeof result === 'string' && result !== '') resolve(result)
          else reject(new Error(t('无法读取这张图片')))
        }
        reader.onerror = () => { reject(reader.error ?? new Error(t('无法读取这张图片'))) }
        reader.readAsDataURL(blob)
        return
      }
    } catch { /* 继续走 arrayBuffer 兜底 */ }
    try {
      const bufferTask = typeof blob.arrayBuffer === 'function'
        ? blob.arrayBuffer()
        : Promise.reject(new Error(t('无法读取这张图片')))
      bufferTask.then((buffer) => {
        try {
          const bytes = new Uint8Array(buffer)
          let binary = ''
          const chunk = 0x8000
          for (let offset = 0; offset < bytes.length; offset += chunk) {
            const slice = Array.from(bytes.subarray(offset, Math.min(bytes.length, offset + chunk)))
            binary += String.fromCharCode.apply(null, slice as unknown as number[])
          }
          const base64 = typeof btoa === 'function' ? btoa(binary) : ''
          if (base64 === '') throw new Error(t('无法读取这张图片'))
          resolve('data:' + (blob.type || 'image/png') + ';base64,' + base64)
        } catch (error) {
          reject(error)
        }
      }, reject)
    } catch (error) {
      reject(error)
    }
  })
}

/**
 * 把图片地址解析成可跨面板使用的来源：blob: 必须转 dataURL；data: 原样；
 * 其它地址尽量取字节固化成 dataURL，失败回退原地址。
 * @param url - 图片地址。
 * @returns dataURL 或原地址。
 */
export async function resolveImageSource(url: string): Promise<string> {
  if (typeof url !== 'string' || url.trim() === '') throw new Error(t('图片地址不可用'))
  const trimmed = url.trim()
  if (trimmed.startsWith('data:')) return trimmed
  if (trimmed.startsWith('blob:')) {
    const response = await fetch(trimmed)
    if (response !== null && response !== undefined && response.ok === false) {
      throw new Error(t('无法读取这张图片'))
    }
    const blob = await response.blob()
    if (blob === null || blob === undefined) throw new Error(t('无法读取这张图片'))
    return blobToDataUrl(blob)
  }
  try {
    const response = await fetch(trimmed)
    if (response !== null && response !== undefined && response.ok !== false) {
      const blob = await response.blob()
      if (blob !== null && blob !== undefined && (typeof blob.size !== 'number' || blob.size > 0)
        && typeof blob.type === 'string' && blob.type.startsWith('image/')) {
        return await blobToDataUrl(blob)
      }
    }
  } catch { /* CORS / 离线：保留原地址 */ }
  return trimmed
}

/** 构造 image target 的菜单动作（失败由菜单用 failureLabel 提示）。 */
export function buildImageMenuActions(target: ImageTargetLike | null | undefined): MenuActionLike[] {
  const url = target !== null && target !== undefined && typeof target === 'object' && typeof target.url === 'string'
    ? target.url.trim()
    : ''
  const failureLabel = t('无法读取这张图片，请重试')
  return [
    {
      id: 'img2img',
      label: t('图生图'),
      failureLabel,
      disabled: url === '',
      run: async () => {
        const dataUrl = await resolveImageSource(url)
        openPanelWithSeed({ page: 'image', refImages: [dataUrl] })
      },
    },
    {
      id: 'video-first-frame',
      label: t('作为视频首帧'),
      failureLabel,
      disabled: url === '',
      run: async () => {
        const dataUrl = await resolveImageSource(url)
        openPanelWithSeed({ page: 'video', firstFrame: dataUrl, videoMode: 'keyframe' })
      },
    },
  ]
}

/**
 * 向 `ctx.contextMenus` 注册 image target 贡献（id/order 固定）。
 * @param contextMenus - 官方 contextMenus 服务。
 * @returns 注销函数；服务缺失/注册冲突返回空操作。
 */
export function registerImageContextMenu(contextMenus: unknown): () => void {
  try {
    const service = contextMenus as { register?: (contribution: unknown) => unknown } | null | undefined
    if (service === null || service === undefined || typeof service.register !== 'function') return () => {}
    const dispose = service.register({
      id: 'agnes-studio.image',
      target: 'image',
      order: 300,
      resolve: (target: ImageTargetLike) => buildImageMenuActions(target),
    })
    return typeof dispose === 'function' ? dispose as () => void : () => {}
  } catch (error) {
    console.warn('[dsh-agnes-studio] image context menu registration failed:', error)
    return () => {}
  }
}
