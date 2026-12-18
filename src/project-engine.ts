/**
 * 1.4.0 D5 · 统一 Project 层（宿主）。
 *
 * 存储：`dataRoot()/projects.json`。一个 Project 只是「标签/归类」，
 * 删除项目只解绑，绝不删除任何产物、短剧或工作区文件。
 *
 * projectId 的落点：
 *  - agent-tools 的 history 条目与产物侧车（saveAgentMedia 接受 projectId）；
 *  - 短剧 task / 画布 / 队列：通过 `stampProjectRef()` 把引用记在项目的 refs 里
 *    （这些文件由其它模块拥有，本模块不直接改写，避免并发写入互相覆盖）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataRoot } from './ffmpeg.js'

export interface ProjectRefs {
  creativeRoots?: string[]
  dramaIds?: string[]
  studioProjectIds?: string[]
}

export interface Project {
  id: string
  name: string
  color?: string
  createdAt: number
  updatedAt: number
  refs?: ProjectRefs
}

export function projectsFile(): string {
  return join(dataRoot(), 'projects.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cleanStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (value === '' || out.includes(value)) continue
    out.push(value)
  }
  return out
}

function normalizeRefs(raw: unknown): ProjectRefs | undefined {
  if (!isRecord(raw)) return undefined
  const refs: ProjectRefs = {}
  const creativeRoots = cleanStringList(raw.creativeRoots)
  const dramaIds = cleanStringList(raw.dramaIds)
  const studioProjectIds = cleanStringList(raw.studioProjectIds)
  if (creativeRoots.length > 0) refs.creativeRoots = creativeRoots
  if (dramaIds.length > 0) refs.dramaIds = dramaIds
  if (studioProjectIds.length > 0) refs.studioProjectIds = studioProjectIds
  return Object.keys(refs).length > 0 ? refs : undefined
}

function normalizeProject(raw: unknown): Project | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || name === '') return null
  const now = Date.now()
  const project: Project = {
    id,
    name: name.slice(0, 80),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  }
  const color = normalizeColor(raw.color)
  if (color !== undefined) project.color = color
  const refs = normalizeRefs(raw.refs)
  if (refs !== undefined) project.refs = refs
  return project
}

function normalizeColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim()
  if (value === '') return undefined
  if (value.length > 32) return undefined
  return value
}

function normalizeName(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('项目名称必须是字符串')
  const name = raw.trim()
  if (name === '') throw new Error('项目名称不能为空')
  if (name.length > 80) throw new Error('项目名称不能超过 80 个字符')
  return name
}

/** 读全部项目；文件不存在/读坏返回空数组，绝不抛。 */
export function loadProjects(): Project[] {
  const file = projectsFile()
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.projects) ? raw.projects : []
    return list.map(normalizeProject).filter((p): p is Project => p !== null)
  } catch {
    return []
  }
}

function saveProjects(projects: Project[]): void {
  mkdirSync(dataRoot(), { recursive: true })
  writeFileSync(projectsFile(), JSON.stringify({ version: 1, projects }, null, 2), 'utf8')
}

/** 列出项目（按创建时间倒序）。 */
export function listProjects(): Project[] {
  return loadProjects().sort((a, b) => b.createdAt - a.createdAt)
}

/** 按 id 取项目。 */
export function getProject(id: string): Project | null {
  if (typeof id !== 'string' || id.trim() === '') return null
  return loadProjects().find(project => project.id === id.trim()) ?? null
}

