/**
 * 1.4.0 D8 · 剧本/分镜交换（宿主）。
 *
 * 导出（只读 task.json，绝不改五份 Markdown）：
 *   - csv    ：UTF-8 BOM 镜头表（镜号、场次、动作、对白、时长、seed、审核状态、视频相对路径）
 *   - edl    ：CMX3600 文本（25fps，短 ASCII reel 名；EDL 对中文注释支持有限，仅写 ASCII 注释）
 *   - fcpxml ：基础 FCPXML（asset-clip、25fps 帧率时基、asset 带本地 src；**尚未在剪辑软件实机验证**，
 *              已在 scripts/validate-formats.mjs 用 OpenTimelineIO fcpx_xml 适配器回读校验）
 * 导入（纯 TS 解析，不引第三方库）：
 *   - fountain：标题页 / 场景标题 / 动作 / 对白 / 转场
 *   - fdx     ：Final Draft XML（按 Paragraph Type 映射）
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { containedPath, isSafeId } from './http-guard.js'
import { dataRoot } from './ffmpeg.js'

export class ExchangeError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'ExchangeError'
    this.status = status
  }
}

export type ExchangeExportFormat = 'csv' | 'edl' | 'fcpxml'
export type ExchangeImportFormat = 'fountain' | 'fdx'

export interface ExchangeExportResult {
  ok: true
  filename: string
  content: string
}

export interface ExchangeScene {
  heading: string
  action: string
  dialogue: string
}

export interface ExchangeImportResult {
  ok: true
  scenes: ExchangeScene[]
  title?: string
}

// ── 短剧任务读取 ─────────────────────────────────────────────────────────

interface RawShot {
  shot_index?: number
  shot_id?: string
  source_scene?: string
  action?: string
  scene_desc?: string
  dialogue?: string
  duration_sec?: number
  seed?: number
  raw?: Record<string, string>
}

interface RawVersion {
  id?: string
  file?: string
  status?: string
}

interface RawVideoResult {
  shot_index?: number
  shot_id?: string
  review_status?: string
  approved_version_id?: string
  versions?: RawVersion[]
}

interface RawDramaTask {
  drama_id?: string
  prompt?: string
  status?: string
  shot_duration?: number
  global_seed?: number
  shots?: RawShot[]
  storyboard?: { shots?: RawShot[] }
  video_results?: RawVideoResult[]
}

function loadDramaTask(dramaId: string): RawDramaTask {
  const root = join(dataRoot(), 'dramas')
  const file = containedPath(root, dramaId, 'task.json')
  if (file === null) throw new ExchangeError('drama_id 不合法', 400)
  if (!existsSync(file)) throw new ExchangeError(`短剧任务不存在：${dramaId}`, 404)
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ExchangeError('短剧任务文件格式不正确', 500)
    }
    return raw as RawDramaTask
  } catch (error) {
    if (error instanceof ExchangeError) throw error
    throw new ExchangeError('短剧任务文件无法解析', 500)
  }
}

interface ShotRow {
  index: string
  scene: string
  action: string
  dialogue: string
  seconds: number
  seed: string
  review: string
  videoRel: string
  /** 导出机器上的绝对路径（用于 FCPXML 的 file:// src）；没有视频文件时为空串。 */
  videoAbs: string
  clipName: string
}

const REVIEW_LABELS: Record<string, string> = {
  approved: '通过',
  rework: '需重做',
  skipped: '跳过',
  pending: '待审',
}

function reviewLabel(value: unknown): string {
  if (typeof value !== 'string' || value === '') return REVIEW_LABELS.pending!
  return REVIEW_LABELS[value] ?? value
}

function toSeconds(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  return fallback > 0 && Number.isFinite(fallback) ? fallback : 0
}

function formatSeconds(value: number): string {
  return String(Math.round(value * 1000) / 1000)
}

function asciiClipName(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48)
  return cleaned === '' ? fallback : cleaned
}

