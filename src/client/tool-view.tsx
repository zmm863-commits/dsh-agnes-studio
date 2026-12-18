/**
 * 1.4.0 · `agnes_generate_image` 的对话工具卡（keyed slot `tool.call.toolview`）。
 *
 * 契约（dsh-client-ui-tool 的 `ToolCallOwnerProps`）：
 *  - `phase` 为 `'preparing' | 'start' | 'result'`，对应 `block`；
 *  - 参数走懒读器 `block.args`：字符串用 `args.text(key)`，非字符串用 `args.value(key)`
 *    （只在渲染时读，流式阶段会原地增长并随块刷新重新渲染）；
 *  - 结果阶段 `block.content` 里可能有官方 image block（`{ type:'image', attachment }`），
 *    用 owner 给的 Gateway 授权 `loadImage(attachment)` 换成可渲染的 `<img>`；
 *    `loadImage.peek` 有同步缓存时先用缓存；
 *  - 失败 / 没有 image block / loadImage 抛错时，**仍然渲染参数摘要**：
 *    这里返回 null 会让该工具行整片空白（keyed 命中会取代 generic 行）。
 *
 * 本组件不声明 `tool.call.images` 子槽（已被内置 read-image-row 占用，重复声明会
 * 在装载期抛错），图片直接用自己的 `<img>` 展示。
 */
import { createElement, useEffect, useState } from './react-shim.ts'
import { t, useI18n } from './i18n.ts'
import { openPanelPage } from './nav-bus.ts'
import { downloadViaFileActions } from './file-actions'

export interface AgnesImageToolViewProps {
  phase?: unknown
  block?: unknown
  toolName?: string
  loadImage?: unknown
  [key: string]: unknown
}

interface ImageAttachmentLike {
  attachmentId: string
  mediaType: string
  bytes?: number
  width?: number
  height?: number
  name?: string
}

interface ToolBlockLike {
  kind?: string
  args?: unknown
  content?: unknown
  isError?: boolean
  error?: { reason?: unknown; code?: unknown; name?: unknown }
}

interface ImageToolViewApi {
  peek?: (attachment: unknown) => unknown
}

const containerStyle: Record<string, unknown> = {
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '10px 12px',
  margin: '4px 0',
  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22))',
  borderRadius: '12px',
  background: 'var(--dsw-alias-card-fill, rgba(127,127,127,0.06))',
  color: 'inherit',
  fontSize: '12px',
  lineHeight: 1.45,
  boxSizing: 'border-box',
}

const headerStyle: Record<string, unknown> = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
}

const titleStyle: Record<string, unknown> = {
  fontSize: '12px',
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary, inherit)',
}

const statusStyle: Record<string, unknown> = {
  fontSize: '11px',
  color: 'var(--dsw-alias-label-secondary, inherit)',
  padding: '1px 7px',
  borderRadius: '999px',
  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22))',
  flex: '0 0 auto',
}

const summaryStyle: Record<string, unknown> = {
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
}

const rowStyle: Record<string, unknown> = {
  display: 'flex',
  gap: '6px',
  alignItems: 'flex-start',
}

const rowLabelStyle: Record<string, unknown> = {
  flex: '0 0 auto',
  minWidth: '44px',
  color: 'var(--dsw-alias-label-secondary, rgba(127,127,127,0.9))',
}

const rowValueStyle: Record<string, unknown> = {
  flex: '1 1 auto',
  minWidth: '0',
  wordBreak: 'break-word',
  whiteSpace: 'pre-wrap',
  color: 'var(--dsw-alias-label-primary, inherit)',
}

const clampStyle: Record<string, unknown> = {
  display: '-webkit-box',
  WebkitLineClamp: '4',
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
}

const imageWrapStyle: Record<string, unknown> = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: '0',
  borderRadius: '10px',
  overflow: 'hidden',
  background: 'var(--dsw-alias-card-fill-hover, rgba(127,127,127,0.08))',
}

