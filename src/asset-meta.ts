/**
 * 1.4.0 D1 · 参数随文件走。
 *
 * 两件事：
 *  1. `.agnes.json` 侧车：在产物同目录写 `<basename>.agnes.json`（同名去扩展名），
 *     记录 schema、完整配方、sha256、插件版本、projectId 与用户标签/备注/来源。
 *  2. PNG 内嵌：在 IEND 前写一个 iTXt chunk（keyword `AgnesStudio`），
 *     只依赖 Node 内置 zlib，不引第三方库；同时能读回 A1111 的 `parameters`
 *     与 ComfyUI 的 `prompt` / `workflow`（仅展示原文/解析结果，不伪装成我们的配方）。
 *
 * 所有读取函数对坏块 / 超长数据都做限长并吞掉异常 —— 用户可能导入任意来源的图，
 * 一张坏图不能让产物库或检查接口崩掉。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import * as zlib from 'node:zlib'
import { dataRoot } from './ffmpeg.js'
import { containedPath } from './http-guard.js'

/** 插件版本（写进侧车与 PNG 内嵌）。与 package.json 对齐，发版时一起改。 */
export const PLUGIN_VERSION = '1.5.0'

/** 侧车文件后缀。 */
export const SIDECAR_SUFFIX = '.agnes.json'

/** 图片 / 视频扩展名（不含点时为 key 的小写形态）。 */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif']
export const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.mkv', '.m4v', '.gif']

export const MEDIA_IMAGE_EXT = new Set(IMAGE_EXTENSIONS)
export const MEDIA_VIDEO_EXT = new Set(VIDEO_EXTENSIONS.filter(ext => ext !== '.gif'))

/** 单个文本块最长读取字节数（1MB）—— 坏图/超大注释在这里截断。 */
const MAX_TEXT_BYTES = 1024 * 1024
/** 内嵌到 PNG 的 JSON 上限；超过就改嵌精简版，绝不把图片撑爆。 */
const MAX_EMBED_BYTES = 256 * 1024
/** 侧车 JSON 软上限；超过视为异常，拒绝写入。 */
const MAX_SIDECAR_BYTES = 2 * 1024 * 1024
/** dataUrl 解码后的字节上限（32MB）。 */
export const MAX_DATA_URL_BYTES = 32 * 1024 * 1024
/** 单张 PNG 解析的文件大小上限（256MB）。 */
const MAX_PNG_PARSE_BYTES = 256 * 1024 * 1024

// ── 路径与侧车 ───────────────────────────────────────────────────────────

/** 文件名是否是 `.agnes.json` 侧车。 */
export function isSidecarName(name: string): boolean {
  return name.endsWith(SIDECAR_SUFFIX)
}

/** 产物对应的侧车路径：同目录、去扩展名 + `.agnes.json`。 */
export function sidecarPathFor(file: string): string {
  const ext = extname(file)
  const base = basename(file, ext)
  return join(dirname(file), `${base}${SIDECAR_SUFFIX}`)
}

function alternateSidecarPath(file: string): string {
  return `${file}${SIDECAR_SUFFIX}`
}

/**
 * 把相对 dataRoot 的 rel 解析成绝对路径；路径不在 root 内或含 `..` 返回 null。
 *
 * 所有接受 `rel` 的路由都必须先过这里（或 containedPath）。
 */
export function resolveRelPath(rel: unknown, root: string = dataRoot()): string | null {
  if (typeof rel !== 'string' || rel.trim() === '') return null
  if (rel.includes('\\') || rel.includes('\u0000') || rel.startsWith('/')) return null
  const parts = rel.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) return null
  return containedPath(root, ...parts)
}

/** 媒体文件分类；非图片/视频返回 null。 */
export function classifyMediaFile(file: string): 'image' | 'video' | null {
  const ext = extname(file).toLowerCase()
  if (MEDIA_IMAGE_EXT.has(ext)) return 'image'
  if (MEDIA_VIDEO_EXT.has(ext)) return 'video'
  return null
}

/**
 * 解析 rel 并要求它指向 dataRoot 内的一个媒体文件（图片/视频）。
 * 返回 `{file, kind}` 或 `{error}`。
 */
