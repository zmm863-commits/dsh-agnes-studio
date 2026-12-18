/**
 * 成片导出可编辑工程（1.4.0 E3）。
 *
 * 两种交付物：
 *  1) `exportJianyingDraft` —— 剪映草稿包（beta）：`delivery/jianying-draft.zip`，内含
 *     `draft_content.json` / `draft_meta_info.json` / `素材/`（各镜 mp4、配音 wav、
 *     BGM、字幕.srt、分镜表.csv/md）。剪映草稿格式对版本敏感，需要剪映 11.9.1+ 实测；
 *     所以结果里带 `beta:true` 与 note，不假装这是官方保证可用的格式。
 *  2) `exportClipPack` —— 与剪映版本无关的兜底包：`delivery/clip-pack.zip`，同样是
 *     素材 + srt + 分镜表，另附 `时间线.edl`（CMX3600）与 `时间线.csv`，任何 NLE
 *     都能手工对时间线。
 *
 * 【ZIP 为什么自己写】不引第三方依赖、也不依赖系统 `zip` 命令。只用 Node 内置
 * 的 `deflateRawSync` 做可选压缩；CRC32 自己算（不依赖 Node 版本里 zlib.crc32 的
 * 可用性，老 Node 也能跑）。中文文件名统一置 UTF-8 标志位（0x0800）。
 *
 * 【安全】dramaId 一律 isSafeId；所有读写都经 containedPath 限制在该短剧目录内。
 * 剪映草稿里的素材 `path` 写的是导出机器上的绝对路径（剪映草稿本身就这样存），
 * 另外附带 `_agnes_relpath` 说明 zip 内的相对位置；换机器/移动目录后需重新链接。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { containedPath, isSafeId } from './http-guard.js'
import { buildSrt, dataRoot, probeMedia, type SubtitleCue } from './ffmpeg.js'
import { normalizeTask, type DramaShot, type DramaTask, type VideoVersion } from './drama-engine.js'

/** 剪映草稿版本敏感提示：路由 JSON 与导出结果都要带上，不能只写在文档里。 */
export const JIANYING_NOTE = '剪映草稿格式对版本敏感，需剪映 11.9.1+ 实测'

export type ExportKind = 'draft' | 'clip-pack'

export interface ExportSuccess {
  ok: true
  kind: ExportKind
  /** 落盘文件名（basename）。 */
  filename: string
  /** 相对 dataRoot 的路径（`dramas/<id>/delivery/<filename>`）。 */
  rel: string
  /** 面板/媒体路由可直接打开的地址。 */
  url: string
  bytes: number
  shots: number
  entries: string[]
  warnings: string[]
  /** 草稿包为 true（beta），素材包为 false。 */
  beta: boolean
  note: string
}

export interface ExportFailure {
  ok: false
  status: number
  error: string
}

export type ExportOutcome = ExportSuccess | ExportFailure

// ─── 读取任务 ──────────────────────────────────────────────────────────────

interface LoadedDrama {
  task: DramaTask
  dir: string
}

function loadDrama(dramaId: unknown): { ok: true } & LoadedDrama | { ok: false; status: number; error: string } {
  if (!isSafeId(dramaId)) return { ok: false, status: 400, error: 'drama_id 不合法（只允许字母、数字、下划线与连字符）' }
  const dramasRoot = join(dataRoot(), 'dramas')
  const dir = containedPath(dramasRoot, dramaId)
  const taskPath = containedPath(dramasRoot, dramaId, 'task.json')
  if (dir === null || taskPath === null) return { ok: false, status: 400, error: 'drama_id 不合法' }
  if (!existsSync(taskPath)) return { ok: false, status: 404, error: `短剧任务不存在：${dramaId}` }
  try {
    const parsed = JSON.parse(readFileSync(taskPath, 'utf8')) as DramaTask
    const task = normalizeTask(parsed)
    if (parsed.drama_id === undefined) task.drama_id = dramaId
    return { ok: true, task, dir }
  } catch (e) {
    return { ok: false, status: 500, error: `task.json 读取失败：${e instanceof Error ? e.message : String(e)}` }
  }
}

// ─── 素材收集 ──────────────────────────────────────────────────────────────

interface Clip {
  shotIndex: number
  shotId: string
  shot?: DramaShot
  version: VideoVersion
  /** 绝对路径（已确认在 drama 目录内且非空）。 */
  file: string
  /** zip 内相对路径：`素材/镜头01.mp4`。 */
  entry: string
  duration: number
  width: number
  height: number
  hasAudio: boolean
}

