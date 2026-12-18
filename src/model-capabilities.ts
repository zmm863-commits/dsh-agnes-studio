/**
 * 视频模型能力表（1.4.0 E1）。
 *
 * 【为什么单独成文件】这张表同时被 Host 路由（GET /agnes-studio/api/capabilities/models）
 * 和客户端读取，所以**不能依赖任何 Node 内置模块**（客户端 bundle 里没有 fs / zlib）。
 * 纯数据 + 纯函数，两端 bundle 各自打进自己那一半即可。
 *
 * 【取值原则：宁保守、不编造】
 *  - 有源码/调研依据的写清楚依据（见每个模型的 note）；
 *  - 拿不准的字段直接省略（undefined = 本表不做断言，校验时跳过这一项），
 *    而不是随手填一个看起来合理的值 —— 错误的限制会把本来能用的请求拦在本地；
 *  - 厂商能力会随账号/版本/地区变化，最终以厂商文档与上游实际报错为准。
 *
 * 【nativeAudio 的口径】只有模型本身能出带音轨的视频（原生音频/音效）才为 true；
 * 需要另配 TTS 或 BGM 的模型为 false。
 */
export interface ModelCapability {
  /** 支持的最长时长（秒）。 */
  maxSeconds: number
  /**
   * 支持的最短时长（秒）。
   * 1.4.0 新增的可选字段：接口最初只要求 maxSeconds，但「4–12s」这种区间需要下界
   * 才能校验，故补成可选字段；缺省时校验只检查上限。
   */
  minSeconds?: number
  /** 支持的分辨率档（如 `720P`）；省略表示本表不对尺寸档做断言。 */
  sizes?: string[]
  /** 支持的画幅比例（如 `16:9`）；省略表示不对比例做断言。 */
  ratios?: string[]
  /** 支持的生成模式；省略表示不对模式做断言。 */
  modes?: ('text' | 'keyframe' | 'reference')[]
  /** 是否支持原生音频（视频自带音轨）。 */
  nativeAudio?: boolean
  /** reference 模式最多可带多少张参考图；省略表示未知。 */
  maxRefs?: number
  /** 依据/备注（给人看的，不参与校验）。 */
  note?: string
}

/** Agnes 视频 2.5 系列共用口径（4–12s、三模式、无原生音频；依据来自面板与工具现有的参数分支）。 */
const AGNES_25: ModelCapability = {
  minSeconds: 4,
  maxSeconds: 12,
  sizes: ['720P', '1080P'],
  ratios: ['16:9', '9:16', '1:1'],
  modes: ['text', 'keyframe', 'reference'],
  nativeAudio: false,
  note: 'Agnes 视频 2.5：4–12 秒，text/keyframe/reference 三模式；无原生音频轨（需后期配音/BGM）。分辨率按工具与面板既有口径列 720P/1080P。以厂商实际返回为准。',
}

