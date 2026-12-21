/**
 * 1.5.0 · 全屏图片查看器（灯箱）—— 面板内可复用的查看器。
 *
 * 【为什么加】社区同类图片插件把「全屏查看 + 缩放/平移/双指/键盘」作为核心体验：
 * 生成图多是 1024×1024 以上的大图，面板预览区只有几百像素宽，看不清细节就只能
 * 下载到本地再看。这里提供一个纯本地、不产生费用的查看器：
 *   - 滚轮以指针为锚点缩放（1× ~ 8×），双指捏合缩放，放大后拖动平移；
 *   - 双击在「适应」与 2.5× 之间切换；工具栏有 − / 百分比 / ＋ / 适应 / 关闭；
 *   - 键盘：Esc 关闭，←/→ 切换图片，+/- 缩放，0 复位；
 *   - 多张图时显示上一张 / 下一张与「第 i / N 张」。
 *
 * 【落点】`position: absolute; inset: 0` 盖在调用方页面根节点内（与素材库大图
 * 遮罩同一约定），不会逃出浮层面板，也不会把宿主页面锁住。调用方负责决定「有
 * 哪些图、当前第几张」，这里只做展示与交互（与工作区的纯展示约定一致）。
 */
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t } from './i18n.ts'

/** 灯箱里的一张图。 */
export interface LightboxItem {
  src: string
  /** `src` 挂了时的备用地址（本地副本失效 → 回落厂商 URL）。 */
  fallbackSrc?: string
  alt?: string
}

/** 查看器入参。 */
export interface ImageLightboxProps {
  items: LightboxItem[]
  index: number
  onIndexChange?: (index: number) => void
  onClose: () => void
  /** 底部动作条（如「插入参考图 / 复制 rel」），按当前条目渲染。 */
  renderActions?: (item: LightboxItem, index: number) => unknown
}

const MIN_SCALE = 1
const MAX_SCALE = 8
const ZOOM_STEP = 1.25

interface ViewState {
  scale: number
  x: number
  y: number
}

