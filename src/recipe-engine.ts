/**
 * 1.4.0 D2 · 配方包 Recipe（宿主）。
 *
 * 存储：`dataRoot()/recipes.json`。配方只描述「提示词模板 + 参数」，不含任何
 * 密钥、端点或可执行内容；导出/导入都是纯数据，导入后绝不自动执行。
 *
 * 导出包格式：
 *   { type: 'dsh-agnes-studio/recipe-pack', version: 1,
 *     source: { app: 'dsh-agnes-studio', version, exportedAt }, items: Recipe[] }
 * 导入时：未知字段警告、版本过新拒绝、按 id 或 name+kind 去重、列出 missingModels。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_VERSION } from './asset-meta.js'
import { dataRoot } from './ffmpeg.js'
import { loadModelConfig } from './model-config-engine.js'
import { CAPABILITY_FALLBACK } from './model-defaults.js'

export const RECIPE_PACK_TYPE = 'dsh-agnes-studio/recipe-pack'
export const RECIPE_PACK_VERSION = 1

export type RecipeKind = 'image' | 'video'

export interface RecipeParams {
  model?: string
  size?: string
  ratio?: string
  mode?: string
  seconds?: number | string
  seed?: number
}

export interface Recipe {
  id: string
  name: string
  kind: RecipeKind
  promptTemplate: string
  negativePrompt?: string
  variables?: string[]
  params: RecipeParams
  tags?: string[]
  notes?: string
  origin?: string
  version: number
}

export interface RecipePack {
  type: typeof RECIPE_PACK_TYPE
  version: number
  source: { app: 'dsh-agnes-studio'; version: string; exportedAt: string }
  items: Recipe[]
}

const RECIPE_FIELDS = new Set([
  'id', 'name', 'kind', 'promptTemplate', 'negativePrompt', 'variables', 'params', 'tags', 'notes', 'origin', 'version',
])
const PARAMS_FIELDS = new Set(['model', 'size', 'ratio', 'mode', 'seconds', 'seed'])
/** 配方包里绝不允许携带的字段（大小写不敏感）。 */
const SENSITIVE_KEYS = new Set([
  'apikey', 'api_key', 'api-key', 'baseurl', 'base_url', 'base-url', 'baseurl', 'endpoint', 'api_base',
  'token', 'accesstoken', 'access_token', 'secret', 'authorization', 'headers', 'password',
])

export function recipesFile(): string {
  return join(dataRoot(), 'recipes.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase())
}

function normalizeStringList(raw: unknown, maxItems = 32): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.trim().slice(0, 80)
    if (value === '' || out.includes(value)) continue
    out.push(value)
    if (out.length >= maxItems) break
  }
  return out.length > 0 ? out : undefined
}

function normalizeParams(raw: unknown, warnings?: string[], label?: string): RecipeParams {
  if (raw === undefined) return {}
  if (!isRecord(raw)) throw new Error('params 必须是对象')
  const out: RecipeParams = {}
  const unknown: string[] = []
  const sensitive: string[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (isSensitiveKey(key)) {
      sensitive.push(key)
      continue
    }
    if (!PARAMS_FIELDS.has(key)) {
      unknown.push(key)
      continue
    }
    if (value === undefined || value === null || value === '') continue
    switch (key) {
      case 'model':
      case 'size':
      case 'ratio':
      case 'mode': {
        if (typeof value !== 'string') throw new Error(`params.${key} 必须是字符串`)
        const trimmed = value.trim()
        if (trimmed !== '') (out as Record<string, unknown>)[key] = trimmed.slice(0, 120)
        break
      }
      case 'seconds': {
        if (typeof value === 'number') {
          if (!Number.isFinite(value) || value <= 0) throw new Error('params.seconds 必须是正数')
          out.seconds = value
        } else if (typeof value === 'string' && value.trim() !== '') {
          out.seconds = value.trim().slice(0, 20)
        } else {
          throw new Error('params.seconds 必须是正数或字符串')
        }
        break
      }
      case 'seed': {
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
          throw new Error('params.seed 必须是整数')
        }
        out.seed = value
        break
      }
    }
  }
  if (warnings !== undefined) {
    if (unknown.length > 0) warnings.push(`${label ?? ''}params 忽略未知字段：${unknown.join(', ')}`)
    if (sensitive.length > 0) warnings.push(`${label ?? ''}params 忽略敏感字段：${sensitive.join(', ')}`)
  }
  return out
}

