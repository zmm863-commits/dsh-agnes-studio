/**
 * 短剧 Agent 工具组（1.4.0 E2）—— 让模型在对话里读写短剧项目、逐镜审核与合成。
 *
 * 设计口径与 `agent-tools.ts` 一致（不 import dsh-tools，手写 JSON Schema）：
 *  - 工具服务 `ctx.tools` 是**软依赖**：不存在就返回 `{names: []}`，绝不抛错；
 *  - 单把工具注册失败只记 warn，不连累其余；
 *  - 注册挂在 `ctx.effect` 上，插件卸载即注销；
 *  - 结果只回简短摘要（dramaId、镜号、费用、文件路径），不把整个 task.json 贴给模型。
 *
 * 付费闸门：`agnes_drama_generate` 在提交**批量视频生成**之前必须过 `ctx.approval.request`。
 * 这里与旧 `agnes_generate_video` 的软依赖不同，**fail closed**：没有审批服务、没有可路由的
 * agent、被拒绝、被取消、结果不是 `allowed-once`，一律抛可读中文错误，任务不提交、不扣费。
 *
 * 身份校验：所有 `drama_id` 先过 `isSafeId`，不合法直接报错 —— 绝不把未经校验的 id
 * 传给 drama-engine（它的 loadFromDisk 会拼路径）。任务不存在由 `handleDramaRoute` 回 404，
 * 这里转成可读错误。
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { containedPath, isSafeId } from './http-guard.js'
import { dataRoot } from './ffmpeg.js'
import {
  handleDramaRoute,
  normalizeTask,
  reviewSummary,
  REWORK_REASONS,
  type DramaHost,
  type DramaShot,
  type DramaTask,
} from './drama-engine.js'
import type { V14Host } from './v14-host.js'

// ═══════════════════════════════════════════════════════════════════════
// 类型：工具注册表 / 执行上下文 / 审批服务的最小结构面
// ═══════════════════════════════════════════════════════════════════════

interface ToolRegistryLike {
  register?(definition: unknown): () => void
}

interface ToolExecLike {
  signal: AbortSignal
  callId?: string
  agent?: unknown
}

interface ApprovalServiceLike {
  request(req: {
    agent: unknown
    toolName: string
    callId?: string
    reason?: string
    signal?: AbortSignal
  }): Promise<unknown>
}

type RenderBlock = { type: 'text'; text: string }

interface RawToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: unknown, value: unknown) => RenderBlock[]
  }
  execute: (args: unknown, exec: ToolExecLike) => Promise<unknown>
}

export interface DramaToolRegistration {
  names: string[]
}

class ArgsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ArgsError'
  }
}

function optionalService(ctx: Context, name: string): unknown {
  const reader = ctx as unknown as { get?: (key: string) => unknown }
  if (typeof reader.get === 'function') {
    try {
      const value = reader.get(name)
      if (value !== undefined) return value
    } catch { /* 未声明 inject 的版本会抛，继续走属性访问 */ }
  }
  try {
    return (ctx as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ─── 参数校验（裸注册没有 defineTool 帮你做）──────────────────────────────

function asObject(args: unknown): Record<string, unknown> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new ArgsError('参数必须是一个 JSON 对象')
  }
  return args as Record<string, unknown>
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ArgsError(`缺少必填参数 ${key}（非空字符串）`)
  }
  return value.trim()
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ArgsError(`参数 ${key} 必须是字符串`)
  return value
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ArgsError(`参数 ${key} 必须是有限数字`)
  }
  return value
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new ArgsError(`参数 ${key} 必须是布尔值`)
  return value
}

function requireDramaId(args: Record<string, unknown>): string {
  const id = requiredString(args, 'drama_id')
  if (!isSafeId(id)) throw new ArgsError('drama_id 不合法（只允许字母、数字、下划线与连字符）')
  return id
}

function parseShotIndex(args: Record<string, unknown>, key = 'shot_index'): number {
  const raw = args[key]
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    throw new ArgsError(`${key} 必须是正整数（镜号从 1 开始）`)
  }
  return n
}

function charLen(s: string): number {
  return Array.from(s).length
}

// ═══════════════════════════════════════════════════════════════════════
// 审批（fail closed）
// ═══════════════════════════════════════════════════════════════════════

