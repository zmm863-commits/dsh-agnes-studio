/**
 * 质量引擎（1.3.0 周期）：把「批量生成 N 张图后挑哪张」与「美学 / 人物一致性」
 * 做成可注入、可测试的纯宿主模块。本文件**不**直接发网络请求、**不**引入新依赖：
 *
 *   ① 无参考质量分 —— `scoreImage()` 用本机 ffmpeg 实测画面指标（blurdetect /
 *      blockdetect / signalstats / entropy），合成 0–100 的「质量分」，用于自动
 *      挑图（`pickBest`）；`scoreImages` 做并发上限的批量评分。
 *   ② 美学分 + 人脸一致性 —— 本地 ONNX 被阻断，所以走**已有 vision API**：
 *      prompt 构造（`buildAestheticsMessages`）、解析（`parseAestheticsResponse`）、
 *      人脸聚合（`aggregateFaces`）都是纯函数；`scoreAesthetics()` 只接受注入的
 *      `callVision`，方便单测 mock、也避免在模块里绑定某个厂商。
 *
 * ── 实测依据（ffmpeg 5.1.9 / Debian，2026-12 在本机跑过）────────────────────
 * 字段名与值域不是猜的：`-vf "blurdetect,blockdetect,metadata=print:file=-"` 输出
 * `lavfi.blur`（模糊半径 px）与 `lavfi.block`（块效应强度）；`-vf "signalstats,
 * entropy,metadata=print:file=-"` 输出 `lavfi.signalstats.*` 与
 * `lavfi.entropy.normalized_entropy.normal.{Y,U,V}`（0–1）。
 *
 * **必须分两趟跑**：实测把 signalstats 接在 blurdetect 同一条滤镜链里，blurdetect
 * 的 `lavfi.blur` 会从 28.5 变成 19.8（像素格式协商改变导致），分数会莫名漂移。
 * 所以本模块固定两趟：第一趟只跑 blur/block，第二趟只跑 signalstats/entropy。
 *
 * 实测样本（640×480）：testsrc2 清晰图 blur=4.81 block=8.57；gblur sigma=8 糊图
 * blur=28.53 block=2.52；gblur sigma=2 轻糊 blur=13.40；纯黑/纯灰/纯色图
 * blur=-nan、block=-nan、亮度跨度=0、熵=0；彩条图 block=inf。
 * 因此 blur 的 NaN 表示「没有可检测的边缘」（纯色或极平缓渐变），不能当 0 处理。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ffmpeg } from './ffmpeg.js'

// ═══════════════════════════════════════════════════════════════════════════
// 一、无参考质量分（ffmpeg 实测指标 → 0–100）
// ═══════════════════════════════════════════════════════════════════════════

/** 质量等级：invalid 只给纯色/近乎均匀等无效画面，error 在 ok=false 里。 */
export type QualityGrade = 'excellent' | 'good' | 'fair' | 'poor' | 'invalid'

export interface ImageQualityMetrics {
  /** 模糊半径（像素，越小越清晰）；纯色/无边缘时 ffmpeg 给 NaN，统一为 null。 */
  blurMean: number | null
  /** 块效应强度（越小越干净）；ffmpeg 给 inf 时为 null（严重块状）。 */
  blockMean: number | null
  /** 亮度最小值/最大值/均值（8bit Y 平面，tv range 16–235）。 */
  yMin: number
  yMax: number
  yAvg: number
  /** 平均饱和度（SATAVG，0–255 附近）。 */
  satAvg: number
  /** 归一化熵（Y/U/V 平均，0–1）；0 = 完全均匀。 */
  entropy: number | null
}

/** 分项得分（0–100），方便前端解释「为什么这张低分」。 */
export interface ImageQualityParts {
  /** 锐度（权重最高：糊图对短剧/封面不可用）。 */
  sharpness: number
  /** 曝光/明暗层次：对比度跨度的贡献 60%，亮度是否居中 40%。 */
  exposure: number
  /** 色彩与纹理丰富度：平均饱和度 50%，归一化熵 50%。 */
  richness: number
  /** 洁净度（块效应越低越高）。 */
  artifacts: number
}

export interface ImageQuality {
  /** false = 文件/输入/ffmpeg 层面失败（error 给可读原因）；纯色图仍是 ok=true、valid=false。 */
  ok: boolean
  url: string
  /** 是否能作为候选图参与挑图（纯色/纯黑/纯白为 false）。 */
  valid: boolean
  /** 0–100 合成质量分；无效画面为 0。 */
  score: number
  grade: QualityGrade
  metrics: ImageQualityMetrics
  parts: ImageQualityParts
  /** 人可读的中文理由（为什么是这个分）。 */
  reasons: string[]
  /** 非致命问题（滤镜缺、指标 NaN、URL 被缩略等）。 */
  warnings: string[]
  error?: string
  durationMs?: number
}

// ── 权重与阈值：为什么这么定 ───────────────────────────────────────────────
// 总分 = 0.50*锐度 + 0.20*曝光 + 0.10*色彩纹理 + 0.20*洁净度。
//   · 锐度占一半：无参考挑图里「糊」是一票否决级的硬伤，且 blurdetect 是四个
//     指标里最直接、最不随内容变化的；其余三项都是加分/扣分项，不能把糊图抬起来。
//   · 曝光占 20%：过暗/过亮/死黑死白只靠亮度跨度与均值就能稳定识别，权重低于锐度
//     以免「暗调风格」被误杀，又高于纯装饰性的色彩项。
//   · 色彩纹理只占 10%：黑白/低饱和的艺术图不该被重罚；且熵在模糊后反而升高
//     （实测 blur 图熵 0.80 > 清晰图 0.41），给低权重避免和锐度打架。
//   · 洁净度占 20%：AI 图网格伪影/强压缩块会毁掉可用性，权重与曝光同级。
const W_SHARPNESS = 0.50
const W_EXPOSURE = 0.20
const W_RICHNESS = 0.10
const W_ARTIFACTS = 0.20

/** blur ≤ 4px 视为清晰（实测清晰 testsrc2=4.81 → 锐度 96）；≥ 24px 视为不可用（实测 gblur8=28.5）。 */
const BLUR_SHARP = 4
const BLUR_CLEAR = 24

/** 曝光：亮度跨度 ≥ 110 级算对比充分（实测清晰图 179、渐变 129）；均值 118 为 tv-range 中灰附近。 */
const EXPOSURE_SPAN_FULL = 110
const EXPOSURE_MID = 118

