/**
 * 1.4.0 · C6 音效层（Host 端）。
 *
 * 内置少量用 ffmpeg 程序合成的音效（whoosh / riser / impact / heartbeat /
 * ambience），首次使用时懒生成到 `dataRoot()/sfx/<type>.wav`，幂等。
 * 不引入任何第三方音频素材，也不依赖网络。
 *
 * 同时提供对白听感滤镜（电话音 / 礼堂 / 回声 / 机器人）的 ffmpeg 滤镜串，
 * 由 audio-mix 混音总线在铺人声时套用。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dataRoot, ffmpeg, resolveFfmpeg } from './ffmpeg.js'

export const SFX_TYPES = ['whoosh', 'riser', 'impact', 'heartbeat', 'ambience'] as const
export type SfxType = (typeof SFX_TYPES)[number]

export interface SfxDefinition {
  id: SfxType
  name: string
  durationSec: number
  description: string
  /** lavfi 输入源（-f lavfi -i）。 */
  source: string
  /** 后置滤镜链（-af）。 */
  filter: string
}

export const SFX_DEFINITIONS: readonly SfxDefinition[] = [
  {
    id: 'whoosh',
    name: '转场 · 呼啸',
    durationSec: 0.9,
    description: '粉噪扫频，用于镜头切换 / 甩镜',
    source: 'anoisesrc=color=pink:duration=0.9:amplitude=0.6:seed=42',
    filter: 'highpass=f=400,lowpass=f=2200,afade=t=in:st=0:d=0.35,afade=t=out:st=0.35:d=0.55,volume=0.7',
  },
  {
    id: 'riser',
    name: '蓄势 · 上升',
    durationSec: 1.64,
    description: '音高上行的合成音，用于悬念 / 高潮前铺垫',
    source: "aevalsrc='0.35*sin(2*PI*(90*t+150*t*t))':d=1.6:s=44100",
    filter: 'afade=t=in:st=0:d=0.5,afade=t=out:st=1.25:d=0.35,volume=0.6,aecho=0.8:0.6:40:0.3',
  },
  {
    id: 'impact',
    name: '撞击 · 低频',
    durationSec: 1.2,
    description: '低频衰减冲击，用于重音 / 打点',
    source: "aevalsrc='0.8*exp(-6*t)*sin(2*PI*55*t)+0.25*exp(-10*t)*sin(2*PI*130*t)':d=1.2:s=44100",
    filter: 'lowpass=f=300,volume=0.9',
  },
  {
    id: 'heartbeat',
    name: '心跳',
    durationSec: 1.8,
    description: '双拍低频，用于紧张 / 情绪段落',
    source:
      "aevalsrc='0.75*exp(-16*mod(t\\,0.9))*sin(2*PI*52*t)+" +
      "0.5*exp(-20*max(0\\,mod(t-0.3\\,0.9)))*sin(2*PI*46*t)*if(gte(mod(t\\,0.9)\\,0.3)\\,1\\,0)':d=1.8:s=44100",
    filter: 'lowpass=f=200,volume=0.9',
  },
  {
    id: 'ambience',
    name: '环境底噪',
    durationSec: 6,
    description: '低通棕噪，循环铺底营造空间感',
    source: 'anoisesrc=color=brown:duration=6:amplitude=0.25:seed=7',
    filter: 'lowpass=f=600,highpass=f=60,volume=0.35,afade=t=in:st=0:d=0.6,afade=t=out:st=5.4:d=0.6',
  },
] as const

export function sfxDir(): string {
  const dir = join(dataRoot(), 'sfx')
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return dir
}

export function isSfxType(value: unknown): value is SfxType {
  return typeof value === 'string' && (SFX_TYPES as readonly string[]).includes(value)
}

export function getSfxDefinition(type: string): SfxDefinition | null {
  return SFX_DEFINITIONS.find(d => d.id === type) ?? null
}

export function sfxFilePath(type: string): string | null {
  if (!isSfxType(type)) return null
  return join(sfxDir(), `${type}.wav`)
}

