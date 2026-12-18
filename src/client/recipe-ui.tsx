/**
 * 1.4.0 D2 · 配方 UI（客户端）：生图 / 生视频预设行旁的「存为配方」「配方库」。
 *
 * 配方只描述「提示词模板 + 参数」，全部落在宿主 dataRoot/recipes.json；
 * 套用只回填表单，**绝不自动生成**（避免导入别人的配方包就直接花钱）。
 */
import { createElement, useRef, useState } from './react-shim.ts'
import { t } from './i18n.ts'
import { extractVariables } from './batch-csv.tsx'

/** 配方参数视图（与宿主 RecipeParams 对齐）。 */
export interface RecipeParamsView {
  model?: string
  size?: string
  ratio?: string
  mode?: string
  seconds?: number | string
  seed?: number
}

/** 配方视图（与宿主 Recipe 对齐）。 */
export interface RecipeView {
  id: string
  name: string
  kind: 'image' | 'video'
  promptTemplate: string
  variables?: string[]
  params?: RecipeParamsView
  tags?: string[]
  notes?: string
}

/** 配方动作 props：当前表单值 + 应用回调。 */
export interface RecipeActionsProps {
  kind: 'image' | 'video'
  /** 当前提示词（可含 `{{变量}}`）。 */
  prompt: string
  /** 当前参数（模型 / 尺寸 / 比例 / 模式 / 时长 / 种子）。 */
  params: RecipeParamsView
  /** 套用配方：由工作区回填表单（不自动生成）。 */
  onApply: (recipe: RecipeView) => void
}

const API = '/agnes-studio/api'

const OVERLAY_STYLE: Record<string, unknown> = {
  position: 'fixed',
  inset: 0,
  zIndex: 4300,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '16px',
  background: 'rgba(6, 9, 16, 0.82)',
}
const MODAL_STYLE: Record<string, unknown> = {
  width: 'min(620px, 94vw)',
  maxHeight: '82vh',
  overflow: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  padding: '16px',
  borderRadius: '14px',
  border: '1px solid var(--ag-line, rgba(255,255,255,0.14))',
  background: 'var(--ag-surface-1, #0f1420)',
  color: 'var(--ag-text-1, #eef2fb)',
  boxShadow: '0 18px 48px rgba(0,0,0,0.55)',
  fontSize: '12px',
}
const HINT_STYLE: Record<string, unknown> = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: 1.5 }
const ERROR_STYLE: Record<string, unknown> = { ...HINT_STYLE, color: '#ff8b8b' }
const INPUT_STYLE: Record<string, unknown> = {
  padding: '4px 8px',
  fontSize: '11px',
  borderRadius: '8px',
  border: '1px solid var(--ag-line, rgba(255,255,255,0.14))',
  background: 'var(--ag-surface-2, rgba(255,255,255,0.05))',
  color: 'var(--ag-text-1, #eef2fb)',
  outline: 'none',
  minWidth: '0',
}

/** 归一化宿主返回的配方（坏条目跳过，避免一条坏数据毁掉列表）。 */
function normalizeRecipeList(raw: unknown): RecipeView[] {
  if (!Array.isArray(raw)) return []
  const out: RecipeView[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.id !== 'string' || typeof r.name !== 'string') continue
    if (r.kind !== 'image' && r.kind !== 'video') continue
    if (typeof r.promptTemplate !== 'string') continue
    out.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      promptTemplate: r.promptTemplate,
      variables: Array.isArray(r.variables) ? r.variables.map(String) : undefined,
      params: r.params !== null && typeof r.params === 'object' ? r.params as RecipeParamsView : {},
      tags: Array.isArray(r.tags) ? r.tags.map(String) : undefined,
      notes: typeof r.notes === 'string' ? r.notes : undefined,
    })
  }
  return out
}

