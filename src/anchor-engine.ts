/**
 * 数字人口播引擎（Host 端）—— 文稿 → 分段 → TTS 配音 → 画面 → 字幕 → 合成。
 *
 * 真实验证过的依赖：
 *  - MiMo TTS（mimo-v2.5-tts，POST /chat/completions，返回 base64 wav）——已实测
 *  - ffmpeg（拼接 / 字幕烧录 / 音画合成）——已实测
 *  - 中文 CJK 字体 —— 缺失时明确报错，绝不静默出豆腐块
 *
 * 画面三种模式：
 *  static  静态形象图：任意图片循环展示（最稳、最快，推荐）
 *  clip    视频素材：上传视频循环/裁剪到旁白长度
 *  ai      AI 生成画面：用 Agnes 文生视频生成一段背景片，再循环铺满旁白
 */

import { randomUUID } from 'node:crypto'
import { checkOutboundUrl } from './http-guard.js'
import { writeFileSync, existsSync, statSync, readFileSync, readdirSync, mkdirSync } from 'node:fs'
import { join, basename, resolve, extname } from 'node:path'
import { modelFor } from './model-defaults.js'
import {
  anchorDir, probeMedia, concatAudio, concatVideos, muxNarration, imageToVideo,
  buildSrt, findCjkFont, ffmpeg, ffmpegStatus, dataRoot,
} from './ffmpeg.js'
import { synthesizeTts, type TtsHost, type TtsWord } from './tts-engine.js'
import { renderMixTrack } from './audio-mix.js'
import { resolveMusicRel } from './music-engine.js'
import { runLipsync } from './lipsync-engine.js'

// ─── 类型 ───────────────────────────────────────────────────────────────────

export type AnchorStatus = 'pending' | 'tts' | 'visual' | 'muxing' | 'completed' | 'failed' | 'stopped'
export type VisualMode = 'static' | 'clip' | 'ai'

export interface AnchorSegment {
  index: number
  text: string
  audioFile?: string
  /** 对口型生成的该段说话视频（开启 lipsync 时）。 */
  videoFile?: string
  /** TTS 返回的词级时间戳（provider 支持时）。 */
  words?: TtsWord[]
  start: number
  end: number
  duration: number
  status: 'pending' | 'done' | 'failed'
  error?: string
}

export interface AnchorTask {
  anchor_id: string
  text: string
  mode: VisualMode
  status: AnchorStatus
  message: string
  voice: string
  min_seg_sec: number
  burn_subtitles: boolean
  image_path?: string
  clip_path?: string
  ai_prompt?: string
  /** AI 模式：true = 每段台词各生成一段画面；false = 生成一段背景循环铺满 */
  ai_per_segment?: boolean
  segments: AnchorSegment[]
  total_duration: number
  final_file?: string
  error?: string
  created_at: number
  updated_at: number

  // ── 1.4.0 C1/C2/C4/C7 ──
  /** TTS provider：mimo / minimax / edge（默认 mimo）。 */
  tts_provider?: 'mimo' | 'minimax' | 'edge'
  /** 口播语言（用于选音色 / language_boost）。 */
  language?: string
  /** 覆盖默认口播风格提示词。 */
  style_prompt?: string
  /** 语速倍率（0.5~2，默认 1）。 */
  speech_rate?: number
  /** 音高（MiniMax -12~12 / Edge 百分比换算）。 */
  pitch?: number
  /** 情绪（MiniMax 支持 emotion）。 */
  emotion?: string
  /** 段间停顿（毫秒，默认 250）。 */
  pause_ms?: number
  /** 句末留白（秒，默认 0）。 */
  reaction_tail?: number
  // 混音总线（C1）
  bgm_file?: string
  bgm_volume?: number
  bgm_loop?: boolean
  bgm_fade_in?: number
  bgm_fade_out?: number
  bgm_ducking?: number
  loudness_target?: number
  // 对口型（C7）
  lipsync?: boolean
  lipsync_provider?: 'wan' | 'sync'
  /** 公网可访问的图片/视频/音频 URL（对口型外部服务需要；本机文件读不到）。 */
  lipsync_image_url?: string
  lipsync_video_url?: string
  /** 素材的原始公网 URL（若上传时给的是 URL，则记录在此供对口型复用）。 */
  image_url?: string
  clip_url?: string
}

/** Host capabilities injected by index.ts. */
export interface AnchorHost {
  /** Resolve the TTS credential (MiMo). */
  resolveTtsKey(): Promise<string>
  /** Call a vendor API (used for AI visuals). */
  call(vendor: string, endpoint: string, opts?: {
    method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number
  }): Promise<any>
  /** 可选（1.4.0）：通用凭据读取（MiniMax / 对口型 Key 等）；index.ts 接入后更完整。 */
  resolveCredential?(name: string, envName: string): Promise<string>
  /** 可选（1.4.0）：解析厂商 Key（MiniMax / Qwen 等）。 */
  resolveKey?(vendor: string): Promise<string>
  /**
   * 可选（1.4.0）：把本机文件发布成公网可访问 URL（对口型需要）。
   * 宿主没有公网文件服务时不要提供，口播会在开启 lipsync 时明确失败。
   */
  publishLocalFile?(absPath: string): Promise<string>
}

// ─── 存储 ───────────────────────────────────────────────────────────────────