/** 色彩：SATAVG ≥ 90 算色彩充分（实测彩色 testsrc2=113、纯红=117、彩条=37、灰阶=0）。 */
const SAT_FULL = 90
/** 熵：归一化熵 ≥ 0.6 算纹理充分（实测清晰图 0.41、mandelbrot 0.76）。 */
const ENTROPY_FULL = 0.6

/** 块效应：≤ 2 干净（实测干净图 1.1–2.5）；≥ 14 视为重度伪影（实测规则彩条 inf、testsrc2 含周期图案 8.6）。 */
const BLOCK_CLEAN = 2
const BLOCK_DIRTY = 14

/** 纯色判定：亮度跨度 ≤ 4 级且归一化熵 < 0.02（实测所有纯色图跨度 0、熵 0）。 */
const FLAT_SPAN = 4
const FLAT_ENTROPY = 0.02

/** 模糊度不可测（NaN，无锐利边缘）且又不是纯色时的保守锐度分：不奖不重罚。 */
const SHARPNESS_UNKNOWN = 30
/** 块效应不可测且非 inf 时的中性偏保守分。 */
const ARTIFACTS_UNKNOWN = 60

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const clamp01 = (v: number): number => clamp(v, 0, 1)
const clamp100 = (v: number): number => clamp(v, 0, 100)
const round1 = (v: number): number => Math.round(v * 10) / 10

const emptyMetrics = (): ImageQualityMetrics => ({
  blurMean: null, blockMean: null, yMin: 0, yMax: 0, yAvg: 0, satAvg: 0, entropy: null,
})
const emptyParts = (): ImageQualityParts => ({ sharpness: 0, exposure: 0, richness: 0, artifacts: 0 })

/** 输入/文件/ffmpeg 层面的失败结果：绝不 throw，调用方直接读 error。 */
function errorQuality(url: string, error: string, durationMs: number): ImageQuality {
  return {
    ok: false, url, valid: false, score: 0, grade: 'invalid',
    metrics: emptyMetrics(), parts: emptyParts(), reasons: [], warnings: [],
    error, durationMs,
  }
}

/** 解析 `key=value` 形式的 metadata 输出（ffmpeg metadata=print 的正文）。 */
function parseMetadataLines(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const i = line.indexOf('=')
    if (i <= 0) continue
    const key = line.slice(0, i).trim()
    if (!key.startsWith('lavfi.')) continue
    map.set(key, line.slice(i + 1).trim())
  }
  return map
}

/** 读一个数值；ffmpeg 的 `-nan` / `nan` / `inf` / `-inf` 统一返回 null 并告知是否 inf。 */
function readNumber(map: Map<string, string>, key: string): { value: number | null; infinite: boolean } {
  const raw = map.get(key)
  if (raw === undefined || raw === '') return { value: null, infinite: false }
  const lower = raw.toLowerCase()
  if (lower.includes('inf')) return { value: null, infinite: true }
  if (lower.includes('nan')) return { value: null, infinite: false }
  const n = Number(raw)
  return { value: Number.isFinite(n) ? n : null, infinite: false }
}

/** 从 data URL 解出 mime 与字节；格式不对返回 null。 */
function decodeDataUrl(dataUrl: string): { mime: string; bytes: Buffer } | null {
  const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([\s\S]*)$/i.exec(String(dataUrl ?? '').trim())
  if (!m) return null
  try {
    const bytes = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64')
    if (bytes.length === 0) return null
    return { mime: m[1]!.toLowerCase(), bytes }
  } catch {
    return null
  }
}

const MIME_EXT: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp',
  'image/gif': '.gif', 'image/bmp': '.bmp', 'image/avif': '.avif', 'image/tiff': '.tiff',
}

/**
 * 对一张本地图片（或 data URL）跑 ffmpeg 指标并合成质量分。
 *
 * 输入：本地路径 / file:// URL / `data:image/...;base64,...`。
 * **不支持** http(s) 网络地址：直接返回可读错误，让调用方先下载 —— 这里不做出网
 * 请求是硬约束（无头评分不该依赖外网，也不该有 SSRF 面）。
 *
 * 绝不 throw：任何失败都返回 `{ok:false, error}`；纯色/纯黑/纯白返回 `ok:true,
 * valid:false, score:0` 并在 reasons 里说明。
 */
