/**
 * 1.4.0 · C2 统一 TTS 适配层（Host 端）。
 *
 * 三家 provider：
 *   - mimo    ：MiMo `/chat/completions`（WAV base64）。`tp-` 前缀的 Token-Plan
 *               Key 必须直连 `mimoBaseUrl(key)` 对应的 token-plan 集群；走宿主
 *               默认基址会 401（就是 1.4.0 要修的 A8 遗留）。
 *   - minimax ：MiniMax Speech 2.8（`/t2a_v2`），响应 data.audio 可能是 hex 或 URL。
 *               中国站 api.minimaxi.com 与国际站 api.minimax.io 的 Key 不通用，
 *               认证失败时会尝试另一区域，并给出能看懂的区域提示。
 *   - edge    ：Edge Read Aloud（非官方接口，Node 24 全局 WebSocket），免 Key；
 *               失败时返回可读错误，不卡死、不拖垮其它 provider。
 *
 * 所有失败都收敛成 { ok:false, error }，绝不把异常抛给调用方。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ffmpeg, dataRoot, probeMedia } from './ffmpeg.js'
import { checkOutboundUrl } from './http-guard.js'
import { modelFor } from './model-defaults.js'
import { mimoBaseUrl, ANCHOR_VOICES } from './anchor-engine.js'

export type TtsProviderId = 'mimo' | 'minimax' | 'edge'

export interface TtsWord {
  text: string
  startMs: number
  endMs: number
}

export interface TtsOptions {
  provider?: string
  /** 兼容两种写法：voice 与 voiceId 等价。 */
  voice?: string
  voiceId?: string
  text: string
  speed?: number
  pitch?: number
  emotion?: string
  stylePrompt?: string
  language?: string
  timeoutMs?: number
  /** 仅 MiniMax 使用，默认 speech-2.8-hd。 */
  model?: string
  /** 仅 MiniMax 使用，默认 1。 */
  volume?: number
}

export interface TtsResult {
  ok: boolean
  provider: TtsProviderId
  audio?: Buffer
  mime?: string
  durationMs?: number
  words?: TtsWord[]
  voiceId?: string
  error?: string
  /** MiniMax Key 区域自动回退成功时为 true。 */
  regionFallback?: boolean
}

/** synthesizeTts 需要的最小宿主能力（DramaHost / V14Host / 适配器都满足）。 */
export interface TtsHost {
  resolveCredential?(name: string, envName: string): Promise<string>
  resolveKey?(vendor: string): Promise<string>
  call?(vendor: string, endpoint: string, opts?: {
    method?: 'GET' | 'POST'
    body?: unknown
    timeoutMs?: number
  }): Promise<any>
}

/** 默认口播风格指令（项目级 stylePrompt 可覆盖）。 */
export const DEFAULT_TTS_STYLE =
  '自然、清晰、适合中文口播解说。语气有感染力、有起伏，像在给观众讲故事，不要平淡机械。语速中等，节奏稳定。'

export const MINIMAX_VOICES: Array<{ id: string; name: string; lang: string }> = [
  { id: 'male-qn-qingse', name: '青涩青年', lang: 'zh-CN' },
  { id: 'male-qn-jingying', name: '精英青年', lang: 'zh-CN' },
  { id: 'male-qn-badao', name: '霸道青年', lang: 'zh-CN' },
  { id: 'female-shaonv', name: '少女', lang: 'zh-CN' },
  { id: 'female-yujie', name: '御姐', lang: 'zh-CN' },
  { id: 'female-chengshu', name: '成熟女性', lang: 'zh-CN' },
  { id: 'female-tianmei', name: '甜美女性', lang: 'zh-CN' },
  { id: 'presenter_male', name: '男主持', lang: 'zh-CN' },
  { id: 'presenter_female', name: '女主持', lang: 'zh-CN' },
  { id: 'audiobook_male_1', name: '有声书男声 1', lang: 'zh-CN' },
  { id: 'audiobook_female_1', name: '有声书女声 1', lang: 'zh-CN' },
  { id: 'clever_boy', name: '聪慧男童', lang: 'zh-CN' },
  { id: 'lovely_girl', name: '可爱女童', lang: 'zh-CN' },
]

export const EDGE_VOICES: Array<{ id: string; name: string; lang: string }> = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 温暖女声', lang: 'zh-CN' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 阳光男声', lang: 'zh-CN' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 沉稳男声', lang: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 活泼女声', lang: 'zh-CN' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 新闻男声', lang: 'zh-CN' },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻 · 台湾女声', lang: 'zh-TW' },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼 · 粤语女声', lang: 'zh-HK' },
  { id: 'en-US-AriaNeural', name: 'Aria · 美式女声', lang: 'en-US' },
  { id: 'en-US-GuyNeural', name: 'Guy · 美式男声', lang: 'en-US' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia · 英式女声', lang: 'en-GB' },
]

const EDGE_VOICE_BY_LANG: Record<string, string> = {
  zh: 'zh-CN-XiaoxiaoNeural',
  'zh-cn': 'zh-CN-XiaoxiaoNeural',
  'zh-hans': 'zh-CN-XiaoxiaoNeural',
  'zh-tw': 'zh-TW-HsiaoChenNeural',
  'zh-hant': 'zh-TW-HsiaoChenNeural',
  'zh-hk': 'zh-HK-HiuMaanNeural',
  yue: 'zh-HK-HiuMaanNeural',
  en: 'en-US-AriaNeural',
  'en-us': 'en-US-AriaNeural',
  'en-gb': 'en-GB-SoniaNeural',
  ja: 'ja-JP-NanamiNeural',
  'ja-jp': 'ja-JP-NanamiNeural',
  ko: 'ko-KR-SunHiNeural',
  'ko-kr': 'ko-KR-SunHiNeural',
  es: 'es-ES-ElviraNeural',
  fr: 'fr-FR-DeniseNeural',
  de: 'de-DE-KatjaNeural',
}