async function requireApproval(ctx: Context, exec: ToolExecLike, toolName: string, reason: string): Promise<void> {
  const approval = optionalService(ctx, 'approval') as ApprovalServiceLike | undefined
  if (approval === undefined || typeof approval.request !== 'function') {
    throw new ArgsError(
      '无法申请付费批量生成的审批：当前环境没有可用的审批通道，任务未提交、未产生费用。' +
      '请在带审批能力的 DSH 会话中重试，或改用面板「短剧」逐镜点生成。',
    )
  }
  if (exec.agent === undefined) {
    throw new ArgsError(
      '无法申请付费批量生成的审批：本次调用没有可路由的会话 agent，任务未提交、未产生费用。' +
      '请在 DSH 会话里发起本工具调用，或改用面板「短剧」逐镜点生成。',
    )
  }
  let outcome: unknown
  try {
    outcome = await approval.request({
      agent: exec.agent,
      toolName,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      reason,
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    })
  } catch (error) {
    throw new ArgsError(
      `付费批量生成审批失败（${reasonOf(error)}），任务未提交、未产生费用。请稍后重试，或改用面板「短剧」逐镜点生成。`,
    )
  }
  if (outcome === 'allowed-once') return
  if (outcome === 'rejected') {
    throw new ArgsError('用户拒绝了本次付费批量生成，任务未提交、未产生费用。需要继续请重新发起并在审批中选择「允许」。')
  }
  if (outcome === 'cancelled') {
    throw new ArgsError('付费批量生成的审批被取消，任务未提交、未产生费用。重新发起即可继续。')
  }
  throw new ArgsError(
    `无法获得付费批量生成的审批（结果：${String(outcome || 'unavailable')}），任务未提交、未产生费用。` +
    '请确认当前会话有可用的审批通道后重试。',
  )
}

// ═══════════════════════════════════════════════════════════════════════
// 任务读取 / 落盘辅助
// ═══════════════════════════════════════════════════════════════════════

function taskFilePath(dramaId: string): string | null {
  if (!isSafeId(dramaId)) return null
  return containedPath(join(dataRoot(), 'dramas'), dramaId, 'task.json')
}

/** 从磁盘扫描全部短剧任务（磁盘是真相；不依赖内存表是否已 hydrate）。 */
function scanTasksFromDisk(): DramaTask[] {
  const root = join(dataRoot(), 'dramas')
  if (!existsSync(root)) return []
  let dirs: string[] = []
  try { dirs = readdirSync(root) } catch { return [] }
  const out: DramaTask[] = []
  for (const id of dirs) {
    if (!isSafeId(id)) continue
    const p = containedPath(root, id, 'task.json')
    if (p === null || !existsSync(p)) continue
    try {
      const task = normalizeTask(JSON.parse(readFileSync(p, 'utf8')) as DramaTask)
      if (!task.drama_id) task.drama_id = id
      out.push(task)
    } catch { /* 坏任务文件不阻塞列表 */ }
  }
  out.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
  return out
}

const RUNNING_STATUSES = new Set(['started', 'step1', 'step2', 'step3', 'step4', 'merging'])
const RUNNING_LABEL: Record<string, string> = {
  started: '启动中', step1: '生成故事', step2: '生成剧本', step3: '生成分镜', step4: '准备素材', merging: '合成中',
}

function taskIsRunning(task: DramaTask): boolean {
  if (RUNNING_STATUSES.has(String(task.status))) return true
  for (const vr of task.video_results || []) {
    if (vr.status === 'generating') return true
    if ((vr.versions || []).some(v => v.status === 'generating')) return true
  }
  return false
}

// ═══════════════════════════════════════════════════════════════════════
// 工具结果渲染 & 输出契约
// ═══════════════════════════════════════════════════════════════════════

function renderResult(value: unknown): RenderBlock[] {
  if (value === null || typeof value !== 'object') return [{ type: 'text', text: String(value) }]
  const record = value as Record<string, unknown>
  const lines: string[] = []
  if (record.ok === false) {
    lines.push(typeof record.error === 'string' ? `失败：${record.error}` : '失败')
  } else {
    lines.push('已完成')
  }
  if (Array.isArray(record.tasks)) {
    const tasks = record.tasks as Array<Record<string, unknown>>
    lines.push(`共 ${tasks.length} 个短剧任务：`)
    for (const t of tasks) {
      const review = t.approved !== undefined
        ? `，通过 ${String(t.approved)}/${String(t.shots ?? '?')}`
        : ''
      lines.push(`- ${String(t.dramaId)} [${String(t.status)}] ${String(t.shots ?? 0)} 镜${review}${t.source === 'remake' ? '（视频复刻）' : ''}`)
    }
    return [{ type: 'text', text: lines.join('\n') }]
  }
  if (Array.isArray(record.shots) && record.shots.some(s => s !== null && typeof s === 'object')) {
    lines.push(`短剧 ${String(record.dramaId ?? '')} [${String(record.status ?? '')}] ${String(record.message ?? '')}`)
    for (const raw of record.shots as Array<Record<string, unknown>>) {
      const bits = [`镜${String(raw.shot)}`]
      if (raw.videoStatus !== undefined) bits.push(`视频=${String(raw.videoStatus)}`)
      if (raw.reviewStatus !== undefined) bits.push(`审核=${String(raw.reviewStatus)}`)
      if (raw.versionCount !== undefined) bits.push(`版本=${String(raw.versionCount)}`)
      if (raw.dialogue !== undefined) bits.push(`台词「${String(raw.dialogue)}」`)
      lines.push(`- ${bits.join(' ')}`)
    }
    return [{ type: 'text', text: lines.join('\n') }]
  }
  for (const key of Object.keys(record)) {
    if (key === 'ok') continue
    const v = record[key]
    if (v === undefined || v === null) continue
    if (Array.isArray(v) && v.every(item => typeof item !== 'object')) {
      lines.push(`${key}：${v.join('、')}`)
    } else if (typeof v === 'object') {
      lines.push(`${key}：${JSON.stringify(v)}`)
    } else {
      lines.push(`${key}：${String(v)}`)
    }
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

const REVIEW_SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    total: { type: 'number' },
    approved: { type: 'number' },
    rework: { type: 'number' },
    pending: { type: 'number' },
    skipped: { type: 'number' },
  },
  required: ['total', 'approved', 'rework', 'pending', 'skipped'],
  additionalProperties: false,
} as const

