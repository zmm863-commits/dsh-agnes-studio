/**
 * 本地生图（ComfyUI）宿主引擎 · 1.8.0 升级版。
 *
 * 背景：1.0 起这里只有「地址 / 令牌 / 默认 checkpoint」三个字段和一条固定
 * 1024×1024 的默认 workflow，没有接到生图页。1.8.0 起把 ComfyUI 做成生图页
 * 的正式图片来源：
 *   - 模型列表（GET /api/models）会自动列出 ComfyUI 的 checkpoint（`comfyui:<名>`）；
 *   - 生成时按生图页的提示词 / 尺寸 / 种子 / 步数 / CFG / 采样器 / 采样调度与
 *     参考图（图生图）组 workflow，结果保存到 dataRoot/agent/images（随媒体路由
 *     提供、自动进入产物库）；
 *   - 兼容本机（http://127.0.0.1:8188）、局域网与仙宫云等远程实例（baseUrl + token）。
 *
 * 只依赖 ComfyUI 的标准 HTTP API：
 *   /system_stats、/object_info/CheckpointLoaderSimple、/prompt、/history/<id>、
 *   /view、/upload/image。
 * 自定义节点不作要求：文生图只用 KSampler / CheckpointLoaderSimple /
 * CLIPTextEncode / EmptyLatentImage / VAEDecode / SaveImage；图生图额外用
 * LoadImage / ImageScale / VAEEncode（均为 ComfyUI 内置节点）。
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { dataRoot } from './ffmpeg.js'
import { findLocalPresetById, type LocalModelPreset } from './localgen-presets.js'

/** ComfyUI 配置。 */
export interface ComfyConfig {
  /** 实例根地址，如 http://127.0.0.1:8188 或 https://xxx.container.x-gpu.com */
  baseUrl: string
  /** 访问令牌（可空）。 */
  token: string
  /** 默认 checkpoint 名（可选；生图页的模型下拉会覆盖它）。 */
  checkpoint: string
}

/** 配置落盘路径。 */
export function comfyConfigPath(): string {
  return join(dataRoot(), 'comfyui', 'config.json')
}

/** 读配置。 */
export function loadComfyConfig(): ComfyConfig {
  try {
    const raw = JSON.parse(readFileSync(comfyConfigPath(), 'utf8')) as Partial<ComfyConfig>
    return {
      baseUrl: String(raw.baseUrl ?? ''),
      token: String(raw.token ?? ''),
      checkpoint: String(raw.checkpoint ?? ''),
    }
  } catch {
    return { baseUrl: '', token: '', checkpoint: '' }
  }
}

/** 写配置（同时清掉模型列表缓存，下一次 /api/models 立即按新地址探测）。 */
export function saveComfyConfig(config: ComfyConfig): void {
  const path = comfyConfigPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 })
  clearComfyModelsCache()
}