const imageStyle: Record<string, unknown> = {
  display: 'block',
  maxWidth: '100%',
  maxHeight: '360px',
  width: 'auto',
  height: 'auto',
  objectFit: 'contain',
  borderRadius: '10px',
}

const actionsStyle: Record<string, unknown> = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flexWrap: 'wrap',
}

const buttonStyle: Record<string, unknown> = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 10px',
  borderRadius: '8px',
  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
  background: 'var(--dsw-alias-card-fill, transparent)',
  color: 'inherit',
  cursor: 'pointer',
  fontSize: '12px',
  fontFamily: 'inherit',
}

const fallbackStyle: Record<string, unknown> = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
}

const noteStyle: Record<string, unknown> = {
  fontSize: '12px',
  color: 'var(--dsw-alias-label-secondary, inherit)',
}

const errorStyle: Record<string, unknown> = {
  margin: '0',
  padding: '6px 8px',
  borderRadius: '8px',
  background: 'rgba(220, 60, 60, 0.10)',
  color: 'var(--dsw-alias-state-error, #e5484d)',
  fontFamily: 'var(--dsw-font-family-code, ui-monospace, monospace)',
  fontSize: '11px',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  maxHeight: '120px',
  overflow: 'auto',
}

function readArgText(block: ToolBlockLike | undefined, key: string): string {
  const args = block?.args as { text?: (key: string) => unknown; [key: string]: unknown } | null | undefined
  if (args === null || args === undefined) return ''
  try {
    if (typeof args.text === 'function') {
      const value = args.text(key)
      if (typeof value === 'string') return value
    }
  } catch { /* 读器抛错按缺失处理 */ }
  try {
    const direct = args[key]
    if (typeof direct === 'string') return direct
  } catch { /* ignore */ }
  return ''
}

function readArgValue(block: ToolBlockLike | undefined, key: string): unknown {
  const args = block?.args as { value?: (key: string) => unknown; [key: string]: unknown } | null | undefined
  if (args === null || args === undefined) return undefined
  try {
    if (typeof args.value === 'function') {
      const value = args.value(key)
      if (value !== undefined) return value
    }
  } catch { /* ignore */ }
  try {
    return args[key]
  } catch {
    return undefined
  }
}

/** 从结果内容里取第一个合法的 image block 的附件引用。 */
function findImageAttachment(content: unknown): ImageAttachmentLike | null {
  if (!Array.isArray(content)) return null
  for (const part of content) {
    if (part === null || typeof part !== 'object') continue
    const record = part as { type?: unknown; attachment?: unknown }
    if (record.type !== 'image') continue
    const attachment = record.attachment
    if (attachment === null || typeof attachment !== 'object' || Array.isArray(attachment)) continue
    const candidate = attachment as Record<string, unknown>
    if (typeof candidate.attachmentId !== 'string' || candidate.attachmentId.trim() === '') continue
    if (typeof candidate.mediaType !== 'string' || !candidate.mediaType.startsWith('image/')) continue
    return candidate as unknown as ImageAttachmentLike
  }
  return null
}

function peekImage(loadImage: unknown, attachment: ImageAttachmentLike | null): string | undefined {
  if (attachment === null) return undefined
  try {
    const api = loadImage as ImageToolViewApi | undefined
    if (api !== null && api !== undefined && typeof api.peek === 'function') {
      const cached = api.peek(attachment)
      if (typeof cached === 'string' && cached !== '') return cached
    }
  } catch { /* 缓存读取失败时走异步 loader */ }
  return undefined
}

function flattenText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (part === null || typeof part !== 'object') continue
    const record = part as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string' && record.text.trim() !== '') {
      parts.push(record.text.trim())
    }
  }
  return parts.join('\n')
}

