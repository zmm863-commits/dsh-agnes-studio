/**
 * ffmpeg 能力层（Host 端）—— 短剧拼接与口播合成都依赖它。
 *
 * 设计要点（全部经真实调用验证过）：
 *  - ffmpeg 可能不在 PATH（用户机器常见），所以定位是多级回退 + 可缓存。
 *  - 每次探测都返回结构化结果，绝不 throw 到调用方之外：缺 ffmpeg 时前端要能
 *    看到"缺什么、怎么装"，而不是一个空白错误。
 *  - 中文字幕需要 CJK 字体；只装了 DejaVu 的机器会把汉字烧成豆腐块，
 *    所以字体是"探测 + 明确报错"，不静默退化。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, rmSync, renameSync, statSync, cpSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, delimiter, basename, extname, resolve } from 'node:path'

// ─── 路径 ──────────────────────────────────────────────────────────────────

/** 旧版数据根（系统临时目录），仅作为最后回落与一次性迁移的来源。 */
function legacyDataRoot(): string {
  return join(tmpdir(), 'dsh-agnes-studio')
}

/** 迁移标记文件名：写在**新数据根**里，存在即表示迁移已经做过。 */
const MIGRATION_MARKER = '.migration-from-tmp.json'

/**
 * 解析当前数据根的候选路径（同步、随环境变量实时变化）。
 *
 * 解析顺序（1.4.0 A1：数据根迁出 /tmp）：
 *   1. `DSH_AGNES_STUDIO_DATA` —— 测试 / 多实例的显式覆盖（同时关闭自动迁移，保证隔离）
 *   2. `$DSH_PROFILE_DIR/agnes-studio`
 *   3. `$DSH_HOME/agnes-studio`
 *   4. `~/.dsh-agnes-studio`
 *   5. 只有以上都不可用时才回落 `<系统临时目录>/dsh-agnes-studio`
 */
export function resolveDataRootFromEnv(
  env: Record<string, string | undefined>,
  home: string = homedir(),
): { dir: string; explicit: boolean } {
  const envData = env.DSH_AGNES_STUDIO_DATA
  if (envData !== undefined && envData.trim() !== '') {
    return { dir: resolve(envData.trim()), explicit: true }
  }
  const profileDir = env.DSH_PROFILE_DIR
  if (profileDir !== undefined && profileDir.trim() !== '') {
    return { dir: join(resolve(profileDir.trim()), 'agnes-studio'), explicit: false }
  }
  const dshHome = env.DSH_HOME
  if (dshHome !== undefined && dshHome.trim() !== '') {
    return { dir: join(resolve(dshHome.trim()), 'agnes-studio'), explicit: false }
  }
  if (home !== undefined && home !== '') {
    return { dir: join(home, '.dsh-agnes-studio'), explicit: false }
  }
  return { dir: legacyDataRoot(), explicit: false }
}

function candidateDataRoot(): { dir: string; explicit: boolean } {
  return resolveDataRootFromEnv(process.env)
}

function countFiles(dir: string): number {
  let total = 0
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (entry.isDirectory()) total += countFiles(join(dir, entry.name))
    else if (entry.isFile()) total += 1
  }
  return total
}

/**
 * 把旧数据根递归复制到新数据根（幂等、绝不删除旧目录）。
 *
 * - 新目录已有迁移标记 → 直接跳过；
 * - 旧目录不存在 / 为空 → 无需迁移；
 * - 复制时 `force:false, errorOnExist:false`：新目录里已存在的文件不覆盖；
 * - 复制后在新数据根写 `.migration-from-tmp.json` 作为标记。
 *
 * 任何失败都只返回错误信息，绝不 throw —— 数据根解析不能让整个插件起不来。
 */
export function migrateLegacyDataRoot(fromDir: string, toDir: string): { migrated: boolean; files: number; error?: string } {
  try {
    if (resolve(fromDir) === resolve(toDir)) return { migrated: false, files: 0 }
    if (!existsSync(fromDir)) return { migrated: false, files: 0 }
    let entries: string[] = []
    try {
      entries = readdirSync(fromDir)
    } catch {
      return { migrated: false, files: 0 }
    }
    if (entries.length === 0) return { migrated: false, files: 0 }
    mkdirSync(toDir, { recursive: true })
    const marker = join(toDir, MIGRATION_MARKER)
    if (existsSync(marker)) return { migrated: false, files: 0 }
    cpSync(fromDir, toDir, { recursive: true, force: false, errorOnExist: false })
    const files = countFiles(toDir)
    writeFileSync(
      marker,
      JSON.stringify({ from: fromDir, to: toDir, migratedAt: new Date().toISOString(), files }, null, 2),
      'utf8',
    )
    return { migrated: true, files }
  } catch (error) {
    return { migrated: false, files: 0, error: error instanceof Error ? error.message : String(error) }
  }
}

const preparedRoots = new Set<string>()

/**
 * 数据根（同步返回 string —— ~30 个调用方都按同步函数使用它）。
 *
 * 1.4.0 起默认落在 `$DSH_HOME/agnes-studio`（或 `$DSH_PROFILE_DIR/agnes-studio`、
 * `~/.dsh-agnes-studio`），不再默认写 `/tmp`。首次解析到新目录且旧
 * `<tmpdir>/dsh-agnes-studio` 里有内容时，会一次性递归复制过去（保留旧目录）。
 */
export function dataRoot(): string {
  const { dir, explicit } = candidateDataRoot()
  try { mkdirSync(dir, { recursive: true }) } catch {}
  if (!preparedRoots.has(dir)) {
    preparedRoots.add(dir)
    if (!explicit) {
      try {
        const legacy = legacyDataRoot()
        if (resolve(legacy) !== resolve(dir)) migrateLegacyDataRoot(legacy, dir)
      } catch {}
    }
  }
  return dir
}

/** Directory for one drama task's media. */
export function dramaDir(id: string): string {
  const dir = join(dataRoot(), 'dramas', id)
  try { mkdirSync(dir, { recursive: true }) } catch {}
  return dir
}

/** Directory for one talking-avatar job's media. */
export function anchorDir(id: string): string {
  const dir = join(dataRoot(), 'anchors', id)
  try { mkdirSync(dir, { recursive: true }) } catch {}
  return dir
}

// ─── ffmpeg 定位 ────────────────────────────────────────────────────────────

const FFMPEG_CANDIDATES = [
  '/usr/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg',           // macOS (Apple Silicon)
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
]
const FFPROBE_CANDIDATES = [
  '/usr/bin/ffprobe',
  '/usr/local/bin/ffprobe',
  '/opt/homebrew/bin/ffprobe',
  'C:\\ffmpeg\\bin\\ffprobe.exe',
]

let cachedFfmpeg: { path: string; version: string } | null = null
let cachedProbeMissing = false

/** Run a command, resolving with exit code + captured output. Never rejects. */
function exec(
  cmd: string,
  args: string[],
  timeoutMs = 600_000,
): Promise<{ code: number; stdout: string; stderr: string; error?: string }> {
  return new Promise(resolve => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, args, { windowsHide: true })
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: '', error: e instanceof Error ? e.message : String(e) })
      return
    }
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (r: { code: number; stdout: string; stderr: string; error?: string }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish({ code: -1, stdout, stderr, error: `命令超时（${Math.round(timeoutMs / 1000)}s）` })
    }, timeoutMs)
    child.stdout?.on('data', d => { stdout += String(d) })
    child.stderr?.on('data', d => { stderr += String(d) })
    child.on('error', e => finish({ code: -1, stdout, stderr, error: e.message }))
    child.on('close', code => finish({ code: code ?? -1, stdout, stderr }))
  })
}

