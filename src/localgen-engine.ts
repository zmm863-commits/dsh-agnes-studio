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
  closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, statfsSync, symlinkSync, unlinkSync, writeFileSync, writeSync,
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
  LINUX_COMFY_SOURCES, LINUX_PYTHON, LINUX_PYPI_EXTRA_INDEXES, LINUX_PYPI_INDEX, LINUX_TORCH_INDEXES,
  LINUX_UV_INDEXES, LOCAL_LINUX_PLATFORMS, LOCAL_MODEL_PRESETS, LOCAL_PLATFORMS, findLocalPresetById,
  recommendedPresetFor, type LocalModelPreset, type LocalPlatform, type WindowsPlatform,
} from './localgen-presets.js'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 启动等待上限：容器 / 慢盘（如 /dsh 卷）上首次导入 torch 可能超过 2 分钟，2026-12-31 实测一键准备 120 秒超时；放宽到 300 秒
const START_WAIT_MS = 300_000

/**
 * 当前宿主系统（win32 / linux / other）。
 * AGNES_LOCALGEN_OS 仅供测试在 Linux 上模拟 Windows 便携版分支（不用于生产）。
 */
function hostOS(): 'win32' | 'linux' | 'other' {
  const override = process.env.AGNES_LOCALGEN_OS?.trim() ?? ''
  if (override === 'win32' || override === 'linux') return override
  return process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : 'other'
}

/** Linux 硬件探测结果。 */
export interface LinuxHardware {
  platform: LocalPlatform
  nvidia: boolean
  intel: boolean
  detail: string
}

let linuxHardwareCache: LinuxHardware | null = null

/**
 * Linux 上检测 NVIDIA / Intel 显卡：NVIDIA 需要 /dev/nvidia0；Intel 需要 /dev/dri/renderD*
 * 且对应的 /sys/class/drm/cardN/device/vendor == 0x8086（Arc / Core Ultra 核显）。都没有就 CPU。
 * 容器里只暴露宿主 sysfs、没映射 /dev/dri 或 /dev/nvidia* 时按 CPU 处理并提示。
 */
export function detectLinuxHardware(): LinuxHardware {
  if (hostOS() !== 'linux') return { platform: 'cpu', nvidia: false, intel: false, detail: '非 Linux' }
  const forced = process.env.AGNES_LOCALGEN_FORCE_HARDWARE?.trim() ?? ''
  if (forced === 'cpu' || forced === 'nvidia' || forced === 'intel') {
    return { platform: forced, nvidia: forced === 'nvidia', intel: forced === 'intel', detail: '测试指定硬件' }
  }
  if (linuxHardwareCache !== null) return linuxHardwareCache
  // 必须同时有「容器 / 宿主里可用的设备节点」才算有显卡：容器可能只暴露宿主 sysfs
  // （/sys/class/drm 能看到 Intel），但没映射 /dev/dri，实际无法用 GPU。
  let nvidia = false
  try { nvidia = existsSync('/dev/nvidia0') } catch { /* ignore */ }
  let intel = false
  try {
    const dri = existsSync('/dev/dri') ? readdirSync('/dev/dri') : []
    const hasRender = dri.some(entry => /^renderD\d+$/.test(entry))
    if (hasRender) {
      for (const entry of readdirSync('/sys/class/drm')) {
        if (!/^(card|renderD)\d+$/.test(entry)) continue
        try {
          const vendor = readFileSync(`/sys/class/drm/${entry}/device/vendor`, 'utf8').trim().toLowerCase()
          if (vendor === '0x8086') { intel = true; break }
        } catch { /* ignore */ }
      }
    }
  } catch { /* /dev/dri 或 /sys 不可读 → 不当作有 Intel 显卡 */ }
  const platform: LocalPlatform = nvidia ? 'nvidia' : intel ? 'intel' : 'cpu'
  const detail = nvidia ? '检测到 NVIDIA 显卡' : intel ? '检测到 Intel 显卡/核显' : '未检测到 NVIDIA / Intel 显卡，使用 CPU'
  linuxHardwareCache = { platform, nvidia, intel, detail }
  return linuxHardwareCache
}

function defaultPlatform(): LocalPlatform {
  if (hostOS() === 'win32') return 'nvidia'
  return detectLinuxHardware().platform
}

function isLocalPlatform(value: unknown): value is LocalPlatform {
  return value === 'nvidia' || value === 'intel' || value === 'cpu'
}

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
export type LocalGenJobPhase = 'download-python' | 'download-comfy' | 'extract' | 'install-runtime' | 'start' | 'download-model' | 'configure' | 'done' | 'error' | 'canceled'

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
  /** 当前下载速度（字节/秒）与预计剩余秒数（仅下载阶段有值，1.9.2）。 */
  speedBps?: number
  etaSeconds?: number
  error?: string
  startedAt: number
  finishedAt?: number
}

/** 检测到的 ComfyUI 安装（Windows 便携版 或 Linux 独立安装）。 */
export interface PortableInfo {
  root: string
  platform: LocalPlatform | null
  pythonPath: string
  mainPy: string
  modelsDir: string
  /** windows = 官方便携版；linux = 本插件在 Linux 上装的独立 Python + 源码 + PyTorch。 */
  kind: 'windows' | 'linux'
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
    const platform: LocalPlatform = isLocalPlatform(raw.platform) ? raw.platform : defaultPlatform()
    const port = Number(raw.port)
    return {
      installDir: typeof raw.installDir === 'string' && raw.installDir.trim() !== '' ? raw.installDir : defaultInstallDir(),
      platform,
      port: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : 8188,
    }
  } catch {
    return { installDir: defaultInstallDir(), platform: defaultPlatform(), port: 8188 }
  }
}