const MINIMAX_CN_BASE = 'https://api.minimaxi.com/v1'
const MINIMAX_INTL_BASE = 'https://api.minimax.io/v1'
const EDGE_WS_URL =
  'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4'

const MINIMAX_LANG_BOOST: Record<string, string> = {
  zh: 'Chinese', 'zh-cn': 'Chinese', 'zh-hans': 'Chinese', chinese: 'Chinese',
  'zh-tw': 'Chinese', 'zh-hant': 'Chinese',
  yue: 'Chinese,Yue', 'zh-hk': 'Chinese,Yue', cantonese: 'Chinese,Yue',
  en: 'English', 'en-us': 'English', 'en-gb': 'English', english: 'English',
  ja: 'Japanese', 'ja-jp': 'Japanese', japanese: 'Japanese',
  ko: 'Korean', 'ko-kr': 'Korean', korean: 'Korean',
  es: 'Spanish', fr: 'French', de: 'German', ru: 'Russian', pt: 'Portuguese', it: 'Italian',
  ar: 'Arabic', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian', hi: 'Hindi', tr: 'Turkish',
}

const LANG_LABEL: Record<string, string> = {
  zh: '中文（普通话）', 'zh-cn': '中文（普通话）', 'zh-tw': '中文（繁体）', 'zh-hk': '粤语',
  yue: '粤语', en: 'English', 'en-us': 'English', 'en-gb': 'English', ja: '日本語', ko: '한국어',
  es: 'Español', fr: 'Français', de: 'Deutsch', ru: 'Русский', pt: 'Português', it: 'Italiano',
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function fail(provider: TtsProviderId, error: string): TtsResult {
  return { ok: false, provider, error }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function languageLabel(lang: string | undefined): string {
  if (!lang) return ''
  const k = lang.trim().toLowerCase()
  return LANG_LABEL[k] ?? lang.trim()
}

function minimaxLangBoost(lang: string | undefined): string | undefined {
  if (!lang) return undefined
  const k = lang.trim().toLowerCase()
  return MINIMAX_LANG_BOOST[k] ?? undefined
}

/** 把 dataclass 风格的宿主能力收敛为 TtsHost（anchor/toolbox 的兼容层用）。 */
export function asTtsHost(host: {
  resolveCredential?: TtsHost['resolveCredential']
  resolveKey?: TtsHost['resolveKey']
  call?: TtsHost['call']
}): TtsHost {
  return {
    resolveCredential: host.resolveCredential,
    resolveKey: host.resolveKey,
    call: host.call,
  }
}

// ─── 通用：base64 / data URL / 时长 ────────────────────────────────────────

export function parseAudioDataUrl(raw: unknown): { ok: true; buffer: Buffer; mime: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: '缺少音频 dataUrl' }
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(raw)
  if (!m) return { ok: false, error: 'dataUrl 格式不正确（需要 data:audio/...;base64,...）' }
  const mime = (m[1] || 'application/octet-stream').toLowerCase()
  if (!mime.startsWith('audio/') && mime !== 'application/octet-stream') {
    return { ok: false, error: `只支持音频 dataUrl，收到 ${mime}` }
  }
  let buffer: Buffer
  try {
    buffer = m[2] ? Buffer.from(m[3] ?? '', 'base64') : Buffer.from(decodeURIComponent(m[3] ?? ''), 'binary')
  } catch (e) {
    return { ok: false, error: `dataUrl 解码失败：${errMsg(e)}` }
  }
  if (buffer.length === 0) return { ok: false, error: '上传的音频为空' }
  return { ok: true, buffer, mime }
}

/** 把一段音频字节写到临时文件用 ffprobe 读时长（秒）；失败返回 0。 */
export async function probeAudioBufferDuration(audio: Buffer, mime: string): Promise<number> {
  const ext = mime.includes('wav') ? '.wav' : mime.includes('mpeg') || mime.includes('mp3') ? '.mp3' : '.bin'
  const file = join(dataRoot(), `tts-probe-${randomUUID().slice(0, 10)}${ext}`)
  try {
    writeFileSync(file, audio)
    const probe = await probeMedia(file)
    return probe.ok && probe.duration > 0 ? probe.duration : 0
  } catch {
    return 0
  } finally {
    try { rmSync(file, { force: true }) } catch { /* ignore */ }
  }
}

// ─── MiMo ──────────────────────────────────────────────────────────────────

async function synthMimo(host: TtsHost, opts: TtsOptions): Promise<TtsResult> {
  if (!host.resolveCredential) {
    return fail('mimo', '当前宿主未提供凭据读取能力，无法读取 MIMO_API_KEY')
  }
  let key = ''
  try {
    key = await host.resolveCredential('mimo-tts', 'MIMO_API_KEY')
  } catch (e) {
    return fail('mimo', errMsg(e))
  }
  if (!key) return fail('mimo', '未配置 MIMO_API_KEY：请在 DSH 设置里的模型页填入，或在本机 .env 写入 MIMO_API_KEY=...。')

  const style = String(opts.stylePrompt ?? '').trim() || DEFAULT_TTS_STYLE
  const lang = languageLabel(opts.language)
  const styleLines = [style]
  if (lang) styleLines.push(`请使用${lang}朗读。`)
  const voice = String(opts.voiceId ?? opts.voice ?? '').trim() || 'mimo_default'
  const url = `${mimoBaseUrl(key)}/chat/completions`
  const timeoutMs = opts.timeoutMs ?? 180_000
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, {
      method: 'POST',
      signal: ac.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: opts.model || modelFor('tts'),
        messages: [
          { role: 'user', content: styleLines.join('\n') },
          { role: 'assistant', content: opts.text },
        ],
        audio: { format: 'wav', voice },
      }),
    })
    if (!r.ok) {
      const body = await r.text().catch(() => '')
      if (r.status === 401) {
        return fail(
          'mimo',
          'TTS 认证失败（401）：请检查 MIMO_API_KEY 是否有效；tp- 前缀的 Token-Plan Key 已自动改用 token-plan 集群域名（' +
          mimoBaseUrl(key) + '），若仍失败请确认 Key 未过期且属于该集群。',
        )
      }
      return fail('mimo', `MiMo TTS 失败 HTTP ${r.status}: ${body.slice(0, 200)}`)
    }
    const json = await r.json() as any
    const b64 = json?.choices?.[0]?.message?.audio?.data
    if (typeof b64 !== 'string' || b64.length === 0) {
      return fail('mimo', 'MiMo TTS 响应缺少 audio.data')
    }
    let bytes: Buffer
    try { bytes = Buffer.from(b64, 'base64') } catch { return fail('mimo', 'MiMo TTS 返回的 base64 无法解码') }
    if (bytes.length === 0) return fail('mimo', 'MiMo TTS 返回的音频为空')
    let mime = 'audio/wav'
    // 语速：MiMo 没有原生 speed 参数，用 atempo 后处理（失败时保留原音频，不阻断）
    const speed = Number(opts.speed)
    if (Number.isFinite(speed) && Math.abs(speed - 1) > 0.02) {
      const adjusted = await applyAtempo(bytes, mime, clamp(speed, 0.5, 2))
      if (adjusted) { bytes = adjusted.audio; mime = adjusted.mime }
    }
    return { ok: true, provider: 'mimo', audio: bytes, mime, voiceId: voice }
  } catch (e) {
    return fail('mimo', `MiMo TTS 请求失败：${errMsg(e)}`)
  } finally {
    clearTimeout(timer)
  }
}