export async function scoreImage(urlOrPath: string): Promise<ImageQuality> {
  const started = Date.now()
  const url = typeof urlOrPath === 'string' ? urlOrPath.trim() : ''
  if (url === '') return errorQuality(String(urlOrPath ?? ''), '图片地址为空', Date.now() - started)
  if (/^https?:\/\//i.test(url)) {
    return errorQuality(url, '暂不支持直接给网络图片评分：请先下载到本地或改用 data URL', Date.now() - started)
  }

  if (/^data:/i.test(url)) {
    const decoded = decodeDataUrl(url)
    if (decoded === null) {
      return errorQuality(url, '无法解析 data URL（需要 data:image/...;base64,... 形式）', Date.now() - started)
    }
    const dir = mkdtempSync(join(tmpdir(), 'dsh-quality-'))
    const file = join(dir, `input${MIME_EXT[decoded.mime] ?? '.img'}`)
    try {
      writeFileSync(file, decoded.bytes)
      return await evaluateImageFile(file, url.slice(0, 128), started)
    } catch (e) {
      return errorQuality(url.slice(0, 128), `处理 data URL 失败：${e instanceof Error ? e.message : String(e)}`, Date.now() - started)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  let file = url
  if (/^file:\/\//i.test(url)) {
    try { file = fileURLToPath(url) } catch { return errorQuality(url, '无法解析 file:// 路径', Date.now() - started) }
  }
  try {
    if (!existsSync(file)) return errorQuality(url, `图片文件不存在：${file}`, Date.now() - started)
    if (!statSync(file).isFile()) return errorQuality(url, `不是普通文件：${file}`, Date.now() - started)
  } catch (e) {
    return errorQuality(url, `无法访问图片文件：${e instanceof Error ? e.message : String(e)}`, Date.now() - started)
  }
  return evaluateImageFile(file, url, started)
}

/** 对已落盘的图片文件跑两趟 ffmpeg 并评分（scoreImage 的内部实现）。 */
async function evaluateImageFile(file: string, url: string, started: number): Promise<ImageQuality> {
  // 第一趟：只跑 blurdetect + blockdetect。不接 signalstats（实测会改变 blur 值）。
  const pass1 = await ffmpeg([
    '-i', file,
    '-vf', 'blurdetect,blockdetect,metadata=print:file=-',
    '-frames:v', '1', '-f', 'null', '-',
  ], 30_000)
  // 第二趟：signalstats + entropy。
  const pass2 = await ffmpeg([
    '-i', file,
    '-vf', 'signalstats,entropy,metadata=print:file=-',
    '-frames:v', '1', '-f', 'null', '-',
  ], 30_000)

  const warnings: string[] = []
  const meta1 = parseMetadataLines(pass1.output)
  const meta2 = parseMetadataLines(pass2.output)

  const yMin = readNumber(meta2, 'lavfi.signalstats.YMIN').value
  const yMax = readNumber(meta2, 'lavfi.signalstats.YMAX').value
  const yAvg = readNumber(meta2, 'lavfi.signalstats.YAVG').value
  const satAvg = readNumber(meta2, 'lavfi.signalstats.SATAVG').value
  if (yMin === null || yMax === null || yAvg === null || satAvg === null) {
    const reason = pass2.error || pass1.error || 'ffmpeg 没有输出画面指标'
    return errorQuality(url, `无法读取图片画面指标：${reason}（文件可能不是可解码的图片）`, Date.now() - started)
  }

  // 第一趟失败但第二趟成功：多半是 blurdetect / blockdetect 滤镜缺失（老 ffmpeg）。
  // 不整体报错，降级为「锐度/块效应不可测」并在 warnings 里如实说明。
  const blurMetric = readNumber(meta1, 'lavfi.blur')
  const blockMetric = readNumber(meta1, 'lavfi.block')
  if (!pass1.ok) {
    warnings.push(`模糊/块效应指标不可用（${pass1.error || 'blurdetect/blockdetect 无输出'}），已降级评估`)
  } else if (blurMetric.value === null && !blurMetric.infinite) {
    warnings.push('未测得模糊半径（lavfi.blur 为 NaN：画面没有可检测的锐利边缘）')
  }

  // 归一化熵取 Y/U/V 三通道平均；老版本可能给 R/G/B，一并兼容。
  const entropyVals: number[] = []
  for (const [key, raw] of meta2) {
    if (!/^lavfi\.entropy\.normalized_entropy\.normal\.(Y|U|V|R|G|B)$/.test(key)) continue
    const n = Number(raw)
    if (Number.isFinite(n)) entropyVals.push(n)
  }
  const entropyAvg = entropyVals.length > 0 ? entropyVals.reduce((a, b) => a + b, 0) / entropyVals.length : null
  const entropy = entropyAvg === null ? null : Math.round(entropyAvg * 1000) / 1000

  const metrics: ImageQualityMetrics = {
    blurMean: blurMetric.value,
    blockMean: blockMetric.value,
    yMin: round1(yMin),
    yMax: round1(yMax),
    yAvg: round1(yAvg),
    satAvg: round1(satAvg),
    entropy,
  }

  const ySpread = Math.max(0, yMax - yMin)
  const total = W_SHARPNESS + W_EXPOSURE + W_RICHNESS + W_ARTIFACTS
  const now = (): number => Date.now() - started

  // ── 纯色 / 近乎均匀：无效画面 ────────────────────────────────────────────
  // 判据用「亮度跨度 + 熵」而不是「模糊度」：纯色图 blur 是 NaN，只靠 NaN 会把
  // 平滑渐变也误杀；渐变有 129 级亮度跨度所以不会命中。熵缺失（老 ffmpeg）时
  // 只看亮度跨度，宁可误杀极低对比图也不把纯黑当合格候选。
  const isFlat = ySpread <= FLAT_SPAN && (entropy === null ? true : entropy < FLAT_ENTROPY)
  if (isFlat) {
    return {
      ok: true, url, valid: false, score: 0, grade: 'invalid', metrics, parts: emptyParts(),
      reasons: [
        `纯色/近乎均匀画面（亮度跨度 ${round1(ySpread)} 级、归一化熵 ${entropy === null ? '不可测' : entropy.toFixed(3)}）：判定为无效画面，不参与挑图`,
      ],
      warnings, durationMs: now(),
    }
  }

  // ── 1) 锐度 ─────────────────────────────────────────────────────────────
  let sharpness: number
  if (metrics.blurMean === null) {
    sharpness = SHARPNESS_UNKNOWN
  } else {
    sharpness = clamp100(100 * (BLUR_CLEAR - metrics.blurMean) / (BLUR_CLEAR - BLUR_SHARP))
  }

  // ── 2) 曝光/明暗层次 ─────────────────────────────────────────────────────
  const contrast = clamp01(ySpread / EXPOSURE_SPAN_FULL)
  const midtone = clamp01(1 - Math.abs(yAvg - EXPOSURE_MID) / EXPOSURE_MID)
  const exposure = clamp100(100 * (0.6 * contrast + 0.4 * midtone))

  // ── 3) 色彩与纹理 ────────────────────────────────────────────────────────
  const satPart = clamp01(satAvg / SAT_FULL)
  // 熵缺失时取中性 0.5，避免把「测不到」当成「没有纹理」双重扣分。
  const entPart = entropy === null ? 0.5 : clamp01(entropy / ENTROPY_FULL)
  const richness = clamp100(100 * (0.5 * satPart + 0.5 * entPart))

  // ── 4) 洁净度（块效应）───────────────────────────────────────────────────
  let artifacts: number
  if (metrics.blockMean === null) {
    if (blockMetric.infinite) {
      artifacts = 0
      warnings.push('块效应指标为 inf：画面存在极强的规则块状结构')
    } else if (!pass1.ok) {
      artifacts = ARTIFACTS_UNKNOWN
    } else {
      artifacts = ARTIFACTS_UNKNOWN
      warnings.push('未测得块效应指标（lavfi.block 为 NaN），按保守中性分评估')
    }
  } else {
    artifacts = clamp100(100 * (BLOCK_DIRTY - metrics.blockMean) / (BLOCK_DIRTY - BLOCK_CLEAN))
  }

  const parts: ImageQualityParts = {
    sharpness: round1(sharpness),
    exposure: round1(exposure),
    richness: round1(richness),
    artifacts: round1(artifacts),
  }
  const score = round1((
    W_SHARPNESS * sharpness + W_EXPOSURE * exposure + W_RICHNESS * richness + W_ARTIFACTS * artifacts
  ) / total)
  const grade: QualityGrade = score >= 80 ? 'excellent' : score >= 65 ? 'good' : score >= 50 ? 'fair' : 'poor'

  // ── 人可读理由 ───────────────────────────────────────────────────────────
  const reasons: string[] = []
  if (metrics.blurMean === null) {
    reasons.push(`清晰度：缺少可测的锐利边缘（模糊半径不可测），按保守分 ${SHARPNESS_UNKNOWN} 计`)
  } else if (sharpness >= 85) {
    reasons.push(`清晰度：模糊半径 ${metrics.blurMean.toFixed(1)}px，画面清晰（锐度 ${parts.sharpness}）`)
  } else if (sharpness >= 55) {
    reasons.push(`清晰度：模糊半径 ${metrics.blurMean.toFixed(1)}px，轻微偏软（锐度 ${parts.sharpness}）`)
  } else {
    reasons.push(`清晰度：模糊半径 ${metrics.blurMean.toFixed(1)}px，明显模糊（锐度 ${parts.sharpness}）`)
  }
  const tone = yAvg < 70 ? '偏暗' : yAvg > 175 ? '偏亮' : '明暗适中'
  const contrastNote = ySpread < 40 ? '对比不足' : ySpread < 90 ? '对比一般' : '对比充分'
  reasons.push(`曝光：平均亮度 ${metrics.yAvg}/255（${tone}），亮度跨度 ${round1(ySpread)} 级（${contrastNote}，曝光分 ${parts.exposure}）`)
  reasons.push(`色彩纹理：平均饱和度 ${metrics.satAvg}/255，归一化熵 ${entropy === null ? '不可测' : entropy.toFixed(2)}（丰富度 ${parts.richness}）`)
  if (metrics.blockMean === null) {
    reasons.push(blockMetric.infinite
      ? `洁净度：块效应指标异常（inf），判定为严重块状伪影（洁净度 0）`
      : `洁净度：块效应不可测，按中性偏保守分 ${parts.artifacts} 计`)
  } else if (metrics.blockMean <= BLOCK_CLEAN) {
    reasons.push(`洁净度：块效应 ${metrics.blockMean.toFixed(1)}，压缩/网格伪影少（洁净度 ${parts.artifacts}）`)
  } else if (metrics.blockMean <= BLOCK_DIRTY) {
    reasons.push(`洁净度：块效应 ${metrics.blockMean.toFixed(1)}，有轻微块状感/强周期纹理（洁净度 ${parts.artifacts}）`)
  } else {
    reasons.push(`洁净度：块效应 ${metrics.blockMean.toFixed(1)} 偏高，可能有明显压缩块或网格伪影（洁净度 ${parts.artifacts}）`)
  }

  return {
    ok: true, url, valid: true, score, grade, metrics, parts, reasons, warnings, durationMs: now(),
  }
}

/** 可参与挑图的条目：至少要有 `url`，`quality` 来自 scoreImage().score。 */
export interface PickableItem {
  url: string
  quality?: number
  [key: string]: unknown
}

export interface PickedItem<T extends PickableItem = PickableItem> {
  item: T
  /** 原数组下标（并列时据此稳定排序，也方便调用方回写）。 */
  index: number
  quality: number
}

/**
 * 按质量分从高到低取前 N（纯函数）。
 *
 * 规则：
 *   · 只有 `quality` 是**有限数字**的条目才参与（undefined / null / NaN / 字符串
 *     一律视为「未评分」，不参与；null 不会被 Number(null)=0 混进来）。
 *   · 同分按原始下标升序 —— 显式写出 `a.index - b.index`，不依赖引擎 sort 稳定性。
 *   · topN ≤ 0 或列表为空返回 []；topN 超过有效条目数时返回全部有效条目。
 *   · 不修改入参数组与条目对象，返回 `{item, index, quality}` 新壳。
 */
export function pickBest<T extends PickableItem>(items: T[], topN = 1): Array<PickedItem<T>> {
  if (!Array.isArray(items) || items.length === 0) return []
  const n = Number.isFinite(topN) ? Math.max(0, Math.floor(topN)) : 0
  if (n === 0) return []
  const scored: Array<PickedItem<T>> = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const q = item !== null && typeof item === 'object' ? item.quality : undefined
    if (typeof q !== 'number' || !Number.isFinite(q)) continue
    scored.push({ item: item as T, index, quality: q })
  }
  scored.sort((a, b) => b.quality - a.quality || a.index - b.index)
  return scored.slice(0, n)
}

export interface ScoreImagesOptions {
  /** 同时评分的 ffmpeg 进程上限；默认 4（再高只是抢 CPU，单张 640px 约 0.1–0.3s）。 */
  concurrency?: number
}

/**
 * 批量评分，结果顺序与输入一一对应；并发有上限（默认 4），单个失败不影响其他
 * （失败项返回 ok=false 的 ImageQuality）。入参可为字符串或 `{url}` 对象。
 */
export async function scoreImages(
  list: Array<string | { url: string }>,
  opts: ScoreImagesOptions = {},
): Promise<ImageQuality[]> {
  const urls = (Array.isArray(list) ? list : []).map(it =>
    typeof it === 'string' ? it : String((it as { url?: unknown } | null)?.url ?? ''))
  const results: ImageQuality[] = new Array(urls.length)
  if (urls.length === 0) return results
  const requested = Number.isFinite(opts.concurrency) ? Math.floor(opts.concurrency as number) : 4
  const concurrency = clamp(requested > 0 ? requested : 4, 1, urls.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++
      if (i >= urls.length) return
      const started = Date.now()
      try {
        results[i] = await scoreImage(urls[i]!)
      } catch (e) {
        // scoreImage 设计上不 throw；这里兜底保证批量永不 reject。
        results[i] = errorQuality(urls[i]!, `评分器内部异常：${e instanceof Error ? e.message : String(e)}`, Date.now() - started)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return results
}

// ═══════════════════════════════════════════════════════════════════════════
// 二、美学分 + 人脸一致性（vision API，注入式）
// ═══════════════════════════════════════════════════════════════════════════

/** 与 src/video-analyzer.ts 的 VisionCaller 结构一致（此处独立声明，避免耦合）。 */
export interface VisionCaller {
  (messages: Array<{ role: 'system' | 'user'; content: unknown }>, opts?: { maxTokens?: number }): Promise<string>
}

export type SamePerson = 'yes' | 'no' | 'unknown'

/** 单张候选与参考人物的同一人判定（image 为 1 起的候选序号）。 */
export interface VisionFaceResult {
  image: number
  /** 0–100；模型没给或非数字时为 null。 */
  consistency: number | null
  same_person: SamePerson
}

/** 单张候选的逐项分（模型只在多图时返回 images 数组；单图时由顶层分数补齐）。 */
export interface VisionImageScore {
  image: number
  aesthetic: number
  composition: number | null
  lighting: number | null
  color: number | null
  notes: string
}

export interface AestheticsData {
  aesthetic: number
  composition: number | null
  lighting: number | null
  color: number | null
  notes: string
  faces: VisionFaceResult[]
  images: VisionImageScore[]
}

export type AestheticsParseResult =
  | { ok: true; data: AestheticsData; warnings: string[] }
  | { ok: false; error: string }

export interface FaceSummary {
  /** 聚合同一人判定：任一候选 'no' → 'no'；全部 'yes' → 'yes'；否则 'unknown'。 */
  samePerson: SamePerson
  /** 聚合一致性分：取最低分（最小可用值）；无有效分 → null。 */
  consistency: number | null
  /** 参与聚合的候选序号。 */
  images: number[]
}

export type VisionScoreResult =
  | {
      ok: true
      /** 聚合后的美学总分（逐张平均；模型没给逐张分时用顶层分）。 */
      aesthetic: number
      composition: number | null
      lighting: number | null
      color: number | null
      notes: string
      /** 每张候选的逐项分（长度 = 候选图数量，按 image 1..N 对齐）。 */
      items: VisionImageScore[]
      /** 有参考图时：逐张人脸一致性；无参考图时为空数组。 */
      faces: VisionFaceResult[]
      faceSummary: FaceSummary
      warnings: string[]
      /** 模型原始回复，便于排查。 */
      raw: string
    }
  | { ok: false; error: string; raw?: string }

/** 单张输入超过约 1MB 就缩略：base64 膨胀 33%，大图会让视觉请求的 token/带宽暴涨。 */
const VISION_THUMB_BYTES = 1024 * 1024
/** data URL 体积阈值略宽（1.5MB 原始字符 ≈ 1.1MB 二进制）。 */
const VISION_DATA_URL_THUMB_CHARS = 1536 * 1024
/** 缩略图长边；768px 足够看清构图、光影与肤色，同时把 token 压到可接受范围。 */
const VISION_THUMB_EDGE = 768
/** 缩略失败时还能原样发送的上限；超过就拒绝，不把巨型请求丢给网关。 */
const VISION_MAX_RAW_BYTES = 4 * 1024 * 1024

/** 按魔术字节嗅探图片类型（不信任扩展名，避免把 .png 存成 .jpg 之类的误判）。 */
function sniffMime(bytes: Buffer, filePath: string): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')) return 'image/gif'
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4D) return 'image/bmp'
  const ext = extname(filePath).toLowerCase()
  const byExt: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  }
  return byExt[ext] ?? 'image/jpeg'
}