/** 写配置（只更新传入字段）。 */
export function saveLocalGenConfig(patch: Partial<LocalGenConfig>): LocalGenConfig {
  const current = loadLocalGenConfig()
  const next: LocalGenConfig = {
    installDir: patch.installDir !== undefined && String(patch.installDir).trim() !== '' ? resolve(String(patch.installDir).trim()) : current.installDir,
    platform: isLocalPlatform(patch.platform) ? patch.platform : current.platform,
    port: patch.port !== undefined && Number.isFinite(Number(patch.port)) ? Math.round(Number(patch.port)) : current.port,
  }
  next.port = Math.min(65535, Math.max(1024, next.port))
  ensureDir(localgenDir())
  writeFileSync(configPath(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  return next
}

/** 平台参数校验（路由收到任意字符串时统一走这里）。 */
export function parseLocalPlatform(value: unknown): LocalPlatform | null {
  return value === 'nvidia' || value === 'intel' || value === 'cpu' ? value : null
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

// 大于 32MB 的文件才分段并行（4 连接）；AGNES_LOCALGEN_PARALLEL_MIN_BYTES 仅供测试夹具调低阈值。
const PARALLEL_MIN_BYTES = (() => {
  const override = Number(process.env.AGNES_LOCALGEN_PARALLEL_MIN_BYTES ?? '')
  return Number.isFinite(override) && override > 0 ? Math.floor(override) : 32 * 1024 * 1024
})()
const PARALLEL_CONNECTIONS = 4
const CONNECT_TIMEOUT_MS = 20_000

class RangeUnsupportedError extends Error {
  constructor(message = '镜像不支持分段下载') { super(message); this.name = 'RangeUnsupportedError' }
}

/** 清掉分段下载的临时分片与元数据（成功 / 回退单连接 / 换源时用）。 */
function cleanupParallelParts(dest: string): void {
  for (let i = 0; i < PARALLEL_CONNECTIONS; i++) {
    try { rmSync(`${dest}.part.${i}`, { force: true }) } catch { /* ignore */ }
  }
  try { rmSync(`${dest}.part.parallel.json`, { force: true }) } catch { /* ignore */ }
}

/**
 * 带「响应头超时」的 fetch：20 秒内拿不到响应头就放弃当前源（换下一个国内源），
 * 已经连上的大文件传输不限制总时长。外部 signal 仍可用于取消整个任务。
 */
async function fetchWithConnectTimeout(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, CONNECT_TIMEOUT_MS)
  const onAbort = (): void => { controller.abort() }
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', onAbort, { once: true })
  try {
    const resp = await fetch(url, { ...init, signal: controller.signal })
    clearTimeout(timer)
    // 保留 onAbort 监听：响应头之后的流式读取也能被任务取消失时中止
    return resp
  } catch (error) {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    if (signal.aborted) throwIfAborted(signal)
    if (timedOut) throw new Error(`连接超时（${CONNECT_TIMEOUT_MS / 1000} 秒内没有响应，换下一个源）`)
    throw error
  }
}

function contentRangeTotal(value: string | null): number | null {
  const m = /^bytes\s+0-\d+\/(\d+)$/i.exec((value ?? '').trim())
  return m === null ? null : Number(m[1])
}

/** 探测大文件是否支持 Range 与真实大小；不支持或不够大返回 null，走普通单连接。 */
async function probeParallelTotal(url: string, signal: AbortSignal): Promise<number | null> {
  const resp = await fetchWithConnectTimeout(url, {
    headers: { 'User-Agent': 'curl/8.11.1', Accept: '*/*', Range: 'bytes=0-' }, redirect: 'follow',
  }, signal)
  if (resp.status !== 206) {
    try { await resp.body?.cancel() } catch { /* ignore */ }
    if (resp.status >= 400 && resp.status !== 416) throw new Error(`HTTP ${resp.status}`)
    return null
  }
  const total = contentRangeTotal(resp.headers.get('content-range'))
  try { await resp.body?.cancel() } catch { /* ignore */ }
  return total !== null && total >= PARALLEL_MIN_BYTES ? total : null
}

/** 4 连接分段下载（支持每片 Range 续传）：模型 / 便携包 / Python 这类大文件用。 */
async function downloadParallel(
  url: string, dest: string, total: number, signal: AbortSignal, onProgress: (bytes: number, total: number) => void,
): Promise<void> {
  const part = `${dest}.part`
  const metaPath = `${part}.parallel.json`
  let sameTotal = false
  try { sameTotal = (JSON.parse(readFileSync(metaPath, 'utf8')) as { total?: number }).total === total } catch { sameTotal = false }
  if (!sameTotal) {
    cleanupParallelParts(dest)
    writeFileSync(metaPath, JSON.stringify({ total, connections: PARALLEL_CONNECTIONS }), 'utf8')
  }
  const segSize = Math.ceil(total / PARALLEL_CONNECTIONS)
  const segs = Array.from({ length: PARALLEL_CONNECTIONS }, (_, index) => {
    const start = index * segSize
    const len = Math.max(0, Math.min(segSize, total - start))
    const path = `${part}.${index}`
    let have = 0
    try {
      have = existsSync(path) ? statSync(path).size : 0
      if (have > len) { rmSync(path, { force: true }); have = 0 }
    } catch { have = 0 }
    return { index, start, len, path, have }
  }).filter(seg => seg.len > 0)
  let received = segs.reduce((sum, seg) => sum + seg.have, 0)
  onProgress(received, total)
  const local = new AbortController()
  const onOuterAbort = (): void => local.abort()
  if (signal.aborted) local.abort()
  else signal.addEventListener('abort', onOuterAbort, { once: true })
  let firstError: unknown
  const worker = async (seg: (typeof segs)[number]): Promise<void> => {
    while (seg.have < seg.len) {
      throwIfAborted(local.signal)
      const from = seg.start + seg.have
      const resp = await fetchWithConnectTimeout(url, {
        headers: { 'User-Agent': 'curl/8.11.1', Accept: '*/*', Range: `bytes=${from}-` }, redirect: 'follow',
      }, local.signal)
      if (resp.status === 200) {
        try { await resp.body?.cancel() } catch { /* ignore */ }
        throw new RangeUnsupportedError()
      }
      if (resp.status === 416) {
        try { await resp.body?.cancel() } catch { /* ignore */ }
        if (seg.have > 0) {
          received -= seg.have; seg.have = 0
          try { rmSync(seg.path, { force: true }) } catch { /* ignore */ }
          throw new Error('HTTP 416（续传位置越界，已清掉分片）')
        }
        throw new Error('HTTP 416')
      }
      if (!resp.ok) {
        try { await resp.body?.cancel() } catch { /* ignore */ }
        throw new Error(`HTTP ${resp.status}`)
      }
      if (resp.body === null) throw new Error('响应没有内容')
      const contentType = (resp.headers.get('content-type') ?? '').toLowerCase()
      if (contentType.includes('text/html')) {
        try { await resp.body.cancel() } catch { /* ignore */ }
        throw new Error('镜像返回了网页而不是文件（可能被反爬拦截），换下一个源')
      }
      const cr = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec((resp.headers.get('content-range') ?? '').trim())
      if (cr === null || Number(cr[1]) !== from) {
        try { await resp.body.cancel() } catch { /* ignore */ }
        throw new RangeUnsupportedError('镜像 Range 响应不匹配')
      }
      const fd = openSync(seg.path, 'a')
      const reader = resp.body.getReader()
      let ended = false
      try {
        while (seg.have < seg.len) {
          throwIfAborted(local.signal)
          const { done, value } = await reader.read()
          if (done) { ended = true; break }
          const take = Math.min(value.length, seg.len - seg.have)
          if (take > 0) {
            writeSync(fd, value, 0, take)
            seg.have += take; received += take
            onProgress(received, total)
          }
          if (seg.have >= seg.len) { try { await reader.cancel() } catch { /* ignore */ } break }
        }
      } finally {
        closeSync(fd)
      }
      if (seg.have >= seg.len) break
      if (ended) throw new Error('下载连接提前结束')
    }
  }
  try {
    await Promise.all(segs.map(async (seg) => {
      try { await worker(seg) } catch (error) {
        if (firstError === undefined) firstError = error
        local.abort()
      }
    }))
    if (firstError !== undefined) throw firstError
    if (signal.aborted) throwIfAborted(signal)
    for (const seg of segs) {
      if (!existsSync(seg.path) || statSync(seg.path).size !== seg.len) throw new Error(`分片大小不一致：${basename(seg.path)}`)
    }
    if (existsSync(part)) { try { rmSync(part, { force: true }) } catch { /* ignore */ } }
    copyFileSync(segs[0]!.path, part)
    for (let i = 1; i < segs.length; i++) {
      await pipeline(createReadStream(segs[i]!.path), createWriteStream(part, { flags: 'a' }))
    }
    if (statSync(part).size !== total) throw new Error('分段合并后文件大小不一致')
    if (existsSync(dest)) { try { rmSync(dest, { force: true }) } catch { /* ignore */ } }
    renameSync(part, dest)
    cleanupParallelParts(dest)
  } catch (error) {
    local.abort()
    if (error instanceof RangeUnsupportedError) cleanupParallelParts(dest)
    throw error
  } finally {
    signal.removeEventListener('abort', onOuterAbort)
  }
}

/** 流式下载一个文件（小文件单连接；≥32MB 且镜像支持 Range 时分 4 段并行；.part 续传）。 */
async function downloadOne(
  url: string, dest: string, signal: AbortSignal, onProgress: (bytes: number, total: number) => void, expectedBytes = 0,
): Promise<void> {
  const part = `${dest}.part`
  ensureDir(dirname(dest))
  const partSize = existsSync(part) ? statSync(part).size : 0
  if (partSize === 0 && expectedBytes >= PARALLEL_MIN_BYTES) {
    const total = await probeParallelTotal(url, signal)
    if (total !== null) {
      try {
        await downloadParallel(url, dest, total, signal, onProgress)
        return
      } catch (error) {
        if (!(error instanceof RangeUnsupportedError)) throw error
      }
    }
  }
  // 注意：Gitee 归档会对浏览器 UA 返回反爬 HTML（普通 curl UA 才给 tar 包），所以下载统一用 curl UA。
  const headers: Record<string, string> = { 'User-Agent': 'curl/8.11.1', Accept: '*/*' }
  if (partSize > 0) headers.Range = `bytes=${partSize}-`
  const resp = await fetchWithConnectTimeout(url, { headers, redirect: 'follow' }, signal)
  if (resp.status === 416) {
    // Range 越界：丢掉旧 .part，下一次（或重试）从头下
    try { unlinkSync(part) } catch { /* ignore */ }
    throw new Error('HTTP 416（续传位置越界，已清掉残片）')
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  if (resp.body === null) throw new Error('响应没有内容')
  const contentType = (resp.headers.get('content-type') ?? '').toLowerCase()
  if (contentType.includes('text/html')) {
    try { await resp.body.cancel() } catch { /* ignore */ }
    throw new Error('镜像返回了网页而不是文件（可能被反爬拦截），换下一个源')
  }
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

/** 大文件多源下载前测速：阈值（≥256MB 且多源才测）、单源最多读 256KB / 1.5 秒。 */
const SOURCE_PROBE_MIN_BYTES = 256 * 1024 * 1024
const SOURCE_PROBE_BYTES = 256 * 1024
const SOURCE_PROBE_TIMEOUT_MS = 1_500

/** 保守测速：只读取前 256KB 或 1.5 秒（先到先停并 cancel body），返回字节/秒；失败/HTML 返回 0。 */
async function measureSourceSpeed(url: string, signal: AbortSignal): Promise<number> {
  if (signal.aborted) return 0
  const ac = new AbortController()
  const onOuterAbort = (): void => ac.abort()
  signal.addEventListener('abort', onOuterAbort, { once: true })
  const timer = setTimeout(() => ac.abort(), SOURCE_PROBE_TIMEOUT_MS)
  const started = Date.now()
  let bytes = 0
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'curl/8.11.1', Accept: '*/*' }, redirect: 'follow', signal: ac.signal,
    })
    if (!resp.ok) {
      try { await resp.body?.cancel() } catch { /* ignore */ }
      return 0
    }
    const contentType = (resp.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/html') || resp.body === null) {
      try { await resp.body?.cancel() } catch { /* ignore */ }
      return 0
    }
    const reader = resp.body.getReader()
    while (bytes < SOURCE_PROBE_BYTES) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.length
    }
    try { await reader.cancel() } catch { /* ignore */ }
  } catch {
    // 超时 / 取消 / 网络错误：已读到的字节照算（可能为 0）
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onOuterAbort)
  }
  const elapsed = Math.max(0.05, (Date.now() - started) / 1000)
  return bytes > 0 ? bytes / elapsed : 0
}

