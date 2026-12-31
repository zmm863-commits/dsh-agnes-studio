/**
 * 本地生图「一键准备」宿主引擎（1.9.0）。
 *
 * 目标：不会装 ComfyUI 的用户，在设置页点一次「一键准备」就完成：
 *   下载 ComfyUI 官方便携版（NVIDIA / Intel 核显）→ 解压 → 启动 →
 *   从国内源下载推荐模型 → 写入 ComfyUI 地址与默认模型 →
 *   生图页模型下拉立即出现「本地 · ...」并可直接出图。
 *
 * 说明与边界：
 *   · ComfyUI 便携版是 Windows 版（官方只提供 Windows 便携包）；下载走官方
 *     GitHub Release 的 latest 直链，模型走 ModelScope / hf-mirror 国内源。
 *     不把 4GB 级文件重新上传到本仓库的 GitHub Release（单文件 2GB 上限）。
 *   · 解压用随包附带的 7zr.exe（LGPL，vendor/7zip/）；非 Windows 或测试环境可用
 *     AGNES_LOCALGEN_7Z 指定解压命令。
 *   · 一次只跑一个任务；任务状态落盘（dataRoot/localgen/job.json），页面刷新
 *     后能继续显示进度；宿主重启后中断的任务会标成失败并提示重试。
 *   · 失败不静默：每一步都有可读的中文错误，启动日志写到 dataRoot/localgen/comfyui.log。
 *   · 测试夹具环境变量（仅测试用，生产不设）：AGNES_LOCALGEN_COMFY_URL_NVIDIA /
 *     _INTEL（替换官方下载地址）、AGNES_LOCALGEN_MODEL_BASE（替换模型文件地址）、
 *     AGNES_LOCALGEN_7Z（解压命令）。
 */
