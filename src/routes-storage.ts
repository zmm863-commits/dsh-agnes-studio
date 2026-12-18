/**
 * 1.4.0 · 存储 / 项目 / 资产元数据 / 配方 / 交换格式 / 全局搜索 路由。
 *
 * 由 P1（存储与项目底座包）实现：所有路径都在 `/agnes-studio/api` 前缀下，
 * 通过 V14RouteHandler 契约接入 index.ts 的统一分发；不匹配返回 null。
 *
 * 路由清单：
 *   GET  /project/list           POST /project/create        POST /project/update        POST /project/delete
 *   POST /asset/inspect          POST /asset/meta
 *   GET  /storage/stats          POST /storage/cleanup       GET  /storage/info
 *   GET  /recipe/list            POST /recipe/save           POST /recipe/delete
 *   GET  /recipe/export          POST /recipe/import
 *   POST /exchange/export        POST /exchange/import
 *   GET  /search?q=
 *
 * 说明：本文件同时 re-export 几个引擎命名空间，供离线冒烟脚本从独立构建条目
 * 直接测试纯逻辑（index.ts 只 import handleStorageRoute，不受影响）。
 */
import type { V14RouteHandler } from './v14-host.js'
import { inspectAsset } from './asset-meta.js'
import { ExchangeError, exportDramaExchange, importExchange } from './exchange-engine.js'
import { createProject, deleteProject, listProjects, updateProject } from './project-engine.js'
import { availableModelsFromConfig, deleteRecipe, exportRecipePack, importRecipePack, listRecipes, saveRecipe } from './recipe-engine.js'
import { searchAll } from './search-engine.js'
import { cleanupAssets, setAssetMeta, storageInfo, storageStats } from './storage-engine.js'

const API = '/agnes-studio/api'

class RouteError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'RouteError'
    this.status = status
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

async function readBody(c: Parameters<V14RouteHandler>[0]): Promise<Record<string, unknown>> {
  try {
    return asObject(await c.readJson())
  } catch {
    throw new RouteError('请求体不是合法 JSON', 400)
  }
}

function statusForMessage(message: string): number {
  return message.includes('不存在') ? 404 : 400
}

function isPost(c: Parameters<V14RouteHandler>[0], suffix: string): boolean {
  return c.method === 'POST' && c.path === `${API}${suffix}`
}

function isGet(c: Parameters<V14RouteHandler>[0], suffix: string): boolean {
  return c.method === 'GET' && c.path === `${API}${suffix}`
}

/**
 * 1.4.0 存储域路由入口。返回 null 表示「不归本处理器管」，index.ts 会继续尝试其它路由。
 */