/** 用 ffmpeg 生成 768px 长边 JPEG 缩略图并转 data URL；失败返回可读原因。 */
async function makeThumbDataUrl(
  srcFile: string,
  tmpDir: string,
  tag: string,
): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  const safeTag = tag.replace(/[^a-z0-9]/gi, '_')
  const out = join(tmpDir, `thumb-${safeTag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`)
  try {
    // 只缩不放：min(768, iw) 保证小图不被放大；-2 让高度保持偶数（JPEG 编码友好）。
    const r = await ffmpeg([
      '-i', srcFile,
      '-frames:v', '1',
      '-vf', `scale='min(${VISION_THUMB_EDGE},iw)':-2`,
      '-q:v', '5',
      out,
    ], 30_000)
    if (!r.ok) return { ok: false, error: r.error || 'ffmpeg 缩略失败' }
    const buf = readFileSync(out)
    if (buf.length === 0) return { ok: false, error: '缩略图输出为空' }
    return { ok: true, dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}` }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    rmSync(out, { force: true })
  }
}

interface ResolvedVisionImage {
  ok: boolean
  dataUrl?: string
  warnings: string[]
  error?: string
}

/**
 * 把候选图输入收敛成 data URL：
 *   · data URL：原样（超 ~1.5MB 字符先解码到临时文件走缩略；缩略失败且 ≤4MB 原样发）
 *   · 本地可读路径（含 file://）：≤1MB 直接 base64；>1MB 走 ffmpeg 缩略（968px 内 JPEG）
 *   · http(s)：拒绝（先下载到本地或传 data URL，模块自身不出网）
 */
async function resolveVisionImage(src: unknown, tmpDir: string, label: string): Promise<ResolvedVisionImage> {
  const warnings: string[] = []
  const raw = typeof src === 'string' ? src.trim() : ''
  if (raw === '') return { ok: false, warnings, error: `${label}：图片地址为空` }
  if (/^https?:\/\//i.test(raw)) {
    return { ok: false, warnings, error: `${label}：不接受网络 URL（${raw.slice(0, 80)}…），请先下载到本地或传 data URL` }
  }

  if (/^data:/i.test(raw)) {
    const decoded = decodeDataUrl(raw)
    if (decoded === null) return { ok: false, warnings, error: `${label}：不是有效的图片 data URL（需要 data:image/...;base64,...）` }
    if (raw.length <= VISION_DATA_URL_THUMB_CHARS) {
      return { ok: true, warnings, dataUrl: `data:${decoded.mime};base64,${decoded.bytes.toString('base64')}` }
    }
    const file = join(tmpDir, `${label.replace(/[^a-z0-9]/gi, '_')}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${MIME_EXT[decoded.mime] ?? '.img'}`)
    writeFileSync(file, decoded.bytes)
    try {
      const thumb = await makeThumbDataUrl(file, tmpDir, label)
      if (thumb.ok) return { ok: true, warnings, dataUrl: thumb.dataUrl }
      if (decoded.bytes.length <= VISION_MAX_RAW_BYTES) {
        warnings.push(`${label}：data URL 超过约 1.5MB，缩略失败（${thumb.error}），按原图发送`)
        return { ok: true, warnings, dataUrl: `data:${decoded.mime};base64,${decoded.bytes.toString('base64')}` }
      }
      return { ok: false, warnings, error: `${label}：图片超过 4MB 且缩略失败（${thumb.error}）` }
    } finally {
      rmSync(file, { force: true })
    }
  }

  let file = raw
  if (/^file:\/\//i.test(raw)) {
    try { file = fileURLToPath(raw) } catch { return { ok: false, warnings, error: `${label}：无法解析 file:// 路径` } }
  }
  const abs = resolve(file)
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      return { ok: false, warnings, error: `${label}：图片文件不存在或不可读（${abs}）` }
    }
  } catch (e) {
    return { ok: false, warnings, error: `${label}：无法访问图片文件（${e instanceof Error ? e.message : String(e)}）` }
  }
  let size = 0
  try { size = statSync(abs).size } catch { /* 上面 stat 已成功，这里只是防御 */ }
  if (size > VISION_THUMB_BYTES) {
    const thumb = await makeThumbDataUrl(abs, tmpDir, label)
    if (thumb.ok) {
      warnings.push(`${label}：原图 ${Math.round(size / 1024)}KB 超过 1MB，已缩略为 768px JPEG 再送审`)
      return { ok: true, warnings, dataUrl: thumb.dataUrl }
    }
    if (size <= VISION_MAX_RAW_BYTES) {
      warnings.push(`${label}：原图 ${Math.round(size / 1024)}KB 超过 1MB，缩略失败（${thumb.error}），按原图发送`)
      const bytes = readFileSync(abs)
      return { ok: true, warnings, dataUrl: `data:${sniffMime(bytes, abs)};base64,${bytes.toString('base64')}` }
    }
    return { ok: false, warnings, error: `${label}：图片 ${Math.round(size / 1024)}KB 超过 4MB 且缩略失败（${thumb.error}）` }
  }
  try {
    const bytes = readFileSync(abs)
    if (bytes.length === 0) return { ok: false, warnings, error: `${label}：图片文件为空（${abs}）` }
    return { ok: true, warnings, dataUrl: `data:${sniffMime(bytes, abs)};base64,${bytes.toString('base64')}` }
  } catch (e) {
    return { ok: false, warnings, error: `${label}：读取图片失败（${e instanceof Error ? e.message : String(e)}）` }
  }
}