import {
  closeSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, statfsSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { dirname, isAbsolute, join, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { dataRoot } from './ffmpeg.js'
import { comfyStatus, loadComfyConfig, saveComfyConfig } from './comfyui-engine.js'
import {
  LOCAL_MODEL_PRESETS, LOCAL_PLATFORMS, findLocalPresetById, recommendedPresetFor,
  type LocalModelPreset, type LocalPlatform,
} from './localgen-presets.js'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const START_WAIT_MS = 120_000

/** 本地生图配置（dataRoot/localgen/config.json）。 */
export interface LocalGenConfig {
  /** ComfyUI 便携版所在目录（解压目标目录；其下会找到便携版根目录）。 */
  installDir: string
  /** 当前选择的平台（决定推荐模型、启动哪个便携版）。 */
  platform: LocalPlatform
  /** 首选端口（被占用时自动往后找）。 */
  port: number
}

/** 本地生图任务状态。 */
export type LocalGenJobPhase = 'download-comfy' | 'extract' | 'start' | 'download-model' | 'configure' | 'done' | 'error' | 'canceled'

export interface LocalGenJob {
  id: string
  kind: 'bootstrap' | 'model' | 'install'
  status: 'running' | 'done' | 'error' | 'canceled'
  phase: LocalGenJobPhase
  message: string
  platform?: LocalPlatform
  presetId?: string
  archiveFile?: string
  /** 当前任务的说明（文件 / 包名）。 */
  file?: string
  fileIndex?: number
  fileTotal?: number
  bytes?: number
  totalBytes?: number
  percent?: number
  error?: string
  startedAt: number
  finishedAt?: number
}

/** 检测到的 ComfyUI 便携版。 */
export interface PortableInfo {
  root: string
  platform: LocalPlatform | null
  pythonPath: string
  mainPy: string
  modelsDir: string
}

/** 运行时（dataRoot/localgen/runtime.json）。 */
interface LocalGenRuntime {
  pid: number
  port: number
  installDir: string
  logPath: string
  startedAt: number
}

function localgenDir(): string { return join(dataRoot(), 'localgen') }
function configPath(): string { return join(localgenDir(), 'config.json') }
function runtimePath(): string { return join(localgenDir(), 'runtime.json') }
function jobPath(): string { return join(localgenDir(), 'job.json') }
function downloadsDir(): string { return join(localgenDir(), 'downloads') }
function defaultInstallDir(): string { return join(localgenDir(), 'install') }
function logFilePath(): string { return join(localgenDir(), 'comfyui.log') }

function ensureDir(dir: string): void { mkdirSync(dir, { recursive: true }) }

/** 读配置（没有就默认：dataRoot/localgen/install、NVIDIA、8188）。 */
export function loadLocalGenConfig(): LocalGenConfig {
  try {
    const raw = JSON.parse(readFileSync(configPath(), 'utf8')) as Partial<LocalGenConfig>
    const platform: LocalPlatform = raw.platform === 'intel' ? 'intel' : 'nvidia'
    const port = Number(raw.port)
    return {
      installDir: typeof raw.installDir === 'string' && raw.installDir.trim() !== '' ? raw.installDir : defaultInstallDir(),
      platform,
      port: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : 8188,
    }
  } catch {
    return { installDir: defaultInstallDir(), platform: 'nvidia', port: 8188 }
  }
}

/** 写配置（只更新传入字段）。 */
export function saveLocalGenConfig(patch: Partial<LocalGenConfig>): LocalGenConfig {
  const current = loadLocalGenConfig()
  const next: LocalGenConfig = {
    installDir: patch.installDir !== undefined && String(patch.installDir).trim() !== '' ? resolve(String(patch.installDir).trim()) : current.installDir,
    platform: patch.platform === 'intel' || patch.platform === 'nvidia' ? patch.platform : current.platform,
    port: patch.port !== undefined && Number.isFinite(Number(patch.port)) ? Math.round(Number(patch.port)) : current.port,
  }
  next.port = Math.min(65535, Math.max(1024, next.port))
  ensureDir(localgenDir())
  writeFileSync(configPath(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  return next
}

/** 平台参数校验（路由收到任意字符串时统一走这里）。 */
export function parseLocalPlatform(value: unknown): LocalPlatform | null {
  return value === 'nvidia' || value === 'intel' ? value : null
}

function writeRuntime(runtime: LocalGenRuntime): void {
  ensureDir(localgenDir())
  writeFileSync(runtimePath(), JSON.stringify(runtime, null, 2), { encoding: 'utf8', mode: 0o600 })
}

function readRuntime(): LocalGenRuntime | null {
  try {
    const raw = JSON.parse(readFileSync(runtimePath(), 'utf8')) as Partial<LocalGenRuntime>
    if (typeof raw.pid !== 'number' || typeof raw.port !== 'number' || typeof raw.installDir !== 'string' || typeof raw.logPath !== 'string') return null
    return { pid: raw.pid, port: raw.port, installDir: raw.installDir, logPath: raw.logPath, startedAt: Number(raw.startedAt ?? 0) }
  } catch {
    return null
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

/** 相对读写任务文件（含"上次运行中但宿主重启了"的修正）。 */
function readJobFile(): LocalGenJob | null {
  try {
    const raw = JSON.parse(readFileSync(jobPath(), 'utf8')) as LocalGenJob
    if (raw === null || typeof raw !== 'object' || typeof raw.id !== 'string') return null
    return raw
  } catch {
    return null
  }
}

function writeJobFile(job: LocalGenJob): void {
  try {
    ensureDir(localgenDir())
    writeFileSync(jobPath(), JSON.stringify(job, null, 2), { encoding: 'utf8' })
  } catch { /* 进度写失败不影响任务本身 */ }
}

/** 取当前（最近一次）任务；运行中但本进程没有对应 activeJob → 视为宿主重启中断。 */
export function getLocalGenJob(): LocalGenJob | null {
  const job = readJobFile()
  if (job === null) return null
  if (job.status === 'running' && activeJob?.id !== job.id) {
    job.status = 'error'
    job.phase = 'error'
    job.error = '任务被宿主重启中断，请重新点「一键准备」'
    job.message = job.error
    job.finishedAt = Date.now()
    writeJobFile(job)
  }
  return job
}

let activeJob: LocalGenJob | null = null
let activeAbort: AbortController | null = null

function computePercent(job: LocalGenJob): number | undefined {
  if (typeof job.bytes === 'number' && typeof job.totalBytes === 'number' && job.totalBytes > 0) {
    return Math.max(0, Math.min(100, Math.round((job.bytes / job.totalBytes) * 100)))
  }
  if (typeof job.fileIndex === 'number' && typeof job.fileTotal === 'number' && job.fileTotal > 0) {
    return Math.max(0, Math.min(100, Math.round(((job.fileIndex - 1) / job.fileTotal) * 100)))
  }
  return job.percent
}

function updateJob(job: LocalGenJob, patch: Partial<LocalGenJob>, persist = true): void {
  Object.assign(job, patch)
  job.percent = computePercent(job)
  if (persist) writeJobFile(job)
}

function beginJob(kind: LocalGenJob['kind'], fields: Partial<LocalGenJob>): { job: LocalGenJob } | { error: string } {
  const current = getLocalGenJob()
  if (current !== null && current.status === 'running') return { error: '已有本地生图任务在进行中，请等它结束或先取消' }
  ensureDir(localgenDir())
  const job: LocalGenJob = {
    id: `lg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    kind, status: 'running', phase: 'download-comfy', message: '', startedAt: Date.now(), ...fields,
  }
  activeJob = job
  activeAbort = new AbortController()
  writeJobFile(job)
  void runJob(job, activeAbort.signal)
  return { job }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const err = new Error('任务已取消')
    err.name = 'AbortError'
    throw err
  }
}

function delay(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)) }

/** 磁盘剩余空间检查（拿不到 statfs 就跳过）。 */
function ensureDiskSpace(dir: string, needBytes: number): void {
  if (needBytes <= 0) return
  let probe = resolve(dir)
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) return
    probe = parent
  }
  try {
    const fsAny = statfsSync as unknown as (p: string) => { bavail?: number; bsize?: number }
    const st = fsAny(probe)
    const free = Number(st.bavail ?? 0) * Number(st.bsize ?? 0)
    if (free > 0 && free < needBytes) {
      const gb = (n: number): string => (n / 1024 / 1024 / 1024).toFixed(1)
      throw new Error(`磁盘剩余空间不足：${probe} 只剩 ${gb(free)}GB，本次至少需要 ${gb(needBytes)}GB（下载 + 解压 + 模型）。请清理磁盘。`)
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('磁盘剩余空间不足')) throw error
  }
}

/** 流式下载一个文件（支持 Range 续传；.part 落盘）。 */
async function downloadOne(
  url: string, dest: string, signal: AbortSignal, onProgress: (bytes: number, total: number) => void,
): Promise<void> {
  const part = `${dest}.part`
  ensureDir(dirname(dest))
  const partSize = existsSync(part) ? statSync(part).size : 0
  const headers: Record<string, string> = { 'User-Agent': 'dsh-agnes-studio/1.9.0' }
  if (partSize > 0) headers.Range = `bytes=${partSize}-`
  const resp = await fetch(url, { headers, signal, redirect: 'follow' })
  if (resp.status === 416) {
    // Range 越界：丢掉旧 .part，下一次（或重试）从头下
    try { unlinkSync(part) } catch { /* ignore */ }
    throw new Error('HTTP 416（续传位置越界，已清掉残片）')
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  if (resp.body === null) throw new Error('响应没有内容')
  const append = resp.status === 206 && partSize > 0
  const length = Number(resp.headers.get('content-length') ?? '')
  const base = append ? partSize : 0
  const total = Number.isFinite(length) && length > 0 ? base + length : 0
  let received = base
  onProgress(received, total)
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length
      onProgress(received, total)
      cb(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(resp.body as never), counter, createWriteStream(part, { flags: append ? 'a' : 'w' }))
  if (existsSync(dest)) { try { rmSync(dest, { force: true }) } catch { /* ignore */ } }
  renameSync(part, dest)
}

/** 依次尝试每个国内源；都失败时抛出汇总错误。 */
async function downloadWithFallback(
  urls: Array<{ label: string; url: string }>,
  dest: string,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void,
): Promise<void> {
  if (urls.length === 0) throw new Error('没有可用的下载地址')
  const errors: string[] = []
  for (const item of urls) {
    try {
      await downloadOne(item.url, dest, signal, onProgress)
      return
    } catch (error) {
      if (signal.aborted) throwIfAborted(signal)
      const msg = error instanceof Error ? error.message : String(error)
      errors.push(`${item.label}：${msg}`)
    }
  }
  throw new Error(`下载失败：${errors.join('；')}`)
}

/** 找解压器：随包 7zr.exe（Windows）；测试/其他系统可用 AGNES_LOCALGEN_7Z 覆盖。 */
function resolveSevenZip(): string {
  const override = process.env.AGNES_LOCALGEN_7Z?.trim() ?? ''
  if (override !== '') {
    if (existsSync(override) || !override.includes('/')) return override
    throw new Error(`AGNES_LOCALGEN_7Z 指向的解压器不存在：${override}`)
  }
  if (process.platform === 'win32') {
    const bundled = join(PACKAGE_ROOT, 'vendor', '7zip', '7zr.exe')
    if (existsSync(bundled)) return bundled
    throw new Error('安装包里缺少解压工具（vendor/7zip/7zr.exe）；请重新安装插件，或手动解压后选择已有目录')
  }
  throw new Error('当前系统不是 Windows，无法运行随包的 7zr.exe；请手动解压 ComfyUI 便携版后选择已有目录（或在设置里填手动地址）')
}

/** 解压 7z 到目标目录；等待结束，失败带输出尾。 */
async function extractArchive(archive: string, destDir: string, signal: AbortSignal): Promise<void> {
  ensureDir(destDir)
  const sevenZip = resolveSevenZip()
  await new Promise<void>((resolvePromise, reject) => {
    let output = ''
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(sevenZip, ['x', '-y', '-bd', `-o${destDir}`, archive], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(new Error(`无法启动解压工具：${error instanceof Error ? error.message : String(error)}`))
      return
    }
    const append = (chunk: Buffer): void => { output = (output + chunk.toString()).slice(-4000) }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const onAbort = (): void => { try { child.kill() } catch { /* ignore */ } }
    signal.addEventListener('abort', onAbort, { once: true })
    child.once('error', (error) => {
      signal.removeEventListener('abort', onAbort)
      reject(new Error(`解压工具启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) { const err = new Error('任务已取消'); err.name = 'AbortError'; reject(err); return }
      if (code === 0) { resolvePromise(); return }
      reject(new Error(`解压失败（退出码 ${String(code)}）：${output.trim().slice(-400) || '没有输出'}`))
    })
  })
}

/** 判断一个目录是不是 ComfyUI 便携版根目录。 */
function probePortable(root: string): PortableInfo | null {
  if (!existsSync(join(root, 'ComfyUI', 'main.py'))) return null
  const pyDir = join(root, 'python_embeded')
  const candidates = process.platform === 'win32'
    ? ['python.exe', 'python']
    : ['python', 'python.exe']
  let pythonPath = ''
  for (const name of candidates) {
    const p = join(pyDir, name)
    if (existsSync(p)) { pythonPath = p; break }
  }
  if (pythonPath === '') return null
  let platform: LocalPlatform | null = null
  const lower = basename(root).toLowerCase()
  if (lower.includes('intel')) platform = 'intel'
  else if (lower.includes('nvidia') || lower === 'comfyui_windows_portable') platform = 'nvidia'
  if (platform === null && existsSync(join(root, 'run_intel_gpu.bat'))) platform = 'intel'
  if (platform === null && existsSync(join(root, 'run_nvidia_gpu.bat'))) platform = 'nvidia'
  return { root, platform, pythonPath, mainPy: join(root, 'ComfyUI', 'main.py'), modelsDir: join(root, 'ComfyUI', 'models') }
}

/**
 * 在目录里找 ComfyUI 便携版（目录本身或最多两层子目录）。
 * prefer 优先返回匹配平台的；onlyPlatform 时只认匹配平台。
 */
export function detectPortableInDir(dir: string, prefer?: LocalPlatform, onlyPlatform = false): PortableInfo | null {
  const start = resolve(dir)
  if (!existsSync(start)) return null
  const found: Array<{ info: PortableInfo; depth: number; platformMatch: boolean }> = []
  const visit = (current: string, depth: number): void => {
    if (depth > 2) return
    const info = probePortable(current)
    if (info !== null) {
      found.push({ info, depth, platformMatch: prefer !== undefined && info.platform === prefer })
      return
    }
    let entries: string[] = []
    try { entries = readdirSync(current, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) } catch { return }
    for (const name of entries) {
      if (name === 'node_modules' || name.startsWith('.')) continue
      visit(join(current, name), depth + 1)
    }
  }
  visit(start, 0)
  const usable = onlyPlatform && prefer !== undefined ? found.filter(f => f.platformMatch) : found
  if (usable.length === 0) return null
  usable.sort((a, b) => {
    const pa = prefer !== undefined && a.info.platform === prefer ? 0 : 1
    const pb = prefer !== undefined && b.info.platform === prefer ? 0 : 1
    if (pa !== pb) return pa - pb
    if (a.depth !== b.depth) return a.depth - b.depth
    // 平台未知的（旧/混装目录）排在最后
    return (a.info.platform === null ? 1 : 0) - (b.info.platform === null ? 1 : 0)
  })
  return usable[0]!.info
}

/** 预设的文件是否都在（checkpoints 等按 ComfyUI/models/<folder>/<name> 检查）。 */
function presetInstalled(info: PortableInfo, preset: LocalModelPreset): boolean {
  return preset.files.every((file) => {
    const p = join(info.modelsDir, file.folder, file.name)
    try { return existsSync(p) && statSync(p).size > 0 } catch { return false }
  })
}

/** 给 /api/models 用：已安装的本地预设模型（`comfyui:local-<id>`）。 */
export function installedLocalModelEntries(): Array<{ id: string; label: string; presetId: string }> {
  const config = loadLocalGenConfig()
  const info = detectPortableInDir(config.installDir, config.platform)
  if (info === null) return []
  return LOCAL_MODEL_PRESETS.filter(p => presetInstalled(info, p)).map(p => ({
    id: p.modelId, label: `本地 · ${p.modelLabel}`, presetId: p.id,
  }))
}

/** 某个预设模型是否已安装（generate 路由用；也接受 `local-<id>` 形式）。 */
export function isLocalPresetInstalled(presetId: string): boolean {
  const preset = findLocalPresetById(presetId)
  if (preset === undefined) return false
  const config = loadLocalGenConfig()
  const info = detectPortableInDir(config.installDir, config.platform)
  return info !== null && presetInstalled(info, preset)
}

function platformDef(platform: LocalPlatform): { downloadUrl: string; archiveName: string; downloadSizeMB: number } {
  const def = LOCAL_PLATFORMS[platform]
  const override = process.env[`AGNES_LOCALGEN_COMFY_URL_${platform.toUpperCase()}`]?.trim() ?? ''
  return { downloadUrl: override !== '' ? override : def.downloadUrl, archiveName: def.archiveName, downloadSizeMB: def.downloadSizeMB }
}

function presetUrls(preset: LocalModelPreset, file: LocalModelPreset['files'][number]): Array<{ label: string; url: string }> {
  const base = process.env.AGNES_LOCALGEN_MODEL_BASE?.trim() ?? ''
  if (base !== '') {
    return [{ label: 'fixture', url: `${base.replace(/\/+$/, '')}/${encodeURIComponent(preset.id)}/${file.folder}/${encodeURIComponent(file.name)}` }]
  }
  return file.urls
}

/** 下载一个预设的全部模型文件（已存在的跳过）。 */
async function downloadPreset(
  job: LocalGenJob, info: PortableInfo, preset: LocalModelPreset, signal: AbortSignal,
): Promise<void> {
  const total = preset.files.length
  for (let i = 0; i < preset.files.length; i++) {
    throwIfAborted(signal)
    const file = preset.files[i]!
    const dest = join(info.modelsDir, file.folder, file.name)
    if (existsSync(dest) && statSync(dest).size > 0) continue
    updateJob(job, {
      phase: 'download-model',
      message: `正在下载模型：${preset.title}（${i + 1}/${total}）→ ${file.folder}/${file.name}`,
      file: `${file.folder}/${file.name}`, fileIndex: i + 1, fileTotal: total,
      bytes: 0, totalBytes: Math.round(file.sizeBytes), percent: 0,
    })
    let lastWrite = 0
    await downloadWithFallback(presetUrls(preset, file), dest, signal, (bytes, contentTotal) => {
      const now = Date.now()
      if (now - lastWrite < 350 && bytes < contentTotal) return
      lastWrite = now
      updateJob(job, { bytes, totalBytes: contentTotal > 0 ? contentTotal : Math.round(file.sizeBytes) })
    })
    if (!existsSync(dest) || statSync(dest).size <= 0) throw new Error(`模型文件下载后为空：${file.folder}/${file.name}`)
  }
  updateJob(job, { bytes: undefined, totalBytes: undefined, fileIndex: undefined, fileTotal: undefined, percent: 100 })
}

/** 下载对应平台的 ComfyUI 便携包。 */
async function downloadComfyArchive(job: LocalGenJob, platform: LocalPlatform, archive: string, signal: AbortSignal): Promise<void> {
  const def = platformDef(platform)
  ensureDir(dirname(archive))
  updateJob(job, {
    phase: 'download-comfy',
    message: `正在下载 ComfyUI 便携版（${LOCAL_PLATFORMS[platform].packageLabel}，约 ${(def.downloadSizeMB / 1024).toFixed(1)}GB）…`,
    file: def.archiveName, bytes: 0, totalBytes: def.downloadSizeMB * 1024 * 1024, percent: 0,
  })
  let lastWrite = 0
  await downloadWithFallback([{ label: 'GitHub', url: def.downloadUrl }], archive, signal, (bytes, contentTotal) => {
    const now = Date.now()
    if (now - lastWrite < 350 && (contentTotal === 0 || bytes < contentTotal)) return
    lastWrite = now
    updateJob(job, { bytes, totalBytes: contentTotal > 0 ? contentTotal : def.downloadSizeMB * 1024 * 1024 })
  })
  if (!existsSync(archive) || statSync(archive).size <= 0) throw new Error('ComfyUI 安装包下载后为空，请重试')
  updateJob(job, { bytes: undefined, totalBytes: undefined })
}

/** 把 ComfyUI 的 baseUrl 写进 comfy 配置（保留令牌与默认 checkpoint）。 */
function writeComfyBaseUrl(baseUrl: string): void {
  const current = loadComfyConfig()
  saveComfyConfig({ baseUrl, token: current.token, checkpoint: current.checkpoint })
}

/** 选中一个本地预设后，把默认 checkpoint 字段也写对（仅单文件预设）。 */
function activatePresetCheckpoint(preset: LocalModelPreset): void {
  if (preset.workflow !== 'sd15-lcm') return
  const ck = preset.files.find(f => f.folder === 'checkpoints')
  if (ck === undefined) return
  const current = loadComfyConfig()
  if (current.checkpoint === ck.name) return
  saveComfyConfig({ ...current, checkpoint: ck.name })
}

// ─── 启动 / 停止 ComfyUI ───────────────────────────────────────────────────

async function portFree(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolvePromise) => {
    const srv = createServer()
    srv.once('error', () => resolvePromise(false))
    srv.once('listening', () => { srv.close(() => resolvePromise(true)) })
    srv.listen(port, '127.0.0.1')
  })
}

