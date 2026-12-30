/**
 * 1.6.0 · 素材库多选图片 → 循环 GIF 动图（纯本地 ffmpeg，不调厂商、不产生费用）。
 *
 * 为什么放在宿主：浏览器里没有可信的 GIF 编码链路，而宿主已经依赖 ffmpeg
 * （短剧合成/口播/字幕都在用）。两遍调色板（palettegen + paletteuse）避免
 * 逐帧自适配带来的颜色闪烁；每帧等比缩放并居中补边到 480×480 方形画布，
 * 不同尺寸的图混在一起也不会跳。
 *
 * 约束：
 *  - 输入是相对 dataRoot 的 rel（与素材库索引同口径），逐个过 containedPath，
 *    拒绝 `..` / 绝对路径 / 非图片 / 超出数量上限；
 *  - 输出落到 `dataRoot()/agent/images/gif-*.gif`，素材库的产物索引本来就扫
 *    这个目录，刷新后直接可见；
 *  - 不接受 GIF 作为输入帧（多帧 GIF 会被当成单帧处理，结果不可预期）。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { dataRoot, ffmpeg } from './ffmpeg.js'
import { containedPath } from './http-guard.js'

export interface GifBuildOptions {
  /** 每秒帧数（默认 2，范围 0.5–12）。 */
  fps?: number
  /** 画布最长边（默认 480，范围 120–1024）。 */
  maxSide?: number
}