interface CollectedVoice {
  shotIndex: number
  /** 绝对路径。 */
  file: string
  /** zip 内相对路径。 */
  entry: string
  duration: number
  offset: number
}

interface CollectedBgm {
  file: string
  entry: string
  duration: number
}

interface SubtitleCueWithShot extends SubtitleCue {
  shotIndex: number
}

interface CollectedMedia {
  clips: Clip[]
  voices: CollectedVoice[]
  bgm: CollectedBgm | null
  srtText: string
  srtSource: 'final.srt' | 'generated' | 'none'
  cues: SubtitleCueWithShot[]
  storyboardCsv: string
  storyboardMd: string
  warnings: string[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function safeFileInside(dir: string, rel: string | undefined): string | null {
  if (typeof rel !== 'string' || rel.trim() === '') return null
  const abs = containedPath(dir, ...rel.replace(/\\/g, '/').split('/').filter(s => s !== ''))
  if (abs === null) return null
  try {
    if (!existsSync(abs) || !statSync(abs).isFile() || statSync(abs).size === 0) return null
  } catch {
    return null
  }
  return abs
}

/** 解析 SRT 文本成 cue 列表；任何畸形块跳过，不抛。 */
function parseSrtCues(text: string): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = []
  const secOf = (stamp: string): number => {
    const m = /^(\d+):(\d+):(\d+)[,.](\d+)$/.exec(stamp.trim())
    if (!m) return NaN
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0').slice(0, 3)) / 1000
  }
  for (const block of String(text ?? '').replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l !== '')
    if (lines.length === 0) continue
    let at = 0
    if (/^\d+$/.test(lines[0])) at = 1
    const timing = lines[at]
    if (timing === undefined) continue
    const m = /^(.+?)\s*-->\s*(.+?)(?:\s+.*)?$/.exec(timing)
    if (!m) continue
    const start = secOf(m[1])
    const end = secOf(m[2])
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    const body = lines.slice(at + 1).join('\n').trim()
    if (body !== '') out.push({ start, end, text: body })
  }
  return out
}