const LIST_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    total: { type: 'number' },
    count: { type: 'number' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dramaId: { type: 'string' },
          status: { type: 'string' },
          shots: { type: 'number' },
          approved: { type: 'number' },
          pending: { type: 'number' },
          rework: { type: 'number' },
          skipped: { type: 'number' },
          message: { type: 'string' },
          videoModel: { type: 'string' },
          source: { type: 'string' },
          updatedAt: { type: 'number' },
        },
        required: ['dramaId', 'status'],
        additionalProperties: false,
      },
    },
    note: { type: 'string' },
  },
  required: ['ok', 'tasks'],
  additionalProperties: false,
} as const

const GET_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    dramaId: { type: 'string' },
    status: { type: 'string' },
    message: { type: 'string' },
    shots: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          shot: { type: 'number' },
          shotId: { type: 'string' },
          dialogue: { type: 'string' },
          promptPreview: { type: 'string' },
          durationSec: { type: 'number' },
          videoStatus: { type: 'string' },
          reviewStatus: { type: 'string' },
          versionCount: { type: 'number' },
          approvedVersionId: { type: 'string' },
          latestVersionId: { type: 'string' },
          error: { type: 'string' },
          audioFile: { type: 'string' },
        },
        required: ['shot'],
        additionalProperties: false,
      },
    },
    review: REVIEW_SUMMARY_SCHEMA,
    ledger: {
      type: 'object',
      properties: {
        attempts: { type: 'number' },
        billedSeconds: { type: 'number' },
        estCost: { type: 'number' },
        priced: { type: 'boolean' },
      },
      required: ['attempts', 'billedSeconds', 'estCost', 'priced'],
      additionalProperties: false,
    },
    note: { type: 'string' },
  },
  required: ['ok', 'dramaId', 'shots'],
  additionalProperties: false,
} as const

const UPDATE_SHOT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    dramaId: { type: 'string' },
    shot: { type: 'number' },
    updated: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  required: ['ok', 'dramaId', 'shot', 'updated'],
  additionalProperties: false,
} as const

const GENERATE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    dramaId: { type: 'string' },
    scope: { type: 'string' },
    queued: { type: 'number' },
    shots: { type: 'array', items: { type: 'number' } },
    estCost: { type: 'number' },
    costPerSecond: { type: 'number' },
    shotSeconds: { type: 'number' },
    priced: { type: 'boolean' },
    note: { type: 'string' },
  },
  required: ['ok', 'dramaId', 'queued'],
  additionalProperties: false,
} as const

const REVIEW_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    dramaId: { type: 'string' },
    shot: { type: 'number' },
    action: { type: 'string' },
    reviewStatus: { type: 'string' },
    preflightReady: { type: 'boolean' },
    preflightMessages: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  required: ['ok', 'dramaId', 'shot', 'action', 'reviewStatus'],
  additionalProperties: false,
} as const

const COMPOSE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    dramaId: { type: 'string' },
    file: { type: 'string' },
    url: { type: 'string' },
    shots: { type: 'number' },
    duration: { type: 'number' },
    mode: { type: 'string' },
    voiced: { type: 'number' },
    subtitles: {
      type: 'object',
      properties: {
        srt: { type: 'string' },
        ass: { type: 'string' },
        vtt: { type: 'string' },
      },
      required: ['srt', 'ass', 'vtt'],
      additionalProperties: false,
    },
    warnings: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  required: ['ok', 'dramaId', 'file'],
  additionalProperties: false,
} as const

// ═══════════════════════════════════════════════════════════════════════
// 注册
// ═══════════════════════════════════════════════════════════════════════

const VIDEO_SCOPES = ['missing', 'failed', 'rework', 'all'] as const

/**
 * 注册短剧 Agent 工具组（6 把）。
 *
 * @param ctx - 插件上下文（挂 effect；审批服务从 ctx 上取）。
 * @param tools - `ctx.tools`；服务不存在时静默跳过。
 * @param host - index.ts 注入的 V14 宿主能力（Key 解析 / 上游调用 / 凭据）。
 * @returns 注册成功的工具名（未注册时为空数组）。
 */
