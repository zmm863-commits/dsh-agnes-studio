/**
 * 1.4.0 D5 · 项目栏（产物库顶部）：选择项目 / 未归档 / 全部、新建项目、删除项目。
 *
 * 项目只是「归类标签」：删除项目只解绑，不删除任何产物（宿主侧保证）。
 * 当前选择写入 localStorage `agnes-current-project`，刷新面板后保持。
 */
import { createElement, useState } from './react-shim.ts'
import { t } from './i18n.ts'

/** 项目视图（与宿主 Project 对齐）。 */
export interface ProjectView {
  id: string
  name: string
  color?: string
}

/** 当前项目选择存 localStorage 的键。 */
export const CURRENT_PROJECT_KEY = 'agnes-current-project'
/** 选择器里的「全部项目」值。 */
export const ALL_PROJECTS = 'all'
/** 选择器里的「未归档」值（客户端过滤没有 projectId 的条目）。 */
export const UNASSIGNED_PROJECT = 'unassigned'

const API = '/agnes-studio/api'

/** 读取上次选择的项目（默认「全部项目」）。 */
export function readStoredProject(): string {
  try {
    if (typeof localStorage === 'undefined') return ALL_PROJECTS
    const raw = localStorage.getItem(CURRENT_PROJECT_KEY)
    return raw !== null && raw.trim() !== '' ? raw : ALL_PROJECTS
  } catch {
    return ALL_PROJECTS
  }
}

/** 保存当前项目选择。 */
export function writeStoredProject(value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(CURRENT_PROJECT_KEY, value)
  } catch { /* 隐私模式 / 配额满：选择只在本次会话生效 */ }
}

function isProjectView(v: unknown): v is ProjectView {
  if (v === null || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.id === 'string' && o.id !== '' && typeof o.name === 'string' && o.name !== ''
}

/** 读取项目列表（失败返回空数组，不向页面抛错）。 */
export async function loadProjects(): Promise<ProjectView[]> {
  try {
    const resp = await fetch(`${API}/project/list`, { credentials: 'same-origin' })
    if (!resp.ok) return []
    const data = await resp.json().catch(() => null) as { ok?: boolean; projects?: unknown } | null
    if (data === null || data.ok !== true || !Array.isArray(data.projects)) return []
    return (data.projects as unknown[]).filter(isProjectView)
  } catch {
    return []
  }
}

/** 新建项目（返回宿主创建的项目）。 */
export async function createProject(name: string): Promise<ProjectView> {
  const resp = await fetch(`${API}/project/create`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
  const data = await resp.json().catch(() => null) as { ok?: boolean; project?: unknown; error?: string } | null
  if (!resp.ok || data === null || data.ok !== true || !isProjectView(data.project)) {
    throw new Error(data?.error || t('新建项目失败（HTTP {0}）', [resp.status]))
  }
  return data.project
}

/** 删除项目（只解绑，不删产物）。 */
export async function deleteProjectById(id: string): Promise<void> {
  const resp = await fetch(`${API}/project/delete`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  })
  const data = await resp.json().catch(() => null) as { ok?: boolean; error?: string } | null
  if (!resp.ok || data === null || data.ok !== true) {
    throw new Error(data?.error || t('删除项目失败（HTTP {0}）', [resp.status]))
  }
}

/** 项目栏 props。 */
export interface ProjectBarProps {
  projects: ProjectView[]
  /** 当前选择：'all' / 'unassigned' / 项目 id。 */
  value: string
  onValueChange: (value: string) => void
  onProjectsChange: (projects: ProjectView[]) => void
  /** 轻提示（失败/成功）。 */
  flash?: (message: string) => void
}

/** 项目选择 + 新建 + 删除。 */
export function ProjectBar(props: ProjectBarProps): unknown {
  const { projects, value, onValueChange, onProjectsChange, flash } = props
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [busy, setBusy] = useState(false)

  const current = projects.find(p => p.id === value)

  const submitCreate = async (): Promise<void> => {
    if (busy) return
    const name = draftName.trim()
    if (name === '') return
    setBusy(true)
    try {
      const project = await createProject(name)
      onProjectsChange([...projects.filter(p => p.id !== project.id), project])
      setDraftName('')
      setCreating(false)
      onValueChange(project.id)
      writeStoredProject(project.id)
      flash?.(t('已新建项目「{0}」', [project.name]))
    } catch (e) {
      flash?.(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submitDelete = async (): Promise<void> => {
    if (busy || current === undefined) return
    let confirmed = true
    try {
      confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function'
        ? true
        : window.confirm(t('删除项目「{0}」？只解除归类，不会删除任何产物。', [current.name]))
    } catch { confirmed = true }
    if (!confirmed) return
    setBusy(true)
    try {
      await deleteProjectById(current.id)
      onProjectsChange(projects.filter(p => p.id !== current.id))
      onValueChange(ALL_PROJECTS)
      writeStoredProject(ALL_PROJECTS)
      flash?.(t('已删除项目「{0}」', [current.name]))
    } catch (e) {
      flash?.(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return createElement('div', {
    style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '0 14px 8px', flex: '0 0 auto' },
  },
    createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } }, t('项目：')),
    createElement('select', {
      className: 'agnes-lib-select',
      value,
      title: t('按项目筛选产物'),
      'aria-label': t('项目'),
      onChange: (e: Event) => {
        const next = (e.target as HTMLSelectElement).value || ALL_PROJECTS
        onValueChange(next)
        writeStoredProject(next)
      },
    },
      createElement('option', { value: ALL_PROJECTS }, t('全部项目')),
      createElement('option', { value: UNASSIGNED_PROJECT }, t('未归档')),
      ...projects.map(p => createElement('option', { key: p.id, value: p.id }, p.name)),
    ),
    creating
      ? createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
          createElement('input', {
            className: 'agnes-lib-search',
            style: { flex: '0 0 130px', minWidth: '90px' },
            value: draftName,
            placeholder: t('项目名'),
            'aria-label': t('项目名'),
            autoFocus: true,
            onChange: (e: Event) => setDraftName((e.target as HTMLInputElement).value),
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key === 'Enter') { e.preventDefault(); void submitCreate() }
              if (e.key === 'Escape') { setDraftName(''); setCreating(false) }
            },
          }),
          createElement('button', {
            className: 'agnes-lib-act',
            disabled: busy || draftName.trim() === '',
            onClick: () => { void submitCreate() },
          }, t('创建')),
          createElement('button', {
            className: 'agnes-lib-act',
            onClick: () => { setDraftName(''); setCreating(false) },
          }, t('取消')),
        )
      : createElement('button', {
          className: 'agnes-lib-act',
          title: t('新建一个项目用于归类产物'),
          onClick: () => { setDraftName(''); setCreating(true) },
        }, t('＋ 新建项目')),
    current !== undefined
      ? createElement('button', {
          className: 'agnes-lib-act',
          disabled: busy,
          title: t('删除当前项目（仅解除归类，不删除产物）'),
          onClick: () => { void submitDelete() },
        }, t('删除项目'))
      : null,
  )
}
