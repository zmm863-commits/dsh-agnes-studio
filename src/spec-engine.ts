/**
 * 成片出厂预检 2.0（规格 / 色彩 / 响度 / 画质缺陷）与一键归一化（Host 端）。
 *
 * 【为什么单独成模块】drama-engine.ts 已经三千行，而这里只依赖 ffmpeg 能力层，
 * 不认识任务、不认识 UI —— 单独放一个文件，两边都薄。
 *
 * 【三条硬规则（对应 1.2.0 B 组 T2）】
 *  1. 每一项检查都是 `{ name, value, expected, ok }`；**跑不了的项带 skipped
 *     原因**（缺滤镜 / 无音轨 / 整段静音），绝不静默当成「通过」。
 *  2. 缺滤镜只跳过那一项：归一化链自己也要能降级（colorspace 缺失就退到
 *     「只写输出色彩标记」），绝不因为一个编译期选项让整条归一化失败。
 *  3. 黑场 / 冻结 / 响度都要**真的解码整条片**，所以只在人点「出厂预检」时跑，
 *     不塞进每次审核都会重跑的 preflight —— 否则每点一次审核就多解码一遍。
 *
 * 本机 ffmpeg 5.1.9 实测可用的滤镜：colorspace / tonemap / zscale / loudnorm /
 * ebur128 / blackdetect / freezedetect / drawtext —— 但**仍然每次运行时探测**
 * （hasFilter 缓存结果），因为用户机器的发行版不一定带同样的编译选项。
 */

import { ffmpeg, hasFilter, probeMedia, type FfmpegResult } from './ffmpeg.js'

// ─── 检查项与目标规格 ────────────────────────────────────────────────────────

/**
 * 一项规格检查。
 *
 * `ok` 语义：**没有发现问题**才算 true。`skipped` 存在时该项没跑成（缺滤镜 /
 * 无音轨），此时 `ok` 恒为 false —— 前端按 `skipped` 优先渲染成灰色「已跳过」，
 * 只在没有 skipped 时按 ok 画绿 / 红；统计「不达标」时必须先剔除 skipped，
 * 否则会把「环境缺滤镜」误报成「成片不达标」。
 */
export interface SpecItem {
  name: string
  value: string
  expected: string
  ok: boolean
  /** 没跑成的原因（存在即「已跳过」，不是不达标）。 */
  skipped?: string
}

/** 出厂规格目标。默认值 = 任务书里的「1080p / 30fps / bt709 limited / AAC 128k」。 */
export interface SpecProfile {
  /** 目标**短边**像素：1080 → 16:9 出 1920x1080，9:16 出 1080x1920。 */
  shortSide: number
  fps: number
  /** 色彩矩阵（ffprobe 的 color_space 名），默认 bt709。 */
  matrix: string
  primaries: string
  transfer: string
  /** 色彩范围：`tv` = limited，`jpeg` = full。 */
  range: string
  /** 视码率合格区间（kbps，**按 1080p 等效**，检测时按实际分辨率折算）。 */
  minVideoKbps: number
  maxVideoKbps: number
  audioCodec: string
  audioKbps: number
  /** 目标响度（LUFS）与容差（LU）：短视频平台通用 -14 ±1。 */
  targetLufs: number
  lufsTolerance: number
  /** 真峰值上限（dBTP）。 */
  maxTp: number
  /** 黑场/冻结的最短秒数：短于它的不计（转场黑闪不算黑场缺陷）。 */
  blackMinSec: number
  freezeMinSec: number
}

export const DEFAULT_SPEC_PROFILE: SpecProfile = {
  shortSide: 1080,
  fps: 30,
  matrix: 'bt709',
  primaries: 'bt709',
  transfer: 'bt709',
  range: 'tv',
  // 400 = 1080p 等效下限：CRF18 编码的真实画面几乎不会低于它，而「导出时被
  // 指定成 1080p@300k」这种真·糊片一定低于它。检测时按分辨率折算（见下），
  // 否则 320x240 的小样片会被 1080p 的门槛误判成不合格。
  minVideoKbps: 400,
  maxVideoKbps: 20000,
  audioCodec: 'aac',
  audioKbps: 128,
  targetLufs: -14,
  lufsTolerance: 1,
  maxTp: -1,
  blackMinSec: 0.5,
  freezeMinSec: 1,
}