function newRecipeId(): string {
  return `rcp_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

interface NormalizeRecipeOptions {
  /** 缺 id 时自动生成（导入 / 新建允许；更新必须带 id）。 */
  allowMissingId?: boolean
  warnings?: string[]
  label?: string
}

function normalizeRecipe(raw: unknown, opts: NormalizeRecipeOptions = {}): Recipe {
  if (!isRecord(raw)) throw new Error('配方必须是对象')
  const label = opts.label ?? ''
  if (opts.warnings !== undefined) {
    const unknown = Object.keys(raw).filter(key => !RECIPE_FIELDS.has(key) && !isSensitiveKey(key))
    const sensitive = Object.keys(raw).filter(key => isSensitiveKey(key))
    if (unknown.length > 0) opts.warnings.push(`${label}忽略未知字段：${unknown.join(', ')}`)
    if (sensitive.length > 0) opts.warnings.push(`${label}忽略敏感字段：${sensitive.join(', ')}`)
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name === '') throw new Error('配方缺少 name')
  if (name.length > 120) throw new Error('配方 name 不能超过 120 个字符')
  if (raw.kind !== 'image' && raw.kind !== 'video') throw new Error('配方 kind 只能是 image 或 video')
  const promptTemplate = typeof raw.promptTemplate === 'string' ? raw.promptTemplate : ''
  if (promptTemplate.trim() === '') throw new Error('配方缺少 promptTemplate')

  let id: string
  if (raw.id === undefined || raw.id === null || raw.id === '') {
    if (opts.allowMissingId !== true) throw new Error('配方缺少 id')
    id = newRecipeId()
  } else if (typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id.trim())) {
    id = raw.id.trim()
  } else {
    throw new Error('配方 id 格式不合法（只允许字母、数字、下划线和连字符，最多 64 位）')
  }

  const recipe: Recipe = {
    id,
    name: name.slice(0, 120),
    kind: raw.kind,
    promptTemplate: promptTemplate.slice(0, 20_000),
    params: normalizeParams(raw.params, opts.warnings, label),
    version: 1,
  }
  if (typeof raw.negativePrompt === 'string' && raw.negativePrompt.trim() !== '') {
    recipe.negativePrompt = raw.negativePrompt.slice(0, 10_000)
  }
  const variables = normalizeStringList(raw.variables)
  if (variables !== undefined) recipe.variables = variables
  if (raw.tags !== undefined) {
    const tags = normalizeStringList(raw.tags)
    if (tags !== undefined) recipe.tags = tags
  }
  if (typeof raw.notes === 'string' && raw.notes.trim() !== '') recipe.notes = raw.notes.slice(0, 4000)
  if (typeof raw.origin === 'string' && raw.origin.trim() !== '') recipe.origin = raw.origin.slice(0, 500)
  if (raw.version !== undefined) {
    if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
      throw new Error('配方 version 必须是正整数')
    }
    recipe.version = raw.version
  }
  return recipe
}

/** 读全部配方；文件不存在/读坏返回空数组。 */
export function loadRecipes(): Recipe[] {
  const file = recipesFile()
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.recipes) ? raw.recipes : []
    const out: Recipe[] = []
    for (const item of list) {
      try {
        out.push(normalizeRecipe(item))
      } catch {
        // 手改坏的单条跳过，不影响其它配方
      }
    }
    return out
  } catch {
    return []
  }
}

function saveRecipes(recipes: Recipe[]): void {
  mkdirSync(dataRoot(), { recursive: true })
  writeFileSync(recipesFile(), JSON.stringify({ version: 1, recipes }, null, 2), 'utf8')
}

export function listRecipes(): Recipe[] {
  return loadRecipes()
}

/**
 * 保存配方：带 id 且已存在则更新，否则新增。
 * 只保留白名单字段（未知字段/敏感字段一律丢弃）。
 */
export function saveRecipe(input: unknown): Recipe {
  if (!isRecord(input)) throw new Error('recipe 必须是对象')
  const recipe = normalizeRecipe(input, { allowMissingId: true })
  const recipes = loadRecipes()
  const index = recipes.findIndex(item => item.id === recipe.id)
  if (index >= 0) recipes[index] = recipe
  else recipes.push(recipe)
  saveRecipes(recipes)
  return recipe
}

/** 删除配方（按 id；不存在也返回 ok，幂等）。 */
export function deleteRecipe(input: { id?: unknown }): { ok: true } {
  if (typeof input.id !== 'string' || input.id.trim() === '') throw new Error('缺少配方 id')
  const id = input.id.trim()
  const recipes = loadRecipes()
  const next = recipes.filter(recipe => recipe.id !== id)
  if (next.length !== recipes.length) saveRecipes(next)
  return { ok: true }
}

/** 白名单化一条配方（确保导出不含敏感键）。 */
function exportableRecipe(recipe: Recipe): Recipe {
  const out: Recipe = {
    id: recipe.id,
    name: recipe.name,
    kind: recipe.kind,
    promptTemplate: recipe.promptTemplate,
    params: {},
    version: recipe.version,
  }
  const params: RecipeParams = {}
  for (const key of PARAMS_FIELDS) {
    const value = (recipe.params as Record<string, unknown>)[key]
    if (value === undefined || value === null || value === '') continue
    ;(params as Record<string, unknown>)[key] = value
  }
  out.params = params
  if (recipe.negativePrompt !== undefined) out.negativePrompt = recipe.negativePrompt
  if (recipe.variables !== undefined) out.variables = [...recipe.variables]
  if (recipe.tags !== undefined) out.tags = [...recipe.tags]
  if (recipe.notes !== undefined) out.notes = recipe.notes
  if (recipe.origin !== undefined) out.origin = recipe.origin
  return out
}

/** 导出配方包（纯数据，不含 base_url / api_key）。 */
export function exportRecipePack(): RecipePack {
  return {
    type: RECIPE_PACK_TYPE,
    version: RECIPE_PACK_VERSION,
    source: { app: 'dsh-agnes-studio', version: PLUGIN_VERSION, exportedAt: new Date().toISOString() },
    items: loadRecipes().map(exportableRecipe),
  }
}

/** 当前可用模型清单（自定义模型 + 默认模型 + 内置兜底 + 环境变量覆盖）。 */
export function availableModelsFromConfig(): string[] {
  const set = new Set<string>()
  try {
    const config = loadModelConfig()
    for (const model of config.customModels ?? []) {
      if (typeof model?.id === 'string' && model.id.trim() !== '') set.add(model.id.trim())
    }
    for (const value of Object.values(config.defaults ?? {})) {
      if (typeof value === 'string' && value.trim() !== '') set.add(value.trim())
    }
  } catch {
    // 配置读不到时只用内置兜底
  }
  for (const value of Object.values(CAPABILITY_FALLBACK)) set.add(value)
  for (const env of ['DSH_AGNES_IMAGE_MODEL', 'DSH_AGNES_VIDEO_MODEL']) {
    const value = process.env[env]
    if (value !== undefined && value.trim() !== '') set.add(value.trim())
  }
  return [...set]
}

export interface RecipeImportOptions {
  /** 调用方给出的可用模型清单；传了就对比并列出 missingModels，不传则不判定缺失。 */
  availableModels?: string[]
}

export interface RecipeImportResult {
  ok: true
  imported: Recipe[]
  skipped: Array<{ id?: string; name?: string; reason: string }>
  warnings: string[]
  missingModels: string[]
}

/**
 * 导入配方包：先整体校验（版本/结构），再逐条校验并写入。
 *  - 版本过新 / 包结构不对 → 抛错（路由转 400 / 409 可读错误）；
 *  - 未知字段 → 警告并忽略；敏感字段 → 警告并剔除；
 *  - 按 id 或 name+kind 去重（与现有配方及本次包内已导入的）；
 *  - 不自动执行任何配方，不访问网络。
 */
export function importRecipePack(pack: unknown, opts: RecipeImportOptions = {}): RecipeImportResult {
  if (!isRecord(pack)) throw new Error('配方包格式不正确：应为 JSON 对象')
  if (pack.type !== RECIPE_PACK_TYPE) {
    throw new Error(`配方包格式不正确：type 应为 ${RECIPE_PACK_TYPE}`)
  }
  const version = pack.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error('配方包版本号不合法')
  }
  if (version > RECIPE_PACK_VERSION) {
    throw new Error(`配方包版本过新（version ${version}），当前仅支持 version ${RECIPE_PACK_VERSION}，请先升级插件`)
  }
  if (!Array.isArray(pack.items)) throw new Error('配方包缺少 items 数组')

  const existing = loadRecipes()
  const warnings: string[] = []
  const skipped: RecipeImportResult['skipped'] = []
  const imported: Recipe[] = []
  const missingModels: string[] = []
  const available = opts.availableModels !== undefined ? new Set(opts.availableModels) : null

  const seenIds = new Set(existing.map(recipe => recipe.id))
  const seenNames = new Set(existing.map(recipe => `${recipe.kind}:${recipe.name.toLowerCase()}`))

  for (let i = 0; i < pack.items.length; i += 1) {
    const raw = pack.items[i]
    const label = `第 ${i + 1} 项：`
    if (!isRecord(raw)) {
      skipped.push({ reason: `${label}不是对象` })
      continue
    }
    let recipe: Recipe
    try {
      recipe = normalizeRecipe(raw, { allowMissingId: true, warnings, label })
    } catch (error) {
      skipped.push({
        ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
        ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
        reason: error instanceof Error ? error.message : String(error),
      })
      continue
    }
    if (seenIds.has(recipe.id)) {
      skipped.push({ id: recipe.id, name: recipe.name, reason: `${label}已存在相同 id 的配方` })
      continue
    }
    const nameKey = `${recipe.kind}:${recipe.name.toLowerCase()}`
    if (seenNames.has(nameKey)) {
      skipped.push({ id: recipe.id, name: recipe.name, reason: `${label}已存在同名同类型的配方` })
      continue
    }
    if (available !== null && typeof recipe.params.model === 'string' && !available.has(recipe.params.model)) {
      if (!missingModels.includes(recipe.params.model)) missingModels.push(recipe.params.model)
    }
    seenIds.add(recipe.id)
    seenNames.add(nameKey)
    imported.push(recipe)
  }

  if (imported.length > 0) saveRecipes([...existing, ...imported])
  return { ok: true, imported, skipped, warnings, missingModels }
}
