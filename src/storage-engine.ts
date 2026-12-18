/**
 * 1.4.0 D7 · 产物库资产化（宿主侧存储能力）。
 *
 *  - `/asset/meta`：写产物侧车的 user 字段（标签/备注/来源）与 projectId；
 *  - `/storage/stats`：按 dataRoot 下各子目录汇总体积与文件数；
 *  - `/storage/cleanup`：把指定产物移到 `dataRoot()/.trash/<时间戳>/`（绝不直接 rm）；
 *  - `/storage/info`：返回数据根目录与占用（设置页 A1 展示用）。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import {
  resolveMediaRel,
  resolveRelPath,
  sidecarPathFor,
  writeAssetSidecar,
  type AssetSidecar,
} from './asset-meta.js'
import { dataRoot } from './ffmpeg.js'

/** 根级配置文件：清理接口绝不能动它们。 */
const PROTECTED_ROOT_FILES = new Set(['projects.json', 'recipes.json', 'model-config.json'])

interface DirUsage {
  bytes: number
  files: number
}

function walkUsage(dir: string, out: DirUsage): void {
  let entries: ReturnType<typeof readdirSync>
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const name = String(entry.name)
    // 回收站与隐藏条目不计入占用（.trash 是已「清理」但尚未真正删除的文件）
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    if (entry.isDirectory()) {
      walkUsage(full, out)
      continue
    }
    if (!entry.isFile()) continue
    try {
      const stat = statSync(full)
      out.bytes += stat.size
      out.files += 1
    } catch {
      // 并发删除：跳过
    }
  }
}

export interface SourceUsage {
  source: string
  bytes: number
  files: number
}

export interface StorageStats {
  total: { bytes: number; files: number }
  bySource: SourceUsage[]
}

/**
 * 统计 dataRoot 下所有常规文件的体积（跳过隐藏目录，如 `.trash`）。
 * 按顶层目录/文件分组为 bySource（根级文件归入 `(root)`）。
 */
export function storageStats(root: string = dataRoot()): StorageStats {
  const total: DirUsage = { bytes: 0, files: 0 }
  const bySource: SourceUsage[] = []
  let entries: ReturnType<typeof readdirSync>
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return { total, bySource }
  }
  for (const entry of entries) {
    const name = String(entry.name)
    if (name.startsWith('.')) continue
    const full = join(root, name)
    const usage: DirUsage = { bytes: 0, files: 0 }
    if (entry.isDirectory()) {
      walkUsage(full, usage)
      if (usage.files > 0) bySource.push({ source: name, bytes: usage.bytes, files: usage.files })
    } else if (entry.isFile()) {
      try {
        const stat = statSync(full)
        usage.bytes = stat.size
        usage.files = 1
      } catch {
        continue
      }
      const existing = bySource.find(item => item.source === '(root)')
      if (existing !== undefined) {
        existing.bytes += usage.bytes
        existing.files += usage.files
      } else {
        bySource.push({ source: '(root)', bytes: usage.bytes, files: usage.files })
      }
    }
    total.bytes += usage.bytes
    total.files += usage.files
  }
  bySource.sort((a, b) => b.bytes - a.bytes)
  return { total, bySource }
}