/** 用 ffmpeg atempo 调整语速；ffmpeg 不可用时返回 null（调用方保留原音频）。 */
async function applyAtempo(audio: Buffer, mime: string, speed: number): Promise<{ audio: Buffer; mime: string } | null> {
  const ext = mime.includes('wav') ? '.wav' : mime.includes('mp3') || mime.includes('mpeg') ? '.mp3' : '.bin'
  const dir = join(dataRoot(), 'tts-tmp')
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  const id = randomUUID().slice(0, 10)
  const input = join(dir, `in-${id}${ext}`)
  const output = join(dir, `out-${id}.wav`)
  try {
    writeFileSync(input, audio)
    const r = await ffmpeg(['-i', input, '-af', `atempo=${speed}`, '-ar', '44100', '-c:a', 'pcm_s16le', output], 60_000)
    if (!r.ok || !existsSync(output)) return null
    const data = readFileSync(output)
    if (data.length === 0) return null
    return { audio: data, mime: 'audio/wav' }
  } catch {
    return null
  } finally {
    try { rmSync(input, { force: true }) } catch { /* ignore */ }
    try { rmSync(output, { force: true }) } catch { /* ignore */ }
  }
}

// ─── MiniMax ───────────────────────────────────────────────────────────────

type MinimaxResp = { ok: boolean; json?: any; error?: string; status?: number }

async function resolveMinimaxKey(host: TtsHost): Promise<string | null> {
  if (host.resolveCredential) {
    try {
      const key = await host.resolveCredential('minimax', 'MINIMAX_API_KEY')
      if (key) return key
    } catch { /* 凭据里没有：可能只在 model-config → 再试 resolveKey */ }
  }
  if (host.resolveKey) {
    try {
      const key = await host.resolveKey('minimax')
      if (key) return key
    } catch { /* ignore */ }
  }
  const env = process.env.MINIMAX_API_KEY
  return env && env.length > 0 ? env : null
}

function minimaxBaseRespError(json: any): { code: number; message: string; auth: boolean } | null {
  const code = Number(json?.base_resp?.status_code)
  if (!Number.isFinite(code) || code === 0) return null
  const msg = String(json?.base_resp?.status_msg ?? json?.base_resp?.msg ?? '未知错误')
  const auth = code === 1004 || code === 2049 || code === 1027 || /auth|api key|unauthorized|invalid.*key/i.test(msg)
  const extra = code === 1008 ? '（账户余额不足或额度用尽）' : ''
  return { code, message: `MiniMax 错误 ${code}：${msg}${extra}`, auth }
}

function isAuthErrorText(message: string): boolean {
  return /\b401\b|\b403\b|unauthori[sz]ed|invalid api key|authentication|认证失败|1004|2049/i.test(message)
}