export const MODEL_CAPABILITIES: Record<string, ModelCapability> = {
  'agnes-video-2.5-flash': { ...AGNES_25 },
  'agnes-video-2.5': { ...AGNES_25 },
  // 老版 Agnes 视频：调研范围把它与 2.5 同列（4–12s、三模式、无原生音频）。
  // 更老部署若只支持 text，会在上游报错；本表不额外收紧，免得误伤仍在用的 2.5 同源接口。
  'agnes-video-v2.0': {
    ...AGNES_25,
    note: 'Agnes 视频 v2.0：按 2.5 同口径（4–12 秒、text/keyframe/reference、无原生音频）登记；老版本实际支持面以厂商为准。',
  },

  // MiniMax H3：面板/Host 的 H3 分支只透传 duration（缺省 5）、resolution（缺省 768P）、
  // ratio（缺省 16:9），并可带首尾帧；未发现音频参数。公开资料常见 6–10 秒，取上限 10 秒。
  'MiniMax-H3': {
    minSeconds: 4,
    maxSeconds: 10,
    sizes: ['768P'],
    ratios: ['16:9'],
    modes: ['text', 'keyframe'],
    nativeAudio: false,
    note: 'MiniMax H3：源码分支透传 duration=5 / resolution=768P / ratio=16:9 与首尾帧；公开资料常见 6–10 秒。保守只列 768P 与 16:9，以厂商为准。',
  },
  // 上一代 MiniMax 视频：公开资料常见 6 秒、720P、16:9；保守只声明文生视频。
  'minimax-video-01': {
    minSeconds: 4,
    maxSeconds: 6,
    sizes: ['720P'],
    ratios: ['16:9'],
    modes: ['text'],
    nativeAudio: false,
    note: 'MiniMax Video 01：公开资料常见 6 秒 / 720P / 16:9；未声明首尾帧与参考图能力，保守按文生视频处理。以厂商为准。',
  },
  // 豆包 Seaweed T2V：现有代码走「通用视频参数」路径，默认 num_frames=121 @ 24fps ≈ 5 秒。
  // 没有找到分辨率档的显式参数，故不声明 sizes / ratios；上限按 6 秒保守处理。
  'doubao-seaweed-t2v': {
    minSeconds: 4,
    maxSeconds: 6,
    modes: ['text'],
    nativeAudio: false,
    note: '豆包 Seaweed T2V：走通用视频参数路径（默认 121 帧 @ 24fps ≈ 5 秒）；分辨率档未知故不声明，按 4–6 秒保守处理。以字节官方文档为准。',
  },
  // Doubao Seedance 2.5：按本轮调研给出的能力登记（4–30s、480P/720P/1080P、原生音频、最多 50 张参考图）。
  // 模式含 text/keyframe/reference 是因为 maxRefs=50 明确指参考图模式；画幅比例未在调研条目中列出，故省略。
  'doubao-seedance-2.5': {
    minSeconds: 4,
    maxSeconds: 30,
    sizes: ['480P', '720P', '1080P'],
    modes: ['text', 'keyframe', 'reference'],
    nativeAudio: true,
    maxRefs: 50,
    note: 'Seedance 2.5：4–30 秒、480P/720P/1080P、原生音频、最多 50 张参考图（依据本轮调研条目）。画幅比例未列，故不做断言。以厂商为准。',
  },
  // 可灵 2.6：公开资料称有声（sound 开关）、5/10 秒、最高 1080P；这里保守列 5–10 秒。
  'kling-2.6': {
    minSeconds: 5,
    maxSeconds: 10,
    sizes: ['720P', '1080P'],
    ratios: ['16:9', '9:16', '1:1'],
    modes: ['text', 'keyframe'],
    nativeAudio: true,
    note: '可灵 2.6：按已知公开资料，支持 sound 开关（原生音频）、5/10 秒、最高 1080P，含文生与图生（keyframe）。以厂商为准。',
  },
}

/**
 * 按模型 id 查能力表（大小写不敏感、最长前缀优先）。
 *
 * 未知模型返回 undefined —— 调用方应理解为「没有可断言的能力表」，而不是「不支持」。
 * 前缀匹配是为了让 `doubao-seedance-2.5-pro` / `kling-2.6-turbo` 这类同族变体
 * 也能继承基础能力；最长前缀优先避免 `agnes-video-2.5` 抢走 `agnes-video-2.5-flash`。
 */
export function getModelCapabilities(modelId: string): ModelCapability | undefined {
  if (typeof modelId !== 'string') return undefined
  const id = modelId.trim().toLowerCase()
  if (id === '') return undefined
  const keys = Object.keys(MODEL_CAPABILITIES).sort((a, b) => b.length - a.length)
  for (const key of keys) {
    const lower = key.toLowerCase()
    if (id === lower || id.startsWith(lower)) return MODEL_CAPABILITIES[key]
  }
  return undefined
}

/** 视频提交参数（与各入口实际会传的字段一致）。 */
export interface VideoParamInput {
  seconds?: number | string
  size?: string
  ratio?: string
  mode?: string
  images?: unknown[]
  firstFrame?: unknown
  lastFrame?: unknown
}

/** 校验结果：errors 为空即通过。 */
export interface VideoParamValidation {
  ok: boolean
  errors: string[]
}

const VALID_MODES = ['text', 'keyframe', 'reference'] as const

function present(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim() !== ''
  return true
}

/**
 * 校验视频参数是否落在模型能力表声明的范围内。
 *
 * 设计口径：
 *  - 未知模型不拦（ok:true、无 errors）：能力表只对「已知模型」做断言，自定义/新模型
 *    交给上游判错，插件不替厂商收紧；
 *  - 能力表没声明的字段不校验（例如 Seedance 的 ratio）；
 *  - 模式缺省时按实际传参推断（带 firstFrame/lastFrame → keyframe，带 images → reference），
 *    据此检查模型是否支持该模式；
 *  - 返回的错误是给人和模型看的中文短句，不抛异常。
 */