export function resolveMediaRel(
  rel: unknown,
  root: string = dataRoot(),
): { file: string; kind: 'image' | 'video' } | { error: string } {
  const file = resolveRelPath(rel, root)
  if (file === null) return { error: 'rel 路径不合法（必须相对 dataRoot 且不含 ..）' }
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(file)
  } catch {
    return { error: '文件不存在' }
  }
  if (!stat.isFile()) return { error: '不是文件' }
  const kind = classifyMediaFile(file)
  if (kind === null) return { error: '不是支持的图片或视频文件' }
  return { file, kind }
}

export interface AssetUserMeta {
  tags: string[]
  note: string
  sourceUrl?: string
}

/** 侧车文件结构（schema 固定）。 */
export interface AssetSidecar {
  schema: 'dsh-agnes-studio/asset-meta'
  version: 1
  /** 产物文件名（basename）。 */
  file: string
  kind?: 'image' | 'video'
  sha256: string
  pluginVersion: string
  createdAt: string
  projectId?: string
  /** 完整配方（生图/生视频实际用到的参数；外部图只有展示用字段）。 */
  recipe?: Record<string, unknown>
  /** 参数摘要（供列表展示）。 */
  params?: Record<string, unknown>
  batchId?: string
  user: AssetUserMeta
}

/** 写入侧车时可带的字段（都可缺省，缺省则保留已有值 / 默认值）。 */
export interface AssetSidecarInput {
  kind?: 'image' | 'video'
  recipe?: Record<string, unknown>
  params?: Record<string, unknown>
  projectId?: string
  batchId?: string
  user?: Partial<AssetUserMeta>
}

/** 产物旁侧车元数据（侧车 + 内嵌）的统一形状。 */
export type AssetMeta = Partial<AssetSidecar> & Record<string, unknown>

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const tag = item.trim().slice(0, 48)
    if (tag === '' || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= 32) break
  }
  return out
}

function normalizeNote(raw: unknown): string {
  return typeof raw === 'string' ? raw.slice(0, 2000) : ''
}

function normalizeSourceUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return trimmed.slice(0, 2000)
  } catch {
    return undefined
  }
}

function normalizeProjectId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) return undefined
  return trimmed
}

/** 读取侧车（先读规范名，再回落 `<file>.agnes.json`）；不存在/读坏返回 null。 */
export function readAssetSidecar(file: string): AssetSidecar | null {
  const candidates = [sidecarPathFor(file), alternateSidecarPath(file)]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const raw = JSON.parse(readFileSync(candidate, 'utf8')) as unknown
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
      const record = raw as Record<string, unknown>
      if (typeof record.schema !== 'string' || record.schema !== 'dsh-agnes-studio/asset-meta') continue
      const user = (record.user !== null && typeof record.user === 'object' ? record.user : {}) as Record<string, unknown>
      return {
        ...record,
        schema: 'dsh-agnes-studio/asset-meta',
        version: 1,
        file: typeof record.file === 'string' ? record.file : basename(file),
        sha256: typeof record.sha256 === 'string' ? record.sha256 : '',
        pluginVersion: typeof record.pluginVersion === 'string' ? record.pluginVersion : PLUGIN_VERSION,
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
        user: {
          tags: normalizeTags(user.tags),
          note: normalizeNote(user.note),
          ...(normalizeSourceUrl(user.sourceUrl) !== undefined ? { sourceUrl: normalizeSourceUrl(user.sourceUrl) } : {}),
        },
      } as AssetSidecar
    } catch {
      // 侧车坏了就当没有：产物本身还能打开
    }
  }
  return null
}

function fileSha256(file: string): string {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
  } catch {
    return ''
  }
}

/**
 * 写侧车：在 `file` 同目录写 `<basename>.agnes.json`。
 *
 * 合并规则：传入的字段覆盖已有侧车；`user` 按字段合并（tags/note/sourceUrl）；
 * `projectId` 传空串表示解绑。sha256 每次按当前文件重算。
 */