/**
 * Locate a usable ffmpeg.
 * Order: AGNES_FFMPEG env → PATH (`ffmpeg -version`) → common install paths.
 */
export async function resolveFfmpeg(): Promise<{ path: string; version: string } | null> {
  if (cachedFfmpeg) return cachedFfmpeg

  const fromEnv = process.env.AGNES_FFMPEG
  const candidates: string[] = []
  if (fromEnv) candidates.push(fromEnv)
  candidates.push('ffmpeg')                       // relies on PATH
  for (const c of FFMPEG_CANDIDATES) if (!candidates.includes(c)) candidates.push(c)

  for (const cmd of candidates) {
    if (cmd.includes('/') || cmd.includes('\\')) {
      if (!existsSync(cmd)) continue
    }
    const r = await exec(cmd, ['-version'], 15_000)
    if (r.code === 0 && /ffmpeg version/i.test(r.stdout + r.stderr)) {
      const version = (r.stdout + r.stderr).split('\n')[0].trim()
      cachedFfmpeg = { path: cmd, version }
      return cachedFfmpeg
    }
  }
  return null
}

/** Locate ffprobe (for duration/dimension probing). Returns '' when absent. */
let cachedFfprobe: string | null = null
export async function resolveFfprobe(): Promise<string> {
  if (cachedFfprobe !== null) return cachedFfprobe
  if (cachedProbeMissing) return ''
  const fromEnv = process.env.AGNES_FFPROBE
  const candidates: string[] = []
  if (fromEnv) candidates.push(fromEnv)
  candidates.push('ffprobe')
  for (const c of FFPROBE_CANDIDATES) if (!candidates.includes(c)) candidates.push(c)
  for (const cmd of candidates) {
    if (cmd.includes('/') || cmd.includes('\\')) {
      if (!existsSync(cmd)) continue
    }
    const r = await exec(cmd, ['-version'], 10_000)
    if (r.code === 0 && /ffprobe version/i.test(r.stdout + r.stderr)) {
      cachedFfprobe = cmd
      return cmd
    }
  }
  cachedProbeMissing = true
  return ''
}

/** Capability report for the UI / smoke tests. */
export async function ffmpegStatus(): Promise<{
  available: boolean
  path: string
  version: string
  ffprobe: boolean
  font: string
  hint: string
}> {
  const ff = await resolveFfmpeg()
  const probe = await resolveFfprobe()
  const font = findCjkFont()
  return {
    available: ff !== null,
    path: ff?.path ?? '',
    version: ff?.version ?? '',
    ffprobe: probe !== '',
    font,
    hint: ff
      ? font
        ? ''
        : '未找到中文字体；烧字幕会显示成方块。请安装中文字体（如 fonts-wqy-zenhei / 思源黑体）。'
      : '未找到 ffmpeg。Linux: apt-get install -y ffmpeg；macOS: brew install ffmpeg；Windows: 安装 ffmpeg 并加入 PATH，或设置 AGNES_FFMPEG 指向 ffmpeg.exe。',
  }
}

// ─── 中文字体 ───────────────────────────────────────────────────────────────

const CJK_FONT_CANDIDATES = [
  // Linux
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/arphic/uming.ttc',
  // macOS
  '/System/Library/Fonts/PingFang.ttc',
  '/System/Library/Fonts/Hiragino Sans GB.ttc',
  '/Library/Fonts/Arial Unicode.ttf',
  // Windows
  'C:\\Windows\\Fonts\\msyh.ttc',
  'C:\\Windows\\Fonts\\msyh.ttf',
  'C:\\Windows\\Fonts\\simhei.ttf',
  'C:\\Windows\\Fonts\\simsun.ttc',
]

let cachedFont: string | null = null

/**
 * Find a font file that can render Chinese.
 * Returns '' when none is present — callers must surface that instead of
 * burning tofu boxes into the output video.
 */
export function findCjkFont(): string {
  if (cachedFont !== null) return cachedFont
  const fromEnv = process.env.AGNES_SUBTITLE_FONT
  if (fromEnv && existsSync(fromEnv)) { cachedFont = fromEnv; return cachedFont }
  for (const f of CJK_FONT_CANDIDATES) {
    if (existsSync(f)) { cachedFont = f; return cachedFont }
  }
  // Deliberately do NOT cache the negative result. The font may be installed
  // after the process started (it was, on this machine), and a sticky '' would
  // keep subtitles broken until the next restart with no way to recover.
  return ''
}

/** libass `force_style` FontName that matches the discovered font file. */
function fontFamilyFor(file: string): string {
  const lower = file.toLowerCase()
  if (lower.includes('wqy-zenhei')) return 'WenQuanYi Zen Hei'
  if (lower.includes('wqy-microhei')) return 'WenQuanYi Micro Hei'
  if (lower.includes('pingfang')) return 'PingFang SC'
  if (lower.includes('hiragino')) return 'Hiragino Sans GB'
  if (lower.includes('msyh')) return 'Microsoft YaHei'
  if (lower.includes('simhei')) return 'SimHei'
  if (lower.includes('simsun')) return 'SimSun'
  if (lower.includes('noto')) return 'Noto Sans CJK SC'
  return 'sans-serif'
}

// ─── 基础操作 ───────────────────────────────────────────────────────────────

export interface FfmpegResult { ok: boolean; error?: string; output: string; stderr: string }

