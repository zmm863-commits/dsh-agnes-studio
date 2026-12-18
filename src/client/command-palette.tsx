/**
 * 1.4.0 D3 · 命令面板 ⌘K + 跨页搜索 + `?` 快捷键速查（客户端）。
 *
 * 只通过 props 的 onOpenPage / onOpenSettings 切页，不直接改 panel 的 state；
 * 全局搜索走宿主 `GET /agnes-studio/api/search?q=`（history / media / drama / recipe）。
 * 渲染在 fixed 覆盖层（内联样式），不新增样式层。
 */
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t } from './i18n.ts'

/** 命令面板 props（panel.tsx 根部挂载）。 */
export interface CommandPaletteProps {
  onOpenPage: (id: string) => void
  onOpenSettings: () => void
}

/** 一条页面切换命令。 */
interface PageCommand {
  id: string
  name: string
  /** 中文关键词 / 英文别名，全部小写匹配。 */
  keywords: string[]
}

/** 17 个页面（与 panel-chrome 的导航模块一致）。 */
const PAGES: PageCommand[] = [
  { id: 'image', name: '生图', keywords: ['image', 'generate', 'txt2img', 'img2img', '文生图', '图生图', '绘图', '画画'] },
  { id: 'video', name: '生视频', keywords: ['video', 'txt2video', '文生视频', '视频'] },
  { id: 'ohstory', name: '创作台', keywords: ['ohstory', 'oh story', 'story', '创作', '小说', '剧本'] },
  { id: 'storyboard', name: '短剧', keywords: ['storyboard', 'drama', 'short', '短剧', '分镜', '漫剧'] },
  { id: 'bgvideo', name: '背景视频', keywords: ['bgvideo', 'background', '背景', '背景视频'] },
  { id: 'mv', name: 'MTV', keywords: ['mv', 'music video', '音乐视频', 'mtv'] },
  { id: 'novel-split', name: '小说工具', keywords: ['novel', 'split', '小说', '拆文', '分卷'] },
  { id: 'toolbox', name: '多能宝箱', keywords: ['toolbox', 'tools', '工具', '宝箱', '工具箱'] },
  { id: 'videoparse', name: '视频解析', keywords: ['videoparse', 'parse', '解析', '视频解析', '拆解'] },
  { id: 'wechat', name: '公众号', keywords: ['wechat', 'mp', '公众号', '文章', '推文'] },
  { id: 'canvas', name: '画布', keywords: ['canvas', '画布', '节点', '节点图'] },
  { id: 'anchor', name: '口播', keywords: ['anchor', 'talking', '口播', '数字人'] },
  { id: 'cover', name: '封面', keywords: ['cover', '封面', '封面图'] },
  { id: 'expert', name: '提示词', keywords: ['expert', 'prompt', '提示词', '优化'] },
  { id: 'vpt', name: '转提示词', keywords: ['vpt', 'video prompt', '转提示词', '反推'] },
  { id: 'library', name: '产物库', keywords: ['library', 'media', '产物', '图库', '素材', '项目'] },
  { id: 'settings', name: '设置', keywords: ['settings', 'config', '设置', '模型配置', 'key', '密钥'] },
]

const RECENT_KEY = 'agnes-command-recent'
const MAX_RECENT = 7

/** 宿主全局搜索结果。 */
interface SearchResult {
  type: string
  title: string
  subtitle: string
  page?: string
  rel?: string
  id?: string
}

/** 结果类型中文标签。 */
const RESULT_TYPE_LABEL: Record<string, string> = {
  history: '历史',
  media: '产物',
  drama: '短剧',
  recipe: '配方',
}

/** 一条可执行条目（命令或搜索结果）。 */
interface Entry {
  key: string
  kind: 'command' | 'result'
  label: string
  hint: string
  badge?: string
  run: () => void
}

/** 是否正在输入框里（`?` 不应在输入框里抢按键）。 */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (el === null || el === undefined || typeof el.tagName !== 'string') return false
  const tag = el.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true
}

function readRecent(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(RECENT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT)
  } catch {
    return []
  }
}

function writeRecent(list: string[]): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch { /* ignore */ }
}

/** 搜索结果 → 合法页 id（宿主返回的 page 是 'media'/'drama' 等数据域，不是页签 id）。 */
function pageForResult(result: SearchResult): string | null {
  if (typeof result.rel === 'string' && result.rel !== '') return 'library'
  if (result.type === 'media') return 'library'
  if (result.type === 'drama') return 'storyboard'
  if (result.type === 'history') return 'image'
  if (result.type === 'recipe') return 'image'
  if (typeof result.page === 'string' && PAGES.some(p => p.id === result.page)) return result.page
  return null
}