export function validateVideoParams(modelId: string, params: VideoParamInput): VideoParamValidation {
  const errors: string[] = []
  const caps = getModelCapabilities(modelId)
  if (caps === undefined) return { ok: true, errors }

  const input = params ?? {}

  // ── 时长 ──────────────────────────────────────────────────────────────
  if (present(input.seconds)) {
    const raw = typeof input.seconds === 'number' ? input.seconds : Number(String(input.seconds).trim())
    if (!Number.isFinite(raw) || raw <= 0) {
      errors.push(`seconds 必须是正数（收到 ${String(input.seconds)}）`)
    } else {
      const min = caps.minSeconds ?? 1
      if (raw < min || raw > caps.maxSeconds) {
        errors.push(`${modelId} 支持 ${min}–${caps.maxSeconds} 秒，收到 ${raw} 秒`)
      }
    }
  }

  // ── 分辨率档 ──────────────────────────────────────────────────────────
  if (present(input.size) && Array.isArray(caps.sizes) && caps.sizes.length > 0) {
    const size = String(input.size).trim()
    const hit = caps.sizes.some(s => s.toLowerCase() === size.toLowerCase())
    if (!hit) errors.push(`${modelId} 不支持分辨率档「${size}」（可用：${caps.sizes.join(' / ')}）`)
  }

  // ── 画幅比例 ──────────────────────────────────────────────────────────
  if (present(input.ratio) && Array.isArray(caps.ratios) && caps.ratios.length > 0) {
    const ratio = String(input.ratio).trim()
    if (!caps.ratios.includes(ratio)) {
      errors.push(`${modelId} 不支持画幅比例「${ratio}」（可用：${caps.ratios.join(' / ')}）`)
    }
  }

  // ── 模式与关联字段 ────────────────────────────────────────────────────
  const explicitMode = present(input.mode) ? String(input.mode).trim() : undefined
  if (explicitMode !== undefined && !(VALID_MODES as readonly string[]).includes(explicitMode)) {
    errors.push(`未知 mode「${explicitMode}」（可用：text / keyframe / reference）`)
  }

  const hasFrames = present(input.firstFrame) || present(input.lastFrame)
  const hasImages = Array.isArray(input.images) && input.images.length > 0
  if (input.images !== undefined && input.images !== null && !Array.isArray(input.images)) {
    errors.push('images 必须是数组')
  }
  // 未显式给 mode 时按字段推断，避免「传了参考图却没写 mode」绕过能力检查
  const effectiveMode = explicitMode !== undefined && (VALID_MODES as readonly string[]).includes(explicitMode)
    ? explicitMode as 'text' | 'keyframe' | 'reference'
    : hasFrames
      ? 'keyframe'
      : hasImages
        ? 'reference'
        : 'text'

  if (
    explicitMode !== undefined
    && (VALID_MODES as readonly string[]).includes(explicitMode)
    && Array.isArray(caps.modes)
    && caps.modes.length > 0
    && !caps.modes.includes(effectiveMode)
  ) {
    errors.push(`${modelId} 不支持 mode=${effectiveMode}（可用：${caps.modes.join(' / ')}）`)
  } else if (
    explicitMode === undefined
    && effectiveMode !== 'text'
    && Array.isArray(caps.modes)
    && caps.modes.length > 0
    && !caps.modes.includes(effectiveMode)
  ) {
    // 没写 mode 但字段已经决定了模式：同样要检查
    errors.push(`${modelId} 不支持 ${effectiveMode} 模式（可用：${caps.modes.join(' / ')}）`)
  }

  if (effectiveMode === 'keyframe' && !hasFrames) {
    errors.push('keyframe 模式需要 firstFrame 或 lastFrame（至少给一张首/尾帧）')
  }
  if (effectiveMode === 'reference' && !hasImages) {
    errors.push('reference 模式需要 images（至少一张参考图）')
  }

  // ── 参考图上限 ────────────────────────────────────────────────────────
  if (Array.isArray(input.images) && typeof caps.maxRefs === 'number' && input.images.length > caps.maxRefs) {
    errors.push(`${modelId} 最多支持 ${caps.maxRefs} 张参考图，收到 ${input.images.length} 张`)
  }
  return { ok: errors.length === 0, errors }
}

/** 该模型是否支持原生音频（未知模型按不支持处理）。 */
export function supportsNativeAudio(modelId: string): boolean {
  return getModelCapabilities(modelId)?.nativeAudio === true
}
