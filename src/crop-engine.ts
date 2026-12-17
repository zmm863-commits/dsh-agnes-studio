/**
 * 一版多裁（多平台尺寸适配）—— 短剧成片一次出多份平台规格。
 *
 * 【为什么单独成模块】drama-engine.ts 已经三千行；裁切只依赖 ffmpeg.ts 的
 * 基础能力（ffmpeg / probeMedia），不认识任务与 UI。单独放这里，两边都薄。
 *
 * 【平台数值怎么来的】下面每个 profile 的宽高是人工核对过的**通用保守档**
 * （主流平台封面/投稿的常见发布尺寸，偶数像素、yuv420p 可直接编码）。
 * 平台规格会变，数值需人工核对 —— 本模块运行时不联网校验；发布前请以
 * 平台创作者后台最新要求为准。需要别的尺寸时调用方可以传自定义
 * PlatformProfile，不必改这里。
 *
 * 【裁剪 / 补边策略】
 *  - 源够大（短边 ≥ 目标短边）：cover 裁剪 —— 按目标比例从源里裁出最大
 *    可用区域，再缩放到目标宽高；焦点 focus{x,y} 0~1 控制取景位置
 *    （0=贴左/上，0.5=居中，1=贴右/下），对应 crop=x:y。
 *  - 源不足（短边 < 目标短边）：pad —— 整帧等比缩到目标内，再补黑边。
 *    这是「不足则 pad」：宁可保整帧加边，也不把一小块低清局部硬放大成
 *    满屏（糊得更厉害）。想要满屏可显式传 mode:'crop'。
 *  - pad 为什么用黑边而不是模糊底？模糊底要 split → 放大裁切 → gblur →
 *    overlay（依赖 gblur 编译项、多一层滤镜链、编码更慢）；黑边是
 *    pad=...:color=black 一步到位，在任何 ffmpeg 构建上都能跑。模糊底以后
 *    可以作为可选样式再加，默认必须稳。
 *
 * 【并发】多份输出互相独立，用 2 个 worker 并发（上限 3）：ffmpeg 编码本身
 * 吃多核，再堆并发只会互相抢 CPU、拉长总耗时。
 */

import { mkdirSync, rmSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ffmpeg, probeMedia } from './ffmpeg.js'

// ─── 平台规格 ───────────────────────────────────────────────────────────────

/**
 * 一个目标平台的保守规格档。
 * 数值为人工核对的通用安全档（1080p 短边为主，偶数尺寸），平台规格会变，
 * 需人工核对；不是运行时从平台拉取的权威值。
 */
export interface PlatformProfile {
  /** 稳定 id（也用于输出文件名 crop-<id>.mp4）。 */
  id: string
  /** 中文名（只用于展示 / 说明）。 */
  name: string
  /** 目标宽（偶数，像素）。 */
  width: number
  /** 目标高（偶数，像素）。 */
  height: number
  /** 画面比例标签，如 9:16。 */
  ratio: string
  /** 这个档位适配什么场景（含「保守档需人工核对」说明）。 */
  note: string
}

const PROFILE_CATALOG: readonly PlatformProfile[] = [
  { id: 'douyin', name: '抖音', width: 1080, height: 1920, ratio: '9:16', note: '竖屏全屏；保守档，发布规格以平台后台为准' },
  { id: 'kuaishou', name: '快手', width: 1080, height: 1920, ratio: '9:16', note: '竖屏全屏；保守档，发布规格以平台后台为准' },
  { id: 'wechat-channels', name: '视频号', width: 1080, height: 1920, ratio: '9:16', note: '竖屏全屏；保守档，发布规格以平台后台为准' },
  { id: 'xiaohongshu', name: '小红书', width: 1080, height: 1440, ratio: '3:4', note: '竖版 3:4 封面/视频档；保守档，需人工核对' },
  { id: 'bilibili', name: 'B站', width: 1920, height: 1080, ratio: '16:9', note: '横屏 1080p；保守档，需人工核对' },
  { id: 'youtube', name: 'YouTube', width: 1920, height: 1080, ratio: '16:9', note: '横屏 1080p；保守档，需人工核对' },
  { id: 'youtube-shorts', name: 'YouTube Shorts', width: 1080, height: 1920, ratio: '9:16', note: '竖屏 1080×1920；保守档，需人工核对' },
  { id: 'square', name: '方形（1:1）', width: 1080, height: 1080, ratio: '1:1', note: '信息流/朋友圈方形通用档；保守档，需人工核对' },
]

