/**
 * Multi-vendor AI Studio client-side wrapper.
 *
 * All API calls go through the Host proxy endpoint (POST /agnes-studio/api/proxy)
 * to keep API keys server-side. The browser never sees any key.
 *
 * Supported vendors: Agnes, MiniMax, DeepSeek, Qwen, Doubao (Seedream/Seaweed).
 */

// 厂商端点表与「模型 id → 厂商」推导（纯函数，无 node 依赖，可安全进浏览器包）。
// 种子范围按厂商区分，所以这里要复用同一套推导，避免两处各写一遍前缀规则。
import { getVendorFromModel } from '../vendors.ts'
import { t } from './i18n.ts'

// ─── Model Options ──────────────────────────────────────────────────────────

/** Text model options grouped by vendor. */
export const TEXT_MODEL_OPTIONS: Record<string, string> = {
  'agnes-3.0-flash': 'Agnes 3.0 Flash (推荐)',
  'agnes-2.5-flash': 'Agnes 2.5 Flash',
  'MiniMax-M3': 'MiniMax M3',
  'deepseek-v4-flash': 'DeepSeek V4 Flash',
  'deepseek-chat': 'DeepSeek Chat',
  'deepseek-reasoner': 'DeepSeek Reasoner',
  'qwen-turbo': 'Qwen Turbo',
  'qwen-plus': 'Qwen Plus',
}

/** Image model options grouped by vendor. */
export const IMAGE_MODEL_OPTIONS: Record<string, string> = {
  'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash (推荐)',
  'agnes-image-2.1-flash': 'Agnes Image 2.1 Flash',
  'agnes-image-2.0-flash': 'Agnes Image 2.0 Flash',
  'doubao-seedream-3-0': '豆包 Seedream 3.0',
  'minimax-image-01': 'MiniMax Image 01',
  'qwen-image-plus': 'Qwen Image Plus',
}

/** Video model options grouped by vendor. */
export const VIDEO_MODEL_OPTIONS: Record<string, string> = {
  'agnes-video-2.5-flash': 'Agnes Video 2.5 Flash (推荐)',
  'agnes-video-2.5': 'Agnes Video 2.5',
  'MiniMax-H3': 'MiniMax H3',
  'agnes-video-v2.0': 'Agnes Video 2.0',
  'minimax-video-01': 'MiniMax Video 01',
  'doubao-seaweed-t2v': '豆包 Seaweed T2V',
  'doubao-seedance-2.5': '豆包 Seedance 2.5（原生音频）',
}

// ─── Size Whitelist ─────────────────────────────────────────────────────────

const IMAGE_MODEL_SIZE_SUPPORTED: Record<string, string[]> = {
  'agnes-image': ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
  'doubao-seedream': ['1024x1024', '864x1152', '1152x864', '1280x720', '720x1280'],
  'minimax-image': ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
  'qwen-image': ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
}
const DEFAULT_IMAGE_SIZES = ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280']

/**
 * 从模型 id 推断厂商。模型名本身带厂商前缀（`doubao-seedream-3-0`、`MiniMax-H3`、
 * `qwen-image-plus`…），但界面上只显示中文名，用户看不出它是哪家的、Key 该配哪家。
 * @param modelId - 模型 id。
 * @returns 厂商显示名。
 */
export function vendorOf(modelId: string): string {
  const m = String(modelId || '').toLowerCase()
  if (m.startsWith('agnes')) return 'Agnes'
  if (m.startsWith('doubao')) return '豆包'
  if (m.startsWith('minimax')) return 'MiniMax'
  if (m.startsWith('qwen')) return 'Qwen'
  if (m.startsWith('deepseek')) return 'DeepSeek'
  if (m.startsWith('ollama')) return 'Ollama'
  return '其他'
}

/** Return the supported sizes for a given image model. */
export function getImageSizeOptions(model: string): string[] {
  if (!model) return DEFAULT_IMAGE_SIZES
  const m = model.toLowerCase()
  // 1.9.0 · 本地 SD1.5 + LCM 预设：核显上 512 级最稳，把它排在前面并作为默认
  if (m === 'comfyui:local-sd15-lcm') {
    const small = ['512x512', '512x768', '768x512']
    return [...small, ...DEFAULT_IMAGE_SIZES.filter(s => !small.includes(s))]
  }
  for (const [prefix, sizes] of Object.entries(IMAGE_MODEL_SIZE_SUPPORTED)) {
    if (m.startsWith(prefix)) return [...sizes, ...DEFAULT_IMAGE_SIZES.filter(s => !sizes.includes(s))]
  }
  return DEFAULT_IMAGE_SIZES
}

// ─── Request Types ──────────────────────────────────────────────────────────

/** Image generation request — supports multiple vendors. */
export interface ImageGenRequest {
  prompt: string
  model?: string       // model name, defaults to agnes-image-2.5-flash
  size?: string        // pixel size e.g. 1024x1024 (not 1K/2K)
  ratio?: string       // aspect ratio e.g. 1:1, 16:9
  images?: string[]    // reference images for img2img
  negative_prompt?: string
  seed?: number
  /**
   * 取消用的中断信号（1.1.8 生成队列）。
   *
   * 图片是一次同步出结果的请求，用户点「取消」时真正能做的只有**断掉到宿主
   * 代理的这次 fetch**；视频不同 —— 任务提交后在平台侧跑，撤销不了，只能停止
   * 等待（见 panel 的诚实话术）。两者语义不同，别互相套用。
   */
  signal?: AbortSignal
}