function csvCell(value: unknown): string {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function mdCell(value: unknown): string {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
}

function formatTimecode(seconds: number, fps = 30): string {
  const totalFrames = Math.max(0, Math.round(seconds * fps))
  const ff = totalFrames % fps
  const totalSec = Math.floor(totalFrames / fps)
  const ss = totalSec % 60
  const mm = Math.floor(totalSec / 60) % 60
  const hh = Math.floor(totalSec / 3600)
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`
}

/**
 * 收集已通过镜头的视频、配音、BGM、字幕与分镜表。
 *
 * 口径：只收 review_status==='approved' 的镜头（未审/打回的素材不应进入交付工程）；
 * 每个镜头取 approved_version_id 指向的版本，缺指针时回落到最后一个成功版本。
 */
async function collectMedia(dramaId: string, task: DramaTask, dir: string): Promise<{ ok: true; media: CollectedMedia } | { ok: false; status: number; error: string }> {
  const warnings: string[] = []
  const shots = task.shots || task.storyboard?.shots || []
  const shotByIndex = new Map<number, DramaShot>(shots.map(s => [s.shot_index, s]))
  const results = [...(task.video_results || [])].sort((a, b) => a.shot_index - b.shot_index)

  const clips: Clip[] = []
  for (const vr of results) {
    if (vr.review_status !== 'approved') continue
    const approved = vr.approved_version_id ? vr.versions.find(v => v.id === vr.approved_version_id) : undefined
    const version = approved && approved.status === 'completed' && approved.file
      ? approved
      : [...vr.versions].reverse().find(v => v.status === 'completed' && v.file)
    if (!version || !version.file) {
      warnings.push(`镜头 ${vr.shot_index} 已通过但没有可用的成功版本，已跳过`)
      continue
    }
    const abs = safeFileInside(dir, basename(version.file))
    if (abs === null) {
      warnings.push(`镜头 ${vr.shot_index} 的视频文件不存在或为空（${basename(version.file)}），已跳过`)
      continue
    }
    const shot = shotByIndex.get(vr.shot_index)
    const probe = await probeMedia(abs)
    const duration = probe.ok && probe.duration > 0
      ? probe.duration
      : (version.duration > 0 ? version.duration : (shot?.duration_sec ?? task.shot_duration ?? 5))
    const index = clips.length + 1
    clips.push({
      shotIndex: vr.shot_index,
      shotId: shot?.shot_id || `SHOT-${vr.shot_index}`,
      shot,
      version,
      file: abs,
      entry: `素材/镜头${pad2(index)}.mp4`,
      duration: Math.max(0.04, duration),
      width: probe.ok ? probe.width : 0,
      height: probe.ok ? probe.height : 0,
      hasAudio: probe.ok ? probe.hasAudio : false,
    })
  }

  if (clips.length === 0) {
    return {
      ok: false,
      status: 400,
      error: '没有已通过审核的镜头视频可导出：请先在「成片区」通过至少一个镜头。' + (warnings.length > 0 ? `（${warnings.join('；')}）` : ''),
    }
  }

  // 配音：按镜头时间轴定位（与成片合成相同的累计起点口径）
  const voices: CollectedVoice[] = []
  let cursor = 0
  for (const clip of clips) {
    const shot = clip.shot
    const audioRel = shot?.audio_file && String(shot.audio_file).trim() !== ''
      ? String(shot.audio_file)
      : `voice-${clip.shotIndex}.wav`
    const abs = safeFileInside(dir, audioRel)
    if (abs !== null) {
      const probe = await probeMedia(abs)
      const entry = `素材/配音/${basename(abs)}`
      if (voices.some(v => v.entry === entry)) {
        warnings.push(`配音文件名重复：${basename(abs)}（仅保留首个）`)
      } else {
        voices.push({
          shotIndex: clip.shotIndex,
          file: abs,
          entry,
          duration: probe.ok && probe.duration > 0 ? probe.duration : Math.min(clip.duration, 10),
          offset: cursor,
        })
      }
    } else if (String(shot?.dialogue ?? '').trim() !== '') {
      warnings.push(`镜头 ${clip.shotIndex} 有台词但未找到配音文件（已按无声导出）`)
    }
    cursor += clip.duration
  }

  // BGM：任务设置里引用的文件
  let bgm: CollectedBgm | null = null
  if (typeof task.bgm_file === 'string' && task.bgm_file.trim() !== '') {
    const abs = safeFileInside(dir, task.bgm_file)
    if (abs !== null) {
      const probe = await probeMedia(abs)
      bgm = {
        file: abs,
        entry: `素材/BGM/${basename(abs)}`,
        duration: probe.ok && probe.duration > 0 ? probe.duration : cursor,
      }
    } else {
      warnings.push(`BGM 文件不存在（${task.bgm_file}），已跳过`)
    }
  }

  // 字幕：优先用成片同步落盘的 final.srt，没有就从台词生成一份
  let srtText = ''
  let srtSource: CollectedMedia['srtSource'] = 'none'
  const finalSrt = safeFileInside(dir, 'final.srt')
  let cues: SubtitleCueWithShot[] = []
  if (finalSrt !== null) {
    try {
      const raw = readFileSync(finalSrt, 'utf8')
      const parsed = parseSrtCues(raw)
      if (parsed.length > 0) {
        srtText = raw
        srtSource = 'final.srt'
        cues = parsed.map((c, i) => ({ ...c, shotIndex: clips[Math.min(i, clips.length - 1)].shotIndex }))
      } else {
        warnings.push('final.srt 存在但没有解析到字幕块，已按台词重新生成')
      }
    } catch (e) {
      warnings.push(`final.srt 读取失败（${e instanceof Error ? e.message : String(e)}），已按台词重新生成`)
    }
  }
  if (srtSource === 'none') {
    let cursorSec = 0
    const gen: SubtitleCueWithShot[] = []
    for (const clip of clips) {
      const text = String(clip.shot?.dialogue ?? '').trim()
      if (text !== '') {
        const start = cursorSec + Math.min(0.2, clip.duration * 0.1)
        let end = cursorSec + clip.duration
        const voice = voices.find(v => v.shotIndex === clip.shotIndex)
        if (voice && voice.duration > 0) end = Math.min(end, cursorSec + voice.duration)
        if (end - start < 0.3) end = Math.min(cursorSec + clip.duration, start + 0.3)
        if (end > start) gen.push({ shotIndex: clip.shotIndex, start, end, text })
      }
      cursorSec += clip.duration
    }
    if (gen.length > 0) {
      cues = gen
      srtText = buildSrt(gen)
      srtSource = 'generated'
    } else {
      warnings.push('没有台词可生成字幕，导出包内不含 字幕.srt')
    }
  }

  // 分镜表（CSV + Markdown）：只列进入交付包的已通过镜头
  const csvHead = ['镜号', '镜头ID', '场景', '动作', '景别', '运镜', '台词', '时长秒', '版本', '视频文件', '配音文件']
  const csvRows = clips.map(clip => {
    const shot = clip.shot
    const voice = voices.find(v => v.shotIndex === clip.shotIndex)
    return [
      clip.shotIndex,
      clip.shotId,
      shot?.scene_desc ?? '',
      shot?.action ?? '',
      shot?.camera ?? '',
      shot?.camera_movement?.type ?? '',
      shot?.dialogue ?? '',
      Number(clip.duration.toFixed(3)),
      clip.version.id,
      clip.entry,
      voice ? voice.entry : '',
    ].map(csvCell).join(',')
  })
  const storyboardCsv = '\ufeff' + [csvHead.map(csvCell).join(','), ...csvRows].join('\r\n') + '\r\n'
  const mdLines = [
    `# 分镜表 · ${task.drama_id}`,
    '',
    `- 导出的已通过镜头：${clips.length}`,
    `- 合成时长：${clips.reduce((n, c) => n + c.duration, 0).toFixed(2)} 秒`,
    `- 字幕来源：${srtSource === 'final.srt' ? 'final.srt' : srtSource === 'generated' ? '按台词生成' : '无'}`,
    '',
    '| 镜号 | 镜头ID | 场景 | 动作 | 景别 | 运镜 | 台词 | 时长秒 | 版本 | 视频文件 | 配音文件 |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...clips.map(clip => {
      const shot = clip.shot
      const voice = voices.find(v => v.shotIndex === clip.shotIndex)
      return '| ' + [
        clip.shotIndex,
        clip.shotId,
        shot?.scene_desc ?? '',
        shot?.action ?? '',
        shot?.camera ?? '',
        shot?.camera_movement?.type ?? '',
        shot?.dialogue ?? '',
        clip.duration.toFixed(2),
        clip.version.id,
        clip.entry,
        voice ? voice.entry : '',
      ].map(mdCell).join(' | ') + ' |'
    }),
    '',
  ]
  const storyboardMd = mdLines.join('\n')

  return {
    ok: true,
    media: { clips, voices, bgm, srtText, srtSource, cues, storyboardCsv, storyboardMd, warnings },
  }
}

