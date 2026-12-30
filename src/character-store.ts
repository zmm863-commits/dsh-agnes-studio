/**
 * 1.7.0 · 角色卡（宿主半）：`dataRoot()/characters.json`。
 *
 * 一张角色卡 = 名字 + 外观/人物提示词 + 参考图（data URL 或本插件媒体 URL）
 * + 标签。生成时在生图 / 生视频页「套用」：提示词追加进输入框，参考图并入
 * 参考图列表，供图生图 / 图生视频 / 角色一致性使用（不调用厂商、不产生费用）。
 *
 * 参考图只接受两种形态：压缩后的 data:image/...;base64（客户端上传前压到
 * 长边 768px，单张上限约 1.5M 字符）和本插件素材库媒体 URL（跳转去同一个
 * dataRoot，不拷贝）。其它 URL（含外链与任意 file 路径）一律拒绝，避免把
 * 别人的临时链接当资产保存、也避免把本机路径写进 JSON。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataRoot } from './ffmpeg.js'

export interface CharacterCard {
  id: string
  name: string
  prompt: string
  refImages: string[]
  tags: string[]
  createdAt: number
  updatedAt: number
}

export interface CharacterInput {
  id?: string
  name: string
  prompt?: string
  refImages?: string[]
  tags?: string[]
}

const FILE_NAME = 'characters.json'
/** 单张参考图最多几张。 */
export const CHARACTER_MAX_REFS = 6
/** data URL 形态参考图的最大字符数（约 1.1MB 二进制）。 */
export const CHARACTER_MAX_REF_CHARS = 1_500_000
const MEDIA_URL = '/agnes-studio/api/media/'
const DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i

/** 角色文件路径（测试与排障用）。 */
export function charactersFilePath(): string {
  return join(dataRoot(), FILE_NAME)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 校验一条参考图引用；合法返回原串，否则返回可读原因。 */
function checkRef(value: string): { ok: true } | { ok: false; reason: string } {
  if (DATA_URL.test(value)) {
    if (value.length > CHARACTER_MAX_REF_CHARS) return { ok: false, reason: '参考图太大（压缩后仍超过约 1MB），请换一张小一点的图' }
    return { ok: true }
  }
  if (value.startsWith(MEDIA_URL)) {
    if (value.length > 500) return { ok: false, reason: '参考图地址过长' }
    const rest = value.slice(MEDIA_URL.length).split(/[?#]/)[0] ?? ''
    let segs: string[]
    try { segs = rest.split('/').map(decodeURIComponent) } catch { return { ok: false, reason: '参考图地址编码不合法' } }
    if (segs.length < 2 || segs.some(s => s === '' || s === '.' || s === '..')) {
      return { ok: false, reason: '参考图地址不合法' }
    }
    return { ok: true }
  }
  return { ok: false, reason: '参考图只支持上传的图片或素材库图片' }
}

/** 把磁盘上的数据规范化成角色列表（坏数据直接跳过，不让整个接口 500）。 */
function normalizeStored(raw: unknown): CharacterCard[] {
  if (!Array.isArray(raw)) return []
  const out: CharacterCard[] = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const id = typeof item.id === 'string' ? item.id : ''
    const name = typeof item.name === 'string' ? item.name : ''
    if (id === '' || name === '') continue
    out.push({
      id,
      name,
      prompt: typeof item.prompt === 'string' ? item.prompt : '',
      refImages: Array.isArray(item.refImages) ? item.refImages.filter((r): r is string => typeof r === 'string' && r !== '') : [],
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string' && t !== '') : [],
      createdAt: Number(item.createdAt) || 0,
      updatedAt: Number(item.updatedAt) || 0,
    })
  }
  return out
}

/** 读全部角色（文件不存在 / 损坏 → 空数组）。 */
export function listCharacters(): CharacterCard[] {
  try {
    if (!existsSync(charactersFilePath())) return []
    const parsed = JSON.parse(readFileSync(charactersFilePath(), 'utf8')) as unknown
    // 文件结构是 { version, characters: [...] }；兼容早期可能的纯数组写法
    const raw = Array.isArray(parsed)
      ? parsed
      : (isPlainObject(parsed) && Array.isArray(parsed.characters) ? parsed.characters : [])
    return normalizeStored(raw)
  } catch {
    return []
  }
}

function writeAll(list: CharacterCard[]): void {
  const root = dataRoot()
  mkdirSync(root, { recursive: true })
  const file = join(root, FILE_NAME)
  const tmp = `${file}.${process.pid}.tmp`
  const text = JSON.stringify({ version: 1, characters: list }, null, 2) + '\n'
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, file)
  } catch {
    writeFileSync(file, text, 'utf8')
  }
}

/**
 * 新建或更新一张角色卡。
 * @param input - 客户端提交的字段；带已有 `id` 视为更新。
 * @returns 落盘后的角色卡。
 */
export function saveCharacter(input: CharacterInput): CharacterCard {
  if (!isPlainObject(input)) throw new Error('角色数据不合法')
  const name = String(input.name ?? '').trim().slice(0, 60)
  if (name === '') throw new Error('角色名不能为空')
  const prompt = String(input.prompt ?? '').trim()
  if (prompt.length > 4000) throw new Error('角色提示词最多 4000 字')

  const rawRefs = Array.isArray(input.refImages) ? input.refImages : []
  if (rawRefs.length > CHARACTER_MAX_REFS) throw new Error(`参考图最多 ${CHARACTER_MAX_REFS} 张`)
  const refImages: string[] = []
  const seen = new Set<string>()
  for (const raw of rawRefs) {
    if (typeof raw !== 'string' || raw.trim() === '') continue
    const ref = raw.trim()
    if (seen.has(ref)) continue
    const verdict = checkRef(ref)
    if (!verdict.ok) throw new Error(verdict.reason)
    seen.add(ref)
    refImages.push(ref)
  }
  if (prompt === '' && refImages.length === 0) throw new Error('至少填写角色提示词或上传一张参考图')

  const rawTags = Array.isArray(input.tags) ? input.tags : []
  const tags: string[] = []
  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim().slice(0, 20)
    if (tag !== '' && !tags.includes(tag)) tags.push(tag)
    if (tags.length >= 8) break
  }

  const list = listCharacters()
  const now = Date.now()
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (id !== '') {
    const existing = list.find(c => c.id === id)
    if (existing === undefined) throw new Error('角色不存在或已被删除')
    existing.name = name
    existing.prompt = prompt
    existing.refImages = refImages
    existing.tags = tags
    existing.updatedAt = now
    writeAll(list)
    return existing
  }
  const card: CharacterCard = {
    id: `c${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name,
    prompt,
    refImages,
    tags,
    createdAt: now,
    updatedAt: now,
  }
  list.push(card)
  writeAll(list)
  return card
}

/** 删除一张角色卡；返回是否真的删掉了。 */
export function deleteCharacter(id: string): boolean {
  const target = String(id ?? '').trim()
  if (target === '') return false
  const list = listCharacters()
  const next = list.filter(c => c.id !== target)
  if (next.length === list.length) return false
  writeAll(next)
  return true
}