/** Probe a media file (duration seconds, dimensions, codec identity). */
export async function probeMedia(file: string): Promise<{
  ok: boolean
  duration: number
  width: number
  height: number
  hasAudio: boolean
  videoCodec: string
  audioCodec: string
  pixFmt: string
  fps: number
  /**
   * 以下字段是 1.2.0 T2「出厂预检 2.0」补的（纯增量，老调用方不受影响）：
   * ffprobe 一次请求全取回来，比为规格检查再起一次进程便宜。
   */
  /** 按 avg_frame_rate 算的帧率（VFR 文件比 r_frame_rate 准），取不到时回落 fps。 */
  avgFps: number
  /** 视频码率（bps）；容器未标注时为 0。 */
  videoBitrate: number
  /** 音频码率（bps）；无音轨或未标注时为 0。 */
  audioBitrate: number
  /** 色彩矩阵，如 `bt709` / `smpte170m`；未标注（ffprobe 给 unknown 或缺字段）为 ''。 */
  colorSpace: string
  colorPrimaries: string
  colorTransfer: string
  /** 色彩范围：`tv`(limited) / `jpeg`(full) / ''（未标注）。 */
  colorRange: string
  sampleRate: number
  channels: number
  error?: string
}> {
  const probe = await resolveFfprobe()
  const empty = {
    ok: false, duration: 0, width: 0, height: 0, hasAudio: false,
    videoCodec: '', audioCodec: '', pixFmt: '', fps: 0,
    avgFps: 0, videoBitrate: 0, audioBitrate: 0,
    colorSpace: '', colorPrimaries: '', colorTransfer: '', colorRange: '',
    sampleRate: 0, channels: 0,
  }
  if (!probe) return { ...empty, error: 'ffprobe 不可用' }
  const r = await exec(probe, [
    '-v', 'error', '-show_entries',
    'format=duration,bit_rate:' +
    'stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,' +
    'bit_rate,color_space,color_primaries,color_transfer,color_range,sample_rate,channels',
    '-of', 'json', file,
  ], 60_000)
  if (r.code !== 0) return { ...empty, error: r.stderr.slice(0, 300) }
  try {
    const d = JSON.parse(r.stdout) as {
      format?: { duration?: string; bit_rate?: string }
      streams?: Array<{
        codec_type?: string; codec_name?: string; width?: number; height?: number
        pix_fmt?: string; r_frame_rate?: string; avg_frame_rate?: string; bit_rate?: string
        color_space?: string; color_primaries?: string; color_transfer?: string; color_range?: string
        sample_rate?: string; channels?: number
      }>
    }
    const streams = d.streams ?? []
    const v = streams.find(s => s.codec_type === 'video')
    const a = streams.find(s => s.codec_type === 'audio')
    const fpsOf = (rate: string | undefined): number => {
      if (!rate || !rate.includes('/')) return 0
      const [n, den] = rate.split('/').map(Number)
      return den ? n / den : 0
    }
    const avgFps = fpsOf(v?.avg_frame_rate)
    // `fps` 仍按老口径取 r_frame_rate：concatVideos 的「参数一致才可 -c copy」
    // 判定吃这个值，换口径会悄悄改变既有合成的 copy/reencode 选择（硬约束：
    // 不传新参数时行为与 1.1.9 一致）。规格检查要更准的帧率用 avgFps。
    let fps = 0
    const rate = v?.r_frame_rate ?? ''
    if (rate.includes('/')) {
      const [n, den] = rate.split('/').map(Number)
      if (den) fps = n / den
    }
    // ffprobe 对未标注的色彩字段给 `unknown` / `unspecified` 或直接省略，
    // 三种情况统一归一成 '' —— 规格检查要区分「标了 bt709」和「根本没标」。
    const color = (raw: string | undefined): string => {
      const s = String(raw ?? '').trim().toLowerCase()
      if (s === '' || s === 'unknown' || s === 'unspecified' || s === 'reserved') return ''
      return s
    }
    const num = (raw: string | undefined): number => {
      const n = Number(raw)
      return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
    }
    return {
      ok: true,
      duration: Number(d.format?.duration ?? 0),
      width: v?.width ?? 0,
      height: v?.height ?? 0,
      hasAudio: a !== undefined,
      videoCodec: v?.codec_name ?? '',
      audioCodec: a?.codec_name ?? '',
      pixFmt: v?.pix_fmt ?? '',
      fps: Number.isFinite(fps) ? Math.round(fps * 100) / 100 : 0,
      avgFps: Number.isFinite(avgFps) ? Math.round(avgFps * 100) / 100 : 0,
      videoBitrate: num(v?.bit_rate) || num(d.format?.bit_rate),
      audioBitrate: num(a?.bit_rate),
      colorSpace: color(v?.color_space),
      colorPrimaries: color(v?.color_primaries),
      colorTransfer: color(v?.color_transfer),
      colorRange: color(v?.color_range),
      sampleRate: num(a?.sample_rate),
      channels: a?.channels ?? 0,
    }
  } catch (e) {
    return { ...empty, error: String(e) }
  }
}

/** Run an ffmpeg command with the located binary. */
export async function ffmpeg(args: string[], timeoutMs = 1_800_000): Promise<FfmpegResult> {
  const ff = await resolveFfmpeg()
  if (!ff) return { ok: false, error: '未找到 ffmpeg', output: '', stderr: '' }
  const r = await exec(ff.path, ['-hide_banner', '-y', ...args], timeoutMs)
  if (r.code !== 0) {
    return { ok: false, error: (r.error || r.stderr.split('\n').filter(Boolean).slice(-3).join(' | ')).slice(0, 500), output: r.stdout, stderr: r.stderr }
  }
  return { ok: true, output: r.stdout, stderr: r.stderr }
}

// ─── 字幕 ───────────────────────────────────────────────────────────────────

export interface SubtitleCue { start: number; end: number; text: string }