async function fetchJsonTimed(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; json?: any; text?: string; error?: string }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, { ...init, signal: ac.signal })
    const text = await r.text()
    if (!r.ok) return { ok: false, status: r.status, text, error: `HTTP ${r.status}: ${text.slice(0, 240)}` }
    try {
      return { ok: true, status: r.status, json: JSON.parse(text) }
    } catch {
      return { ok: false, status: r.status, text, error: `响应不是合法 JSON：${text.slice(0, 160)}` }
    }
  } catch (e) {
    return { ok: false, status: 0, error: errMsg(e) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 直连 MiniMax（用于区域回退 / 音色设计 / 复刻）。
 * 中国站失败（401/403/404）时自动尝试国际站，并保留另一区域的错误说明。
 */
async function minimaxDirect(
  host: TtsHost,
  path: string,
  opts: {
    method?: 'GET' | 'POST'
    body?: unknown
    timeoutMs?: number
    /** multipart 时由这里构造 BodyInit（每次尝试重新构造）。 */
    buildForm?: () => { body: BodyInit; headers?: Record<string, string> }
  },
): Promise<MinimaxResp & { base?: string }> {
  const key = await resolveMinimaxKey(host)
  if (!key) {
    return {
      ok: false,
      error: '未配置 MINIMAX_API_KEY：请在 DSH 设置里的模型页填入，或在本机 .env 写入 MINIMAX_API_KEY=...。',
    }
  }
  const timeoutMs = opts.timeoutMs ?? 180_000
  const bases = [MINIMAX_CN_BASE, MINIMAX_INTL_BASE]
  let lastError = ''
  for (const base of bases) {
    const url = `${base}${path}`
    let init: RequestInit
    if (opts.buildForm) {
      const form = opts.buildForm()
      init = { method: opts.method ?? 'POST', headers: { Authorization: `Bearer ${key}`, ...(form.headers ?? {}) }, body: form.body }
    } else {
      init = {
        method: opts.method ?? 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }
    }
    const r = await fetchJsonTimed(url, init, timeoutMs)
    if (r.ok && r.json !== undefined) {
      const baseErr = minimaxBaseRespError(r.json)
      if (baseErr && baseErr.auth) {
        lastError = `${baseErr.message}（${base}）`
        continue
      }
      return { ok: true, json: r.json, base }
    }
    lastError = `${r.error || '请求失败'}（${base}）`
    // 只有认证/端点不存在才换区域重试；其余错误直接返回
    const retryable = r.status === 401 || r.status === 403 || r.status === 404
    if (!retryable) break
  }
  return {
    ok: false,
    error:
      `MiniMax 请求失败：${lastError}。` +
      '若为认证/区域错误：MiniMax 中国站（api.minimaxi.com）与国际站（api.minimax.io）的 Key 不通用，' +
      '请确认 MINIMAX_API_KEY 属于哪个区域并使用对应 Key；' +
      '若 Key 正确仍 401，请检查是否在 DSH 设置里填成了别家的 Key。',
  }
}

function buildMinimaxBody(opts: TtsOptions): Record<string, unknown> {
  let voiceId = String(opts.voiceId ?? opts.voice ?? '').trim()
  if (!voiceId || voiceId.startsWith('mimo_')) voiceId = 'male-qn-qingse'
  if (voiceId.startsWith('edge:')) voiceId = 'male-qn-qingse'
  const speedRaw = Number(opts.speed)
  const speed = Number.isFinite(speedRaw) ? clamp(speedRaw, 0.5, 2) : 1
  const pitchRaw = Number(opts.pitch)
  const pitch = Number.isFinite(pitchRaw) ? Math.round(clamp(pitchRaw, -12, 12)) : 0
  const volRaw = Number(opts.volume)
  const vol = Number.isFinite(volRaw) ? clamp(volRaw, 0.1, 10) : 1
  const voiceSetting: Record<string, unknown> = { voice_id: voiceId, speed, pitch, vol }
  if (opts.emotion && String(opts.emotion).trim() !== '') voiceSetting.emotion = String(opts.emotion).trim()
  const body: Record<string, unknown> = {
    model: opts.model || 'speech-2.8-hd',
    text: opts.text,
    stream: false,
    voice_setting: voiceSetting,
    audio_setting: { format: 'mp3', sample_rate: 44100, bitrate: 128000, channel: 1 },
    subtitle_enable: true,
  }
  const boost = minimaxLangBoost(opts.language)
  if (boost) body.language_boost = boost
  return body
}

async function audioFromMinimaxResponse(res: any, timeoutMs: number): Promise<{ ok: true; audio: Buffer; mime: string } | { ok: false; error: string }> {
  const raw = res?.data?.audio ?? res?.audio
  if (typeof raw !== 'string' || raw.length === 0) {
    return { ok: false, error: 'MiniMax 响应缺少 data.audio' }
  }
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    const guarded = checkOutboundUrl(trimmed)
    if (!guarded.ok) return { ok: false, error: `MiniMax 返回的音频地址被拒绝：${guarded.reason}` }
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const r = await fetch(guarded.url.href, { signal: ac.signal })
      if (!r.ok) return { ok: false, error: `下载 MiniMax 音频失败 HTTP ${r.status}` }
      const audio = Buffer.from(await r.arrayBuffer())
      if (audio.length === 0) return { ok: false, error: 'MiniMax 返回的音频为空' }
      const ct = (r.headers.get('content-type') ?? '').toLowerCase()
      const mime = ct.includes('wav') ? 'audio/wav' : ct.includes('mpeg') || ct.includes('mp3') ? 'audio/mpeg' : sniffAudioMime(audio)
      return { ok: true, audio, mime }
    } catch (e) {
      return { ok: false, error: `下载 MiniMax 音频失败：${errMsg(e)}` }
    } finally {
      clearTimeout(timer)
    }
  }
  // hex（MiniMax 文档默认形态）
  const compact = trimmed.replace(/\s+/g, '')
  if (compact.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(compact)) {
    const audio = Buffer.from(compact, 'hex')
    if (audio.length === 0) return { ok: false, error: 'MiniMax 返回的 hex 音频为空' }
    return { ok: true, audio, mime: sniffAudioMime(audio) }
  }
  // 兜底：有些兼容层回 base64
  try {
    const audio = Buffer.from(compact, 'base64')
    if (audio.length > 0 && looksLikeAudio(audio)) return { ok: true, audio, mime: sniffAudioMime(audio) }
  } catch { /* ignore */ }
  return { ok: false, error: 'MiniMax 的 data.audio 既不是 URL 也不是可解码的 hex/base64' }
}

function looksLikeAudio(buf: Buffer): boolean {
  const head = buf.subarray(0, 4).toString('latin1')
  return head === 'RIFF' || head.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
}

