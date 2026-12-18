/**
 * 1.4.0 · 可拖拽产物图：优先用官方 `DraggableImage` + `ctx.fileDrag.actions`，
 * 让产物图能像对话里的原图一样拖回输入框 / 拖到其它应用；服务或组件不可用时
 * 回退普通 `<img>`，不新增任何硬依赖。
 *
 * 两个注入点：
 *  - `setFileDragActions(actions)`：client/index.ts 在 `ctx.inject(['fileDrag'])`
 *    就绪后把 `scope.fileDrag.actions` 交进来；卸载时传 undefined 清除。
 *  - `AgnesImage`：P4/P7 把原来的 `<img>` 换成它即可（props 保持 img 习惯）。
 * 官方 `DraggableImage` 通过 shell `require('@deepseek-ai/dsh-client-ui-primitives/client')`
 * 懒解析（不写进静态依赖；package.json 的 dsh.client.inject 需要由接入方补上
 * 两个官方包名，缺了也只是回退普通 img）。
 */
import { createElement, shellRequire } from './react-shim.ts'

export interface AgnesImageProps {
  src: string
  alt?: string
  name?: string
  className?: string
  style?: Record<string, unknown>
  onError?: () => void
  onClick?: () => void
}

interface FileDragActionsLike {
  prepare: (source: unknown, signal: AbortSignal) => Promise<unknown>
  reportFailure: () => void
}

let fileDragActions: FileDragActionsLike | undefined
let draggableImageComponent: unknown

/** 注入/清除官方 fileDrag 动作（只接受带 `prepare` 的动作对象）。 */
export function setFileDragActions(actions: unknown): void {
  if (actions !== null && typeof actions === 'object' && typeof (actions as FileDragActionsLike).prepare === 'function') {
    fileDragActions = actions as FileDragActionsLike
  } else {
    fileDragActions = undefined
  }
}

/** 当前是否已有可用的文件拖拽动作（供诊断/冒烟）。 */
export function getFileDragActions(): FileDragActionsLike | undefined {
  return fileDragActions
}

/** 懒解析官方 DraggableImage；只缓存成功结果，服务后来可用时仍能拿到。 */
function resolveDraggableImage(): unknown {
  if (draggableImageComponent !== undefined && draggableImageComponent !== null) return draggableImageComponent
  try {
    const primitives = shellRequire('@deepseek-ai/dsh-client-ui-primitives/client')
    const candidate = primitives?.DraggableImage
    if (candidate !== undefined && candidate !== null) {
      draggableImageComponent = candidate
      return candidate
    }
  } catch (error) {
    console.warn('[dsh-agnes-studio] DraggableImage unavailable; falling back to plain img:', error)
  }
  return undefined
}

/** 给官方 DraggableImage 的导出名：显式 name 优先，其次 URL 文件名 / alt。 */
function fileNameFor(src: string, name?: string, alt?: string): string {
  if (typeof name === 'string' && name.trim() !== '') return name
  if (typeof src === 'string' && src !== '' && !src.startsWith('data:') && !src.startsWith('blob:')) {
    const clean = (src.split('?')[0] ?? src).split('#')[0] ?? src
    const base = clean.split(/[\\/]/).pop()
    if (base !== undefined && base !== '') {
      try {
        return decodeURIComponent(base)
      } catch {
        return base
      }
    }
  }
  if (typeof alt === 'string' && alt.trim() !== '') return alt
  return 'image'
}

/**
 * 可拖拽图片组件：优先官方 DraggableImage（需要 fileDrag actions 同时可用），
 * 任何异常或缺失都回退普通 `<img>`。
 * @param props - 与普通 img 对齐的参数子集。
 */
export function AgnesImage(props: AgnesImageProps): unknown {
  const src = typeof props.src === 'string' ? props.src : ''
  const alt = props.alt ?? props.name ?? ''
  const plainProps: Record<string, unknown> = { src, alt }
  if (props.className !== undefined) plainProps.className = props.className
  if (props.style !== undefined) plainProps.style = props.style
  if (typeof props.onError === 'function') plainProps.onError = props.onError
  if (typeof props.onClick === 'function') plainProps.onClick = props.onClick

  try {
    const actions = fileDragActions
    if (actions !== undefined) {
      const Draggable = resolveDraggableImage()
      if (Draggable !== undefined) {
        const draggableProps: Record<string, unknown> = {
          fileDrag: actions,
          src,
          name: fileNameFor(src, props.name, props.alt),
          alt,
        }
        if (props.className !== undefined) draggableProps.className = props.className
        if (props.style !== undefined) draggableProps.style = props.style
        if (typeof props.onError === 'function') draggableProps.onError = props.onError
        if (typeof props.onClick === 'function') draggableProps.onClick = props.onClick
        return createElement(Draggable, draggableProps)
      }
    }
  } catch (error) {
    console.warn('[dsh-agnes-studio] DraggableImage render failed; falling back to plain img:', error)
  }
  return createElement('img', plainProps)
}