function sanitizeVersionFile(file: unknown): string | null {
  if (typeof file !== 'string') return null
  const value = file.replace(/\\/g, '/').trim()
  if (value === '' || value.includes('..')) return null
  const base = value.split('/').pop()
  return base === undefined || base === '' ? null : base
}

function collectRows(task: RawDramaTask, dramaId: string): ShotRow[] {
  const shots = Array.isArray(task.shots)
    ? task.shots
    : Array.isArray(task.storyboard?.shots)
      ? task.storyboard.shots
      : []
  const results = Array.isArray(task.video_results) ? task.video_results : []
  const defDuration = typeof task.shot_duration === 'number' ? task.shot_duration : 0
  return shots.map((shot, i) => {
    const indexNumber = typeof shot.shot_index === 'number' ? shot.shot_index : i + 1
    const result = results.find(item => item.shot_index === indexNumber)
      ?? (shot.shot_id !== undefined ? results.find(item => item.shot_id === shot.shot_id) : undefined)
    let file: string | null = null
    if (result !== undefined && Array.isArray(result.versions)) {
      const approved = result.approved_version_id !== undefined
        ? result.versions.find(v => v.id === result.approved_version_id)
        : undefined
      const approvedFile = sanitizeVersionFile(approved?.file)
      if (approvedFile !== null) {
        file = approvedFile
      } else {
        for (let k = result.versions.length - 1; k >= 0; k -= 1) {
          const version = result.versions[k]!
          if (version.status !== undefined && version.status !== 'completed') continue
          const candidate = sanitizeVersionFile(version.file)
          if (candidate !== null) { file = candidate; break }
        }
      }
    }
    const seed = shot.seed !== undefined ? shot.seed : task.global_seed
    const duration = toSeconds(shot.duration_sec, defDuration)
    const shotLabel = typeof shot.shot_id === 'string' && shot.shot_id.trim() !== ''
      ? shot.shot_id.trim()
      : String(indexNumber)
    return {
      index: shotLabel,
      scene: typeof shot.source_scene === 'string' ? shot.source_scene : '',
      action: typeof shot.action === 'string' && shot.action !== '' ? shot.action : (shot.scene_desc ?? ''),
      dialogue: typeof shot.dialogue === 'string' ? shot.dialogue : '',
      seconds: duration,
      seed: seed !== undefined && seed !== null ? String(seed) : '',
      review: reviewLabel(result?.review_status),
      videoRel: file !== null ? `dramas/${dramaId}/${file}` : '',
      videoAbs: file !== null ? join(dataRoot(), 'dramas', dramaId, file) : '',
      clipName: asciiClipName(shotLabel, `SHOT_${indexNumber}`),
    }
  })
}

// ── CSV ──────────────────────────────────────────────────────────────────

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