export function writeAssetSidecar(file: string, input: AssetSidecarInput = {}): AssetSidecar {
  const existing = readAssetSidecar(file)
  const projectId = input.projectId !== undefined
    ? normalizeProjectId(input.projectId)
    : normalizeProjectId(existing?.projectId)
  const sourceUrl = input.user?.sourceUrl !== undefined
    ? normalizeSourceUrl(input.user.sourceUrl)
    : normalizeSourceUrl(existing?.user.sourceUrl)
  const user: AssetUserMeta = {
    tags: input.user?.tags !== undefined ? normalizeTags(input.user.tags) : existing?.user.tags ?? [],
    note: input.user?.note !== undefined ? normalizeNote(input.user.note) : existing?.user.note ?? '',
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
  }
  const kind = input.kind ?? existing?.kind
  const recipe = input.recipe !== undefined ? input.recipe : existing?.recipe
  const params = input.params !== undefined ? input.params : existing?.params
  const batchId = input.batchId ?? existing?.batchId
  const sidecar: AssetSidecar = {
    schema: 'dsh-agnes-studio/asset-meta',
    version: 1,
    file: basename(file),
    ...(kind !== undefined ? { kind } : {}),
    sha256: fileSha256(file),
    pluginVersion: PLUGIN_VERSION,
    createdAt: existing?.createdAt !== undefined && existing.createdAt !== '' ? existing.createdAt : new Date().toISOString(),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(recipe !== undefined ? { recipe } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(batchId !== undefined ? { batchId } : {}),
    user,
  }
  const text = JSON.stringify(sidecar, null, 2)
  if (Buffer.byteLength(text, 'utf8') > MAX_SIDECAR_BYTES) {
    throw new Error('侧车元数据过大（超过 2MB 上限）')
  }
  writeFileSync(sidecarPathFor(file), text, 'utf8')
  return sidecar
}

/** 只更新侧车的 user 字段 / projectId（D7 `/asset/meta`）。 */
export function updateAssetUserMeta(
  file: string,
  patch: { tags?: unknown; note?: unknown; sourceUrl?: unknown; projectId?: unknown },
): AssetSidecar {
  return writeAssetSidecar(file, {
    user: {
      ...(patch.tags !== undefined ? { tags: patch.tags as string[] } : {}),
      ...(patch.note !== undefined ? { note: patch.note as string } : {}),
      ...(patch.sourceUrl !== undefined ? { sourceUrl: patch.sourceUrl as string } : {}),
    },
    ...(patch.projectId !== undefined ? { projectId: typeof patch.projectId === 'string' ? patch.projectId : '' } : {}),
  })
}

/** 侧车 → 列表展示用的参数摘要（prompt 截断到 200 字）。 */
export function summarizeAssetParams(meta: unknown): Record<string, unknown> | undefined {
  if (meta === null || typeof meta !== 'object') return undefined
  const record = meta as Record<string, unknown>
  const recipe = record.recipe !== null && typeof record.recipe === 'object' ? record.recipe as Record<string, unknown> : {}
  const params = record.params !== null && typeof record.params === 'object' ? record.params as Record<string, unknown> : {}
  const pick = (key: string): unknown => (recipe[key] !== undefined ? recipe[key] : params[key])
  const out: Record<string, unknown> = {}
  const prompt = pick('prompt')
  if (typeof prompt === 'string' && prompt !== '') {
    out.prompt = prompt.length > 200 ? `${prompt.slice(0, 200)}…` : prompt
  }
  const negative = pick('negativePrompt')
  if (typeof negative === 'string' && negative !== '') {
    out.negativePrompt = negative.length > 200 ? `${negative.slice(0, 200)}…` : negative
  }
  for (const key of ['model', 'size', 'ratio', 'mode', 'seconds', 'seed']) {
    const value = pick(key)
    if (value !== undefined && value !== null && value !== '') out[key] = value
  }
  return Object.keys(out).length === 0 ? undefined : out
}

// ── PNG 元数据（iTXt / tEXt / zTXt）─────────────────────────────────────

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const AGNES_PNG_KEYWORD = 'AgnesStudio'

/** CRC32：优先用 Node 内置 zlib.crc32，老 Node 回落查表实现。 */
let crcTable: Uint32Array | null = null
function crc32Of(buf: Buffer): number {
  const builtin = (zlib as unknown as { crc32?: (data: Buffer) => number }).crc32
  if (typeof builtin === 'function') return builtin(buf) >>> 0
  if (crcTable === null) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) crc = crcTable[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function isPngBuffer(buf: Buffer): boolean {
  return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)
}

interface PngChunk {
  type: string
  data: Buffer
  /** 该 chunk 在原文件中的完整字节（含长度/类型/CRC）。 */
  raw: Buffer
}

/** 拆 PNG chunk；坏块/越界就停，绝不越界读。 */
function splitPngChunks(buf: Buffer): PngChunk[] | null {
  if (!isPngBuffer(buf)) return null
  const chunks: PngChunk[] = []
  let offset = 8
  let guard = 0
  let sawIend = false
  while (offset + 12 <= buf.length) {
    guard += 1
    if (guard > 200_000) return null
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('latin1', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const crcEnd = dataEnd + 4
    if (length > buf.length || crcEnd > buf.length) return null
    chunks.push({ type, data: buf.subarray(dataStart, dataEnd), raw: buf.subarray(offset, crcEnd) })
    offset = crcEnd
    if (type === 'IEND') { sawIend = true; break }
  }
  return sawIend ? chunks : null
}

function findNullByte(buf: Buffer, from: number): number {
  for (let i = from; i < buf.length; i += 1) if (buf[i] === 0) return i
  return -1
}

interface PngTextRecord {
  keyword: string
  /** 已解压/解码后的文本（UTF-8）。 */
  text: string
}

/** 解析 iTXt / tEXt / zTXt 文本块；超长/损坏的块直接跳过。 */
function parsePngTextChunk(chunk: PngChunk): PngTextRecord | null {
  if (chunk.type !== 'tEXt' && chunk.type !== 'iTXt' && chunk.type !== 'zTXt') return null
  if (chunk.data.length > MAX_TEXT_BYTES) return null
  const data = chunk.data
  const keywordEnd = findNullByte(data, 0)
  if (keywordEnd <= 0) return null
  const keyword = data.subarray(0, keywordEnd).toString('latin1')
  try {
    if (chunk.type === 'tEXt') {
      return { keyword, text: data.subarray(keywordEnd + 1).toString('utf8') }
    }
    if (chunk.type === 'zTXt') {
      if (keywordEnd + 2 > data.length) return null
      const method = data[keywordEnd + 1]
      if (method !== 0) return null
      const inflated = zlib.inflateSync(data.subarray(keywordEnd + 2), { maxOutputLength: MAX_TEXT_BYTES })
      return { keyword, text: inflated.toString('utf8') }
    }
    // iTXt: keyword \0 compFlag compMethod langTag \0 translatedKeyword \0 text
    if (keywordEnd + 3 > data.length) return null
    const compFlag = data[keywordEnd + 1]
    const compMethod = data[keywordEnd + 2]
    const langEnd = findNullByte(data, keywordEnd + 3)
    if (langEnd < 0) return null
    const transEnd = findNullByte(data, langEnd + 1)
    if (transEnd < 0) return null
    const body = data.subarray(transEnd + 1)
    if (body.length > MAX_TEXT_BYTES) return null
    if (compFlag === 1) {
      if (compMethod !== 0) return null
      const inflated = zlib.inflateSync(body, { maxOutputLength: MAX_TEXT_BYTES })
      return { keyword, text: inflated.toString('utf8') }
    }
    return { keyword, text: body.toString('utf8') }
  } catch {
    return null
  }
}

export interface PngMetadata {
  /** `AgnesStudio` iTXt 里的 JSON（解析失败则为 undefined）。 */
  agnes?: Record<string, unknown>
  /** A1111 `parameters` 原始文本。 */
  a1111?: string
  /** ComfyUI 的 `prompt` / `workflow`（JSON 能解析就解析，否则保留原文）。 */
  comfyui?: { prompt?: unknown; workflow?: unknown }
  error?: string
}

/** 从 PNG 字节解析元数据（坏块/超长都吞掉，不抛）。 */
export function parsePngMetadata(buf: Buffer): PngMetadata {
  try {
    const chunks = splitPngChunks(buf)
    if (chunks === null) return { error: '不是有效的 PNG 文件或文件块损坏' }
    const result: PngMetadata = { comfyui: {} }
    let hasComfy = false
    for (const chunk of chunks) {
      const record = parsePngTextChunk(chunk)
      if (record === null) continue
      if (record.keyword === AGNES_PNG_KEYWORD) {
        try {
          const parsed = JSON.parse(record.text) as unknown
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            result.agnes = parsed as Record<string, unknown>
          }
        } catch {
          // 嵌入 JSON 坏了就忽略
        }
        continue
      }
      if (record.keyword === 'parameters' && result.a1111 === undefined) {
        result.a1111 = record.text
        continue
      }
      if (record.keyword === 'prompt' || record.keyword === 'workflow') {
        let value: unknown = record.text
        try { value = JSON.parse(record.text) } catch { /* 保留原文 */ }
        result.comfyui![record.keyword] = value
        hasComfy = true
      }
    }
    if (!hasComfy) delete result.comfyui
    return result
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** 读文件的 PNG 元数据（文件不是 PNG / 读取失败都返回带 error 的对象，不抛）。 */
export function readPngMetadata(file: string): PngMetadata {
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return { error: '不是文件' }
    if (stat.size > MAX_PNG_PARSE_BYTES) return { error: '文件过大，跳过 PNG 元数据解析' }
    return parsePngMetadata(readFileSync(file))
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** 按 PNG 规范打包一个 chunk。 */
function buildPngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32Of(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([length, typeBuf, data, crc])
}

/** 组一个 iTXt chunk（UTF-8，不压缩）。 */
function buildItxtChunk(keyword: string, text: Buffer): Buffer {
  const keywordBuf = Buffer.from(keyword, 'latin1')
  const data = Buffer.concat([
    keywordBuf,
    Buffer.from([0x00, 0x00, 0x00]), // keyword 结束 + compressionFlag=0 + compressionMethod=0
    Buffer.from([0x00]), // languageTag 空
    Buffer.from([0x00]), // translatedKeyword 空
    text,
  ])
  return buildPngChunk('iTXt', data)
}

/**
 * 在 PNG 的 IEND 前插入 `AgnesStudio` iTXt chunk（替换旧的那一个）。
 * 文件不是 PNG 或读写失败返回 false，绝不抛。
 */
export function embedPngMetadata(file: string, meta: unknown): boolean {
  try {
    const buf = readFileSync(file)
    if (!isPngBuffer(buf)) return false
    const chunks = splitPngChunks(buf)
    if (chunks === null) return false
    let text = JSON.stringify(meta ?? {})
    let bytes = Buffer.from(text, 'utf8')
    if (bytes.length > MAX_EMBED_BYTES) {
      const compact = {
        schema: 'dsh-agnes-studio/asset-meta',
        version: 1,
        truncated: true,
        file: basename(file),
        ...(meta !== null && typeof meta === 'object' && typeof (meta as Record<string, unknown>).sha256 === 'string'
          ? { sha256: (meta as Record<string, unknown>).sha256 }
          : {}),
      }
      text = JSON.stringify(compact)
      bytes = Buffer.from(text, 'utf8')
    }
    const parts: Buffer[] = [PNG_SIGNATURE]
    let inserted = false
    for (const chunk of chunks) {
      if (chunk.type === 'iTXt') {
        const record = parsePngTextChunk(chunk)
        if (record !== null && record.keyword === AGNES_PNG_KEYWORD) continue
      }
      if (chunk.type === 'IEND' && !inserted) {
        parts.push(buildItxtChunk(AGNES_PNG_KEYWORD, bytes))
        inserted = true
      }
      parts.push(chunk.raw)
    }
    if (!inserted) return false
    writeFileSync(file, Buffer.concat(parts))
    return true
  } catch {
    return false
  }
}

// ── 读取外部图 / 统一检查 ────────────────────────────────────────────────

export interface InspectAssetInput {
  rel?: string
  dataUrl?: string
  /** 测试可传自定义数据根；默认 dataRoot()。 */
  root?: string
}

export interface InspectAssetResult {
  ok: boolean
  source: 'agnes' | 'a1111' | 'comfyui' | 'unknown'
  meta?: Record<string, unknown>
  error?: string
}

/** A1111 `parameters` 文本 → 展示用结构（prompt / negative prompt / settings 原文）。 */
function parseA1111Parameters(raw: string): Record<string, unknown> {
  const out: Record<string, unknown> = { parameters: raw }
  const stepsIndex = raw.search(/\nSteps:\s/)
  const negativeIndex = raw.indexOf('\nNegative prompt:')
  if (stepsIndex >= 0) {
    out.settings = raw.slice(stepsIndex + 1).trim()
  } else if (negativeIndex >= 0) {
    out.settings = ''
  }
  const promptEnd = negativeIndex >= 0 ? negativeIndex : stepsIndex >= 0 ? stepsIndex : raw.length
  const prompt = raw.slice(0, promptEnd).trim()
  if (prompt !== '') out.prompt = prompt
  if (negativeIndex >= 0) {
    const negativeStart = negativeIndex + '\nNegative prompt:'.length
    const negativeEnd = stepsIndex >= 0 && stepsIndex > negativeIndex ? stepsIndex : raw.length
    const negative = raw.slice(negativeStart, negativeEnd).trim()
    if (negative !== '') out.negativePrompt = negative
  }
  return out
}

/**
 * 检查一个产物（rel 或 dataUrl）内嵌/侧车的参数。
 *
 * 判定优先级：agnes（侧车或 PNG 内嵌）→ a1111 → comfyui → unknown。
 * 外部来源只做展示性解析，不会写成我们的 recipe。
 */
export function inspectAsset(input: InspectAssetInput): InspectAssetResult {
  const root = input.root ?? dataRoot()
  let sidecar: AssetSidecar | null = null
  let pngMeta: PngMetadata = {}
  if (typeof input.rel === 'string' && input.rel.trim() !== '') {
    const file = resolveRelPath(input.rel, root)
    if (file === null) return { ok: false, source: 'unknown', error: 'rel 路径不合法（必须相对 dataRoot 且不含 ..）' }
    if (!existsSync(file)) return { ok: false, source: 'unknown', error: '文件不存在' }
    let stat: ReturnType<typeof statSync>
    try { stat = statSync(file) } catch { return { ok: false, source: 'unknown', error: '文件无法读取' } }
    if (!stat.isFile()) return { ok: false, source: 'unknown', error: '不是文件' }
    sidecar = readAssetSidecar(file)
    if (extname(file).toLowerCase() === '.png') pngMeta = readPngMetadata(file)
  } else if (typeof input.dataUrl === 'string' && input.dataUrl !== '') {
    const match = /^data:([^;,]*?)(;base64)?,([\s\S]*)$/.exec(input.dataUrl)
    if (match === null || match[2] !== ';base64') {
      return { ok: false, source: 'unknown', error: 'dataUrl 必须是 base64 编码的 data URL' }
    }
    const base64 = match[3]!.replace(/\s+/g, '')
    const approxBytes = Math.floor((base64.length * 3) / 4)
    if (approxBytes > MAX_DATA_URL_BYTES) {
      return { ok: false, source: 'unknown', error: 'dataUrl 超过 32MB 上限' }
    }
    let buffer: Buffer
    try { buffer = Buffer.from(base64, 'base64') } catch { return { ok: false, source: 'unknown', error: 'dataUrl 解码失败' } }
    if (buffer.length > MAX_DATA_URL_BYTES) {
      return { ok: false, source: 'unknown', error: 'dataUrl 超过 32MB 上限' }
    }
    pngMeta = parsePngMetadata(buffer)
  } else {
    return { ok: false, source: 'unknown', error: '缺少 rel 或 dataUrl' }
  }

  const embeddedAgnes = pngMeta.agnes !== undefined ? pngMeta.agnes : undefined
  if (sidecar !== null || embeddedAgnes !== undefined) {
    let meta: Record<string, unknown>
    if (sidecar !== null) {
      meta = { ...(sidecar as unknown as Record<string, unknown>) }
    } else {
      meta = { ...embeddedAgnes! }
    }
    return { ok: true, source: 'agnes', meta }
  }
  if (typeof pngMeta.a1111 === 'string' && pngMeta.a1111 !== '') {
    return { ok: true, source: 'a1111', meta: parseA1111Parameters(pngMeta.a1111) }
  }
  if (pngMeta.comfyui !== undefined && (pngMeta.comfyui.prompt !== undefined || pngMeta.comfyui.workflow !== undefined)) {
    return { ok: true, source: 'comfyui', meta: { ...pngMeta.comfyui } }
  }
  return {
    ok: true,
    source: 'unknown',
    ...(pngMeta.error !== undefined ? { error: pngMeta.error } : {}),
  }
}