/** Video generation request — supports multiple vendors and modes. */
export interface VideoGenRequest {
  prompt: string
  model?: string       // model name, defaults to agnes-video-2.5-flash
  mode?: 'text' | 'keyframe' | 'reference'
  seconds?: string     // duration, e.g. "5"
  size?: string        // resolution: 720P, 1080P, etc.
  aspectRatio?: string // aspect ratio
  firstFrame?: string  // first frame image URL/base64
  lastFrame?: string   // last frame image URL/base64
  images?: string[]    // reference images
  negative_prompt?: string
  seed?: number
  /** 1.4.0 E1：请求模型生成原生音频（仅支持的模型生效）。 */
  audio?: boolean
  width?: number       // pixel width (generic fallback)
  height?: number      // pixel height (generic fallback)
  num_frames?: number  // frame count (generic fallback)
  frame_rate?: number  // fps (generic fallback)
}

// ─── Storyboard Types ───────────────────────────────────────────────────────

/** Scene in a storyboard. */
export interface StoryScene {
  name: string
  prompt: string
  motion?: string
  duration?: number
  imageUrl?: string
  videoUrl?: string
  status: 'pending' | 'generating-image' | 'generating-video' | 'done' | 'error'
  error?: string
}

/** Studio project. */
export interface StudioProject {
  id: string
  name: string
  scenes: StoryScene[]
  createdAt: number
  updatedAt: number
}

// ─── Custom Model Types ─────────────────────────────────────────────────────

/** A user-defined custom model entry. */
export interface CustomModel {
  id: string
  name: string
  type: 'text' | 'image' | 'video'
  base_url: string
  api_key?: string
}

/** Read custom models from localStorage. */
export function getCustomModels(): CustomModel[] {
  try {
    const raw = localStorage.getItem('agnes-studio-custom-models')
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

/** Persist custom models to localStorage. */
export function saveCustomModels(models: CustomModel[]): void {
  localStorage.setItem('agnes-studio-custom-models', JSON.stringify(models))
}

/** Add a custom model. Returns false if the id already exists. */
export function addCustomModel(model: CustomModel): boolean {
  const models = getCustomModels()
  if (models.some(m => m.id === model.id)) return false
  models.push(model)
  saveCustomModels(models)
  return true
}

/** Remove a custom model by id. */
export function removeCustomModel(modelId: string): void {
  const models = getCustomModels().filter(m => m.id !== modelId)
  saveCustomModels(models)
}

// ─── API Functions ──────────────────────────────────────────────────────────

/** Generate image through Host proxy — supports multiple vendors. */
export async function generateImage(req: ImageGenRequest, signal?: AbortSignal): Promise<{ url: string }> {
  const model = req.model || 'agnes-image-2.5-flash'

  // 1.8.0 · 本地 ComfyUI：模型 id 形如 `comfyui:<checkpoint>`，走宿主 /api/comfy/generate
  // （不经过 /api/proxy，也不涉及任何厂商 Key；参考图第一张作为图生图底图）。
  if (model.startsWith('comfyui:')) {
    const resp = await fetch('/agnes-studio/api/comfy/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      signal: signal ?? req.signal,
      body: JSON.stringify({
        model: model.slice('comfyui:'.length),
        prompt: req.prompt,
        size: req.size || '1024x1024',
        ratio: req.ratio,
        images: req.images !== undefined && req.images.length > 0 ? req.images : undefined,
        seed: req.seed,
        negative: req.negative_prompt,
      }),
    })
    const data = await resp.json().catch(() => null) as { ok?: boolean; url?: string; error?: string; detail?: string } | null
    const url = data !== null && typeof data.url === 'string' ? data.url : ''
    if (!resp.ok || data === null || data.ok !== true || url === '') {
      const message = data !== null && typeof data.error === 'string' && data.error !== ''
        ? data.error
        : t('本地 ComfyUI 生成失败（HTTP {0}）', [resp.status])
      throw new Error(message)
    }
    return { url }
  }

  const params: Record<string, unknown> = {
    model,
    prompt: req.prompt,
    size: req.size || '1024x1024',
    extra_body: {
      response_format: 'url',
    },
  }

  if (req.ratio) {
    ;(params.extra_body as Record<string, unknown>).ratio = req.ratio
  }
  if (req.images && req.images.length > 0) {
    ;(params.extra_body as Record<string, unknown>).image = req.images
  }
  if (req.negative_prompt) {
    params.negative_prompt = req.negative_prompt
  }
  if (req.seed !== undefined) {
    params.seed = req.seed
  }

  const resp = await callHostProxy('/v1/images/generations', params, 'POST', signal ?? req.signal)
  const data = resp.data as Array<{ url?: string; b64_json?: string }>
  if (data && data[0] && data[0].url) {
    return { url: data[0].url }
  }
  throw new Error(t('图片生成失败：未返回 URL'))
}

/** Generate video through Host proxy — supports multiple vendors and modes. */
export async function generateVideo(req: VideoGenRequest): Promise<{ videoId: string; taskId: string }> {
  const model = req.model || 'agnes-video-2.5-flash'

  // ── Doubao Seedance 2.x（火山方舟 Ark）：/contents/generations/tasks ──
  // 原生音频参数为 `generate_audio`（官方文档：bool，默认 true）；关闭时显式传 false，
  // 否则「关掉原生音频」不会生效。content 数组里文本与参考图/首尾帧按顺序排列。
  if (/seedance/i.test(model)) {
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: req.prompt }]
    if (req.mode === 'keyframe') {
      if (req.firstFrame) content.push({ type: 'image_url', image_url: { url: req.firstFrame } })
      if (req.lastFrame) content.push({ type: 'image_url', image_url: { url: req.lastFrame } })
    } else if (req.mode === 'reference' && req.images) {
      for (const image of req.images.slice(0, 50)) content.push({ type: 'image_url', image_url: { url: image } })
    }
    const rawSeconds = parseInt(String(req.seconds || '5'), 10)
    const params: Record<string, unknown> = {
      model,
      content,
      ratio: req.aspectRatio || '16:9',
      duration: Number.isFinite(rawSeconds) ? Math.max(4, Math.min(30, rawSeconds)) : 5,
      resolution: String(req.size || '720P').toLowerCase(),
      // 能力表默认原生音频开启；req.audio === false 才显式关闭
      generate_audio: req.audio !== false,
      watermark: false,
    }
    const resp = await callHostProxy('/contents/generations/tasks', params)
    const id = String(resp.id || resp.task_id || '')
    return { videoId: id, taskId: id }
  }

  // ── Agnes Video 2.5 uses dedicated params ──
  if (model.startsWith('agnes-video-2.5')) {
    const params: Record<string, unknown> = {
      model,
      prompt: req.prompt,
      mode: req.mode || 'text',
      seconds: req.seconds || '5',
      size: req.size || '720P',
    }
    if (req.aspectRatio) params.aspect_ratio = req.aspectRatio
    if (req.mode === 'keyframe') {
      if (req.firstFrame) params.first_frame = req.firstFrame
      if (req.lastFrame) params.last_frame = req.lastFrame
    }
    if (req.mode === 'reference') {
      if (req.images && req.images.length > 0) params.images = req.images
    }
    if (req.seed !== undefined) params.seed = req.seed
    if (req.audio) params.audio = true

    const resp = await callHostProxy('/v1/videos', params)
    return {
      videoId: String(resp.video_id || resp.id || ''),
      taskId: String(resp.task_id || resp.id || ''),
    }
  }

  // ── MiniMax H3 uses V2 interface ──
  if (model.toLowerCase().includes('minimax') && model.includes('H3')) {
    const params: Record<string, unknown> = {
      model,
      prompt: req.prompt,
      duration: parseInt(req.seconds || '5'),
      resolution: req.size || '768P',
      ratio: req.aspectRatio || '16:9',
    }
    if (req.firstFrame) params.first_frame = req.firstFrame
    if (req.lastFrame) params.last_frame = req.lastFrame
    if (req.audio) params.audio = true

    const resp = await callHostProxy('/v2/video_generation', params)
    return {
      videoId: '',
      taskId: String(resp.task_id || ''),
    }
  }

  // ── Generic video models (standard param format) ──
  const params: Record<string, unknown> = {
    model,
    prompt: req.prompt,
    width: req.width || 1152,
    height: req.height || 768,
    num_frames: req.num_frames || 121,
    frame_rate: req.frame_rate || 24,
  }
  if (req.images && req.images.length > 0) {
    params.image = req.images.length === 1 ? req.images[0] : req.images
  }
  if (req.negative_prompt) params.negative_prompt = req.negative_prompt
  if (req.seed !== undefined) params.seed = req.seed
  if (req.audio !== undefined) {
    // 可灵用 sound on/off；其余通用模型沿用 generate_audio 开关
    if (/kling/i.test(model)) params.sound = req.audio ? 'on' : 'off'
    else params.generate_audio = req.audio
  }

  const resp = await callHostProxy('/v1/videos', params)
  return {
    videoId: String(resp.video_id || resp.id || ''),
    taskId: String(resp.task_id || resp.id || ''),
  }
}

