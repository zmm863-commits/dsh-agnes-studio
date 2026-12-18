/**
 * 1.4.0 D3 · 跨页搜索（宿主）。
 *
 * 聚合四类数据源：生成历史 history.json、产物索引 listMediaIndex、
 * 短剧任务 dramas/*\/task.json、配方 recipes.json。
 * 每类最多 8 条、总计最多 30 条；整体 3 秒超时（逐个数据源检查截止时间）。
 * 空查询返回空列表；任何数据源读失败都只跳过该源，不影响其它来源。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { listMediaIndex } from './agent-tools.js'
import { dataRoot } from './ffmpeg.js'
import { loadRecipes } from './recipe-engine.js'

export type SearchResultType = 'history' | 'media' | 'drama' | 'recipe'

export interface SearchResult {
  type: SearchResultType
  title: string
  subtitle: string
  page?: string
  rel?: string
  id?: string
}

export interface SearchOptions {
  /** 每类上限（默认 8，限制在 1..10）。 */
  limitPerType?: number
  /** 总上限（默认 30）。 */
  totalLimit?: number
  /** 超时毫秒（默认 3000）。 */
  timeoutMs?: number
  /** 测试可传自定义数据根。 */
  root?: string
}

const DEFAULT_LIMIT_PER_TYPE = 8
const DEFAULT_TOTAL_LIMIT = 30
const DEFAULT_TIMEOUT_MS = 3000

function snippet(value: unknown, max = 80): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/\s+/g, ' ').trim()
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned
}

function makeMatcher(query: string): (fields: unknown[]) => boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(token => token !== '')
  return (fields: unknown[]): boolean => {
    if (tokens.length === 0) return false
    const haystack = fields
      .filter(value => typeof value === 'string' || typeof value === 'number')
      .map(value => String(value).toLowerCase())
      .join('\n')
    return tokens.every(token => haystack.includes(token))
  }
}

interface RawHistoryEntry {
  kind?: string
  rel?: string
  prompt?: string
  model?: string
  at?: number
}

function searchHistory(matches: (fields: unknown[]) => boolean, limit: number, root: string, deadline: number): SearchResult[] {
  const results: SearchResult[] = []
  try {
    const file = join(root, 'agent', 'history.json')
    if (!existsSync(file)) return results
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!Array.isArray(raw)) return results
    for (const entry of raw as RawHistoryEntry[]) {
      if (results.length >= limit || Date.now() > deadline) break
      if (entry === null || typeof entry !== 'object') continue
      const rel = typeof entry.rel === 'string' ? entry.rel : ''
      if (!matches([entry.prompt, entry.model, rel, entry.kind])) continue
      const kindLabel = entry.kind === 'video' ? '视频' : entry.kind === 'image' ? '图片' : '历史'
      const title = snippet(entry.prompt) || (rel !== '' ? basename(rel) : '生成历史')
      const subtitle = [kindLabel, entry.model ?? ''].filter(part => part !== '').join(' · ')
      results.push({
        type: 'history',
        title,
        subtitle,
        page: 'history',
        ...(rel !== '' ? { rel } : {}),
      })
    }
  } catch {
    // 数据源读失败跳过
  }
  return results
}

function searchMedia(matches: (fields: unknown[]) => boolean, limit: number, deadline: number): SearchResult[] {
  const results: SearchResult[] = []
  try {
    const items = listMediaIndex({ limit: 300 })
    for (const item of items) {
      if (results.length >= limit || Date.now() > deadline) break
      const name = item.rel.split('/').pop() ?? item.rel
      const paramsText = item.params !== undefined ? JSON.stringify(item.params) : ''
      if (!matches([
        item.rel, name, item.kind, item.source, item.tags?.join(' '), item.note, item.projectId, paramsText,
      ])) continue
      const kindLabel = item.kind === 'video' ? '视频' : item.kind === 'image' ? '图片' : '文件'
      const subtitle = [kindLabel, item.source, item.projectId].filter(part => part !== undefined && part !== '').join(' · ')
      results.push({
        type: 'media',
        title: name,
        subtitle,
        page: 'media',
        rel: item.rel,
      })
    }
  } catch {
    // 跳过
  }
  return results
}