/** 并发测速所有源并按速度降序稳定排序；全失败/全 0 保持原顺序。 */
async function rankSourcesBySpeed<T extends { url: string }>(urls: T[], signal: AbortSignal): Promise<T[]> {
  if (urls.length <= 1) return urls
  const measured = await Promise.all(urls.map(async (item, index) => ({
    item, index, bps: await measureSourceSpeed(item.url, signal),
  })))
  if (signal.aborted) return urls
  measured.sort((a, b) => (b.bps - a.bps) || (a.index - b.index))
  return measured.map(entry => entry.item)
}

/** 依次尝试每个国内源；都失败时抛出汇总错误。 */
/** 可退避重试的下载错误：限流 429、服务端 5xx、网络抖动（换源前先原地重试，.part 会续传）。 */
function isRetryableDownloadError(message: string): boolean {
  return /HTTP (429|5\d\d)|fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|socket|network|terminated/i.test(message)
}

async function downloadWithFallback(
  urls: Array<{ label: string; url: string }>,
  dest: string,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void,
  expectedBytes = 0,
): Promise<void> {
  if (urls.length === 0) throw new Error('没有可用的下载地址')
  // 1.9.4：大文件多源先并发测速，最快源排最前（避免官方源 21KB/s 不断流就永远不换源）
  const candidates = expectedBytes >= SOURCE_PROBE_MIN_BYTES && urls.length > 1
    ? await rankSourcesBySpeed(urls, signal)
    : urls
  const errors: string[] = []
  for (let urlIndex = 0; urlIndex < candidates.length; urlIndex++) {
    const item = candidates[urlIndex]!
    // 换源时不复用上一个源的分片，避免不同镜像内容/大小不一致；单连接 .part 续传仍保留
    if (urlIndex > 0) cleanupParallelParts(dest)
    // 每个源最多 4 次（首次 + 3 次退避重试：3s / 12s / 27s）；429 限流与 5xx 往往稍等即可恢复
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        await downloadOne(item.url, dest, signal, onProgress, expectedBytes)
        return
      } catch (error) {
        if (signal.aborted) throwIfAborted(signal)
        const msg = error instanceof Error ? error.message : String(error)
        if (isRetryableDownloadError(msg) && attempt < 4) {
          await new Promise<void>((resolve) => setTimeout(resolve, attempt * attempt * 3000))
          if (signal.aborted) throwIfAborted(signal)
          continue
        }
        errors.push(`${item.label}：${msg}`)
        break
      }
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
  const modelsDir = join(root, 'ComfyUI', 'models')
  const mainPy = join(root, 'ComfyUI', 'main.py')
  const pyDir = join(root, 'python_embeded')
  const metaPath = join(root, 'localgen-linux.json')
  if (existsSync(metaPath)) {
    // Linux 独立安装：必须有元数据（含平台）+ python_embeded/python（或 python/bin/python3）
    let metaPlatform: LocalPlatform | null = null
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { platform?: unknown }
      if (isLocalPlatform(meta.platform)) metaPlatform = meta.platform
    } catch { /* ignore */ }
    const pyCandidates = [join(pyDir, 'python'), join(root, 'python', 'bin', 'python3')]
    let pythonPath = ''
    for (const p of pyCandidates) {
      if (existsSync(p)) { pythonPath = p; break }
    }
    if (pythonPath === '') return null
    return { root, platform: metaPlatform, pythonPath, mainPy, modelsDir, kind: 'linux' }
  }
  // 没有元数据但有 Linux 布局（安装到一半）：不当作已安装，避免启动半成品
  if (existsSync(join(root, 'python', 'bin', 'python3')) && existsSync(join(root, 'ComfyUI', 'main.py')) && !existsSync(join(pyDir, 'python.exe'))) {
    return null
  }
  // Windows 便携版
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
  return { root, platform, pythonPath, mainPy, modelsDir, kind: 'windows' }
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
  const osKind = hostOS() === 'win32' ? 'windows' : hostOS() === 'linux' ? 'linux' : null
  usable.sort((a, b) => {
    const pa = prefer !== undefined && a.info.platform === prefer ? 0 : 1
    const pb = prefer !== undefined && b.info.platform === prefer ? 0 : 1
    if (pa !== pb) return pa - pb
    if (osKind !== null) {
      const ka = a.info.kind === osKind ? 0 : 1
      const kb = b.info.kind === osKind ? 0 : 1
      if (ka !== kb) return ka - kb
    }
    if (a.depth !== b.depth) return a.depth - b.depth
    // 平台未知的（旧/混装目录）排在最后
    return (a.info.platform === null ? 1 : 0) - (b.info.platform === null ? 1 : 0)
  })
  return usable[0]!.info
}