/** 统一请求（带鉴权头与超时）。 */
async function comfyFetch(config: ComfyConfig, path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
  if (config.baseUrl.trim() === '') throw new Error('还没有配置 ComfyUI 地址（设置 → ComfyUI）')
  const url = `${config.baseUrl.replace(/\/+$/, '')}${path}`
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) }
  if (config.token !== '') {
    headers.Authorization = `Bearer ${config.token}`
    headers['X-Access-Token'] = config.token
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, headers, signal: ac.signal })
  } catch (error) {
    if (ac.signal.aborted) throw new Error(`连接 ComfyUI 超时（${Math.round(timeoutMs / 1000)} 秒）`)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export interface ComfyStatusResult {
  ok: boolean
  detail: string
  version?: string
  devices?: unknown
}

/** 探活 + 环境信息（ComfyUI 版本、显卡列表）。 */
export async function comfyStatus(config: ComfyConfig, timeoutMs = 5000): Promise<ComfyStatusResult> {
  try {
    const resp = await comfyFetch(config, '/system_stats', {}, timeoutMs)
    if (!resp.ok) return { ok: false, detail: `HTTP ${resp.status}` }
    const data = await resp.json() as { devices?: unknown; system?: { comfyui_version?: string } }
    const version = data.system?.comfyui_version ?? 'unknown'
    return { ok: true, detail: `连接正常（ComfyUI ${version}）`, version, devices: data.devices }
  } catch (error) {
    return { ok: false, detail: `连接失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** 列出可用的 checkpoint 名称。 */
export async function comfyCheckpoints(config: ComfyConfig, timeoutMs = 20_000): Promise<string[]> {
  const resp = await comfyFetch(config, '/object_info/CheckpointLoaderSimple', {}, timeoutMs)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  const data = await resp.json() as {
    CheckpointLoaderSimple?: { input?: { required?: { ckpt_name?: unknown[][] } } }
  }
  const list = data.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0]
  return Array.isArray(list) ? list.map(String) : []
}

/** 模型列表短缓存（避免 /api/models 每次阻塞等 ComfyUI；存/改配置会清缓存）。 */
let pickerCache: { key: string; at: number; list: string[] } | null = null

/** 清空 checkpoint 列表缓存。 */
export function clearComfyModelsCache(): void {
  pickerCache = null
}

/**
 * 给「生图页模型下拉」用的 checkpoint 列表。
 *
 * 探测最多等 timeoutMs（默认 1.5s）；失败时回落到上次成功的缓存（如果有），
 * 并返回 reachable=false。这样 ComfyUI 没开时模型列表接口也不会卡住或报错。
 */
export async function comfyModelsForPicker(
  config: ComfyConfig,
  opts: { maxAgeMs?: number; timeoutMs?: number } = {},
): Promise<{ checkpoints: string[]; reachable: boolean }> {
  if (config.baseUrl.trim() === '') return { checkpoints: [], reachable: false }
  const key = `${config.baseUrl.replace(/\/+$/, '')}|${config.token}`
  const now = Date.now()
  const maxAge = opts.maxAgeMs ?? 15_000
  if (pickerCache !== null && pickerCache.key === key && now - pickerCache.at < maxAge) {
    return { checkpoints: pickerCache.list, reachable: true }
  }
  try {
    const list = await comfyCheckpoints(config, opts.timeoutMs ?? 1500)
    pickerCache = { key, at: Date.now(), list }
    return { checkpoints: list, reachable: true }
  } catch {
    return {
      checkpoints: pickerCache !== null && pickerCache.key === key ? pickerCache.list : [],
      reachable: false,
    }
  }
}

/** 生成时的参数（都做范围收敛，非法值回落到默认）。 */
export interface ComfyWorkflowOptions {
  checkpoint: string
  prompt: string
  negative?: string
  seed: number
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  width?: number
  height?: number
  /** 图生图重绘幅度（0–1，越大越偏离原图）；文生图固定 1。 */
  denoise?: number
  /** 图生图底图在 ComfyUI input 目录里的名字（上传后的返回值）。 */
  inputImage?: string
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 宽高收敛到 256–2048 且 8 的倍数（ComfyUI latent 对 8 的倍数最稳）。 */
function normalizeSide(value: unknown, fallback: number): number {
  const n = clampInt(value, fallback, 256, 2048)
  return Math.max(256, Math.min(2048, Math.round(n / 8) * 8))
}

/**
 * 组装 ComfyUI API 格式的 workflow（节点 id 用字符串数字）。
 * 文生图：CheckpointLoaderSimple → CLIPTextEncode ×2 → EmptyLatentImage → KSampler →
 * VAEDecode → SaveImage。图生图：LoadImage → ImageScale → VAEEncode → KSampler（denoise<1）。
 */
export function buildComfyWorkflow(opts: ComfyWorkflowOptions): Record<string, unknown> {
  const checkpoint = String(opts.checkpoint ?? '').trim()
  const prompt = String(opts.prompt ?? '')
  // SD1.5 的 CLIP 只认英文：默认负向词用英文，避免中文负向词反而引入乱码 / 文字
  const negative = String(opts.negative ?? 'low quality, worst quality, blurry, watermark, text, logo, deformed')
  const seed = clampInt(opts.seed, 0, 0, 0xFFFFFFFF)
  const steps = clampInt(opts.steps, 20, 1, 80)
  const cfg = clampFloat(opts.cfg, 7, 1, 30)
  const sampler = String(opts.sampler ?? '').trim() || 'euler'
  const scheduler = String(opts.scheduler ?? '').trim() || 'normal'
  const width = normalizeSide(opts.width, 1024)
  const height = normalizeSide(opts.height, 1024)
  const inputImage = typeof opts.inputImage === 'string' ? opts.inputImage.trim() : ''
  const isImg2Img = inputImage !== ''
  const denoise = isImg2Img ? clampFloat(opts.denoise, 0.65, 0.05, 1) : 1

  const workflow: Record<string, unknown> = {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps,
        cfg,
        sampler_name: sampler,
        scheduler,
        denoise,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: isImg2Img ? ['12', 0] : ['5', 0],
      },
    },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['4', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'agnes', images: ['8', 0] } },
  }
  if (isImg2Img) {
    workflow['10'] = { class_type: 'LoadImage', inputs: { image: inputImage } }
    workflow['11'] = {
      class_type: 'ImageScale',
      inputs: { image: ['10', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' },
    }
    workflow['12'] = { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['4', 2] } }
  } else {
    workflow['5'] = { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } }
  }
  return workflow
}

/** 取预设里某个目录下的第一个文件名；没有就抛可读错误。 */
function presetFileName(preset: LocalModelPreset, folder: string): string {
  const file = preset.files.find(f => f.folder === folder)
  if (file === undefined) throw new Error(`模型预设 ${preset.title} 缺少 ${folder} 文件定义`)
  return file.name
}

export interface LcmWorkflowOptions {
  /** SD1.5 checkpoint 名（ComfyUI/models/checkpoints 下）。 */
  checkpoint: string
  /** LCM LoRA 名（ComfyUI/models/loras 下）。 */
  lora: string
  prompt: string
  negative?: string
  seed: number
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  width?: number
  height?: number
  denoise?: number
  inputImage?: string
}

/**
 * SD1.5 + LCM LoRA 的 workflow（核显 / 低显存预设）。
 *
 * CheckpointLoaderSimple → LoraLoader → CLIPTextEncode ×2 → KSampler
 * （默认 4 步 / CFG 1.5 / sampler lcm / scheduler sgm_uniform；图生图走
 * LoadImage → ImageScale → VAEEncode）。LCM 的采样参数是它出图质量的关键，
 * 默认值刻意不同于普通 checkpoint 的 20 步 / CFG 7。
 */
export function buildLcmWorkflow(opts: LcmWorkflowOptions): Record<string, unknown> {
  const checkpoint = String(opts.checkpoint ?? '').trim()
  const lora = String(opts.lora ?? '').trim()
  if (checkpoint === '') throw new Error('缺少 SD1.5 checkpoint 名')
  if (lora === '') throw new Error('缺少 LCM LoRA 名')
  const prompt = String(opts.prompt ?? '')
  const negative = String(opts.negative ?? '低质量, 模糊, 水印')
  const seed = clampInt(opts.seed, 0, 0, 0xFFFFFFFF)
  const steps = clampInt(opts.steps, 4, 1, 80)
  const cfg = clampFloat(opts.cfg, 1.5, 0.1, 30)
  const sampler = String(opts.sampler ?? '').trim() || 'lcm'
  const scheduler = String(opts.scheduler ?? '').trim() || 'sgm_uniform'
  const width = normalizeSide(opts.width, 512)
  const height = normalizeSide(opts.height, 512)
  const inputImage = typeof opts.inputImage === 'string' ? opts.inputImage.trim() : ''
  const isImg2Img = inputImage !== ''
  const denoise = isImg2Img ? clampFloat(opts.denoise, 0.65, 0.05, 1) : 1

  const workflow: Record<string, unknown> = {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed, steps, cfg, sampler_name: sampler, scheduler, denoise,
        model: ['13', 0], positive: ['6', 0], negative: ['7', 0],
        latent_image: isImg2Img ? ['12', 0] : ['5', 0],
      },
    },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '13': { class_type: 'LoraLoader', inputs: { lora_name: lora, strength_model: 1, strength_clip: 1, model: ['4', 0], clip: ['4', 1] } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['13', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['13', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'agnes', images: ['8', 0] } },
  }
  if (isImg2Img) {
    workflow['10'] = { class_type: 'LoadImage', inputs: { image: inputImage } }
    workflow['11'] = { class_type: 'ImageScale', inputs: { image: ['10', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' } }
    workflow['12'] = { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['4', 2] } }
  } else {
    workflow['5'] = { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } }
  }
  return workflow
}

/** 宽高收敛到 256–2048 且 16 的倍数（Flux2 latent 要求 16 的倍数）。 */
function normalizeSide16(value: unknown, fallback: number): number {
  const n = clampInt(value, fallback, 256, 2048)
  return Math.max(256, Math.min(2048, Math.round(n / 16) * 16))
}

export interface Flux2WorkflowOptions {
  /** UNETLoader 的 unet_name（models/diffusion_models 下）。 */
  unet: string
  /** CLIPLoader 的 clip_name（models/text_encoders 下，type=flux2）。 */
  textEncoder: string
  /** VAELoader 的 vae_name（models/vae 下）。 */
  vae: string
  prompt: string
  negative?: string
  seed: number
  steps?: number
  cfg?: number
  width?: number
  height?: number
}

/**
 * FLUX.2 Klein 4B（distilled）的 workflow，对应 ComfyUI 官方模板
 * `image_flux2_klein_text_to_image.json` 的 Text to Image (FLUX.2 Klein 4B Distilled)：
 * UNETLoader + CLIPLoader(flux2) + VAELoader → CLIPTextEncode（正 / 负）→
 * ConditioningZeroOut → CFGGuider(cfg 1) → SamplerCustomAdvanced，
 * 由 Flux2Scheduler（4 步）出 sigmas、KSamplerSelect(euler)、RandomNoise；
 * 噪声图用 EmptyFlux2LatentImage。支持步数 / CFG 覆盖（默认 4 / 1）。
 */
export function buildFlux2Workflow(opts: Flux2WorkflowOptions): Record<string, unknown> {
  const unet = String(opts.unet ?? '').trim()
  const textEncoder = String(opts.textEncoder ?? '').trim()
  const vae = String(opts.vae ?? '').trim()
  if (unet === '' || textEncoder === '' || vae === '') throw new Error('FLUX.2 Klein 4B 模型文件参数不完整')
  const seed = clampInt(opts.seed, 0, 0, 0xFFFFFFFF)
  const steps = clampInt(opts.steps, 4, 1, 40)
  const cfg = clampFloat(opts.cfg, 1, 0.1, 30)
  const width = normalizeSide16(opts.width, 1024)
  const height = normalizeSide16(opts.height, 1024)
  const prompt = String(opts.prompt ?? '')
  // CFG=1 时 negative 会被 ConditioningZeroOut 清零；保留节点结构是为了与官方模板一致，
  // 也让用户把 cfg 调高时 negative 仍然有意义。
  const negative = String(opts.negative ?? '')
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: textEncoder, type: 'flux2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['2', 0] } },
    '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
    '7': { class_type: 'Flux2Scheduler', inputs: { steps, width, height } },
    '8': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '9': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['6', 0], cfg } },
    '10': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '11': { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
    '12': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['10', 0], guider: ['9', 0], sampler: ['8', 0], sigmas: ['7', 0], latent_image: ['11', 0] } },
    '13': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
    '14': { class_type: 'SaveImage', inputs: { filename_prefix: 'agnes', images: ['13', 0] } },
  }
}

/** 默认最小 workflow（1.0 接口，保留给旧调用方）。 */
export function defaultWorkflow(prompt: string, negative: string, checkpoint: string, seed: number, steps = 20): Record<string, unknown> {
  return buildComfyWorkflow({ checkpoint, prompt, negative, seed, steps })
}

/** 生成结果。 */
export interface ComfyResult {
  ok: boolean
  /** 抓回本地的文件路径列表（dataRoot/agent/images 下）。 */
  files: string[]
  detail: string
  seed?: number
  checkpoint?: string
}

export interface ComfyGenerateOptions {
  /** 覆盖配置里的默认 checkpoint（生图页下拉里选的那个）。 */
  checkpoint?: string
  /** 1.9.0：本地预设 workflow id（sd15-lcm / flux2-klein-4b）；给了它就不走单 checkpoint workflow。 */
  preset?: string
  negative?: string
  seed?: number
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  /** 目标像素尺寸（已由调用方从「尺寸」解析）；缺省 1024×1024。 */
  width?: number
  height?: number
  /** 图生图重绘幅度（默认 0.65）。 */
  denoise?: number
  timeoutMs?: number
  /** 图生图底图（原始字节 + 文件名）：由宿主上传到 ComfyUI 的 input 目录。 */
  inputImage?: { data: Buffer; filename: string }
}

/** 上传参考图到 ComfyUI（/upload/image），返回 LoadImage 节点要填的名字。 */
async function comfyUploadImage(config: ComfyConfig, data: Buffer, filename: string): Promise<string> {
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(data)]), filename)
  form.append('overwrite', 'true')
  form.append('type', 'input')
  const resp = await comfyFetch(config, '/upload/image', { method: 'POST', body: form }, 60_000)
  if (!resp.ok) {
    return Promise.reject(new Error(`上传参考图失败 HTTP ${resp.status}：${(await resp.text()).slice(0, 200)}`))
  }
  const out = await resp.json() as { name?: string; subfolder?: string }
  const name = String(out.name ?? '').trim()
  if (name === '') throw new Error('上传参考图后没有拿到文件名')
  return out.subfolder !== undefined && out.subfolder !== '' ? `${out.subfolder}/${name}` : name
}

/** 从 /history 条目里取可读的失败原因（ComfyUI 的 execution_error 消息）。 */
function historyError(status: unknown): string {
  if (status === null || typeof status !== 'object') return ''
  const st = status as { status_str?: string; messages?: unknown }
  if (st.status_str !== 'error' && !Array.isArray(st.messages)) return ''
  if (Array.isArray(st.messages)) {
    for (const item of st.messages) {
      if (!Array.isArray(item) || item[0] !== 'execution_error') continue
      const body = item[1] as { node_type?: string; exception_message?: string } | undefined
      const text = `${body?.node_type ?? ''} ${body?.exception_message ?? ''}`.trim()
      if (text !== '') return text
    }
  }
  return st.status_str === 'error' ? 'ComfyUI 执行失败' : ''
}

/**
 * 跑一次 ComfyUI 出图（文生图；带 inputImage 时为图生图）。
 *
 * 所有失败都收敛成 `{ ok:false, detail }`（不抛），由路由转成可读的 502/400；
 * 文件保存到 `dataRoot/agent/images/comfy-*.png`，随媒体路由提供并进入产物库。
 *
 * @param config - ComfyUI 配置。
 * @param prompt - 正向提示词。
 * @param options - 尺寸 / 种子 / 采样 / 参考图 / 超时。
 * @returns 本地保存的文件路径列表与细节。
 */
export async function comfyGenerate(
  config: ComfyConfig,
  prompt: string,
  options: ComfyGenerateOptions = {},
): Promise<ComfyResult> {
  const preset = options.preset !== undefined ? findLocalPresetById(options.preset) : undefined
  if (options.preset !== undefined && preset === undefined) {
    return { ok: false, files: [], detail: `未知的本地模型预设：${options.preset}` }
  }
  const checkpoint = String(options.checkpoint ?? config.checkpoint).trim()
  if (preset === undefined && checkpoint === '') {
    return { ok: false, files: [], detail: '还没有选择模型：到「设置 → ComfyUI」读取模型并选一个默认 checkpoint，或在生图页模型下拉里选「本地 · ...」' }
  }
  if (preset !== undefined && preset.workflow === 'flux2-klein-4b' && options.inputImage !== undefined) {
    return { ok: false, files: [], detail: 'FLUX.2 Klein 4B 目前只支持文生图：要带参考图请改选「SD1.5 + LCM（生图页本地模型）」或云端模型' }
  }
  const modelRef = preset !== undefined ? preset.modelId : checkpoint
  const seed = clampInt(options.seed, Math.floor(Math.random() * 1_000_000_000), 0, 0xFFFFFFFF)
  const timeoutMs = clampInt(options.timeoutMs, preset?.workflow === 'flux2-klein-4b' ? 20 * 60 * 1000 : 10 * 60 * 1000, 10_000, 30 * 60 * 1000)
  try {
    let inputImage: string | undefined
    if (options.inputImage !== undefined) {
      inputImage = await comfyUploadImage(config, options.inputImage.data, options.inputImage.filename)
    }
    let workflow: Record<string, unknown>
    if (preset !== undefined && preset.workflow === 'sd15-lcm') {
      workflow = buildLcmWorkflow({
        checkpoint: presetFileName(preset, 'checkpoints'),
        lora: presetFileName(preset, 'loras'),
        prompt,
        negative: options.negative,
        seed,
        steps: options.steps,
        cfg: options.cfg,
        sampler: options.sampler,
        scheduler: options.scheduler,
        width: options.width,
        height: options.height,
        denoise: options.denoise,
        inputImage,
      })
    } else if (preset !== undefined && preset.workflow === 'flux2-klein-4b') {
      workflow = buildFlux2Workflow({
        unet: presetFileName(preset, 'diffusion_models'),
        textEncoder: presetFileName(preset, 'text_encoders'),
        vae: presetFileName(preset, 'vae'),
        prompt,
        negative: options.negative,
        seed,
        steps: options.steps,
        cfg: options.cfg,
        width: options.width,
        height: options.height,
      })
    } else {
      workflow = buildComfyWorkflow({
        checkpoint,
        prompt,
        negative: options.negative,
        seed,
        steps: options.steps,
        cfg: options.cfg,
        sampler: options.sampler,
        scheduler: options.scheduler,
        width: options.width,
        height: options.height,
        denoise: options.denoise,
        inputImage,
      })
    }

    const submit = await comfyFetch(config, '/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
    }, 60_000)
    if (!submit.ok) {
      return { ok: false, files: [], detail: `提交失败 HTTP ${submit.status}：${(await submit.text()).slice(0, 200)}`, seed, checkpoint: modelRef }
    }
    const submitted = await submit.json() as { prompt_id?: string; error?: unknown; node_errors?: unknown }
    const nodeErrors = submitted.node_errors
    if (nodeErrors !== null && nodeErrors !== undefined && typeof nodeErrors === 'object' && Object.keys(nodeErrors as object).length > 0) {
      return { ok: false, files: [], detail: `workflow 校验失败：${JSON.stringify(nodeErrors).slice(0, 300)}`, seed, checkpoint: modelRef }
    }
    const promptId = submitted.prompt_id ?? ''
    if (promptId === '') {
      return { ok: false, files: [], detail: `提交后没有 prompt_id：${JSON.stringify(submitted).slice(0, 200)}`, seed, checkpoint: modelRef }
    }

    // 轮询 /history/<id> 直到出现输出（或明确失败）
    const deadline = Date.now() + timeoutMs
    const dir = join(dataRoot(), 'agent', 'images')
    mkdirSync(dir, { recursive: true })
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 1500))
      let histResp: Response
      try {
        histResp = await comfyFetch(config, `/history/${encodeURIComponent(promptId)}`, {}, 30_000)
      } catch { continue }
      if (!histResp.ok) continue
      const history = await histResp.json() as Record<string, {
        outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }> }>
        status?: unknown
      }>
      const entry = history[promptId]
      if (entry === undefined) continue
      const outputs = entry.outputs ?? {}
      const images = Object.values(outputs).flatMap(output => output.images ?? [])
      if (images.length === 0) {
        const err = historyError(entry.status)
        if (err !== '') return { ok: false, files: [], detail: `ComfyUI 执行失败：${err}`, seed, checkpoint: modelRef }
        const statusStr = (entry.status as { status_str?: string; completed?: boolean } | undefined)?.status_str
        const completed = (entry.status as { completed?: boolean } | undefined)?.completed
        if (completed === true || statusStr === 'success') {
          return { ok: false, files: [], detail: 'ComfyUI 执行完成但没有返回图片（SaveImage 节点缺失或报错）', seed, checkpoint: modelRef }
        }
        continue
      }
      const files: string[] = []
      for (const image of images) {
        const rawExt = extname(image.filename || '').toLowerCase()
        const ext = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(rawExt) ? rawExt : '.png'
        const viewUrl = `/view?filename=${encodeURIComponent(image.filename)}&subfolder=${encodeURIComponent(image.subfolder ?? '')}&type=${encodeURIComponent(image.type ?? 'output')}`
        try {
          const viewResp = await comfyFetch(config, viewUrl, {}, 120_000)
          if (!viewResp.ok) continue
          const buffer = Buffer.from(await viewResp.arrayBuffer())
          if (buffer.length === 0) continue
          const target = join(dir, `comfy-${Date.now().toString(36)}-${files.length}${ext}`)
          writeFileSync(target, buffer)
          files.push(target)
        } catch { /* 单张下载失败继续试下一张 */ }
      }
      if (files.length > 0) {
        return { ok: true, files, detail: `${files.length} 张已保存`, seed, checkpoint: modelRef }
      }
      return { ok: false, files: [], detail: 'ComfyUI 返回了图片清单，但下载图片失败（检查地址/令牌与网络）', seed, checkpoint: modelRef }
    }
    return { ok: false, files: [], detail: `等待 ComfyUI 出图超时（${Math.round(timeoutMs / 1000)} 秒）——可到 ComfyUI 界面看队列/显存是否卡住`, seed, checkpoint: modelRef }
  } catch (error) {
    return { ok: false, files: [], detail: error instanceof Error ? error.message : String(error), seed, checkpoint: modelRef }
  }
}

/** 功能是否已配置（面板据此显示"未配置/可用"）。 */
export function comfyConfigured(config: ComfyConfig): boolean {
  return config.baseUrl !== '' && existsSync(comfyConfigPath())
}