/**
 * 构造发往视觉模型的 messages（纯函数，便于单测）。
 *
 * `imageUrls` 约定已是 data URL（由 scoreAesthetics 把本地路径转好）；本函数不做
 * IO，只拼 prompt。`opts.reference` 是参考人物图的 data URL（可选）；
 * `opts.dimensions` 是额外的评审侧重说明（如「古风人像，重肤质与发丝细节」）。
 *
 * 要求模型输出严格 JSON：
 *   {"aesthetic":0-100,"composition":0-100,"lighting":0-100,"color":0-100,
 *    "notes":"…","faces":[{"image":1,"consistency":0-100,"same_person":"yes|no|unknown"}]}
 * 多张候选时额外要求 `images` 数组逐张给分（顶层四项取各候选平均值）。
 */
export function buildAestheticsMessages(
  imageUrls: string[],
  opts: { reference?: string; dimensions?: string } = {},
): Array<{ role: 'system' | 'user'; content: unknown }> {
  const urls = (Array.isArray(imageUrls) ? imageUrls : []).filter(u => typeof u === 'string' && u.trim() !== '')
  const ref = typeof opts.reference === 'string' && opts.reference.trim() !== '' ? opts.reference.trim() : ''
  const dims = typeof opts.dimensions === 'string' ? opts.dimensions.trim() : ''
  const n = urls.length
  const multi = n > 1

  const system =
    '你是资深视觉美学评审，负责给 AI 生成的候选图片打分，并判断人物是否与参考人物是同一人。\n' +
    '只输出一个**严格 JSON 对象**：不要 markdown 代码块、不要解释文字、不要多余字段。\n' +
    '字段与取值范围：\n' +
    '{"aesthetic":0-100,"composition":0-100,"lighting":0-100,"color":0-100,"notes":"简短中文评语",' +
    '"faces":[{"image":1,"consistency":0-100,"same_person":"yes|no|unknown"}]' +
    (multi ? ',"images":[{"image":1,"aesthetic":0-100,"composition":0-100,"lighting":0-100,"color":0-100,"notes":"该张评语"}]' : '') +
    '}\n' +
    '评分口径：aesthetic 是整体美感；composition 构图/主体布局；lighting 光影与曝光；color 色彩与影调。分数为 0–100 的数字。\n' +
    '规则：\n' +
    '1) image 是候选图的 1 起始序号（第 1 张 = 1），不要用 0；\n' +
    '2) 只有在提供了「参考人物图」时才填写 faces：对每张候选图给一条一致性判定（consistency 0–100 越高越像，same_person 只能是 yes/no/unknown；看不清脸或无法判断时用 unknown）；没有参考图时 faces 必须是空数组 []；\n' +
    '3) ' + (multi
      ? '有多张候选图时必须输出 images 数组逐张给分（每张一条，image 序号与候选序号一致）；顶层 aesthetic/composition/lighting/color 取各候选的平均值；顶层 notes 概括整体。'
      : '只有一张候选图时可以不输出 images 数组（若输出也只需一条）。') + '\n' +
    '4) 只依据画面判断，不要编造画面里没有的信息。'

  const content: Array<Record<string, unknown>> = []
  content.push({
    type: 'text',
    text: `共 ${n} 张候选图${ref !== '' ? '，另有 1 张参考人物图' : '（未提供参考人物图，faces 返回 []）'}。` +
      (dims !== '' ? `评审侧重点：${dims}` : ''),
  })
  urls.forEach((url, i) => {
    content.push({ type: 'text', text: `候选图 ${i + 1}：` })
    content.push({ type: 'image_url', image_url: { url } })
  })
  if (ref !== '') {
    content.push({ type: 'text', text: '参考人物图（用于判断候选图 faces 的 same_person 与 consistency）：' })
    content.push({ type: 'image_url', image_url: { url: ref } })
  }
  content.push({
    type: 'text',
    text: '请只输出上述严格 JSON 对象（不要 markdown 代码块、不要额外解释）。',
  })

  return [
    { role: 'system', content: system },
    { role: 'user', content },
  ]
}