function sniffAudioMime(buf: Buffer): string {
  const head = buf.subarray(0, 4).toString('latin1')
  if (head === 'RIFF') return 'audio/wav'
  if (head.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'audio/mpeg'
  return 'audio/mpeg'
}

function normalizeWordTime(startRaw: number, endRaw: number, scale: number): { startMs: number; endMs: number } {
  const s = startRaw * scale
  const e = endRaw * scale
  return { startMs: Math.max(0, Math.round(s)), endMs: Math.max(Math.round(s), Math.round(e)) }
}

/** 从 MiniMax 响应里尽力提取词级时间戳；拿不到返回 undefined。 */
export function extractMinimaxWords(res: any): TtsWord[] | undefined {
  const roots: any[] = [res?.data?.subtitle, res?.subtitle, res?.data?.words, res?.words, res?.data]
  const seen = new Set<any>()
  const queue = [...roots]
  let depth = 0
  while (queue.length > 0 && depth < 4) {
    const level = queue.splice(0, queue.length)
    depth++
    for (const node of level) {
      if (!node || typeof node !== 'object' || seen.has(node)) continue
      seen.add(node)
      if (Array.isArray(node)) {
        const words: TtsWord[] = []
        let maxTs = 0
        for (const item of node) {
          if (!item || typeof item !== 'object') continue
          const text = item.word ?? item.text ?? item.Word ?? item.Text
          const start = item.start_time ?? item.startTime ?? item.start_ms ?? item.start ?? item.begin
          const end = item.end_time ?? item.endTime ?? item.end_ms ?? item.end ?? item.end_time_ms
          if (typeof text !== 'string' || start === undefined || end === undefined) { words.length = 0; break }
          const s = Number(start)
          const e = Number(end)
          if (!Number.isFinite(s) || !Number.isFinite(e)) { words.length = 0; break }
          maxTs = Math.max(maxTs, e)
          words.push({ text, startMs: s, endMs: e })
        }
        if (words.length > 0) {
          // 小于 60 视为秒（部分兼容层返回秒），换算成毫秒
          const scale = maxTs <= 60 ? 1000 : 1
          return words.map(w => {
            const t = normalizeWordTime(w.startMs, w.endMs, scale)
            return { text: w.text, ...t }
          }).filter(w => w.endMs >= w.startMs)
        }
        continue
      }
      for (const key of Object.keys(node)) {
        const val = (node as any)[key]
        if (val && typeof val === 'object') queue.push(val)
      }
    }
  }
  return undefined
}

async function synthMinimax(host: TtsHost, opts: TtsOptions): Promise<TtsResult> {
  const body = buildMinimaxBody(opts)
  const timeoutMs = opts.timeoutMs ?? 180_000
  let res: any
  let regionFallback = false

  if (host.call) {
    try {
      res = await host.call('minimax', '/t2a_v2', { method: 'POST', body, timeoutMs })
    } catch (e) {
      const msg = errMsg(e)
      if (!isAuthErrorText(msg) || /未配置/.test(msg)) {
        return fail('minimax', msg)
      }
      // 认证类失败：可能是区域（CN Key 打 INTL / INTL Key 打 CN）或 Key 无效
      const alt = await minimaxDirect(host, '/t2a_v2', { body, timeoutMs })
      if (alt.ok) { res = alt.json; regionFallback = alt.base === MINIMAX_INTL_BASE }
      else {
        return fail(
          'minimax',
          `${msg}。MiniMax 中国站（api.minimaxi.com）与国际站（api.minimax.io）的 Key 不通用：` +
          `请确认 MINIMAX_API_KEY 属于哪个区域（当前宿主的 minimax 基址为 api.minimaxi.com）；` +
          `尝试另一区域也失败：${alt.error || '未知原因'}`,
        )
      }
    }
  } else {
    const alt = await minimaxDirect(host, '/t2a_v2', { body, timeoutMs })
    if (!alt.ok) return fail('minimax', alt.error || 'MiniMax 调用失败')
    res = alt.json
    regionFallback = alt.base === MINIMAX_INTL_BASE
  }

  if (!res) return fail('minimax', 'MiniMax 未返回响应')
  const baseErr = minimaxBaseRespError(res)
  if (baseErr) {
    if (baseErr.auth) {
      // host.call 走 HTTP 200 + base_resp 认证失败：再直连尝试另一区域
      const alt = await minimaxDirect(host, '/t2a_v2', { body, timeoutMs })
      if (alt.ok) {
        res = alt.json
        regionFallback = alt.base === MINIMAX_INTL_BASE
      } else {
        return fail(
          'minimax',
          `${baseErr.message}。MiniMax 中国站（api.minimaxi.com）与国际站（api.minimax.io）的 Key 不通用，` +
          `请确认 MINIMAX_API_KEY 的区域；尝试另一区域也失败：${alt.error || '未知原因'}`,
        )
      }
    } else {
      return fail('minimax', baseErr.message)
    }
  }
  const baseErr2 = minimaxBaseRespError(res)
  if (baseErr2) return fail('minimax', baseErr2.message)

  const parsed = await audioFromMinimaxResponse(res, timeoutMs)
  if (!parsed.ok) return fail('minimax', parsed.error)
  const words = extractMinimaxWords(res)
  const voiceSetting = body.voice_setting as { voice_id: string }
  return {
    ok: true,
    provider: 'minimax',
    audio: parsed.audio,
    mime: parsed.mime,
    words,
    voiceId: voiceSetting.voice_id,
    ...(regionFallback ? { regionFallback: true } : {}),
  }
}

// ─── Edge Read Aloud（非官方）──────────────────────────────────────────────

function escapeXml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function edgeVoiceFor(opts: TtsOptions): { voice: string; lang: string } {
  const requested = String(opts.voiceId ?? opts.voice ?? '').trim()
  if (requested && requested.includes('-') && !requested.startsWith('mimo_')) {
    const prefix = /^([a-z]{2}-[A-Z]{2})/.exec(requested)?.[1]
    return { voice: requested, lang: prefix ?? 'zh-CN' }
  }
  const langKey = String(opts.language ?? 'zh-CN').trim().toLowerCase()
  const voice = EDGE_VOICE_BY_LANG[langKey] ?? EDGE_VOICE_BY_LANG[langKey.split('-')[0] ?? ''] ?? 'zh-CN-XiaoxiaoNeural'
  const prefix = /^([a-z]{2}-[A-Z]{2})/.exec(voice)?.[1]
  return { voice, lang: prefix ?? 'zh-CN' }
}

async function synthEdge(_host: TtsHost, opts: TtsOptions): Promise<TtsResult> {
  const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
  if (typeof WS !== 'function') {
    return fail('edge', '当前运行时没有全局 WebSocket（需要 Node 24+），Edge TTS 不可用；请改用 mimo 或 minimax。')
  }
  const timeoutMs = opts.timeoutMs ?? 30_000
  const { voice, lang } = edgeVoiceFor(opts)
  const speedRaw = Number(opts.speed)
  const speed = Number.isFinite(speedRaw) ? clamp(speedRaw, 0.5, 2) : 1
  const rate = `${speed >= 1 ? '+' : ''}${Math.round((speed - 1) * 100)}%`
  const pitchRaw = Number(opts.pitch)
  const pitch = Number.isFinite(pitchRaw) ? Math.round(clamp(pitchRaw * 6, -50, 100)) : 0
  const pitchStr = `${pitch >= 0 ? '+' : ''}${pitch}%`
  const ssml =
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
    `<voice name='${escapeXml(voice)}'><prosody pitch='${pitchStr}' rate='${rate}' volume='+0%'>` +
    `${escapeXml(opts.text)}</prosody></voice></speak>`

  return await new Promise<TtsResult>(resolve => {
    let settled = false
    let ws: WebSocket | null = null
    const chunks: Buffer[] = []
    const words: TtsWord[] = []
    const cleanup = () => {
      clearTimeout(timer)
      try { ws?.close() } catch { /* ignore */ }
    }
    const finish = (result: TtsResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const timer = setTimeout(() => {
      finish(fail('edge', `Edge TTS 超时（${Math.round(timeoutMs / 1000)}s 未完成）；该接口为非官方服务，可稍后重试或改用 mimo/minimax。`))
    }, timeoutMs)

    try {
      ws = new WS(EDGE_WS_URL)
    } catch (e) {
      finish(fail('edge', `Edge TTS 连接创建失败：${errMsg(e)}`))
      return
    }
    try { ws.binaryType = 'arraybuffer' } catch { /* ignore */ }

    const sendConfig = () => {
      const ts = new Date().toUTCString()
      const config =
        `X-Timestamp:${ts}\r\n` +
        'Content-Type:application/json; charset=utf-8\r\n' +
        'Path:speech.config\r\n\r\n' +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'true' },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
              },
            },
          },
        })
      try { ws!.send(config) } catch { /* ignore */ }
      const reqId = randomUUID().replace(/-/g, '')
      const ssmlMsg =
        `X-RequestId:${reqId}\r\n` +
        'Content-Type:application/ssml+xml\r\n' +
        `X-Timestamp:${ts}\r\n` +
        'Path:ssml\r\n\r\n' + ssml
      try { ws!.send(ssmlMsg) } catch { /* ignore */ }
    }

    const parseWordMetadata = (jsonText: string) => {
      try {
        const obj = JSON.parse(jsonText) as any
        const meta = obj?.Metadata
        if (!Array.isArray(meta)) return
        for (const item of meta) {
          if (String(item?.Type ?? '').toLowerCase() !== 'wordboundary') continue
          const data = item?.Data ?? {}
          const text = String(data?.text?.Text ?? data?.Text ?? '')
          const offset = Number(data?.Offset)
          const duration = Number(data?.Duration)
          if (!text || !Number.isFinite(offset)) continue
          const startMs = Math.max(0, Math.round(offset / 10000))
          const endMs = Math.max(startMs, Math.round((offset + (Number.isFinite(duration) ? duration : 0)) / 10000))
          words.push({ text, startMs, endMs })
        }
      } catch { /* metadata 解析失败不影响音频 */ }
    }

    ws.addEventListener('open', () => { sendConfig() })
    ws.addEventListener('message', ev => {
      const data = (ev as MessageEvent).data as unknown
      if (typeof data === 'string') {
        // 文本消息：turn.end / audio.metadata
        if (/Path:\s*turn\.end/i.test(data) || /"Path"\s*:\s*"turn\.end"/i.test(data)) {
          const audio = Buffer.concat(chunks)
          if (audio.length === 0) finish(fail('edge', 'Edge TTS 未返回音频（非官方接口可能已变更）'))
          else finish({ ok: true, provider: 'edge', audio, mime: 'audio/mpeg', voiceId: voice, ...(words.length > 0 ? { words } : {}) })
          return
        }
        if (/Path:\s*audio\.metadata/i.test(data)) {
          const idx = data.indexOf('\r\n\r\n')
          if (idx >= 0) parseWordMetadata(data.slice(idx + 4))
        }
        return
      }
      // 二进制帧：2 字节头长度 + 文本头 + 音频数据
      const buf = data instanceof ArrayBuffer
        ? Buffer.from(data)
        : data instanceof Uint8Array
          ? Buffer.from(data)
          : null
      if (!buf || buf.length < 2) return
      const headerLen = buf.readUInt16BE(0)
      if (buf.length < 2 + headerLen) return
      const header = buf.subarray(2, 2 + headerLen).toString('utf8')
      if (/Path:\s*audio\.metadata/i.test(header)) {
        const body = buf.subarray(2 + headerLen).toString('utf8')
        parseWordMetadata(body)
        return
      }
      if (/Path:\s*audio/i.test(header)) {
        const audio = buf.subarray(2 + headerLen)
        if (audio.length > 0) chunks.push(audio)
      }
    })
    ws.addEventListener('error', ev => {
      const anyEv = ev as unknown as { error?: unknown; message?: string }
      const detail = anyEv?.error instanceof Error
        ? anyEv.error.message
        : (typeof anyEv?.message === 'string' && anyEv.message ? anyEv.message : '连接错误')
      finish(fail('edge', `Edge TTS 连接失败：${detail}（非官方接口，可能需要网络代理或已变更；可改用 mimo/minimax）`))
    })
    ws.addEventListener('close', ev => {
      if (settled) return
      const ce = ev as CloseEvent
      if (chunks.length > 0 && (ce.code === 1000 || ce.wasClean)) {
        const audio = Buffer.concat(chunks)
        finish({ ok: true, provider: 'edge', audio, mime: 'audio/mpeg', voiceId: voice, ...(words.length > 0 ? { words } : {}) })
        return
      }
      finish(fail('edge', `Edge TTS 连接被关闭（code ${ce.code}${ce.reason ? `：${ce.reason}` : ''}）；该接口为非官方服务，可改用 mimo/minimax。`))
    })
  })
}