const anchorTasks = new Map<string, AnchorTask>()
const runningAnchors = new Set<string>()

function taskPath(id: string): string {
  const dir = anchorDir(id)
  return join(dir, 'task.json')
}

function save(task: AnchorTask): void {
  task.updated_at = Date.now()
  anchorTasks.set(task.anchor_id, task)
  try { writeFileSync(taskPath(task.anchor_id), JSON.stringify(task, null, 2), 'utf8') } catch {}
}

function load(id: string): AnchorTask | null {
  try {
    const p = taskPath(id)
    return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as AnchorTask : null
  } catch { return null }
}

function setStatus(task: AnchorTask, status: AnchorStatus, message: string): void {
  task.status = status
  task.message = message
  save(task)
}

// ─── 文稿分段 ───────────────────────────────────────────────────────────────

/** Rough Chinese speech rate used to estimate how long a segment will take. */
const CHARS_PER_SEC = 4.2

/**
 * Split narration into subtitle-sized segments.
 * Splits on sentence punctuation, then merges fragments that are too short and
 * splits any segment that is too long — so subtitles stay readable and each
 * TTS call stays small.
 */
export function segmentText(text: string, minSegSec: number): string[] {
  const clean = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (!clean) return []

  const rough = clean
    .split(/(?<=[。！？!?；;])|\n+/)
    .map(s => s.trim())
    .filter(Boolean)

  const minChars = Math.max(6, Math.round(minSegSec * CHARS_PER_SEC))
  const maxChars = 60

  const merged: string[] = []
  for (const piece of rough) {
    const last = merged[merged.length - 1]
    if (last !== undefined && last.length < minChars && (last + piece).length <= maxChars) {
      merged[merged.length - 1] = last + piece
    } else {
      merged.push(piece)
    }
  }

  // Split anything still too long, preferring comma boundaries.
  const out: string[] = []
  for (const seg of merged) {
    if (seg.length <= maxChars) { out.push(seg); continue }
    const parts = seg.split(/(?<=[，,、])/).map(s => s.trim()).filter(Boolean)
    let buf = ''
    for (const p of parts) {
      if ((buf + p).length > maxChars && buf) { out.push(buf); buf = p }
      else buf += p
    }
    if (buf) out.push(buf)
  }
  return out.filter(s => s.trim() !== '')
}

// ─── TTS 适配（1.4.0：统一走 tts-engine）──────────────────────────────────

const MIMO_DEFAULT_URL = 'https://api.xiaomimimo.com/v1'
const MIMO_TOKEN_PLAN_URL = 'https://token-plan-cn.xiaomimimo.com/v1'

/** MiMo routes Token-Plan keys (`tp-`) to a different cluster base URL. */
export function mimoBaseUrl(apiKey: string): string {
  return String(apiKey || '').trim().startsWith('tp-') ? MIMO_TOKEN_PLAN_URL : MIMO_DEFAULT_URL
}

/** 把 AnchorHost 适配成 tts-engine 需要的形态。 */
function anchorTtsHost(host: AnchorHost): TtsHost {
  return {
    resolveCredential: async (name: string, envName: string) => {
      if (host.resolveCredential) return host.resolveCredential(name, envName)
      if (name === 'mimo-tts' || envName === 'MIMO_API_KEY') return host.resolveTtsKey()
      if (envName === 'MINIMAX_API_KEY' && host.resolveKey) return host.resolveKey('minimax')
      const ambient = process.env[envName]
      if (ambient && ambient.length > 0) return ambient
      throw new Error(`未配置 ${envName}：请在 DSH 设置里的模型页填入，或在本机 .env 写入 ${envName}=...。`)
    },
    resolveKey: host.resolveKey,
    call: host.call,
  }
}

/** 统一 TTS 合成一段旁白，落到 anchor 目录。 */
async function synthesizeSegment(
  host: AnchorHost,
  task: AnchorTask,
  seg: AnchorSegment,
  outBase: string,
): Promise<{ ok: boolean; error?: string; file?: string; words?: TtsWord[]; mime?: string }> {
  const provider = task.tts_provider || 'mimo'
  const stylePrompt = task.style_prompt
  const result = await synthesizeTts(anchorTtsHost(host), {
    provider,
    voice: task.voice,
    text: seg.text,
    speed: task.speech_rate,
    pitch: task.pitch,
    emotion: task.emotion,
    stylePrompt,
    language: task.language,
    timeoutMs: 180_000,
  })
  if (!result.ok || !result.audio) return { ok: false, error: result.error || 'TTS 失败' }
  const ext = (result.mime || '').includes('wav') ? '.wav' : '.mp3'
  const file = outBase + ext
  writeFileSync(file, result.audio)
  return { ok: true, file, words: result.words, mime: result.mime }
}

