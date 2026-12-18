/**
 * agent 工具三件套（宿主半）—— 让模型不必打开面板也能出图、出视频、查产物。
 *
 * 【为什么不直接 import index.ts】`index.ts` 是插件入口，它反过来 import 本文件
 * （在 apply() 里调用 registerAgentTools）。ESM 循环引用能跑，但只要本文件在
 * **模块顶层**碰一下 index.ts 的导出就会踩 TDZ。更干净的做法是把需要的宿主能力
 * 用 `AgentToolHost` 桥接进来：本文件只依赖 node 内置模块 + ffmpeg/vendors/
 * http-guard 这三个无环依赖，Key 解析与上游调用全部由 index.ts 注入 —— 这也正好
 * 满足「复用宿主已有的 resolveApiKeyForVendor 与上游调用路径，不另起一套」。
 *
 * 【为什么用裸 ToolDefinition 而不是 defineTool】`defineTool` 来自
 * `@deepseek-ai/dsh-tools`，而它**不在** package.json 的 dependencies /
 * peerDependencies 里 —— tsdown 只把 production deps 当外部依赖，import 它会把
 * 整个工具运行时（连带 dsh-llm / dsh-scope / dsh-agent）打进 lib/index.js。
 * `ctx.tools.register()` 明确接受原始 JSON Schema 的 ToolDefinition（MCP 工具就
 * 是这么进来的），所以这里手写 schema，代价是**参数校验要自己做**（见 checkArgs）。
 *
 * 【产物一律落盘】厂商给的 URL 24 小时就过期，聊天里留一个死链毫无价值。
 * 所有图片/视频都写进 dataRoot()/agent/，返回**相对路径**（工具卡与编辑器按
 * 工作区解析它），厂商 URL 只作为中间产物。
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { dataRoot } from './ffmpeg.js'
import { getVendorFromModel } from './vendors.js'
import { checkOutboundUrl, containedPath } from './http-guard.js'
import {
  embedPngMetadata,
  readAssetSidecar,
  resolveRelPath,
  summarizeAssetParams,
  writeAssetSidecar,
  type AssetSidecarInput,
} from './asset-meta.js'

// ═══════════════════════════════════════════════════════════════════════
// 桥接：由 index.ts 注入的宿主能力
// ═══════════════════════════════════════════════════════════════════════

/** 一次上游调用的入参（与 /agnes-studio/api/proxy 的字段一一对应）。 */
export interface AgentCallOptions {
  /** 客户端视角的端点，如 `/v1/images/generations`（会经 buildUpstreamUrl 拼接）。 */
  endpoint: string
  params?: Record<string, unknown>
  method?: 'GET' | 'POST'
  vendor: string
  model?: string
  timeoutMs?: number
  /** 幂等调用（生图）可给重试次数；视频提交必须是 0，避免重复扣额度。 */
  retries?: number
}

/** 本文件需要、且必须来自宿主既有实现的能力。 */
export interface AgentToolHost {
  /**
   * 解析厂商 Key。**必须复用 index.ts 的 resolveApiKeyForVendor**，
   * 否则会出现两套优先级，用户在面板里配好的 Key 工具读不到。
   * 失败时错误信息里已经带了具体变量名（如 DEEPSEEK_API_KEY）。
   */
  resolveKey(vendor: string, modelId?: string): Promise<string>
  /** 走宿主同一条上游路径（端点拼接 / 超时 / 重试 / KEY 池回报）。 */
  call(options: AgentCallOptions): Promise<unknown>
}

/** 工具注册表的最小结构面（不 import dsh-tools，理由见文件头）。 */
interface ToolRegistryLike {
  register?(definition: unknown): () => void
}

/** 注册结果的回执，便于 index.ts 记日志（现在只用来确认注册了几把工具）。 */
export interface AgentToolRegistration {
  names: string[]
}

/**
 * 工具执行上下文的最小结构面。
 *
 * 真实类型是 DSH 的 `ToolRunContext`（extends `ToolExecution`），本文件只挑
 * 用得到的三个字段 —— 理由同文件头：不 import `@deepseek-ai/dsh-tools`，
 * 否则会把整个工具运行时打进 lib/index.js。`callId` / `agent` 在精简桩里可能
 * 没有，所以都是可选。
 */
interface ToolExecLike {
  signal: AbortSignal
  /** 把审批提示挂到已经流出去的那次工具调用上。 */
  callId?: string
  /** 发起调用的 agent：审批靠它路由到会话与 UI，审计事件也记在它身上。 */
  agent?: unknown
}

/**
 * 审批服务（`ctx.approval`）的最小结构面。
 *
 * 语义见 DSH `docs/subsystems/approval.md`：`request()` 返回一个封闭结果
 * `'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`，**只有
 * `allowed-once` 放行**，其余一律 fail closed。
 */
interface ApprovalServiceLike {
  request(req: {
    agent: unknown
    toolName: string
    callId?: string
    reason?: string
    signal?: AbortSignal
  }): Promise<unknown>
}

/**
 * 安全地取一个可选服务（与 index.ts 的 optionalService 同款实现）。
 *
 * Cordis 里直接写 `ctx.approval` 在**未声明 inject** 时会抛
 * 「cannot get property ... without inject」——注意那不是 undefined 而是异常，
 * 所以一律先试 `ctx.get()`，再兜底属性访问，全程 try/catch。
 */
function optionalService(ctx: Context, name: string): unknown {
  const reader = ctx as unknown as { get?: (key: string) => unknown }
  if (typeof reader.get === 'function') {
    try {
      const value = reader.get(name)
      if (value !== undefined) return value
    } catch { /* 某些版本对未声明服务也会抛 */ }
  }
  try {
    return (ctx as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
}

/**
 * 付费视频提交前的官方审批（T2）。
 *
 * 【为什么只有视频】视频提交是**按次计费**且不可撤回的（重复提交还会再烧一次
 * 额度），模型现在是零确认直接扣费；生图便宜、幂等、可重试，本轮不加闸。
 *
 * 【为什么 fail closed】DSH 自己的工具管线也是「非 allowed-once 一律拒绝」，
 * 这里照同一口径：拒绝 / 取消 / 拿不到通道，都抛给模型看的可读中文错误，
 * 说明「任务没提交、没产生费用」以及下一步怎么办。
 *
 * 【为什么没有审批服务就放行】本插件对 `approval` 是**软依赖**：离线冒烟的假
 * ctx、精简 profile、未组合 user-approval 的部署都没有这个服务。缺服务时直接
 * 放行（而不是抛错），面板与工具才不会因为少了它整体不可用 —— 与 `ctx.tools`
 * 的取法完全一致（optionalService）。
 */
async function approvePaidVideo(ctx: Context, exec: ToolExecLike): Promise<void> {
  const approval = optionalService(ctx, 'approval') as ApprovalServiceLike | undefined
  if (approval === undefined || typeof approval.request !== 'function') return

  if (exec.agent === undefined) {
    // 没有 agent 就没有会话可审计、没有 UI 可路由，审批问不出去 —— 保守拒绝。
    throw new Error(
      '无法申请付费视频提交的审批：本次调用没有可路由的会话 agent，任务未提交、未产生费用。' +
      '请在 DSH 会话里发起本工具调用，或改用面板「生视频」页签手动提交。',
    )
  }

  let outcome: unknown
  try {
    outcome = await approval.request({
      agent: exec.agent,
      toolName: 'agnes_generate_video',
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      reason: '将提交付费视频任务，可能产生费用',
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    })
  } catch (error) {
    // request() 在「没有打开的回合 / 审计写不进去」时会 reject —— 一律 fail closed
    throw new Error(
      `付费视频提交审批失败（${reason(error)}），任务未提交、未产生费用。` +
      '请稍后在会话中重试，或改用面板「生视频」页签手动提交。',
    )
  }

  if (outcome === 'allowed-once') return
  if (outcome === 'rejected') {
    throw new Error(
      '用户拒绝了本次付费视频提交，任务未提交、未产生费用。' +
      '需要继续请在审批提示中选择「允许」，或改用面板「生视频」页签手动提交。',
    )
  }
  if (outcome === 'cancelled') {
    throw new Error(
      '付费视频提交的审批被取消，任务未提交、未产生费用。重新发起并在审批提示中选择「允许」即可继续。',
    )
  }
  throw new Error(
    `无法获得付费视频提交的审批（结果：${String(outcome || 'unavailable')}），任务未提交、未产生费用。` +
    '当前环境没有可用的审批通道，请在带审批能力的 DSH 会话中重试，或改用面板「生视频」页签手动提交。',
  )
}

// ═══════════════════════════════════════════════════════════════════════
// 输出契约（output.schema）——必须落在 DSH 支持的 JSON Schema 子集里
// ═══════════════════════════════════════════════════════════════════════

/**
 * 通用错误文案里追加一句「去哪填 Key」。
 *
 * `resolveKeyWithConfig`（model-config-engine.ts，不在本模块写作用域内）的报错
 * 还写着「在 设置 → 模型配置 里填写」；T3 之后官方卡片才是推荐入口，所以这里
 * 统一补一句，用户看到哪条都不会被带偏。
 */
function withKeyHint(message: string): string {
  if (!message.includes('API Key 未配置') && !message.includes('未配置')) return message
  if (message.includes('插件配置')) return message
  return `${message}（推荐入口：DSH 设置 → 插件 → 插件配置 → dsh-agnes-studio）`
}

/** 统一把异常转成带可读中文的原因。 */
function reason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return withKeyHint(raw)
}

// ── 参数校验（裸注册没有 defineTool 帮你做，必须自己来）──────────────────

/** 参数不对时抛出的错误：message 会原样进模型可见的结果，所以必须可读。 */
class ArgsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ArgsError'
  }
}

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

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new ArgsError(`参数 ${key} 必须是字符串数组`)
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ArgsError(`参数 ${key} 里的每一项都必须是非空字符串`)
    }
    out.push(item.trim())
  }
  return out
}