/** Format seconds as SRT timestamp (HH:MM:SS,mmm). */
function srtTime(sec: number): string {
  const s = Math.max(0, sec)
  const hh = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = Math.floor(s % 60)
  const ms = Math.round((s - Math.floor(s)) * 1000)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

/** Build SRT text from cues. */
export function buildSrt(cues: SubtitleCue[]): string {
  return cues
    .filter(c => String(c.text ?? '').trim() !== '')
    .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${String(c.text).trim()}\n`)
    .join('\n')
}

/**
 * SRT → WebVTT（1.1.9 T3 字幕交付包）。
 *
 * 【为什么手写】差异只有三处：`WEBVTT\n\n` 文件头、时间戳分隔符 `,` → `.`、
 * 去掉序号行。为这 20 行引一个新依赖，和本周期「零新依赖」的取舍直接冲突。
 *
 * 转换以**已经写盘的那份 SRT 文本**为输入，保证三份字幕同源 —— 不会出现
 * 「SRT 改了 VTT 忘了改」的分叉。块与块之间按空行切分，纯数字的序号行识别
 * 后丢弃，非时间轴行（异常残留）整块跳过，绝不产出半截 VTT。
 */
export function srtToVtt(srt: string): string {
  const out: string[] = ['WEBVTT', '']
  const blocks = String(srt ?? '').replace(/\r\n/g, '\n').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n').filter(l => l.trim() !== '')
    if (lines.length === 0) continue
    let at = 0
    if (/^\d+$/.test(lines[0]!.trim())) at = 1          // 序号行
    if (at >= lines.length) continue
    const timeLine = lines[at]!.replace(/,/g, '.')      // 00:00:01,500 --> …
    if (!timeLine.includes('-->')) continue
    const text = lines.slice(at + 1).join('\n')
    if (text.trim() === '') continue
    out.push(timeLine, text, '')
  }
  return out.join('\n')
}

/** ASS timestamp: H:MM:SS.cc */
function assTime(sec: number): string {
  const s = Math.max(0, sec)
  const hh = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = Math.floor(s % 60)
  const cs = Math.round((s - Math.floor(s)) * 100)
  return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(Math.min(99, cs)).padStart(2, '0')}`
}

/** Neutralise characters ASS would interpret as markup. */
/**
 * Approximate advance width of one character, in em units.
 * CJK/full-width glyphs are ~1em; Latin/digits ~0.55em; space ~0.3em.
 */
function charWidth(ch: string): number {
  const c = ch.codePointAt(0) ?? 0
  const wide =
    (c >= 0x1100 && c <= 0x115f) ||
    c === 0x2329 || c === 0x232a ||
    (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||   // CJK radicals … Yi
    (c >= 0xac00 && c <= 0xd7a3) ||                    // Hangul
    (c >= 0xf900 && c <= 0xfaff) ||                    // CJK compatibility
    (c >= 0xfe30 && c <= 0xfe6f) ||                    // CJK punctuation
    (c >= 0xff00 && c <= 0xff60) ||                    // full-width forms
    (c >= 0xffe0 && c <= 0xffe6)
  if (wide) return 1
  if (c === 0x20 || c === 0x3000) return 0.3
  return 0.55
}

/**
 * Break a cue into lines that fit `maxUnits` em-widths.
 *
 * libass did NOT wrap space-less Chinese even with WrapStyle 0 — a 41-char cue
 * rendered straight across the frame and got clipped at both edges — so the
 * line breaks are inserted here instead of being delegated to the renderer.
 * Returns text with real newlines; escapeAssText turns them into \N.
 */
export function wrapForAss(text: string, maxUnits: number): string {
  const lines: string[] = []
  for (const para of String(text ?? '').split(/\r?\n/)) {
    if (para === '') { lines.push(''); continue }
    let line = ''
    let w = 0
    for (const ch of Array.from(para)) {
      const cw = charWidth(ch)
      if (w + cw > maxUnits && line !== '') { lines.push(line); line = ''; w = 0 }
      line += ch
      w += cw
    }
    if (line !== '') lines.push(line)
  }
  return lines.join('\n')
}

function escapeAssText(t: string): string {
  return String(t)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N')
    .trim()
}

/**
 * Build an ASS subtitle script with an explicit resolution.
 *
 * Why ASS and not SRT: when libass is handed a bare SRT it assumes a 288-line
 * script resolution, so FontSize/MarginV are multiplied by (videoHeight / 288)
 * — at 720p a "24px" subtitle actually rendered ~60px tall and sat far too high.
 * Declaring PlayResX/PlayResY makes those values true pixels.
 */
export function buildAss(
  cues: SubtitleCue[],
  opts: { width: number; height: number; fontName: string; fontSize?: number; marginV?: number },
): string {
  const { width, height, fontName } = opts
  const fontSize = opts.fontSize ?? Math.max(18, Math.round(height * 0.058))   // ≈42px @720p
  const marginV = opts.marginV ?? Math.max(18, Math.round(height * 0.055))     // ≈40px @720p
  const outline = Math.max(1, Math.round(height * 0.004))
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    // 0 = smart wrapping. Style 2 ("no wrapping, honour \N only") made long
    // Chinese cues run past both margins and get clipped off-screen, because
    // nothing in the pipeline inserts explicit line breaks.
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,${outline},0,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n')
  // margins are 40/40 in the Style row below
  const usable = Math.max(200, width - 80)
  const maxUnits = Math.max(8, Math.floor(usable / fontSize))
  const events = cues
    .filter(c => String(c.text ?? '').trim() !== '')
    .map(c => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${escapeAssText(wrapForAss(c.text, maxUnits))}`)
    .join('\n')
  return `${header}\n${events}\n`
}

/**
 * Escape a path for use inside an ffmpeg filter argument.
 * Colons and backslashes are filter syntax, so Windows paths need care.
 */
function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

/** Escape text for drawtext. */
function escapeDrawtext(t: string): string {
  return t.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%')
}

/**
 * Burn subtitles into a video.
 *
 * `cues` are written to a real .ass file next to the output (libass reads it
 * from disk), sized against the input's actual resolution.
 *
 * `opts.assOut`（1.1.9 T3）：交付方需要**与烧录完全同一份** ASS 样式时，指定
 * 落盘路径即可 —— 这里写的就是 libass 真正吃下去的那份文件，事后另起一套
 * 参数重造样式迟早会和画面上的字幕对不上。
 */
export async function burnSubtitles(
  input: string,
  cues: SubtitleCue[],
  output: string,
  opts: { fontSize?: number; marginV?: number; assOut?: string } = {},
): Promise<FfmpegResult> {
  const font = findCjkFont()
  if (!font) {
    return { ok: false, error: '缺少中文字体，无法烧录字幕（请安装中文字体或设置 AGNES_SUBTITLE_FONT）', output: '', stderr: '' }
  }
  const probe = await probeMedia(input)
  const width = probe.width || 1280
  const height = probe.height || 720
  // 不给 assOut 就沿用「输出文件同名 .ass」的老规矩（1.1.8 行为不变）
  const assPath = opts.assOut ?? output.replace(/\.[^.]+$/, '') + '.ass'
  try {
    writeFileSync(assPath, buildAss(cues, {
      width, height, fontName: fontFamilyFor(font),
      fontSize: opts.fontSize, marginV: opts.marginV,
    }), 'utf8')
  } catch (e) {
    return { ok: false, error: `无法写入字幕文件：${String(e)}`, output: '', stderr: '' }
  }
  return ffmpeg([
    '-i', input,
    '-vf', `subtitles=${escapeFilterPath(assPath)}`,
    '-c:a', 'copy',
    output,
  ])
}

// ─── 封面标题叠字（1.2.0 T3）───────────────────────────────────────────────

/**
 * 把标题文字叠到图片上（1.2.0 T3：封面标题**后期叠**）。
 *
 * 【为什么不用 AI 生图直接画字】生图模型写中文几乎必错（缺笔、错字、乱码），
 * 所以封面提示词里明确要求「No text」，标题一律由 ffmpeg 事后叠上去。
 *
 * 【为什么用 textfile 而不是 text=】标题里会出现冒号、引号、`%`、中文标点，
 * 全都要按 drawtext 的转义规则处理，漏一个就整条命令失败且报错难懂。写进
 * 临时文件再引用，需要转义的只剩路径本身。
 *
 * 【expansion=none】默认模式会展开 `%{...}` 插值，标题里带 `%` 或 `{` 会炸。
 *
 * 缺 drawtext 滤镜 / 缺字体时**返回可读错误**，由调用方决定「跳过叠字并
 * 说明」——绝不生成一屏豆腐块或半截乱码。
 */
export async function drawTextOnImage(
  input: string,
  output: string,
  opts: {
    text: string
    fontFile: string
    /** 像素字号；不传按图高 7.5% 估算。 */
    fontSize?: number
    /** 文字块顶边的竖直位置（占图高比例），默认 0.06（顶部留白处）。 */
    yRatio?: number
    fontColor?: string
    borderW?: number
  },
): Promise<FfmpegResult> {
  const text = String(opts.text ?? '').trim()
  if (text === '') return { ok: false, error: '没有可叠加的标题文字', output: '', stderr: '' }
  if (!opts.fontFile) return { ok: false, error: '缺少中文字体，无法叠标题', output: '', stderr: '' }
  if (!(await hasFilter('drawtext'))) {
    return { ok: false, error: '本机 ffmpeg 没有 drawtext 滤镜，无法叠标题', output: '', stderr: '' }
  }
  const probe = await probeMedia(input)
  const width = probe.width || 1920
  const height = probe.height || 1080
  const fontSize0 = opts.fontSize ?? Math.max(18, Math.round(height * 0.075))
  const yRatio = opts.yRatio ?? 0.06

  // ── 溢出处理（实测：11 个汉字 @96px 在 720 宽上两侧都被切掉）──────────
  // 画幅只有 92% 可用宽度，按 em 宽度（复用 ASS 折行的 charWidth：汉字 1em、
  // 拉丁 0.55em）先判断单行放不放得下；放不下就**对半切两行**再按更宽的那行
  // 收缩字号 —— 宁可字号小一点也不切字，封面标题被削半截是最难看的失败。
  const emOf = (s: string): number => Array.from(s).reduce((sum, ch) => sum + charWidth(ch), 0)
  const maxEm = width * 0.92
  const chars = Array.from(text)
  let fontSize = fontSize0
  let content = text
  if (emOf(text) * fontSize > maxEm) {
    const half = emOf(text) / 2
    let acc = 0
    let split = chars.length
    for (let i = 0; i < chars.length; i++) {
      acc += charWidth(chars[i]!)
      if (acc >= half) { split = i + 1; break }
    }
    // 拉丁文从单词中间断开很难看：切点附近（前半段内）有空格就挪到空格处
    for (let j = split - 1; j >= Math.floor(split / 2); j--) {
      if (/\s/.test(chars[j]!)) { split = j; break }
    }
    const line1 = chars.slice(0, split).join('')
    const line2 = chars.slice(split).join('')
    const lineEm = Math.max(emOf(line1), emOf(line2), 0.001)
    fontSize = Math.max(20, Math.min(fontSize0, Math.floor(maxEm / lineEm)))
    content = line2 === '' ? line1 : `${line1}\n${line2}`
  }

  const textFile = `${output}.title.txt`
  try {
    writeFileSync(textFile, content, 'utf8')
  } catch (e) {
    return { ok: false, error: `无法写入标题临时文件：${String(e)}`, output: '', stderr: '' }
  }
  try {
    const args = [
      `fontfile=${escapeFilterPath(opts.fontFile)}`,
      `textfile=${escapeFilterPath(textFile)}`,
      'expansion=none',
      `fontsize=${fontSize}`,
      `fontcolor=${opts.fontColor ?? 'white'}`,
      `borderw=${opts.borderW ?? Math.max(2, Math.round(fontSize / 16))}`,
      'bordercolor=black@0.75',
      'x=(w-text_w)/2',
      `y=${Math.round(height * yRatio)}`,
    ].join(':')
    // -frames:v 1：输入是静帧时也只写一张，避免 image2 报「序列文件名」警告
    return await ffmpeg(['-i', input, '-vf', `drawtext=${args}`, '-frames:v', '1', '-q:v', '2', output])
  } finally {
    // 临时标题文件只在命令执行期间存在，交付目录里不留过程产物
    try { rmSync(textFile, { force: true }) } catch { /* ignore */ }
  }
}

// ─── 拼接 ───────────────────────────────────────────────────────────────────

/**
 * Concatenate videos in order.
 *
 * `-c copy` is lossless and fast, but requires identical codec parameters;
 * mixing resolutions/framerates produces a broken file. So we probe first and
 * re-encode only when the inputs actually differ.
 */
export async function concatVideos(
  files: string[],
  output: string,
  opts: { reencode?: boolean; onProgress?: (msg: string) => void } = {},
): Promise<FfmpegResult & { mode?: 'copy' | 'reencode' }> {
  if (files.length === 0) return { ok: false, error: '没有可拼接的视频', output: '', stderr: '' }
  if (files.length === 1) {
    const r = await ffmpeg(['-i', files[0], '-c', 'copy', output])
    return { ...r, mode: 'copy' }
  }

  let probes = await Promise.all(files.map(f => probeMedia(f)))
  if (probes.some(p => !p.ok)) return { ok: false, error: '无法探测输入视频（ffprobe 失败）', output: '', stderr: '' }

  let mode: 'copy' | 'reencode' = opts.reencode ? 'reencode' : 'copy'
  const first = probes[0]
  // Frame rate matters as much as resolution: a 24fps and a 25fps clip with
  // identical dimensions still corrupt the concat demuxer's timestamps.
  const uniform = probes.every(
    p => p.width === first.width
      && p.height === first.height
      && p.videoCodec === first.videoCodec
      && p.pixFmt === first.pixFmt
      && Math.abs(p.fps - first.fps) < 0.01
      && p.hasAudio === first.hasAudio
      && (!first.hasAudio || p.audioCodec === first.audioCodec),
  )
  if (!opts.reencode && !uniform) {
    mode = 'reencode'
    opts.onProgress?.('检测到镜头参数不一致，正在逐个归一化后拼接（较慢）')
  }

  const listPath = join(dirname(output), `concat-${Date.now()}.txt`)
  const tempFiles: string[] = []
  try {
    let inputs = files

    if (mode === 'reencode') {
      // The concat *demuxer* assumes identical stream parameters. Feeding it
      // clips that differ corrupts timestamps (observed: 7.5s of video inside a
      // 9.96s container). Normalise EVERY clip to one spec, then concat with
      // `-c copy` so the demuxer only ever sees uniform input.
      const target = {
        width: first.width || 1280,
        height: first.height || 720,
        fps: first.fps > 0 && first.fps <= 60 ? first.fps : 25,
      }
      inputs = []
      for (const [i, file] of files.entries()) {
        const norm = join(dirname(output), `norm-${Date.now()}-${i}.mp4`)
        const res = await normalizeClip(file, norm, target)
        if (!res.ok) {
          return { ok: false, error: `镜头 ${i + 1} 归一化失败：${res.error}`, output: '', stderr: '' }
        }
        tempFiles.push(norm)
        inputs.push(norm)
      }
      probes = await Promise.all(inputs.map(f => probeMedia(f)))
    }

    writeFileSync(listPath, inputs.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8')
    const r = await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', output])
    return { ...r, mode }
  } finally {
    try { rmSync(listPath, { force: true }) } catch {}
    for (const f of tempFiles) { try { rmSync(f, { force: true }) } catch {} }
  }
}

/**
 * Re-encode one clip to a fixed spec (size, fps, h264/yuv420p, aac stereo).
 * Missing audio is filled with silence so every clip has the same streams —
 * required for a lossless concat afterwards.
 */
async function normalizeClip(
  input: string,
  output: string,
  spec: { width: number; height: number; fps: number },
): Promise<FfmpegResult> {
  const probe = await probeMedia(input)
  const videoFilter =
    `scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,` +
    `pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${spec.fps}`
  const base = ['-i', input]
  if (!probe.hasAudio) {
    base.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100')
  }
  return ffmpeg([
    ...base,
    '-vf', videoFilter,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-shortest',
    output,
  ])
}

// ─── 口播合成 ───────────────────────────────────────────────────────────────

/**
 * Mux a narration track over visuals, then burn subtitles.
 * Used by the talking-avatar pipeline (B).
 */
export async function muxNarration(opts: {
  visualInput: string
  audioInput: string
  output: string
  cues?: SubtitleCue[]
  fontSize?: number
}): Promise<FfmpegResult> {
  const filters: string[] = []
  if (opts.cues && opts.cues.length > 0) {
    const font = findCjkFont()
    if (!font) {
      return { ok: false, error: '缺少中文字体，无法烧录字幕', output: '', stderr: '' }
    }
    const probe = await probeMedia(opts.visualInput)
    const assPath = opts.output.replace(/\.[^.]+$/, '') + '.ass'
    try {
      writeFileSync(assPath, buildAss(opts.cues, {
        width: probe.width || 1280,
        height: probe.height || 720,
        fontName: fontFamilyFor(font),
        fontSize: opts.fontSize,
      }), 'utf8')
    } catch (e) {
      return { ok: false, error: `无法写入字幕文件：${String(e)}`, output: '', stderr: '' }
    }
    filters.push(`subtitles=${escapeFilterPath(assPath)}`)
  }
  const args = [
    '-i', opts.visualInput,
    '-i', opts.audioInput,
    ...(filters.length ? ['-vf', filters.join(',')] : []),
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-b:a', '128k',
    '-shortest',
    opts.output,
  ]
  return ffmpeg(args)
}

/** Build a still-image slideshow video of `duration` seconds from one image. */
export async function imageToVideo(
  image: string, output: string, duration: number,
  size: { width: number; height: number } = { width: 1280, height: 720 },
): Promise<FfmpegResult> {
  // scale + pad keeps aspect ratio (no distortion), then loop for the duration.
  return ffmpeg([
    '-loop', '1', '-t', String(Math.max(0.5, duration)), '-i', image,
    '-vf', `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
    output,
  ])
}

/** Concatenate audio files with optional silence gaps between them. */
export async function concatAudio(
  segments: Array<{ file: string; silenceAfterMs?: number }>,
  output: string,
): Promise<FfmpegResult> {
  if (segments.length === 0) return { ok: false, error: '没有音频段', output: '', stderr: '' }
  if (segments.length === 1 && !segments[0].silenceAfterMs) {
    return ffmpeg(['-i', segments[0].file, '-c', 'copy', output])
  }
  const dir = dirname(output)
  const silenceFiles: string[] = []
  try {
    const inputs: string[] = []
    for (const [i, seg] of segments.entries()) {
      inputs.push(seg.file)
      const gap = seg.silenceAfterMs ?? 0
      if (gap > 0 && i < segments.length - 1) {
        const sf = join(dir, `sil-${Date.now()}-${i}.wav`)
        const r = await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(gap / 1000), '-c:a', 'pcm_s16le', sf])
        if (r.ok) { silenceFiles.push(sf); inputs.push(sf) }
      }
    }
    const args: string[] = []
    for (const f of inputs) args.push('-i', f)
    const listPath = join(dir, `acat-${Date.now()}.txt`)
    writeFileSync(listPath, inputs.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8')
    try {
      const r = await ffmpeg([
        '-f', 'concat', '-safe', '0', '-i', listPath,
        '-c:a', 'pcm_s16le', '-ar', '24000', '-ac', '1', output,
      ])
      return r
    } finally {
      try { rmSync(listPath, { force: true }) } catch {}
    }
  } finally {
    for (const f of silenceFiles) { try { rmSync(f, { force: true }) } catch {} }
  }
}

// ─── 画面修复链（1.1.9 T4：去闪烁 / 降噪 / 防抖）──────────────────────────

/** 合成请求体里的 `fix`。默认全 off：不传就完全走 1.1.8 的老路。 */
export interface PictureFixOptions {
  /** 去闪烁：压掉帧间亮度跳变（AI 视频常见的「一闪一闪」）。 */
  deflicker?: boolean
  /**
   * 降噪档位，二选一（不给档位让用户两个都开是错的：nlmeans 一开就是数倍耗时，
   * 而 hqdn3d 与 nlmeans 叠加只会互相抹细节）：
   *   light  = hqdn3d，速度快，够用；
   *   strong = nlmeans，质量优先，慢。
   */
  denoise?: 'off' | 'light' | 'strong'
  /** 防抖：vidstabdetect + vidstabtransform 两遍（必须先 detect 再 transform）。 */
  stabilize?: boolean
}

/** 没生效的项 + 原因（滤镜缺失 / 检测失败），如实告知而不是静默吞掉。 */
export interface PictureFixSkipped { item: string; reason: string }

export interface PictureFixReport {
  /** 请求了修复但这一遍没跑成（ffmpeg 报错）。成片照常交付，调用方只带 warning。 */
  ok: boolean
  /** 请求里到底有没有修复项 —— false 表示走的是 1.1.8 的原路径，连报告都不必带。 */
  requested: boolean
  /** 真正生效的项。 */
  applied: string[]
  skipped: PictureFixSkipped[]
  /** 防抖后是否真的二次裁了边。 */
  cropped: boolean
  /** cropdetect 量到的裁切参数 `W:H:X:Y`（cropped=true 时才有）。 */
  crop?: string
  /** 实际产出的文件；applied 为空时为 undefined，调用方继续用原文件。 */
  file?: string
  error?: string
}

/** 降噪档位 → 滤镜链。light 走 hqdn3d（快），strong 走 nlmeans（干净）。 */
const DENOISE_CHAIN: Record<'light' | 'strong', string> = {
  light: 'hqdn3d=4:3:6:4.5',
  strong: 'nlmeans=s=7:p=5',
}

/** 每个档位对应的滤镜名（探测用；链里写的是带参数的完整串）。 */
const DENOISE_FILTER: Record<'light' | 'strong', string> = {
  light: 'hqdn3d',
  strong: 'nlmeans',
}

const filterProbeCache = new Map<string, boolean>()

/**
 * 运行时探测「这台机器的 ffmpeg 有没有这个滤镜」。
 *
 * 【为什么必须探测】滤镜是编译期选项（`--enable-libvidstab`），装的发行版没带
 * 就没有。本机 5.1.9 实测全有，但用户机器不一定 —— 缺滤镜时**跳过该项并如实
 * 告知**，绝不能让整条合成链直接失败。
 *
 * 【为什么不看退出码】本机实测 `ffmpeg -h filter=nosuchfilter_xyz` 也 exit 0，
 * 只在正文里说 Unknown filter，所以必须看输出首行是不是 `Filter <名字>`。
 * 结果按名字缓存（一次进程生命周期内 ffmpeg 不会换），但**没找到 ffmpeg 时不写
 * 缓存** —— 用户装好之后下次就能探到，理由同 findCjkFont。
 */
export async function hasFilter(name: string): Promise<boolean> {
  const hit = filterProbeCache.get(name)
  if (hit !== undefined) return hit
  const ff = await resolveFfmpeg()
  if (!ff) return false
  const r = await exec(ff.path, ['-hide_banner', '-h', `filter=${name}`], 15_000)
  const first = r.stdout.split(/\r?\n/).find(l => l.trim() !== '') ?? ''
  const ok = first.trim() === `Filter ${name}` && !/unknown filter|no such filter/i.test(r.stdout)
  filterProbeCache.set(name, ok)
  return ok
}

/** 请求里到底有没有要做的修复项。 */
export function hasPictureFix(fix: PictureFixOptions | undefined): boolean {
  const n = normalizeFix(fix)
  return n.deflicker || n.stabilize || n.denoise !== 'off'
}

/**
 * 把宽松的请求体收成三个布尔/枚举。
 *
 * 面板与接口都可能传来 `denoise: 'HIGH'`、`deflicker: 1` 这类脏值，这里一律按
 * 「不认识 = 关」处理 —— 修复是可选增强，脏值不该让合成报错。
 */
function normalizeFix(fix: PictureFixOptions | undefined): {
  deflicker: boolean; denoise: 'off' | 'light' | 'strong'; stabilize: boolean
} {
  const denoise = fix?.denoise === 'light' || fix?.denoise === 'strong' ? fix.denoise : 'off'
  return {
    deflicker: fix?.deflicker === true,
    denoise,
    stabilize: fix?.stabilize === true,
  }
}

/** 从 cropdetect 的 stderr 里取最后一次 `crop=W:H:X:Y`。 */
function lastCrop(stderr: string): { w: number; h: number; x: number; y: number } | null {
  const all = [...String(stderr ?? '').matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)]
  const last = all[all.length - 1]
  if (!last) return null
  const w = Number(last[1]); const h = Number(last[2])
  const x = Number(last[3]); const y = Number(last[4])
  if (!(w > 0) || !(h > 0)) return null
  return { w, h, x, y }
}