async function pickPort(preferred: number): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const p = preferred + i
    if (p > 65535) break
    if (await portFree(p)) return p
  }
  throw new Error(`端口 ${preferred}–${preferred + 19} 都被占用；请关闭占用程序或在高级设置改端口`)
}

function tailLog(maxChars = 1500): string {
  try {
    const text = readFileSync(logFilePath(), 'utf8')
    return text.slice(-maxChars).trim()
  } catch {
    return ''
  }
}

export interface StartLocalComfyResult {
  ok: boolean
  detail: string
  port?: number
  ready?: boolean
  pid?: number
}

/** 启动本机 ComfyUI 便携版并等它就绪（写入 comfy 配置）。 */
export async function startLocalComfy(opts: { platform?: LocalPlatform; waitMs?: number } = {}): Promise<StartLocalComfyResult> {
  const config = loadLocalGenConfig()
  if (opts.platform !== undefined) saveLocalGenConfig({ platform: opts.platform })
  const platform = opts.platform ?? config.platform
  const waitMs = Math.max(5_000, Math.min(START_WAIT_MS, opts.waitMs ?? START_WAIT_MS))
  const info = detectPortableInDir(config.installDir, platform)
  if (info === null) {
    return { ok: false, detail: '还没有安装 ComfyUI 便携版：先在设置页点「一键准备」，或选择已有 ComfyUI 目录' }
  }
  const current = readRuntime()
  if (current !== null && pidAlive(current.pid)) {
    const baseUrl = `http://127.0.0.1:${current.port}`
    const deadline = Date.now() + waitMs
    let lastDetail = ''
    while (Date.now() < deadline) {
      const st = await comfyStatus({ baseUrl, token: '', checkpoint: '' }, 1500)
      lastDetail = st.detail
      if (st.ok) {
        writeComfyBaseUrl(baseUrl)
        return { ok: true, detail: st.detail, port: current.port, ready: true, pid: current.pid }
      }
      await delay(800)
    }
    return { ok: false, detail: `ComfyUI 进程已在运行（端口 ${current.port}）但还没响应：${lastDetail}（可稍后重试或查看启动日志）`, port: current.port, pid: current.pid }
  }
  ensureDir(info.root)
  let port = config.port
  let free = false
  try {
    free = await portFree(port)
  } catch { /* 让 pickPort 统一处理 */ }
  if (!free) {
    try { port = await pickPort(port) } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }
  ensureDir(localgenDir())
  const logPath = logFilePath()
  let logFd: number
  try { logFd = openSync(logPath, 'a') } catch { logFd = -1 }
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(info.pythonPath, ['-s', info.mainPy, '--windows-standalone-build', '--listen', '127.0.0.1', '--port', String(port)], {
      cwd: info.root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd >= 0 ? logFd : 'ignore', logFd >= 0 ? logFd : 'ignore'],
      env: { ...process.env },
    })
  } catch (error) {
    if (logFd >= 0) { try { closeSync(logFd) } catch { /* ignore */ } }
    return { ok: false, detail: `启动 ComfyUI 失败：${error instanceof Error ? error.message : String(error)}` }
  }
  if (logFd >= 0) { try { closeSync(logFd) } catch { /* ignore */ } }
  const pid = child.pid ?? 0
  if (pid <= 0) return { ok: false, detail: '启动 ComfyUI 失败：没有拿到进程号' }
  let spawnError = ''
  child.once('error', (err) => { spawnError = err.message })
  try { child.unref() } catch { /* ignore */ }
  const runtime: LocalGenRuntime = { pid, port, installDir: info.root, logPath, startedAt: Date.now() }
  writeRuntime(runtime)
  const baseUrl = `http://127.0.0.1:${port}`
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    await delay(800)
    if (spawnError !== '') {
      try { rmSync(runtimePath(), { force: true }) } catch { /* ignore */ }
      return { ok: false, detail: `启动 ComfyUI 失败：${spawnError}` }
    }
    if (!pidAlive(pid)) {
      try { rmSync(runtimePath(), { force: true }) } catch { /* ignore */ }
      const log = tailLog(500)
      return { ok: false, detail: `ComfyUI 进程提前退出${log !== '' ? `：${log.slice(-300)}` : '（查看 dataRoot/localgen/comfyui.log）'}` }
    }
    const st = await comfyStatus({ baseUrl, token: '', checkpoint: '' }, 1500)
    if (st.ok) {
      writeComfyBaseUrl(baseUrl)
      return { ok: true, detail: `ComfyUI 已启动（端口 ${port}）`, port, ready: true, pid }
    }
  }
  return { ok: false, detail: `ComfyUI 进程已启动（端口 ${port}），但 ${Math.round(waitMs / 1000)} 秒内还没就绪（首次启动/加载可能较慢）；稍后刷新状态，或查看启动日志`, port, pid }
}