/**
 * Poll video task status.
 * @param videoId - platform task id.
 * @param model - submitted provider model (used as `model_name`); defaults to
 *   `agnes-video-2.5-flash` so older callers keep the original behavior.
 */
export async function pollVideoStatus(videoId: string, model?: string): Promise<{ status: string; url?: string; progress?: number; error?: string }> {
  const modelName = typeof model === 'string' && model !== '' ? model : 'agnes-video-2.5-flash'
  // 火山方舟 Seedance：任务查询走 /contents/generations/tasks/{id}，状态是
  // queued/running/succeeded/failed，成片地址在 content.video_url。
  if (/seedance/i.test(modelName)) {
    const resp = await callHostProxy(`/contents/generations/tasks/${encodeURIComponent(videoId)}`, undefined, 'GET')
    const raw = String(resp.status || '').toLowerCase()
    if (raw === 'succeeded' || raw === 'success' || raw === 'completed') {
      const content = resp.content as { video_url?: unknown } | undefined
      return { status: 'completed', url: String(content?.video_url || ''), progress: 100 }
    }
    if (raw === 'failed' || raw === 'canceled' || raw === 'cancelled' || raw === 'expired') {
      const err = resp.error as { message?: unknown } | string | undefined
      const msg = typeof err === 'string' ? err : String(err?.message || t('视频生成失败'))
      return { status: 'failed', error: msg, progress: 0 }
    }
    return { status: raw === 'queued' ? 'queued' : 'running', progress: Number(resp.progress || 0) }
  }
  const resp = await callHostProxy(
    `/agnesapi?video_id=${encodeURIComponent(videoId)}&model_name=${encodeURIComponent(modelName)}`,
    undefined,
    'GET',
  )
  const status = String(resp.status || '')
  const progress = Number(resp.progress || 0)

  if (status === 'completed') {
    // 上游把成片地址放在**顶层 url**（实测 agnes-video-2.5 不返回 metadata 字段）；
    // 旧写法只读 metadata.url 会拿到空串 —— 视频生成成功却看不到成片。
    const meta = resp.metadata as Record<string, unknown> | undefined
    const url = String(resp.url || meta?.url || '')
    return { status: 'completed', url, progress: 100 }
  }
  if (status === 'failed') {
    const err = resp.error as unknown
    const msg = typeof err === 'string'
      ? err
      : String((err as { message?: unknown } | undefined)?.message || t('视频生成失败'))
    return { status: 'failed', error: msg, progress }
  }
  return { status, progress }
}

// ─── Key & Model Status ─────────────────────────────────────────────────────

/** API key state as seen from the panel. */
export type KeyStatus = 'ready' | 'missing' | 'unknown'

/**
 * Fetch API key status for all configured vendors.
 *
 * Preferred route is `/agnes-studio/api/status`, which resolves keys without
 * calling upstream. Falls back to a proxy probe for older host builds.
 */