/**
 * 按需叠加画面修复滤镜，产出 `output`。
 *
 * 顺序与分趟：
 *   ① 防抖第一遍 `vidstabdetect` —— 只读输入、不编码，写出 transform 文件；
 *   ② 编码一遍：`vidstabtransform`（用同一个 transform 文件）→ deflicker →
 *      降噪 → cropdetect（只为量黑边，不改画面）；
 *   ③ 只有量到黑边才补第三遍 `crop`（防抖二次裁边）；量不到就直接用②的结果。
 *
 * 全部请求都没跑成时返回 `file: undefined`，调用方继续用原文件 —— 修复永远是
 * 增强项，失败不能连累成片。
 */
export async function applyPictureFixes(
  input: string,
  output: string,
  fix: PictureFixOptions | undefined,
): Promise<PictureFixReport> {
  const requested = hasPictureFix(fix)
  const report: PictureFixReport = { ok: true, requested, applied: [], skipped: [], cropped: false }
  if (!requested) return report

  const want = normalizeFix(fix)
  const wants: Array<{ item: string; filters: string[]; chain: string }> = []
  if (want.deflicker) wants.push({ item: 'deflicker', filters: ['deflicker'], chain: 'deflicker' })
  if (want.denoise !== 'off') {
    wants.push({
      item: `denoise:${want.denoise}`,
      filters: [DENOISE_FILTER[want.denoise]],
      chain: DENOISE_CHAIN[want.denoise],
    })
  }
  if (want.stabilize) {
    // 两遍是硬要求：缺了任何一遍都没法防抖，所以两把滤镜一起探测。
    wants.push({ item: 'stabilize', filters: ['vidstabdetect', 'vidstabtransform'], chain: '' })
  }

  // ① 运行时探测：缺哪个跳哪个，如实记进 skipped
  const usable: typeof wants = []
  for (const w of wants) {
    const missing: string[] = []
    for (const f of w.filters) if (!(await hasFilter(f))) missing.push(f)
    if (missing.length > 0) {
      report.skipped.push({ item: w.item, reason: `本机 ffmpeg 没有 ${missing.join(' / ')} 滤镜，已跳过该项` })
    } else {
      usable.push(w)
    }
  }
  if (usable.length === 0) return report

  const workDir = dirname(output)
  const stampId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const trf = join(workDir, `stab-${stampId}.trf`)
  const temp = join(workDir, `fixpass-${stampId}.mp4`)

  try {
    // ② 防抖第一遍：detect 必须在 transform 之前，且两遍用同一个 transform 文件
    let useStab = false
    if (usable.some(w => w.item === 'stabilize')) {
      const detect = await ffmpeg([
        '-i', input,
        '-vf', `vidstabdetect=shakiness=10:accuracy=15:result=${escapeFilterPath(trf)}`,
        '-f', 'null', '-',
      ])
      if (detect.ok && existsSync(trf)) useStab = true
      else {
        report.skipped.push({
          item: 'stabilize',
          reason: `防抖第一遍（vidstabdetect）失败：${detect.error || '没有写出 transform 文件'}`,
        })
      }
    }

    // 稳定化放最前（几何变换），去闪烁 / 降噪随后（时间、空间域）
    const chain: string[] = []
    if (useStab) chain.push(`vidstabtransform=input=${escapeFilterPath(trf)}`)
    for (const w of usable) if (w.item !== 'stabilize') chain.push(w.chain)
    if (chain.length === 0) return report   // 只剩一个失败的防抖：原样交付
    if (useStab) chain.push('cropdetect=round=2:reset=0')   // ③ 为二次裁边取样（round=2 保证偶数尺寸）

    const target = useStab ? temp : output
    const run = await ffmpeg([
      '-i', input, '-vf', chain.join(','),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '18',
      '-c:a', 'copy',
      target,
    ])
    if (!run.ok || !existsSync(target) || statSync(target).size === 0) {
      report.ok = false
      report.error = run.error || '画面修复编码失败'
      return report
    }
    report.applied = usable.filter(w => w.item !== 'stabilize' || useStab).map(w => w.item)

    // ③ 二次裁边：稳定化会把画面往里推、边缘露黑。量到就裁，量不到就不裁 ——
    //    宁可不裁也绝不把好画面裁坏。
    if (useStab) {
      const crop = lastCrop(run.stderr)
      const probe = await probeMedia(input)
      const smaller = crop !== null && probe.ok && (crop.w < probe.width || crop.h < probe.height)
      if (crop !== null && smaller) {
        const cropRun = await ffmpeg([
          '-i', temp,
          '-vf', `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`,
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '18',
          '-c:a', 'copy', output,
        ])
        if (cropRun.ok && existsSync(output) && statSync(output).size > 0) {
          report.cropped = true
          report.crop = `${crop.w}:${crop.h}:${crop.x}:${crop.y}`
        } else {
          // 裁边这一步失败也不能没有成品：把上一趟的结果原样交出去
          try { rmSync(output, { force: true }); renameSync(temp, output) } catch { /* ignore */ }
          report.skipped.push({ item: 'stabilize:crop', reason: `裁边失败（${cropRun.error || '未知原因'}），已保留完整画幅` })
        }
      } else {
        try { rmSync(output, { force: true }); renameSync(temp, output) } catch { /* ignore */ }
      }
    }

    report.file = output
    return report
  } catch (error) {
    report.ok = false
    report.error = error instanceof Error ? error.message : String(error)
    return report
  } finally {
    // transform 文件与中间片都是过程产物，交付目录里只留成品
    try { rmSync(trf, { force: true }) } catch { /* ignore */ }
    try { rmSync(temp, { force: true }) } catch { /* ignore */ }
  }
}