/** 停止本机 ComfyUI（按运行时记录的进程树）。 */
export async function stopLocalComfy(): Promise<{ ok: boolean; detail: string }> {
  const runtime = readRuntime()
  if (runtime === null) return { ok: true, detail: '没有正在运行的本地 ComfyUI' }
  if (!pidAlive(runtime.pid)) {
    try { rmSync(runtimePath(), { force: true }) } catch { /* ignore */ }
    return { ok: true, detail: '本地 ComfyUI 进程已经结束' }
  }
  const pid = runtime.pid
  if (process.platform === 'win32') {
    await new Promise<void>((resolvePromise) => {
      try {
        const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        k.once('close', () => resolvePromise())
        k.once('error', () => resolvePromise())
      } catch { resolvePromise() }
    })
  } else {
    try { process.kill(-pid, 'SIGTERM') } catch { try { process.kill(pid, 'SIGTERM') } catch { /* ignore */ } }
    const deadline = Date.now() + 4000
    while (Date.now() < deadline && pidAlive(pid)) await delay(200)
    if (pidAlive(pid)) {
      try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch { /* ignore */ } }
      await delay(400)
    }
  }
  try { rmSync(runtimePath(), { force: true }) } catch { /* ignore */ }
  return { ok: !pidAlive(pid), detail: pidAlive(pid) ? '停止超时：进程仍在运行，请手动结束后重试' : '已停止本地 ComfyUI' }
}