// ─── 统一入口 ──────────────────────────────────────────────────────────────

function normalizeProvider(value: unknown): TtsProviderId | null {
  const p = String(value ?? 'mimo').trim().toLowerCase()
  if (p === 'mimo' || p === 'minimax' || p === 'edge') return p
  if (p === 'minimax-speech' || p === 'minimax_speech' || p === 'speech') return 'minimax'
  if (p === 'edge-tts' || p === 'edge_tts') return 'edge'
  if (p === 'mimo-tts' || p === 'mimo_tts') return 'mimo'
  return null
}

/**
 * 统一语音合成入口。
 */
export async function synthesizeTts(host: TtsHost, opts: TtsOptions): Promise<TtsResult> {
  const text = String(opts?.text ?? '').trim()
  const provider = normalizeProvider(opts?.provider)
  if (!provider) {
    return fail('mimo', `未知 TTS provider「${String(opts?.provider)}」；可选：mimo / minimax / edge`)
  }
  if (text === '') return fail(provider, '没有可合成的文本')
  try {
    const merged: TtsOptions = { ...opts, text, voiceId: opts.voiceId ?? opts.voice }
    if (provider === 'mimo') return await synthMimo(host, merged)
    if (provider === 'minimax') return await synthMinimax(host, merged)
    return await synthEdge(host, merged)
  } catch (e) {
    return fail(provider, `TTS 失败：${errMsg(e)}`)
  }
}