// ─── 最小 ZIP 写入器 ────────────────────────────────────────────────────────

// CRC32 查表（IEEE 802.3 多项式 0xEDB88320）。自己算，避免依赖 Node 版本的 zlib.crc32。
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

interface ZipSource {
  name: string
  data: Uint8Array
  /** 文本类条目允许 deflate；媒体文件已是压缩格式，store 更省 CPU。 */
  compress?: boolean
}

function dosTimeDate(d: Date): { time: number; date: number } {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f)
  const date = (((Math.max(1980, d.getFullYear()) - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f)
  return { time, date }
}

/** 写一个标准 ZIP（store / deflate，UTF-8 文件名，无 zip64 —— 交付包远小于 4GB）。 */
function buildZip(entries: ZipSource[], now = new Date()): Buffer {
  const { time, date } = dosTimeDate(now)
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
    const checksum = crc32(raw)
    let method = 0
    let body: Buffer = raw
    if (entry.compress === true) {
      try {
        const deflated = deflateRawSync(raw)
        if (deflated.length < raw.length) { method = 8; body = Buffer.from(deflated) }
      } catch { /* 压缩失败就退回 store */ }
    }

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)            // version needed to extract
    local.writeUInt16LE(0x0800, 6)        // general purpose flag: UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(body.length, 18)  // compressed size
    local.writeUInt32LE(raw.length, 22)   // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)            // extra length
    chunks.push(local, nameBuf, body)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)               // version made by
    cd.writeUInt16LE(20, 6)               // version needed
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt16LE(time, 12)
    cd.writeUInt16LE(date, 14)
    cd.writeUInt32LE(checksum, 16)
    cd.writeUInt32LE(body.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30)               // extra
    cd.writeUInt16LE(0, 32)               // comment
    cd.writeUInt16LE(0, 34)               // disk number start
    cd.writeUInt16LE(0, 36)               // internal attrs
    cd.writeUInt32LE(0, 38)               // external attrs
    cd.writeUInt32LE(offset, 42)          // local header offset
    central.push(cd, nameBuf)

    offset += local.length + nameBuf.length + body.length
  }

  const centralBuf = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)                // disk number
  eocd.writeUInt16LE(0, 6)                // disk with central directory
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)               // comment length
  return Buffer.concat([...chunks, centralBuf, eocd])
}