/** 读日志尾部（设置页点开「查看日志」时调用）。 */
export function readLocalGenLogs(maxLines = 80): { ok: boolean; text: string; path: string } {
  try {
    const raw = readFileSync(logFilePath(), 'utf8').slice(-12_000)
    const lines = raw.split(/\r?\n/)
    return { ok: true, text: lines.slice(-maxLines).join('\n'), path: logFilePath() }
  } catch {
    return { ok: false, text: '', path: logFilePath() }
  }
}

// ─── 任务入口 ──────────────────────────────────────────────────────────────

/** 一键准备（可选平台 / 模型）。 */
export function startBootstrapJob(input: { platform?: LocalPlatform; presetId?: string } = {}): { ok: true; job: LocalGenJob } | { ok: false; error: string } {
  const config = loadLocalGenConfig()
  const platform = input.platform ?? config.platform
  const presetId = input.presetId ?? recommendedPresetFor(platform).id
  const preset = findLocalPresetById(presetId)
  if (preset === undefined) return { ok: false, error: `未知的模型预设：${presetId}` }
  saveLocalGenConfig({ platform })
  const started = beginJob('bootstrap', { platform, presetId, phase: 'download-comfy', message: '准备中…' })
  if ('error' in started) return { ok: false, error: started.error }
  return { ok: true, job: started.job }
}