export const handleStorageRoute: V14RouteHandler = async (c) => {
  if (!c.path.startsWith(API)) return null
  try {
    // ── Project（D5）────────────────────────────────────────────────────
    if (isGet(c, '/project/list')) {
      return { status: 200, data: { ok: true, projects: listProjects() } }
    }
    if (isPost(c, '/project/create')) {
      const body = await readBody(c)
      const project = createProject({ name: body.name, color: body.color })
      return { status: 200, data: { ok: true, project } }
    }
    if (isPost(c, '/project/update')) {
      const body = await readBody(c)
      const project = updateProject({ id: body.id, name: body.name, color: body.color })
      return { status: 200, data: { ok: true, project } }
    }
    if (isPost(c, '/project/delete')) {
      const body = await readBody(c)
      deleteProject({ id: body.id })
      return { status: 200, data: { ok: true } }
    }

    // ── Asset 元数据（D1 / D7）─────────────────────────────────────────
    if (isPost(c, '/asset/inspect')) {
      const body = await readBody(c)
      const result = inspectAsset({
        ...(body.rel !== undefined ? { rel: body.rel as string } : {}),
        ...(body.dataUrl !== undefined ? { dataUrl: body.dataUrl as string } : {}),
      })
      if (!result.ok) {
        return { status: statusForMessage(result.error ?? ''), data: { ok: false, source: result.source, error: result.error } }
      }
      return { status: 200, data: result }
    }
    if (isPost(c, '/asset/meta')) {
      const body = await readBody(c)
      if (typeof body.rel !== 'string' || body.rel.trim() === '') throw new Error('缺少 rel')
      const result = setAssetMeta({
        rel: body.rel,
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
        ...(body.sourceUrl !== undefined ? { sourceUrl: body.sourceUrl } : {}),
        ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      })
      return { status: 200, data: result }
    }

    // ── Storage（D7 / A1 设置页）───────────────────────────────────────
    if (isGet(c, '/storage/stats')) {
      const stats = storageStats()
      return { status: 200, data: { ok: true, total: stats.total, bySource: stats.bySource } }
    }
    if (isGet(c, '/storage/info')) {
      const info = storageInfo()
      return { status: 200, data: { ok: true, ...info } }
    }
    if (isPost(c, '/storage/cleanup')) {
      const body = await readBody(c)
      const result = cleanupAssets({ rels: body.rels })
      return { status: 200, data: result }
    }

    // ── Recipe（D2）────────────────────────────────────────────────────
    if (isGet(c, '/recipe/list')) {
      return { status: 200, data: { ok: true, recipes: listRecipes() } }
    }
    if (isPost(c, '/recipe/save')) {
      const body = await readBody(c)
      if (body.recipe === undefined) throw new Error('缺少 recipe')
      const recipe = saveRecipe(body.recipe)
      return { status: 200, data: { ok: true, recipe } }
    }
    if (isPost(c, '/recipe/delete')) {
      const body = await readBody(c)
      const result = deleteRecipe({ id: body.id })
      return { status: 200, data: result }
    }
    if (isGet(c, '/recipe/export')) {
      return { status: 200, data: { ok: true, pack: exportRecipePack() } }
    }
    if (isPost(c, '/recipe/import')) {
      const body = await readBody(c)
      const provided = Array.isArray(body.availableModels)
        ? body.availableModels.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        : availableModelsFromConfig()
      const result = importRecipePack(body.pack, { availableModels: provided })
      return { status: 200, data: result }
    }

    // ── Exchange（D8）──────────────────────────────────────────────────
    if (isPost(c, '/exchange/export')) {
      const body = await readBody(c)
      const result = exportDramaExchange(body.drama_id, body.format)
      return { status: 200, data: result }
    }
    if (isPost(c, '/exchange/import')) {
      const body = await readBody(c)
      const result = importExchange({ format: body.format, text: body.text })
      return { status: 200, data: result }
    }

    // ── Search（D3）────────────────────────────────────────────────────
    if (isGet(c, '/search')) {
      const q = c.url.searchParams.get('q') ?? ''
      return { status: 200, data: { ok: true, results: searchAll(q) } }
    }

    return null
  } catch (error) {
    if (error instanceof RouteError) {
      return { status: error.status, data: { ok: false, error: error.message } }
    }
    if (error instanceof ExchangeError) {
      return { status: error.status, data: { ok: false, error: error.message } }
    }
    if (error instanceof Error) {
      return { status: statusForMessage(error.message), data: { ok: false, error: error.message } }
    }
    return { status: 500, data: { ok: false, error: String(error) } }
  }
}

// ── 供离线冒烟脚本使用（index.ts 不使用这些导出）────────────────────────
export { dataRoot, migrateLegacyDataRoot, resolveDataRootFromEnv } from './ffmpeg.js'
export * as agentTools from './agent-tools.js'
export * as assetMeta from './asset-meta.js'
export * as projectEngine from './project-engine.js'
export * as storageEngine from './storage-engine.js'
export * as recipeEngine from './recipe-engine.js'
export * as exchangeEngine from './exchange-engine.js'
export * as searchEngine from './search-engine.js'