export async function fetchKeyStatus(): Promise<{
  configured: boolean
  source: 'credentials' | 'env' | null
  vendors?: Record<string, { configured: boolean; source: string | null }>
  platformUrl?: string
}> {
  try {
    const resp = await fetch('/agnes-studio/api/status', { method: 'GET' })
    if (resp.ok) {
      const data = await resp.json() as { configured?: unknown }
      if (typeof data.configured === 'boolean') {
        return data as any
      }
    }
  } catch { /* fall through to probe */ }

  // Legacy probe for old host builds
  try {
    await callHostProxy('/__dsh_agnes_key_probe__', {})
    return { configured: true, source: null }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (message.includes('未配置'))
      return { configured: false, source: null }
    if (/invalid api key|api key is invalid|unauthorized|no api key/i.test(message))
      return { configured: false, source: null }
    if (message.includes('Agnes API'))
      return { configured: true, source: null }
    return { configured: false, source: null }
  }
}

/**
 * Fetch available models from the host (with fallback to built-in defaults).
 */
export async function fetchModels(): Promise<{
  text: Record<string, string>
  image: Record<string, string>
  video: Record<string, string>
  customModels?: Array<{ id: string; name: string; type: string; base_url: string }>
}> {
  try {
    const resp = await fetch('/agnes-studio/api/models', { method: 'GET' })
    if (resp.ok) {
      // ⚠ 后端返回的键名是 textModels / imageModels / videoModels，
      // 而本函数的返回类型用的是 text / image / video。早期直接 `as any` 透传，
      // 导致调用方拿到的 models.image 是 undefined → {...undefined} = {}，
      // 把图像/视频模型列表清空成 0 个（文本因未被覆盖而侥幸正常）。
      const data = await resp.json() as Record<string, unknown>
      // 宿主会告诉我们哪些内置模型"厂商还没配 Key"。这些在这里直接过滤掉——
      // 本函数服务的都是"现在就要跑一个任务"的下拉，选了跑不通的模型只会浪费时间。
      // 过滤后为空则保留原列表，免得用户以为一个模型都没有。
      const unavailable = new Set<string>(
        Array.isArray(data.unavailableModels) ? (data.unavailableModels as string[]) : [],
      )
      const keep = (record: Record<string, string>): Record<string, string> => {
        const filtered: Record<string, string> = {}
        for (const [id, label] of Object.entries(record)) if (!unavailable.has(id)) filtered[id] = label
        return Object.keys(filtered).length > 0 ? filtered : record
      }
      return {
        text: keep((data.textModels ?? data.text ?? TEXT_MODEL_OPTIONS) as Record<string, string>),
        image: keep((data.imageModels ?? data.image ?? IMAGE_MODEL_OPTIONS) as Record<string, string>),
        video: keep((data.videoModels ?? data.video ?? VIDEO_MODEL_OPTIONS) as Record<string, string>),
      }
    }
  } catch { /* fall through */ }
  return {
    text: TEXT_MODEL_OPTIONS,
    image: IMAGE_MODEL_OPTIONS,
    video: VIDEO_MODEL_OPTIONS,
  }
}

// ─── Host Proxy ─────────────────────────────────────────────────────────────

/**
 * Call the Host proxy endpoint.
 * @param signal - 可选中断信号：取消图片任务时由队列传入，直接断掉这次 fetch。
 */
async function callHostProxy(
  endpoint: string,
  params?: unknown,
  method: 'POST' | 'GET' = 'POST',
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const resp = await fetch('/agnes-studio/api/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint, params, method }),
    // abort 时 fetch 会以 AbortError 拒绝；调用方（队列执行器）据此落 canceled
    signal,
  })

  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    let message = text
    try {
      const parsed = JSON.parse(text) as { error?: unknown }
      if (parsed !== null && typeof parsed.error === 'string') message = parsed.error
    } catch { /* not JSON: keep the raw body */ }
    throw new Error(message.slice(0, 300))
  }

  const result = await resp.json() as Record<string, unknown>
  if (result.error) {
    throw new Error(String(result.error))
  }
  return result
}

// ─── Project Persistence ────────────────────────────────────────────────────