/** 只下载一个模型预设（ComfyUI 已安装时用）。 */
export function startModelJob(input: { presetId?: string }): { ok: true; job: LocalGenJob } | { ok: false; error: string } {
  const preset = input.presetId === undefined ? undefined : findLocalPresetById(input.presetId)
  if (preset === undefined) return { ok: false, error: `未知的模型预设：${String(input.presetId ?? '')}` }
  const config = loadLocalGenConfig()
  const info = detectPortableInDir(config.installDir, config.platform)
  if (info === null) return { ok: false, error: '还没有安装 ComfyUI：先点「一键准备」，或选择已有 ComfyUI 目录' }
  const started = beginJob('model', { presetId: preset.id, platform: config.platform, phase: 'download-model', message: '准备下载模型…' })
  if ('error' in started) return { ok: false, error: started.error }
  return { ok: true, job: started.job }
}

/** 解压一个已下载好的安装包（用户自己从浏览器下载的 7z）。 */
export function startInstallJob(input: { file?: string; platform?: LocalPlatform }): { ok: true; job: LocalGenJob } | { ok: false; error: string } {
  const raw = String(input.file ?? '').trim()
  if (raw === '') return { ok: false, error: '请填写已下载的 .7z 安装包路径' }
  const file = isAbsolute(raw) ? raw : resolve(raw)
  if (!existsSync(file)) return { ok: false, error: `找不到安装包：${file}` }
  try {
    if (!statSync(file).isFile()) return { ok: false, error: `安装包路径不是文件：${file}` }
  } catch { return { ok: false, error: `无法读取安装包：${file}` } }
  const platform = input.platform ?? loadLocalGenConfig().platform
  saveLocalGenConfig({ platform })
  const started = beginJob('install', { archiveFile: file, platform, phase: 'extract', message: '准备解压…' })
  if ('error' in started) return { ok: false, error: started.error }
  return { ok: true, job: started.job }
}