/** 从模型回复里抠出 JSON 对象：容忍 ```json 包裹、前后废话。失败返回 null。 */
function extractJsonObject(text: string): Record<string, unknown> | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const sources = fenced !== null ? [fenced[1]!, text] : [text]
  for (const src of sources) {
    for (let start = src.indexOf('{'); start >= 0; start = src.indexOf('{', start + 1)) {
      // 括号配对扫描（跳过字符串内的括号与转义），比从尾部暴力截断更稳。
      let depth = 0
      let inString = false
      let escaped = false
      for (let i = start; i < src.length; i++) {
        const ch = src[i]
        if (inString) {
          if (escaped) escaped = false
          else if (ch === '\\') escaped = true
          else if (ch === '"') inString = false
          continue
        }
        if (ch === '"') { inString = true; continue }
        if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) {
            try {
              const parsed: unknown = JSON.parse(src.slice(start, i + 1))
              if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>
              }
            } catch { /* 这段不是合法 JSON，继续找下一个 { */ }
            break
          }
        }
      }
    }
  }
  return null
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

/** 宽松数字读取：数字或纯数字字符串；其余返回 null。 */
function toNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** 0–100 截断 + 保留 1 位小数。 */
function clampScore(n: number): number {
  return Math.round(clamp(n, 0, 100) * 10) / 10
}