/** 平台规格目录（只读；要扩展请在调用侧构造自定义 profile 传入）。 */
export const PLATFORM_PROFILES: readonly PlatformProfile[] = PROFILE_CATALOG

/** 按 id 找 profile（找不到返回 undefined，调用方决定忽略还是报 warning）。 */
export function getPlatformProfile(id: string): PlatformProfile | undefined {
  const key = String(id ?? '').trim().toLowerCase()
  return PROFILE_CATALOG.find(p => p.id === key)
}

// ─── 纯计划函数 ─────────────────────────────────────────────────────────────

export interface CropSourceSize { width: number; height: number }
export interface CropFocus { x: number; y: number }

export interface CropPlanOptions {
  /** 取景焦点 0~1（0=贴左/上，0.5=居中，1=贴右/下）；也可直接用 x/y 字段传。 */
  focus?: CropFocus
  /** focus 的平铺写法（与 focus 等价，优先取 focus）。 */
  x?: number
  y?: number
  /** auto=默认按源短边是否足够决定 crop/pad；crop=强制裁剪放大；pad=强制补边。 */
  mode?: 'auto' | 'crop' | 'pad'
  /** pad 颜色（ffmpeg 颜色名，默认 black；只接受安全字符，非法值回落 black）。 */
  padColor?: string
}

/** 一个 profile 的裁剪/缩放/补边计划（可直接拼进 ffmpeg -vf）。 */
export interface CropPlan {
  id: string
  name: string
  targetWidth: number
  targetHeight: number
  /** crop=按比例裁剪后缩放满屏；pad=整帧等比缩放后补边。 */
  mode: 'crop' | 'pad'
  /** crop 模式下：源像素里的裁切框。 */
  crop?: { width: number; height: number; x: number; y: number }
  /** pad 模式下：缩放后的画面尺寸 + 居中偏移 + 颜色。 */
  pad?: { scaledWidth: number; scaledHeight: number; x: number; y: number; color: string }
  /** 可直接给 ffmpeg -vf 的完整滤镜串（含 setsar=1 保证 SAR 规整）。 */
  filter: string
  /** 人话说明：为什么这么裁 / 为什么走补边。 */
  explanation: string
}

function clamp01(n: unknown, def: number): number {
  const v = Number(n)
  if (!Number.isFinite(v)) return def
  return Math.min(1, Math.max(0, v))
}

/** 取 ≤ max 的最大偶数，并保证 ≥ 2；用于 yuv420p 的偶数宽高约束。 */
function clampEven(n: number, max: number): number {
  const maxEven = Math.max(2, Math.floor(max / 2) * 2)
  return Math.min(maxEven, Math.max(2, Math.round(n / 2) * 2))
}

/**
 * 纯函数：按源尺寸为每个目标 profile 生成裁剪/补边计划。
 *
 * 不碰磁盘、不调 ffmpeg，方便单测与预览。未知 profile id 直接跳过。
 * 源尺寸非法（非正数）时抛错 —— 这是调用方的编程错误，不应静默产出空计划。
 */