function buildCsv(rows: ShotRow[]): string {
  const header = ['镜号', '场次', '动作', '对白', '时长', 'seed', '审核状态', '视频相对路径']
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) {
    lines.push([
      row.index, row.scene, row.action, row.dialogue, formatSeconds(row.seconds), row.seed, row.review, row.videoRel,
    ].map(csvCell).join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

// ── EDL（CMX3600，25fps）─────────────────────────────────────────────────

const FPS = 25

function timecode(frames: number): string {
  const f = Math.max(0, Math.round(frames))
  const totalSeconds = Math.floor(f / FPS)
  const ff = f % FPS
  const ss = totalSeconds % 60
  const mm = Math.floor(totalSeconds / 60) % 60
  const hh = Math.floor(totalSeconds / 3600) % 100
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`
}

function reelName(index: number): string {
  const digits = String(index).replace(/[^0-9]/g, '').slice(0, 5) || '0'
  return `R${digits.padStart(3, '0')}`.slice(0, 8)
}

function buildEdl(rows: ShotRow[], dramaId: string): string {
  const lines: string[] = []
  lines.push(`TITLE: ${asciiClipName(`DRAMA_${dramaId}`, 'DRAMA').toUpperCase()}`)
  lines.push('FCM: NON-DROP FRAME')
  lines.push('')
  // CMX3600 的注释行对非 ASCII 支持因软件而异；这里只用 ASCII，中文正文走 CSV 导出。
  // 注意：注释只能跟在事件行之后（OTIO/部分 NLE 不接受第一个事件之前的独立注释）。
  let recordFrame = 0
  rows.forEach((row, i) => {
    const frames = Math.max(1, Math.round(row.seconds * FPS))
    const eventNo = String(i + 1).padStart(3, '0')
    const reel = reelName(i + 1)
    const srcIn = timecode(0)
    const srcOut = timecode(frames)
    const recIn = timecode(recordFrame)
    const recOut = timecode(recordFrame + frames)
    lines.push(`${eventNo}  ${reel.padEnd(8)} ${'V'.padEnd(5)} ${'C'.padEnd(8)} ${srcIn} ${srcOut} ${recIn} ${recOut}`)
    lines.push(`* FROM CLIP NAME: ${row.clipName}`)
    if (row.videoRel !== '' && /^[\x20-\x7e]+$/.test(row.videoRel)) {
      const source = row.videoRel.replace(/[^A-Za-z0-9_./-]/g, '_')
      lines.push(`* SOURCE FILE: ${source}`)
      // FROM FILE 是通用 EDL 媒体链接注释，OpenTimelineIO 的 cmx_3600 适配器靠它建 media reference
      lines.push(`* FROM FILE: ${source}`)
    }
    recordFrame += frames
  })
  return `${lines.join('\r\n')}\r\n`
}

// ── FCPXML（基础，25fps，未实机验证）────────────────────────────────────

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function fcpxDuration(frames: number): string {
  return frames === 0 ? '0s' : `${frames}/${FPS}s`
}

function buildFcpxml(rows: ShotRow[], dramaId: string): string {
  const lines: string[] = []
  lines.push('<?xml version="1.0" encoding="UTF-8"?>')
  lines.push('<!DOCTYPE fcpxml>')
  lines.push('<!-- 基础 FCPXML 导出（25fps 时基）：未在 Final Cut Pro / DaVinci Resolve 实机验证，导入前请先备份工程。已通过 OpenTimelineIO fcpx_xml 适配器回读校验。 -->')
  lines.push('<fcpxml version="1.9">')
  lines.push('  <resources>')
  lines.push('    <format id="r1" name="FFVideoFormat1080p25" frameDuration="1/25s" width="1920" height="1080" colorSpace="1-1-1 (Rec. 709)"/>')
  rows.forEach((row, i) => {
    const frames = Math.max(1, Math.round(row.seconds * FPS))
    const src = row.videoAbs !== '' ? ` src="${xmlEscape(pathToFileURL(row.videoAbs).href)}"` : ''
    lines.push(`    <asset id="r${i + 2}" name="${xmlEscape(row.clipName)}" start="0s" duration="${fcpxDuration(frames)}" hasVideo="1" format="r1"${src}/>`)
  })
  lines.push('  </resources>')
  lines.push('  <library>')
  lines.push(`    <event name="${xmlEscape(`短剧 ${dramaId}`)}">`)
  lines.push(`      <project name="${xmlEscape(`短剧 ${dramaId}`)}">`)
  const totalFrames = rows.reduce((sum, row) => sum + Math.max(1, Math.round(row.seconds * FPS)), 0)
  lines.push(`        <sequence format="r1" duration="${fcpxDuration(totalFrames)}" tcStart="0s" tcFormat="NDF">`)
  lines.push('          <spine>')
  let offset = 0
  rows.forEach((row, i) => {
    const frames = Math.max(1, Math.round(row.seconds * FPS))
    lines.push(`            <asset-clip ref="r${i + 2}" offset="${fcpxDuration(offset)}" name="${xmlEscape(row.clipName)}" start="0s" duration="${fcpxDuration(frames)}" tcFormat="NDF"/>`)
    offset += frames
  })
  lines.push('          </spine>')
  lines.push('        </sequence>')
  lines.push('      </project>')
  lines.push('    </event>')
  lines.push('  </library>')
  lines.push('</fcpxml>')
  return `${lines.join('\n')}\n`
}

/**
 * 导出短剧任务：csv / edl / fcpxml。
 * 任务不存在抛 404；drama_id 非法或格式不支持抛 400。
 */
export function exportDramaExchange(dramaId: unknown, format: unknown): ExchangeExportResult {
  if (!isSafeId(dramaId)) throw new ExchangeError('drama_id 不合法', 400)
  if (format !== 'csv' && format !== 'edl' && format !== 'fcpxml') {
    throw new ExchangeError('format 只能是 csv / edl / fcpxml', 400)
  }
  const task = loadDramaTask(dramaId)
  const rows = collectRows(task, dramaId)
  const base = asciiClipName(dramaId, 'drama')
  if (format === 'csv') {
    return { ok: true, filename: `drama-${base}-shots.csv`, content: buildCsv(rows) }
  }
  if (format === 'edl') {
    return { ok: true, filename: `drama-${base}-shots.edl`, content: buildEdl(rows, dramaId) }
  }
  return { ok: true, filename: `drama-${base}-shots.fcpxml`, content: buildFcpxml(rows, dramaId) }
}

// ── Fountain 解析 ────────────────────────────────────────────────────────

const TITLE_PAGE_KEYS = new Set([
  'title', 'author', 'authors', 'credit', 'source', 'notes', 'draft date', 'date',
  'contact', 'copyright', 'revision', 'status', 'format',
])

function isFountainSceneHeading(line: string): boolean {
  if (/^\.(?!\.)/.test(line)) return true
  return /^(INT\.|EXT\.|EST\.|INT\.\/EXT\.|INT\/EXT|EXT\/INT|I\/E\.?|I\/E\s)/i.test(line)
}

function isFountainTransition(line: string): boolean {
  if (line.startsWith('>')) return true
  return /^[A-Z0-9 .'()&-]+TO:$/.test(line)
}

function isFountainCharacterCue(line: string): boolean {
  if (line.startsWith('@')) return true
  const stripped = line.replace(/\(.*?\)/g, '').trim()
  if (stripped === '' || stripped.length > 40) return false
  if (/[.!?。！？]$/.test(stripped)) return false
  if (/[a-z]/.test(stripped)) return false
  return /[A-Z]/.test(stripped)
}

function finalizeScenes(
  raw: Array<{ heading: string; action: string[]; dialogue: string[] }>,
  formatLabel: string,
): ExchangeScene[] {
  const scenes = raw
    .map(scene => ({
      heading: scene.heading.trim(),
      action: scene.action.join('\n').trim(),
      dialogue: scene.dialogue.join('\n').trim(),
    }))
    .filter(scene => scene.heading !== '' || scene.action !== '' || scene.dialogue !== '')
  if (scenes.length === 0) {
    throw new ExchangeError(`${formatLabel} 解析失败：没有读到场景标题或正文`, 400)
  }
  return scenes
}

/** 解析 Fountain 剧本 → `{title?, scenes}`；无有效内容抛 400 可读错误。 */
export function parseFountainScript(text: string): { title?: string; scenes: ExchangeScene[] } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = cleaned.split('\n')
  const titlePage: Record<string, string> = {}
  let bodyStart = 0

  let p = 0
  while (p < lines.length && lines[p]!.trim() === '') p += 1
  const firstMatch = p < lines.length ? /^([A-Za-z][A-Za-z0-9 _-]*):\s*(.*)$/.exec(lines[p]!.trim()) : null
  if (firstMatch !== null && TITLE_PAGE_KEYS.has(firstMatch[1]!.toLowerCase())) {
    let q = p
    let ended = false
    while (q < lines.length) {
      const line = lines[q]!
      const trimmed = line.trim()
      if (trimmed === '') {
        let r = q + 1
        while (r < lines.length && lines[r]!.trim() === '') r += 1
        const nextMatch = r < lines.length ? /^([A-Za-z][A-Za-z0-9 _-]*):\s*(.*)$/.exec(lines[r]!.trim()) : null
        if (nextMatch !== null && TITLE_PAGE_KEYS.has(nextMatch[1]!.toLowerCase())) {
          q = r
          continue
        }
        bodyStart = r
        ended = true
        break
      }
      const match = /^([A-Za-z][A-Za-z0-9 _-]*):\s*(.*)$/.exec(trimmed)
      if (match !== null && TITLE_PAGE_KEYS.has(match[1]!.toLowerCase())) {
        titlePage[match[1]!.toLowerCase()] = match[2]!.trim()
        q += 1
        continue
      }
      bodyStart = q
      ended = true
      break
    }
    if (!ended) bodyStart = lines.length
  } else {
    bodyStart = p
  }

  const scenes: Array<{ heading: string; action: string[]; dialogue: string[] }> = []
  let current: { heading: string; action: string[]; dialogue: string[] } | null = null
  const ensure = (): { heading: string; action: string[]; dialogue: string[] } => {
    if (current === null) {
      current = { heading: '', action: [], dialogue: [] }
      scenes.push(current)
    }
    return current
  }

  let i = bodyStart
  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed === '') { i += 1; continue }
    if (isFountainSceneHeading(trimmed)) {
      const heading = trimmed.startsWith('.') ? trimmed.slice(1).trim() : trimmed
      current = { heading, action: [], dialogue: [] }
      scenes.push(current)
      i += 1
      continue
    }
    if (isFountainTransition(trimmed)) { i += 1; continue }
    const next = lines[i + 1]
    if (
      isFountainCharacterCue(trimmed)
      && next !== undefined
      && next.trim() !== ''
      && !isFountainSceneHeading(next.trim())
      && !isFountainTransition(next.trim())
    ) {
      const character = trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed
      i += 1
      const dialogueLines: string[] = []
      while (i < lines.length) {
        const dl = lines[i]!
        const dt = dl.trim()
        if (dt === '') { i += 1; break }
        if (isFountainSceneHeading(dt) || isFountainTransition(dt)) break
        dialogueLines.push(dt)
        i += 1
      }
      const spoken = dialogueLines.join(' ').trim()
      if (spoken !== '') ensure().dialogue.push(`${character}：${spoken}`)
      continue
    }
    ensure().action.push(trimmed)
    i += 1
  }

  const finalScenes = finalizeScenes(scenes, 'Fountain')
  const title = titlePage.title !== undefined && titlePage.title !== '' ? titlePage.title : undefined
  return { ...(title !== undefined ? { title } : {}), scenes: finalScenes }
}

// ── FDX 解析 ─────────────────────────────────────────────────────────────

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      try { return String.fromCodePoint(parseInt(hex, 16)) } catch { return '' }
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      try { return String.fromCodePoint(Number(dec)) } catch { return '' }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function extractFdxTexts(fragment: string): string {
  const parts: string[] = []
  const regex = /<Text\b[^>]*>([\s\S]*?)<\/Text>/gi
  let match: RegExpExecArray | null
  while ((match = regex.exec(fragment)) !== null) {
    // 先去内联标签，再解实体：否则 `&lt;beat&gt;` 解码出的 `<beat>` 会被当成标签误删
    const stripped = (match[1] ?? '').replace(/<[^>]+>/g, '')
    parts.push(decodeXmlEntities(stripped))
  }
  if (parts.length === 0 && !/<Text\b/i.test(fragment)) {
    return decodeXmlEntities(fragment.replace(/<[^>]+>/g, ''))
  }
  return parts.join('')
}

/** 解析 FDX XML → `{title?, scenes}`；结构不对抛 400 可读错误。 */
export function parseFdxScript(text: string): { title?: string; scenes: ExchangeScene[] } {
  const cleaned = text.replace(/^\uFEFF/, '')
  if (!/<FinalDraft\b/i.test(cleaned) && !/<Content\b/i.test(cleaned)) {
    throw new ExchangeError('FDX 解析失败：不是有效的 Final Draft XML（缺少 <FinalDraft>）', 400)
  }
  let title: string | undefined
  const titlePageMatch = /<TitlePage\b[\s\S]*?<\/TitlePage>/i.exec(cleaned)
  if (titlePageMatch !== null) {
    const paras = titlePageMatch[0].matchAll(/<Paragraph\b([^>]*)>([\s\S]*?)<\/Paragraph>/gi)
    for (const p of paras) {
      const type = /\bType="([^"]*)"/i.exec(p[1] ?? '')?.[1] ?? ''
      if (/^Title$/i.test(type)) {
        const value = extractFdxTexts(p[2] ?? '').trim()
        if (value !== '') { title = value; break }
      }
    }
  }
  const body = cleaned.replace(/<TitlePage\b[\s\S]*?<\/TitlePage>/i, '')
  const paragraphs = [...body.matchAll(/<Paragraph\b([^>]*)>([\s\S]*?)<\/Paragraph>/gi)]
  if (paragraphs.length === 0) {
    throw new ExchangeError('FDX 解析失败：没有找到 <Paragraph> 段落', 400)
  }

  const scenes: Array<{ heading: string; action: string[]; dialogue: string[] }> = []
  let current: { heading: string; action: string[]; dialogue: string[] } | null = null
  const ensure = (): { heading: string; action: string[]; dialogue: string[] } => {
    if (current === null) {
      current = { heading: '', action: [], dialogue: [] }
      scenes.push(current)
    }
    return current
  }
  let pendingCue: string | null = null
  let pendingParen: string | null = null

  for (const p of paragraphs) {
    const attrs = p[1] ?? ''
    const type = (/\bType="([^"]*)"/i.exec(attrs)?.[1] ?? '').trim().toLowerCase()
    const value = extractFdxTexts(p[2] ?? '').replace(/\s+/g, ' ').trim()
    if (type === '' && value === '') continue
    switch (type) {
      case 'scene heading':
        current = { heading: value, action: [], dialogue: [] }
        scenes.push(current)
        pendingCue = null
        pendingParen = null
        break
      case 'action':
        if (value !== '') ensure().action.push(value)
        break
      case 'character':
        pendingCue = value !== '' ? value : null
        break
      case 'parenthetical':
        if (value !== '') pendingParen = value.replace(/^[（(]+|[）)]+$/g, '')
        break
      case 'dialogue': {
        if (value === '') break
        const scene = ensure()
        const paren = pendingParen !== null ? `（${pendingParen}）` : ''
        const spoken = `${paren}${value}`.trim()
        if (spoken !== '') scene.dialogue.push(pendingCue !== null ? `${pendingCue}：${spoken}` : spoken)
        pendingCue = null
        pendingParen = null
        break
      }
      case 'transition':
        break
      case 'title':
        if (title === undefined && value !== '') title = value
        break
      default:
        // 未识别的 Paragraph Type：按动作正文保留，绝不静默丢字
        if (value !== '') ensure().action.push(value)
        break
    }
  }

  const finalScenes = finalizeScenes(scenes, 'FDX')
  return { ...(title !== undefined ? { title } : {}), scenes: finalScenes }
}

/**
 * 导入 Fountain / FDX 文本。
 * 解析失败抛 ExchangeError(400)（路由转成可读 400）。
 */
export function importExchange(input: { format?: unknown; text?: unknown }): ExchangeImportResult {
  const format = input.format
  if (format !== 'fountain' && format !== 'fdx') {
    throw new ExchangeError('format 只能是 fountain 或 fdx', 400)
  }
  if (typeof input.text !== 'string' || input.text.trim() === '') {
    throw new ExchangeError('缺少 text（剧本正文）', 400)
  }
  if (Buffer.byteLength(input.text, 'utf8') > 5 * 1024 * 1024) {
    throw new ExchangeError('剧本文本过大（上限 5MB）', 400)
  }
  if (format === 'fountain') {
    const parsed = parseFountainScript(input.text)
    return { ok: true, scenes: parsed.scenes, ...(parsed.title !== undefined ? { title: parsed.title } : {}) }
  }
  const parsed = parseFdxScript(input.text)
  return { ok: true, scenes: parsed.scenes, ...(parsed.title !== undefined ? { title: parsed.title } : {}) }
}