/** 只保留有值的参数键（空串/undefined 不发，避免服务端把「未填」当覆盖）。 */
function cleanParams(input: RecipeParamsView): RecipeParamsView {
  const out: RecipeParamsView = {}
  const assign = (key: keyof RecipeParamsView, value: unknown): void => {
    if (value === undefined || value === null) return
    if (typeof value === 'string' && value.trim() === '') return
    ;(out as Record<string, unknown>)[key] = typeof value === 'string' ? value.trim() : value
  }
  assign('model', input.model)
  assign('size', input.size)
  assign('ratio', input.ratio)
  assign('mode', input.mode)
  assign('seconds', input.seconds)
  if (typeof input.seed === 'number' && Number.isFinite(input.seed) && Number.isInteger(input.seed)) assign('seed', input.seed)
  return out
}

/** 触发浏览器下载 JSON。 */
function downloadJson(filename: string, data: unknown): void {
  try {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 1000)
  } catch (error) {
    console.warn('[dsh-agnes-studio] recipe export download failed:', error)
  }
}

/** 配方动作组：存为配方 + 配方库（弹窗）。 */
export function RecipeActions(props: RecipeActionsProps): unknown {
  const { kind, prompt, params, onApply } = props
  const [saveOpen, setSaveOpen] = useState(false)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [recipes, setRecipes] = useState([] as RecipeView[])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [importReport, setImportReport] = useState(null as null | { imported: number; skipped: number; warnings: string[]; missingModels: string[] })
  const importInputRef = useRef(null)

  const flash = (text: string): void => {
    setMessage(text)
    try {
      if (typeof window !== 'undefined') window.setTimeout(() => { setMessage((prev: string) => (prev === text ? '' : prev)) }, 2600)
    } catch { /* ignore */ }
  }

  const loadRecipes = async (): Promise<void> => {
    setLoading(true)
    setLoadError('')
    try {
      const resp = await fetch(`${API}/recipe/list`, { credentials: 'same-origin' })
      const data = await resp.json().catch(() => null) as { ok?: boolean; recipes?: unknown; error?: string } | null
      if (!resp.ok || data === null || data.ok !== true) {
        setLoadError(data?.error || t('读取配方失败（HTTP {0}）', [resp.status]))
        return
      }
      setRecipes(normalizeRecipeList(data.recipes))
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  const openLibrary = (): void => {
    setLibraryOpen(true)
    setImportReport(null)
    void loadRecipes()
  }

  const save = async (): Promise<void> => {
    if (busy) return
    const trimmed = name.trim()
    if (trimmed === '') { flash(t('请填写配方名')); return }
    if (prompt.trim() === '') { flash(t('先写提示词再存配方')); return }
    setBusy(true)
    try {
      const recipe = {
        name: trimmed,
        kind,
        promptTemplate: prompt,
        variables: extractVariables(prompt),
        params: cleanParams(params),
      }
      const resp = await fetch(`${API}/recipe/save`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipe }),
      })
      const data = await resp.json().catch(() => null) as { ok?: boolean; error?: string } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('保存配方失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      flash(t('已保存配方「{0}」', [trimmed]))
      setSaveOpen(false)
      setName('')
      if (libraryOpen) void loadRecipes()
    } catch (e) {
      flash(t('保存配方失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (recipe: RecipeView): Promise<void> => {
    if (busy) return
    let ok = true
    try {
      ok = typeof window === 'undefined' || typeof window.confirm !== 'function'
        ? true
        : window.confirm(t('删除配方「{0}」？', [recipe.name]))
    } catch { ok = true }
    if (!ok) return
    setBusy(true)
    try {
      const resp = await fetch(`${API}/recipe/delete`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: recipe.id }),
      })
      const data = await resp.json().catch(() => null) as { ok?: boolean; error?: string } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('删除配方失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      setRecipes((prev: RecipeView[]) => prev.filter(r => r.id !== recipe.id))
      flash(t('已删除配方「{0}」', [recipe.name]))
    } catch (e) {
      flash(t('删除配方失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setBusy(false)
    }
  }

  const apply = (recipe: RecipeView): void => {
    onApply(recipe)
    setLibraryOpen(false)
    flash(t('已套用配方「{0}」（未自动生成）', [recipe.name]))
  }

  const exportAll = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const resp = await fetch(`${API}/recipe/export`, { credentials: 'same-origin' })
      const data = await resp.json().catch(() => null) as { ok?: boolean; pack?: unknown; error?: string } | null
      if (!resp.ok || data === null || data.ok !== true || data.pack === undefined) {
        flash(t('导出配方失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      const stamp = new Date().toISOString().slice(0, 10)
      downloadJson(`agnes-recipes-${stamp}.json`, data.pack)
      flash(t('已导出配方包（{0} 条）', [Array.isArray((data.pack as { items?: unknown }).items) ? (data.pack as { items: unknown[] }).items.length : 0]))
    } catch (e) {
      flash(t('导出配方失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setBusy(false)
    }
  }

  const importPack = async (file: File): Promise<void> => {
    if (busy) return
    setBusy(true)
    setImportReport(null)
    try {
      const text = await file.text()
      let pack: unknown
      try { pack = JSON.parse(text) } catch { throw new Error(t('不是合法的 JSON 文件')) }
      const resp = await fetch(`${API}/recipe/import`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pack }),
      })
      const data = await resp.json().catch(() => null) as {
        ok?: boolean
        imported?: unknown
        skipped?: unknown
        warnings?: unknown
        missingModels?: unknown
        error?: string
      } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('导入配方失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      const importedCount = Array.isArray(data.imported) ? data.imported.length : Number(data.imported) || 0
      const skippedCount = Array.isArray(data.skipped) ? data.skipped.length : Number(data.skipped) || 0
      setImportReport({
        imported: importedCount,
        skipped: skippedCount,
        warnings: Array.isArray(data.warnings) ? data.warnings.map(String) : [],
        missingModels: Array.isArray(data.missingModels) ? data.missingModels.map(String) : [],
      })
      await loadRecipes()
    } catch (e) {
      flash(t('导入配方失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setBusy(false)
    }
  }

  const paramsSummary = (recipe: RecipeView): string => {
    const p = recipe.params ?? {}
    const parts: string[] = []
    if (p.model) parts.push(String(p.model))
    if (p.size) parts.push(String(p.size))
    if (p.ratio) parts.push(String(p.ratio))
    if (p.mode) parts.push(String(p.mode))
    if (p.seconds !== undefined && p.seconds !== '') parts.push(`${p.seconds}s`)
    if (typeof p.seed === 'number') parts.push(t('种子 {0}', [p.seed]))
    return parts.join(' · ')
  }

  const libraryModal = libraryOpen
    ? createElement('div', { style: OVERLAY_STYLE, onClick: () => setLibraryOpen(false) },
        createElement('div', {
          style: MODAL_STYLE,
          onClick: (e: Event) => { e.stopPropagation() },
        },
          createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            createElement('span', { style: { fontSize: '14px', fontWeight: 600 } }, t('配方库')),
            createElement('span', { style: HINT_STYLE }, t('套用只回填表单，不会自动生成')),
            createElement('span', { style: { flex: '1 1 auto' } }),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('关闭'),
              onClick: () => setLibraryOpen(false),
            }, '×'),
          ),
          createElement('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: busy,
              onClick: () => { void exportAll() },
            }, t('导出 JSON')),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: busy,
              onClick: () => {
                const el = importInputRef.current as HTMLInputElement | null
                if (el !== null && typeof el.click === 'function') el.click()
              },
            }, t('导入 JSON')),
            createElement('input', {
              ref: importInputRef,
              type: 'file',
              accept: '.json,application/json',
              style: { display: 'none' },
              onChange: (e: Event) => {
                const input = e.target as HTMLInputElement
                const file = input.files && input.files[0]
                if (file) void importPack(file)
                input.value = ''
              },
            }),
            createElement('span', { style: HINT_STYLE }, t('导入后会列出 warnings / 缺少的模型')),
          ),
          importReport !== null
            ? createElement('div', { style: { border: '1px solid var(--ag-line, rgba(255,255,255,0.12))', borderRadius: '10px', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '3px' } },
                createElement('div', { style: { fontSize: '12px' } },
                  t('导入完成：新增 {0} 条，跳过 {1} 条', [importReport.imported, importReport.skipped])),
                ...importReport.warnings.map((w: string, i: number) => createElement('div', { key: `w${i}`, style: HINT_STYLE }, '· ' + w)),
                importReport.missingModels.length > 0
                  ? createElement('div', { style: { ...HINT_STYLE, color: '#ffd166' } },
                      t('当前配置里没有这些模型：{0}', [importReport.missingModels.join('、')]))
                  : null,
              )
            : null,
          loading
            ? createElement('div', { style: HINT_STYLE }, t('正在读取配方…'))
            : loadError !== ''
              ? createElement('div', { style: ERROR_STYLE }, loadError)
              : recipes.length === 0
                ? createElement('div', { style: HINT_STYLE }, t('还没有配方。在生图 / 生视频页点「存为配方」保存当前提示词与参数。'))
                : createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                    ...recipes.map((recipe: RecipeView) => createElement('div', {
                      key: recipe.id,
                      style: { padding: '8px 0', borderTop: '1px solid var(--ag-line, rgba(255,255,255,0.08))', display: 'flex', flexDirection: 'column', gap: '4px' },
                    },
                      createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                        createElement('span', { style: { fontSize: '12.5px', fontWeight: 600 } }, recipe.name),
                        createElement('span', {
                          style: { fontSize: '10px', padding: '1px 6px', borderRadius: '999px', border: '1px solid var(--ag-line, rgba(255,255,255,0.14))', color: 'var(--ag-text-3, #6e80a3)' },
                        }, recipe.kind === 'video' ? t('视频') : t('图片')),
                        createElement('span', { style: { flex: '1 1 auto' } }),
                        createElement('button', {
                          className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
                          disabled: busy,
                          onClick: () => apply(recipe),
                        }, t('套用')),
                        createElement('button', {
                          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                          disabled: busy,
                          onClick: () => { void remove(recipe) },
                        }, t('删除')),
                      ),
                      createElement('div', {
                        title: recipe.promptTemplate,
                        style: { ...HINT_STYLE, whiteSpace: 'pre-wrap', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' },
                      }, recipe.promptTemplate),
                      paramsSummary(recipe) !== ''
                        ? createElement('div', { style: HINT_STYLE }, paramsSummary(recipe))
                        : null,
                    )),
                  ),
        ),
      )
    : null

  return createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
    saveOpen
      ? createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
          createElement('input', {
            style: { ...INPUT_STYLE, width: '110px' },
            value: name,
            placeholder: t('配方名'),
            'aria-label': t('配方名'),
            autoFocus: true,
            onChange: (e: Event) => setName((e.target as HTMLInputElement).value),
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key === 'Enter') { e.preventDefault(); void save() }
              if (e.key === 'Escape') { setName(''); setSaveOpen(false) }
            },
          }),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
            disabled: busy || name.trim() === '',
            title: prompt.trim() === '' ? t('先写提示词再存配方') : t('保存当前提示词与参数为配方'),
            onClick: () => { void save() },
          }, t('存')),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => { setName(''); setSaveOpen(false) },
          }, '×'),
        )
      : createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          title: prompt.trim() === '' ? t('先写提示词再存配方') : t('把当前提示词（可含 {{变量}}）与参数存为配方'),
          onClick: () => { setName(''); setSaveOpen(true) },
        }, t('存为配方')),
    createElement('button', {
      className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
      title: t('查看 / 套用 / 导出 / 导入配方'),
      onClick: openLibrary,
    }, t('配方库')),
    message !== '' ? createElement('span', { style: { ...HINT_STYLE, color: 'var(--ag-accent, #6aa3ff)' } }, message) : null,
    libraryModal,
  )
}