function isTextEntry(name: string): boolean {
  return /\.(json|csv|md|srt|txt|edl)$/i.test(name)
}

function asZipSource(name: string, data: string | Uint8Array): ZipSource {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  return { name, data: buf, compress: isTextEntry(name) }
}

// ─── 剪映草稿内容 ───────────────────────────────────────────────────────────

function canvasConfig(ratio: string | undefined): { width: number; height: number; ratio: string } {
  const raw = String(ratio || '').trim()
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(raw)
  if (m) {
    const w = Number(m[1])
    const h = Number(m[2])
    if (w > 0 && h > 0) {
      // 竖屏按短边 1080 定宽，横屏按长边 1920 定宽，与常见短剧/横屏成片一致
      const width = w >= h ? 1920 : 1080
      const height = Math.round(width * h / w / 2) * 2
      return { width, height, ratio: raw }
    }
  }
  return { width: 1080, height: 1920, ratio: '9:16' }
}

const US = 1_000_000

function us(sec: number): number {
  return Math.max(0, Math.round(sec * US))
}

function buildDraftContent(
  task: DramaTask,
  media: CollectedMedia,
  draftId: string,
  now: Date,
  title: string,
): { content: Record<string, unknown>; totalUs: number; draftMeta: Record<string, unknown>; materialBytes: number } {
  const canvas = canvasConfig(task.aspect_ratio)
  const nowUs = now.getTime() * 1000
  const nowSec = Math.round(now.getTime() / 1000)

  const videoMaterials: Array<Record<string, unknown>> = []
  const audioMaterials: Array<Record<string, unknown>> = []
  const textMaterials: Array<Record<string, unknown>> = []
  const videoSegments: Array<Record<string, unknown>> = []
  const voiceSegments: Array<Record<string, unknown>> = []
  const bgmSegments: Array<Record<string, unknown>> = []
  const textSegments: Array<Record<string, unknown>> = []

  let fileBytes = 0
  let cursor = 0
  media.clips.forEach((clip, i) => {
    const idx = i + 1
    const videoId = `mat-video-${idx}`
    fileBytes += statSync(clip.file).size
    videoMaterials.push({
      id: videoId,
      type: 'video',
      path: clip.file,
      material_name: basename(clip.entry),
      duration: us(clip.duration),
      width: clip.width,
      height: clip.height,
      has_audio: clip.hasAudio,
      category_name: 'local',
      crop_ratio: 'free',
      extra_info: `agnes:${task.drama_id}:shot-${clip.shotIndex}`,
      _agnes_relpath: clip.entry,
    })
    videoSegments.push({
      id: `seg-video-${idx}`,
      material_id: videoId,
      source_timerange: { start: 0, duration: us(clip.duration) },
      target_timerange: { start: us(cursor), duration: us(clip.duration) },
      visible: true,
      volume: 1,
      speed: 1,
      extra_material_refs: [],
    })
    cursor += clip.duration
  })
  const totalSec = cursor
  const totalUs = us(totalSec)

  media.voices.forEach((voice, i) => {
    const idx = i + 1
    const audioId = `mat-voice-${idx}`
    fileBytes += statSync(voice.file).size
    const dur = Math.min(voice.duration, Math.max(0.04, totalSec - voice.offset))
    audioMaterials.push({
      id: audioId,
      type: 'audio',
      path: voice.file,
      name: `配音-镜头${voice.shotIndex}`,
      duration: us(voice.duration),
      category_name: 'local',
      _agnes_relpath: voice.entry,
    })
    voiceSegments.push({
      id: `seg-voice-${idx}`,
      material_id: audioId,
      source_timerange: { start: 0, duration: us(Math.max(0.04, dur)) },
      target_timerange: { start: us(voice.offset), duration: us(Math.max(0.04, dur)) },
      visible: true,
      volume: 1,
      speed: 1,
      extra_material_refs: [],
    })
  })

  if (media.bgm !== null) {
    fileBytes += statSync(media.bgm.file).size
    const bgmId = 'mat-bgm-1'
    const bgmDur = Math.max(0.04, Math.min(media.bgm.duration > 0 ? media.bgm.duration : totalSec, totalSec))
    audioMaterials.push({
      id: bgmId,
      type: 'audio',
      path: media.bgm.file,
      name: `BGM-${basename(media.bgm.file)}`,
      duration: us(media.bgm.duration),
      category_name: 'local',
      _agnes_relpath: media.bgm.entry,
    })
    bgmSegments.push({
      id: 'seg-bgm-1',
      material_id: bgmId,
      source_timerange: { start: 0, duration: us(bgmDur) },
      target_timerange: { start: 0, duration: us(bgmDur) },
      visible: true,
      volume: typeof task.bgm_volume === 'number' && Number.isFinite(task.bgm_volume) ? Math.max(0, Math.min(1, task.bgm_volume)) : 0.4,
      speed: 1,
      extra_material_refs: [],
    })
  }

  media.cues.forEach((cue, i) => {
    const idx = i + 1
    const textId = `mat-text-${idx}`
    const start = Math.max(0, Math.min(cue.start, totalSec))
    const end = Math.max(start, Math.min(cue.end, totalSec))
    if (end - start < 0.04) return
    textMaterials.push({
      id: textId,
      type: 'subtitle',
      content: cue.text,
      alignment: 1,
      font_size: 6,
      _agnes_shot: cue.shotIndex,
    })
    textSegments.push({
      id: `seg-text-${idx}`,
      material_id: textId,
      source_timerange: { start: 0, duration: us(end - start) },
      target_timerange: { start: us(start), duration: us(end - start) },
      visible: true,
      volume: 1,
      speed: 1,
      extra_material_refs: [],
    })
  })

  const tracks: Array<Record<string, unknown>> = []
  if (videoSegments.length > 0) tracks.push({ id: 'track-video-1', type: 'video', segments: videoSegments, flag: 0 })
  if (voiceSegments.length > 0) tracks.push({ id: 'track-audio-voice', type: 'audio', segments: voiceSegments, flag: 0 })
  if (bgmSegments.length > 0) tracks.push({ id: 'track-audio-bgm', type: 'audio', segments: bgmSegments, flag: 0 })
  if (textSegments.length > 0) tracks.push({ id: 'track-text-1', type: 'text', segments: textSegments, flag: 0 })

  const platform = {
    app_id: 3704,
    app_source: 'lv',
    os: 'windows',
    os_version: '10.0.19045',
    device_id: '',
    hard_disk_id: '',
    mac_address: '',
    app_version: '5.9.0',
  }

  const content: Record<string, unknown> = {
    canvas_config: canvas,
    color_space: 0,
    config: {
      adjust_max_index: 1,
      export_quality: 2,
      last_export_time: 0,
      relative_path: '',
      allow_sync: true,
      record_audio_last_time: 0,
    },
    cover: null,
    create_time: nowSec,
    duration: totalUs,
    extra_info: `agnes-studio:${task.drama_id}`,
    fps: 30,
    free_render_index_mode_on: false,
    id: draftId,
    is_drop_frame_timecode: false,
    keyframe_graph_list: [],
    keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
    last_modified_platform: platform,
    materials: {
      videos: videoMaterials,
      audios: audioMaterials,
      texts: textMaterials,
      bgms: [],
      effects: [],
      filters: [],
      stickers: [],
      canvas: [],
      audio_effects: [],
      audio_fades: [],
      transitions: [],
      video_effects: [],
      placeholders: [],
      speeds: [],
      sound_channel_mappings: [],
      material_animations: [],
      green_screens: [],
      reverses: [],
      chromas: [],
      images: [],
    },
    platform,
    relations: [],
    render_index_track_mode_on: true,
    retouch_cover: null,
    source: 'default',
    static_cover_image_path: '',
    time_marks: null,
    tracks,
    update_time: nowSec,
    version: 360000,
    // ── 1.4.0 扩展字段（剪映不认识会忽略；人要能一眼看出这是 beta 导出）──
    _agnes_beta: true,
    _agnes_note: `${JIANYING_NOTE}。素材 path 为导出机器上的绝对路径，移动后需在剪映里重新链接；zip 内相对位置见 _agnes_relpath。`,
  }

  const draftMeta: Record<string, unknown> = {
    draft_id: draftId,
    draft_name: title,
    draft_root_path: '',
    draft_fold_path: '',
    draft_timeline_materials_size: fileBytes,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: totalUs,
    draft_removable_storage_device: '',
    draft_materials: [
      {
        type: 0,
        value: media.clips.map((clip, i) => ({
          id: draftId,
          metetype: 'video',
          file_Path: clip.file,
          material_name: basename(clip.entry),
          duration: us(clip.duration),
          import_time: nowUs,
          sort_index: i,
        })),
      },
    ],
    draft_materials_copied_info: [],
    draft_cover: '',
    draft_is_ai_shorts: false,
    draft_new_version: '',
    draft_type: '',
    draft_is_invisible: false,
    _agnes_beta: true,
    _agnes_note: `${JIANYING_NOTE}。`,
  }

  return { content, totalUs, draftMeta, materialBytes: fileBytes }
}