/**
 * 解析视觉模型回复（纯函数）。
 *
 * 容忍：```json 包裹、JSON 前后带解释文字、字段缺失（composition/lighting/color
 * 缺失为 null，notes 缺失为空串）、数字写成字符串、分数越界（截断到 0–100 并记
 * warning）、faces.same_person 非法值（按 unknown 并记 warning）。
 * 不可恢复的错误 → `{ok:false, error}`：空回复、抠不出 JSON、缺少有效 aesthetic。
 * 本函数不 throw。
 */
export function parseAestheticsResponse(text: string): AestheticsParseResult {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: '视觉模型返回为空' }
  const obj = extractJsonObject(text)
  if (obj === null) {
    return { ok: false, error: '无法从视觉模型回复中解析出 JSON（回复可能被截断、不是 JSON 或被多余内容干扰）' }
  }
  const warnings: string[] = []

  const aestheticRaw = toNumber(obj.aesthetic)
  if (aestheticRaw === null) {
    return { ok: false, error: '模型返回的 JSON 缺少有效的 aesthetic 分数（应为 0–100 的数字）' }
  }
  if (aestheticRaw < 0 || aestheticRaw > 100) warnings.push(`aesthetic=${aestheticRaw} 超出 0–100，已截断到边界`)
  const aesthetic = clampScore(aestheticRaw)

  const optionalScore = (key: 'composition' | 'lighting' | 'color'): number | null => {
    if (obj[key] === undefined || obj[key] === null) return null
    const n = toNumber(obj[key])
    if (n === null) {
      warnings.push(`字段 ${key} 不是有效数字，已忽略`)
      return null
    }
    if (n < 0 || n > 100) warnings.push(`${key}=${n} 超出 0–100，已截断到边界`)
    return clampScore(n)
  }
  const composition = optionalScore('composition')
  const lighting = optionalScore('lighting')
  const color = optionalScore('color')

  const notes = typeof obj.notes === 'string'
    ? obj.notes.trim()
    : obj.notes === undefined || obj.notes === null ? '' : String(obj.notes).trim()

  const faces: VisionFaceResult[] = []
  if (obj.faces !== undefined && obj.faces !== null) {
    if (!Array.isArray(obj.faces)) {
      warnings.push('faces 字段不是数组，已忽略')
    } else {
      obj.faces.forEach((entry, i) => {
        const f = asObject(entry)
        if (f === null) { warnings.push(`faces[${i}] 不是对象，已忽略`); return }
        const imageNo = toNumber(f.image)
        if (imageNo === null || imageNo < 1 || !Number.isInteger(imageNo)) {
          warnings.push(`faces[${i}] 缺少有效的 image 序号（应为 ≥1 的整数），已忽略`)
          return
        }
        let consistency: number | null = null
        if (f.consistency !== undefined && f.consistency !== null) {
          const c = toNumber(f.consistency)
          if (c === null) warnings.push(`faces[${i}].consistency 不是有效数字，按未给出处理`)
          else {
            if (c < 0 || c > 100) warnings.push(`faces[${i}].consistency=${c} 超出 0–100，已截断到边界`)
            consistency = clampScore(c)
          }
        }
        const spRaw = typeof f.same_person === 'string' ? f.same_person.trim().toLowerCase() : ''
        let same_person: SamePerson
        if (spRaw === 'yes' || spRaw === 'no' || spRaw === 'unknown') same_person = spRaw
        else {
          same_person = 'unknown'
          warnings.push(`faces[${i}].same_person 值「${String(f.same_person ?? '')}」无法识别，按 unknown 处理`)
        }
        faces.push({ image: imageNo, consistency, same_person })
      })
    }
  }

  // 多图时模型应给 images 数组；容错接受 images / items / candidates 三个别名，只取第一个数组。
  const images: VisionImageScore[] = []
  const rawImages = Array.isArray(obj.images) ? obj.images
    : Array.isArray(obj.items) ? obj.items
      : Array.isArray(obj.candidates) ? obj.candidates : undefined
  if (rawImages !== undefined) {
    const seen = new Set<number>()
    rawImages.forEach((entry, i) => {
      const it = asObject(entry)
      if (it === null) { warnings.push(`images[${i}] 不是对象，已忽略`); return }
      const imageNo = toNumber(it.image)
      if (imageNo === null || imageNo < 1 || !Number.isInteger(imageNo)) {
        warnings.push(`images[${i}] 缺少有效的 image 序号（应为 ≥1 的整数），已忽略`)
        return
      }
      if (seen.has(imageNo)) { warnings.push(`images 中候选图序号 ${imageNo} 重复，保留第一条`); return }
      const aRaw = toNumber(it.aesthetic)
      if (aRaw === null) { warnings.push(`images[${i}] 缺少有效的 aesthetic 分数，已忽略`); return }
      if (aRaw < 0 || aRaw > 100) warnings.push(`images[${i}].aesthetic=${aRaw} 超出 0–100，已截断到边界`)
      const opt = (key: 'composition' | 'lighting' | 'color'): number | null => {
        const n = toNumber(it[key])
        if (n === null) return null
        if (n < 0 || n > 100) warnings.push(`images[${i}].${key}=${n} 超出 0–100，已截断到边界`)
        return clampScore(n)
      }
      seen.add(imageNo)
      images.push({
        image: imageNo,
        aesthetic: clampScore(aRaw),
        composition: opt('composition'),
        lighting: opt('lighting'),
        color: opt('color'),
        notes: typeof it.notes === 'string' ? it.notes.trim() : '',
      })
    })
  } else if (obj.images !== undefined && obj.images !== null) {
    warnings.push('images 字段不是数组，已忽略')
  }

  return {
    ok: true,
    data: { aesthetic, composition, lighting, color, notes, faces, images },
    warnings,
  }
}