/** 可接受的色彩枚举（传给 ffmpeg 前必须过白名单，否则 filter 直接报错）。 */
const MATRIX_SET = new Set(['bt709', 'smpte170m', 'bt470bg', 'bt2020nc', 'bt2020ncl', 'ycgco', 'gbr'])
const PRIMARIES_SET = new Set(['bt709', 'smpte170m', 'bt470bg', 'bt2020', 'smpte431', 'smpte432', 'film'])
const TRANSFER_SET = new Set(['bt709', 'smpte170m', 'smpte240m', 'bt2020-10', 'bt2020-12', 'iec61966-2-1'])
const RANGE_SET = new Set(['tv', 'jpeg'])
const AUDIO_CODEC_SET = new Set(['aac', 'mp3', 'opus'])

/**
 * 把宽松的请求体收成合法 profile。
 *
 * 面板与接口都可能传来脏值（`fps: 'abc'`、`shortSide: -1`、未知色彩名），
 * 一律按「不认识 = 默认值」处理 —— 归一化是可选动作，脏值不该让它报错。
 */
export function normalizeSpecProfile(raw: unknown): SpecProfile {
  const r = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (v: unknown, def: number, min: number, max: number): number => {
    const n = Number(v)
    return Number.isFinite(n) && n >= min && n <= max ? n : def
  }
  const pick = (v: unknown, set: Set<string>, def: string): string =>
    typeof v === 'string' && set.has(v.toLowerCase()) ? v.toLowerCase() : def
  return {
    shortSide: Math.round(num(r.shortSide, DEFAULT_SPEC_PROFILE.shortSide, 16, 7680)),
    fps: Math.round(num(r.fps, DEFAULT_SPEC_PROFILE.fps, 1, 240)),
    matrix: pick(r.matrix, MATRIX_SET, DEFAULT_SPEC_PROFILE.matrix),
    primaries: pick(r.primaries, PRIMARIES_SET, DEFAULT_SPEC_PROFILE.primaries),
    transfer: pick(r.transfer, TRANSFER_SET, DEFAULT_SPEC_PROFILE.transfer),
    range: pick(r.range, RANGE_SET, DEFAULT_SPEC_PROFILE.range),
    minVideoKbps: Math.round(num(r.minVideoKbps, DEFAULT_SPEC_PROFILE.minVideoKbps, 1, 200000)),
    maxVideoKbps: Math.round(num(r.maxVideoKbps, DEFAULT_SPEC_PROFILE.maxVideoKbps, 1, 200000)),
    audioCodec: pick(r.audioCodec, AUDIO_CODEC_SET, DEFAULT_SPEC_PROFILE.audioCodec),
    audioKbps: Math.round(num(r.audioKbps, DEFAULT_SPEC_PROFILE.audioKbps, 16, 1536)),
    targetLufs: num(r.targetLufs, DEFAULT_SPEC_PROFILE.targetLufs, -40, -5),
    lufsTolerance: num(r.lufsTolerance, DEFAULT_SPEC_PROFILE.lufsTolerance, 0.1, 6),
    maxTp: num(r.maxTp, DEFAULT_SPEC_PROFILE.maxTp, -30, 0),
    blackMinSec: num(r.blackMinSec, DEFAULT_SPEC_PROFILE.blackMinSec, 0.1, 10),
    freezeMinSec: num(r.freezeMinSec, DEFAULT_SPEC_PROFILE.freezeMinSec, 0.3, 30),
  }
}

/**
 * 目标分辨率：**短边**对齐 `profile.shortSide`，长边按源画幅比例推，最后取偶。
 *
 * 16:9 → 1920x1080；9:16 → 1080x1920。短剧是竖屏，写死 1920x1080 会把 9:16
 * 的成片压成横的 —— 所以这里按短边算而不是按 height 算。
 *
 * 【检查与归一化必须共用这一个函数】两边各算各的，就会出现「归一化完再检查
 * 还是不达标」这种最劝退的自相矛盾。
 */
export function targetSize(width: number, height: number, profile: SpecProfile): [number, number] {
  const short = Math.min(width, height) || 1
  const scale = profile.shortSide / short
  const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
  return [even(width * scale), even(height * scale)]
}

