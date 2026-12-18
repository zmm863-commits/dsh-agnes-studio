/**
 * 1.4.0 · C1 混音总线（Host 端）。
 *
 * 把原先「BGM volume + amix」的两行升级成一条完整总线：
 *   - BGM 用 `-stream_loop -1` 循环铺满成片时长（可关），带淡入淡出；
 *   - 人声侧链（sidechaincompress）避让 BGM —— sidechain 支路必须 apad 到全片
 *     时长，否则人声一结束 sidechaincompress 的输出就提前结束，整条音轨被截短；
 *   - 人声滤镜（电话音 / 礼堂 / 回声 / 机器人）与逐镜 SFX 定位叠加；
 *   - 末端 alimiter 防削波；
 *   - 可选两遍 loudnorm：第一遍 print_format=json 读 input_i / input_tp 等，
 *     第二遍带 measured_* 做线性归一，避免单遍动态归一带来的音量呼吸。
 *
 * 所有函数都不直接把错误抛给调用方：混音失败返回 { ok:false, error }，
 * 由上层决定「不卡成片但把原因带回去」。
 */
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { ffmpeg, probeMedia, dataRoot } from './ffmpeg.js'
import { audioFxFilter } from './sfx-engine.js'

export interface MixVoicePart {
  /** 音频或视频文件路径（视频取 `[i:a]`）。 */
  file: string
  /** 相对成片起点的毫秒偏移。 */
  delayMs: number
  /** 线性增益，默认 1。 */
  gain?: number
  /** 对白听感滤镜：telephone / auditorium / echo / robot（C6）。 */
  audioFx?: string
}

export interface MixSfxPart {
  file: string
  delayMs: number
  gain?: number
}

export interface MixBgmOptions {
  file: string
  /** 0~1，默认 0.4。 */
  volume?: number
  /** 是否循环铺满，默认 true。 */
  loop?: boolean
  /** 淡入秒数，默认 0.5。 */
  fadeIn?: number
  /** 淡出秒数，默认 1.5。 */
  fadeOut?: number
  /** 侧链避让强度 0~1，默认 0.4；0 = 不避让。 */
  ducking?: number
}

export interface MixTrackOptions {
  /** 成片时长（秒）。循环 BGM 时必须给；省略时按各段探测结果取最长。 */
  durationSec?: number
  voice?: MixVoicePart[]
  sfx?: MixSfxPart[]
  bgm?: MixBgmOptions
  /** 目标响度（LUFS），默认 -14；传 null/0 或 loudness:false 关闭两遍 loudnorm。 */
  loudnessTarget?: number | null
  loudness?: boolean
  sampleRate?: number
  output: string
  /** 输出编码码率（非 wav 时），默认 192k。 */
  bitrate?: string
  timeoutMs?: number
}

export interface MixApplied {
  loop: boolean
  fadeIn: number
  fadeOut: number
  ducking: number
  sfx: number
  voice: number
  loudnorm: boolean
}

export interface MixLoudnessReport {
  target: number
  applied: boolean
  inputI?: number
  inputTp?: number
  skippedReason?: string
}

export interface MixTrackResult {
  ok: boolean
  file?: string
  error?: string
  durationSec: number
  applied: MixApplied
  loudness?: MixLoudnessReport
  stderr?: string
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, n))
}