function searchDramas(matches: (fields: unknown[]) => boolean, limit: number, root: string, deadline: number): SearchResult[] {
  const results: SearchResult[] = []
  try {
    const dir = join(root, 'dramas')
    if (!existsSync(dir)) return results
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (results.length >= limit || Date.now() > deadline) break
      if (!entry.isDirectory()) continue
      const taskFile = join(dir, entry.name, 'task.json')
      if (!existsSync(taskFile)) continue
      let task: Record<string, unknown>
      try {
        const raw = JSON.parse(readFileSync(taskFile, 'utf8')) as unknown
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
        task = raw as Record<string, unknown>
      } catch {
        continue
      }
      const dramaId = typeof task.drama_id === 'string' && task.drama_id !== '' ? task.drama_id : entry.name
      if (!matches([dramaId, task.prompt, task.story, task.script, task.status])) continue
      const title = snippet(task.prompt) || dramaId
      const subtitle = ['短剧', typeof task.status === 'string' ? task.status : ''].filter(part => part !== '').join(' · ')
      results.push({
        type: 'drama',
        title,
        subtitle,
        page: 'drama',
        id: dramaId,
      })
    }
  } catch {
    // 跳过
  }
  return results
}

function searchRecipes(matches: (fields: unknown[]) => boolean, limit: number, deadline: number): SearchResult[] {
  const results: SearchResult[] = []
  try {
    const recipes = loadRecipes()
    for (const recipe of recipes) {
      if (results.length >= limit || Date.now() > deadline) break
      if (!matches([recipe.name, recipe.promptTemplate, recipe.tags?.join(' '), recipe.notes, recipe.params.model, recipe.kind])) continue
      const kindLabel = recipe.kind === 'video' ? '视频配方' : '图片配方'
      const subtitle = [kindLabel, recipe.params.model ?? ''].filter(part => part !== '').join(' · ')
      results.push({
        type: 'recipe',
        title: recipe.name,
        subtitle,
        page: 'recipe',
        id: recipe.id,
      })
    }
  } catch {
    // 跳过
  }
  return results
}

/**
 * 跨页搜索：history → media → drama → recipe。
 * 空查询返回 []；每类最多 limitPerType 条，总数封顶 totalLimit；受 timeoutMs 约束。
 */
export function searchAll(query: unknown, opts: SearchOptions = {}): SearchResult[] {
  if (typeof query !== 'string') return []
  const q = query.trim()
  if (q === '') return []
  const root = opts.root ?? dataRoot()
  const rawLimit = opts.limitPerType ?? DEFAULT_LIMIT_PER_TYPE
  const limitPerType = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 10) : DEFAULT_LIMIT_PER_TYPE
  const rawTotal = opts.totalLimit ?? DEFAULT_TOTAL_LIMIT
  const totalLimit = Number.isFinite(rawTotal) ? Math.max(Math.trunc(rawTotal), 1) : DEFAULT_TOTAL_LIMIT
  const timeoutMs = opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs) ? Math.max(0, opts.timeoutMs) : DEFAULT_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const matches = makeMatcher(q)
  const results: SearchResult[] = []
  const push = (items: SearchResult[]): void => {
    for (const item of items) {
      if (results.length >= totalLimit) return
      results.push(item)
    }
  }
  if (Date.now() <= deadline) push(searchHistory(matches, limitPerType, root, deadline))
  if (results.length < totalLimit && Date.now() <= deadline) push(searchMedia(matches, limitPerType, deadline))
  if (results.length < totalLimit && Date.now() <= deadline) push(searchDramas(matches, limitPerType, root, deadline))
  if (results.length < totalLimit && Date.now() <= deadline) push(searchRecipes(matches, limitPerType, deadline))
  return results.slice(0, totalLimit)
}