// ── 落盘与路径 ───────────────────────────────────────────────────────────

/** 工具产物根目录：`dataRoot()/agent`（与短剧、口播等同级，方便统一清理）。 */
export function agentDir(): string {
  const dir = join(dataRoot(), 'agent')
  try { mkdirSync(dir, { recursive: true }) } catch { /* 不存在就当没有 */ }
  return dir
}

function agentSubdir(name: string): string {
  const dir = join(agentDir(), name)
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return dir
}

/**
 * 绝对路径 → 相对**当前工作区**的路径。
 *
 * 工具卡与编辑器都按工作区根解析相对路径，所以返回相对路径才能点得开；
 * 同时结果里也带 `absolutePath`，需要绝对路径的调用方不用再猜。
 * 跨盘符（Windows）时 `relative` 会原样返回绝对路径，那也是可用的值。
 */
function workspaceRelative(absolute: string): string {
  try {
    const rel = relative(process.cwd(), absolute)
    return rel === '' ? absolute : rel
  } catch {
    return absolute
  }
}

/** 文件名里的时间戳 + 随机后缀：同一秒多次生成也不会互相覆盖。 */
function stamp(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const head = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${head}-${Math.random().toString(36).slice(2, 6)}`
}

/** 从 URL 或 base64 把一张图写到磁盘，返回落盘信息。 */
async function saveImage(
  data: { url?: string; b64_json?: string },
): Promise<{ absolutePath: string; bytes: number; sourceUrl: string | null }> {
  const dir = agentSubdir('images')
  if (typeof data.b64_json === 'string' && data.b64_json !== '') {
    const buffer = Buffer.from(data.b64_json, 'base64')
    const file = containedPath(dir, `${stamp()}.png`)
    if (file === null) throw new Error('落盘路径不合法')
    writeFileSync(file, buffer)
    return { absolutePath: file, bytes: buffer.length, sourceUrl: null }
  }
  if (typeof data.url !== 'string' || data.url === '') {
    throw new Error('图片生成失败：上游既没有返回 url 也没有返回 b64_json')
  }
  // 厂商回的地址也要过出口校验：虽然是我们自己发出去的请求，但响应体里的 URL
  // 属于不可信输入（厂商被劫持 / 中转站返回内网地址都会打到本机）。
  const checked = checkOutboundUrl(data.url)
  if (!checked.ok) throw new Error(`图片地址不可用：${checked.reason}`)
  return downloadTo(dir, checked.url.toString(), guessImageExt(checked.url.toString()), { label: '图片地址' })
}

/**
 * 出口校验 + 下载 + 落盘，一条链。
 *
 * 生图、视频成片、以及 1.1.9 T1 的「生成历史归档」走的是同一条路 —— 各写各的
 * 下载逻辑，迟早有一处忘了做 `checkOutboundUrl`，那就等于给 SSRF 留了个后门。
 *
 * @param label 出错时的前缀（`图片地址不可用` / `成片地址不可用` / …），
 *              保持 1.1.8 的原文案不变。
 * @param opts.timeoutMs 下载超时；T1 的归档路由给 8s —— 归档是补充动作，
 *                       超时就放弃，绝不能把主流程拖住。
 */
async function downloadTo(
  dir: string,
  url: string,
  ext: string,
  opts: { label?: string; timeoutMs?: number } = {},
): Promise<{ absolutePath: string; bytes: number; sourceUrl: string }> {
  const checked = checkOutboundUrl(url)
  if (!checked.ok) throw new Error(`${opts.label ?? '地址'}不可用：${checked.reason}`)
  const buffer = await download(checked.url.toString(), opts.timeoutMs)
  const file = containedPath(dir, `${stamp()}.${ext}`)
  if (file === null) throw new Error('落盘路径不合法')
  writeFileSync(file, buffer)
  return { absolutePath: file, bytes: buffer.length, sourceUrl: checked.url.toString() }
}

/** 按 Content-Disposition / URL 后缀猜图片扩展名；猜不到就用 png。 */
function guessImageExt(url: string): string {
  const path = url.split('?')[0]?.split('#')[0] ?? ''
  const m = /\.(png|jpe?g|webp|gif|bmp)$/i.exec(path)
  return m === null ? 'png' : m[1]!.toLowerCase()
}

/** 下载一个 http(s) 资源，默认 60s 超时（可按调用方收窄）。失败抛可读错误。 */
async function download(url: string, timeoutMs = 60_000): Promise<Buffer> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(url, { signal: controller.signal })
    if (!resp.ok) throw new Error(`下载失败：HTTP ${resp.status}`)
    return Buffer.from(await resp.arrayBuffer())
  } catch (error) {
    // 被上面的定时器掐断时，fetch 抛的是英文 "This operation was aborted" ——
    // 这句话会原样进 `{ ok:false, error }` 给人看，所以在这里翻成人话。
    if (controller.signal.aborted) {
      throw new Error(`下载超时（${Math.round(timeoutMs / 1000)} 秒上限），已放弃`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

// ── 产物清单（agnes_list_media 读它）──────────────────────────────────────

interface HistoryEntry {
  kind: 'image' | 'video'
  /** 相对 dataRoot 的路径，例如 `agent/images/20261214-101500-ab12.png`。 */
  rel: string
  absolutePath: string
  prompt: string
  model: string
  at: number
  bytes: number
  /** T1 归档路由带来的批次号（B 组批量归组要用），没有就不写。 */
  batchId?: string
  /** 1.4.0 D5：所属 Project（可选；只出现在分类标签里，不影响落盘）。 */
  projectId?: string
}

function historyPath(): string {
  return join(agentDir(), 'history.json')
}

/**
 * 读 history 时按 rel 重算绝对路径（1.4.0 A1：数据根迁出 /tmp 后，条目里
 * 历史记录的 absolutePath 可能指向旧 tmp 目录）。rel 不合法时保留原值。
 */
function readHistory(): HistoryEntry[] {
  try {
    const raw = JSON.parse(readFileSync(historyPath(), 'utf8')) as HistoryEntry[]
    if (!Array.isArray(raw)) return []
    return raw.map(entry => {
      if (entry === null || typeof entry !== 'object') return entry
      const abs = typeof entry.rel === 'string' && entry.rel !== '' ? resolveRelPath(entry.rel) : null
      return abs !== null && abs !== entry.absolutePath ? { ...entry, absolutePath: abs } : entry
    })
  } catch {
    return []
  }
}

function appendHistory(entry: HistoryEntry): void {
  try {
    const list = readHistory()
    list.unshift(entry)
    // 只留最近 500 条：文件会被反复读写，无上限迟早变成负担。
    if (list.length > 500) list.length = 500
    writeFileSync(historyPath(), JSON.stringify(list, null, 2), 'utf8')
  } catch {
    // 记账失败绝不能让「图已经生成好了」变成失败
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 生成结果进对话：把已落盘的图片再存为 DSH 附件（可选增强，全防御式）
// ═══════════════════════════════════════════════════════════════════════

/**
 * `ImageBlock.attachment` 的结构面（对齐 DSH 官方 `ImageAttachmentRef`）。
 *
 * 只留「展示一张图」必需的字段；`attachmentId` 的 branded 类型在运行时就是
 * 字符串，这里不 import `@deepseek-ai/dsh-attachment`（新增依赖 + 把附件包打进
 * bundle，理由同文件头）。
 */
interface ImageAttachmentValue {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

/** 附件服务的最小结构面：只用到 `saveImage`（见 dsh-attachment 的 AttachmentStore）。 */
interface AttachmentServiceLike {
  saveImage?: (input: {
    data: Uint8Array
    mediaType: string
    name?: string
  }) => Promise<{
    attachmentId?: unknown
    mediaType?: unknown
    bytes?: unknown
    width?: unknown
    height?: unknown
    name?: unknown
  } | null | undefined>
}

/** `ctx.llm` 的最小结构面：只用来查当前路由是否声明 image 输入。 */
interface LlmServiceLike {
  resolveModelInfo?: (
    provider: string,
    model: string,
    signal?: AbortSignal,
  ) => Promise<{ inputModalities?: readonly unknown[] } | null | undefined>
}

/** 附件服务接受的图片 MIME（见 dsh-attachment 的 ImageMediaType）。 */
type AttachmentImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/**
 * 按文件头识别图片格式，认不出返回 undefined。
 *
 * 【为什么不能只看扩展名】b64_json 落盘时一律写成 `.png`，但部分厂商实际回的是
 * JPEG/WebP；`saveImage` 会校验声明的 mediaType 与字节是否一致，猜错就整条
 * 附件失败、白丢一次图片卡。文件头只读前 12 字节，代价可以忽略。
 */
function sniffImageMediaType(data: Uint8Array): AttachmentImageMediaType | undefined {
  if (
    data.length >= 8
    && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
  ) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (
    data.length >= 6
    && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38
    && (data[4] === 0x37 || data[4] === 0x39) && data[5] === 0x61
  ) return 'image/gif'
  if (
    data.length >= 12
    && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
    && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) return 'image/webp'
  return undefined
}

/** 文件头认不出时按扩展名兜底；bmp/avif 不在附件服务支持范围内，返回 undefined。 */
function imageMediaTypeFromPath(path: string): AttachmentImageMediaType | undefined {
  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : ''
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  return undefined
}

/**
 * 从调用的 agent 上取当前路由的 provider / model。
 *
 * 与官方 `read_image` / `dsh-tool-document` 同一口径：优先会话最近一次请求头
 * 里的 config，其次 agent.options。全程防御式 —— `requestHeader()` 在精简桩里
 * 可能不存在或抛错，这里任何异常都当作「路由未知」。
 */
function routeFromAgent(agent: unknown): { provider?: string; model?: string } {
  const candidate = agent as {
    session?: { requestHeader?: () => { config?: { provider?: unknown; model?: unknown } } | null | undefined }
    options?: { provider?: unknown; model?: unknown }
  } | null | undefined
  let routed: { provider?: unknown; model?: unknown } | undefined
  try {
    routed = candidate?.session?.requestHeader?.()?.config
  } catch {
    routed = undefined
  }
  const pick = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  return {
    provider: pick(routed?.provider) ?? pick(candidate?.options?.provider),
    model: pick(routed?.model) ?? pick(candidate?.options?.model),
  }
}

/**
 * 把刚落盘的图片存为 DSH 附件，成功返回可放进 image block 的引用。
 *
 * 【为什么所有失败都返回 null】图片卡是增强体验，不是工具成功的前提。缺
 * attachments / llm 服务、当前模型路由不支持 image 输入、附件超限或校验失败、
 * 甚至读文件失败 —— 一律静默回退为纯文本结果（图片本身早已落盘）。
 * 官方工具在同样的检查上直接报错，是因为它们的**唯一产物**就是图片；本工具的
 * 主产物是落盘文件与路径，不能因为「聊天里展示不了」而把生成判定为失败。
 */
async function trySaveImageAttachment(
  ctx: Context,
  exec: ToolExecLike,
  absolutePath: string,
): Promise<ImageAttachmentValue | null> {
  try {
    const attachments = optionalService(ctx, 'attachments') as AttachmentServiceLike | undefined
    if (attachments === undefined || typeof attachments.saveImage !== 'function') return null
    const llm = optionalService(ctx, 'llm') as LlmServiceLike | undefined
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return null

    const route = routeFromAgent(exec.agent)
    if (route.provider === undefined || route.model === undefined) return null
    const info = await llm.resolveModelInfo(route.provider, route.model, exec.signal)
    const modalities = info?.inputModalities
    // 严格口径：只有路由**明确声明** image 输入时才发图片块；能力未知按不支持处理
    // （与 dsh-tool-fs 的 assertImageCapableRoute 一致，避免把图发给看不懂的模型）。
    if (!Array.isArray(modalities) || !modalities.includes('image')) return null

    const data = readFileSync(absolutePath)
    const mediaType = sniffImageMediaType(data) ?? imageMediaTypeFromPath(absolutePath)
    if (mediaType === undefined) return null
    const ref = await attachments.saveImage({ data, mediaType, name: basename(absolutePath) })
    if (ref === null || typeof ref !== 'object') return null
    const attachmentId = typeof ref.attachmentId === 'string' ? ref.attachmentId : ''
    const bytes = Number(ref.bytes)
    const width = Number(ref.width)
    const height = Number(ref.height)
    if (attachmentId === '' || !Number.isFinite(bytes) || !Number.isFinite(width) || !Number.isFinite(height)) return null
    const returnedMediaType = typeof ref.mediaType === 'string' && ref.mediaType !== '' ? ref.mediaType : mediaType
    return {
      attachmentId,
      mediaType: returnedMediaType,
      bytes,
      width,
      height,
      ...(typeof ref.name === 'string' && ref.name !== '' ? { name: ref.name } : {}),
    }
  } catch {
    // 附件是增强，任何失败都不能影响已成功的生成结果
    return null
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 工具 1：生图（同步，几十秒内出结果）
// ═══════════════════════════════════════════════════════════════════════

const IMAGE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: '是否成功' },
    kind: { type: 'string', const: 'image', description: '产物类型' },
    path: { type: 'string', description: '相对当前工作区的路径（工具卡按工作区解析）' },
    absolutePath: { type: 'string', description: '落盘的绝对路径' },
    mediaUrl: { type: 'string', description: '面板内可直接打开的本机地址' },
    model: { type: 'string', description: '实际使用的模型 id' },
    vendor: { type: 'string', description: '模型所属厂商' },
    elapsedMs: { type: 'number', description: '本次生成耗时（毫秒）' },
    bytes: { type: 'number', description: '文件字节数' },
    size: { type: 'string', description: '请求的像素尺寸' },
    seed: { type: 'number', description: '请求的种子（厂商未回显时仍是你发出去的值）' },
    viewHint: { type: 'string', description: '在面板哪个页签能看到它' },
    image: {
      type: 'object',
      description: '已持久化为 DSH 附件的图片引用；仅当宿主有附件服务且当前模型路由声明 image 输入时出现，render 据此追加 image 块',
      properties: {
        attachmentId: { type: 'string' },
        mediaType: { type: 'string' },
        bytes: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        name: { type: 'string' },
      },
      required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
      additionalProperties: false,
    },
  },
  required: ['ok', 'kind', 'path', 'absolutePath', 'model', 'vendor', 'elapsedMs', 'viewHint'],
  additionalProperties: false,
} as const

interface GenerateImageArgs {
  prompt: string
  model?: string
  size?: string
  ratio?: string
  seed?: number
  images?: string[]
  projectId?: string
}

async function generateImage(
  ctx: Context,
  host: AgentToolHost,
  raw: unknown,
  exec: ToolExecLike,
): Promise<Record<string, unknown>> {
  const args = asObject(raw)
  const input: GenerateImageArgs = {
    prompt: requiredString(args, 'prompt'),
    model: optionalString(args, 'model'),
    size: optionalString(args, 'size'),
    ratio: optionalString(args, 'ratio'),
    seed: optionalNumber(args, 'seed'),
    images: optionalStringArray(args, 'images'),
    projectId: optionalString(args, 'projectId'),
  }

  const model = input.model ?? 'agnes-image-2.5-flash'
  const size = input.size ?? '1024x1024'
  const vendor = getVendorFromModel(model)
  const startedAt = Date.now()

  // 参数形状与面板的 studio.ts generateImage 完全一致 —— 两处各写一套的话，
  // 面板能跑通而工具跑不通（或反过来）只是时间问题。
  const params: Record<string, unknown> = {
    model,
    prompt: input.prompt,
    size,
    extra_body: { response_format: 'url' },
  }
  const extra = params.extra_body as Record<string, unknown>
  if (input.ratio !== undefined && input.ratio !== '') extra.ratio = input.ratio
  if (input.images !== undefined && input.images.length > 0) extra.image = input.images
  if (input.seed !== undefined) params.seed = input.seed

  let payload: unknown
  try {
    payload = await host.call({
      endpoint: '/v1/images/generations',
      params,
      method: 'POST',
      vendor,
      model,
      // 生图幂等：上游偶发 5xx 时重试是安全的（面板走的也是这条重试策略）。
      retries: 3,
      timeoutMs: 180_000,
    })
  } catch (error) {
    throw new Error(reason(error))
  }

  const data = (payload as { data?: Array<{ url?: string; b64_json?: string }> } | null)?.data
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(
      `图片生成失败：上游没有返回 data[]（模型 ${model} 可能不支持 /v1/images/generations）。` +
      '换一个图像模型再试，或在面板「生图」页签确认同一模型能正常出图。',
    )
  }

  const saved = await saveImage(data[0] ?? {})
  const elapsedMs = Date.now() - startedAt
  const rel = workspaceRelative(saved.absolutePath)
  const dataRel = relative(dataRoot(), saved.absolutePath).split('\\').join('/')

  writeSidecarForSaved(saved.absolutePath, 'image', {
    prompt: input.prompt,
    model,
    size,
    ...(input.ratio !== undefined && input.ratio !== '' ? { ratio: input.ratio } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    ...(saved.sourceUrl !== null && saved.sourceUrl !== '' ? { sourceUrl: saved.sourceUrl } : {}),
    ...(input.projectId !== undefined && input.projectId !== '' ? { projectId: input.projectId } : {}),
  })

  appendHistory({
    kind: 'image',
    rel: dataRel,
    absolutePath: saved.absolutePath,
    prompt: input.prompt,
    model,
    at: Date.now(),
    bytes: saved.bytes,
    ...(input.projectId !== undefined && input.projectId !== '' ? { projectId: input.projectId } : {}),
  })

  const view: Record<string, unknown> = {
    ok: true,
    kind: 'image',
    path: rel,
    absolutePath: saved.absolutePath,
    mediaUrl: mediaUrlOf(saved.absolutePath),
    model,
    vendor,
    elapsedMs,
    bytes: saved.bytes,
    size,
    viewHint: '打开侧边栏「🎬 泡泡猫的影视工具」→「生图」页签，结果预览与历史条都在那里。',
  }
  if (input.seed !== undefined) view.seed = input.seed
  // 图片已落盘、已记账；再试一次把它存成聊天附件（失败静默回退纯文本）。
  const attachment = await trySaveImageAttachment(ctx, exec, saved.absolutePath)
  if (attachment !== null) view.image = attachment
  return view
}

/**
 * 把落盘文件映射成面板能打开的 HTTP 地址。
 *
 * 本插件只有三条媒体路由（index.ts 的 `/agnes-studio/api/media/*`）：
 *   agent/**      → /agnes-studio/api/media/agent/<相对 agent 目录的路径>
 *   dramas/<id>/  → /agnes-studio/api/media/<id>/<文件名>
 *   anchors/<id>/ → /agnes-studio/api/media/anchor/<id>/<文件名>
 * 其余目录（compose / covers / …）没有对应路由，返回空串 —— 宁可不给地址，
 * 也不能给一个 404 的链接。
 */
function mediaUrlOf(absolutePath: string): string {
  const rel = relative(dataRoot(), absolutePath).split('\\').join('/')
  if (rel === '' || rel.startsWith('..')) return ''
  const parts = rel.split('/').map(encodeURIComponent)
  if (parts[0] === 'agent') return `/agnes-studio/api/media/agent/${parts.slice(1).join('/')}`
  if (parts[0] === 'dramas' && parts.length >= 3) return `/agnes-studio/api/media/${parts.slice(1).join('/')}`
  if (parts[0] === 'anchors' && parts.length >= 3) return `/agnes-studio/api/media/anchor/${parts.slice(1).join('/')}`
  return ''
}

// ═══════════════════════════════════════════════════════════════════════
// T1：生成历史落盘（跨包接口 POST /agnes-studio/api/agent/save 的落盘零件）
// ═══════════════════════════════════════════════════════════════════════

/** 归档入参（与路由请求体一一对应；面板多传的字段一律忽略，不参与落盘）。 */
export interface SaveAgentMediaInput {
  /** 厂商返回的产物地址（24 小时过期，所以要赶紧落盘）。 */
  url: string
  type: 'image' | 'video'
  prompt: string
  model: string
  /** 批次号：本轮只存不展示（B 组批量归组要用）。 */
  batchId?: string
  /** 1.4.0 D5：归属的 Project id（写入 history 与产物侧车）。 */
  projectId?: string
  /** 下载超时；路由侧给 8s —— 归档是补充动作，超时就放弃。 */
  timeoutMs?: number
}

export interface SaveAgentMediaResult {
  /** **相对 dataRoot** 的路径，如 `agent/images/20261215-101500-ab12.png`。 */
  rel: string
  /** 浏览器可直接打开的地址（由 rel 派生，见 mediaUrlOf）。 */
  mediaUrl: string
  absolutePath: string
  bytes: number
}

/**
 * 把一个刚生成好的产物从厂商 URL 落到本地，并记进 history.json。
 *
 * 【为什么复用而不是另写一套】出口校验（`checkOutboundUrl`）、下载、
 * `containedPath` 防穿越、`history.json` 追加 —— 生图与视频轮询已经跑通一遍，
 * 再写一份必然会出现「路由这条忘了做 SSRF 校验」之类的分叉。
 *
 * 【为什么抛错而不是返回 null】调用方是 HTTP 路由，它统一把任何失败转成
 * `{ ok: false, error }`；本函数只负责给出可读原因。
 */
export async function saveAgentMedia(input: SaveAgentMediaInput): Promise<SaveAgentMediaResult> {
  const type: 'image' | 'video' = input.type === 'video' ? 'video' : 'image'
  const dir = agentSubdir(type === 'video' ? 'videos' : 'images')
  const saved = await downloadTo(dir, input.url, type === 'video' ? 'mp4' : guessImageExt(input.url), {
    label: type === 'video' ? '成片地址' : '图片地址',
    timeoutMs: input.timeoutMs,
  })

  const rel = relative(dataRoot(), saved.absolutePath).split('\\').join('/')
  // D1：落盘后写 `.agnes.json` 侧车；图片额外把同一份元数据内嵌进 PNG（iTXt）。
  // 侧车失败绝不影响已经落盘成功的产物。
  writeSidecarForSaved(saved.absolutePath, type, {
    prompt: String(input.prompt ?? ''),
    model: String(input.model ?? ''),
    sourceUrl: input.url,
    ...(input.batchId !== undefined && input.batchId !== '' ? { batchId: input.batchId } : {}),
    ...(input.projectId !== undefined && input.projectId !== '' ? { projectId: input.projectId } : {}),
  })

  // history.json 记账：与生图 / 视频轮询同一条追加路径（上限 500 条）
  appendHistory({
    kind: type,
    rel,
    absolutePath: saved.absolutePath,
    prompt: String(input.prompt ?? ''),
    model: String(input.model ?? ''),
    at: Date.now(),
    bytes: saved.bytes,
    ...(input.batchId !== undefined && input.batchId !== '' ? { batchId: input.batchId } : {}),
    ...(input.projectId !== undefined && input.projectId !== '' ? { projectId: input.projectId } : {}),
  })

  return {
    rel,
    mediaUrl: mediaUrlOf(saved.absolutePath),
    absolutePath: saved.absolutePath,
    bytes: saved.bytes,
  }
}

/**
 * 统一写产物侧车（+ PNG 内嵌）：agent-tools 的生图、视频轮询、归档三条路都走这里。
 * 任何失败都静默忽略 —— 文件已经落盘，元数据是增强信息。
 */
function writeSidecarForSaved(
  file: string,
  kind: 'image' | 'video',
  info: { prompt: string; model: string; sourceUrl?: string; batchId?: string; projectId?: string; size?: string; ratio?: string; seed?: number },
): void {
  try {
    const params: Record<string, unknown> = {}
    if (info.prompt !== '') params.prompt = info.prompt
    if (info.model !== '') params.model = info.model
    if (info.size !== undefined && info.size !== '') params.size = info.size
    if (info.ratio !== undefined && info.ratio !== '') params.ratio = info.ratio
    if (info.seed !== undefined) params.seed = info.seed
    const input: AssetSidecarInput = {
      kind,
      recipe: {
        kind,
        prompt: info.prompt,
        ...(info.model !== '' ? { model: info.model } : {}),
        ...(info.size !== undefined && info.size !== '' ? { size: info.size } : {}),
        ...(info.ratio !== undefined && info.ratio !== '' ? { ratio: info.ratio } : {}),
        ...(info.seed !== undefined ? { seed: info.seed } : {}),
        ...(info.batchId !== undefined ? { batchId: info.batchId } : {}),
      },
      params,
      ...(info.projectId !== undefined && info.projectId !== '' ? { projectId: info.projectId } : {}),
      ...(info.batchId !== undefined ? { batchId: info.batchId } : {}),
      user: {
        tags: [],
        note: '',
        ...(info.sourceUrl !== undefined && info.sourceUrl !== '' ? { sourceUrl: info.sourceUrl } : {}),
      },
    }
    const sidecar = writeAssetSidecar(file, input)
    if (kind === 'image' && file.toLowerCase().endsWith('.png')) {
      embedPngMetadata(file, sidecar)
    }
  } catch {
    // 元数据写入失败不影响产物本身
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 工具 2：提交生视频（异步契约 —— 提交即返回，绝不原地等）
// ═══════════════════════════════════════════════════════════════════════

/** 轮询方式：不同厂商的状态查询端点不一样，提交时就定下来记进 job。 */
type PollKind = 'agnesapi' | 'minimax-v2'

interface VideoJob {
  jobId: string
  kind: 'video'
  vendor: string
  model: string
  prompt: string
  /** 上游给的任务标识（不同厂商字段名不同，两个都留）。 */
  videoId: string
  taskId: string
  poll: PollKind
  createdAt: number
  status: 'submitted' | 'running' | 'completed' | 'failed'
  /** 完成后的落盘路径（绝对）。 */
  outputPath?: string
  error?: string
  /** 上游返回的原始状态串，排错用。 */
  lastStatus?: string
}

const JOBS_FILE = 'jobs.json'
/** job 保留 7 天：够用户回看，也不会让文件无限膨胀。 */
const JOB_TTL_MS = 7 * 24 * 60 * 60 * 1000

function jobsPath(): string {
  return join(agentDir(), JOBS_FILE)
}

function readJobs(): Record<string, VideoJob> {
  try {
    const parsed = JSON.parse(readFileSync(jobsPath(), 'utf8')) as Record<string, VideoJob>
    if (parsed === null || typeof parsed !== 'object') return {}
    const now = Date.now()
    for (const [id, job] of Object.entries(parsed)) {
      if (job === null || typeof job !== 'object' || now - (job.createdAt ?? 0) > JOB_TTL_MS) {
        delete parsed[id]
      }
    }
    return parsed
  } catch {
    return {}
  }
}

function writeJobs(jobs: Record<string, VideoJob>): void {
  try { writeFileSync(jobsPath(), JSON.stringify(jobs, null, 2), 'utf8') } catch { /* ignore */ }
}

function saveJob(job: VideoJob): void {
  const jobs = readJobs()
  jobs[job.jobId] = job
  writeJobs(jobs)
}

function loadJob(jobId: string): VideoJob | undefined {
  return readJobs()[jobId]
}

const VIDEO_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: '提交是否成功' },
    kind: { type: 'string', const: 'video' },
    jobId: { type: 'string', description: '本地任务 id，用 agnes_poll_job 轮询它' },
    videoId: { type: 'string', description: '上游视频 id（部分厂商没有）' },
    taskId: { type: 'string', description: '上游任务 id（部分厂商没有）' },
    model: { type: 'string' },
    vendor: { type: 'string' },
    status: { type: 'string', description: '提交后的初始状态，恒为 submitted' },
    pollWith: { type: 'string', description: '该用哪个工具轮询，固定为 agnes_poll_job' },
    note: { type: 'string', description: '为什么要异步轮询' },
    viewHint: { type: 'string' },
  },
  required: ['ok', 'kind', 'jobId', 'model', 'vendor', 'status', 'pollWith', 'viewHint'],
  additionalProperties: false,
} as const