/** 预设的文件是否都在（checkpoints 等按 ComfyUI/models/<folder>/<name> 检查）。 */
/**
 * 当前实际已安装的 ComfyUI：先按配置平台找，找不到再回退到任意已安装变体。
 * 场景：Linux 上旧配置平台可能是 intel（用户之前点过），实际装的是 CPU；或切换平台前先看已有安装。
 */
function installedInfoForConfig(): PortableInfo | null {
  const config = loadLocalGenConfig()
  return detectPortableInDir(config.installDir, config.platform) ?? detectPortableInDir(config.installDir)
}

function presetInstalled(info: PortableInfo, preset: LocalModelPreset): boolean {
  return preset.files.every((file) => {
    const p = join(info.modelsDir, file.folder, file.name)
    try { return existsSync(p) && statSync(p).size > 0 } catch { return false }
  })
}

/** 给 /api/models 用：已安装的本地预设模型（`comfyui:local-<id>`）。 */
export function installedLocalModelEntries(): Array<{ id: string; label: string; presetId: string }> {
  const info = installedInfoForConfig()
  if (info === null) return []
  return LOCAL_MODEL_PRESETS.filter(p => presetInstalled(info, p)).map(p => ({
    id: p.modelId, label: `本地 · ${p.modelLabel}`, presetId: p.id,
  }))
}

/** 某个预设模型是否已安装（generate 路由用；也接受 `local-<id>` 形式）。 */
export function isLocalPresetInstalled(presetId: string): boolean {
  const preset = findLocalPresetById(presetId)
  if (preset === undefined) return false
  const info = installedInfoForConfig()
  return info !== null && presetInstalled(info, preset)
}

function platformDef(platform: WindowsPlatform): { downloadUrl: string; archiveName: string; downloadSizeMB: number } {
  const def = LOCAL_PLATFORMS[platform]
  const override = process.env[`AGNES_LOCALGEN_COMFY_URL_${platform.toUpperCase()}`]?.trim() ?? ''
  return { downloadUrl: override !== '' ? override : def.downloadUrl, archiveName: def.archiveName, downloadSizeMB: def.downloadSizeMB }
}

/**
 * Windows 便携包下载源（1.9.4）：gh.2i.gs 国内加速 + GitHub 官方 + 其它加速镜像。
 * 顺序只是起点——大文件下载前会并发测速、按真实速度重排，避免「GitHub 官方能连但只有 21KB/s」
 * 时一直卡在慢源上（1.9.2 的教训）。测试可用 AGNES_LOCALGEN_COMFY_URLS_<PLATFORM> 提供多源。
 */
function windowsArchiveSources(platform: WindowsPlatform, def: { downloadUrl: string }): Array<{ label: string; url: string }> {
  const listOverride = process.env[`AGNES_LOCALGEN_COMFY_URLS_${platform.toUpperCase()}`]?.trim() ?? ''
  if (listOverride !== '') {
    return listOverride.split(',').map((url, index) => ({ label: `fixture-${index + 1}`, url: url.trim() })).filter(item => item.url !== '')
  }
  const override = process.env[`AGNES_LOCALGEN_COMFY_URL_${platform.toUpperCase()}`]?.trim() ?? ''
  if (override !== '') return [{ label: 'fixture', url: override }]
  return [
    { label: 'gh.2i.gs（GitHub 加速）', url: `https://gh.2i.gs/${def.downloadUrl}` },
    { label: 'GitHub 官方', url: def.downloadUrl },
    { label: 'gh-proxy（GitHub 加速）', url: `https://gh-proxy.org/${def.downloadUrl}` },
    { label: 'gh-proxy.com（GitHub 加速）', url: `https://gh-proxy.com/${def.downloadUrl}` },
    { label: 'ghproxy.net（GitHub 加速）', url: `https://ghproxy.net/${def.downloadUrl}` },
  ]
}

function presetUrls(preset: LocalModelPreset, file: LocalModelPreset['files'][number]): Array<{ label: string; url: string }> {
  const base = process.env.AGNES_LOCALGEN_MODEL_BASE?.trim() ?? ''
  if (base !== '') {
    return [{ label: 'fixture', url: `${base.replace(/\/+$/, '')}/${encodeURIComponent(preset.id)}/${file.folder}/${encodeURIComponent(file.name)}` }]
  }
  return file.urls
}

/** 把下载进度写成任务字段：450ms 窗口计算平滑速度 + 预计剩余时间（1.9.2）。 */
function jobProgressWriter(job: LocalGenJob, approxBytes: number): (bytes: number, contentTotal: number) => void {
  let lastWrite = 0
  let started = false
  let sampleAt = Date.now()
  let sampleBytes = 0
  let speed = 0
  return (bytes, contentTotal) => {
    const now = Date.now()
    if (!started) { started = true; sampleAt = now; sampleBytes = bytes }
    else {
      const dt = now - sampleAt
      if (dt >= 450) {
        const instant = Math.max(0, (bytes - sampleBytes) * 1000 / dt)
        speed = speed > 0 ? speed * 0.65 + instant * 0.35 : instant
        sampleAt = now; sampleBytes = bytes
      }
    }
    if (now - lastWrite < 350 && (contentTotal === 0 || bytes < contentTotal)) return
    lastWrite = now
    const total = contentTotal > 0 ? contentTotal : approxBytes
    const eta = speed > 0 && total > bytes ? Math.ceil((total - bytes) / speed) : undefined
    updateJob(job, {
      bytes, totalBytes: total,
      speedBps: speed > 0 ? Math.round(speed) : undefined,
      etaSeconds: eta,
    })
  }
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
      bytes: 0, totalBytes: Math.round(file.sizeBytes), percent: 0, speedBps: undefined, etaSeconds: undefined,
    })
    const expected = Math.round(file.sizeBytes)
    await downloadWithFallback(presetUrls(preset, file), dest, signal, jobProgressWriter(job, expected), expected)
    if (!existsSync(dest) || statSync(dest).size <= 0) throw new Error(`模型文件下载后为空：${file.folder}/${file.name}`)
  }
  updateJob(job, { bytes: undefined, totalBytes: undefined, fileIndex: undefined, fileTotal: undefined, percent: 100, speedBps: undefined, etaSeconds: undefined })
}