function numOr(v: unknown, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function fmtSec(n: number): string {
  return (Math.round(n * 1000) / 1000).toString()
}

/**
 * 组装 filter_complex（不含两遍 loudnorm，那是 renderMixTrack 的第二阶段）。
 * 单独导出便于冒烟测试检查「有没有真的上循环/淡入淡出/侧链/apad/alimiter」。
 */
export function buildMixFilter(opts: {
  durationSec: number
  voice?: MixVoicePart[]
  sfx?: MixSfxPart[]
  bgm?: MixBgmOptions
  sampleRate?: number
}): { filterComplex: string; applied: MixApplied } {
  const sr = opts.sampleRate ?? 44100
  const dur = Math.max(0.05, opts.durationSec)
  const voices = opts.voice ?? []
  const sfx = opts.sfx ?? []
  const bgm = opts.bgm
  const chains: string[] = []
  const fmt = `aformat=sample_rates=${sr}:channel_layouts=stereo`

  voices.forEach((p, i) => {
    const fx = p.audioFx ? audioFxFilter(p.audioFx) : null
    const gain = clamp(numOr(p.gain, 1), 0, 4)
    let chain = `[${i}:a]${fmt}`
    if (fx) chain += `,${fx}`
    chain += `,volume=${gain},adelay=${Math.max(0, Math.round(p.delayMs))}:all=1[v${i}]`
    chains.push(chain)
  })

  sfx.forEach((p, j) => {
    const idx = voices.length + j
    const gain = clamp(numOr(p.gain, 1), 0, 4)
    chains.push(`[${idx}:a]${fmt},volume=${gain},adelay=${Math.max(0, Math.round(p.delayMs))}:all=1[s${j}]`)
  })

  // 前景：人声 + SFX。人声单独先混一次，既用于合成也用作侧链 key。
  let voiceLabel = ''
  if (voices.length > 0) {
    if (voices.length === 1) {
      chains.push(`[v0]anull[voice]`)
    } else {
      chains.push(`${voices.map((_, i) => `[v${i}]`).join('')}amix=inputs=${voices.length}:duration=longest:normalize=0[voice]`)
    }
    voiceLabel = 'voice'
  }
  let sfxLabel = ''
  if (sfx.length > 0) {
    if (sfx.length === 1) {
      chains.push(`[s0]anull[sfx]`)
    } else {
      chains.push(`${sfx.map((_, j) => `[s${j}]`).join('')}amix=inputs=${sfx.length}:duration=longest:normalize=0[sfx]`)
    }
    sfxLabel = 'sfx'
  }

  const bgmIdx = voices.length + sfx.length
  const bgmLoop = Boolean(bgm && bgm.loop !== false)
  const bgmVol = clamp(numOr(bgm?.volume, 0.4), 0, 2)
  const fadeIn = bgm ? clamp(numOr(bgm.fadeIn, 0.5), 0, dur) : 0
  const fadeOut = bgm ? clamp(numOr(bgm.fadeOut, 1.5), 0, dur) : 0
  const ducking = bgm ? clamp(numOr(bgm.ducking, 0.4), 0, 1) : 0
  const doDuck = Boolean(bgm) && ducking > 0 && voices.length > 0

  let bgmLabel = ''
  if (bgm) {
    let chain = `[${bgmIdx}:a]${fmt},volume=${bgmVol},atrim=0:${fmtSec(dur)},asetpts=PTS-STARTPTS`
    if (fadeIn > 0) chain += `,afade=t=in:st=0:d=${fmtSec(fadeIn)}`
    if (fadeOut > 0) {
      chain += `,afade=t=out:st=${fmtSec(Math.max(0, dur - fadeOut))}:d=${fmtSec(fadeOut)}`
    }
    if (doDuck) {
      // sidechain 支路必须补到全片时长：否则人声结束 → sidechaincompress 提前 EOF
      chains.push(`[voice]asplit=2[vmain][vsc]`)
      chains.push(`[vsc]apad=whole_dur=${fmtSec(dur)},atrim=0:${fmtSec(dur)},asetpts=PTS-STARTPTS[vkey]`)
      // ducking 0~1 → ratio 2~20（0.4 时约 9.2）
      const ratio = 2 + ducking * 18
      chains.push(
        `${chain}[bgmpre]`,
      )
      chains.push(
        `[bgmpre][vkey]sidechaincompress=threshold=0.03:ratio=${fmtSec(ratio)}:attack=15:release=280:makeup=1[bgmduck]`,
      )
      bgmLabel = 'bgmduck'
    } else {
      chains.push(`${chain}[bgmpre]`)
      bgmLabel = 'bgmpre'
    }
  }

  // 合并前景（人声主路 + SFX）
  let fgLabel = ''
  if (voiceLabel && sfxLabel) {
    const vlabel = doDuck ? 'vmain' : voiceLabel
    chains.push(`[${vlabel}][${sfxLabel}]amix=inputs=2:duration=longest:normalize=0[fg]`)
    fgLabel = 'fg'
  } else if (voiceLabel) {
    if (doDuck) {
      chains.push(`[vmain]anull[fg]`)
    } else {
      chains.push(`[voice]anull[fg]`)
    }
    fgLabel = 'fg'
  } else if (sfxLabel) {
    chains.push(`[sfx]anull[fg]`)
    fgLabel = 'fg'
  }

  let preLabel = ''
  if (fgLabel && bgmLabel) {
    chains.push(`[${fgLabel}][${bgmLabel}]amix=inputs=2:duration=longest:normalize=0[pre]`)
    preLabel = 'pre'
  } else if (fgLabel) {
    chains.push(`[${fgLabel}]anull[pre]`)
    preLabel = 'pre'
  } else if (bgmLabel) {
    chains.push(`[${bgmLabel}]anull[pre]`)
    preLabel = 'pre'
  }

  if (preLabel) {
    chains.push(
      `[${preLabel}]alimiter=limit=0.95:level=false,apad=whole_dur=${fmtSec(dur)},atrim=0:${fmtSec(dur)},asetpts=PTS-STARTPTS[out]`,
    )
  }

  return {
    filterComplex: chains.join(';'),
    applied: {
      loop: bgmLoop && Boolean(bgm),
      fadeIn,
      fadeOut,
      ducking: doDuck ? ducking : 0,
      sfx: sfx.length,
      voice: voices.length,
      loudnorm: false,
    },
  }
}

/** 解析 loudnorm 第一遍 stderr 里的 JSON。 */
export function parseLoudnormJson(stderr: string): {
  inputI: number; inputTp: number; inputLra: number; inputThresh: number; targetOffset: number
} | null {
  const matches = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g)
  if (!matches || matches.length === 0) return null
  try {
    const obj = JSON.parse(matches[matches.length - 1]!) as Record<string, string>
    const parse = (v: unknown): number => {
      if (typeof v !== 'string') return Number.NaN
      return Number(v)
    }
    const inputI = parse(obj.input_i)
    const inputTp = parse(obj.input_tp)
    const inputLra = parse(obj.input_lra)
    const inputThresh = parse(obj.input_thresh)
    const targetOffset = parse(obj.target_offset)
    if (!Number.isFinite(inputI) || !Number.isFinite(inputTp)) return null
    return {
      inputI,
      inputTp,
      inputLra: Number.isFinite(inputLra) ? inputLra : 0,
      inputThresh: Number.isFinite(inputThresh) ? inputThresh : -70,
      targetOffset: Number.isFinite(targetOffset) ? targetOffset : 0,
    }
  } catch {
    return null
  }
}