const OVERLAY_STYLE: Record<string, unknown> = {
  position: 'fixed',
  inset: 0,
  zIndex: 5000,
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  paddingTop: '10vh',
  paddingLeft: '12px',
  paddingRight: '12px',
  background: 'rgba(6, 9, 16, 0.72)',
}
const BOX_STYLE: Record<string, unknown> = {
  width: 'min(580px, 94vw)',
  maxHeight: '72vh',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  borderRadius: '14px',
  border: '1px solid var(--ag-line, rgba(255,255,255,0.14))',
  background: 'var(--ag-surface-1, #0f1420)',
  color: 'var(--ag-text-1, #eef2fb)',
  boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
  fontSize: '12.5px',
}
const INPUT_STYLE: Record<string, unknown> = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '12px 14px',
  fontSize: '14px',
  color: 'inherit',
  background: 'transparent',
  border: 'none',
  borderBottom: '1px solid var(--ag-line, rgba(255,255,255,0.1))',
  outline: 'none',
}
const LIST_STYLE: Record<string, unknown> = {
  overflow: 'auto',
  padding: '6px',
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
}
const SECTION_STYLE: Record<string, unknown> = {
  padding: '6px 8px 2px',
  fontSize: '10.5px',
  letterSpacing: '0.04em',
  color: 'var(--ag-text-3, #6e80a3)',
}
const FOOTER_STYLE: Record<string, unknown> = {
  display: 'flex',
  gap: '10px',
  flexWrap: 'wrap',
  padding: '7px 12px',
  fontSize: '11px',
  color: 'var(--ag-text-3, #6e80a3)',
  borderTop: '1px solid var(--ag-line, rgba(255,255,255,0.1))',
}
const HINT_STYLE: Record<string, unknown> = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' }

/** 17 个页面 + 打开设置；返回执行函数列表。 */
function buildCommands(onOpenPage: (id: string) => void, onOpenSettings: () => void): Array<{ id: string; label: string; keywords: string[]; run: () => void }> {
  const list = PAGES.map(page => ({
    id: page.id,
    label: page.name,
    keywords: page.keywords,
    run: () => { onOpenPage(page.id) },
  }))
  list.push({
    id: 'open-settings',
    label: t('打开设置'),
    keywords: ['open settings', '打开设置', '设置', 'settings'],
    run: () => { onOpenSettings() },
  })
  return list
}

/**
 * 命令面板：⌘/Ctrl+K 打开，`?` 快捷键速查，输入 ≥2 字触发跨页搜索。
 */