/** 校验并返回已存在的音效文件（不触发懒生成）。 */
export function existingSfxFile(type: string): string | null {
  const file = sfxFilePath(type)
  if (!file) return null
  try {
    return existsSync(file) && statSync(file).size > 0 ? file : null
  } catch { return null }
}

const inFlight = new Map<string, Promise<{ ok: boolean; file?: string; error?: string }>>()

/**
 * 确保某个内置音效已落盘（惰性生成，幂等）。并发调用共享同一次生成。
 */
export function ensureSfxFile(type: string): Promise<{ ok: boolean; file?: string; error?: string }> {
  if (!isSfxType(type)) {
    return Promise.resolve({ ok: false, error: `未知音效类型「${String(type)}」；可选：${SFX_TYPES.join(' / ')}` })
  }
  const existing = existingSfxFile(type)
  if (existing) return Promise.resolve({ ok: true, file: existing })
  const running = inFlight.get(type)
  if (running) return running
  const def = getSfxDefinition(type)!
  const task = (async (): Promise<{ ok: boolean; file?: string; error?: string }> => {
    const ff = await resolveFfmpeg()
    if (!ff) return { ok: false, error: '未找到 ffmpeg，无法合成内置音效' }
    const file = sfxFilePath(type)!
    const r = await ffmpeg([
      '-f', 'lavfi', '-i', def.source,
      '-af', def.filter,
      '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le',
      file,
    ], 60_000)
    if (!r.ok || !existsSync(file) || statSync(file).size === 0) {
      return { ok: false, error: `生成音效 ${type} 失败：${r.error || '未知原因'}` }
    }
    return { ok: true, file }
  })()
  inFlight.set(type, task)
  void task.finally(() => { inFlight.delete(type) })
  return task
}

/** 一次生成全部内置音效（设置页/冒烟测试用）。 */
export async function ensureAllSfx(): Promise<{ ok: boolean; files: string[]; errors: string[] }> {
  const files: string[] = []
  const errors: string[] = []
  for (const t of SFX_TYPES) {
    const r = await ensureSfxFile(t)
    if (r.ok && r.file) files.push(r.file)
    else errors.push(r.error || `生成 ${t} 失败`)
  }
  return { ok: errors.length === 0, files, errors }
}

// ─── 对白听感滤镜（audio_fx）──────────────────────────────────────────────

export const AUDIO_FX_TYPES = ['telephone', 'auditorium', 'echo', 'robot'] as const
export type AudioFxType = (typeof AUDIO_FX_TYPES)[number]

export function isAudioFx(value: unknown): value is AudioFxType {
  return typeof value === 'string' && (AUDIO_FX_TYPES as readonly string[]).includes(value)
}

const AUDIO_FX_FILTERS: Record<AudioFxType, string> = {
  // 电话音：窄带 + 压缩
  telephone: 'highpass=f=300,lowpass=f=3400,acompressor=threshold=-18dB:ratio=4:attack=5:release=80',
  // 礼堂：早期反射 + 轻微空间感
  auditorium: 'aecho=0.8:0.55:80|160:0.35|0.2,equalizer=f=200:t=q:w=1:g=2',
  // 回声：单次明显延迟
  echo: 'aecho=0.8:0.88:60|120:0.4|0.25',
  // 机器人：窄带 + 短促金属调制
  robot: 'highpass=f=200,lowpass=f=2800,aecho=0.8:0.7:6|12:0.35|0.2,vibrato=f=25:d=0.4',
}

/**
 * 返回 audio_fx 对应的 ffmpeg 滤镜串；未知/空值返回 null（不套滤镜）。
 */
export function audioFxFilter(fx: string | undefined | null): string | null {
  if (typeof fx !== 'string') return null
  const key = fx.trim().toLowerCase()
  if (key === '') return null
  return (AUDIO_FX_FILTERS as Record<string, string>)[key] ?? null
}