// ─── 公共导出辅助 ───────────────────────────────────────────────────────────

function titleFor(task: DramaTask): string {
  const raw = String(task.prompt || '').trim()
  const short = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw
  return `短剧 ${task.drama_id}${short !== '' ? ` · ${short}` : ''}`
}

function readmeFor(kind: ExportKind, task: DramaTask, media: CollectedMedia, draftId: string): string {
  const lines = [
    `# ${kind === 'draft' ? '剪映草稿包（beta）' : '剪辑素材包'} · 短剧 ${task.drama_id}`,
    '',
    kind === 'draft'
      ? `> ${JIANYING_NOTE}。导入后可能需要按你的剪映版本手动调整时间线与素材链接。`
      : '> 本包不依赖剪映版本：素材、字幕、分镜表与 EDL/CSV 时间线都在这里，可导入任意 NLE。',
    '',
    `- 已通过镜头：${media.clips.length} 个`,
    `- 字幕：${media.srtSource === 'final.srt' ? '来自成片 final.srt' : media.srtSource === 'generated' ? '按台词生成' : '无'}`,
    `- 配音：${media.voices.length} 条${media.bgm !== null ? '；BGM 1 条' : ''}`,
    '',
    '## 目录',
    kind === 'draft'
      ? '- `draft_content.json` / `draft_meta_info.json`：剪映草稿（beta），素材 `path` 指向导出机器绝对路径，另带 `_agnes_relpath`'
      : '- `时间线.edl`（CMX3600，30fps 非丢帧）/ `时间线.csv`：与素材顺序一致的时间线',
    '- `素材/镜头XX.mp4`：各已通过镜头的成片',
    '- `素材/配音/`：逐镜配音 wav（若已配音）',
    '- `素材/BGM/`：BGM（若任务里设置了 bgm_file）',
    '- `素材/字幕.srt`（草稿包）/ `字幕.srt`（素材包）',
    '- `素材/分镜表.csv` / `素材/分镜表.md`（草稿包）或 `分镜表.csv` / `分镜表.md`（素材包）',
    '',
  ]
  if (kind === 'draft') {
    lines.push(
      '## 导入提示（beta，需实测）',
      '1. 将压缩包解压为以草稿 ID 命名的目录，放入剪映的草稿目录（例如 Windows 常见为 `%LOCALAPPDATA%\\JianyingPro\\User Data\\Projects\\com.lveditor.draft\\<draft_id>`，macOS 路径随版本不同）。',
      `2. 用剪映 11.9.1+ 打开；若素材离线，按文件名在 \`素材/\` 目录里重新链接。`,
      `3. 草稿 ID：${draftId}。`,
      '',
    )
  }
  if (media.warnings.length > 0) {
    lines.push('## 导出提示', ...media.warnings.map(w => `- ${w}`), '')
  }
  return lines.join('\n')
}