const clampScale = (scale: number): number => {
  if (!Number.isFinite(scale)) return MIN_SCALE
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

/** 缩到「适应」时把平移归零，避免图片停在角落。 */
const settle = (next: ViewState): ViewState => (next.scale <= MIN_SCALE + 0.001 ? { scale: MIN_SCALE, x: 0, y: 0 } : next)

export function ImageLightbox(props: ImageLightboxProps): unknown {
  const items: LightboxItem[] = Array.isArray(props.items) ? props.items : []
  const rawIndex = typeof props.index === 'number' ? props.index : 0
  const index = items.length === 0 ? 0 : Math.min(items.length - 1, Math.max(0, rawIndex))
  const item = items[index]
  const { onClose, onIndexChange, renderActions } = props

  const [view, setView] = useState({ scale: MIN_SCALE, x: 0, y: 0 } as ViewState)
  const [broken, setBroken] = useState(false)
  const stageRef = useRef(null as HTMLElement | null)
  /** 当前按在画面上的指针（pointerId → 最近一次坐标）。 */
  const pointersRef = useRef(new Map() as Map<number, { x: number; y: number }>)
  /** 双指手势的起始状态（单指平移按每次移动的增量算，不需要记起始）。 */
  const pinchRef = useRef(null as null | {
    dist: number
    midX: number
    midY: number
    baseScale: number
    baseX: number
    baseY: number
  })

  // 换图：缩放与错误状态都重来
  useEffect(() => {
    setView({ scale: MIN_SCALE, x: 0, y: 0 })
    setBroken(false)
    pointersRef.current.clear()
    pinchRef.current = null
  }, [index, item?.src])

  /** 以屏幕坐标 (dx, dy)（相对舞台中心）为锚点缩放。 */
  const zoomAt = (dx: number, dy: number, factor: number): void => {
    setView((prev: ViewState) => {
      const nextScale = clampScale(prev.scale * factor)
      if (nextScale === prev.scale) return prev
      const k = nextScale / prev.scale
      return settle({ scale: nextScale, x: dx * (1 - k) + prev.x * k, y: dy * (1 - k) + prev.y * k })
    })
  }

  const zoomBy = (factor: number): void => {
    zoomAt(0, 0, factor)
  }

  const resetView = (): void => {
    setView({ scale: MIN_SCALE, x: 0, y: 0 })
  }

  const step = (dir: number): void => {
    if (items.length < 2 || typeof onIndexChange !== 'function') return
    onIndexChange((index + dir + items.length) % items.length)
  }

  // 键盘：Esc 关、←/→ 换图、+/- 缩放、0 复位。
  // 必须在 document 的捕获阶段拦下并 stopPropagation：面板壳（seat.tsx）在 document
  // 冒泡阶段也监听 Escape 并会隐藏整个面板 —— 不拦的话按 Esc 关灯箱会把面板一起关掉。
  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      const target = ev.target as HTMLElement | null
      const tag = target?.tagName ?? ''
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      let handled = true
      if (ev.key === 'Escape') {
        onClose()
      } else if (ev.key === 'ArrowLeft') {
        step(-1)
      } else if (ev.key === 'ArrowRight') {
        step(1)
      } else if (ev.key === '+' || ev.key === '=') {
        zoomBy(ZOOM_STEP)
      } else if (ev.key === '-' || ev.key === '_') {
        zoomBy(1 / ZOOM_STEP)
      } else if (ev.key === '0') {
        resetView()
      } else {
        handled = false
      }
      if (handled) {
        ev.preventDefault()
        ev.stopPropagation()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  })

  // 滚轮缩放：挂原生非 passive 监听，才能 preventDefault 阻止背后的页面滚动
  useEffect(() => {
    const stage = stageRef.current
    if (stage === null || typeof stage.addEventListener !== 'function') return undefined
    const onWheel = (ev: WheelEvent): void => {
      ev.preventDefault()
      const rect = stage.getBoundingClientRect()
      const dx = ev.clientX - (rect.left + rect.width / 2)
      const dy = ev.clientY - (rect.top + rect.height / 2)
      zoomAt(dx, dy, ev.deltaY < 0 ? 1.15 : 1 / 1.15)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => { stage.removeEventListener('wheel', onWheel) }
  })

  const stageCenter = (): { x: number; y: number } => {
    const stage = stageRef.current
    if (stage === null) return { x: 0, y: 0 }
    const rect = stage.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }

  const beginPinch = (): void => {
    const pts = [...pointersRef.current.values()]
    if (pts.length < 2) return
    const [a, b] = pts
    pinchRef.current = {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      baseScale: view.scale,
      baseX: view.x,
      baseY: view.y,
    }
  }

  const onPointerDown = (ev: Event): void => {
    const e = ev as PointerEvent
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 2) beginPinch()
  }

  const onPointerMove = (ev: Event): void => {
    const e = ev as PointerEvent
    const map = pointersRef.current
    const prev = map.get(e.pointerId)
    if (prev === undefined) return
    map.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (map.size >= 2) {
      const pinch = pinchRef.current
      const pts = [...map.values()]
      if (pinch === null || pts.length < 2) { beginPinch(); return }
      const [a, b] = pts
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
      const midX = (a.x + b.x) / 2
      const midY = (a.y + b.y) / 2
      const nextScale = clampScale(pinch.baseScale * (dist / pinch.dist))
      const k = nextScale / pinch.baseScale
      const center = stageCenter()
      setView(settle({
        scale: nextScale,
        x: (midX - center.x) - k * ((pinch.midX - center.x) - pinch.baseX),
        y: (midY - center.y) - k * ((pinch.midY - center.y) - pinch.baseY),
      }))
      return
    }

    // 单指/单键拖动只在放大后平移（适应状态拖了也没意义，反而把图拖出画面）
    setView((cur: ViewState) => {
      if (cur.scale <= MIN_SCALE + 0.001) return cur
      return { ...cur, x: cur.x + (e.clientX - prev.x), y: cur.y + (e.clientY - prev.y) }
    })
  }

  const endPointer = (ev: Event): void => {
    const e = ev as PointerEvent
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
  }

  const onDoubleClick = (ev: Event): void => {
    const e = ev as MouseEvent
    if (view.scale > MIN_SCALE + 0.05) {
      resetView()
      return
    }
    const center = stageCenter()
    zoomAt(e.clientX - center.x, e.clientY - center.y, 2.5 / view.scale)
  }

  if (item === undefined || item === null) return null

  const stop = (e: Event): void => { e.stopPropagation() }
  const btn = (label: string, title: string, onClick: (e: Event) => void, extra?: Record<string, unknown>): unknown =>
    createElement('button', {
      type: 'button',
      className: 'agnes-lightbox-btn',
      title,
      'aria-label': title,
      onClick: (e: Event) => { e.stopPropagation(); onClick(e) },
      ...extra,
    }, label)

  const img = createElement('img', {
    key: `${index}:${item.src}`,
    src: item.src,
    alt: item.alt ?? '',
    className: 'agnes-lightbox-img',
    draggable: false,
    style: { transform: `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px) scale(${view.scale})` },
    onClick: stop,
    onDoubleClick: (e: Event) => { e.stopPropagation(); onDoubleClick(e) },
    onError: (e: Event) => {
      const el = e.currentTarget as HTMLImageElement
      const ds = el.dataset
      if (item.fallbackSrc && ds && ds.fb !== '1') {
        ds.fb = '1'
        el.src = item.fallbackSrc
        return
      }
      setBroken(true)
    },
  })

  // 不用 role="dialog"：宿主里的主题插件会给 [role="dialog"] 统一套半透明底色/圆角
  // （实测把查看器背景改成透明，底下的参数区透上来）。用普通 region + 自身样式。
  return createElement('div', {
    className: 'agnes-lightbox',
    role: 'region',
    'aria-label': t('图片查看器'),
    onClick: (e: Event) => { if (e.target === e.currentTarget) onClose() },
  },
    createElement('div', {
      className: 'agnes-lightbox-stage',
      ref: stageRef,
      onClick: (e: Event) => { if (e.target === e.currentTarget) onClose() },
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
    },
      broken
        ? createElement('div', { className: 'agnes-lightbox-broken' },
            t('这张图加载失败'),
            item.alt ? createElement('div', { className: 'agnes-lightbox-broken-alt' }, item.alt) : null)
        : img,
    ),
    createElement('div', { className: 'agnes-lightbox-top', onClick: stop },
      items.length > 1
        ? createElement('span', { className: 'agnes-lightbox-count' }, t('{0} / {1}', [index + 1, items.length]))
        : null,
      createElement('div', { className: 'agnes-lightbox-zoom' },
        btn('−', t('缩小'), () => { zoomBy(1 / ZOOM_STEP) }, { disabled: view.scale <= MIN_SCALE + 0.001 }),
        createElement('span', { className: 'agnes-lightbox-pct' }, `${Math.round(view.scale * 100)}%`),
        btn('＋', t('放大'), () => { zoomBy(ZOOM_STEP) }, { disabled: view.scale >= MAX_SCALE - 0.001 }),
        btn(t('适应'), t('适应窗口（双击也可切换）'), () => { resetView() }),
      ),
      createElement('button', {
        type: 'button',
        className: 'agnes-lightbox-close',
        title: t('关闭'),
        'aria-label': t('关闭'),
        onClick: (e: Event) => { e.stopPropagation(); onClose() },
      }, '✕'),
    ),
    items.length > 1
      ? createElement('button', {
          type: 'button',
          className: 'agnes-lightbox-nav agnes-lightbox-prev',
          title: t('上一张'),
          'aria-label': t('上一张'),
          onClick: (e: Event) => { e.stopPropagation(); step(-1) },
        }, '‹')
      : null,
    items.length > 1
      ? createElement('button', {
          type: 'button',
          className: 'agnes-lightbox-nav agnes-lightbox-next',
          title: t('下一张'),
          'aria-label': t('下一张'),
          onClick: (e: Event) => { e.stopPropagation(); step(1) },
        }, '›')
      : null,
    item.alt || typeof renderActions === 'function'
      ? createElement('div', { className: 'agnes-lightbox-bottom', onClick: stop },
          item.alt ? createElement('div', { className: 'agnes-lightbox-caption', title: item.alt }, item.alt) : null,
          typeof renderActions === 'function' ? renderActions(item, index) : null,
        )
      : null,
  )
}