/** 选择已有 ComfyUI 便携版目录。 */
export function locateLocalComfyDir(input: { dir?: string; platform?: LocalPlatform }): { ok: true; info: PortableInfo } | { ok: false; error: string } {
  const raw = String(input.dir ?? '').trim()
  if (raw === '') return { ok: false, error: '请填写 ComfyUI 便携版目录（含 python_embeded 与 ComfyUI/main.py）' }
  const dir = isAbsolute(raw) ? raw : resolve(raw)
  if (!existsSync(dir)) return { ok: false, error: `目录不存在：${dir}` }
  const runtime = readRuntime()
  if (runtime !== null && pidAlive(runtime.pid)) return { ok: false, error: '本地 ComfyUI 正在运行；先停止再更换目录' }
  const config = loadLocalGenConfig()
  const platform = input.platform ?? config.platform
  const info = detectPortableInDir(dir, platform)
  if (info === null) return { ok: false, error: '这个目录下没有找到 ComfyUI 便携版（需要 python_embeded 和 ComfyUI/main.py）；请选择解压后的 ComfyUI_windows_portable 或 ComfyUI_windows_portable_intel 目录' }
  const nextPlatform = info.platform ?? platform
  saveLocalGenConfig({ installDir: info.root, platform: nextPlatform })
  return { ok: true, info }
}

/** 取消当前任务。 */
export function cancelLocalGenJob(): { ok: boolean; detail: string } {
  const job = getLocalGenJob()
  if (job === null || job.status !== 'running') return { ok: false, detail: '当前没有运行中的任务' }
  if (activeJob?.id === job.id && activeAbort !== null) {
    activeAbort.abort()
    return { ok: true, detail: '正在取消当前任务…' }
  }
  return { ok: false, detail: '任务不在本进程中运行，请稍后重试' }
}

async function runBootstrap(job: LocalGenJob, signal: AbortSignal): Promise<void> {
  const platform = job.platform ?? loadLocalGenConfig().platform
  const preset = findLocalPresetById(job.presetId ?? recommendedPresetFor(platform).id)
  if (preset === undefined) throw new Error('未知的模型预设')
  let config = loadLocalGenConfig()
  let info = detectPortableInDir(config.installDir, platform, true)
  if (info === null) {
    const def = platformDef(platform)
    const archive = join(downloadsDir(), def.archiveName)
    const missingModelBytes = preset.files.reduce((sum, f) => sum + f.sizeBytes, 0)
    ensureDiskSpace(config.installDir, (2.5 * 1024 * 1024 * 1024) + missingModelBytes)
    if (!existsSync(archive)) {
      await downloadComfyArchive(job, platform, archive, signal)
    }
    throwIfAborted(signal)
    updateJob(job, { phase: 'extract', message: '正在解压 ComfyUI 便携版（1–3 分钟，请稍候）…', file: basename(archive), bytes: undefined, totalBytes: undefined, fileIndex: undefined, fileTotal: undefined })
    await extractArchive(archive, config.installDir, signal)
    info = detectPortableInDir(config.installDir, platform, true)
    if (info === null) throw new Error('解压完成但没有找到 ComfyUI 便携版（需要 python_embeded 和 ComfyUI/main.py）；压缩包可能不完整，请重新下载')
    if (info.platform !== null && info.platform !== platform) throw new Error(`解压出的便携版是 ${info.platform} 版，与所选平台 ${platform} 不一致`)
    saveLocalGenConfig({ platform })
  } else {
    // 已安装：跳过下载和解压
    updateJob(job, { phase: 'start', message: 'ComfyUI 已安装，跳过下载与解压' })
  }
  throwIfAborted(signal)
  updateJob(job, { phase: 'start', message: '正在启动 ComfyUI 并等待就绪（首次启动约 10–60 秒）…' })
  const started = await startLocalComfy({ platform, waitMs: START_WAIT_MS })
  if (!started.ok) throw new Error(started.detail)
  throwIfAborted(signal)
  // 已安装的模型文件跳过下载；缺失的从国内源下载
  const missing = preset.files.filter((f) => {
    const p = join(info!.modelsDir, f.folder, f.name)
    try { return !(existsSync(p) && statSync(p).size > 0) } catch { return true }
  })
  if (missing.length > 0) {
    const need = missing.reduce((sum, f) => sum + f.sizeBytes, 0)
    ensureDiskSpace(info!.root, need + 1.5 * 1024 * 1024 * 1024)
  }
  updateJob(job, { phase: 'download-model', message: `正在准备模型：${preset.title}（约 ${(preset.downloadSizeMB / 1024).toFixed(1)}GB，国内源）…` })
  await downloadPreset(job, info!, preset, signal)
  throwIfAborted(signal)
  updateJob(job, { phase: 'configure', message: '正在写入本地模型配置…' })
  activatePresetCheckpoint(preset)
  updateJob(job, { phase: 'done', message: `准备完成：${preset.title} 已就绪，可以到生图页选「本地 · ${preset.modelLabel}」出图` })
}

async function runModelJob(job: LocalGenJob, signal: AbortSignal): Promise<void> {
  const preset = findLocalPresetById(job.presetId ?? '')
  if (preset === undefined) throw new Error('未知的模型预设')
  const config = loadLocalGenConfig()
  const info = detectPortableInDir(config.installDir, config.platform)
  if (info === null) throw new Error('还没有安装 ComfyUI 便携版：先点「一键准备」或选择已有目录')
  const need = preset.files.reduce((sum, f) => sum + f.sizeBytes, 0)
  ensureDiskSpace(info.root, need + 1.5 * 1024 * 1024 * 1024)
  updateJob(job, { phase: 'download-model', message: `正在下载模型：${preset.title}（约 ${(preset.downloadSizeMB / 1024).toFixed(1)}GB，国内源）…` })
  await downloadPreset(job, info, preset, signal)
  throwIfAborted(signal)
  updateJob(job, { phase: 'configure', message: '正在写入本地模型配置…' })
  activatePresetCheckpoint(preset)
  updateJob(job, { phase: 'done', message: `模型已就绪：${preset.title}` })
}