function codecArgs(output: string, sampleRate: number, bitrate: string): string[] {
  const ext = extname(output).toLowerCase()
  if (ext === '.wav') return ['-c:a', 'pcm_s16le', '-ar', String(sampleRate)]
  if (ext === '.mp3') return ['-c:a', 'libmp3lame', '-b:a', bitrate, '-ar', String(sampleRate)]
  return ['-c:a', 'aac', '-b:a', bitrate, '-ar', String(sampleRate)]
}

async function probeDurationSafe(file: string): Promise<number> {
  try {
    const p = await probeMedia(file)
    return p.ok && p.duration > 0 ? p.duration : 0
  } catch { return 0 }
}

/**
 * 渲染一条完整混音轨。
 */
export async function renderMixTrack(opts: MixTrackOptions): Promise<MixTrackResult> {
  const sampleRate = opts.sampleRate ?? 44100
  const bitrate = opts.bitrate ?? '192k'
  const emptyApplied: MixApplied = {
    loop: false, fadeIn: 0, fadeOut: 0, ducking: 0, sfx: 0, voice: 0, loudnorm: false,
  }
  const voices = (opts.voice ?? []).filter(v => v && v.file)
  const sfx = (opts.sfx ?? []).filter(s => s && s.file)
  const bgm = opts.bgm && opts.bgm.file ? opts.bgm : undefined

  if (voices.length === 0 && sfx.length === 0 && !bgm) {
    return { ok: false, error: '没有可混音的音源（人声 / BGM / 音效都为空）', durationSec: 0, applied: emptyApplied }
  }
  for (const p of voices) {
    if (!existsSync(p.file) || statSync(p.file).size === 0) {
      return { ok: false, error: `人声音源不存在或为空：${p.file}`, durationSec: 0, applied: emptyApplied }
    }
  }
  for (const s of sfx) {
    if (!existsSync(s.file) || statSync(s.file).size === 0) {
      return { ok: false, error: `音效文件不存在或为空：${s.file}`, durationSec: 0, applied: emptyApplied }
    }
  }
  if (bgm && (!existsSync(bgm.file) || statSync(bgm.file).size === 0)) {
    return { ok: false, error: `BGM 文件不存在或为空：${bgm.file}`, durationSec: 0, applied: emptyApplied }
  }

  // 时长：显式传入优先；否则按各段真实时长推算
  let durationSec = Number(opts.durationSec)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    let maxEnd = 0
    for (const p of voices) {
      const d = await probeDurationSafe(p.file)
      maxEnd = Math.max(maxEnd, p.delayMs / 1000 + d)
    }
    for (const s of sfx) {
      const d = await probeDurationSafe(s.file)
      maxEnd = Math.max(maxEnd, s.delayMs / 1000 + d)
    }
    if (bgm) {
      const loop = bgm.loop !== false
      if (loop) {
        return {
          ok: false,
          error: '循环 BGM 必须提供成片时长（durationSec）才能铺满并淡出',
          durationSec: 0,
          applied: emptyApplied,
        }
      }
      const d = await probeDurationSafe(bgm.file)
      maxEnd = Math.max(maxEnd, d)
    }
    durationSec = maxEnd
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { ok: false, error: '无法确定成片时长，混音中止', durationSec: 0, applied: emptyApplied }
  }
  durationSec = Math.round(durationSec * 1000) / 1000

  const { filterComplex, applied } = buildMixFilter({
    durationSec, voice: voices, sfx, bgm: bgm
      ? {
          file: bgm.file,
          volume: bgm.volume,
          loop: bgm.loop !== false,
          fadeIn: bgm.fadeIn,
          fadeOut: bgm.fadeOut,
          ducking: bgm.ducking,
        }
      : undefined,
    sampleRate,
  })

  const inputArgs: string[] = []
  for (const p of voices) inputArgs.push('-i', p.file)
  for (const s of sfx) inputArgs.push('-i', s.file)
  if (bgm) {
    if (bgm.loop !== false) inputArgs.push('-stream_loop', '-1')
    inputArgs.push('-i', bgm.file)
  }

  const targetRaw = opts.loudnessTarget
  const target = targetRaw === null || targetRaw === 0
    ? 0
    : (Number.isFinite(Number(targetRaw)) ? Number(targetRaw) : -14)
  const useLoudnorm = opts.loudness !== false && target <= -5 && target >= -60

  const outDir = dirname(opts.output)
  try { mkdirSync(outDir, { recursive: true }) } catch { /* ignore */ }
  const tmpRaw = join(dataRoot(), `mix-raw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`)
  const firstOut = useLoudnorm ? tmpRaw : opts.output

  try {
    const firstArgs = [
      ...inputArgs,
      '-filter_complex', filterComplex,
      '-map', '[out]',
      '-t', fmtSec(durationSec),
      ...codecArgs(firstOut, sampleRate, bitrate),
      firstOut,
    ]
    const first = await ffmpeg(firstArgs, opts.timeoutMs ?? 600_000)
    if (!first.ok || !existsSync(firstOut)) {
      return {
        ok: false,
        error: first.error || '混音失败',
        durationSec,
        applied,
        stderr: first.stderr?.slice(-800),
      }
    }
    if (!useLoudnorm) {
      return { ok: true, file: opts.output, durationSec, applied }
    }

    // ── 第一遍：测响度 ──
    const measure = await ffmpeg([
      '-i', tmpRaw,
      '-af', `loudnorm=I=${target}:TP=-1:LRA=11:print_format=json`,
      '-f', 'null', '-',
    ], 180_000)
    const measured = measure.ok ? parseLoudnormJson(measure.stderr) : null
    const loudness: MixLoudnessReport = { target, applied: false }

    if (measured && Number.isFinite(measured.inputI)) {
      // ── 第二遍：按实测值线性归一 ──
      const second = await ffmpeg([
        '-i', tmpRaw,
        '-af',
        `loudnorm=I=${target}:TP=-1:LRA=11:` +
        `measured_I=${fmtSec(measured.inputI)}:measured_TP=${fmtSec(measured.inputTp)}:` +
        `measured_LRA=${fmtSec(measured.inputLra)}:measured_thresh=${fmtSec(measured.inputThresh)}:` +
        `offset=${fmtSec(measured.targetOffset)}:linear=true,` +
        `alimiter=limit=0.98:level=false,apad=whole_dur=${fmtSec(durationSec)},atrim=0:${fmtSec(durationSec)}`,
        ...codecArgs(opts.output, sampleRate, bitrate),
        opts.output,
      ], opts.timeoutMs ?? 600_000)
      if (second.ok && existsSync(opts.output)) {
        loudness.applied = true
        loudness.inputI = measured.inputI
        loudness.inputTp = measured.inputTp
        applied.loudnorm = true
        return { ok: true, file: opts.output, durationSec, applied, loudness }
      }
      loudness.skippedReason = `第二遍 loudnorm 失败：${second.error || '未知原因'}`
    } else {
      loudness.skippedReason = measure.ok
        ? '第一遍 loudnorm 未返回可解析的 input_i（可能是静音）'
        : `第一遍 loudnorm 失败：${measure.error || '未知原因'}`
    }

    // 归一失败：退回原样转码交付，绝不留下半截文件
    const fallback = await ffmpeg([
      '-i', tmpRaw, ...codecArgs(opts.output, sampleRate, bitrate), opts.output,
    ], opts.timeoutMs ?? 600_000)
    if (!fallback.ok || !existsSync(opts.output)) {
      return {
        ok: false,
        error: fallback.error || '混音输出编码失败',
        durationSec,
        applied,
        loudness,
      }
    }
    return { ok: true, file: opts.output, durationSec, applied, loudness }
  } finally {
    try { if (existsSync(tmpRaw)) rmSync(tmpRaw, { force: true }) } catch { /* ignore */ }
  }
}