// ─── 音色列表 / 音色设计 / 音色复刻 ─────────────────────────────────────────

export interface TtsProviderInfo {
  id: TtsProviderId
  name: string
  configured: boolean
  keyEnv: string
  voices: Array<{ id: string; name: string; lang?: string }>
  note?: string
}

async function canResolve(host: TtsHost | undefined, name: string, envName: string, vendor?: string): Promise<boolean> {
  if (host?.resolveCredential) {
    try {
      const k = await host.resolveCredential(name, envName)
      if (k) return true
    } catch { /* 继续试其它来源 */ }
  }
  if (host?.resolveKey && vendor) {
    try {
      const k = await host.resolveKey(vendor)
      if (k) return true
    } catch { /* ignore */ }
  }
  return Boolean(process.env[envName] && process.env[envName]!.length > 0)
}

/** 列出各 TTS provider 的可用状态与内置音色。 */
export async function listTtsVoices(host?: TtsHost): Promise<{ providers: TtsProviderInfo[] }> {
  const [mimoOk, minimaxOk] = await Promise.all([
    canResolve(host, 'mimo-tts', 'MIMO_API_KEY', 'mimo'),
    canResolve(host, 'minimax', 'MINIMAX_API_KEY', 'minimax'),
  ])
  const wsOk = typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function'
  return {
    providers: [
      {
        id: 'mimo',
        name: 'MiMo TTS',
        configured: mimoOk,
        keyEnv: 'MIMO_API_KEY',
        voices: ANCHOR_VOICES.map(v => ({ id: v.id, name: v.name, lang: 'zh-CN' })),
      },
      {
        id: 'minimax',
        name: 'MiniMax Speech 2.8',
        configured: minimaxOk,
        keyEnv: 'MINIMAX_API_KEY',
        voices: MINIMAX_VOICES.map(v => ({ ...v })),
      },
      {
        id: 'edge',
        name: 'Edge TTS（非官方，免 Key）',
        configured: wsOk,
        keyEnv: '',
        voices: EDGE_VOICES.map(v => ({ ...v })),
        note: wsOk ? '非官方接口，可能随时失效或需要网络代理' : '当前 Node 运行时缺少全局 WebSocket，不可用',
      },
    ],
  }
}

export interface VoiceDesignResult {
  ok: boolean
  voiceId?: string
  audioDataUrl?: string
  mime?: string
  error?: string
}

function audioFieldToDataUrl(raw: unknown, timeoutMs: number): Promise<{ audioDataUrl?: string; mime?: string; error?: string }> {
  return (async () => {
    if (typeof raw !== 'string' || raw.length === 0) return {}
    const trimmed = raw.trim()
    if (/^https?:\/\//i.test(trimmed)) {
      const guarded = checkOutboundUrl(trimmed)
      if (!guarded.ok) return { error: `试听音频地址被拒绝：${guarded.reason}` }
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), timeoutMs)
      try {
        const r = await fetch(guarded.url.href, { signal: ac.signal })
        if (!r.ok) return { error: `下载试听音频失败 HTTP ${r.status}` }
        const buf = Buffer.from(await r.arrayBuffer())
        if (buf.length === 0) return { error: '试听音频为空' }
        const mime = sniffAudioMime(buf)
        return { audioDataUrl: `data:${mime};base64,${buf.toString('base64')}`, mime }
      } catch (e) {
        return { error: `下载试听音频失败：${errMsg(e)}` }
      } finally {
        clearTimeout(timer)
      }
    }
    const compact = trimmed.replace(/\s+/g, '')
    if (compact.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(compact)) {
      const buf = Buffer.from(compact, 'hex')
      if (buf.length > 0) {
        const mime = sniffAudioMime(buf)
        return { audioDataUrl: `data:${mime};base64,${buf.toString('base64')}`, mime }
      }
    }
    try {
      const buf = Buffer.from(compact, 'base64')
      if (buf.length > 0 && looksLikeAudio(buf)) {
        const mime = sniffAudioMime(buf)
        return { audioDataUrl: `data:${mime};base64,${buf.toString('base64')}`, mime }
      }
    } catch { /* ignore */ }
    return {}
  })()
}