function edlFor(task: DramaTask, media: CollectedMedia): string {
  const lines: string[] = [
    `TITLE: ${task.drama_id}`,
    'FCM: NON-DROP FRAME',
    '',
  ]
  let cursor = 0
  media.clips.forEach((clip, i) => {
    const n = String(i + 1).padStart(3, '0')
    const srcIn = '00:00:00:00'
    const srcOut = formatTimecode(clip.duration)
    const recIn = formatTimecode(cursor)
    const recOut = formatTimecode(cursor + clip.duration)
    lines.push(`${n}  AX       V     C        ${srcIn} ${srcOut} ${recIn} ${recOut}`)
    lines.push(`* FROM CLIP NAME: ${basename(clip.entry)}`)
    lines.push('')
    cursor += clip.duration
  })
  return lines.join('\n')
}

function timelineCsvFor(task: DramaTask, media: CollectedMedia): string {
  const head = ['镜号', '镜头ID', '源文件', '起始秒', '结束秒', '时长秒', '台词', '配音文件']
  let cursor = 0
  const rows = media.clips.map(clip => {
    const voice = media.voices.find(v => v.shotIndex === clip.shotIndex)
    const row = [
      clip.shotIndex,
      clip.shotId,
      clip.entry,
      cursor.toFixed(3),
      (cursor + clip.duration).toFixed(3),
      clip.duration.toFixed(3),
      clip.shot?.dialogue ?? '',
      voice ? voice.entry : '',
    ].map(csvCell).join(',')
    cursor += clip.duration
    return row
  })
  return '\ufeff' + [head.map(csvCell).join(','), ...rows].join('\r\n') + '\r\n'
}