// ─── 1.3.0 W2-B：插帧 60fps（minterpolate）─────────────────────────────────

/**
 * 光流插帧到更高帧率（默认 60fps）。
 *
 * 【为什么先探测滤镜】minterpolate 是编译期选项，发行版 ffmpeg 不一定带；
 * 缺滤镜时返回可读错误，而不是让 ffmpeg 吐一长串 unknown filter 让人猜。
 *
 * 【参数取舍】
 *  - mci（运动补偿插帧）默认：画面更顺滑，代价是比 blend 慢、快速运动偶有
 *    鬼影；`mi_mode=blend` 只是前后帧混合，安全但拖影明显，保留为可选项。
 *  - mc_mode=aobmc + vsbmc=1：双向运动估计 + 可变块大小，本机 5.1.9 实测可用，
 *    画质优于默认档；速度换质量，属于离线成片增强，可接受。
 *  - 视频 libx264 / yuv420p / crf18 / medium，与 applyPictureFixes 同一编码档；
 *    音频优先 `-c:a copy`（插帧不改音频，直通最省时间也不二次损失）。
 *
 * 成功后用 probeMedia 回读实际帧率填 outputFps（avgFps 优先，VFR 更准）。
 * 任何失败都返回 { ok:false, error }，不抛。
 */