function summarizeError(block: ToolBlockLike | undefined): string {
  const error = block?.error
  if (error !== null && typeof error === 'object') {
    if (typeof error.reason === 'string' && error.reason.trim() !== '') return error.reason.trim()
    if (typeof error.code === 'string' && error.code.trim() !== '') return error.code.trim()
    if (typeof error.name === 'string' && error.name.trim() !== '') return error.name.trim()
  }
  const text = flattenText(block?.content)
  return text.length > 300 ? text.slice(0, 300) + '…' : text
}

function extensionFor(mediaType: string | undefined): string {
  if (mediaType === 'image/jpeg') return 'jpg'
  if (mediaType === 'image/webp') return 'webp'
  if (mediaType === 'image/gif') return 'gif'
  return 'png'
}

function defaultFileName(attachmentId: string, mediaType: string | undefined): string {
  const short = attachmentId !== '' ? attachmentId.slice(0, 10) : String(Date.now().toString(36))
  return `agnes-image-${short}.${extensionFor(mediaType)}`
}

/**
 * `agnes_generate_image` 的专属工具卡：结果阶段显示图片与操作，其余阶段/失败时
 * 显示参数摘要（永远返回内容，不返回 null）。
 */
export function AgnesImageToolView(props: AgnesImageToolViewProps): unknown {
  useI18n()
  const safeProps = (props !== null && typeof props === 'object' ? props : {}) as AgnesImageToolViewProps
  const block = safeProps.block as ToolBlockLike | undefined
  const rawPhase = safeProps.phase
  const phase: 'preparing' | 'start' | 'result' = rawPhase === 'result' || (rawPhase === undefined && block?.kind === 'tool-result')
    ? 'result'
    : rawPhase === 'start'
      ? 'start'
      : 'preparing'
  const isResult = phase === 'result'
  const isError = isResult && block?.isError === true
  const attachment = isResult && !isError ? findImageAttachment(block?.content) : null
  const attachmentId = attachment !== null ? attachment.attachmentId : ''
  const loadImage = safeProps.loadImage

  const [imageUrl, setImageUrl] = useState(() => peekImage(loadImage, attachment) ?? null)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    if (attachment === null || attachmentId === '') {
      setImageUrl(null)
      setLoadFailed(false)
      return undefined
    }
    const peeked = peekImage(loadImage, attachment)
    if (peeked !== undefined) {
      setImageUrl(peeked)
      setLoadFailed(false)
      return undefined
    }
    if (typeof loadImage !== 'function') {
      setImageUrl(null)
      setLoadFailed(true)
      return undefined
    }
    let cancelled = false
    setImageUrl(null)
    setLoadFailed(false)
    Promise.resolve()
      .then(() => (loadImage as (value: ImageAttachmentLike) => Promise<unknown>)(attachment))
      .then((url) => {
        if (cancelled) return
        if (typeof url === 'string' && url !== '') setImageUrl(url)
        else setLoadFailed(true)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setLoadFailed(true)
        console.warn('[dsh-agnes-studio] image tool card loadImage failed:', error)
      })
    return () => { cancelled = true }
  }, [attachmentId, loadImage])

  const prompt = readArgText(block, 'prompt')
  const model = readArgText(block, 'model')
  const ratio = readArgText(block, 'ratio')
  const size = readArgText(block, 'size')
  const seedRaw = readArgValue(block, 'seed')
  const seed = typeof seedRaw === 'number' || typeof seedRaw === 'string' ? String(seedRaw) : ''
  const imagesRaw = readArgValue(block, 'images')
  const refCount = Array.isArray(imagesRaw) ? imagesRaw.length : 0

  const rows: Array<{ label: string; value: string; clamp?: boolean }> = []
  if (prompt !== '') rows.push({ label: t('提示词'), value: prompt, clamp: true })
  rows.push({ label: t('模型'), value: model !== '' ? model : t('默认') })
  rows.push({ label: t('比例'), value: ratio !== '' ? ratio : '—' })
  rows.push({ label: t('尺寸'), value: size !== '' ? size : '—' })
  if (seed !== '') rows.push({ label: t('种子'), value: seed })
  if (refCount > 0) rows.push({ label: t('参考图'), value: `×${refCount}` })
  if (rows.every(row => row.label !== t('提示词')) && prompt === '' && model === '' && ratio === '' && size === '') {
    rows.push({ label: t('参数'), value: isResult ? '—' : t('生成中…') })
  }

  const statusKey = phase === 'preparing' || phase === 'start' ? 'running' : isError ? 'error' : 'ok'
  const statusLabel = statusKey === 'running' ? t('生成中…') : statusKey === 'error' ? t('失败') : t('已完成')

  const imageReady = imageUrl !== null && imageUrl !== '' && !loadFailed

  const handleDownload = async (): Promise<void> => {
    if (typeof imageUrl !== 'string' || imageUrl === '') return
    try {
      await downloadViaFileActions(imageUrl, attachment?.name ?? defaultFileName(attachmentId, attachment?.mediaType), attachment?.mediaType)
    } catch (error) {
      console.warn('[dsh-agnes-studio] image tool card download failed:', error)
    }
  }

  const children: unknown[] = []
  children.push(createElement('div', {
    key: 'header',
    'data-agnes-toolview-header': '',
    style: headerStyle,
  },
  createElement('span', { key: 'title', style: titleStyle }, t('AI 生图')),
  createElement('span', {
    key: 'status',
    'data-agnes-toolview-status': statusKey,
    style: statusStyle,
  }, statusLabel),
  ))

  children.push(createElement('div', {
    key: 'summary',
    'data-agnes-toolview-summary': '',
    style: summaryStyle,
  }, ...rows.map((row, index) => createElement('div', {
    key: `row-${index}`,
    style: rowStyle,
  },
  createElement('span', { key: 'label', style: rowLabelStyle }, row.label),
  createElement('span', {
    key: 'value',
    style: row.clamp === true ? { ...rowValueStyle, ...clampStyle } : rowValueStyle,
  }, row.value),
  ))))

  if (attachment !== null && imageReady) {
    children.push(createElement('div', { key: 'image', style: imageWrapStyle },
      createElement('img', {
        src: imageUrl as string,
        alt: prompt !== '' ? prompt : t('AI 生图'),
        loading: 'lazy',
        'data-agnes-toolview-image': '',
        style: imageStyle,
        onError: () => { setLoadFailed(true) },
      }),
    ))
    children.push(createElement('div', { key: 'actions', style: actionsStyle },
      createElement('button', {
        key: 'open',
        type: 'button',
        className: 'agnes-toolview-open',
        'data-agnes-toolview-action': 'open-studio',
        style: buttonStyle,
        onClick: () => {
          try {
            openPanelPage('library')
          } catch (error) {
            console.warn('[dsh-agnes-studio] open panel from tool card failed:', error)
          }
        },
      }, t('在影视工具中打开')),
      createElement('button', {
        key: 'download',
        type: 'button',
        className: 'agnes-toolview-download',
        'data-agnes-toolview-action': 'download',
        style: buttonStyle,
        onClick: () => { void handleDownload() },
      }, t('下载')),
    ))
  } else {
    let note: string
    if (isError) note = t('生成失败')
    else if (attachment !== null) note = loadFailed ? t('图片加载失败') : t('加载中…')
    else if (isResult) note = t('未返回图片块，以下为生成参数')
    else note = t('生成中…')
    const bodyChildren: unknown[] = [createElement('div', {
      key: 'note',
      'data-agnes-toolview-note': '',
      style: noteStyle,
    }, note)]
    if (isError) {
      const errorText = summarizeError(block)
      if (errorText !== '') bodyChildren.push(createElement('pre', { key: 'error', style: errorStyle }, errorText))
    }
    children.push(createElement('div', { key: 'fallback', style: fallbackStyle }, ...bodyChildren))
  }

  return createElement('div', {
    className: 'agnes-toolview',
    'data-agnes-toolview': 'image',
    style: containerStyle,
  }, ...children)
}