/** `/storage/info` 的负载：数据根 + 占用（不含 ok 包装）。 */
export function storageInfo(root: string = dataRoot()): { dataRoot: string; bytes: number; files: number } {
  const stats = storageStats(root)
  return { dataRoot: root, bytes: stats.total.bytes, files: stats.total.files }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export interface SetAssetMetaInput {
  rel?: unknown
  tags?: unknown
  note?: unknown
  sourceUrl?: unknown
  projectId?: unknown
  /** 测试可传自定义数据根。 */
  root?: string
}

/**
 * 写产物侧车的 user 字段与 projectId。
 * 校验：rel 必须相对 dataRoot、在 dataRoot 内且指向媒体文件。
 */
export function setAssetMeta(input: SetAssetMetaInput): { ok: true; meta: AssetSidecar } {
  const root = input.root ?? dataRoot()
  const resolved = resolveMediaRel(input.rel, root)
  if ('error' in resolved) throw new Error(resolved.error)
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.some(tag => typeof tag !== 'string')) {
      throw new Error('tags 必须是字符串数组')
    }
  }
  if (input.note !== undefined && typeof input.note !== 'string') throw new Error('note 必须是字符串')
  if (input.sourceUrl !== undefined) {
    if (typeof input.sourceUrl !== 'string') throw new Error('sourceUrl 必须是字符串')
    const trimmed = input.sourceUrl.trim()
    if (trimmed !== '' && !isHttpUrl(trimmed)) throw new Error('sourceUrl 必须是 http(s) 地址')
  }
  if (input.projectId !== undefined) {
    if (typeof input.projectId !== 'string') throw new Error('projectId 必须是字符串')
    const trimmed = input.projectId.trim()
    if (trimmed !== '' && !/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) throw new Error('projectId 格式不合法')
  }
  const meta = writeAssetSidecar(resolved.file, {
    kind: resolved.kind,
    user: {
      ...(input.tags !== undefined ? { tags: input.tags as string[] } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl } : {}),
    },
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
  })
  return { ok: true, meta }
}

export interface CleanupInput {
  rels?: unknown
  root?: string
}

export interface CleanupResult {
  ok: true
  moved: string[]
  failed: Array<{ rel: string; error: string }>
}

function trashStamp(): string {
  const now = new Date()
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
}

function moveFile(src: string, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true })
  let target = dest
  if (existsSync(target)) {
    const ext = extname(dest)
    const stem = dest.slice(0, dest.length - ext.length)
    let n = 1
    while (existsSync(target)) {
      target = `${stem}-${n}${ext}`
      n += 1
    }
  }
  try {
    renameSync(src, target)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'EXDEV') {
      copyFileSync(src, target)
      unlinkSync(src)
    } else {
      throw error
    }
  }
}

/**
 * 把 rels 指向的文件移到 `dataRoot()/.trash/<时间戳>/<原相对路径>`。
 * 媒体文件的侧车会一起移动；根级配置文件与 `.trash` 内的路径一律拒绝。
 */
export function cleanupAssets(input: CleanupInput): CleanupResult {
  const root = input.root ?? dataRoot()
  if (!Array.isArray(input.rels)) throw new Error('rels 必须是数组')
  if (input.rels.length > 500) throw new Error('一次最多清理 500 个文件')
  const stamp = trashStamp()
  const trashDir = join(root, '.trash', stamp)
  const moved: string[] = []
  const failed: Array<{ rel: string; error: string }> = []
  for (const raw of input.rels) {
    const rel = typeof raw === 'string' ? raw : String(raw)
    if (typeof raw !== 'string' || raw.trim() === '') {
      failed.push({ rel, error: 'rel 必须是非空字符串' })
      continue
    }
    const file = resolveRelPath(raw, root)
    if (file === null) {
      failed.push({ rel, error: 'rel 路径不合法（必须相对 dataRoot 且不含 ..）' })
      continue
    }
    const parts = raw.split('/')
    if (parts[0] === '.trash') {
      failed.push({ rel, error: '不能清理回收站内的文件' })
      continue
    }
    if (parts.length === 1 && PROTECTED_ROOT_FILES.has(parts[0]!)) {
      failed.push({ rel, error: '不能清理数据根配置文件' })
      continue
    }
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(file)
    } catch {
      failed.push({ rel, error: '文件不存在' })
      continue
    }
    if (!stat.isFile()) {
      failed.push({ rel, error: '不是文件' })
      continue
    }
    try {
      const dest = join(trashDir, ...parts)
      moveFile(file, dest)
      // 侧车随产物一起移动（存在才移动）
      const sidecar = sidecarPathFor(file)
      if (existsSync(sidecar)) {
        moveFile(sidecar, join(trashDir, ...parts.slice(0, -1), basename(sidecar)))
      }
      moved.push(raw)
    } catch (error) {
      failed.push({ rel, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { ok: true, moved, failed }
}