export async function interpolateFps(
  input: string,
  output: string,
  opts?: { fps?: number; mode?: 'mci' | 'blend'; timeoutMs?: number },
): Promise<FfmpegResult & { outputFps?: number }> {
  const fail = (error: string): FfmpegResult & { outputFps?: number } => ({
    ok: false, error, output: '', stderr: '',
  })
  if (!input || !existsSync(input)) return fail(`输入文件不存在：${input || '（空）'}`)
  if (!output || output.trim() === '') return fail('缺少输出路径')
  const fps = opts?.fps === undefined ? 60 : Number(opts.fps)
  // 15~240 是合理工作区间：低于 15 不叫插帧，高于 240 编码器与播放器都吃不下。
  if (!Number.isFinite(fps) || fps < 15 || fps > 240) {
    return fail(`目标帧率无效（${String(opts?.fps)}）：需为 15~240 的数字`)
  }
  const targetFps = Math.round(fps * 100) / 100
  if (!(await hasFilter('minterpolate'))) {
    return fail('本机 ffmpeg 没有 minterpolate 滤镜，无法插帧（请换带 minterpolate 的 ffmpeg 构建）')
  }
  const mode = opts?.mode === 'blend' ? 'blend' : 'mci'
  const vf = mode === 'blend'
    ? `minterpolate=fps=${targetFps}:mi_mode=blend`
    : `minterpolate=fps=${targetFps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`
  const timeoutMs = Number.isFinite(opts?.timeoutMs) && Number(opts?.timeoutMs) > 0
    ? Number(opts?.timeoutMs)
    : 1_800_000
  const run = await ffmpeg([
    '-i', input,
    '-vf', vf,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '18',
    '-c:a', 'copy',
    '-movflags', '+faststart',
    output,
  ], timeoutMs)
  if (!run.ok) return { ...run, error: run.error || '插帧编码失败' }
  if (!existsSync(output) || statSync(output).size === 0) {
    return fail('插帧编码结束但没有产出文件')
  }
  const probe = await probeMedia(output)
  const outFps = probe.ok ? (probe.avgFps || probe.fps) : 0
  return {
    ...run,
    ...(outFps > 0 ? { outputFps: Math.round(outFps * 100) / 100 } : {}),
  }
}

// ─── 1.3.0 W2-B：超分 Real-ESRGAN（可选组件，缺省诚实降级）────────────────

/**
 * 可选超分组件探测结果。
 *
 * 重点：这是**可选组件**探测，插件不下载、不安装任何东西；缺组件时其它
 * 流程（裁剪 / 插帧 / 投稿包）完全不受影响。
 */