// ─── 出厂预检 ────────────────────────────────────────────────────────────────

export interface SpecCheckResult {
  ok: boolean
  /** 探测失败（ffprobe 不可用 / 文件不可读 / 没有视频流）时的可读原因。 */
  error?: string
  specReport: SpecItem[]
  /** 整趟解码检测失败时的说明；单项会各自带 skipped。 */
  analysisError?: string
  durationMs: number
}

/** 黑场 / 冻结区间（秒）。 */
interface Segment { start: number; end: number }

/** loudnorm `print_format=json` 的实测值（字符串里的 "-inf" 归一成 null）。 */
interface LoudValues { inputI: number | null; inputTp: number | null }

/** 解析黑场区间：`black_start:0 black_end:2 black_duration:2`。 */
function parseBlackSegments(stderr: string): Segment[] {
  const out: Segment[] = []
  for (const m of stderr.matchAll(/black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)/g)) {
    const start = Number(m[1]); const end = Number(m[2])
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) out.push({ start, end })
  }
  return out
}

/**
 * 解析冻结区间。
 *
 * ffmpeg 5.1 只打 `lavfi.freezedetect.freeze_start: 0`（冻结到片尾都没结束时
 * 没有 end），新版会补 `freeze_end` / `freeze_duration` —— 三种写法都要认。
 * 开着口的最后一条按「一直冻到片尾」补 end，但**短于阈值的不计**（片尾正好
 * 停在一张静止画面上，不该算成冻结缺陷）。
 */
function parseFreezeSegments(stderr: string, totalDuration: number, minSec: number): Segment[] {
  const starts = [...stderr.matchAll(/freeze_start:\s*(-?[\d.]+)/g)].map(m => Number(m[1]))
  const ends = [...stderr.matchAll(/freeze_end:\s*(-?[\d.]+)/g)].map(m => Number(m[1]))
  const out: Segment[] = []
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!
    let end = Number.isFinite(ends[i]) ? ends[i]! : NaN
    if (!Number.isFinite(end) && i === starts.length - 1) end = totalDuration
    if (!Number.isFinite(end) || end <= start) continue
    if (i === starts.length - 1 && end === totalDuration && end - start < minSec) continue
    out.push({ start, end })
  }
  return out
}

/** 解析 loudnorm 的 JSON 块；"-inf"（整段静音）与解析失败都返回 null。 */
function parseLoudnorm(stderr: string): LoudValues | null {
  const m = /\{\s*"input_i"[\s\S]*?\}/.exec(stderr)
  if (!m) return null
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>
    const num = (v: unknown): number | null => {
      const n = Number(v)
      // "-inf" → Number 是 NaN；静音时响度没有意义，当「测不出」处理
      return Number.isFinite(n) ? n : null
    }
    return { inputI: num(j.input_i), inputTp: num(j.input_tp) }
  } catch {
    return null
  }
}

/** 区间列表 → 人话（最多列 3 段，其余用「等 N 段」）。 */
function describeSegments(segs: Segment[], unit = 's'): string {
  if (segs.length === 0) return '未检出'
  const head = segs.slice(0, 3)
    .map(s => `${s.start.toFixed(2)}–${s.end.toFixed(2)}${unit}`)
    .join('、')
  return segs.length > 3 ? `${head} 等 ${segs.length} 段` : head
}

/**
 * 对一个成片跑完整套规格检查。
 *
 * 结构上分两步：
 *   ① ffprobe 读静态规格（分辨率 / 帧率 / 色彩 / 码率 / 音轨）—— 便宜；
 *   ② 一趟 ffmpeg 解码同时跑 blackdetect + freezedetect + loudnorm —— 贵但只解一次。
 *
 * ② 里任何一环失败，只把受影响的项标 skipped 并写明原因，**不推翻 ①**。
 */