/**
 * 聚合多张候选的人脸一致性 —— **木桶原则**。
 *
 * 为什么取最低分而不是平均：人物一致性是「每张都要像同一个人」的硬约束，一张
 * 明显不像（consistency 30）不能靠另一张 98 分被平均成「64 还行」；挑图时只要
 * 有一张跑脸，这组候选就不该当作同一角色直接交付。
 * 判定规则：
 *   · 任一候选 same_person='no' → 聚合 'no'（一票否决）；
 *   · 全部候选都 'yes' → 聚合 'yes'；
 *   · 其余（含 unknown、空列表、部分缺失）→ 'unknown'（保守，不替模型下结论）。
 * 没有数值 consistency 的条目（null）不参与最低分计算；全部为 null → consistency=null。
 */
export function aggregateFaces(faces: VisionFaceResult[]): FaceSummary {
  const list = (Array.isArray(faces) ? faces : []).filter(f => f !== null && typeof f === 'object')
  const images = [...new Set(list.map(f => Number(f.image)).filter(n => Number.isFinite(n)))]
  const scores = list
    .map(f => f.consistency)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
  const consistency = scores.length > 0 ? round1(Math.min(...scores)) : null
  let samePerson: SamePerson = 'unknown'
  if (list.length > 0) {
    if (list.some(f => f.same_person === 'no')) samePerson = 'no'
    else if (list.every(f => f.same_person === 'yes')) samePerson = 'yes'
  }
  return { samePerson, consistency, images }
}

/**
 * 美学打分 + 人脸一致性（走注入的 vision API）。
 *
 * 输入 images：每项为 data URL 或可读的本地路径（绝对路径可直接传，相对路径按
 * 当前进程 cwd 解析）；> 1MB 的本地图自动用 ffmpeg 缩成 768px JPEG 再发。
 * opts.reference：参考人物图（同样接受 data URL / 本地路径）；给了才会解读
 * faces 并产出 faceSummary。
 *
 * 聚合口径（写进注释，调用方不必猜）：
 *   · 多张候选且模型给了逐张 `images` 分数 → aesthetic/composition/lighting/color
 *     取**各候选算术平均**（代表整批候选的平均水准）；notes 拼接各张非空评语。
 *   · 模型只给顶层分数（单图，或模型没输出 images）→ 顶层分作为每张的分数，聚合
 *     等于顶层分。
 *   · 人脸一致性 → 见 aggregateFaces（最低分 + 一票否决，木桶原则）。
 *
 * 绝不 throw：参数/文件/模型调用/解析任何一环失败都返回 `{ok:false, error}`。
 */
export async function scoreAesthetics(
  callVision: VisionCaller,
  images: string[],
  opts: { reference?: string; dimensions?: string } = {},
): Promise<VisionScoreResult> {
  try {
    if (typeof callVision !== 'function') return { ok: false, error: '缺少视觉模型调用函数（callVision）' }
    if (!Array.isArray(images) || images.length === 0) return { ok: false, error: '没有传入候选图片（images 为空）' }

    const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-quality-vision-'))
    try {
      const warnings: string[] = []
      const resolved: string[] = []
      for (let i = 0; i < images.length; i++) {
        const r = await resolveVisionImage(images[i], tmpDir, `候选图 ${i + 1}`)
        if (!r.ok || r.dataUrl === undefined) return { ok: false, error: r.error || `候选图 ${i + 1} 无法读取` }
        warnings.push(...r.warnings)
        resolved.push(r.dataUrl)
      }

      let referenceDataUrl: string | undefined
      const refInput = typeof opts.reference === 'string' ? opts.reference.trim() : ''
      if (refInput !== '') {
        const r = await resolveVisionImage(refInput, tmpDir, '参考人物图')
        if (!r.ok || r.dataUrl === undefined) return { ok: false, error: r.error || '参考人物图无法读取' }
        warnings.push(...r.warnings)
        referenceDataUrl = r.dataUrl
      }

      const messages = buildAestheticsMessages(resolved, {
        reference: referenceDataUrl,
        dimensions: opts.dimensions,
      })

      let raw: string
      try {
        const ret = await callVision(messages, { maxTokens: 900 })
        raw = typeof ret === 'string' ? ret : ret === undefined || ret === null ? '' : String(ret)
      } catch (e) {
        return { ok: false, error: `视觉模型调用失败：${e instanceof Error ? e.message : String(e)}` }
      }

      const parsed = parseAestheticsResponse(raw)
      if (!parsed.ok) return { ok: false, error: parsed.error, raw }
      warnings.push(...parsed.warnings)
      const data = parsed.data
      const n = resolved.length

      // 逐张分数：模型给了 images 就按 image 序号对齐；缺的候选（或单图未给）用顶层分补齐，
      // 保证 items 长度恒等于候选数、序号恒为 1..N。
      const items: VisionImageScore[] = Array.from({ length: n }, (_, i) => {
        const found = data.images.find(it => it.image === i + 1)
        return found ?? {
          image: i + 1,
          aesthetic: data.aesthetic,
          composition: data.composition,
          lighting: data.lighting,
          color: data.color,
          notes: data.notes,
        }
      })
      const perImage = data.images.length > 0
      const mean = (vals: Array<number | null>): number | null => {
        const nums = vals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        return nums.length > 0 ? round1(nums.reduce((a, b) => a + b, 0) / nums.length) : null
      }
      const aesthetic = perImage ? (mean(items.map(it => it.aesthetic)) ?? data.aesthetic) : data.aesthetic
      const composition = perImage ? mean(items.map(it => it.composition)) : data.composition
      const lighting = perImage ? mean(items.map(it => it.lighting)) : data.lighting
      const color = perImage ? mean(items.map(it => it.color)) : data.color
      let notes = data.notes
      if (perImage) {
        const unique = [...new Set(items.map(it => it.notes.trim()).filter(t => t !== ''))]
        notes = unique.join('；') || data.notes
      }

      const hasReference = referenceDataUrl !== undefined
      let faces: VisionFaceResult[] = []
      if (hasReference) {
        faces = data.faces.filter(f => {
          if (f.image > n) {
            warnings.push(`模型返回了不存在的候选图序号 ${f.image}（共 ${n} 张），已忽略该条人脸判定`)
            return false
          }
          return true
        })
        if (faces.length === 0) warnings.push('提供了参考人物图，但模型没有返回可用的人脸一致性判定（按 unknown 处理）')
      } else if (data.faces.length > 0) {
        warnings.push('未提供参考人物图，模型返回的 faces 判定已忽略（人脸一致性需要 reference）')
      }
      const faceSummary = aggregateFaces(faces)

      return {
        ok: true, aesthetic, composition, lighting, color, notes,
        items, faces, faceSummary, warnings, raw,
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  } catch (e) {
    return { ok: false, error: `美学评分内部错误：${e instanceof Error ? e.message : String(e)}` }
  }
}