export interface SuperResProbe {
  available: boolean
  binary?: string
  variant?: string
  reason?: string
  gpu?: boolean
}

/** 在 PATH（或 Windows PATHEXT）里找可执行文件；找不到返回 undefined。 */
function findExecutable(name: string): string | undefined {
  const pathEnv = process.env.PATH || process.env.Path || ''
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  const dirs = pathEnv.split(delimiter).filter((d: string) => d.trim() !== '')
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
      } catch { /* 单个 PATH 项不可读不影响继续找 */ }
    }
  }
  return undefined
}

/**
 * 启发式判断「本机看起来有没有 GPU/Vulkan」——只做文件存在性检查，不启进程、
 * 不装驱动，所以它可能误判（有设备节点不代表驱动/Vulkan 一定可用；反过来说
 * 没设备节点基本跑不了 Vulkan）。真实能不能跑由 realesrgan 二进制自己决定。
 */
function detectGpuHeuristic(): boolean {
  try {
    if (process.platform === 'linux') {
      return ['/dev/dri', '/dev/nvidia0', '/dev/nvidiactl'].some(p => existsSync(p))
    }
    if (process.platform === 'win32') {
      return existsSync('C:\\Windows\\System32\\vulkan-1.dll') || findExecutable('nvidia-smi') !== undefined
    }
    // macOS 的 realesrgan-ncnn-vulkan 发行版自带 MoltenVK，Apple Silicon 一般可用
    if (process.platform === 'darwin') return true
  } catch { /* ignore */ }
  return false
}

/**
 * 探测 Real-ESRGAN 可选组件（不下载、不安装、不联网）。
 *
 * 二进制查找顺序：env `DSH_AGNES_REALESRGAN` 指定路径 → PATH 里的
 * `realesrgan-ncnn-vulkan`（Windows 同时试 .exe）。
 * `available` 要求「二进制存在 且 本机有 GPU/Vulkan 迹象」——该工具走 Vulkan，
 * 没有 GPU 时二进制在也跑不起来，如实报 false + 原因，不让用户白等一次崩溃。
 * `variant` 目前就是二进制文件名（不解析模型目录；模型由二进制自带目录决定）。
 */
export async function probeSuperResolution(): Promise<SuperResProbe> {
  const envPath = String(process.env.DSH_AGNES_REALESRGAN || '').trim()
  let binary: string | undefined
  try {
    if (envPath !== '' && existsSync(envPath) && statSync(envPath).isFile()) binary = envPath
  } catch { /* ignore */ }
  if (!binary) {
    const names = process.platform === 'win32'
      ? ['realesrgan-ncnn-vulkan.exe', 'realesrgan-ncnn-vulkan']
      : ['realesrgan-ncnn-vulkan']
    for (const n of names) {
      const hit = findExecutable(n)
      if (hit) { binary = hit; break }
    }
  }
  const gpu = detectGpuHeuristic()
  if (!binary) {
    return {
      available: false,
      gpu,
      reason: `未检测到 realesrgan-ncnn-vulkan 可执行文件（已查 PATH 与 DSH_AGNES_REALESRGAN）` +
        `${gpu ? '' : '，且本机未检测到 GPU/Vulkan 设备'}；这是可选组件，请自行安装后重试，不影响其它流程`,
    }
  }
  if (!gpu) {
    return {
      available: false,
      binary,
      variant: basename(binary),
      gpu: false,
      reason: `已找到 ${basename(binary)}，但本机未检测到 GPU/Vulkan 设备（该工具依赖 Vulkan，通常无法运行）；这是可选组件，不影响其它流程`,
    }
  }
  return { available: true, binary, variant: basename(binary), gpu: true }
}

/**
 * 调用 Real-ESRGAN 放大**单张图片**（scale 2 或 4）。
 *
 * 【为什么只做图片】realesrgan-ncnn-vulkan 对目录输入可以处理视频帧序列，
 * 但封装成「视频超分」要拆帧 → 逐帧推理 → 按原帧率重组 → 回封音频/字幕，
 * 耗时巨大且本插件没有可验证的 GPU 环境。这里不伪造视频超分能力：视频输入
 * 直接给出可读的降级说明，由调用方决定是否走其它流程。
 *
 * 二进制需要模型文件放在它旁边的 models 目录（官方发行包自带）；本函数不下载
 * 模型。不可用（缺二进制 / 无 GPU）时返回 `unavailable: true` 和可读原因，不抛。
 */
export async function superResolve(
  input: string,
  output: string,
  opts?: { scale?: 2 | 4; binary?: string; timeoutMs?: number },
): Promise<FfmpegResult & { unavailable?: boolean }> {
  const unavailableMsg = '未检测到 realesrgan-ncnn-vulkan 可选组件（或本机无 GPU/Vulkan）：请自行安装后重试；不影响其它流程'
  if (!input || !existsSync(input)) {
    return { ok: false, error: `输入文件不存在：${input || '（空）'}`, output: '', stderr: '' }
  }
  if (!output || output.trim() === '') return { ok: false, error: '缺少输出路径', output: '', stderr: '' }
  if (opts?.scale !== undefined && opts.scale !== 2 && opts.scale !== 4) {
    return { ok: false, error: `scale 仅支持 2 或 4（收到 ${String(opts.scale)}）`, output: '', stderr: '' }
  }
  const ext = extname(input).toLowerCase()
  const videoExts = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.flv', '.ts', '.m4v', '.wmv'])
  if (videoExts.has(ext)) {
    return {
      ok: false,
      error: '超分可选组件当前只支持单张图片放大；视频超分需拆帧逐帧推理再重组并回封音频，本工具不伪造视频 4K 结果，请先走其它流程或自行处理',
      output: '', stderr: '',
    }
  }
  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])
  if (!imageExts.has(ext)) {
    return { ok: false, error: `不支持的输入格式（${ext || '无扩展名'}）：仅支持图片 png/jpg/jpeg/webp/bmp`, output: '', stderr: '' }
  }
  const probe = await probeSuperResolution()
  const explicit = typeof opts?.binary === 'string' && opts.binary.trim() !== '' ? opts.binary.trim() : ''
  const binary = explicit !== '' ? explicit : probe.binary
  if (!binary || !existsSync(binary)) {
    return { ok: false, unavailable: true, error: unavailableMsg, output: '', stderr: '' }
  }
  if (!probe.gpu) {
    return { ok: false, unavailable: true, error: `${unavailableMsg}（本机未检测到 GPU/Vulkan 设备）`, output: '', stderr: '' }
  }
  const scale = opts?.scale ?? 2
  try { mkdirSync(dirname(output), { recursive: true }) } catch { /* 目录已存在或由调用方处理 */ }
  const timeoutMs = Number.isFinite(opts?.timeoutMs) && Number(opts?.timeoutMs) > 0 ? Number(opts?.timeoutMs) : 600_000
  const r = await exec(binary, [
    '-i', input,
    '-o', output,
    '-s', String(scale),
    // x4plus 模型支持 -s 2/3/4 三档（2 倍时同样走该模型，速度快于 4 倍）
    '-n', 'realesrgan-x4plus',
  ], timeoutMs)
  if (r.code !== 0) {
    const why = r.error || r.stderr.split('\n').filter(Boolean).slice(-3).join(' | ') || `退出码 ${r.code}`
    return { ok: false, error: `real-esrgan 执行失败：${why}`.slice(0, 500), output: r.stdout, stderr: r.stderr }
  }
  if (!existsSync(output) || statSync(output).size === 0) {
    return { ok: false, error: 'real-esrgan 正常退出但没有产出文件', output: r.stdout, stderr: r.stderr }
  }
  return { ok: true, output: r.stdout, stderr: r.stderr }
}