export async function runSpecCheck(file: string, profile: SpecProfile): Promise<SpecCheckResult> {
  const started = Date.now()
  const probe = await probeMedia(file)
  if (!probe.ok) {
    return {
      ok: false,
      error: `无法探测成片：${probe.error ?? 'ffprobe 不可用或文件不可读'}`,
      specReport: [],
      durationMs: Date.now() - started,
    }
  }
  if (probe.width <= 0 || probe.height <= 0) {
    return { ok: false, error: '文件里没有视频流，无法按视频规格检查', specReport: [], durationMs: Date.now() - started }
  }

  const report: SpecItem[] = []
  const push = (name: string, value: string, expected: string, ok: boolean, skipped?: string): void => {
    report.push(skipped === undefined ? { name, value, expected, ok } : { name, value, expected, ok, skipped })
  }

  // ① 静态规格 ────────────────────────────────────────────────────────────
  const [expW, expH] = targetSize(probe.width, probe.height, profile)
  push('分辨率', `${probe.width}x${probe.height}`, `${expW}x${expH}（短边 ${profile.shortSide}）`,
    probe.width === expW && probe.height === expH)

  const fps = probe.avgFps > 0 ? probe.avgFps : probe.fps
  push('帧率', `${fps} fps`, `${profile.fps} fps`, Math.abs(fps - profile.fps) <= 0.5)

  push('像素格式', probe.pixFmt || '未知', 'yuv420p', probe.pixFmt === 'yuv420p')

  push('色彩空间', probe.colorSpace || '未标注', profile.matrix, probe.colorSpace === profile.matrix)
  push('色彩基线', probe.colorPrimaries || '未标注', profile.primaries, probe.colorPrimaries === profile.primaries)
  push('色彩传递', probe.colorTransfer || '未标注', profile.transfer, probe.colorTransfer === profile.transfer)
  const rangeLabel = (r: string): string => (r === 'tv' ? 'tv（limited）' : r === 'jpeg' ? 'jpeg（full）' : r || '未标注')
  push('色彩范围', rangeLabel(probe.colorRange), rangeLabel(profile.range), probe.colorRange === profile.range)

  // 码率门槛按分辨率折算（1080p 为基准）：小样片套 1080p 的下限必然误报，
  // 4K 套同一把尺子又太松。CRF 质量编码下画面越简单码率越低是**正常的**，
  // 所以下限只负责抓「导出时被指定成低码率」这种真·糊片。
  const pixelRatio = (probe.width * probe.height) / (1920 * 1080)
  const minKbps = Math.max(50, Math.round(profile.minVideoKbps * pixelRatio))
  const maxKbps = Math.max(minKbps + 1, Math.round(profile.maxVideoKbps * pixelRatio))
  if (probe.videoBitrate > 0) {
    const kbps = Math.round(probe.videoBitrate / 1000)
    push('视频码率', `${kbps} kbps`, `${minKbps}–${maxKbps} kbps（按分辨率折算）`,
      kbps >= minKbps && kbps <= maxKbps)
  } else {
    push('视频码率', '未标注', `${minKbps}–${maxKbps} kbps（按分辨率折算）`, false,
      '容器未标注视频码率，无法判断（归一化后会重新标注）')
  }

  if (!probe.hasAudio) {
    push('音频编码', '无音轨', profile.audioCodec, false, '成片没有音轨')
    push('音频码率', '无音轨', `≥ ${Math.round(profile.audioKbps * 0.9)} kbps`, false, '成片没有音轨')
    push('响度', '无音轨', `${profile.targetLufs} ±${profile.lufsTolerance} LUFS`, false, '成片没有音轨')
    push('真峰值', '无音轨', `≤ ${profile.maxTp} dBTP`, false, '成片没有音轨')
  } else {
    push('音频编码', probe.audioCodec || '未知', profile.audioCodec, probe.audioCodec === profile.audioCodec)
    if (probe.audioBitrate > 0) {
      const kbps = Math.round(probe.audioBitrate / 1000)
      // AAC 编码器的实际输出会略低于目标（128k 常出 ~122k），阈值留 10% 容差
      const floor = Math.round(profile.audioKbps * 0.9)
      push('音频码率', `${kbps} kbps`, `≥ ${floor} kbps`, kbps >= floor)
    } else {
      push('音频码率', '未标注', `≥ ${Math.round(profile.audioKbps * 0.9)} kbps`, false, '容器未标注音频码率')
    }
    // 响度两项等 ② 的实测结果，这里先占位，拿到数据后覆盖
    push('响度', '检测中…', `${profile.targetLufs} ±${profile.lufsTolerance} LUFS`, false, '等待响度实测')
    push('真峰值', '检测中…', `≤ ${profile.maxTp} dBTP`, false, '等待响度实测')
  }

  // ② 一趟解码：黑场 + 冻结 + 响度 ────────────────────────────────────────
  const videoFilters: string[] = []
  const missing: string[] = []
  if (await hasFilter('blackdetect')) {
    videoFilters.push(`blackdetect=d=${profile.blackMinSec}:pix_th=0.10`)
  } else {
    missing.push('blackdetect')
  }
  if (await hasFilter('freezedetect')) {
    videoFilters.push(`freezedetect=d=${profile.freezeMinSec}`)
  } else {
    missing.push('freezedetect')
  }
  const wantLoud = probe.hasAudio && (await hasFilter('loudnorm'))
  if (probe.hasAudio && !wantLoud) missing.push('loudnorm')

  let analysisError: string | undefined
  let blackSegs: Segment[] | null = null
  let freezeSegs: Segment[] | null = null
  let loud: LoudValues | null = null
  let analysisRan = false
  if (videoFilters.length > 0 || wantLoud) {
    const args: string[] = ['-nostats', '-i', file]
    if (videoFilters.length > 0) args.push('-vf', videoFilters.join(','))
    if (wantLoud) args.push('-af', `loudnorm=I=${profile.targetLufs}:TP=${profile.maxTp}:LRA=11:print_format=json`)
    args.push('-f', 'null', '-')
    const run = await ffmpeg(args, 300_000)
    analysisRan = true
    // 解码中途出错时 stderr 里往往已经有前半段结果：先解析，能拿到的就用
    blackSegs = videoFilters.some(f => f.startsWith('blackdetect')) ? parseBlackSegments(run.stderr) : null
    freezeSegs = videoFilters.some(f => f.startsWith('freezedetect'))
      ? parseFreezeSegments(run.stderr, probe.duration, profile.freezeMinSec)
      : null
    loud = wantLoud ? parseLoudnorm(run.stderr) : null
    if (!run.ok) {
      // 进程失败时「一段都没解析到」不等于「确实没有」——图初始化失败时
      // 检测器根本没跑。这时把空结果降级成 null（= 拿不到数据），由单项
      // 标 skipped 并写明失败原因，绝不把「没跑」画成绿色的「通过」。
      analysisError = run.error || '检测进程失败'
      if (blackSegs !== null && blackSegs.length === 0) blackSegs = null
      if (freezeSegs !== null && freezeSegs.length === 0) freezeSegs = null
    }
  }

  const reasonFor = (what: string): string => {
    if (missing.includes(what)) return `本机 ffmpeg 没有 ${what} 滤镜，已跳过该项`
    if (!analysisRan) return '未运行解码检测（没有可用的检测滤镜）'
    return `检测失败：${analysisError ?? '未取得结果'}`
  }

  if (blackSegs === null) push('黑场', '—', `无 ≥${profile.blackMinSec}s 黑场`, false, reasonFor('blackdetect'))
  else push('黑场', describeSegments(blackSegs), `无 ≥${profile.blackMinSec}s 黑场`, blackSegs.length === 0)

  if (freezeSegs === null) push('冻结帧', '—', `无 ≥${profile.freezeMinSec}s 冻结`, false, reasonFor('freezedetect'))
  else push('冻结帧', describeSegments(freezeSegs), `无 ≥${profile.freezeMinSec}s 冻结`, freezeSegs.length === 0)

  if (probe.hasAudio) {
    const loudIdx = report.findIndex(r => r.name === '响度')
    const tpIdx = report.findIndex(r => r.name === '真峰值')
    const loudExpected = `${profile.targetLufs} ±${profile.lufsTolerance} LUFS`
    const tpExpected = `≤ ${profile.maxTp} dBTP`
    if (loud === null) {
      const why = !probe.hasAudio ? '成片没有音轨'
        : missing.includes('loudnorm') ? '本机 ffmpeg 没有 loudnorm 滤镜，已跳过该项'
          : `检测失败：${analysisError ?? '未取得响度数据'}`
      if (loudIdx >= 0) report[loudIdx] = { name: '响度', value: '—', expected: loudExpected, ok: false, skipped: why }
      if (tpIdx >= 0) report[tpIdx] = { name: '真峰值', value: '—', expected: tpExpected, ok: false, skipped: why }
    } else if (loud.inputI === null) {
      const why = '整段静音或响度低于可测下限，无法评估'
      if (loudIdx >= 0) report[loudIdx] = { name: '响度', value: '静音', expected: loudExpected, ok: false, skipped: why }
      if (tpIdx >= 0) report[tpIdx] = { name: '真峰值', value: '静音', expected: tpExpected, ok: false, skipped: why }
    } else {
      const dev = Math.abs(loud.inputI - profile.targetLufs)
      if (loudIdx >= 0) {
        report[loudIdx] = {
          name: '响度',
          value: `${loud.inputI.toFixed(1)} LUFS`,
          expected: loudExpected,
          ok: dev <= profile.lufsTolerance,
        }
      }
      if (tpIdx >= 0) {
        if (loud.inputTp === null) {
          report[tpIdx] = { name: '真峰值', value: '未测出', expected: tpExpected, ok: false, skipped: 'loudnorm 未给出真峰值' }
        } else {
          report[tpIdx] = {
            name: '真峰值',
            value: `${loud.inputTp.toFixed(1)} dBTP`,
            expected: tpExpected,
            ok: loud.inputTp <= profile.maxTp,
          }
        }
      }
    }
  }

  return { ok: true, specReport: report, analysisError, durationMs: Date.now() - started }
}