/** MiniMax 音色设计（`/voice_design`）。 */
export async function designVoice(
  host: TtsHost,
  opts: { prompt: string; previewText?: string; name?: string },
): Promise<VoiceDesignResult> {
  const prompt = String(opts.prompt ?? '').trim()
  if (!prompt) return { ok: false, error: '缺少音色描述 prompt' }
  const key = await resolveMinimaxKey(host)
  if (!key) {
    return { ok: false, error: '未配置 MINIMAX_API_KEY：音色设计需要 MiniMax Key，请在 DSH 设置里的模型页填入，或在本机 .env 写入 MINIMAX_API_KEY=...。' }
  }
  const body: Record<string, unknown> = { prompt }
  if (opts.previewText && opts.previewText.trim() !== '') body.preview_text = opts.previewText.trim()
  const res = await minimaxDirect(host, '/voice_design', { method: 'POST', body, timeoutMs: 180_000 })
  if (!res.ok || !res.json) return { ok: false, error: res.error || 'MiniMax 音色设计失败' }
  const json = res.json
  const baseErr = minimaxBaseRespError(json)
  if (baseErr) return { ok: false, error: baseErr.message }
  const voiceId = String(json?.voice_id ?? json?.data?.voice_id ?? json?.voice_design?.voice_id ?? '').trim()
  const audioRaw = json?.audio ?? json?.data?.audio ?? json?.demo_audio ?? json?.data?.demo_audio ?? json?.audio_data
  const audio = await audioFieldToDataUrl(audioRaw, 60_000)
  if (!voiceId && !audio.audioDataUrl) {
    return { ok: false, error: 'MiniMax 音色设计返回里没有 voice_id 或试听音频（接口可能已变更或无该权限）' }
  }
  return {
    ok: true,
    ...(voiceId ? { voiceId } : {}),
    ...(audio.audioDataUrl ? { audioDataUrl: audio.audioDataUrl, mime: audio.mime } : {}),
    ...(audio.error ? { error: audio.error } : {}),
  }
}

export interface VoiceCloneResult {
  ok: boolean
  voiceId?: string
  demoAudioDataUrl?: string
  error?: string
}

function dataUrlExt(mime: string): string {
  if (mime.includes('wav')) return '.wav'
  if (mime.includes('mpeg') || mime.includes('mp3')) return '.mp3'
  if (mime.includes('m4a') || mime.includes('mp4')) return '.m4a'
  if (mime.includes('ogg')) return '.ogg'
  if (mime.includes('webm')) return '.webm'
  return '.wav'
}

/** MiniMax 音色复刻（文件上传 + `/voice_clone`）。 */
export async function cloneVoice(
  host: TtsHost,
  opts: { name: string; audioDataUrl: string },
): Promise<VoiceCloneResult> {
  const name = String(opts.name ?? '').trim()
  if (!name) return { ok: false, error: '缺少音色名称 name' }
  const parsed = parseAudioDataUrl(opts.audioDataUrl)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  if (parsed.buffer.length > 50 * 1024 * 1024) return { ok: false, error: '上传音频过大（上限 50 MB）' }
  const key = await resolveMinimaxKey(host)
  if (!key) {
    return { ok: false, error: '未配置 MINIMAX_API_KEY：音色复刻需要 MiniMax Key，请在 DSH 设置里的模型页填入，或在本机 .env 写入 MINIMAX_API_KEY=...。' }
  }

  // 1) 上传文件（multipart）
  const upload = await minimaxDirect(host, '/files/upload', {
    method: 'POST',
    timeoutMs: 120_000,
    buildForm: () => {
      const form = new FormData()
      form.append('purpose', 'voice_clone')
      const blob = new Blob([parsed.buffer], { type: parsed.mime || 'audio/wav' })
      form.append('file', blob, `voice${dataUrlExt(parsed.mime)}`)
      return { body: form }
    },
  })
  if (!upload.ok || !upload.json) {
    return {
      ok: false,
      error:
        `MiniMax 音色复刻失败（文件上传）：${upload.error || '未知原因'}。` +
        '音色复刻通常需要 MiniMax 开放平台完成实名认证，并确认 Key 有文件/音色复刻权限；' +
        '也要确认 MINIMAX_API_KEY 区域与请求区域一致（中国站 api.minimaxi.com / 国际站 api.minimax.io）。',
    }
  }
  const uploadBaseErr = minimaxBaseRespError(upload.json)
  if (uploadBaseErr) {
    return {
      ok: false,
      error: `MiniMax 音色复刻失败（文件上传）：${uploadBaseErr.message}。需要实名认证与对应 Key 权限。`,
    }
  }
  const fileId = String(upload.json?.file?.file_id ?? upload.json?.file_id ?? upload.json?.data?.file_id ?? '').trim()
  if (!fileId) {
    return { ok: false, error: 'MiniMax 文件上传成功但响应里没有 file_id（接口可能已变更）' }
  }

  // 2) 克隆
  const voiceId = `agnes_${Date.now().toString(36)}`
  const clone = await minimaxDirect(host, '/voice_clone', {
    method: 'POST',
    timeoutMs: 180_000,
    body: { file_id: fileId, voice_id: voiceId },
  })
  if (!clone.ok || !clone.json) {
    return {
      ok: false,
      error:
        `MiniMax 音色复刻失败（voice_clone）：${clone.error || '未知原因'}。` +
        '可能原因：账号未完成实名认证、Key 无 voice_clone 权限、或该区域不提供音色复刻。',
    }
  }
  const cloneBaseErr = minimaxBaseRespError(clone.json)
  if (cloneBaseErr) {
    return {
      ok: false,
      error: `MiniMax 音色复刻失败（voice_clone）：${cloneBaseErr.message}。可能需要完成实名认证或使用有权限的 Key/区域。`,
    }
  }
  const returnedId = String(clone.json?.voice_id ?? clone.json?.data?.voice_id ?? clone.json?.file?.voice_id ?? voiceId).trim() || voiceId
  const demoRaw = clone.json?.demo_audio ?? clone.json?.data?.demo_audio ?? clone.json?.audio
  const demo = await audioFieldToDataUrl(demoRaw, 60_000)
  return {
    ok: true,
    voiceId: returnedId,
    ...(demo.audioDataUrl ? { demoAudioDataUrl: demo.audioDataUrl } : {}),
    ...(demo.error ? { error: demo.error } : {}),
  }
}

/** 测试/诊断用：暴露 provider 列表 id。 */
export const TTS_PROVIDER_IDS: readonly TtsProviderId[] = ['mimo', 'minimax', 'edge']