/** Generate a unique project ID. */
export function generateProjectId(): string {
  return 'proj_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

/** Save project to localStorage. */
export function saveProject(project: StudioProject): void {
  try {
    const projects = listProjects()
    const idx = projects.findIndex(p => p.id === project.id)
    if (idx >= 0) {
      projects[idx] = project
    } else {
      projects.unshift(project)
    }
    // Keep only the last 50 projects
    if (projects.length > 50) projects.length = 50
    localStorage.setItem('agnes-studio-projects', JSON.stringify(projects))
  } catch {
    // localStorage may be full or unavailable
  }
}

/** Load all projects from localStorage. */
export function listProjects(): StudioProject[] {
  try {
    const raw = localStorage.getItem('agnes-studio-projects')
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

/** Delete a project from localStorage. */
export function deleteProject(id: string): void {
  try {
    const projects = listProjects().filter(p => p.id !== id)
    localStorage.setItem('agnes-studio-projects', JSON.stringify(projects))
  } catch {
    // ignore
  }
}

// ─── Generation history ────────────────────────────────────────────────────

/**
 * 一条生成历史。
 *
 * v1.1.7 起从「缩略图 + 提示词」升级成**参数快照**：InvokeAI 图库的
 * `Reuse from image` 之所以好用，就是因为它记下了当时的全部参数 —— 看到一张
 * 满意的图，不用回忆任何设置就能回到现场，或只换种子再抽一张。这里照同一思路，
 * 把当时真正下发的参数一起留下。
 *
 * 仍然**只存远程 URL + 落盘路径**：参考图是 dataURL，存进来会瞬间撑爆 localStorage
 * 配额（T1 起补上 `rel/mediaUrl`，那只是两个短字符串，且是让历史不随厂商 URL
 * 24 小时过期的唯一办法）。
 */
export interface GenHistoryItem {
  id: string
  type: 'image' | 'video'
  url: string
  prompt: string
  model: string
  at: number
  /** 图片：像素尺寸（如 1024x1024）；视频：分辨率档位（如 720P）。 */
  size?: string
  /** 宽高比。图片与视频都可能用。 */
  ratio?: string
  /** 视频生成模式：text / keyframe / reference。 */
  mode?: string
  /** 视频时长（秒）。 */
  seconds?: string
  /** 本次下发的种子（厂商未必回显，故只是「我们发了什么」）。 */
  seed?: number
  /** 本次生成耗时（毫秒）。批量出图时是单张耗时。 */
  durationMs?: number
  /** 收藏项永远不会被条数上限挤掉。 */
  starred?: boolean
  /**
   * T1：宿主落盘后的**相对 dataRoot 路径**（契约字段 rel）。
   * 有了它才有下面的 mediaUrl；没有它说明落盘没发生（旧宿主 / 失败），照常用 url。
   */
  rel?: string
  /**
   * T1：本地副本的可访问地址（契约字段 mediaUrl），形如
   * `/agnes-studio/api/media/agent/<rel>`。展示层优先用它 —— 厂商 URL 24 小时过期，
   * 第二天打开历史就是一屏破图，本地副本没有这个寿命问题。
   */
  mediaUrl?: string
  /**
   * T2：参数指纹（见 fpFor）。同指纹的重跑走「更新」而不是再插一条，
   * 避免「同一组参数抽了 20 次」把历史刷成 20 条一模一样的缩略图。
   * 旧数据没有这个字段，读取时现场补算（见 pushHistory）。
   */
  fp?: string
  /** T2：这组参数累计跑过几次（首次为 1），>1 时在动作条上显示「已跑 N 次」。 */
  runs?: number
  /** 同一次批量出图共享的批次 id；本轮只存不展示，下一组功能要用它把一串结果重新串起来。 */
  batchId?: string
}

/**
 * T2：参数指纹的输入面 —— 只取「决定这次生成结果」的字段。
 *
 * 刻意**不含** url / at / durationMs：那些每次都变，掺进去指纹就永远不相等，
 * 合并规则等于没写。也不含 batchId / starred：批次与收藏属于「这条记录的元数据」，
 * 不属于「这次生成的参数」。
 */
export type FpSource = Pick<GenHistoryItem, 'model' | 'prompt' | 'size' | 'ratio' | 'mode' | 'seconds' | 'seed'>

/**
 * T2：对参数快照算一个 8 位十六进制指纹（FNV-1a 32 位）。
 *
 * 为什么是无依赖哈希：这是浏览器里的展示层去重，不是安全场景 —— 引 crypto.subtle
 * 要 await（pushHistory 是同步的）、引 npm 包为一个 8 位串不值。FNV-1a 十几行、
 * 常数时间可预算，碰撞概率对 80 条上限（≈7×10⁻⁷）完全够用。
 * @param item - 参数快照（旧历史条没有 fp，也可以直接丢进来现场算）。
 * @returns 8 位十六进制字符串，如 `9f3c1ab2`。
 */
export function fpFor(item: FpSource): string {
  // undefined 与空串归一：JSON 里「没传这个参数」和「传了空值」是同一件事
  const key = [item.model, item.prompt, item.size, item.ratio, item.mode, item.seconds, item.seed]
    .map(v => (v == null ? '' : String(v))).join('|')
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    // Math.imul 做 32 位乘法：JS 的 * 会溢出成双精度，高 32 位就丢了
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 8)
}

const HISTORY_KEY = 'agnes-studio-history'
/**
 * 最多保留多少条。
 *
 * 从 24 提到 80：24 只够存 6 次批量出图（每次 4 张），用户刚找到感觉就得清历史。
 * 每条约 200-400 字节（只存 URL），80 条 ≈ 30KB，离配额还有三个数量级。
 */
const HISTORY_MAX = 80

/**
 * 读取生成历史（最新在前）。
 * @returns 历史列表；不可用时返回空数组。
 */
export function listHistory(): GenHistoryItem[] {
  try {
    const raw = localStorage?.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as GenHistoryItem[]
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}

/**
 * 按「收藏优先、其余按时间」裁剪到上限。
 *
 * 直接 slice 会让收藏项随之后的生成被挤掉 —— 收藏这个动作本身就意味着
 * 「这条比新生成的重要」，所以裁剪时必须先保住它们。
 * @param list - 待裁剪列表（最新在前）。
 * @returns 裁剪后的列表。
 */
function trimHistory(list: GenHistoryItem[]): GenHistoryItem[] {
  if (list.length <= HISTORY_MAX) return list
  const starred = list.filter(h => h.starred === true)
  const rest = list.filter(h => h.starred !== true)
  return [...starred, ...rest].slice(0, HISTORY_MAX)
}

/**
 * 追加一条生成历史，最多保留 HISTORY_MAX 条。
 *
 * 两条去重规则**叠加**（v1.1.9 / T2）：
 *  1. 先按参数指纹 fp 合并 —— 同一组参数重跑时「更新」原条目（刷新时间、URL、
 *     耗时，runs + 1），而不是再插一条；否则抽几次卡就把历史刷成一屏重复缩略图；
 *  2. 再按 URL 去重（1.1.8 起就有，必须保留）—— 同一张图从两条记录合并成一条，
 *     收藏状态照旧跟着走。
 *
 * 合并后的条目会挪到最前（列表语义是「最新在前」）：它刚被这次生成刷新过，
 * 留在原位会让用户以为「点了生成但历史没动」。
 * @param item - 除 id / 时间戳外的历史字段。
 * @returns 更新后的列表。
 */
export function pushHistory(item: Omit<GenHistoryItem, 'id' | 'at'>): GenHistoryItem[] {
  const list = listHistory()
  try {
    const fp = fpFor(item)
    // 1.1.8 及更早的数据没有 fp：现场补算一次再比，老条目才能被合并进来
    const sameFp = list.find(h => (h.fp ?? fpFor(h)) === fp)
    // URL 规则独立存在：指纹不同但 URL 相同的极少数情况（同图不同参数标注）也要合并
    const sameUrl = list.find(h => h.url === item.url)
    const at = Date.now()
    const merged: GenHistoryItem = sameFp
      ? {
          ...sameFp,
          ...item,
          fp,
          at,
          id: sameFp.id,
          // 收藏必须保留：星标是对「这张图」的判断，重跑一次就抹掉等于让收藏不可信
          starred: sameFp.starred === true || sameUrl?.starred === true,
          runs: (sameFp.runs ?? 1) + 1,
          // URL 变了就先清掉本地副本地址：旧 rel 指向上一张图，留着会把
          // 「新参数出的图」显示成旧图（等 panel 的落盘调用写回新的；
          // 落盘失败则回落到新的厂商 URL，与 1.1.8 行为一致）
          rel: sameFp.url === item.url ? sameFp.rel : undefined,
          mediaUrl: sameFp.url === item.url ? sameFp.mediaUrl : undefined,
        }
      : { ...item, fp, runs: 1, starred: sameUrl?.starred, id: generateProjectId(), at }
    // 2. URL 去重：除合并进来的那条外，同 URL 的其它记录一律让位
    const next: GenHistoryItem[] = trimHistory([
      merged,
      ...list.filter(h => h.url !== item.url && h.id !== merged.id),
    ])
    localStorage?.setItem(HISTORY_KEY, JSON.stringify(next))
    return next
  } catch { return list }
}

/**
 * T1：把宿主落盘返回的本地副本地址写回某条历史（异步落盘的回写端）。
 *
 * 为什么重读 localStorage 而不是让调用方传列表：落盘是异步的，从 pushHistory
 * 到接口返回之间可能又插进了新条目，用调用方手里的旧数组回写会把它们抹掉。
 * 写失败（配额满 / 隐私模式）就当没写：历史照常用厂商 URL，绝不抛给调用方。
 * @param id - 历史项 id（pushHistory 返回列表里 url 匹配的那条）。
 * @param rel - 契约字段：相对 dataRoot 的路径。
 * @param mediaUrl - 契约字段：`/agnes-studio/api/media/agent/<rel>`。
 */
export function attachHistoryMedia(id: string, rel: string, mediaUrl: string): void {
  const list = listHistory()
  const idx = list.findIndex(h => h.id === id)
  if (idx < 0) return
  list[idx] = { ...list[idx], rel, mediaUrl }
  try { localStorage?.setItem(HISTORY_KEY, JSON.stringify(list)) } catch { /* ignore */ }
}

/**
 * 切换某条历史的收藏状态。
 * @param id - 历史项 id。
 * @returns 更新后的列表。
 */
export function toggleHistoryStar(id: string): GenHistoryItem[] {
  const list = listHistory()
  try {
    const next = list.map(h => (h.id === id ? { ...h, starred: !h.starred } : h))
    localStorage?.setItem(HISTORY_KEY, JSON.stringify(next))
    return next
  } catch { return list }
}

/**
 * 删除一条历史。
 * @param id - 历史项 id。
 * @returns 更新后的列表。
 */
export function removeHistoryItem(id: string): GenHistoryItem[] {
  const list = listHistory().filter(h => h.id !== id)
  try { localStorage?.setItem(HISTORY_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  return list
}

/**
 * 同类任务的中位耗时（毫秒），用于「已用 12s · 同类中位 9s」这类对照。
 *
 * 取中位数而不是均值：偶尔一次超时会均值拉飞，中位数才反映「平常多久」。
 * @param type - 图片还是视频。
 * @param model - 模型 id；只看同模型的样本。
 * @returns 中位耗时；样本不足 2 条时返回 null（不编造）。
 */
export function medianDuration(type: 'image' | 'video', model: string): number | null {
  const samples = listHistory()
    .filter(h => h.type === type && h.model === model && typeof h.durationMs === 'number' && (h.durationMs ?? 0) > 0)
    .map(h => h.durationMs as number)
    .sort((a, b) => a - b)
  if (samples.length < 2) return null
  const mid = Math.floor(samples.length / 2)
  return samples.length % 2 === 0 ? Math.round((samples[mid - 1] + samples[mid]) / 2) : samples[mid]
}

/** 清空生成历史。 */
export function clearHistory(): void {
  try { localStorage?.removeItem(HISTORY_KEY) } catch { /* ignore */ }
}

// ─── Prompt history ────────────────────────────────────────────────────────

/**
 * 一条用过的提示词。
 *
 * 提示词示例（PROMPT_EXAMPLES）解决的是「第一次写什么」，解决不了「上次那句
 * 写得不错，叫什么来着」。InvokeAI 的 Prompt history、A1111 的 Styles 都是同一
 * 需求的两种形态：一个记流水，一个做收藏。这里合成一个列表，用 starred 区分。
 */
export interface PromptHistoryItem {
  text: string
  at: number
  starred?: boolean
  /** 最近一次用它时的参数，回填时一并带回去。 */
  last?: { model?: string; size?: string; ratio?: string }
}

const PROMPT_KEY = 'agnes-studio-prompts'
/** 流水上限（收藏项不受限）。 */
const PROMPT_MAX = 100

/**
 * 读取提示词历史（收藏优先，其余最新在前）。
 * @returns 提示词列表；不可用时返回空数组。
 */
export function listPromptHistory(): PromptHistoryItem[] {
  try {
    const raw = localStorage?.getItem(PROMPT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as PromptHistoryItem[]
    if (!Array.isArray(parsed)) return []
    return [
      ...parsed.filter(p => p.starred === true),
      ...parsed.filter(p => p.starred !== true),
    ]
  } catch { return [] }
}

/**
 * 记一条用过的提示词（同文去重、太长的不收）。
 * @param text - 提示词正文。
 * @param last - 本次使用的参数快照。
 * @returns 更新后的列表。
 */
export function pushPromptHistory(text: string, last?: PromptHistoryItem['last']): PromptHistoryItem[] {
  const value = text.trim()
  if (!value || value.length > 2000) return listPromptHistory()
  const list = listPromptHistory()
  try {
    const previous = list.find(p => p.text === value)
    const next = [
      { text: value, at: Date.now(), starred: previous?.starred, last: last ?? previous?.last },
      ...list.filter(p => p.text !== value),
    ]
    // 只裁流水段：收藏的一条都不能丢
    const starred = next.filter(p => p.starred === true)
    const rest = next.filter(p => p.starred !== true).slice(0, PROMPT_MAX)
    const merged = [...starred, ...rest]
    localStorage?.setItem(PROMPT_KEY, JSON.stringify(merged))
    return merged
  } catch { return list }
}

/**
 * 切换提示词的收藏状态。
 * @param text - 提示词正文。
 * @returns 更新后的列表。
 */
export function togglePromptStar(text: string): PromptHistoryItem[] {
  const list = listPromptHistory()
  try {
    const next = list.map(p => (p.text === text ? { ...p, starred: !p.starred } : p))
    localStorage?.setItem(PROMPT_KEY, JSON.stringify(next))
    // 重新读一遍：listPromptHistory 会把收藏项排到前面，星标后立刻见效
    return listPromptHistory()
  } catch { return list }
}

/**
 * 删除一条提示词历史。
 * @param text - 提示词正文。
 * @returns 更新后的列表。
 */
export function removePromptHistory(text: string): PromptHistoryItem[] {
  const list = listPromptHistory().filter(p => p.text !== text)
  try { localStorage?.setItem(PROMPT_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  return list
}

// ─── Seed ──────────────────────────────────────────────────────────────────

/**
 * 种子模式。
 *
 * 名字与 InvokeAI 对齐：random 每次随机、fixed 固定复现、increment 每张递进
 * （批量出图时才有意义 —— 固定种子 + 多张等于出 N 张一模一样的图）。
 */
export type SeedMode = 'random' | 'fixed' | 'increment'

const SEED_MODE_KEY = 'agnes-studio-seed-mode'
const LAST_SEED_KEY = 'agnes-studio-last-seed'

/**
 * 读取上次用的种子模式。
 * @returns 模式；缺省为 random。
 */
export function readSeedMode(): SeedMode {
  try {
    const raw = localStorage?.getItem(SEED_MODE_KEY)
    return raw === 'fixed' || raw === 'increment' ? raw : 'random'
  } catch { return 'random' }
}

/**
 * 记住种子模式。
 * @param mode - 模式。
 */
export function writeSeedMode(mode: SeedMode): void {
  try { localStorage?.setItem(SEED_MODE_KEY, mode) } catch { /* ignore */ }
}

/**
 * 读取上次下发的种子。
 * @returns 种子；从未用过时返回 null。
 */
export function readLastSeed(): number | null {
  try {
    const raw = localStorage?.getItem(LAST_SEED_KEY)
    if (!raw) return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  } catch { return null }
}

/**
 * 记住这次下发的种子。
 * @param seed - 种子。
 */
export function writeLastSeed(seed: number): void {
  try { localStorage?.setItem(LAST_SEED_KEY, String(seed)) } catch { /* ignore */ }
}

/** 厂商的种子取值范围。 */
export interface SeedRange {
  min: number
  max: number
  /** 该范围的依据，界面照抄，避免用户以为是随手定的。 */
  note: string
}

/**
 * 某个模型对应的种子取值范围。
 *
 * 范围**不是**统一的：Agnes 的 /images/generations 实测只接受 `-1`~`999`
 * （超出直接 400 `seed 必须在 -1 到 999 之间`，2026-12-14 真机踩到），
 * 而多数 OpenAI 兼容厂商用 32 位整数。按厂商给范围，既不拿一个数去撞
 * 严格的那家，也不白白限制宽松的那家。
 * @param model - 模型 id；无法识别厂商时按通用 32 位处理。
 * @returns 范围。
 */
export function seedRangeFor(model: string): SeedRange {
  if (getVendorFromModel(model) === 'agnes') {
    return { min: -1, max: 999, note: t('Agnes 只接受 -1 ~ 999') }
  }
  return { min: 1, max: 2147483646, note: t('按 32 位整数下发；厂商若另有上限会直接报错') }
}

/**
 * 生成一个落在该厂商范围内的随机种子。
 * @param model - 模型 id，用来决定范围。
 * @returns 种子。
 */
export function randomSeed(model = ''): number {
  const { min, max } = seedRangeFor(model)
  // 负数区间（Agnes 允许 -1）单独处理：Math.random 只给 [0,1)
  const span = max - min + 1
  return min + Math.floor(Math.random() * span)
}

/**
 * 把种子夹进该厂商的范围。
 *
 * 输入框允许手输，超出范围的值发出去只会换来一个 400，所以在这里拦下来，
 * 并且**不静默改值**（静默改会让「我明明填的这个数」变成悬案）——
 * 超范围时返回 null，由界面提示「已超出范围」。
 * @param model - 模型 id。
 * @param seed - 用户输入的种子。
 * @returns 合法种子；越界返回 null。
 */
export function clampSeed(model: string, seed: number): number | null {
  if (!Number.isFinite(seed)) return null
  const { min, max } = seedRangeFor(model)
  const value = Math.trunc(seed)
  return value >= min && value <= max ? value : null
}

// ─── 提示词预设（1.1.8 · T2）────────────────────────────────────────────────

/**
 * 一个命名预设：把「模型 + 尺寸 + 比例 + 模式 + 时长」打包成一键回填。
 *
 * 为什么不存提示词正文、更不存参考图：
 *  - 预设解决的是「那套参数叫什么」，提示词有自己的历史（agnes-studio-prompts）；
 *  - 参考图多半是 dataURL，存进来直接撑爆配额（同 GenHistoryItem 的取舍）。
 */
export interface StudioPreset {
  id: string
  name: string
  /** 生图预设与生视频预设分属两个页签，互不混用。 */
  kind: 'image' | 'video'
  model?: string
  /** 图片：像素尺寸；视频：分辨率档位（720P / 1080P）。 */
  size?: string
  ratio?: string
  /** 仅视频：生成模式（text / keyframe / reference）。 */
  mode?: string
  /** 仅视频：时长（秒）。 */
  seconds?: string
  /** 内置预设的标记只用于说明来源；删掉之后不会被重新种回来。 */
  builtIn?: boolean
}

const PRESETS_KEY = 'agnes-studio-presets'

/**
 * 内置起点（4 个）。
 *
 * 对应最常被问到的四种开场：竖屏封面、常规横屏短片、拿现成图改图、
 * 首尾帧控制节奏。它们只是**第一次打开时写进去的种子数据** —— 用户删掉就
 * 没了，不会每次开面板又长回来（那会让人以为删除功能是坏的）。
 */
export const BUILT_IN_PRESETS: StudioPreset[] = [
  { id: 'bi-cover-v', name: '竖屏封面', kind: 'image', model: 'agnes-image-2.5-flash', size: '768x1024', ratio: '9:16', builtIn: true },
  { id: 'bi-ref-edit', name: '参考图改图', kind: 'image', model: 'agnes-image-2.5-flash', size: '1024x1024', ratio: '1:1', builtIn: true },
  { id: 'bi-169-5s', name: '16:9 · 5s', kind: 'video', model: 'agnes-video-2.5-flash', size: '720P', ratio: '16:9', mode: 'text', seconds: '5', builtIn: true },
  { id: 'bi-kf-10s', name: '首尾帧 10s', kind: 'video', model: 'agnes-video-2.5-flash', size: '720P', ratio: '16:9', mode: 'keyframe', seconds: '10', builtIn: true },
]

/**
 * 读取预设（首次读不到 key 时写入内置起点）。
 *
 * 旧数据兼容：key 不存在 → 种一次；key 存在（哪怕是 `[]`，即用户全删了）→
 * 原样返回，绝不把内置预设又塞回去。
 * @returns 预设列表；不可用时返回内置的副本。
 */
export function listPresets(): StudioPreset[] {
  try {
    const raw = localStorage?.getItem(PRESETS_KEY)
    if (raw === null || raw === undefined) {
      localStorage?.setItem(PRESETS_KEY, JSON.stringify(BUILT_IN_PRESETS))
      return BUILT_IN_PRESETS.map(p => ({ ...p }))
    }
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((p): p is StudioPreset => p !== null && typeof p === 'object'
        && typeof (p as StudioPreset).id === 'string'
        && typeof (p as StudioPreset).name === 'string'
        && ((p as StudioPreset).kind === 'image' || (p as StudioPreset).kind === 'video'))
  } catch {
    return BUILT_IN_PRESETS.map(p => ({ ...p }))
  }
}

/** 追加一个预设（同名覆盖，避免连点「存为预设」攒一堆重名）。 */
export function pushPreset(preset: Omit<StudioPreset, 'id'> & { id?: string }): StudioPreset[] {
  const list = listPresets()
  const id = preset.id ?? `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const next: StudioPreset = { ...preset, id, builtIn: false } as StudioPreset
  const merged = [next, ...list.filter(p => p.name !== preset.name || p.kind !== preset.kind)]
  try { localStorage?.setItem(PRESETS_KEY, JSON.stringify(merged)) } catch { /* ignore */ }
  return merged
}

/** 删除一个预设（内置的也允许删，且删了不再回来）。 */
export function removePreset(id: string): StudioPreset[] {
  const next = listPresets().filter(p => p.id !== id)
  try { localStorage?.setItem(PRESETS_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  return next
}

// ─── 面板打开耗时（1.1.8 · T3）───────────────────────────────────────────────

const OPEN_TIMES_KEY = 'agnes-studio-open-times'
/** 只留最近 10 次：再多没有对照价值，还占地方。 */
const OPEN_TIMES_MAX = 10

/**
 * 记一次「面板打开 → 首帧」耗时。
 * @param ms - 毫秒。
 * @returns 更新后的列表（最多 10 条）。
 */
export function pushOpenTime(ms: number): number[] {
  if (!Number.isFinite(ms) || ms < 0) return listOpenTimes()
  const next = [Math.round(ms), ...listOpenTimes()].slice(0, OPEN_TIMES_MAX)
  try { localStorage?.setItem(OPEN_TIMES_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  return next
}

/**
 * 读取最近若干次打开耗时（最新在前）。
 * @returns 毫秒列表；不可用时为空数组。
 */
export function listOpenTimes(): number[] {
  try {
    const raw = localStorage?.getItem(OPEN_TIMES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, OPEN_TIMES_MAX) : []
  } catch { return [] }
}

// ─── Version ───────────────────────────────────────────────────────────────

/**
 * 插件版本号，构建时由 tsdown `define` 注入真实值（见 tsdown.config.ts）。
 *
 * 用途是「复制诊断」里带上版本 —— 用户反馈「打不开」时，第一个要问的就是
 * 「你是哪一版」，让他自己去找等于多一轮往返。
 */
declare const __AGNES_VERSION__: string
export const PLUGIN_VERSION: string = typeof __AGNES_VERSION__ === 'string' ? __AGNES_VERSION__ : 'dev'