export function CommandPalette(props: CommandPaletteProps): unknown {
  const { onOpenPage, onOpenSettings } = props
  const [open, setOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [results, setResults] = useState([] as SearchResult[])
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [recent, setRecent] = useState(readRecent)
  const inputRef = useRef(null)

  const close = (): void => {
    setOpen(false)
    setQuery('')
    setResults([])
    setSearchBusy(false)
    setSearchError('')
    setActiveIndex(0)
  }

  // 全局快捷键：⌘/Ctrl+K 打开（输入框里也要能打开）；`?` 不在输入框时开速查；Esc 关闭
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const key = e.key
      if ((e.metaKey || e.ctrlKey) && (key === 'k' || key === 'K')) {
        e.preventDefault()
        setHelpOpen(false)
        setOpen(true)
        setQuery('')
        setResults([])
        setActiveIndex(0)
        return
      }
      if (key === '?') {
        if (!open && !isTypingTarget(e.target)) {
          e.preventDefault()
          setOpen(false)
          setHelpOpen((prev: boolean) => !prev)
        }
        return
      }
      if (key === 'Escape') {
        if (helpOpen) { e.preventDefault(); setHelpOpen(false); return }
        if (open) {
          // 输入框的 onKeyDown 也会处理，这里兜住焦点不在输入框的情况
          const target = e.target as HTMLElement | null
          if (target === null || inputRef.current === null || target !== inputRef.current) {
            e.preventDefault()
            setQuery('')
            setResults([])
            setOpen(false)
          }
        }
      }
    }
    if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown)
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, helpOpen])

  // 全局搜索：输入 ≥2 字后 300ms 防抖请求 /agnes-studio/api/search?q=
  useEffect(() => {
    if (!open) return
    const q = query.trim()
    if (q.length < 2) {
      setResults([])
      setSearchBusy(false)
      setSearchError('')
      return
    }
    let alive = true
    setSearchBusy(true)
    setSearchError('')
    const timer = setTimeout(() => {
      void fetch(`/agnes-studio/api/search?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' })
        .then(async (resp) => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          return await resp.json()
        })
        .then((data: unknown) => {
          if (!alive) return
          const obj = data !== null && typeof data === 'object' ? data as { ok?: boolean; results?: unknown } : null
          if (obj === null || obj.ok !== true || !Array.isArray(obj.results)) {
            setSearchError(t('搜索响应格式不正确'))
            setResults([])
            return
          }
          const clean: SearchResult[] = []
          for (const item of obj.results as unknown[]) {
            if (item === null || typeof item !== 'object') continue
            const r = item as Record<string, unknown>
            if (typeof r.type !== 'string' || typeof r.title !== 'string') continue
            clean.push({
              type: r.type,
              title: r.title,
              subtitle: typeof r.subtitle === 'string' ? r.subtitle : '',
              ...(typeof r.page === 'string' ? { page: r.page } : {}),
              ...(typeof r.rel === 'string' ? { rel: r.rel } : {}),
              ...(typeof r.id === 'string' ? { id: r.id } : {}),
            })
          }
          setResults(clean)
        })
        .catch((e: unknown) => {
          if (!alive) return
          setSearchError(e instanceof Error ? e.message : String(e))
          setResults([])
        })
        .finally(() => { if (alive) setSearchBusy(false) })
    }, 300)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [query, open])

  const recordRecent = (id: string): void => {
    if (id === '') return
    setRecent((prev: string[]) => {
      const next = [id, ...prev.filter(x => x !== id)].slice(0, MAX_RECENT)
      writeRecent(next)
      return next
    })
  }

  const executeEntry = (entry: Entry | undefined): void => {
    if (entry === undefined) return
    try { entry.run() } catch (error) { console.warn('[dsh-agnes-studio] command failed:', error) }
    close()
  }

  // ── 渲染 ──────────────────────────────────────────────────────────────
  if (!open && !helpOpen) return null

  const commands = buildCommands(onOpenPage, onOpenSettings)
  const q = query.trim().toLowerCase()
  const filtered = commands.filter((cmd) => {
    if (q === '') return true
    const haystack = [cmd.label, cmd.id, ...cmd.keywords].join(' ').toLowerCase()
    return haystack.includes(q)
  })
  const ordered = q === ''
    ? [
        ...recent.map((id: string) => filtered.find(cmd => cmd.id === id)).filter((x: (typeof filtered)[number] | undefined): x is (typeof filtered)[number] => x !== undefined),
        ...filtered.filter(cmd => !recent.includes(cmd.id)),
      ]
    : filtered

  const entries: Entry[] = []
  const recentEntries: Entry[] = []
  const pageEntries: Entry[] = []
  const searchEntries: Entry[] = []
  if (open) {
    for (const cmd of ordered) {
      const entry: Entry = {
        key: `cmd:${cmd.id}`,
        kind: 'command',
        label: cmd.label,
        hint: cmd.id === 'open-settings' ? t('打开模型配置 / Key 设置') : cmd.keywords.slice(0, 3).join(' · '),
        badge: q === '' && recent.includes(cmd.id) ? t('最近') : t('页面'),
        run: () => {
          recordRecent(cmd.id)
          cmd.run()
        },
      }
      if (q === '' && recent.includes(cmd.id)) recentEntries.push(entry)
      else pageEntries.push(entry)
    }
    for (const r of results) {
      const page = pageForResult(r)
      searchEntries.push({
        key: `res:${r.type}:${r.rel ?? r.id ?? r.title}:${r.title}`,
        kind: 'result',
        label: r.title,
        hint: r.subtitle,
        badge: RESULT_TYPE_LABEL[r.type] || r.type,
        run: () => { if (page !== null) onOpenPage(page) },
      })
    }
    entries.push(...recentEntries, ...pageEntries, ...searchEntries)
  }
  const active = entries.length > 0 ? Math.min(Math.max(0, activeIndex), entries.length - 1) : -1

  let cursor = 0
  const nextIndex = (): number => {
    const value = cursor
    cursor += 1
    return value
  }
  const renderEntry = (entry: Entry): unknown => {
    const idx = nextIndex()
    const isActive = idx === active
    return createElement('div', {
      key: entry.key,
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '7px 9px',
        borderRadius: '8px',
        cursor: 'pointer',
        background: isActive ? 'var(--ag-accent-soft, rgba(106,163,255,0.16))' : 'transparent',
        color: 'inherit',
      },
      onMouseEnter: () => setActiveIndex(idx),
      onClick: () => executeEntry(entry),
    },
      entry.badge !== undefined
        ? createElement('span', {
            style: {
              flex: '0 0 auto',
              fontSize: '10px',
              padding: '1px 6px',
              borderRadius: '999px',
              border: '1px solid var(--ag-line, rgba(255,255,255,0.14))',
              color: 'var(--ag-text-3, #6e80a3)',
            },
          }, entry.badge)
        : null,
      createElement('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.label),
      entry.hint !== ''
        ? createElement('span', { style: { flex: '0 1 auto', maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...HINT_STYLE } }, entry.hint)
        : null,
    )
  }

  const palette = open
    ? createElement('div', { style: OVERLAY_STYLE, onClick: close },
        createElement('div', {
          style: BOX_STYLE,
          onClick: (e: Event) => { e.stopPropagation() },
        },
          createElement('input', {
            ref: inputRef,
            style: INPUT_STYLE,
            type: 'text',
            value: query,
            placeholder: t('输入命令或搜索历史 / 产物 / 短剧 / 配方（≥2 字）…'),
            'aria-label': t('命令面板'),
            autoFocus: true,
            spellCheck: false,
            onChange: (e: Event) => {
              setQuery((e.target as HTMLInputElement).value)
              setActiveIndex(0)
            },
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                if (entries.length > 0) setActiveIndex((prev: number) => Math.min(entries.length - 1, Math.min(Math.max(prev, 0), entries.length - 1) + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                if (entries.length > 0) setActiveIndex((prev: number) => Math.max(0, Math.min(Math.max(prev, 0), entries.length - 1) - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                executeEntry(entries[Math.max(0, active)])
              } else if (e.key === 'Escape') {
                e.preventDefault()
                close()
              }
            },
          }),
          createElement('div', { style: LIST_STYLE },
            recentEntries.length > 0
              ? createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                  createElement('div', { style: SECTION_STYLE }, t('最近使用')),
                  ...recentEntries.map(renderEntry),
                )
              : null,
            pageEntries.length > 0
              ? createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                  q === '' ? createElement('div', { style: SECTION_STYLE }, t('切换页面')) : null,
                  ...pageEntries.map(renderEntry),
                )
              : null,
            q.length >= 2
              ? createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                  createElement('div', { style: SECTION_STYLE }, searchBusy ? t('全局搜索中…') : t('全局搜索')),
                  searchError !== ''
                    ? createElement('div', { style: { padding: '4px 9px', fontSize: '11px', color: '#ff8b8b' } }, searchError)
                    : null,
                  searchEntries.length === 0 && !searchBusy && searchError === ''
                    ? createElement('div', { style: { padding: '4px 9px', ...HINT_STYLE } }, t('没有匹配的结果'))
                    : null,
                  ...searchEntries.map(renderEntry),
                )
              : null,
            entries.length === 0 && q !== ''
              ? createElement('div', { style: { padding: '10px 9px', ...HINT_STYLE } }, t('没有匹配的命令或结果'))
              : null,
          ),
          createElement('div', { style: FOOTER_STYLE },
            createElement('span', null, '↑↓ ' + t('选择')),
            createElement('span', null, 'Enter ' + t('执行')),
            createElement('span', null, 'Esc ' + t('关闭')),
            createElement('span', null, '? ' + t('快捷键速查')),
          ),
        ),
      )
    : null

  const help = helpOpen
    ? createElement('div', {
        style: OVERLAY_STYLE,
        onClick: () => setHelpOpen(false),
      },
        createElement('div', {
          style: BOX_STYLE,
          onClick: (e: Event) => { e.stopPropagation() },
        },
          createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 14px', borderBottom: '1px solid var(--ag-line, rgba(255,255,255,0.1))' } },
            createElement('span', { style: { fontSize: '14px', fontWeight: 600 } }, t('快捷键 / 命令速查')),
            createElement('span', { style: { flex: '1 1 auto' } }),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => setHelpOpen(false),
            }, '×'),
          ),
          createElement('div', { style: LIST_STYLE },
            ...[
              ['⌘ / Ctrl + K', t('打开命令面板')],
              ['↑ / ↓', t('选择命令')],
              ['Enter', t('执行选中的命令')],
              ['Esc', t('关闭面板 / 速查')],
              ['?', t('打开本速查（输入框内不触发）')],
              ['Ctrl + Enter', t('生成当前提示词')],
            ].map(([keys, desc]) => createElement('div', {
              key: keys,
              style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '4px 9px' },
            },
              createElement('span', {
                style: { flex: '0 0 130px', fontSize: '11px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', color: 'var(--ag-text-2, #c3cbe0)' },
              }, keys),
              createElement('span', { style: { fontSize: '12px' } }, desc),
            )),
            createElement('div', { style: SECTION_STYLE }, t('页面命令（命令面板里也可用英文别名搜索）')),
            ...PAGES.map(page => createElement('div', {
              key: page.id,
              style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '3px 9px' },
            },
              createElement('span', { style: { flex: '0 0 130px', fontSize: '12px', color: 'var(--ag-text-2, #c3cbe0)' } }, page.name),
              createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } }, page.keywords.slice(0, 4).join(' · ')),
            )),
          ),
        ),
      )
    : null

  return createElement('div', { 'data-ag-command-palette': '' }, palette, help)
}