export function planCrops(
  src: CropSourceSize,
  profiles: ReadonlyArray<PlatformProfile | string> = PLATFORM_PROFILES,
  opts: CropPlanOptions = {},
): CropPlan[] {
  const sw = Math.round(Number(src?.width))
  const sh = Math.round(Number(src?.height))
  if (!Number.isFinite(sw) || !Number.isFinite(sh) || sw <= 0 || sh <= 0) {
    throw new Error(`源尺寸非法：${String(src?.width)}×${String(src?.height)}（宽高必须为正数）`)
  }
  const fx = clamp01(opts.focus?.x ?? opts.x, 0.5)
  const fy = clamp01(opts.focus?.y ?? opts.y, 0.5)
  const mode = opts.mode === 'crop' || opts.mode === 'pad' ? opts.mode : 'auto'
  const padColor = typeof opts.padColor === 'string' && /^[a-zA-Z0-9#]+$/.test(opts.padColor.trim())
    ? opts.padColor.trim()
    : 'black'

  const plans: CropPlan[] = []
  for (const raw of profiles) {
    const p = typeof raw === 'string' ? getPlatformProfile(raw) : raw
    if (!p || !(p.width > 0) || !(p.height > 0)) continue
    const targetW = clampEven(p.width, p.width)
    const targetH = clampEven(p.height, p.height)
    const srcRatio = sw / sh
    const targetRatio = targetW / targetH
    const sourceShort = Math.min(sw, sh)
    const targetShort = Math.min(targetW, targetH)
    // 「不足」的判定：源短边 < 目标短边，说明无论怎么取景都要把低清素材
    // 放大到目标尺寸以上。此时默认 pad 保整帧，而不是 crop 把一小块放大满屏。
    const usePad = mode === 'pad' || (mode === 'auto' && sourceShort < targetShort)

    if (usePad) {
      // 整帧等比缩到目标框内，再居中补边（黑边默认）。
      const scale = Math.min(targetW / sw, targetH / sh)
      const scaledW = clampEven(sw * scale, targetW)
      const scaledH = clampEven(sh * scale, targetH)
      const padX = Math.max(0, Math.floor((targetW - scaledW) / 2))
      const padY = Math.max(0, Math.floor((targetH - scaledH) / 2))
      const filter =
        `scale=${scaledW}:${scaledH}:flags=lanczos,` +
        `pad=${targetW}:${targetH}:${padX}:${padY}:color=${padColor},setsar=1`
      plans.push({
        id: p.id,
        name: p.name,
        targetWidth: targetW,
        targetHeight: targetH,
        mode: 'pad',
        pad: { scaledWidth: scaledW, scaledHeight: scaledH, x: padX, y: padY, color: padColor },
        filter,
        explanation:
          `源短边 ${sourceShort} < 目标短边 ${targetShort}：整帧等比缩到 ${scaledW}×${scaledH}，` +
          `再补 ${padColor} 边到 ${targetW}×${targetH}（保住整帧，不硬放大低清局部）。`,
      })
      continue
    }

    // cover 裁剪：按目标比例从源里取最大可用区域（偶数像素），焦点决定偏移。
    let cropW: number
    let cropH: number
    if (srcRatio > targetRatio) {
      // 源更宽：限高，裁左右
      cropH = clampEven(sh, sh)
      cropW = clampEven(sh * targetRatio, sw)
    } else {
      // 源更高/同比例：限宽，裁上下
      cropW = clampEven(sw, sw)
      cropH = clampEven(sw / targetRatio, sh)
    }
    const slackX = sw - cropW
    const slackY = sh - cropH
    // 焦点 0→贴左/上，0.5→居中，1→贴右/下；x/y 取偶数，避免 yuv420p 色度错位。
    const cropX = Math.min(slackX, Math.max(0, Math.floor((slackX * fx) / 2) * 2))
    const cropY = Math.min(slackY, Math.max(0, Math.floor((slackY * fy) / 2) * 2))
    const filter =
      `crop=${cropW}:${cropH}:${cropX}:${cropY},` +
      `scale=${targetW}:${targetH}:flags=lanczos,setsar=1`
    plans.push({
      id: p.id,
      name: p.name,
      targetWidth: targetW,
      targetHeight: targetH,
      mode: 'crop',
      crop: { width: cropW, height: cropH, x: cropX, y: cropY },
      filter,
      explanation:
        `按 ${p.ratio} 从源 ${sw}×${sh} 裁出 ${cropW}×${cropH}（焦点 ${fx.toFixed(2)},${fy.toFixed(2)}），` +
        `再缩放到 ${targetW}×${targetH}；满屏无黑边。`,
    })
  }
  return plans
}

// ─── 真实渲染 ───────────────────────────────────────────────────────────────

export interface CropOutput {
  id: string
  name: string
  /** 输出文件名（crop-<id>.mp4）；失败时为空串。 */
  file: string
  width: number
  height: number
  durationSec: number
  ok: boolean
  error?: string
  /** 实际走的策略（crop/pad），失败项也可能带上。 */
  mode?: 'crop' | 'pad'
}

export interface CropReport {
  /** 至少一项成功即 ok=true（逐项成败看 outputs / errors）。 */
  ok: boolean
  input: string
  outDir: string
  source: { width: number; height: number; durationSec: number; hasAudio: boolean }
  outputs: CropOutput[]
  /** 可继续执行但不致命的问题（未知 profile、音频改码、尺寸偏差等）。 */
  warnings: string[]
  /** 致命或逐项失败的汇总（人话，可直接展示）。 */
  errors: string[]
}

export interface RenderCropsOptions {
  /** 输出目录（由调用方给；不存在会自动创建）。 */
  outDir: string
  /** 目标 profile 列表（id 或自定义对象）；缺省全部目录。 */
  profiles?: ReadonlyArray<PlatformProfile | string>
  /** 取景焦点 0~1。 */
  focus?: CropFocus
  mode?: 'auto' | 'crop' | 'pad'
  padColor?: string
  /** 并发数，默认 2，夹在 1~3（再高只会互相抢 CPU）。 */
  concurrency?: number
  /** 单个 ffmpeg 调用超时，默认 600s。 */
  timeoutMs?: number
  /** 每完成一项回调一次（含失败项）。 */
  onProgress?: (done: number, total: number, id: string) => void
}

/**
 * 真实渲染：为每个目标 profile 输出 `<outDir>/crop-<id>.mp4`。
 *
 * 失败不整体抛：单项失败写进对应 output.error 与 report.errors，其余继续；
 * 输入探测失败才整体返回 ok:false。音频优先 `-c:a copy`，copy 失败（容器不
 * 兼容等情况）自动改 AAC 重试一次，并在 warnings 记下原因 —— 保留音频优先，
 * 但不能因为音轨让画面白裁。
 */
export async function renderCrops(input: string, opts: RenderCropsOptions): Promise<CropReport> {
  const outDir = String(opts?.outDir ?? '').trim()
  const report: CropReport = {
    ok: false,
    input: String(input ?? ''),
    outDir,
    source: { width: 0, height: 0, durationSec: 0, hasAudio: false },
    outputs: [],
    warnings: [],
    errors: [],
  }
  if (outDir === '') {
    report.errors.push('缺少输出目录（outDir）')
    return report
  }
  if (String(input ?? '').trim() === '' || !existsSync(input)) {
    report.errors.push(`输入文件不存在：${String(input ?? '') || '（空）'}`)
    return report
  }

  const probe = await probeMedia(input)
  if (!probe.ok || !(probe.width > 0) || !(probe.height > 0)) {
    report.errors.push(`无法读取源视频尺寸：${probe.error || 'ffprobe 探测失败'}`)
    return report
  }
  report.source = {
    width: probe.width,
    height: probe.height,
    durationSec: probe.duration,
    hasAudio: probe.hasAudio,
  }
  try { mkdirSync(outDir, { recursive: true }) } catch (e) {
    report.errors.push(`无法创建输出目录：${e instanceof Error ? e.message : String(e)}`)
    return report
  }

  // 解析请求的 profile：未知 id 记成逐项失败 + warning，其余照常跑。
  const requested = opts.profiles && opts.profiles.length > 0 ? opts.profiles : PLATFORM_PROFILES
  const resolved: PlatformProfile[] = []
  const unknown: string[] = []
  for (const raw of requested) {
    const p = typeof raw === 'string'
      ? getPlatformProfile(raw)
      : (raw && raw.id && raw.width > 0 && raw.height > 0 ? raw : undefined)
    if (!p) { unknown.push(typeof raw === 'string' ? raw : String((raw as PlatformProfile | undefined)?.id ?? raw)); continue }
    if (!resolved.some(x => x.id === p.id)) resolved.push(p)
  }
  const unknownOutputs: CropOutput[] = unknown.map(id => ({
    id, name: id, file: '', width: 0, height: 0, durationSec: 0, ok: false,
    error: `未知平台 profile：${id}（可用：${PLATFORM_PROFILES.map(p => p.id).join('、')}）`,
  }))
  if (unknown.length > 0) {
    report.warnings.push(`未知平台 profile 已忽略：${unknown.join('、')}`)
    report.errors.push(...unknownOutputs.map(o => o.error!))
  }

  let plans: CropPlan[] = []
  try {
    plans = planCrops({ width: probe.width, height: probe.height }, resolved, {
      focus: opts.focus,
      mode: opts.mode,
      padColor: opts.padColor,
    })
  } catch (e) {
    report.errors.push(`生成裁剪计划失败：${e instanceof Error ? e.message : String(e)}`)
    return report
  }
  if (plans.length === 0) {
    report.outputs = unknownOutputs
    if (unknownOutputs.length === 0) report.errors.push('没有可用的目标 profile')
    report.ok = false
    return report
  }

  const timeoutMs = Number.isFinite(opts.timeoutMs) && Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 600_000
  const concurrency = Math.min(3, Math.max(1, Math.floor(Number(opts.concurrency) || 2)))
  const outputs: CropOutput[] = new Array(plans.length)
  let cursor = 0
  let done = 0

  const renderOne = async (plan: CropPlan): Promise<CropOutput> => {
    const file = `crop-${plan.id}.mp4`
    const abs = join(outDir, file)
    const baseArgs = ['-i', input, '-vf', plan.filter, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p']
    const tail = ['-movflags', '+faststart', abs]
    const run = async (audioArgs: string[]) => ffmpeg([...baseArgs, ...audioArgs, ...tail], timeoutMs)

    let res = await run(probe.hasAudio ? ['-c:a', 'copy'] : [])
    if (!res.ok && probe.hasAudio) {
      // `-c:a copy` 可能因源音频编码不被 mp4 接受（如 pcm/vorbis）而失败：
      // 画面没问题就别丢，音频改 AAC 再跑一次，失败原因留 warning。
      report.warnings.push(`${plan.id}：音频直通失败，改为 AAC 128k 重试（${res.error || '未知原因'}）`)
      try { rmSync(abs, { force: true }) } catch { /* ignore */ }
      res = await run(['-c:a', 'aac', '-b:a', '128k'])
    }
    if (!res.ok) {
      try { rmSync(abs, { force: true }) } catch { /* ignore */ }
      return {
        id: plan.id, name: plan.name, file: '', width: 0, height: 0, durationSec: 0, ok: false,
        mode: plan.mode, error: res.error || 'ffmpeg 裁剪失败',
      }
    }
    if (!existsSync(abs) || statSync(abs).size === 0) {
      try { rmSync(abs, { force: true }) } catch { /* ignore */ }
      return {
        id: plan.id, name: plan.name, file: '', width: 0, height: 0, durationSec: 0, ok: false,
        mode: plan.mode, error: 'ffmpeg 正常退出但没有产出文件',
      }
    }
    const out = await probeMedia(abs)
    const w = out.ok ? out.width : plan.targetWidth
    const h = out.ok ? out.height : plan.targetHeight
    if (out.ok && (w !== plan.targetWidth || h !== plan.targetHeight)) {
      report.warnings.push(`${plan.id}：输出尺寸 ${w}×${h} 与目标 ${plan.targetWidth}×${plan.targetHeight} 不一致`)
      return {
        id: plan.id, name: plan.name, file, width: w, height: h,
        durationSec: out.duration || probe.duration, ok: false, mode: plan.mode,
        error: `输出尺寸 ${w}×${h} 与目标 ${plan.targetWidth}×${plan.targetHeight} 不符`,
      }
    }
    return {
      id: plan.id, name: plan.name, file, width: w, height: h,
      durationSec: out.ok ? out.duration : probe.duration, ok: true, mode: plan.mode,
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, plans.length) }, async () => {
    while (true) {
      const idx = cursor++
      if (idx >= plans.length) break
      const plan = plans[idx]!
      let out: CropOutput
      try {
        out = await renderOne(plan)
      } catch (e) {
        out = {
          id: plan.id, name: plan.name, file: '', width: 0, height: 0, durationSec: 0, ok: false,
          mode: plan.mode, error: e instanceof Error ? e.message : String(e),
        }
      }
      outputs[idx] = out
      done++
      try { opts.onProgress?.(done, plans.length, plan.id) } catch { /* 回调异常不影响产出 */ }
    }
  })
  await Promise.all(workers)

  const finalOutputs = outputs.filter(Boolean).concat(unknownOutputs)
  for (const o of finalOutputs) if (!o.ok && o.error) report.errors.push(`${o.id}：${o.error}`)
  report.outputs = finalOutputs
  report.ok = finalOutputs.some(o => o.ok)
  if (!report.ok && report.errors.length === 0) report.errors.push('所有目标 profile 都裁剪失败')
  return report
}