async function writeExport(
  dramaId: unknown,
  kind: ExportKind,
): Promise<ExportOutcome> {
  const loaded = loadDrama(dramaId)
  if (!loaded.ok) return loaded
  const { task, dir } = loaded
  const collected = await collectMedia(String(dramaId), task, dir)
  if (!collected.ok) return collected
  const media = collected.media

  const filename = kind === 'draft' ? 'jianying-draft.zip' : 'clip-pack.zip'
  const deliveryDir = containedPath(dir, 'delivery')
  const outAbs = containedPath(dir, 'delivery', filename)
  if (deliveryDir === null || outAbs === null) return { ok: false, status: 400, error: '导出路径越界' }
  mkdirSync(deliveryDir, { recursive: true })

  const now = new Date()
  const draftId = `AGR${now.getTime().toString(36).toUpperCase()}${randomUUID().slice(0, 6).toUpperCase()}`
  const title = titleFor(task)
  const entries: ZipSource[] = []

  if (kind === 'draft') {
    const built = buildDraftContent(task, media, draftId, now, title)
    entries.push(asZipSource('draft_content.json', JSON.stringify(built.content, null, 2)))
    entries.push(asZipSource('draft_meta_info.json', JSON.stringify(built.draftMeta, null, 2)))
    entries.push(asZipSource('README.txt', readmeFor(kind, task, media, draftId)))
  } else {
    entries.push(asZipSource('README.txt', readmeFor(kind, task, media, draftId)))
  }

  for (const clip of media.clips) {
    entries.push(asZipSource(clip.entry, readFileSync(clip.file)))
  }
  for (const voice of media.voices) {
    entries.push(asZipSource(voice.entry, readFileSync(voice.file)))
  }
  if (media.bgm !== null) entries.push(asZipSource(media.bgm.entry, readFileSync(media.bgm.file)))

  if (kind === 'draft') {
    if (media.srtText !== '') entries.push(asZipSource('素材/字幕.srt', media.srtText))
    entries.push(asZipSource('素材/分镜表.csv', media.storyboardCsv))
    entries.push(asZipSource('素材/分镜表.md', media.storyboardMd))
  } else {
    if (media.srtText !== '') entries.push(asZipSource('字幕.srt', media.srtText))
    entries.push(asZipSource('分镜表.csv', media.storyboardCsv))
    entries.push(asZipSource('分镜表.md', media.storyboardMd))
    entries.push(asZipSource('时间线.edl', edlFor(task, media)))
    entries.push(asZipSource('时间线.csv', timelineCsvFor(task, media)))
    const finalAbs = safeFileInside(dir, 'final.mp4')
    if (finalAbs !== null) entries.push(asZipSource('成片/final.mp4', readFileSync(finalAbs)))
  }

  let zip: Buffer
  try {
    zip = buildZip(entries, now)
    writeFileSync(outAbs, zip)
  } catch (e) {
    return { ok: false, status: 500, error: `导出包写入失败：${e instanceof Error ? e.message : String(e)}` }
  }

  return {
    ok: true,
    kind,
    filename,
    rel: `dramas/${String(dramaId)}/delivery/${filename}`,
    url: `/agnes-studio/api/media/${String(dramaId)}/delivery/${filename}`,
    bytes: zip.length,
    shots: media.clips.length,
    entries: entries.map(e => e.name),
    warnings: media.warnings,
    beta: kind === 'draft',
    note: JIANYING_NOTE,
  }
}

/**
 * 导出剪映草稿包（beta）到 `dramas/<id>/delivery/jianying-draft.zip`。
 * 任务不存在返回 404 形状；没有已通过镜头返回 400。
 */
export async function exportJianyingDraft(dramaId: unknown): Promise<ExportOutcome> {
  return writeExport(dramaId, 'draft')
}

/**
 * 导出与剪映版本无关的剪辑素材包到 `dramas/<id>/delivery/clip-pack.zip`。
 */
export async function exportClipPack(dramaId: unknown): Promise<ExportOutcome> {
  return writeExport(dramaId, 'clip-pack')
}