/** 把上传的 BGM（dataUrl / 曲库 rel / 远程 URL）落到 anchor 目录。 */
async function materializeAnchorBgm(
  input: unknown,
  dir: string,
): Promise<{ ok: boolean; file?: string; error?: string }> {
  try {
    if (input === undefined || input === null || input === '') return { ok: false, error: '没有提供 BGM' }
    let sourceKind: 'data' | 'rel' | 'url' = 'data'
    let value = ''
    if (typeof input === 'string') {
      value = input.trim()
      if (/^https?:\/\//i.test(value)) sourceKind = 'url'
      else if (!value.startsWith('data:')) sourceKind = 'rel'
    } else if (typeof input === 'object') {
      const obj = input as Record<string, unknown>
      if (typeof obj.dataUrl === 'string') { value = obj.dataUrl; sourceKind = 'data' }
      else if (typeof obj.rel === 'string') { value = obj.rel; sourceKind = 'rel' }
      else if (typeof obj.url === 'string') { value = obj.url; sourceKind = 'url' }
      else if (typeof obj.value === 'string') {
        value = obj.value
        if (/^https?:\/\//i.test(value)) sourceKind = 'url'
        else if (!value.startsWith('data:')) sourceKind = 'rel'
      }
    }
    if (value === '') return { ok: false, error: 'BGM 参数为空' }
    const stamp = Date.now()
    if (sourceKind === 'data') {
      const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(value)
      if (!m) return { ok: false, error: 'BGM 的 dataUrl 格式不正确' }
      const mime = (m[1] || 'audio/mpeg').toLowerCase()
      if (!mime.startsWith('audio/') && mime !== 'application/octet-stream') {
        return { ok: false, error: `BGM 只支持音频，收到 ${mime}` }
      }
      const buf = m[2] ? Buffer.from(m[3] ?? '', 'base64') : Buffer.from(decodeURIComponent(m[3] ?? ''), 'binary')
      if (buf.length === 0) return { ok: false, error: 'BGM 内容为空' }
      if (buf.length > 100 * 1024 * 1024) return { ok: false, error: 'BGM 过大（上限 100 MB）' }
      const ext = mime.includes('wav') ? '.wav' : mime.includes('mpeg') || mime.includes('mp3') ? '.mp3'
        : mime.includes('m4a') || mime.includes('mp4') ? '.m4a' : mime.includes('ogg') ? '.ogg' : '.mp3'
      const file = join(dir, `bgm-${stamp}${ext}`)
      writeFileSync(file, buf)
      return { ok: true, file }
    }
    if (sourceKind === 'rel') {
      const abs = resolveMusicRel(value)
      if (!abs) return { ok: false, error: `曲库里找不到该 BGM：${value}` }
      const ext = extname(abs).toLowerCase() || '.mp3'
      const file = join(dir, `bgm-${stamp}${ext}`)
      writeFileSync(file, readFileSync(abs))
      return { ok: true, file }
    }
    const guarded = checkOutboundUrl(value)
    if (!guarded.ok) return { ok: false, error: `BGM 地址被拒绝：${guarded.reason}` }
    const r = await fetch(guarded.url.href)
    if (!r.ok) return { ok: false, error: `下载 BGM 失败 HTTP ${r.status}` }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length === 0) return { ok: false, error: '下载的 BGM 为空' }
    const ext = extname(guarded.url.pathname).toLowerCase()
    const file = join(dir, `bgm-${stamp}${['.mp3', '.wav', '.m4a', '.ogg', '.flac'].includes(ext) ? ext : '.mp3'}`)
    writeFileSync(file, buf)
    return { ok: true, file }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 解析 provider / voice：支持 `provider` 字段、`provider:voice` 前缀与 voice_profiles。 */
function resolveAnchorVoice(body: any): {
  provider: 'mimo' | 'minimax' | 'edge'
  voice: string
  language?: string
  stylePrompt?: string
  speed?: number
  pitch?: number
  emotion?: string
} {
  let provider = String(body?.provider ?? '').trim().toLowerCase()
  let voice = typeof body?.voice === 'string' && body.voice ? body.voice : 'mimo_default'
  let profile: Record<string, unknown> | undefined
  if (body?.voice_profile && typeof body.voice_profile === 'object') {
    profile = body.voice_profile as Record<string, unknown>
  } else if (body?.voice_profiles && typeof body.voice_profiles === 'object') {
    const map = body.voice_profiles as Record<string, unknown>
    // 口播没有角色表：优先用 voice 名命中的那一项，否则取第一条声线档案
    const hit = typeof body.voice === 'string' ? map[String(body.voice)] : undefined
    const first = hit ?? Object.values(map).find(v => v && typeof v === 'object')
    if (first && typeof first === 'object') profile = first as Record<string, unknown>
  }
  if (voice.includes(':')) {
    const [prefix, ...rest] = voice.split(':')
    if (['mimo', 'minimax', 'edge'].includes(String(prefix).toLowerCase())) {
      provider = String(prefix).toLowerCase()
      voice = rest.join(':') || (provider === 'mimo' ? 'mimo_default' : provider === 'edge' ? 'zh-CN-XiaoxiaoNeural' : 'male-qn-qingse')
    }
  }
  if (profile) {
    const pp = String(profile.provider ?? '').trim().toLowerCase()
    if (['mimo', 'minimax', 'edge'].includes(pp)) provider = pp
    const vid = profile.voice_id ?? profile.voiceId ?? profile.voice
    if (typeof vid === 'string' && vid.trim() !== '') voice = vid.trim()
  }
  if (provider === '') provider = 'mimo'
  if (!['mimo', 'minimax', 'edge'].includes(provider)) provider = 'mimo'
  if (provider !== 'mimo' && voice === 'mimo_default') {
    voice = provider === 'edge' ? 'zh-CN-XiaoxiaoNeural' : 'male-qn-qingse'
  }
  if (provider === 'mimo' && !voice) voice = 'mimo_default'
  const num = (v: unknown): number | undefined => {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return {
    provider: provider as 'mimo' | 'minimax' | 'edge',
    voice,
    language: typeof (profile?.language ?? body?.language) === 'string' ? String(profile?.language ?? body?.language) : undefined,
    stylePrompt: typeof (profile?.style_prompt ?? profile?.stylePrompt ?? body?.style_prompt ?? body?.stylePrompt) === 'string'
      ? String(profile?.style_prompt ?? profile?.stylePrompt ?? body?.style_prompt ?? body?.stylePrompt) : undefined,
    speed: num(profile?.speed ?? body?.speech_rate ?? body?.speed),
    pitch: num(profile?.pitch ?? body?.pitch),
    emotion: typeof (profile?.emotion ?? body?.emotion) === 'string' ? String(profile?.emotion ?? body?.emotion) : undefined,
  }
}

// ─── 素材获取 ───────────────────────────────────────────────────────────────

/**
 * Materialise a client-supplied image/video into a local file.
 * Accepts data URLs (uploaded files) or http(s) URLs (generated assets).
 */
async function materialize(
  input: { kind: 'data' | 'url'; value: string },
  destWithoutExt: string,
): Promise<{ ok: boolean; file?: string; error?: string }> {
  try {
    if (input.kind === 'data') {
      const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(input.value)
      if (!m) return { ok: false, error: '无法解析上传的素材（data URL 格式错误）' }
      const mime = m[1] || 'application/octet-stream'
      const isB64 = Boolean(m[2])
      const ext = mime.includes('png') ? '.png'
        : mime.includes('jpeg') || mime.includes('jpg') ? '.jpg'
        : mime.includes('webp') ? '.webp'
        : mime.includes('quicktime') || mime.includes('mov') ? '.mov'
        : mime.includes('webm') ? '.webm'
        : mime.includes('video/mp4') ? '.mp4'
        : '.bin'
      const file = destWithoutExt + ext
      const buf = isB64
        ? Buffer.from(m[3], 'base64')
        : Buffer.from(decodeURIComponent(m[3]), 'binary')
      if (buf.length === 0) return { ok: false, error: '上传素材为空' }
      writeFileSync(file, buf)
      return { ok: true, file }
    }
    // 本机路径：直接读，不用先转 data URL（否则 fetch 会报 "Failed to parse URL"）
    if (!/^https?:\/\//i.test(input.value)) {
      const source = input.value
      if (!existsSync(source)) return { ok: false, error: `找不到素材文件：${source}` }
      const extMatch = /\.([a-z0-9]+)$/i.exec(source)
      const ext = extMatch === null ? '.bin' : `.${extMatch[1].toLowerCase()}`
      const file = destWithoutExt + ext
      writeFileSync(file, readFileSync(source))
      return { ok: true, file }
    }
    // 安全：此前接受任意 http(s) URL，可被用来打本机/内网/云元数据（SSRF）
    const guarded = checkOutboundUrl(input.value)
    if (!guarded.ok) return { ok: false, error: `素材地址被拒绝：${guarded.reason}` }
    const r = await fetch(guarded.url.href)
    if (!r.ok) return { ok: false, error: `下载素材失败 HTTP ${r.status}` }
    const buf = Buffer.from(await r.arrayBuffer())
    const lower = input.value.toLowerCase()
    const ext = lower.includes('.png') ? '.png'
      : lower.includes('.jpg') || lower.includes('.jpeg') ? '.jpg'
      : lower.includes('.webp') ? '.webp'
      : lower.includes('.mov') ? '.mov'
      : lower.includes('.webm') ? '.webm'
      : lower.includes('.mp4') ? '.mp4'
      : '.bin'
    const file = destWithoutExt + ext
    writeFileSync(file, buf)
    return { ok: true, file }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// ─── AI 画面 ────────────────────────────────────────────────────────────────

/** Generate one background video with Agnes (verified submit → poll → url). */
async function generateAiVisual(
  prompt: string, host: AnchorHost, seconds = 5,
): Promise<{ ok: boolean; url?: string; error?: string }> {
  try {
    const submitted = await host.call('agnes', '/v1/videos', {
      method: 'POST',
      body: { model: modelFor('video'), prompt, mode: 'text', seconds: String(seconds), size: '720P' },
      timeoutMs: 120_000,
    })
    const id = String(submitted?.video_id || submitted?.id || '')
    if (!id) return { ok: false, error: 'AI 画面：视频接口未返回任务 ID' }
    const deadline = Date.now() + 20 * 60_000
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 8000))
      const st = await host.call('agnes', `/v1/videos/${encodeURIComponent(id)}`, { method: 'GET', timeoutMs: 60_000 })
      const status = String(st?.status ?? '')
      if (status === 'completed') {
        const url = String(st?.metadata?.url || st?.url || '')
        return url ? { ok: true, url } : { ok: false, error: 'AI 画面：完成但无地址' }
      }
      if (status === 'failed') return { ok: false, error: `AI 画面生成失败：${st?.error?.message || ''}` }
    }
    return { ok: false, error: 'AI 画面生成超时' }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// ─── 主流程 ─────────────────────────────────────────────────────────────────

/**
 * Run the talking-avatar pipeline.
 * Every stage reports progress so the panel can show where it is.
 */
async function runAnchor(task: AnchorTask, host: AnchorHost): Promise<void> {
  const dir = anchorDir(task.anchor_id)
  try {
    // ── 1) TTS ──────────────────────────────────────────────────────────
    setStatus(task, 'tts', '正在合成配音...')
    const pauseRaw = Number(task.pause_ms)
    const pauseMs = Number.isFinite(pauseRaw) && pauseRaw >= 0 ? pauseRaw : 250
    const tailRaw = Number(task.reaction_tail)
    const tailSec = Number.isFinite(tailRaw) && tailRaw > 0 ? Math.min(10, tailRaw) : 0
    const gapSec = pauseMs / 1000 + tailSec
    const lipsyncProvider = task.lipsync_provider || (task.mode === 'static' ? 'wan' : 'sync')
    const lipsyncVideos: string[] = []
    let publishedImageUrl: string | undefined = task.lipsync_image_url || task.image_url
    let publishedVideoUrl: string | undefined = task.lipsync_video_url || task.clip_url

    // 对口型素材 URL 解析：优先已有公网 URL，其次宿主提供的发布钩子
    if (task.lipsync) {
      if (!publishedImageUrl && task.image_path && host.publishLocalFile) {
        try { publishedImageUrl = await host.publishLocalFile(task.image_path) } catch { /* 下面统一报错 */ }
      }
      if (!publishedVideoUrl && task.clip_path && host.publishLocalFile) {
        try { publishedVideoUrl = await host.publishLocalFile(task.clip_path) } catch { /* 下面统一报错 */ }
      }
    }

    let cursor = 0
    for (const seg of task.segments) {
      if (task.status === 'stopped') return
      const outBase = join(dir, `seg-${seg.index}`)
      const r = await synthesizeSegment(host, task, seg, outBase)
      if (!r.ok || !r.file) {
        seg.status = 'failed'
        seg.error = r.error
        save(task)
        setStatus(task, 'failed', `第 ${seg.index + 1} 段配音失败：${r.error}`)
        return
      }
      const probe = await probeMedia(r.file)
      seg.audioFile = r.file
      seg.duration = probe.ok ? probe.duration : Math.max(1, seg.text.length / CHARS_PER_SEC)
      seg.start = cursor
      seg.end = cursor + seg.duration
      seg.status = 'done'
      if (r.words && r.words.length > 0) seg.words = r.words

      // C7：每段 TTS 后按需生成说话视频；开启后失败必须明确失败，不静默降级
      if (task.lipsync) {
        setStatus(task, 'tts', `正在生成第 ${seg.index + 1}/${task.segments.length} 段对口型画面...`)
        let audioUrl: string | undefined
        if (host.publishLocalFile) {
          try { audioUrl = await host.publishLocalFile(r.file) } catch { /* 没发布成功就按缺少 URL 报错 */ }
        }
        const lip = await runLipsync(
          { resolveCredential: host.resolveCredential, resolveKey: host.resolveKey },
          {
            provider: lipsyncProvider,
            destFile: join(dir, `lipsync-seg-${seg.index}.mp4`),
            imageUrl: publishedImageUrl,
            videoUrl: publishedVideoUrl,
            audioUrl,
          },
        )
        if (!lip.ok || !lip.file) {
          const msg = lip.error || '对口型生成失败'
          seg.status = 'failed'
          seg.error = msg
          task.error = msg
          save(task)
          setStatus(task, 'failed', `第 ${seg.index + 1} 段对口型失败：${msg}`)
          return
        }
        seg.videoFile = lip.file
        lipsyncVideos.push(lip.file)
        setStatus(task, 'tts', `配音 ${task.segments.filter(s => s.status === 'done').length}/${task.segments.length}`)
      }
      cursor = seg.end + gapSec            // 可配置段间停顿 + 句末留白
      save(task)
      if (!task.lipsync) {
        task.message = `配音 ${task.segments.filter(s => s.status === 'done').length}/${task.segments.length}`
      }
    }
    const narrationExpected = Math.max(0.5, cursor - gapSec)
    task.total_duration = narrationExpected
    save(task)

    // ── 2) audio track（拼接 + C1 混音总线：BGM 循环/淡入淡出/侧链/响度）──
    setStatus(task, 'visual', '正在拼接音轨...')
    const audioOut = join(dir, 'narration.wav')
    const gapMs = Math.round(pauseMs + tailSec * 1000)
    const audioRes = await concatAudio(
      task.segments.map(s => ({ file: s.audioFile!, silenceAfterMs: gapMs })),
      audioOut,
    )
    if (!audioRes.ok) { setStatus(task, 'failed', `音轨拼接失败：${audioRes.error}`); return }

    // 混音总线：即使没有 BGM 也过一遍 alimiter + 两遍 loudnorm（目标默认 -14 LUFS）
    let mixedAudio = audioOut
    const narrationProbe = await probeMedia(audioOut)
    const narrationDur = narrationProbe.ok && narrationProbe.duration > 0 ? narrationProbe.duration : narrationExpected
    const bgmAbs = task.bgm_file && existsSync(task.bgm_file) ? task.bgm_file : ''
    if (task.bgm_file && !bgmAbs) {
      setStatus(task, 'failed', `BGM 文件不存在：${task.bgm_file}`); return
    }
    const mixedPath = join(dir, 'narration-mix.m4a')
    const mix = await renderMixTrack({
      durationSec: narrationDur,
      voice: [{ file: audioOut, delayMs: 0 }],
      bgm: bgmAbs
        ? {
            file: bgmAbs,
            volume: task.bgm_volume ?? 0.4,
            loop: task.bgm_loop !== false,
            fadeIn: task.bgm_fade_in,
            fadeOut: task.bgm_fade_out,
            ducking: task.bgm_ducking ?? 0.4,
          }
        : undefined,
      loudnessTarget: task.loudness_target === undefined ? -14 : task.loudness_target,
      output: mixedPath,
    })
    if (!mix.ok || !mix.file) {
      setStatus(task, 'failed', `音轨混音失败：${mix.error || '未知原因'}`); return
    }
    mixedAudio = mix.file
    const mixProbe = await probeMedia(mixedAudio)
    task.total_duration = mixProbe.ok && mixProbe.duration > 0 ? mixProbe.duration : narrationDur
    save(task)

    // ── 3) visual track ────────────────────────────────────────────────
    setStatus(task, 'visual', '正在生成画面...')
    const visualOut = join(dir, 'visual.mp4')
    const duration = Math.max(1, task.total_duration)

    let visualInput = ''
    if (task.lipsync) {
      if (lipsyncVideos.length === 0) { setStatus(task, 'failed', '对口型未产出任何视频片段'); return }
      const concatRes = await concatVideos(lipsyncVideos, visualOut)
      if (!concatRes.ok) { setStatus(task, 'failed', `对口型视频拼接失败：${concatRes.error}`); return }
      visualInput = visualOut
    } else if (task.mode === 'static') {
      if (!task.image_path || !existsSync(task.image_path)) {
        setStatus(task, 'failed', '静态形象图模式下缺少图片素材'); return
      }
      const r = await imageToVideo(task.image_path, visualOut, duration)
      if (!r.ok) { setStatus(task, 'failed', `画面生成失败：${r.error}`); return }
      visualInput = visualOut
    } else if (task.mode === 'clip') {
      if (!task.clip_path || !existsSync(task.clip_path)) {
        setStatus(task, 'failed', '视频素材模式下缺少视频素材'); return
      }
      // Loop the clip to cover the narration, then trim to length.
      const r = await ffmpeg([
        '-stream_loop', '-1', '-i', task.clip_path,
        '-t', String(duration),
        '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25',
        '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
        visualOut,
      ])
      if (!r.ok) { setStatus(task, 'failed', `画面生成失败：${r.error}`); return }
      visualInput = visualOut
    } else if (task.ai_per_segment) {
      // 逐段画面：每段台词单独生成一段 AI 视频，再按该段旁白时长铺满，
      // 最后拼接成与旁白逐段对齐的完整画面轨。
      const done = task.segments.filter(s => s.status === 'done')
      const pieceFiles: string[] = []
      let ok = true
      for (const [i, seg] of done.entries()) {
        // 画面时长 = 到下一段开始为止（含段间停顿），最后一段到总时长
        const nextStart = done[i + 1]?.start ?? duration
        const segDur = Math.max(1.5, nextStart - seg.start)
        setStatus(task, 'visual', `正在生成第 ${i + 1}/${done.length} 段画面（每段约 2-4 分钟）...`)

        // 用该段台词 + 可选风格提示词生成画面，使画面贴合当前这句
        const style = task.ai_prompt ? `${task.ai_prompt}。` : ''
        const prompt = `${style}${seg.text}`.slice(0, 500)
        const ai = await generateAiVisual(prompt, host, 5)
        if (!ai.ok || !ai.url) {
          ok = false
          setStatus(task, 'failed', `第 ${i + 1} 段 AI 画面失败：${ai.error}`)
          break
        }
        const raw = join(dir, `ai-seg-${seg.index}.mp4`)
        const dl = await fetch(ai.url)
        if (!dl.ok) {
          ok = false
          setStatus(task, 'failed', `第 ${i + 1} 段画面下载失败 HTTP ${dl.status}`)
          break
        }
        writeFileSync(raw, Buffer.from(await dl.arrayBuffer()))

        // 把这段画面循环/裁剪到该段旁白时长，并统一规格（拼接才安全）
        const piece = join(dir, `vis-seg-${seg.index}.mp4`)
        const r = await ffmpeg([
          '-stream_loop', '-1', '-i', raw,
          '-t', String(segDur),
          '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25',
          '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
          piece,
        ])
        if (!r.ok) {
          ok = false
          setStatus(task, 'failed', `第 ${i + 1} 段画面处理失败：${r.error}`)
          break
        }
        pieceFiles.push(piece)
      }
      if (!ok) return
      if (pieceFiles.length === 0) { setStatus(task, 'failed', '没有可用的画面片段'); return }

      const concatRes = await concatVideos(pieceFiles, visualOut)
      if (!concatRes.ok) { setStatus(task, 'failed', `画面拼接失败：${concatRes.error}`); return }
      visualInput = visualOut
    } else {
      // ai（整片背景）：生成一段背景片，循环铺满整条旁白
      const prompt = task.ai_prompt || 'cinematic background, soft lighting, no people'
      setStatus(task, 'visual', '正在用 AI 生成画面（约 2-4 分钟）...')
      const ai = await generateAiVisual(prompt, host, 5)
      if (!ai.ok || !ai.url) { setStatus(task, 'failed', `AI 画面失败：${ai.error}`); return }
      const raw = join(dir, 'ai-raw.mp4')
      const dl = await fetch(ai.url)
      if (!dl.ok) { setStatus(task, 'failed', `AI 画面下载失败 HTTP ${dl.status}`); return }
      writeFileSync(raw, Buffer.from(await dl.arrayBuffer()))
      const r = await ffmpeg([
        '-stream_loop', '-1', '-i', raw,
        '-t', String(duration),
        '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25',
        '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
        visualOut,
      ])
      if (!r.ok) { setStatus(task, 'failed', `画面生成失败：${r.error}`); return }
      visualInput = visualOut
    }

    // ── 4) subtitles + mux ─────────────────────────────────────────────
    setStatus(task, 'muxing', '正在合成最终视频...')
    let cues: Array<{ start: number; end: number; text: string }> | undefined
    if (task.burn_subtitles) {
      if (!findCjkFont()) {
        setStatus(task, 'failed', '缺少中文字体，无法烧录字幕（请安装中文字体或设置 AGNES_SUBTITLE_FONT）')
        return
      }
      cues = task.segments.filter(s => s.status === 'done').map(s => ({
        start: s.start, end: s.end, text: s.text,
      }))
      // Keep a downloadable SRT alongside the burned-in track.
      writeFileSync(join(dir, 'narration.srt'), buildSrt(cues), 'utf8')
    }

    const finalOut = join(dir, 'final.mp4')
    const mux = await muxNarration({
      visualInput, audioInput: mixedAudio, output: finalOut, cues,
    })
    if (!mux.ok) { setStatus(task, 'failed', `合成失败：${mux.error}`); return }

    const probe = await probeMedia(finalOut)
    task.final_file = finalOut
    task.total_duration = probe.ok ? probe.duration : duration
    setStatus(task, 'completed', `口播视频已生成（${task.segments.length} 段，${task.total_duration.toFixed(1)}s）`)
  } catch (e) {
    setStatus(task, 'failed', e instanceof Error ? e.message : String(e))
  } finally {
    runningAnchors.delete(task.anchor_id)
  }
}

// ─── 路由 ───────────────────────────────────────────────────────────────────

export async function handleAnchorRoute(
  method: string, urlPath: string, body: any, host: AnchorHost,
): Promise<{ status: number; data: any } | null> {
  const dp = urlPath.replace(/^\/agnes-studio\/api\/?/, '').replace(/^anchor\/?/, '')

  // POST /anchor/start
  if (method === 'POST' && dp === 'start') {
    const text = String(body?.text ?? '').trim()
    if (!text) return { status: 400, data: { error: '文稿内容为空' } }
    const mode = (body?.mode === 'clip' || body?.mode === 'ai') ? body.mode as VisualMode : 'static'
    const minSegSec = Math.min(20, Math.max(3, Number(body?.min_seg_sec ?? 4)))
    const texts = segmentText(text, minSegSec)
    if (texts.length === 0) return { status: 400, data: { error: '文稿分段为空' } }

    const id = randomUUID().slice(0, 12)
    const dir = anchorDir(id)

    const voiceCfg = resolveAnchorVoice(body)
    const numOr = (v: unknown, fallback: number): number => {
      const n = Number(v)
      return Number.isFinite(n) ? n : fallback
    }
    const ttsProvider = voiceCfg.provider
    const lipsyncOn = body?.lipsync === true
    let lipsyncProvider: 'wan' | 'sync' | undefined
    if (lipsyncOn) {
      const raw = String(body?.lipsync_provider ?? '').trim().toLowerCase()
      if (raw === '') lipsyncProvider = mode === 'static' ? 'wan' : 'sync'
      else if (raw === 'wan' || raw === 'sync') lipsyncProvider = raw
      else return { status: 400, data: { error: `未知 lipsync_provider「${raw}」；可选 wan / sync` } }
    }

    const task: AnchorTask = {
      anchor_id: id,
      text,
      mode,
      status: 'pending',
      message: '准备中...',
      voice: voiceCfg.voice,
      min_seg_sec: minSegSec,
      burn_subtitles: body?.subtitles !== false,
      segments: texts.map((t, i) => ({
        index: i, text: t, status: 'pending' as const, start: 0, end: 0, duration: 0,
      })),
      total_duration: 0,
      created_at: Date.now(),
      updated_at: Date.now(),
      tts_provider: ttsProvider,
      language: voiceCfg.language,
      style_prompt: voiceCfg.stylePrompt,
      speech_rate: voiceCfg.speed !== undefined ? Math.min(2, Math.max(0.5, voiceCfg.speed)) : 1,
      ...(voiceCfg.pitch !== undefined ? { pitch: Math.min(12, Math.max(-12, voiceCfg.pitch)) } : {}),
      ...(voiceCfg.emotion !== undefined ? { emotion: voiceCfg.emotion } : {}),
      pause_ms: Math.max(0, numOr(body?.pause_ms, 250)),
      reaction_tail: Math.max(0, numOr(body?.reaction_tail, 0)),
      bgm_volume: Math.min(1, Math.max(0, numOr(body?.bgm_volume, 0.4))),
      bgm_loop: body?.bgm_loop !== false,
      ...(body?.bgm_fade_in !== undefined ? { bgm_fade_in: Math.max(0, numOr(body.bgm_fade_in, 0.5)) } : {}),
      ...(body?.bgm_fade_out !== undefined ? { bgm_fade_out: Math.max(0, numOr(body.bgm_fade_out, 1.5)) } : {}),
      ...(body?.bgm_ducking !== undefined ? { bgm_ducking: Math.min(1, Math.max(0, numOr(body.bgm_ducking, 0.4))) } : {}),
      ...(body?.loudness_target !== undefined ? { loudness_target: numOr(body.loudness_target, -14) } : {}),
      ...(lipsyncOn ? { lipsync: true, lipsync_provider: lipsyncProvider } : {}),
    }
    if (body?.lipsync_image_url) task.lipsync_image_url = String(body.lipsync_image_url)
    if (body?.lipsync_video_url) task.lipsync_video_url = String(body.lipsync_video_url)

    // Materialise the visual source up front so a missing asset fails fast.
    if (mode === 'static') {
      if (!body?.image?.value) return { status: 400, data: { error: '静态形象图模式需要提供图片' } }
      const m = await materialize(body.image, join(dir, 'avatar'))
      if (!m.ok) return { status: 400, data: { error: m.error } }
      task.image_path = m.file
      if (body.image.kind === 'url' && /^https?:\/\//i.test(String(body.image.value))) {
        task.image_url = String(body.image.value)
      }
    } else if (mode === 'clip') {
      if (!body?.clip?.value) return { status: 400, data: { error: '视频素材模式需要提供视频' } }
      const m = await materialize(body.clip, join(dir, 'source'))
      if (!m.ok) return { status: 400, data: { error: m.error } }
      task.clip_path = m.file
      if (body.clip.kind === 'url' && /^https?:\/\//i.test(String(body.clip.value))) {
        task.clip_url = String(body.clip.value)
      }
    } else {
      task.ai_prompt = String(body?.ai_prompt ?? '').trim() || undefined
      task.ai_per_segment = body?.ai_per_segment === true
    }

    // C1：BGM（dataUrl / 曲库 rel / 远程 URL）落到 anchor 目录
    if (body?.bgm !== undefined && body?.bgm !== null && body?.bgm !== '') {
      const bgm = await materializeAnchorBgm(body.bgm, dir)
      if (!bgm.ok || !bgm.file) return { status: 400, data: { error: bgm.error || 'BGM 处理失败' } }
      task.bgm_file = bgm.file
    }

    save(task)
    runningAnchors.add(id)
    void runAnchor(task, host)
    return { status: 200, data: { anchor_id: id, segments: texts.length, status: 'pending' } }
  }

  // GET /anchor/list
  if (method === 'GET' && dp === 'list') {
    return { status: 200, data: { tasks: Array.from(anchorTasks.values()).slice(0, 20) } }
  }

  const parts = dp.split('/')
  const id = parts[0]
  if (!id) return null
  const task = anchorTasks.get(id) || load(id)
  if (!task) return { status: 404, data: { error: '任务不存在' } }

  if (method === 'GET' && parts.length === 1) return { status: 200, data: task }

  if (method === 'POST' && parts[1] === 'stop') {
    task.status = 'stopped'
    task.message = '已停止'
    save(task)
    runningAnchors.delete(id)
    return { status: 200, data: { ok: true } }
  }

  if (method === 'POST' && parts[1] === 'resume') {
    if (!runningAnchors.has(id) && task.status !== 'completed') {
      runningAnchors.add(id)
      void runAnchor(task, host)
    }
    return { status: 200, data: { ok: true } }
  }

  if (method === 'GET' && parts[1] === 'status') {
    const done = task.segments.filter(s => s.status === 'done').length
    return {
      status: 200,
      data: {
        anchor_id: task.anchor_id,
        status: task.status,
        message: task.message,
        segments: task.segments.length,
        done,
        total_duration: task.total_duration,
        error: task.error ?? null,
        final: task.status === 'completed'
          ? `/agnes-studio/api/media/anchor/${task.anchor_id}/final.mp4`
          : null,
      },
    }
  }

  return null
}

/** Restrict anchor media requests to the anchor's own directory. */
export function resolveAnchorMedia(anchorId: string, filename: string): string | null {
  if (!anchorId || !filename) return null
  const dir = resolve(anchorDir(anchorId))
  const candidate = resolve(dir, basename(filename))
  if (!candidate.startsWith(dir + '/') && !candidate.startsWith(dir + '\\')) return null
  return existsSync(candidate) && statSync(candidate).isFile() ? candidate : null
}

/** Available MiMo voices (kept small; `mimo_default` always works). */
export const ANCHOR_VOICES = [
  { id: 'mimo_default', name: '默认音色' },
  { id: 'mimo_female_1', name: '女声 · 温柔' },
  { id: 'mimo_male_1', name: '男声 · 沉稳' },
]

/** Startup cleanup: mark jobs interrupted by a restart so the UI is not stuck. */
export function rehydrateAnchors(): void {
  try {
    const root = join(dataRoot(), 'anchors')
    if (!existsSync(root)) return
    let count = 0
    for (const d of readdirSync(root)) {
      const t = load(d)
      if (!t) continue
      anchorTasks.set(d, t)
      if (['pending', 'tts', 'visual', 'muxing'].includes(t.status)) {
        t.status = 'failed'
        t.message = '进程重启导致中断，可点击「重新生成」'
        save(t)
        count++
      }
    }
    if (count) console.log(`[口播] 已恢复 ${count} 个中断任务`)
  } catch { /* ignore */ }
}