// ─── 一键归一化 ──────────────────────────────────────────────────────────────

export interface NormalizeCutResult {
  ok: boolean
  error?: string
  /** 真正生效的环节。 */
  applied: string[]
  /** 没生效 / 没跑的环节（缺滤镜），如实告知。 */
  skipped: Array<{ item: string; reason: string }>
  /** 降级重试等留下的说明（成片照常交付，但要让人看见）。 */
  warnings: string[]
  durationMs: number
}

/** colorspace 滤镜的输入色彩名白名单（不在表里就按 bt709 假设，绝不乱传）。 */
function spaceForFilter(value: string): string {
  const v = value.toLowerCase()
  return ['bt709', 'fcc', 'bt470bg', 'smpte170m', 'ycgco', 'gbr', 'bt2020nc', 'bt2020ncl'].includes(v) ? v : 'bt709'
}
function primariesForFilter(value: string): string {
  const v = value.toLowerCase()
  return ['bt709', 'bt470m', 'bt470bg', 'smpte170m', 'bt2020', 'smpte431', 'smpte432', 'film'].includes(v) ? v : 'bt709'
}
function transferForFilter(value: string): string {
  const v = value.toLowerCase()
  return ['bt709', 'bt470m', 'bt470bg', 'smpte170m', 'smpte240m', 'bt2020-10', 'bt2020-12', 'iec61966-2-1'].includes(v) ? v : 'bt709'
}