export interface GifBuildResult {
  rel: string
  url: string
  name: string
  frames: number
  bytes: number
  fps: number
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi'])
const MAX_FRAMES = 24

export async function buildGifFromRels(rawRels: string[], opts: GifBuildOptions = {}): Promise<GifBuildResult> {
  const rels = Array.isArray(rawRels) ? rawRels.filter((r): r is string => typeof r === 'string' && r.trim() !== '') : []
  if (rels.length < 2) throw new Error('至少需要选择 2 张图片')
  if (rels.length > MAX_FRAMES) throw new Error(`一次最多用 ${MAX_FRAMES} 张图片合成 GIF`)
  const root = dataRoot()
  const files: string[] = []
  const seen = new Set<string>()
  for (const raw of rels) {
    const rel = raw.trim()
    if (seen.has(rel)) continue
    seen.add(rel)
    const abs = containedPath(root, rel)
    if (abs === null) throw new Error('文件路径不合法：' + rel)
    if (!existsSync(abs)) throw new Error('文件不存在：' + rel)
    if (!IMAGE_EXT.has(extname(abs).toLowerCase())) throw new Error('只能选图片合成 GIF（不含 GIF 本身）：' + rel)
    files.push(abs)
  }
  if (files.length < 2) throw new Error('至少需要选择 2 张不同的图片')

  const fpsRaw = Number(opts.fps)
  const fps = Number.isFinite(fpsRaw) && fpsRaw > 0 ? Math.min(12, Math.max(0.5, fpsRaw)) : 2
  const sideRaw = Number(opts.maxSide)
  const side = Number.isFinite(sideRaw) && sideRaw > 0 ? Math.min(1024, Math.max(120, Math.round(sideRaw))) : 480

  const outDir = join(root, 'agent', 'images')
  mkdirSync(outDir, { recursive: true })
  const name = `gif-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.gif`
  const out = join(outDir, name)

  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  // 每张图按 `-loop 1 -t 1/fps` 当一段短片段输入：ffmpeg 5.1 的 gif muxer 对
  // 纯单帧 PNG 直接 concat 会报 "Error writing trailer: Invalid argument"（实测），
  // 先循环出足够时长再由 fps 滤镜抽帧，输出 2 帧 / 2fps 的循环 GIF 稳定。
  const perFrame = (1 / fps).toFixed(4)
  for (const f of files) args.push('-loop', '1', '-t', perFrame, '-i', f)
  const chains: string[] = []
  for (let i = 0; i < files.length; i++) {
    chains.push(`[${i}:v]scale=${side}:${side}:force_original_aspect_ratio=decrease,pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=rgb24[v${i}]`)
  }
  const concatInputs = files.map((_, i) => `[v${i}]`).join('')
  chains.push(`${concatInputs}concat=n=${files.length}:v=1:a=0,fps=${fps},split[a][b]`)
  chains.push('[a]palettegen=stats_mode=diff[p]')
  chains.push('[b][p]paletteuse=dither=bayer:bayer_scale=5')
  args.push('-filter_complex', chains.join(';'), '-loop', '0', out)

  const result = await ffmpeg(args, 120_000)
  if (!result.ok || !existsSync(out)) {
    throw new Error('GIF 合成失败：' + ((result.error || result.stderr || 'ffmpeg 未输出文件').slice(0, 300)))
  }
  const bytes = statSync(out).size
  return {
    rel: `agent/images/${name}`,
    url: `/agnes-studio/api/media/agent/images/${name}`,
    name,
    frames: files.length,
    bytes,
    fps,
  }
}

export interface GifVideoOptions extends GifBuildOptions {
  /** 起始秒（默认 0，0–86400）。 */
  startSec?: number
  /** 截取时长（默认 5，0.2–30）。 */
  durationSec?: number
}

/**
 * 1.7.0：视频截取一段 → 循环 GIF（本地 ffmpeg，两遍调色板）。
 *
 * `-ss` 放在 `-i` 前做快速定位再解码，配合 `-t` 限制时长，避免把整段长视频
 * 全解一遍；`fps` 先降帧再出调色板，GIF 才不会动辄几十 MB。
 */
export async function buildGifFromVideo(rawRel: string, opts: GifVideoOptions = {}): Promise<GifBuildResult & { startSec: number; durationSec: number }> {
  const rel = typeof rawRel === 'string' ? rawRel.trim() : ''
  if (rel === '') throw new Error('缺少视频文件')
  const root = dataRoot()
  const abs = containedPath(root, rel)
  if (abs === null) throw new Error('文件路径不合法：' + rel)
  if (!existsSync(abs)) throw new Error('文件不存在：' + rel)
  if (!VIDEO_EXT.has(extname(abs).toLowerCase())) throw new Error('只能选视频文件截 GIF：' + rel)

  const fpsRaw = Number(opts.fps)
  const fps = Number.isFinite(fpsRaw) && fpsRaw > 0 ? Math.min(24, Math.max(1, Math.round(fpsRaw))) : 8
  const sideRaw = Number(opts.maxSide)
  const side = Number.isFinite(sideRaw) && sideRaw > 0 ? Math.min(1024, Math.max(120, Math.round(sideRaw))) : 480
  const startRaw = Number(opts.startSec)
  const start = Number.isFinite(startRaw) && startRaw > 0 ? Math.min(86400, startRaw) : 0
  const durRaw = Number(opts.durationSec)
  const duration = Number.isFinite(durRaw) && durRaw > 0 ? Math.min(30, Math.max(0.2, durRaw)) : 5

  const outDir = join(root, 'agent', 'images')
  mkdirSync(outDir, { recursive: true })
  const name = `gif-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.gif`
  const out = join(outDir, name)

  const filter = [
    `fps=${fps}`,
    `scale=${side}:${side}:force_original_aspect_ratio=decrease`,
    `pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
    'format=rgb24',
    'split[a][b]',
  ].join(',') + ';[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5'
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-ss', String(start), '-t', String(duration), '-i', abs,
    '-filter_complex', filter, '-loop', '0', out,
  ]
  const result = await ffmpeg(args, 120_000)
  if (!result.ok || !existsSync(out)) {
    throw new Error('GIF 合成失败：' + ((result.error || result.stderr || 'ffmpeg 未输出文件').slice(0, 300)))
  }
  const bytes = statSync(out).size
  return {
    rel: `agent/images/${name}`,
    url: `/agnes-studio/api/media/agent/images/${name}`,
    name,
    frames: Math.max(1, Math.round(duration * fps)),
    bytes,
    fps,
    startSec: start,
    durationSec: duration,
  }
}