async function runInstallJob(job: LocalGenJob, signal: AbortSignal): Promise<void> {
  const archive = job.archiveFile ?? ''
  if (archive === '' || !existsSync(archive)) throw new Error('安装包不存在')
  const platform = job.platform ?? loadLocalGenConfig().platform
  const config = loadLocalGenConfig()
  ensureDiskSpace(config.installDir, 3 * 1024 * 1024 * 1024)
  updateJob(job, { phase: 'extract', message: '正在解压安装包（1–3 分钟）…', file: basename(archive), bytes: undefined, totalBytes: undefined })
  await extractArchive(archive, config.installDir, signal)
  const info = detectPortableInDir(config.installDir, platform)
  if (info === null) throw new Error('解压完成但没有找到 ComfyUI 便携版（需要 python_embeded 和 ComfyUI/main.py）')
  saveLocalGenConfig({ installDir: info.root, platform: info.platform ?? platform })
  updateJob(job, { phase: 'done', message: '安装完成：ComfyUI 便携版已解压，点「启动 ComfyUI」即可' })
}

async function runJob(job: LocalGenJob, signal: AbortSignal): Promise<void> {
  try {
    if (job.kind === 'bootstrap') await runBootstrap(job, signal)
    else if (job.kind === 'model') await runModelJob(job, signal)
    else await runInstallJob(job, signal)
    if (job.status === 'running') {
      job.status = 'done'
      if (job.phase !== 'done') job.phase = 'done'
      if (job.finishedAt === undefined) job.finishedAt = Date.now()
      writeJobFile(job)
    }
  } catch (error) {
    const aborted = signal.aborted || (error instanceof Error && error.name === 'AbortError')
    job.status = aborted ? 'canceled' : 'error'
    job.phase = aborted ? 'canceled' : 'error'
    job.error = aborted ? '任务已取消' : (error instanceof Error ? error.message : String(error))
    job.message = job.error
    job.finishedAt = Date.now()
    writeJobFile(job)
  } finally {
    if (activeJob?.id === job.id) { activeJob = null; activeAbort = null }
  }
}

// ─── 状态（给设置页） ───────────────────────────────────────────────────────

let reachableCache: { key: string; at: number; result: boolean } | null = null

/** 组装设置页需要的全部状态。 */
export async function getLocalGenState(): Promise<Record<string, unknown>> {
  const config = loadLocalGenConfig()
  const info = detectPortableInDir(config.installDir, config.platform)
  const runtime = readRuntime()
  const alive = runtime !== null && pidAlive(runtime.pid)
  let reachable = false
  if (alive) {
    const baseUrl = `http://127.0.0.1:${runtime!.port}`
    const now = Date.now()
    if (reachableCache !== null && reachableCache.key === baseUrl && now - reachableCache.at < 1500) {
      reachable = reachableCache.result
    } else {
      const st = await comfyStatus({ baseUrl, token: '', checkpoint: '' }, 1200)
      reachable = st.ok
      reachableCache = { key: baseUrl, at: now, result: reachable }
    }
  }
  const comfy = loadComfyConfig()
  const recommended: Record<LocalPlatform, string> = {
    nvidia: recommendedPresetFor('nvidia').id,
    intel: recommendedPresetFor('intel').id,
  }
  return {
    windows: process.platform === 'win32',
    platform: config.platform,
    installDir: config.installDir,
    defaultInstallDir: defaultInstallDir(),
    port: config.port,
    portable: info === null ? null : { root: info.root, platform: info.platform, hasPython: true },
    runtime: alive && runtime !== null ? { pid: runtime.pid, port: runtime.port, running: true, reachable } : null,
    comfy: { baseUrl: comfy.baseUrl, checkpoint: comfy.checkpoint },
    recommended,
    platforms: Object.values(LOCAL_PLATFORMS).map(p => ({
      id: p.id, label: p.label, packageLabel: p.packageLabel, downloadSizeMB: p.downloadSizeMB,
      downloadUrl: p.downloadUrl, requirements: p.requirements, rootHint: p.rootHint, launcher: p.launcher, releasePage: p.releasePage,
    })),
    presets: LOCAL_MODEL_PRESETS.map(p => ({
      id: p.id, modelId: p.modelId, title: p.title, modelLabel: p.modelLabel, workflow: p.workflow,
      recommendedFor: p.recommendedFor, steps: p.steps, cfg: p.cfg, baseSize: p.baseSize, vramHint: p.vramHint,
      downloadSizeMB: p.downloadSizeMB, license: p.license, licenseUrl: p.licenseUrl, notes: p.notes, links: p.links,
      files: p.files.map(f => ({ folder: f.folder, name: f.name, sizeMB: Math.round(f.sizeBytes / 1024 / 1024 * 10) / 10 })),
      installed: info !== null && presetInstalled(info, p),
    })),
    job: getLocalGenJob(),
    logPath: logFilePath(),
  }
}

/** 设置端口 / 平台等（路由 POST /api/localgen/config）。 */
export function updateLocalGenConfig(input: { platform?: unknown; port?: unknown }): { ok: true; config: LocalGenConfig } | { ok: false; error: string } {
  const patch: Partial<LocalGenConfig> = {}
  if (input.platform !== undefined) {
    const p = parseLocalPlatform(input.platform)
    if (p === null) return { ok: false, error: '平台只能是 nvidia 或 intel' }
    patch.platform = p
  }
  if (input.port !== undefined) {
    const n = Number(input.port)
    if (!Number.isFinite(n) || n < 1024 || n > 65535) return { ok: false, error: '端口必须是 1024–65535 的整数' }
    patch.port = Math.round(n)
  }
  return { ok: true, config: saveLocalGenConfig(patch) }
}
