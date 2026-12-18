/**
 * 1.4.0 · C10 素材音频清洗（降噪 / 去齿音 / 响度归一）。
 *
 * 输入上传的 data URL，按 preset 用 ffmpeg 处理成 wav：
 *   light  : 轻度降噪（少处理一点，保留气声）
 *   medium : 标准链 `highpass=f=80,afftdn=nf=-25,deesser,loudnorm=I=-16:TP=-1`
 *   strong : 强降噪 + 轻压缩
 *
 * 明确**不支持**去混响与人声分离：那是声源分离模型的能力，ffmpeg 滤镜做不到；
 * 调用方若传 operation 要这两项会拿到可读错误，而不是一个「听起来差不多」的结果。
 *
 * 产物落 `dataRoot()/audio-clean/<id>.wav`（规格要求）。因为 1.4.0 的 V14 路由
 * 只能回 JSON、不能直接回二进制，这里同时写一份到 `dataRoot()/agent/audio-clean/`
 * 让现有 `/agnes-studio/api/media/agent/...` 媒体路由可播放；两处同一个文件内容。
 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataRoot, ffmpeg, probeMedia } from './ffmpeg.js'

export type CleanPreset = 'light' | 'medium' | 'strong'

export const CLEAN_PRESETS: Record<CleanPreset, { label: string; filter: string; description: string }> = {
  light: {
    label: '轻度',
    filter: 'highpass=f=80,afftdn=nf=-30,deesser,loudnorm=I=-16:TP=-1',
    description: '轻度降噪：去低频轰鸣与齿音，尽量保留气声',
  },
  medium: {
    label: '标准',
    filter: 'highpass=f=80,afftdn=nf=-25,deesser,loudnorm=I=-16:TP=-1',
    description: '标准降噪：去低频/底噪/齿音并把响度归一到 -16 LUFS',
  },
  strong: {
    label: '强力',
    filter: 'highpass=f=100,afftdn=nf=-20,deesser,acompressor=threshold=-18dB:ratio=3:attack=5:release=80,loudnorm=I=-16:TP=-1',
    description: '强力降噪 + 轻压缩：适合底噪很大的素材，可能削掉一点气声',
  },
}

export const CLEAN_UNSUPPORTED = ['去混响', '人声分离'] as const

export interface CleanAudioResult {
  ok: boolean
  id?: string
  rel?: string
  url?: string
  bytes?: number
  preset?: CleanPreset
  durationMs?: number
  error?: string
  unsupported?: string[]
}

export function normalizeCleanPreset(value: unknown): CleanPreset {
  const key = String(value ?? 'medium').trim().toLowerCase()
  return (key === 'light' || key === 'strong') ? key : 'medium'
}

export function cleanDir(): string {
  const dir = join(dataRoot(), 'audio-clean')
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return dir
}

/** 解析 data URL → { buffer, mime }。 */
function decodeDataUrl(raw: unknown): { ok: true; buffer: Buffer; mime: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: '缺少音频 dataUrl' }
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(raw)
  if (!m) return { ok: false, error: 'dataUrl 格式不正确（需要 data:audio/...;base64,...）' }
  const mime = (m[1] || 'application/octet-stream').toLowerCase()
  if (!mime.startsWith('audio/') && mime !== 'application/octet-stream' && mime !== 'video/mp4' && mime !== 'video/webm') {
    return { ok: false, error: `只支持音频 dataUrl，收到 ${mime}` }
  }
  let buffer: Buffer
  try {
    buffer = m[2] ? Buffer.from(m[3] ?? '', 'base64') : Buffer.from(decodeURIComponent(m[3] ?? ''), 'binary')
  } catch (e) {
    return { ok: false, error: `dataUrl 解码失败：${e instanceof Error ? e.message : String(e)}` }
  }
  if (buffer.length === 0) return { ok: false, error: '上传的音频为空' }
  return { ok: true, buffer, mime }
}

function extForAudioMime(mime: string): string {
  if (mime.includes('wav') || mime.includes('wave')) return '.wav'
  if (mime.includes('mpeg') || mime.includes('mp3')) return '.mp3'
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return '.m4a'
  if (mime.includes('ogg')) return '.ogg'
  if (mime.includes('webm')) return '.webm'
  if (mime.includes('flac')) return '.flac'
  return '.bin'
}

/**
 * 清洗一段上传音频。
 *
 * @param input.dataUrl - 上传音频的 data URL。
 * @param input.preset - light / medium / strong（非法值按 medium）。
 */
export async function cleanAudio(input: {
  dataUrl?: string
  preset?: string
}): Promise<CleanAudioResult> {
  const preset = normalizeCleanPreset(input.preset)
  const decoded = decodeDataUrl(input.dataUrl)
  if (!decoded.ok) return { ok: false, error: decoded.error }
  if (decoded.buffer.length > 80 * 1024 * 1024) {
    return { ok: false, error: `音频过大（${(decoded.buffer.length / 1048576).toFixed(1)} MB），上限 80 MB` }
  }
  const id = randomUUID().slice(0, 12)
  const dir = cleanDir()
  const src = join(dir, `src-${id}${extForAudioMime(decoded.mime)}`)
  const out = join(dir, `${id}.wav`)
  try {
    writeFileSync(src, decoded.buffer)
    const filter = CLEAN_PRESETS[preset].filter
    const r = await ffmpeg([
      '-i', src,
      '-af', filter,
      '-ar', '44100',
      '-c:a', 'pcm_s16le',
      out,
    ], 300_000)
    if (!r.ok || !existsSync(out) || statSync(out).size === 0) {
      try { rmSync(out, { force: true }) } catch { /* ignore */ }
      return { ok: false, error: `音频清洗失败：${r.error || 'ffmpeg 未产出文件'}`, preset }
    }
    const bytes = statSync(out).size
    // 现有媒体路由能服务的副本（/agnes-studio/api/media/agent/...）
    const publicDir = join(dataRoot(), 'agent', 'audio-clean')
    try {
      mkdirSync(publicDir, { recursive: true })
      copyFileSync(out, join(publicDir, `${id}.wav`))
    } catch { /* 副本写不进去时，主产物仍在；url 仍返回，由媒体路由决定是否 404 */ }
    const probe = await probeMedia(out).catch(() => null)
    const durationMs = probe && probe.ok && probe.duration > 0 ? Math.round(probe.duration * 1000) : undefined
    return {
      ok: true,
      id,
      rel: `audio-clean/${id}.wav`,
      url: `/agnes-studio/api/media/agent/audio-clean/${id}.wav`,
      bytes,
      preset,
      durationMs,
      unsupported: [...CLEAN_UNSUPPORTED],
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), preset }
  } finally {
    try { rmSync(src, { force: true }) } catch { /* ignore */ }
  }
}

/** 校验 audio-clean 产物路径（供路由/下载用）。 */
export function resolveCleanFile(id: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null
  const file = join(cleanDir(), `${id}.wav`)
  return existsSync(file) ? file : null
}