function newProjectId(): string {
  return `p_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

/** 创建项目。名称必填；颜色可选。 */
export function createProject(input: { name?: unknown; color?: unknown }): Project {
  const name = normalizeName(input.name)
  const color = normalizeColor(input.color)
  const projects = loadProjects()
  const now = Date.now()
  const project: Project = {
    id: newProjectId(),
    name,
    ...(color !== undefined ? { color } : {}),
    createdAt: now,
    updatedAt: now,
  }
  projects.push(project)
  saveProjects(projects)
  return project
}

/** 更新项目名称/颜色（颜色传空串表示清除）。 */
export function updateProject(input: { id?: unknown; name?: unknown; color?: unknown }): Project {
  if (typeof input.id !== 'string' || input.id.trim() === '') throw new Error('缺少项目 id')
  const id = input.id.trim()
  const projects = loadProjects()
  const index = projects.findIndex(project => project.id === id)
  if (index < 0) throw new Error('项目不存在')
  const current = projects[index]!
  const next: Project = {
    ...current,
    ...(input.name !== undefined ? { name: normalizeName(input.name) } : {}),
    updatedAt: Date.now(),
  }
  if (input.color !== undefined) {
    const color = normalizeColor(input.color)
    if (color === undefined) delete next.color
    else next.color = color
  }
  projects[index] = next
  saveProjects(projects)
  return next
}

/** 从 history.json 里清掉指向该项目的 projectId（只解绑，不改产物文件）。 */
function unbindHistoryProject(projectId: string): void {
  try {
    const file = join(dataRoot(), 'agent', 'history.json')
    if (!existsSync(file)) return
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!Array.isArray(raw)) return
    let changed = false
    for (const entry of raw) {
      if (isRecord(entry) && entry.projectId === projectId) {
        delete entry.projectId
        changed = true
      }
    }
    if (changed) writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8')
  } catch {
    // 解绑失败不影响项目删除
  }
}

/** 删除项目：只从 projects.json 移除并清掉 history 里的 projectId，不删除任何文件。 */
export function deleteProject(input: { id?: unknown }): { ok: true } {
  if (typeof input.id !== 'string' || input.id.trim() === '') throw new Error('缺少项目 id')
  const id = input.id.trim()
  const projects = loadProjects()
  const next = projects.filter(project => project.id !== id)
  if (next.length !== projects.length) saveProjects(next)
  unbindHistoryProject(id)
  return { ok: true }
}

export interface StampProjectRefInput {
  /** 短剧任务 id（drama_id）。 */
  dramaId?: unknown
  /** 画布/工作台侧的项目 id。 */
  studioProjectId?: unknown
  /** 创作工作区根目录（绝对或相对路径原文）。 */
  creativeRoot?: unknown
}

/**
 * 把一个外部引用（短剧 / 画布 / 创作根）记到项目的 refs 里（幂等）。
 *
 * 说明：短剧 task.json、画布与队列的 projectId 落在各自引擎里；本模块只维护
 * projects.json 的反向引用，供客户端按项目聚合展示。若后续这些引擎写入自己的
 * projectId，再在这里补充正向同步即可。
 */
export function stampProjectRef(projectId: unknown, refs: StampProjectRefInput): Project {
  if (typeof projectId !== 'string' || projectId.trim() === '') throw new Error('缺少项目 id')
  const id = projectId.trim()
  const projects = loadProjects()
  const index = projects.findIndex(project => project.id === id)
  if (index < 0) throw new Error('项目不存在')
  const current = projects[index]!
  const merged: ProjectRefs = {
    ...(current.refs ?? {}),
  }
  const add = (key: keyof ProjectRefs, value: unknown): void => {
    if (typeof value !== 'string' || value.trim() === '') return
    const trimmed = value.trim()
    const list = merged[key] ? [...merged[key]!] : []
    if (!list.includes(trimmed)) list.push(trimmed)
    merged[key] = list
  }
  add('dramaIds', refs.dramaId)
  add('studioProjectIds', refs.studioProjectId)
  add('creativeRoots', refs.creativeRoot)
  const next: Project = {
    ...current,
    refs: merged,
    updatedAt: Date.now(),
  }
  projects[index] = next
  saveProjects(projects)
  return next
}

/** 测试/诊断用：projects.json 的绝对路径。 */
export function projectStorePath(): string {
  return projectsFile()
}