export function registerDramaAgentTools(
  ctx: Context,
  tools: ToolRegistryLike | undefined,
  host: V14Host,
): DramaToolRegistration {
  const empty: DramaToolRegistration = { names: [] }
  if (tools === undefined || typeof tools.register !== 'function') return empty
  const registerTool: (definition: unknown) => () => void = tools.register.bind(tools)

  // DramaHost 适配器：把 V14Host 的同名能力直接转给 drama-engine
  const dramaHost: DramaHost = {
    resolveKey: (vendor: string) => host.resolveKey(vendor),
    call: (vendor, endpoint, opts) => host.call(vendor, endpoint, opts),
    resolveCredential: (name: string, envName: string) => host.resolveCredential(name, envName),
  }

  /** 调短剧引擎路由（路径一律带 `/agnes-studio/api/drama/` 前缀，保持与 HTTP 入口同一套逻辑）。 */
  const callDrama = async (method: string, suffix: string, body: unknown = {}): Promise<any> => {
    const result = await handleDramaRoute(method, `/agnes-studio/api/drama/${suffix}`, body, dramaHost)
    if (result === null) throw new ArgsError('短剧引擎不认识这个操作（路由未匹配）')
    if (result.status >= 400) {
      const message = typeof result.data?.error === 'string' && result.data.error !== ''
        ? result.data.error
        : `短剧操作失败（HTTP ${result.status}）`
      throw new ArgsError(message)
    }
    return result.data
  }

  const loadTask = async (dramaId: string): Promise<DramaTask> => {
    try {
      const task = await callDrama('GET', dramaId) as DramaTask
      if (!task || typeof task !== 'object') throw new ArgsError(`短剧任务不存在：${dramaId}`)
      return task
    } catch (error) {
      if (error instanceof ArgsError && error.message.includes('任务不存在')) {
        throw new ArgsError(`短剧任务不存在：${dramaId}。可先用 agnes_drama_list 查看可用任务。`)
      }
      throw error
    }
  }

  const wrap = (
    name: string,
    description: string,
    parameters: Record<string, unknown>,
    schema: Record<string, unknown>,
    run: (args: Record<string, unknown>, exec: ToolExecLike) => Promise<Record<string, unknown>>,
  ): RawToolDefinition => ({
    name,
    description,
    parameters,
    output: {
      schema,
      render: (_args, value) => renderResult(value),
    },
    async execute(rawArgs, exec) {
      if (exec.signal.aborted) throw new Error('调用已被取消')
      try {
        return await run(asObject(rawArgs), exec)
      } catch (error) {
        if (error instanceof ArgsError || error instanceof Error) throw error
        throw new Error(String(error))
      }
    },
  })

  const definitions: RawToolDefinition[] = [
    // ── 1. 列出短剧任务 ──────────────────────────────────────────────────
    wrap(
      'agnes_drama_list',
      '列出「泡泡猫的影视工具」里的短剧任务：id、状态、镜数、审核进度。只读、不产生费用。' +
      '返回按最近更新排序的简短列表；limit 可选（默认 20，最大 100）。',
      {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '最多返回多少个任务（1-100，默认 20）' },
        },
      },
      LIST_OUTPUT_SCHEMA,
      async args => {
        let limit = optionalNumber(args, 'limit')
        if (limit === undefined) limit = 20
        limit = Math.max(1, Math.min(100, Math.trunc(limit)))
        const all = scanTasksFromDisk()
        const picked = all.slice(0, limit)
        const tasks = picked.map(task => {
          const shots = (task.shots || task.storyboard?.shots || []).length
          const summary = reviewSummary(task)
          const item: Record<string, unknown> = {
            dramaId: task.drama_id,
            status: task.status,
            shots,
            approved: summary.approved,
            pending: summary.pending,
            rework: summary.rework,
            skipped: summary.skipped,
          }
          if (typeof task.message === 'string' && task.message !== '') item.message = task.message
          if (typeof task.video_model === 'string' && task.video_model !== '') item.videoModel = task.video_model
          const source = (task as unknown as Record<string, unknown>).source
          if (typeof source === 'string' && source !== '') item.source = source
          if (typeof task.updated_at === 'number') item.updatedAt = task.updated_at
          return item
        })
        return {
          ok: true,
          total: all.length,
          count: tasks.length,
          tasks,
          ...(all.length > tasks.length ? { note: `只显示最近更新的 ${tasks.length} 个（共 ${all.length} 个），可用 limit 调大` } : {}),
        }
      },
    ),

    // ── 2. 读取某个任务 ──────────────────────────────────────────────────
    wrap(
      'agnes_drama_get',
      '读取一个短剧任务的概览：每镜的镜号、镜头ID、台词、时长、视频状态、审核状态与版本号，以及审核汇总。' +
      '只读、不产生费用。可选 shot_index 只看某一镜。',
      {
        type: 'object',
        properties: {
          drama_id: { type: 'string', description: '短剧任务 id（如 agnes_drama_list 返回的 dramaId）' },
          shot_index: { type: 'number', description: '可选：只看某一镜（正整数镜号）' },
        },
        required: ['drama_id'],
      },
      GET_OUTPUT_SCHEMA,
      async args => {
        const dramaId = requireDramaId(args)
        let onlyShot: number | undefined
        if (args.shot_index !== undefined && args.shot_index !== null) onlyShot = parseShotIndex(args)
        const task = await loadTask(dramaId)
        const shots = task.shots || task.storyboard?.shots || []
        const results = task.video_results || []
        const resultsByShot = new Map(results.map(vr => [vr.shot_index, vr]))
        const indexes = shots.length > 0
          ? shots.map(s => s.shot_index)
          : results.map(vr => vr.shot_index)
        const filtered = onlyShot !== undefined ? indexes.filter(i => i === onlyShot) : indexes
        if (onlyShot !== undefined && filtered.length === 0) {
          throw new ArgsError(`镜头 ${onlyShot} 不存在（共 ${indexes.length} 镜）`)
        }
        const shotByIndex = new Map(shots.map(s => [s.shot_index, s]))
        const compact = filtered.map(index => {
          const s = shotByIndex.get(index)
          const vr = resultsByShot.get(index)
          const item: Record<string, unknown> = { shot: index }
          if (s?.shot_id) item.shotId = s.shot_id
          if (s?.dialogue !== undefined && String(s.dialogue).trim() !== '') item.dialogue = String(s.dialogue)
          const prompt = String(s?.prompt_en ?? '').trim() || String((s as unknown as Record<string, unknown> | undefined)?.prompt ?? '').trim()
          if (prompt !== '') item.promptPreview = charLen(prompt) > 120 ? `${Array.from(prompt).slice(0, 120).join('')}…` : prompt
          if (typeof s?.duration_sec === 'number') item.durationSec = s.duration_sec
          if (s?.audio_file) item.audioFile = String(s.audio_file)
          if (vr) {
            item.videoStatus = vr.status
            item.reviewStatus = vr.review_status
            item.versionCount = (vr.versions || []).length
            if (vr.approved_version_id) item.approvedVersionId = vr.approved_version_id
            const latest = vr.versions && vr.versions.length > 0 ? vr.versions[vr.versions.length - 1] : undefined
            if (latest) item.latestVersionId = latest.id
            if (vr.error) item.error = String(vr.error)
          }
          return item
        })
        const summary = reviewSummary(task)
        const billed = results.reduce((n, vr) => n + (Number(vr.billed_seconds) || 0), 0)
        const cost = results.reduce((n, vr) => n + (Number(vr.est_cost) || 0), 0)
        return {
          ok: true,
          dramaId: task.drama_id,
          status: task.status,
          message: task.message || '',
          shots: compact,
          review: {
            total: summary.total,
            approved: summary.approved,
            rework: summary.rework,
            pending: summary.pending,
            skipped: summary.skipped,
          },
          ledger: {
            attempts: results.reduce((n, vr) => n + (vr.attempts || 0), 0),
            billedSeconds: Math.round(billed * 100) / 100,
            estCost: Math.round(cost * 100) / 100,
            priced: (Number(task.cost_per_second) || 0) > 0,
          },
        }
      },
    ),

    // ── 3. 修改某镜的 prompt / 台词 / 时长 ───────────────────────────────
    wrap(
      'agnes_drama_update_shot',
      '修改短剧某一镜的提示词（prompt → prompt_en）、台词（dialogue）或时长（duration_sec，秒）。' +
      '至少提供一个要改的字段；会校验字段类型与长度并写回 task.json。' +
      '不会自动重新生成视频或配音（已有版本保留，需另行触发），也不产生费用。',
      {
        type: 'object',
        properties: {
          drama_id: { type: 'string', description: '短剧任务 id' },
          shot_index: { type: 'number', description: '镜号（正整数）' },
          prompt: { type: 'string', description: '新的画面/视频提示词（非空，最多 4000 字符）' },
          dialogue: { type: 'string', description: '新的台词（可为空字符串表示清除，最多 2000 字符）' },
          duration_sec: { type: 'number', description: '新的镜头时长（秒，1-60）' },
        },
        required: ['drama_id', 'shot_index'],
      },
      UPDATE_SHOT_OUTPUT_SCHEMA,
      async args => {
        const dramaId = requireDramaId(args)
        const shotIndex = parseShotIndex(args)
        const hasPrompt = args.prompt !== undefined
        const hasDialogue = args.dialogue !== undefined
        const hasDuration = args.duration_sec !== undefined
        if (!hasPrompt && !hasDialogue && !hasDuration) {
          throw new ArgsError('没有要更新的字段：至少提供 prompt、dialogue 或 duration_sec 之一')
        }

        let promptValue: string | undefined
        if (hasPrompt) {
          if (typeof args.prompt !== 'string' || args.prompt.trim() === '') {
            throw new ArgsError('prompt 必须是非空字符串')
          }
          promptValue = args.prompt.trim()
          if (charLen(promptValue) > 4000) throw new ArgsError(`prompt 过长（${charLen(promptValue)} 字符 > 4000）`)
        }
        let dialogueValue: string | undefined
        if (hasDialogue) {
          if (typeof args.dialogue !== 'string') throw new ArgsError('dialogue 必须是字符串')
          dialogueValue = args.dialogue.trim()
          if (charLen(dialogueValue) > 2000) throw new ArgsError(`dialogue 过长（${charLen(dialogueValue)} 字符 > 2000）`)
        }
        let durationValue: number | undefined
        if (hasDuration) {
          if (typeof args.duration_sec !== 'number' || !Number.isFinite(args.duration_sec)) {
            throw new ArgsError('duration_sec 必须是数字（秒）')
          }
          if (args.duration_sec < 1 || args.duration_sec > 60) {
            throw new ArgsError(`duration_sec 需在 1–60 秒之间（收到 ${args.duration_sec}）`)
          }
          durationValue = Math.round(args.duration_sec * 100) / 100
        }

        const task = await loadTask(dramaId)
        if (taskIsRunning(task)) {
          const label = RUNNING_LABEL[String(task.status)] || String(task.status)
          throw new ArgsError(`任务正在运行（${label}），等它结束再改镜头，避免覆盖正在写盘的状态。`)
        }

        const arrays: DramaShot[][] = []
        if (Array.isArray(task.shots)) arrays.push(task.shots)
        if (Array.isArray(task.storyboard?.shots) && task.storyboard?.shots !== task.shots) arrays.push(task.storyboard!.shots)
        const hits: DramaShot[] = []
        for (const arr of arrays) {
          for (const s of arr) if (s.shot_index === shotIndex) hits.push(s)
        }
        if (hits.length === 0) {
          const total = (task.shots || task.storyboard?.shots || []).length
          throw new ArgsError(`镜头 ${shotIndex} 不存在（当前共 ${total} 镜）`)
        }

        const updated: string[] = []
        for (const shot of hits) {
          if (promptValue !== undefined) {
            shot.prompt_en = promptValue
            if ((shot as unknown as Record<string, unknown>).prompt !== undefined) {
              (shot as unknown as Record<string, unknown>).prompt = promptValue
            }
          }
          if (dialogueValue !== undefined) {
            shot.dialogue = dialogueValue === '' ? undefined : dialogueValue
          }
          if (durationValue !== undefined) shot.duration_sec = durationValue
        }
        if (promptValue !== undefined) updated.push('prompt')
        if (dialogueValue !== undefined) updated.push('dialogue')
        if (durationValue !== undefined) updated.push('duration_sec')

        task.updated_at = Date.now()
        task.message = `镜头 ${shotIndex}：已更新${updated.map(u => (u === 'prompt' ? '提示词' : u === 'dialogue' ? '台词' : '时长')).join('、')}`

        const taskPath = taskFilePath(dramaId)
        if (taskPath === null) throw new ArgsError('drama_id 不合法')
        try {
          writeFileSync(taskPath, JSON.stringify(task, null, 2), 'utf8')
        } catch (e) {
          throw new ArgsError(`task.json 写入失败：${reasonOf(e)}`)
        }

        const notes: string[] = []
        if (promptValue !== undefined) notes.push('已有视频版本不会自动重做，需重新生成')
        if (dialogueValue !== undefined && hits.some(s => s.audio_file)) notes.push('原配音可能与新台词不一致，建议重新合成配音')
        return {
          ok: true,
          dramaId,
          shot: shotIndex,
          updated,
          ...(notes.length > 0 ? { note: `已写回 task.json；${notes.join('；')}。` } : { note: '已写回 task.json。' }),
        }
      },
    ),

    // ── 4. 批量生成（付费，必须先审批）──────────────────────────────────
    wrap(
      'agnes_drama_generate',
      '按范围提交短剧镜头的批量视频生成（异步后台执行）。**这是付费操作**：提交前会请求一次用户审批，' +
      '只有审批结果为允许才会调用生成接口；被拒绝、取消或没有审批通道时直接返回可读错误，不提交、不扣费。' +
      'scope 可为 missing（默认，未生成）/ failed（重跑失败）/ rework（重跑需重做）/ all（全部未通过）。' +
      '返回 queued 镜数、镜号与估算费用；实际费用以厂商账单为准。',
      {
        type: 'object',
        properties: {
          drama_id: { type: 'string', description: '短剧任务 id' },
          scope: { type: 'string', enum: ['missing', 'failed', 'rework', 'all'], description: '生成范围，默认 missing' },
          force: { type: 'boolean', description: '强制生成（连续性锁未命中时）；应在用户明确同意后使用' },
          force_reason: { type: 'string', description: '强制生成的原因（force=true 且锁未命中时必填）' },
          cost_per_second: { type: 'number', description: '可选：视频单价（元/秒），只用于估算，不参与实际计费' },
        },
        required: ['drama_id'],
      },
      GENERATE_OUTPUT_SCHEMA,
      async (args, exec) => {
        const dramaId = requireDramaId(args)
        const rawScope = optionalString(args, 'scope')
        const scope = rawScope === undefined || rawScope === '' ? 'missing' : rawScope
        if (!(VIDEO_SCOPES as readonly string[]).includes(scope)) {
          throw new ArgsError(`scope 不合法：「${scope}」（可用：missing / failed / rework / all）`)
        }
        const force = optionalBoolean(args, 'force') === true
        const forceReason = optionalString(args, 'force_reason')
        const costPerSecond = optionalNumber(args, 'cost_per_second')
        if (costPerSecond !== undefined && costPerSecond < 0) throw new ArgsError('cost_per_second 不能为负数')

        const task = await loadTask(dramaId)
        if (task.status === 'stopped') throw new ArgsError('任务已停止，请先在面板点「恢复」再批量生成。')
        if ((task.video_results || []).length === 0) throw new ArgsError('还没有分镜，无法生成视频。')
        if (taskIsRunning(task)) throw new ArgsError('任务正在运行，等当前这一批结束再提交。')

        // 与 drama-engine 的 shotsForScope 同口径，用来在审批前给出预计镜数与费用
        const planned = (task.video_results || []).filter(vr => {
          if (vr.status === 'generating') return false
          if (vr.review_status === 'approved' && scope !== 'rework') return false
          if (scope === 'missing' && vr.status !== 'pending') return false
          if (scope === 'failed' && vr.status !== 'failed') return false
          if (scope === 'rework' && vr.review_status !== 'rework') return false
          return true
        }).map(vr => vr.shot_index)

        const price = costPerSecond !== undefined ? costPerSecond : (Number(task.cost_per_second) || 0)
        const shotSeconds = Number(task.shot_duration) > 0 ? Number(task.shot_duration) : 5
        if (planned.length === 0) {
          return {
            ok: true,
            dramaId,
            scope,
            queued: 0,
            shots: [],
            estCost: 0,
            costPerSecond: price,
            shotSeconds,
            priced: price > 0,
            note: '当前范围没有需要生成的镜头（已通过的镜头会自动跳过），未请求审批、未产生费用。',
          }
        }
        const estimate = price > 0 ? Math.round(price * shotSeconds * planned.length * 100) / 100 : 0
        const costText = price > 0
          ? `单价 ¥${price}/秒 × ${shotSeconds} 秒 × ${planned.length} 镜 ≈ ¥${estimate}`
          : '未设置单价，费用以厂商账单为准'
        await requireApproval(
          ctx,
          exec,
          'agnes_drama_generate',
          `将批量生成 ${planned.length} 个短剧镜头（范围：${scope}，任务 ${dramaId}），可能产生视频生成费用（${costText}）。`,
        )

        const body: Record<string, unknown> = { scope }
        if (force) body.force = true
        if (forceReason !== undefined) body.force_reason = forceReason
        if (costPerSecond !== undefined) body.cost_per_second = costPerSecond
        const result = await callDrama('POST', `${dramaId}/videos`, body) as Record<string, unknown>
        const queued = Number(result.queued) || 0
        const queuedShots = Array.isArray(result.shots) ? result.shots.filter((n): n is number => typeof n === 'number') : planned
        const actualEstimate = price > 0 ? Math.round(price * shotSeconds * queued * 100) / 100 : 0
        return {
          ok: true,
          dramaId,
          scope,
          queued,
          shots: queuedShots,
          estCost: actualEstimate,
          costPerSecond: price,
          shotSeconds,
          priced: price > 0,
          note: queued > 0
            ? `已提交后台生成 ${queued} 镜，可在面板「短剧」查看进度；实际费用以成片时长与厂商账单为准。`
            : (typeof result.message === 'string' && result.message !== '' ? result.message : '没有需要生成的镜头。'),
        }
      },
    ),

    // ── 5. 逐镜审核 ──────────────────────────────────────────────────────
    wrap(
      'agnes_drama_review',
      '对短剧某一镜做审核：action=approve（通过）或 rework（打回重做）。' +
      'rework 可带 reason（人脸漂移 / 空间错乱 / 动作不对 / 时长不对 / 台词字幕错 / 进程中断 / 其他）。' +
      '不产生费用；返回该镜最新审核状态与合成预检是否就绪。',
      {
        type: 'object',
        properties: {
          drama_id: { type: 'string', description: '短剧任务 id' },
          shot_index: { type: 'number', description: '镜号（正整数）' },
          action: { type: 'string', enum: ['approve', 'rework'], description: '审核动作：通过或打回' },
          reason: { type: 'string', description: '打回原因（仅 rework 时有效）' },
          version_id: { type: 'string', description: '可选：指定通过的版本号（如 v1）' },
        },
        required: ['drama_id', 'shot_index', 'action'],
      },
      REVIEW_OUTPUT_SCHEMA,
      async args => {
        const dramaId = requireDramaId(args)
        const shotIndex = parseShotIndex(args)
        const action = requiredString(args, 'action')
        if (action !== 'approve' && action !== 'rework') {
          throw new ArgsError(`未知审核动作「${action}」（可用：approve / rework）`)
        }
        const reason = optionalString(args, 'reason')
        if (reason !== undefined && action === 'rework' && reason !== '' && !(REWORK_REASONS as readonly string[]).includes(reason)) {
          throw new ArgsError(`reason 不合法：「${reason}」（可用：${REWORK_REASONS.join(' / ')}）`)
        }
        const versionId = optionalString(args, 'version_id')
        const body: Record<string, unknown> = { shot_index: shotIndex, action }
        if (action === 'rework' && reason !== undefined) body.reason = reason
        if (action === 'approve' && versionId !== undefined && versionId !== '') body.version_id = versionId
        const result = await callDrama('POST', `${dramaId}/review`, body) as Record<string, unknown>
        const report = (result.report !== null && typeof result.report === 'object') ? result.report as Record<string, unknown> : undefined
        const messages = Array.isArray(report?.messages)
          ? (report!.messages as unknown[]).filter((m): m is string => typeof m === 'string').slice(0, 3)
          : []
        const out: Record<string, unknown> = {
          ok: true,
          dramaId,
          shot: shotIndex,
          action,
          reviewStatus: String(result.review_status ?? (action === 'approve' ? 'approved' : 'rework')),
          ...(report !== undefined ? { preflightReady: report.ok === true } : {}),
          ...(messages.length > 0 ? { preflightMessages: messages } : {}),
          note: action === 'approve'
            ? '已通过该镜。全部需要进成片的镜头通过后，可用 agnes_drama_compose 合成成片。'
            : '已打回该镜，可修改提示词后用 agnes_drama_generate（scope=rework）重做。',
        }
        return out
      },
    ),

    // ── 6. 合成成片 ──────────────────────────────────────────────────────
    wrap(
      'agnes_drama_compose',
      '把已通过审核的镜头合成为成片（本地 ffmpeg 拼接，不产生厂商 API 费用）。' +
      '默认只拼已通过镜头；subtitles=true 会烧录字幕（需要中文字体）；' +
      'include_unreviewed=true 才会把未审镜头也拼进去（应经用户确认）。返回成片文件名、地址、时长与镜数。',
      {
        type: 'object',
        properties: {
          drama_id: { type: 'string', description: '短剧任务 id' },
          subtitles: { type: 'boolean', description: '是否烧录字幕（默认 false）' },
          include_unreviewed: { type: 'boolean', description: '是否包含未通过审核的镜头（默认 false）' },
          reencode: { type: 'boolean', description: '是否强制重编码（默认 false，参数一致时直接拷贝）' },
        },
        required: ['drama_id'],
      },
      COMPOSE_OUTPUT_SCHEMA,
      async args => {
        const dramaId = requireDramaId(args)
        const subtitles = optionalBoolean(args, 'subtitles') === true
        const includeUnreviewed = optionalBoolean(args, 'include_unreviewed') === true
        const reencode = optionalBoolean(args, 'reencode') === true
        const result = await callDrama('POST', `${dramaId}/merge`, {
          subtitles,
          include_unreviewed: includeUnreviewed,
          reencode,
        }) as Record<string, unknown>
        const warnings: string[] = []
        if (typeof result.voice_warning === 'string' && result.voice_warning !== '') warnings.push(result.voice_warning)
        if (typeof result.fix_warning === 'string' && result.fix_warning !== '') warnings.push(result.fix_warning)
        const subs = result.subtitles !== null && typeof result.subtitles === 'object'
          ? result.subtitles as Record<string, unknown>
          : undefined
        const out: Record<string, unknown> = {
          ok: true,
          dramaId,
          file: String(result.file ?? 'final.mp4'),
          url: String(result.url ?? `/agnes-studio/api/media/${dramaId}/${String(result.file ?? 'final.mp4')}`),
          shots: Number(result.shots) || 0,
          duration: Number(result.duration) || 0,
          mode: String(result.mode ?? ''),
          voiced: Number(result.voiced) || 0,
        }
        if (subs && typeof subs.srt === 'string' && typeof subs.ass === 'string' && typeof subs.vtt === 'string') {
          out.subtitles = { srt: subs.srt, ass: subs.ass, vtt: subs.vtt }
        }
        if (warnings.length > 0) out.warnings = warnings
        out.note = '成片已合成。质检可用后续成片质检（POST /agnes-studio/api/recon/check），只给建议、不改任务状态。'
        return out
      },
    ),
  ]

  const names: string[] = []
  ctx.effect(() => {
    const disposers: Array<() => void> = []
    for (const definition of definitions) {
      try {
        disposers.push(registerTool(definition))
        names.push(definition.name)
      } catch (error) {
        // 单把工具注册失败（重名、schema 不合规）不该连累其余工具
        console.warn(`[dsh-agnes-studio] 短剧工具 ${definition.name} 注册失败：`, error)
      }
    }
    return () => { for (const dispose of disposers) dispose() }
  }, 'dsh-agnes-studio: drama agent tools')

  return { names }
}