/**
 * 把成片二次转码成目标规格，产出 `output`。
 *
 * 顺序：几何（scale → setsar → fps）→ 色彩（colorspace 转换，缺滤镜则跳过）
 * → 编码（libx264 + 输出端色彩标记 + AAC）。
 *
 * 【为什么有降级重试】colorspace 是编译期选项，而且不同版本接受的参数集合
 * 不完全一样；一条链里任何一个环节不被这台机器接受，整次归一化就全废。所以
 * 第一次失败后退掉色彩转换再跑一次（只保留输出端标记），并把降级写进
 * warnings —— **宁可交出色彩标记正确但未做像素转换的片子，也不交一个失败**。
 */
export async function normalizeCut(
  input: string,
  output: string,
  profile: SpecProfile,
): Promise<NormalizeCutResult> {
  const started = Date.now()
  const applied: string[] = []
  const skipped: Array<{ item: string; reason: string }> = []
  const warnings: string[] = []
  const fail = (error: string): NormalizeCutResult => ({ ok: false, error, applied, skipped, warnings, durationMs: Date.now() - started })

  const probe = await probeMedia(input)
  if (!probe.ok) return fail(`无法探测源片：${probe.error ?? 'ffprobe 不可用'}`)
  if (probe.width <= 0 || probe.height <= 0) return fail('源片里没有视频流，无法归一化')

  const [tw, th] = targetSize(probe.width, probe.height, profile)
  const baseChain = [
    `scale=${tw}:${th}:flags=lanczos`,
    'setsar=1',
    `fps=${profile.fps}`,
  ]

  // 色彩：源标记不认识时按 bt709 假设，并如实记一条 warning
  const assumed: string[] = []
  if (probe.colorSpace !== '' && spaceForFilter(probe.colorSpace) !== probe.colorSpace) assumed.push(`matrix=${probe.colorSpace}`)
  if (probe.colorPrimaries !== '' && primariesForFilter(probe.colorPrimaries) !== probe.colorPrimaries) assumed.push(`primaries=${probe.colorPrimaries}`)
  if (probe.colorTransfer !== '' && transferForFilter(probe.colorTransfer) !== probe.colorTransfer) assumed.push(`transfer=${probe.colorTransfer}`)
  if (assumed.length > 0) {
    warnings.push(`源片色彩标记（${assumed.join('、')}）本机 colorspace 滤镜不认识，已按 bt709 假设转换`)
  }

  const hasColorspace = await hasFilter('colorspace')
  const colorChain = hasColorspace
    ? `colorspace=iall=${spaceForFilter(probe.colorSpace)}:irange=${probe.colorRange === 'jpeg' ? 'jpeg' : 'tv'}` +
      `:space=${profile.matrix}:primaries=${profile.primaries}:trc=${profile.transfer}:range=${profile.range}`
    : ''
  if (hasColorspace) applied.push('色彩转换（colorspace）')
  else skipped.push({ item: '色彩转换', reason: '本机 ffmpeg 没有 colorspace 滤镜：仅写入输出色彩标记，未做像素级色彩转换' })

  // 响度也要跟着归一：出厂预检会把 -20 LUFS 判成不达标，只转码不修响度的话
  // 用户点完「归一化」再检还是红的 —— 那这个按钮就白点了。
  const hasLoudnorm = probe.hasAudio && (await hasFilter('loudnorm'))
  const audioFilter = hasLoudnorm
    ? `loudnorm=I=${profile.targetLufs}:TP=${profile.maxTp}:LRA=11`
    : ''

  const argsFor = (chain: string[]): string[] => [
    '-i', input,
    '-vf', chain.join(','),
    ...(audioFilter !== '' ? ['-af', audioFilter] : []),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-pix_fmt', 'yuv420p',
    '-color_primaries', profile.primaries,
    '-color_trc', profile.transfer,
    '-colorspace', profile.matrix,
    '-color_range', profile.range,
    ...(probe.hasAudio
      ? ['-c:a', 'aac', '-b:a', `${profile.audioKbps}k`, '-ac', '2']
      : ['-an']),
    '-movflags', '+faststart',
    output,
  ]

  let run: FfmpegResult
  if (hasColorspace) {
    run = await ffmpeg(argsFor([...baseChain, colorChain]), 900_000)
    if (!run.ok) {
      warnings.push(`带 colorspace 的转码失败（${run.error || '未知原因'}），已去掉色彩转换降级重试`)
      run = await ffmpeg(argsFor([...baseChain, 'format=yuv420p']), 900_000)
      const idx = applied.indexOf('色彩转换（colorspace）')
      if (idx >= 0) applied.splice(idx, 1)
      skipped.push({ item: '色彩转换', reason: 'colorspace 转码失败已降级：只保留输出端色彩标记' })
    }
  } else {
    run = await ffmpeg(argsFor([...baseChain, 'format=yuv420p']), 900_000)
  }

  if (!run.ok) return fail(`归一化转码失败：${run.error || '未知原因'}`)
  applied.push(`缩放至 ${tw}x${th}`)
  applied.push(`帧率 ${profile.fps} fps`)
  applied.push(`编码 libx264 / yuv420p / ${profile.range === 'tv' ? 'limited' : 'full'}`)
  if (probe.hasAudio) {
    applied.push(`音频 ${profile.audioCodec} ${profile.audioKbps}k`)
    if (hasLoudnorm) applied.push(`响度归一（loudnorm → ${profile.targetLufs} LUFS）`)
    else skipped.push({ item: '响度归一', reason: '本机 ffmpeg 没有 loudnorm 滤镜，未做响度归一（响度以出厂预检实测为准）' })
  } else {
    applied.push('无音轨（未生成静音轨）')
    skipped.push({ item: '音频', reason: '源片没有音轨，归一化后仍无音轨' })
  }

  return { ok: true, applied, skipped, warnings, durationMs: Date.now() - started }
}