interface GenerateVideoArgs {
  prompt: string
  model?: string
  size?: string
  aspectRatio?: string
  seconds?: string
  mode?: string
  seed?: number
  images?: string[]
  firstFrame?: string
  lastFrame?: string
}

async function generateVideo(
  ctx: Context,
  host: AgentToolHost,
  raw: unknown,
  exec: ToolExecLike,
): Promise<Record<string, unknown>> {
  const args = asObject(raw)
  const input: GenerateVideoArgs = {
    prompt: requiredString(args, 'prompt'),
    model: optionalString(args, 'model'),
    size: optionalString(args, 'size'),
    aspectRatio: optionalString(args, 'aspectRatio'),
    seconds: optionalString(args, 'seconds'),
    mode: optionalString(args, 'mode'),
    seed: optionalNumber(args, 'seed'),
    images: optionalStringArray(args, 'images'),
    firstFrame: optionalString(args, 'firstFrame'),
    lastFrame: optionalString(args, 'lastFrame'),
  }

  // T2：视频按次计费且不可撤回 —— 参数校验通过之后、**任何上游调用之前**先问一次
  // 审批。放在这里的理由：参数错了不该消耗一次审批提示，而审批没过就绝不能发请求。
  await approvePaidVideo(ctx, exec)

  const model = input.model ?? 'agnes-video-2.5-flash'
  const vendor = getVendorFromModel(model)
  const mode = input.mode === 'keyframe' || input.mode === 'reference' ? input.mode : 'text'

  // 三条分支与面板 studio.ts generateVideo 逐字对应（厂商参数差异太大，
  // 统一成一套参数反而会让其中两家跑不通）。
  let endpoint = '/v1/videos'
  const params: Record<string, unknown> = { model, prompt: input.prompt }
  let poll: PollKind = 'agnesapi'

  if (model.startsWith('agnes-video-2.5')) {
    endpoint = '/v1/videos'
    params.mode = mode
    params.seconds = input.seconds ?? '5'
    params.size = input.size ?? '720P'
    if (input.aspectRatio !== undefined && input.aspectRatio !== '') params.aspect_ratio = input.aspectRatio
    // 首尾帧与参考图按 mode 挑着发（与面板 studio.ts 一致：发了 mode 不匹配的
    // 字段会被上游直接拒）
    if (mode === 'keyframe') {
      if (input.firstFrame !== undefined && input.firstFrame !== '') params.first_frame = input.firstFrame
      if (input.lastFrame !== undefined && input.lastFrame !== '') params.last_frame = input.lastFrame
    }
    if (input.images !== undefined && input.images.length > 0 && mode === 'reference') params.images = input.images
    if (input.seed !== undefined) params.seed = input.seed
    poll = 'agnesapi'
  } else if (model.toLowerCase().includes('minimax') && model.includes('H3')) {
    endpoint = '/v2/video_generation'
    params.duration = Number.parseInt(input.seconds ?? '5', 10) || 5
    params.resolution = input.size ?? '768P'
    params.ratio = input.aspectRatio ?? '16:9'
    if (input.firstFrame !== undefined && input.firstFrame !== '') params.first_frame = input.firstFrame
    if (input.lastFrame !== undefined && input.lastFrame !== '') params.last_frame = input.lastFrame
    poll = 'minimax-v2'
  } else {
    params.width = 1152
    params.height = 768
    params.num_frames = 121
    params.frame_rate = 24
    if (input.images !== undefined && input.images.length > 0) {
      params.image = input.images.length === 1 ? input.images[0] : input.images
    }
    if (input.seed !== undefined) params.seed = input.seed
    poll = 'agnesapi'
  }

  let payload: Record<string, unknown>
  try {
    payload = await host.call({
      endpoint,
      params,
      method: 'POST',
      vendor,
      model,
      // 视频提交**绝不重试**：重复提交会创建第二个任务、烧掉一份额度。
      retries: 0,
      timeoutMs: 120_000,
    }) as Record<string, unknown>
  } catch (error) {
    throw new Error(reason(error))
  }

  const videoId = String(payload.video_id ?? payload.id ?? '')
  const taskId = String(payload.task_id ?? payload.id ?? '')
  if (videoId === '' && taskId === '') {
    throw new Error(
      `视频提交失败：上游没有返回 video_id / task_id（模型 ${model}）。` +
      '先在面板「生视频」页签确认该模型能提交成功。',
    )
  }

  const job: VideoJob = {
    jobId: `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    kind: 'video',
    vendor,
    model,
    prompt: input.prompt,
    videoId,
    taskId,
    poll,
    createdAt: Date.now(),
    status: 'submitted',
  }
  saveJob(job)

  return {
    ok: true,
    kind: 'video',
    jobId: job.jobId,
    videoId,
    taskId,
    model,
    vendor,
    status: 'submitted',
    pollWith: 'agnes_poll_job',
    note: '视频要几十秒到几分钟，已提交并返回 jobId；用 agnes_poll_job 轮询（建议每次调用间隔 5-10 秒）。',
    viewHint: '打开侧边栏「🎬 泡泡猫的影视工具」→「生视频」页签，可看到任务进度与成片。',
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 工具 3：轮询任务
// ═══════════════════════════════════════════════════════════════════════

const POLL_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    jobId: { type: 'string' },
    status: {
      type: 'string',
      enum: ['submitted', 'running', 'completed', 'failed', 'unknown'],
      description: '任务状态；completed 时带 path，failed 时带 error',
    },
    progress: { type: 'number', description: '0-100；上游没给就是 0' },
    path: { type: 'string', description: '完成后的相对路径' },
    absolutePath: { type: 'string' },
    mediaUrl: { type: 'string' },
    error: { type: 'string', description: '失败原因（仅 failed）' },
    model: { type: 'string' },
    vendor: { type: 'string' },
    elapsedMs: { type: 'number', description: '从提交到现在的毫秒数' },
    viewHint: { type: 'string' },
    pollAgainInMs: { type: 'number', description: '建议的下次轮询间隔' },
  },
  required: ['ok', 'jobId', 'status', 'viewHint'],
  additionalProperties: false,
} as const

const COMPLETED_STATES = new Set(['completed', 'succeeded', 'success', 'finished'])
const FAILED_STATES = new Set(['failed', 'error', 'cancelled', 'canceled'])

/** 从各种厂商的状态响应里抠出成片 URL（字段名各家都不同，逐层兜底）。 */
function extractVideoUrl(payload: Record<string, unknown>): string {
  const candidates: unknown[] = [
    payload.url,
    (payload.metadata as Record<string, unknown> | undefined)?.url,
    (payload.data as Record<string, unknown> | undefined)?.url,
    (payload.output as Record<string, unknown> | undefined)?.video_url,
    (payload.output as Record<string, unknown> | undefined)?.url,
    (payload.task_result as Record<string, unknown> | undefined)?.video_urls,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate !== '') return candidate
    if (Array.isArray(candidate) && typeof candidate[0] === 'string') return candidate[0]
    if (Array.isArray(candidate) && candidate[0] !== null && typeof candidate[0] === 'object') {
      const first = candidate[0] as Record<string, unknown>
      if (typeof first.url === 'string') return first.url
    }
  }
  return ''
}

async function pollJob(host: AgentToolHost, raw: unknown): Promise<Record<string, unknown>> {
  const args = asObject(raw)
  const jobId = requiredString(args, 'jobId')
  const job = loadJob(jobId)
  if (job === undefined) {
    throw new ArgsError(
      `找不到任务 ${jobId}：任务只保留 7 天，或本机临时目录被清理过。` +
      '重新提交一次，或用 agnes_list_media 直接看已经落盘的产物。',
    )
  }

  const endpoint = buildPollEndpoint(job)
  let payload: Record<string, unknown>
  try {
    payload = await host.call({
      endpoint,
      method: 'GET',
      vendor: job.vendor,
      model: job.model,
      retries: 1,
      timeoutMs: 30_000,
    }) as Record<string, unknown>
  } catch (error) {
    throw new Error(reason(error))
  }

  const rawStatus = String(payload.status ?? payload.task_status ?? payload.state ?? '').toLowerCase()
  const progress = Number(payload.progress ?? payload.task_progress ?? 0)
  const base = {
    ok: true,
    jobId,
    model: job.model,
    vendor: job.vendor,
    elapsedMs: Date.now() - job.createdAt,
    viewHint: '打开侧边栏「🎬 泡泡猫的影视工具」→「生视频」页签，可看到任务进度与成片。',
  }

  if (FAILED_STATES.has(rawStatus)) {
    const err = payload.error ?? payload.message
    const detail = typeof err === 'string'
      ? err
      : typeof (err as { message?: unknown } | undefined)?.message === 'string'
        ? String((err as { message: string }).message)
        : '视频生成失败（上游未给出原因）'
    job.status = 'failed'
    job.error = detail
    job.lastStatus = rawStatus
    saveJob(job)
    return { ...base, ok: false, status: 'failed', error: withKeyHint(detail) }
  }

  const url = extractVideoUrl(payload)
  const completed = COMPLETED_STATES.has(rawStatus) || url !== ''
  if (completed) {
    if (job.outputPath !== undefined && existsSync(job.outputPath)) {
      return {
        ...base,
        status: 'completed',
        progress: 100,
        path: workspaceRelative(job.outputPath),
        absolutePath: job.outputPath,
        mediaUrl: mediaUrlOf(job.outputPath),
      }
    }
    if (url === '') {
      // 状态说完成了却没有地址：按 running 处理，让调用方再问一次，
      // 而不是直接判失败（上游偶发「先 completed 后补 url」）。
      job.status = 'running'
      job.lastStatus = rawStatus
      saveJob(job)
      return { ...base, status: 'running', progress: Math.max(progress, 1), pollAgainInMs: 5_000 }
    }
    // 与 T1 归档、生图同一条下载链（出口校验 + 落盘 + 防穿越）
    const saved = await downloadTo(agentSubdir('videos'), url, 'mp4', { label: '成片地址' })
    const file = saved.absolutePath

    job.status = 'completed'
    job.outputPath = file
    job.lastStatus = rawStatus
    saveJob(job)
    writeSidecarForSaved(file, 'video', {
      prompt: job.prompt,
      model: job.model,
      sourceUrl: url,
    })
    appendHistory({
      kind: 'video',
      rel: relative(dataRoot(), file).split('\\').join('/'),
      absolutePath: file,
      prompt: job.prompt,
      model: job.model,
      at: Date.now(),
      bytes: saved.bytes,
    })

    return {
      ...base,
      status: 'completed',
      progress: 100,
      path: workspaceRelative(file),
      absolutePath: file,
      mediaUrl: mediaUrlOf(file),
    }
  }

  job.status = rawStatus === '' ? 'submitted' : 'running'
  job.lastStatus = rawStatus
  saveJob(job)
  return {
    ...base,
    status: job.status,
    progress: Number.isFinite(progress) ? Math.min(Math.max(progress, 0), 99) : 0,
    pollAgainInMs: 5_000,
  }
}

/** 按厂商拼状态查询端点（提交时记下来的 poll 种类）。 */
function buildPollEndpoint(job: VideoJob): string {
  if (job.poll === 'minimax-v2') {
    return `/v2/video_generation?task_id=${encodeURIComponent(job.taskId || job.videoId)}`
  }
  return `/agnesapi?video_id=${encodeURIComponent(job.videoId || job.taskId)}&model_name=${encodeURIComponent(job.model)}`
}

// ═══════════════════════════════════════════════════════════════════════
// 工具 4：列出已产出的媒体
// ═══════════════════════════════════════════════════════════════════════

const LIST_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    root: { type: 'string', description: '产物根目录（dataRoot 的绝对路径）' },
    count: { type: 'number', description: '返回条数' },
    truncated: { type: 'boolean', description: '是否因 limit 被截断' },
    items: {
      type: 'array',
      description: '按修改时间倒序的产物',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的路径' },
          absolutePath: { type: 'string' },
          mediaUrl: { type: 'string' },
          kind: { type: 'string', enum: ['image', 'video', 'other'] },
          source: { type: 'string', description: '来自哪个落盘目录，如 agent / dramas / compose' },
          bytes: { type: 'number' },
          mtimeMs: { type: 'number' },
        },
        required: ['path', 'kind', 'source', 'bytes', 'mtimeMs'],
        additionalProperties: false,
      },
    },
    viewHint: { type: 'string' },
  },
  required: ['ok', 'root', 'count', 'items', 'viewHint'],
  additionalProperties: false,
} as const

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'])
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.mkv', '.m4v', '.gif'])

/**
 * 产物落盘目录清单。
 *
 * 「短剧与生成历史的落盘目录」= 本插件所有写盘的子目录：`agent/` 是工具与
 * 生成历史的落盘点，`dramas/`、`anchors/` 等是各创作模块的产出。面板里的
 * 「生成历史」条目本身存在浏览器 localStorage（只存厂商 URL），宿主读不到，
 * 所以这里以**真正落了盘的文件**为准 —— 那才是不会过期的东西。
 */
function mediaRoots(): Array<{ dir: string; source: string; depth: number }> {
  const root = dataRoot()
  return [
    { dir: join(root, 'agent', 'images'), source: 'agent/images', depth: 1 },
    { dir: join(root, 'agent', 'videos'), source: 'agent/videos', depth: 1 },
    { dir: join(root, 'dramas'), source: 'dramas', depth: 2 },
    { dir: join(root, 'anchors'), source: 'anchors', depth: 2 },
    { dir: join(root, 'compose'), source: 'compose', depth: 1 },
    { dir: join(root, 'covers'), source: 'covers', depth: 1 },
    { dir: join(root, 'bgvideo'), source: 'bgvideo', depth: 2 },
    { dir: join(root, 'mv'), source: 'mv', depth: 2 },
    { dir: join(root, 'toolbox'), source: 'toolbox', depth: 2 },
    { dir: join(root, 'videoparse'), source: 'videoparse', depth: 2 },
    { dir: join(root, 'comfyui', 'out'), source: 'comfyui/out', depth: 1 },
    { dir: join(root, 'animate'), source: 'animate', depth: 1 },
  ]
}

interface MediaItem {
  path: string
  absolutePath: string
  mediaUrl: string
  kind: 'image' | 'video' | 'other'
  source: string
  bytes: number
  mtimeMs: number
}

/**
 * 递归收集，带深度与条数上限，避免大目录把一次工具调用拖死。
 *
 * `opts.includeOther`（1.2.0 T1）：产物总览要连 `spec-report.json`、
 * `publish-copy.txt` 这类**非图非视频的交付物**一起列出来，否则「投稿包」
 * 在总览页里只有封面、没有文案。默认 false —— `agnes_list_media` 这条老
 * 路径的行为必须与 1.1.9 逐字一致（硬约束：不传新参数行为不变）。
 */
function collect(
  dir: string,
  source: string,
  depth: number,
  out: MediaItem[],
  budget: { left: number },
  opts: { includeOther?: boolean } = {},
): void {
  if (budget.left <= 0 || depth < 0) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (budget.left <= 0) return
    const full = join(dir, name)
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      collect(full, source, depth - 1, out, budget, opts)
      continue
    }
    if (!stat.isFile()) continue
    // 1.4.0 D1：侧车 `*.agnes.json` 不是产物，列出/索引时一律跳过
    if (name.endsWith('.agnes.json')) continue
    const dot = name.lastIndexOf('.')
    const ext = dot >= 0 ? name.slice(dot).toLowerCase() : ''
    const isImage = IMAGE_EXT.has(ext)
    const isVideo = VIDEO_EXT.has(ext) && !isImage
    const kind: MediaItem['kind'] = isImage ? 'image' : isVideo ? 'video' : 'other'
    if (kind === 'other' && opts.includeOther !== true) continue
    const rel = relative(dataRoot(), full)
    out.push({
      path: workspaceRelative(full),
      absolutePath: full,
      mediaUrl: mediaUrlOf(full),
      kind,
      source,
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
    })
    budget.left -= 1
  }
}

async function listMedia(_host: AgentToolHost, raw: unknown): Promise<Record<string, unknown>> {
  const args = asObject(raw)
  const kind = optionalString(args, 'kind') ?? 'all'
  if (kind !== 'all' && kind !== 'image' && kind !== 'video') {
    throw new ArgsError('参数 kind 只能是 all / image / video')
  }
  const limitRaw = optionalNumber(args, 'limit') ?? 50
  const limit = Math.min(Math.max(Math.trunc(limitRaw), 1), 200)

  const items: MediaItem[] = []
  // 预算给 4 倍 limit：目录里可能混着不关心的文件，先多收一点再截断。
  const budget = { left: limit * 4 }
  for (const root of mediaRoots()) {
    if (budget.left <= 0) break
    if (!existsSync(root.dir)) continue
    collect(root.dir, root.source, root.depth, items, budget)
  }

  items.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const filtered = kind === 'all' ? items : items.filter(item => item.kind === kind)
  const page = filtered.slice(0, limit)

  return {
    ok: true,
    root: dataRoot(),
    count: page.length,
    truncated: filtered.length > page.length,
    items: page,
    viewHint:
      '产物按落盘目录归档：agent/* 是本工具与生成历史的产出，dramas/* 是短剧项目素材。' +
      '在面板「🎬 泡泡猫的影视工具」→「短剧」或「设置」页签里也能浏览同一批文件。',
  }
}

// ═══════════════════════════════════════════════════════════════════════
// T1：产物总览索引（跨包契约 GET /agnes-studio/api/media/index）
// ═══════════════════════════════════════════════════════════════════════

/**
 * 索引条目 —— **字段名是跨包契约，前端已按此实现，改名即破坏另一包**。
 *
 * `url` 一律由 `mediaUrlOf()` 派生：1.1.9 的教训是 `rel` 带着 `agent/` 前缀，
 * 客户端自己拼地址必然 404。没有对应媒体路由的目录（compose / covers / …）
 * 这里是**空串** —— 宁可不给地址，也不给一个 404 的链接（前端按空串显示
 * 「无法直接打开」）。
 */
export interface MediaIndexItem {
  /** 相对 dataRoot 的路径，`/` 分隔，如 `agent/images/x.png`。 */
  rel: string
  /** 浏览器可直接打开的地址；没有路由时为空串。 */
  url: string
  kind: 'image' | 'video' | 'other'
  /** `mediaRoots()` 的来源名（agent/images、dramas、anchors…）。 */
  source: string
  bytes: number
  /** 最后修改时间（epoch 毫秒），来自 `collect()` 的 mtimeMs。 */
  mtime: number
  /** 1.4.0 D7：侧车里的用户标签（没有侧车时为空数组）。 */
  tags: string[]
  /** 1.4.0 D7：侧车里的备注（没有时为空串）。 */
  note: string
  /** 1.4.0 D1/D5：侧车里的来源 URL 与 projectId（有才出现）。 */
  sourceUrl?: string
  projectId?: string
  /** 1.4.0 D1：配方参数摘要（prompt 截断 200 字 + model/size/ratio/mode/seconds/seed）。 */
  params?: Record<string, unknown>
}

export interface MediaIndexOptions {
  /** 来源名精确过滤（`?source=`）。 */
  source?: string
  /** 关键词，按**文件名**（basename）大小写不敏感包含匹配（`?q=`）。 */
  q?: string
  /** 返回条数上限；缺省 500，封顶 1000。 */
  limit?: number
  /** 1.4.0 D5/D7：按侧车 projectId 精确过滤（`?projectId=`）。 */
  projectId?: string
  /** 1.4.0 D7：按侧车用户标签过滤（`?tag=`，大小写不敏感精确匹配）。 */
  tag?: string
}

/** 索引默认上限：同步扫描是阻塞 IO，500 条足够一页总览，别把宿主卡住。 */
const MEDIA_INDEX_DEFAULT_LIMIT = 500
/** 索引硬上限：`?limit=` 再大也只扫这么多，防止一条请求拖死事件循环。 */
const MEDIA_INDEX_MAX_LIMIT = 1000
/**
 * 单次索引扫描的文件预算（statSync 次数）。
 *
 * 固定值而不是 limit 的倍数：排序在收集之后，预算若跟着 limit 走，
 * 「先扫到谁」就会决定结果。4000 次 statSync 是毫秒级同步 IO，
 * 既不让宿主卡住，也与 limit 解耦（见 listMediaIndex 的注释）。
 */
const MEDIA_INDEX_SCAN_BUDGET = 4000

/**
 * 产物总览索引：复用 `mediaRoots()` + `collect()`（即 `agnes_list_media`
 * 的同一套扫描），**不另写一份目录遍历**。
 *
 * 两条实测出来的设计约束：
 *  1. `?source=` 时**只扫那一个根目录**。早先按「全扫再过滤」写，limit 一小
 *     预算就被排在前面的 agent/images 耗光，`source=dramas` 会返回空列表 ——
 *     过滤条件反而因为扫描顺序失效。
 *  2. 扫描预算固定给 4000（而不是 limit×4）：排序发生在收集**之后**，预算按
 *     limit 算会让「先扫到谁算谁」决定结果，与 limit 大小耦合。4000 次 statSync
 *     是毫秒级，既兜住同步 IO 卡宿主，又与 limit 解耦。
 *
 * 这里**不抛错**：抛错是路由侧的事，路由会把任何失败转成 `{ ok:true, items:[] }`。
 */
export function listMediaIndex(opts: MediaIndexOptions = {}): MediaIndexItem[] {
  const rawLimit = Number(opts.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(Math.trunc(rawLimit), MEDIA_INDEX_MAX_LIMIT)
    : MEDIA_INDEX_DEFAULT_LIMIT

  const source = typeof opts.source === 'string' ? opts.source.trim() : ''
  const items: MediaItem[] = []
  const budget = { left: MEDIA_INDEX_SCAN_BUDGET }
  for (const root of mediaRoots()) {
    if (budget.left <= 0) break
    if (source !== '' && root.source !== source) continue
    if (!existsSync(root.dir)) continue
    // 产物总览要连交付物（json / txt）一起列，见 collect 的 includeOther 注释
    collect(root.dir, root.source, root.depth, items, budget, { includeOther: true })
  }

  const q = typeof opts.q === 'string' ? opts.q.trim().toLowerCase() : ''
  let out = items
  if (source !== '') out = out.filter(item => item.source === source)
  if (q !== '') {
    // 按文件名匹配而不是整条 rel：关键词是给「找某张图/某个成片」用的，
    // 目录维度的筛选已经有 ?source= 了，两件事各走各的参数。
    out = out.filter(item => {
      const name = item.absolutePath.split(/[\\/]/).pop() ?? ''
      return name.toLowerCase().includes(q)
    })
  }

  out.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const projectFilter = typeof opts.projectId === 'string' ? opts.projectId.trim() : ''
  const tagFilter = typeof opts.tag === 'string' ? opts.tag.trim().toLowerCase() : ''

  // history 里可能记了 projectId 但侧车写失败：作为兜底来源，按需惰性读取
  let historyProjects: Map<string, string> | null = null
  const historyProjectOf = (rel: string): string | undefined => {
    if (historyProjects === null) {
      historyProjects = new Map()
      for (const entry of readHistory()) {
        if (
          typeof entry.rel === 'string' && entry.rel !== ''
          && typeof entry.projectId === 'string' && entry.projectId !== ''
          && !historyProjects.has(entry.rel)
        ) {
          historyProjects.set(entry.rel, entry.projectId)
        }
      }
    }
    return historyProjects.get(rel)
  }

  // 1.4.0 D5：短剧任务没有侧车，projectId 记在 task.json 里；按需惰性读取一次
  let dramaProjects: Map<string, string> | null = null
  const dramaProjectOf = (rel: string): string | undefined => {
    if (!rel.startsWith('dramas/')) return undefined
    const id = rel.split('/')[1]
    if (!id) return undefined
    if (dramaProjects === null) {
      dramaProjects = new Map()
      try {
        const root = join(dataRoot(), 'dramas')
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          try {
            const raw = JSON.parse(readFileSync(join(root, entry.name, 'task.json'), 'utf8')) as { project_id?: unknown }
            if (typeof raw.project_id === 'string' && raw.project_id !== '') dramaProjects.set(entry.name, raw.project_id)
          } catch { /* 单个任务坏了不影响索引 */ }
        }
      } catch { /* 没有 dramas 目录 */ }
    }
    return dramaProjects.get(id)
  }

  const decorate = (item: MediaItem): MediaIndexItem => {
    const rel = relative(dataRoot(), item.absolutePath).split('\\').join('/')
    const sidecar = readAssetSidecar(item.absolutePath)
    const projectId = sidecar?.projectId !== undefined && sidecar.projectId !== ''
      ? sidecar.projectId
      : (historyProjectOf(rel) ?? dramaProjectOf(rel))
    const params = sidecar !== undefined && sidecar !== null ? summarizeAssetParams(sidecar) : undefined
    return {
      rel,
      url: item.mediaUrl,
      kind: item.kind,
      source: item.source,
      bytes: item.bytes,
      mtime: Math.round(item.mtimeMs),
      tags: sidecar?.user.tags ?? [],
      note: sidecar?.user.note ?? '',
      ...(sidecar?.user.sourceUrl !== undefined ? { sourceUrl: sidecar.user.sourceUrl } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(params !== undefined ? { params } : {}),
    }
  }

  // 没有 projectId/tag 过滤：只给最终这一页合并侧车（最多 limit 次读取）
  if (projectFilter === '' && tagFilter === '') {
    return out.slice(0, limit).map(decorate)
  }

  // 有侧车过滤：边扫边读，凑够 limit 条就停；读取次数同样受扫描预算约束
  const matched: MediaIndexItem[] = []
  let scanned = 0
  for (const item of out) {
    if (matched.length >= limit || scanned >= MEDIA_INDEX_SCAN_BUDGET) break
    scanned += 1
    const decorated = decorate(item)
    if (projectFilter !== '' && decorated.projectId !== projectFilter) continue
    if (tagFilter !== '' && !decorated.tags.some(tag => tag.toLowerCase() === tagFilter)) continue
    matched.push(decorated)
  }
  return matched
}

// ═══════════════════════════════════════════════════════════════════════
// 注册
// ═══════════════════════════════════════════════════════════════════════

/**
 * render 可返回的 ContentBlock：目前只用到 text 与 image 两种。
 * image block 的 attachment 形状对齐 DSH 官方 `ImageBlock`。
 */
type RenderBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; attachment: ImageAttachmentValue }

/** 一条裸 ToolDefinition（DSH 接受原始 JSON Schema 注册，见文件头说明）。 */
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

/** 把规范值渲染成模型可见的一段中文摘要。 */
function renderText(value: unknown): RenderBlock[] {
  if (value === null || typeof value !== 'object') {
    return [{ type: 'text', text: String(value) }]
  }
  const record = value as Record<string, unknown>
  const lines: string[] = []
  const push = (label: string, v: unknown): void => {
    if (v !== undefined && v !== null && v !== '') lines.push(`${label}${String(v)}`)
  }
  push('状态：', record.status)
  push('模型：', record.model)
  push('厂商：', record.vendor)
  push('路径：', record.path)
  push('耗时：', record.elapsedMs !== undefined ? `${record.elapsedMs}ms` : undefined)
  push('大小：', record.bytes !== undefined ? `${record.bytes} bytes` : undefined)
  push('进度：', record.progress !== undefined ? `${record.progress}%` : undefined)
  push('错误：', record.error)
  push('提示：', record.note)
  push('查看：', record.viewHint)
  if (Array.isArray(record.items)) {
    lines.push(`共 ${record.count ?? record.items.length} 条（root=${String(record.root ?? '')}）：`)
    for (const item of record.items as Array<Record<string, unknown>>) {
      lines.push(`  - [${String(item.kind)}] ${String(item.path)} (${String(item.bytes)} bytes, ${String(item.source)})`)
    }
  }
  if (lines.length === 0) lines.push(JSON.stringify(value))
  // 兜底再给一次结构化原文：模型需要字段级细节时不能只拿到摘要。
  if (record.path !== undefined || record.jobId !== undefined) {
    lines.push('', JSON.stringify(value))
  }
  const blocks: RenderBlock[] = [{ type: 'text', text: lines.join('\n') }]
  // 生图结果带了已持久化的附件引用时，文本摘要之外再附一个官方 image 块，
  // 让图片直接出现在对话里（渲染层不在这里做任何服务调用，纯数据投影）。
  const rawImage = record.image
  if (rawImage !== null && typeof rawImage === 'object' && !Array.isArray(rawImage)) {
    const image = rawImage as Record<string, unknown>
    const attachmentId = typeof image.attachmentId === 'string' ? image.attachmentId : ''
    const mediaType = typeof image.mediaType === 'string' ? image.mediaType : ''
    const bytes = Number(image.bytes)
    const width = Number(image.width)
    const height = Number(image.height)
    if (
      attachmentId !== '' && mediaType !== ''
      && Number.isFinite(bytes) && Number.isFinite(width) && Number.isFinite(height)
    ) {
      blocks.push({
        type: 'image',
        attachment: {
          attachmentId,
          mediaType,
          bytes,
          width,
          height,
          ...(typeof image.name === 'string' && image.name !== '' ? { name: image.name } : {}),
        },
      })
    }
  }
  return blocks
}

/**
 * 注册三把工具 + 轮询工具。
 *
 * @param ctx - 插件上下文，仅用于把注册挂进 effect（插件卸载即注销）。
 * @param tools - `ctx.tools`；服务不存在时（离线冒烟、精简 profile）直接跳过，
 *                **绝不抛错** —— 面板功能不能因为少了工具服务而整体不可用。
 * @param host - 由 index.ts 注入的宿主能力（Key 解析 + 上游调用）。
 * @returns 注册成功的工具名；未注册时返回空数组。
 */
export function registerAgentTools(
  ctx: Context,
  tools: ToolRegistryLike | undefined,
  host: AgentToolHost,
): AgentToolRegistration {
  const empty: AgentToolRegistration = { names: [] }
  if (tools === undefined || typeof tools.register !== 'function') return empty
  // 先取绑定后的方法：注册表的 register 是类方法，丢掉 this 会挂；
  // 顺便也让下面 effect 闭包里的调用拿到稳定的窄化类型。
  const registerTool: (definition: unknown) => () => void = tools.register.bind(tools)

  const wrap = (
    name: string,
    description: string,
    parameters: Record<string, unknown>,
    schema: Record<string, unknown>,
    run: (args: unknown, exec: ToolExecLike) => Promise<Record<string, unknown>>,
  ): RawToolDefinition => ({
    name,
    description,
    parameters,
    output: {
      schema,
      render: (_args, value) => renderText(value),
    },
    async execute(args, exec) {
      // DSH 约定：工具主体必须响应取消信号。轮询/下载都会周期性看一眼。
      if (exec.signal.aborted) {
        throw new Error('调用已被取消')
      }
      try {
        // exec 原样透传：T2 的审批要用它的 callId / agent / signal
        return await run(args, exec)
      } catch (error) {
        // 抛出即 isError；message 已经是给模型看的可读中文。
        if (error instanceof ArgsError || error instanceof Error) throw error
        throw new Error(String(error))
      }
    },
  })

  const definitions: RawToolDefinition[] = [
    wrap(
      'agnes_generate_image',
      '用「泡泡猫的影视工具」的文生图 / 图生图能力生成一张图片，落盘后返回相对路径、耗时与所用模型。' +
      '入参 prompt 必填；model 默认 agnes-image-2.5-flash；size 如 1024x1024；ratio 如 1:1；' +
      'seed 为可选整数种子；images 为可选的参考图数组（URL 或 data URL，用于图生图）；' +
      'projectId 为可选的项目 id（写入生成历史与产物侧车）。' +
      '缺厂商 Key 时错误里会写明具体变量名（如 AGNES_API_KEY）。厂商 URL 24 小时过期，本工具一律落盘返回。',
      {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述，必填' },
          model: { type: 'string', description: '图像模型 id，默认 agnes-image-2.5-flash' },
          size: { type: 'string', description: '像素尺寸，如 1024x1024' },
          ratio: { type: 'string', description: '宽高比，如 1:1、16:9' },
          seed: { type: 'number', description: '随机种子（整数）' },
          images: { type: 'array', items: { type: 'string' }, description: '参考图 URL 或 data URL' },
          projectId: { type: 'string', description: '可选：归属的 Project id（写入历史与产物侧车）' },
        },
        required: ['prompt'],
      },
      IMAGE_OUTPUT_SCHEMA,
      (args, exec) => generateImage(ctx, host, args, exec),
    ),
    wrap(
      'agnes_generate_video',
      '提交一个文生视频 / 图生视频任务（异步）。视频要几十秒到几分钟，所以本工具**只负责提交**，' +
      '立即返回 jobId；之后用 agnes_poll_job 轮询，建议每次间隔 5-10 秒。' +
      '入参 prompt 必填；model 默认 agnes-video-2.5-flash；size 分辨率档（如 720P）；aspectRatio 如 16:9；' +
      'seconds 时长；mode 可为 text/keyframe/reference；images 为参考图。' +
      '提交不重试（重复提交会创建第二个任务并重复扣额度）。' +
      '提交前会请求一次用户审批（可能产生费用）：被拒绝或当前环境没有审批通道时本工具直接报错，任务不会提交、不会扣费。',
      {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '视频描述，必填' },
          model: { type: 'string', description: '视频模型 id，默认 agnes-video-2.5-flash' },
          size: { type: 'string', description: '分辨率档，如 720P / 1080P' },
          aspectRatio: { type: 'string', description: '宽高比，如 16:9' },
          seconds: { type: 'string', description: '时长秒数，如 5' },
          mode: { type: 'string', enum: ['text', 'keyframe', 'reference'], description: '生成模式' },
          seed: { type: 'number', description: '随机种子（整数）' },
          images: { type: 'array', items: { type: 'string' }, description: '参考图 URL 或 data URL' },
          firstFrame: { type: 'string', description: '首帧图 URL 或 data URL（mode=keyframe）' },
          lastFrame: { type: 'string', description: '尾帧图 URL 或 data URL（mode=keyframe）' },
        },
        required: ['prompt'],
      },
      VIDEO_OUTPUT_SCHEMA,
      (args, exec) => generateVideo(ctx, host, args, exec),
    ),
    wrap(
      'agnes_poll_job',
      '轮询 agnes_generate_video 提交的任务状态。拿到 completed 时返回落盘后的相对路径、绝对路径与耗时；' +
      'failed 时返回可读的失败原因。任务保留 7 天。若仍是 running，请间隔 5-10 秒后再次调用，不要连续高频轮询。',
      {
        type: 'object',
        properties: {
          jobId: { type: 'string', description: 'agnes_generate_video 返回的 jobId' },
        },
        required: ['jobId'],
      },
      POLL_OUTPUT_SCHEMA,
      args => pollJob(host, args),
    ),
    wrap(
      'agnes_list_media',
      '列出「泡泡猫的影视工具」已经落盘的图片与视频（短剧素材、口播、合成片段、本工具产出与生成历史）。' +
      '返回相对路径、绝对路径、大小与修改时间，按最新在前排序。' +
      'kind 可为 all/image/video，默认 all；limit 默认 50，最大 200。厂商 URL 会过期，本工具只报落盘文件。',
      {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['all', 'image', 'video'], description: '只列某一类' },
          limit: { type: 'number', description: '最多返回多少条（1-200，默认 50）' },
        },
      },
      LIST_OUTPUT_SCHEMA,
      args => listMedia(host, args),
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
        // 单把工具注册失败（重名、schema 不合规）不该连累其余工具，
        // 更不能让整个插件 apply 抛错导致面板不可用。
        console.warn(`[dsh-agnes-studio] 工具 ${definition.name} 注册失败：`, error)
      }
    }
    return () => { for (const dispose of disposers) dispose() }
  }, 'dsh-agnes-studio: agent tools')

  return { names }
}