/** 下载对应平台的 ComfyUI 便携包。 */
async function downloadComfyArchive(job: LocalGenJob, platform: LocalPlatform, archive: string, signal: AbortSignal): Promise<void> {
  const def = platformDef(platform)
  ensureDir(dirname(archive))
  updateJob(job, {
    phase: 'download-comfy',
    message: `正在下载 ComfyUI 便携版（${LOCAL_PLATFORMS[platform].packageLabel}，约 ${(def.downloadSizeMB / 1024).toFixed(1)}GB）…`,
    file: def.archiveName, bytes: 0, totalBytes: def.downloadSizeMB * 1024 * 1024, percent: 0, speedBps: undefined, etaSeconds: undefined,
  })
  const expected = def.downloadSizeMB * 1024 * 1024
  await downloadWithFallback(windowsArchiveSources(platform, def), archive, signal, jobProgressWriter(job, expected), expected)
  if (!existsSync(archive) || statSync(archive).size <= 0) throw new Error('ComfyUI 安装包下载后为空，请重试')
  updateJob(job, { bytes: undefined, totalBytes: undefined, speedBps: undefined, etaSeconds: undefined })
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
export async function startLocalComfy(opts: {
  platform?: LocalPlatform
  waitMs?: number
  /** 等待期间约每 1.5 秒回调一次（已等待秒数 + 日志尾行），给任务 message 做心跳。 */
  onProgress?: (elapsedSec: number, lastLogLine: string) => void
} = {}): Promise<StartLocalComfyResult> {
  const config = loadLocalGenConfig()
  if (opts.platform !== undefined) saveLocalGenConfig({ platform: opts.platform })
  const platform = opts.platform ?? config.platform
  const waitMs = Math.max(5_000, Math.min(START_WAIT_MS, opts.waitMs ?? START_WAIT_MS))
  const startedAt = Date.now()
  let lastProgressAt = 0
  const reportProgress = (): void => {
    if (opts.onProgress === undefined) return
    const now = Date.now()
    if (now - lastProgressAt < 1500) return
    lastProgressAt = now
    const elapsedSec = Math.max(1, Math.round((now - startedAt) / 1000))
    let lastLine = ''
    try {
      const clean = tailLog(600).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '\n')
      const lines = clean.split('\n').map(l => l.trim()).filter(l => l !== '' && !/^\d+%\|/.test(l) && !l.startsWith('0%'))
      lastLine = (lines[lines.length - 1] ?? '').slice(-90)
    } catch { /* ignore */ }
    opts.onProgress!(elapsedSec, lastLine)
  }
  const info = detectPortableInDir(config.installDir, platform) ?? detectPortableInDir(config.installDir)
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
      reportProgress()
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
  // Windows 便携版沿用官方参数；Linux 独立安装不加 --windows-standalone-build，CPU 变体加 --cpu。
  const launchArgs = info.kind === 'linux'
    ? ['-s', info.mainPy, ...(info.platform === 'cpu' ? ['--cpu'] : []), '--listen', '127.0.0.1', '--port', String(port)]
    : ['-s', info.mainPy, '--windows-standalone-build', '--listen', '127.0.0.1', '--port', String(port)]
  try {
    child = spawn(info.pythonPath, launchArgs, {
      cwd: info.root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd >= 0 ? logFd : 'ignore', logFd >= 0 ? logFd : 'ignore'],
      env: { ...process.env, ...(info.kind === 'linux' ? { PYTHONUNBUFFERED: '1' } : {}) },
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
  reportProgress()
  while (Date.now() < deadline) {
    await delay(800)
    reportProgress()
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
  const os = hostOS()
  if (os === 'win32' && platform === 'cpu') {
    return { ok: false, error: 'CPU 模式仅支持 Linux 宿主；Windows 请选择 NVIDIA 或 Intel 便携版' }
  }
  if (os === 'other') return { ok: false, error: '本地生图一键准备目前只支持 Windows 与 Linux（x86_64）宿主' }
  if (os === 'linux' && (platform === 'nvidia' || platform === 'intel')) {
    const hw = detectLinuxHardware()
    if (platform === 'nvidia' && !hw.nvidia) {
      return { ok: false, error: '没有检测到 NVIDIA 显卡（需要容器 / 宿主里可用的 /dev/nvidia0）；请选择「CPU（无显卡）」，或先在宿主机装好驱动并把 /dev/nvidia* 映射进容器' }
    }
    if (platform === 'intel' && !hw.intel) {
      return { ok: false, error: '没有检测到 Intel 显卡 / 核显（需要 /dev/dri/renderD* 且 DRM 厂商为 Intel 0x8086）；请选择「CPU（无显卡）」，或确认已把 /dev/dri 映射进容器并装好 Intel GPU 驱动' }
    }
  }
  saveLocalGenConfig({ platform })
  const started = beginJob('bootstrap', { platform, presetId, phase: os === 'linux' ? 'download-python' : 'download-comfy', message: '准备中…' })
  if ('error' in started) return { ok: false, error: started.error }
  return { ok: true, job: started.job }
}

/** 只下载一个模型预设（ComfyUI 已安装时用）。 */
export function startModelJob(input: { presetId?: string }): { ok: true; job: LocalGenJob } | { ok: false; error: string } {
  const preset = input.presetId === undefined ? undefined : findLocalPresetById(input.presetId)
  if (preset === undefined) return { ok: false, error: `未知的模型预设：${String(input.presetId ?? '')}` }
  const info = installedInfoForConfig()
  if (info === null) return { ok: false, error: '还没有安装 ComfyUI：先点「一键准备」，或选择已有 ComfyUI 目录' }
  const started = beginJob('model', { presetId: preset.id, platform: info.platform ?? loadLocalGenConfig().platform, phase: 'download-model', message: '准备下载模型…' })
  if ('error' in started) return { ok: false, error: started.error }
  return { ok: true, job: started.job }
}

/** 解压一个已下载好的安装包（用户自己从浏览器下载的 7z）。 */
export function startInstallJob(input: { file?: string; platform?: LocalPlatform }): { ok: true; job: LocalGenJob } | { ok: false; error: string } {
  if (hostOS() === 'linux') {
    return { ok: false, error: 'Linux 版由「一键准备」自动下载并安装（独立 Python + ComfyUI 源码 + PyTorch），不支持 7z 便携包；需要手动安装可选已有目录或用手动地址' }
  }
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
  if (raw === '') return { ok: false, error: '请填写 ComfyUI 安装目录（Windows 便携版：含 python_embeded 与 ComfyUI/main.py；Linux：本插件安装的目录）' }
  const dir = isAbsolute(raw) ? raw : resolve(raw)
  if (!existsSync(dir)) return { ok: false, error: `目录不存在：${dir}` }
  const runtime = readRuntime()
  if (runtime !== null && pidAlive(runtime.pid)) return { ok: false, error: '本地 ComfyUI 正在运行；先停止再更换目录' }
  const config = loadLocalGenConfig()
  const platform = input.platform ?? config.platform
  const info = detectPortableInDir(dir, platform)
  if (info === null) return { ok: false, error: '这个目录下没有找到已安装的 ComfyUI（Windows 便携版需要 python_embeded 和 ComfyUI/main.py；Linux 需要本插件安装目录、ComfyUI/main.py 与 python_embeded/python）' }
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


/** 去掉 ANSI / 回车进度，保留尾部可读输出（错误信息用）。 */
function cleanCommandOutput(raw: string): string {
  return raw
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l !== '')
    .slice(-12)
    .join(' | ')
    .slice(-700)
}

interface RunCommandOptions {
  message: string
  timeoutMs: number
  signal: AbortSignal
  phase?: LocalGenJobPhase
  file?: string
  env?: Record<string, string | undefined>
  cwd?: string
}

/** 跑一个外部命令（pip / uv / tar / 探测），把进度心跳写进任务；失败带输出尾；可取消。 */
function runCommand(job: LocalGenJob, command: string, args: string[], opts: RunCommandOptions): Promise<{ output: string }> {
  updateJob(job, {
    phase: opts.phase ?? 'install-runtime', message: opts.message, file: opts.file,
    bytes: undefined, totalBytes: undefined, fileIndex: undefined, fileTotal: undefined,
  })
  return new Promise((resolvePromise, reject) => {
    const started = Date.now()
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, {
        cwd: opts.cwd, env: { ...process.env, ...opts.env },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      })
    } catch (error) {
      reject(new Error(`${opts.message}失败：${error instanceof Error ? error.message : String(error)}`))
      return
    }
    let output = ''
    let settled = false
    let killReason: 'timeout' | 'abort' | '' = ''
    const append = (chunk: Buffer): void => { output = (output + chunk.toString('utf8')).slice(-20_000) }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const timer = setTimeout(() => {
      if (settled) return
      killReason = 'timeout'
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, opts.timeoutMs)
    const heartbeat = setInterval(() => {
      if (settled) return
      updateJob(job, { message: `${opts.message}（已用 ${Math.round((Date.now() - started) / 1000)}s）` })
    }, 2000)
    const onAbort = (): void => {
      if (settled) return
      killReason = 'abort'
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }
    if (opts.signal.aborted) onAbort()
    else opts.signal.addEventListener('abort', onAbort, { once: true })
    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearInterval(heartbeat)
      opts.signal.removeEventListener('abort', onAbort)
      if (err !== undefined) reject(err)
      else resolvePromise({ output })
    }
    child.once('error', (error) => finish(new Error(`${opts.message}失败：${error.message}`)))
    child.once('close', (code) => {
      if (settled) return
      if (killReason === 'abort' || opts.signal.aborted) {
        const err = new Error('任务已取消')
        err.name = 'AbortError'
        finish(err)
        return
      }
      if (killReason === 'timeout') {
        finish(new Error(`${opts.message}超时（${Math.round(opts.timeoutMs / 1000)} 秒）`))
        return
      }
      if (code !== 0) {
        const tail = cleanCommandOutput(output)
        finish(new Error(`${opts.message}失败（退出码 ${String(code)}）${tail !== '' ? `：${tail}` : ''}`))
        return
      }
      finish()
    })
  })
}

/** 下载一个文件并把阶段 / 字节 / 消息写进任务。 */
async function downloadTracked(job: LocalGenJob, opts: {
  phase: LocalGenJobPhase
  message: string
  urls: Array<{ label: string; url: string }>
  dest: string
  approxBytes: number
  file?: string
  signal: AbortSignal
}): Promise<void> {
  updateJob(job, {
    phase: opts.phase, message: opts.message, file: opts.file,
    bytes: 0, totalBytes: opts.approxBytes, percent: 0, fileIndex: undefined, fileTotal: undefined,
    speedBps: undefined, etaSeconds: undefined,
  })
  await downloadWithFallback(opts.urls, opts.dest, opts.signal, jobProgressWriter(job, opts.approxBytes), opts.approxBytes)
  if (!existsSync(opts.dest) || statSync(opts.dest).size <= 0) throw new Error(`下载后文件为空：${basename(opts.dest)}`)
  updateJob(job, { bytes: undefined, totalBytes: undefined, file: undefined, speedBps: undefined, etaSeconds: undefined })
}

/** Linux 安装的磁盘估算（独立 Python + 源码 + uv + torch + 依赖 + 解压余量）。 */
function linuxBaseBytes(platform: LocalPlatform): number {
  // 1.9.2：uv 缓存改放安装目录同盘（硬链接，不再复制 1.7 万个小文件），多留约 3GB 缓存空间
  return platform === 'nvidia' ? 12 * 1024 ** 3 : platform === 'intel' ? 10 * 1024 ** 3 : 8 * 1024 ** 3
}

function linuxPythonUrls(): Array<{ label: string; url: string }> {
  const override = process.env.AGNES_LOCALGEN_LINUX_PYTHON_URL?.trim() ?? ''
  return override !== '' ? [{ label: 'fixture', url: override }] : LINUX_PYTHON.urls
}

function linuxComfySources(): Array<{ label: string; url: string }> {
  const override = process.env.AGNES_LOCALGEN_LINUX_COMFY_URL?.trim() ?? ''
  return override !== '' ? [{ label: 'fixture', url: override }] : LINUX_COMFY_SOURCES
}

function linuxMetaPath(root: string): string { return join(root, 'localgen-linux.json') }

function lstatExists(p: string): boolean {
  try { lstatSync(p); return true } catch { return false }
}

/** 写入 Linux 安装元数据，并把 python_embeded/python 链到独立 Python（供 start / 识别使用）。 */
function writeLinuxMeta(root: string, meta: Record<string, unknown>): void {
  writeFileSync(linuxMetaPath(root), JSON.stringify(meta, null, 2), { encoding: 'utf8' })
  ensureDir(join(root, 'python_embeded'))
  const link = join(root, 'python_embeded', 'python')
  try { if (existsSync(link) || lstatExists(link)) rmSync(link, { force: true }) } catch { /* ignore */ }
  symlinkSync(join('..', 'python', 'bin', 'python3'), link)
}

/**
 * Linux 运行环境：独立 Python 3.12（NJU 镜像）→ ComfyUI 源码（Gitee/GitCode 优先）→
 * uv → PyTorch（SJTU 镜像：CPU / cu130 / xpu）→ ComfyUI requirements（清华主源 + 阿里云/腾讯云补充）。
 * 每一步都可复用已有文件 / 标记，失败重试不会从头下载；切换平台会换装对应 PyTorch 变体。
 */
async function ensureLinuxInstalled(job: LocalGenJob, rootRaw: string, platform: LocalPlatform, signal: AbortSignal): Promise<void> {
  const dir = resolve(rootRaw)
  ensureDir(dir)
  const pyDir = join(dir, 'python')
  const py = join(pyDir, 'bin', 'python3')
  // 1.9.2：uv 缓存放到安装目录同盘，uv 可硬链接而不是逐个复制 1.7 万个小文件（/root/.cache 与 /dsh 跨 dataset 会 EXDEV）
  const uvCache = join(dir, '.uv-cache')
  ensureDir(uvCache)
  // 1. 独立 Python 3.12
  if (!existsSync(py)) {
    const pyArchive = join(downloadsDir(), LINUX_PYTHON.filename)
    if (!existsSync(pyArchive) || statSync(pyArchive).size < 10 * 1024 * 1024) {
      await downloadTracked(job, {
        phase: 'download-python',
        message: `正在下载独立 Python 3.12（约 ${(LINUX_PYTHON.sizeBytes / 1024 / 1024).toFixed(0)}MB，国内镜像）…`,
        urls: linuxPythonUrls(), dest: pyArchive, approxBytes: LINUX_PYTHON.sizeBytes, file: 'Python 3.12', signal,
      })
    }
    updateJob(job, { phase: 'install-runtime', message: '正在解压独立 Python 3.12…', file: 'Python 3.12', bytes: undefined, totalBytes: undefined })
    rmSync(pyDir, { recursive: true, force: true })
    ensureDir(pyDir)
    await runCommand(job, 'tar', ['-xzf', pyArchive, '-C', pyDir, '--strip-components=1'], { message: '正在解压独立 Python 3.12…', timeoutMs: 180_000, signal })
    if (!existsSync(py)) throw new Error('独立 Python 3.12 解压后没有找到 bin/python3；压缩包可能损坏，请重试')
  }
  // 2. ComfyUI 源码
  const comfyDir = join(dir, 'ComfyUI')
  if (!existsSync(join(comfyDir, 'main.py'))) {
    const srcArchive = join(downloadsDir(), 'ComfyUI-linux.tar.gz')
    if (!existsSync(srcArchive) || statSync(srcArchive).size < 1024 * 1024) {
      await downloadTracked(job, {
        phase: 'download-comfy', message: '正在下载 ComfyUI 源码（约 13MB，国内镜像优先）…',
        urls: linuxComfySources(), dest: srcArchive, approxBytes: 14 * 1024 * 1024, file: 'ComfyUI 源码', signal,
      })
    }
    updateJob(job, { phase: 'extract', message: '正在解压 ComfyUI 源码…', file: 'ComfyUI 源码', bytes: undefined, totalBytes: undefined })
    rmSync(comfyDir, { recursive: true, force: true })
    ensureDir(comfyDir)
    await runCommand(job, 'tar', ['-xzf', srcArchive, '-C', comfyDir, '--strip-components=1'], { message: '正在解压 ComfyUI 源码…', timeoutMs: 180_000, signal })
    if (!existsSync(join(comfyDir, 'main.py'))) throw new Error('ComfyUI 源码解压后不完整（缺 main.py）；压缩包可能损坏，请重试')
  }
  // 3. uv 包管理器
  const uv = join(dir, 'bootstrap', 'bin', 'uv')
  if (!existsSync(uv)) {
    let lastError = ''
    for (const index of LINUX_UV_INDEXES) {
      throwIfAborted(signal)
      try {
        await runCommand(job, py, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--root-user-action=ignore', '--progress-bar', 'off', '--target', join(dir, 'bootstrap'), 'uv', '-i', index], {
          message: '正在准备包管理器（uv）…', timeoutMs: 300_000, signal, phase: 'install-runtime', file: 'uv',
        })
        lastError = ''
        if (existsSync(uv)) break
      } catch (error) {
        if (signal.aborted) throw error
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    if (!existsSync(uv)) throw new Error(`uv 包管理器安装失败${lastError !== '' ? `：${lastError}` : '（没有生成 bootstrap/bin/uv）'}`)
  }
  // 4. PyTorch（按平台选 CPU / cu130 / xpu）
  const variantLabel = platform === 'nvidia' ? 'CUDA 13 版' : platform === 'intel' ? 'XPU 版' : 'CPU 版'
  const markerPath = join(dir, `.agnes-torch-${platform}.json`)
  let marker: { torch?: string; torchvision?: string } | null = null
  try { marker = JSON.parse(readFileSync(markerPath, 'utf8')) as { torch?: string; torchvision?: string } } catch { marker = null }
  if (marker === null || typeof marker.torch !== 'string' || typeof marker.torchvision !== 'string') {
    if (['cpu', 'nvidia', 'intel'].some(v => v !== platform && existsSync(join(dir, `.agnes-torch-${v}.json`)))) {
      updateJob(job, { phase: 'install-runtime', message: '正在切换 PyTorch 版本…', file: 'PyTorch' })
      try {
        await runCommand(job, uv, ['pip', 'uninstall', '--python', py, 'torch', 'torchvision'], { message: '正在切换 PyTorch 版本…', timeoutMs: 120_000, signal, env: { UV_CACHE_DIR: uvCache } })
      } catch (error) { if (signal.aborted) throw error }
    }
    let installed = false
    let lastError = ''
    for (const index of LINUX_TORCH_INDEXES[platform]) {
      throwIfAborted(signal)
      try {
        await runCommand(job, uv, ['pip', 'install', '--python', py, 'torch', 'torchvision', '--index-url', index.url], {
          message: `正在安装 PyTorch（${variantLabel}，首次需下载约 0.5–3GB；${index.label}）…`,
          timeoutMs: 45 * 60 * 1000, signal, env: { UV_CACHE_DIR: uvCache },
        })
        installed = true
        break
      } catch (error) {
        if (signal.aborted) throw error
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    if (!installed) throw new Error(`PyTorch（${variantLabel}）安装失败：${lastError}`)
    const probe = await runCommand(job, py, ['-c', "import torch, torchvision; print('AGNES_TORCH', torch.__version__, torchvision.__version__)"], { message: '正在检查 PyTorch 安装…', timeoutMs: 120_000, signal })
    const m = /AGNES_TORCH\s+(\S+)\s+(\S+)/.exec(probe.output)
    if (m === null) throw new Error(`PyTorch 安装后无法导入：${cleanCommandOutput(probe.output)}`)
    marker = { torch: m[1]!, torchvision: m[2]! }
    writeFileSync(markerPath, JSON.stringify({ variant: platform, torch: marker.torch, torchvision: marker.torchvision, installedAt: new Date().toISOString() }, null, 2), 'utf8')
    for (const v of ['cpu', 'nvidia', 'intel'] as const) {
      if (v !== platform) { try { rmSync(join(dir, `.agnes-torch-${v}.json`), { force: true }) } catch { /* ignore */ } }
    }
  }
  // 5. ComfyUI 依赖（约束 torch / torchvision，避免被依赖解析换成别的变体）
  const constraints = join(dir, '.agnes-constraints.txt')
  writeFileSync(constraints, `torch==${String(marker.torch).split('+')[0]}\ntorchvision==${String(marker.torchvision).split('+')[0]}\n`, 'utf8')
  const reqArgs = ['pip', 'install', '--python', py, '-r', join(comfyDir, 'requirements.txt'), '--index-url', LINUX_PYPI_INDEX]
  for (const extra of LINUX_PYPI_EXTRA_INDEXES) reqArgs.push('--extra-index-url', extra)
  reqArgs.push('--constraint', constraints)
  await runCommand(job, uv, reqArgs, {
    message: '正在安装 ComfyUI 依赖（约 1GB；主源清华，阿里云 / 腾讯云补充）…',
    timeoutMs: 45 * 60 * 1000, signal, env: { UV_CACHE_DIR: uvCache }, phase: 'install-runtime', file: 'ComfyUI 依赖',
  })
  // 6. 元数据 + python_embeded/python 链接
  updateJob(job, { phase: 'install-runtime', message: '正在完成 Linux 运行环境配置…', file: undefined })
  const pyVersionOut = await runCommand(job, py, ['--version'], { message: '正在检查 Python 版本…', timeoutMs: 30_000, signal })
  const pyVerMatch = /Python\s+([0-9.]+)/.exec(pyVersionOut.output)
  writeLinuxMeta(dir, {
    platform, pythonVersion: pyVerMatch?.[1] ?? LINUX_PYTHON.version, torch: marker.torch, torchvision: marker.torchvision,
    comfySource: 'ComfyUI v0.50（Gitee / GitCode 镜像优先，GitHub v0.50.0 回退）', installedAt: new Date().toISOString(),
  })
  if (!existsSync(join(dir, 'python_embeded', 'python'))) throw new Error('Linux 运行环境创建失败：缺少 python_embeded/python 链接')
}

async function runBootstrap(job: LocalGenJob, signal: AbortSignal): Promise<void> {
  const platform = job.platform ?? loadLocalGenConfig().platform
  const preset = findLocalPresetById(job.presetId ?? recommendedPresetFor(platform).id)
  if (preset === undefined) throw new Error('未知的模型预设')
  let config = loadLocalGenConfig()
  let info = detectPortableInDir(config.installDir, platform, true)
  if (info === null && hostOS() === 'linux') {
    // Linux：下载独立 Python + ComfyUI 源码 + PyTorch + 依赖（全部优先国内源）
    const missingModelBytes = preset.files.reduce((sum, f) => sum + f.sizeBytes, 0)
    ensureDiskSpace(config.installDir, linuxBaseBytes(platform) + missingModelBytes)
    updateJob(job, { phase: 'download-python', message: '准备 Linux 运行环境（独立 Python 3.12 + ComfyUI 源码 + PyTorch）…', file: undefined, bytes: undefined, totalBytes: undefined })
    await ensureLinuxInstalled(job, config.installDir, platform, signal)
    info = detectPortableInDir(config.installDir, platform, true)
    if (info === null) throw new Error('Linux 版 ComfyUI 安装完成后仍无法识别安装目录；请检查日志或重试')
    saveLocalGenConfig({ platform })
  } else if (info === null) {
    const def = platformDef(platform as WindowsPlatform)
    const archive = join(downloadsDir(), def.archiveName)
    const missingModelBytes = preset.files.reduce((sum, f) => sum + f.sizeBytes, 0)
    ensureDiskSpace(config.installDir, (2.5 * 1024 * 1024 * 1024) + missingModelBytes)
    if (!existsSync(archive)) {
      await downloadComfyArchive(job, platform as WindowsPlatform, archive, signal)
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
  updateJob(job, { phase: 'start', message: '正在启动 ComfyUI 并等待就绪（首次启动 / 冷盘可能 1–3 分钟，请稍候；会持续显示等待秒数）…' })
  const started = await startLocalComfy({
    platform, waitMs: START_WAIT_MS,
    onProgress: (elapsedSec, lastLine) => {
      updateJob(job, {
        phase: 'start',
        message: `正在启动 ComfyUI 并等待就绪（已等 ${elapsedSec} 秒；首次导入 torch / 慢盘可能 1–3 分钟）${lastLine !== '' ? `… ${lastLine}` : '…'}`,
      })
    },
  })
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
  const info = installedInfoForConfig()
  if (info === null) throw new Error('还没有安装 ComfyUI：先点「一键准备」或选择已有目录')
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
  const info = installedInfoForConfig()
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
  const osKind = hostOS()
  const isLinux = osKind === 'linux'
  const detected = isLinux ? detectLinuxHardware() : null
  const recommended: Record<LocalPlatform, string> = {
    nvidia: recommendedPresetFor('nvidia').id,
    intel: recommendedPresetFor('intel').id,
    cpu: recommendedPresetFor('cpu').id,
  }
  const platforms = isLinux
    ? (Object.keys(LOCAL_LINUX_PLATFORMS) as LocalPlatform[]).map((id) => {
        const p = LOCAL_LINUX_PLATFORMS[id]
        return {
          id, label: p.label, packageLabel: p.packageLabel, downloadSizeMB: p.downloadSizeMB,
          downloadUrl: p.sourcePage, requirements: p.requirements, rootHint: 'ComfyUI', launcher: 'python3',
          releasePage: p.mirrorPage, kind: 'linux',
        }
      })
    : (Object.keys(LOCAL_PLATFORMS) as WindowsPlatform[]).map((id) => {
        const p = LOCAL_PLATFORMS[id]
        return {
          id, label: p.label, packageLabel: p.packageLabel, downloadSizeMB: p.downloadSizeMB,
          downloadUrl: p.downloadUrl, requirements: p.requirements, rootHint: p.rootHint, launcher: p.launcher,
          releasePage: p.releasePage, kind: 'windows',
        }
      })
  return {
    windows: osKind === 'win32',
    linux: isLinux,
    supportedOS: osKind === 'win32' || osKind === 'linux',
    detectedPlatform: detected === null ? undefined : detected.platform,
    hardwareDetail: detected === null ? undefined : detected.detail,
    platform: config.platform,
    installDir: config.installDir,
    defaultInstallDir: defaultInstallDir(),
    port: config.port,
    portable: info === null ? null : { root: info.root, platform: info.platform, hasPython: true, kind: info.kind },
    runtime: alive && runtime !== null ? { pid: runtime.pid, port: runtime.port, running: true, reachable } : null,
    comfy: { baseUrl: comfy.baseUrl, checkpoint: comfy.checkpoint },
    recommended,
    platforms,
    presets: LOCAL_MODEL_PRESETS.map(p => ({
      id: p.id, modelId: p.modelId, title: p.title, modelLabel: p.modelLabel, workflow: p.workflow,
      recommendedFor: p.recommendedFor, steps: p.steps, cfg: p.cfg, baseSize: p.baseSize, vramHint: p.vramHint,
      downloadSizeMB: p.downloadSizeMB, license: p.license, licenseUrl: p.licenseUrl, notes: p.notes, links: p.links,
      files: p.files.map(f => ({ folder: f.folder, name: f.name, sizeMB: Math.round(f.sizeBytes / 1024 / 1024 * 10) / 10 })),
      installed: info !== null && presetInstalled(info, p),
    })),
    job: getLocalGenJob(),
    logPath: logFilePath(),
    linuxInstall: isLinux ? {
      python: { release: LINUX_PYTHON.release, version: LINUX_PYTHON.version, sizeMB: Math.round(LINUX_PYTHON.sizeBytes / 1024 / 1024) },
      sources: LINUX_COMFY_SOURCES.map(x => ({ label: x.label, url: x.url })),
      torchIndexes: LINUX_TORCH_INDEXES[config.platform].map(x => ({ label: x.label, url: x.url })),
    } : undefined,
  }
}

/** 设置端口 / 平台等（路由 POST /api/localgen/config）。 */
export function updateLocalGenConfig(input: { platform?: unknown; port?: unknown }): { ok: true; config: LocalGenConfig } | { ok: false; error: string } {
  const patch: Partial<LocalGenConfig> = {}
  if (input.platform !== undefined) {
    const p = parseLocalPlatform(input.platform)
    if (p === null) return { ok: false, error: '平台只能是 nvidia、intel 或 cpu' }
    if (hostOS() === 'win32' && p === 'cpu') return { ok: false, error: 'CPU 模式仅支持 Linux；Windows 平台只能是 nvidia 或 intel' }
    patch.platform = p
  }
  if (input.port !== undefined) {
    const n = Number(input.port)
    if (!Number.isFinite(n) || n < 1024 || n > 65535) return { ok: false, error: '端口必须是 1024–65535 的整数' }
    patch.port = Math.round(n)
  }
  return { ok: true, config: saveLocalGenConfig(patch) }
}
