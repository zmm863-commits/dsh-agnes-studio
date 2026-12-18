/**
 * 1.4.0 · C9 BGM 曲库 + Mureka 生成（Host 端）。
 *
 * 曲库目录：`dataRoot()/bgm`（上传 / 生成的曲目落这里）；同时扫描各短剧目录里
 * 已有的 BGM（task.json 的 bgm_file 以及 bgm* 音频文件），统一返回给前端挑歌。
 *
 * Mureka 生成需要 MUREKA_API_KEY（优先 DSH 凭据，其次环境变量）。外部接口细节
 * 可能随平台变化：任何一步失败都返回可读错误，不会卡住请求；任务状态可轮询。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { dataRoot, probeMedia } from './ffmpeg.js'
import { checkOutboundUrl, containedPath } from './http-guard.js'

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.webm'])

export interface MusicTrack {
  name: string
  /** 相对 dataRoot 的路径：`bgm/<file>` 或 `dramas/<id>/<file>` */
  rel: string
  bytes: number
  durationMs?: number
  source?: 'library' | 'drama'
  drama_id?: string
  createdAt?: number
}

export function musicLibraryDir(): string {
  const dir = join(dataRoot(), 'bgm')
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  return dir
}

function isAudioFile(name: string): boolean {
  return AUDIO_EXTS.has(extname(name).toLowerCase())
}

async function probeDurationMs(file: string): Promise<number | undefined> {
  try {
    const p = await probeMedia(file)
    if (p.ok && p.duration > 0) return Math.round(p.duration * 1000)
  } catch { /* 时长读不到就忽略 */ }
  return undefined
}

/** 列出曲库 + 短剧目录里已有的 BGM。 */
export async function listMusicTracks(): Promise<MusicTrack[]> {
  const tracks: MusicTrack[] = []
  const seen = new Set<string>()

  // 1) 曲库目录
  try {
    const dir = musicLibraryDir()
    for (const name of readdirSync(dir)) {
      const file = join(dir, name)
      try {
        if (!statSync(file).isFile()) continue
      } catch { continue }
      if (!isAudioFile(name)) continue
      const st = statSync(file)
      const rel = `bgm/${name}`
      if (seen.has(rel)) continue
      seen.add(rel)
      const durationMs = await probeDurationMs(file)
      tracks.push({
        name,
        rel,
        bytes: st.size,
        ...(durationMs !== undefined ? { durationMs } : {}),
        source: 'library',
        createdAt: Math.round(st.mtimeMs),
      })
    }
  } catch { /* ignore */ }

  // 2) 短剧目录里已有的 bgm（task.json 的 bgm_file + 文件名以 bgm 开头的音频）
  try {
    const dramasRoot = join(dataRoot(), 'dramas')
    if (existsSync(dramasRoot)) {
      for (const id of readdirSync(dramasRoot)) {
        const dir = join(dramasRoot, id)
        try {
          if (!statSync(dir).isDirectory()) continue
        } catch { continue }
        const names = new Set<string>()
        try {
          const task = JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')) as { bgm_file?: string }
          const bgm = String(task?.bgm_file ?? '').replace(/\\/g, '/')
          if (bgm && !bgm.includes('/')) names.add(bgm)
        } catch { /* 无 task.json 或损坏 */ }
        try {
          for (const n of readdirSync(dir)) {
            if (/^bgm/i.test(n) && isAudioFile(n)) names.add(n)
          }
        } catch { /* ignore */ }
        for (const name of names) {
          if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') continue
          const file = join(dir, name)
          try {
            if (!existsSync(file) || !statSync(file).isFile()) continue
          } catch { continue }
          const rel = `dramas/${id}/${name}`
          if (seen.has(rel)) continue
          seen.add(rel)
          const st = statSync(file)
          const durationMs = await probeDurationMs(file)
          tracks.push({
            name,
            rel,
            bytes: st.size,
            ...(durationMs !== undefined ? { durationMs } : {}),
            source: 'drama',
            drama_id: id,
            createdAt: Math.round(st.mtimeMs),
          })
        }
      }
    }
  } catch { /* ignore */ }

  return tracks
}

/** 把曲库/短剧里的 rel 解析为绝对路径（越界返回 null）。 */
export function resolveMusicRel(rel: unknown): string | null {
  if (typeof rel !== 'string' || rel.trim() === '') return null
  const clean = rel.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return null
  const segs = clean.split('/').filter(s => s !== '')
  if (segs.length < 2) return null
  let candidate: string | null = null
  if (segs[0] === 'bgm') candidate = containedPath(join(dataRoot(), 'bgm'), ...segs.slice(1))
  else if (segs[0] === 'dramas') candidate = containedPath(join(dataRoot(), 'dramas'), ...segs.slice(1))
  if (!candidate) return null
  try {
    return existsSync(candidate) && statSync(candidate).isFile() ? candidate : null
  } catch { return null }
}

function sanitizeTrackName(raw: unknown): string {
  const base = String(raw ?? '').trim().replace(/\\/g, '/').split('/').pop() ?? ''
  const noExt = base.replace(/\.[A-Za-z0-9]{1,6}$/, '')
  const safe = noExt.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80)
  return safe || `bgm-${Date.now().toString(36)}`
}

function extForAudioMime(mime: string): string {
  const m = mime.toLowerCase()
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3'
  if (m.includes('wav') || m.includes('wave')) return '.wav'
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return '.m4a'
  if (m.includes('ogg')) return '.ogg'
  if (m.includes('webm')) return '.webm'
  if (m.includes('flac')) return '.flac'
  return '.mp3'
}

/** 把一段音频字节保存到曲库，返回曲目信息。 */
export async function saveMusicBuffer(
  buffer: Buffer,
  rawName: string,
  opts: { ext?: string } = {},
): Promise<{ ok: true; track: MusicTrack } | { ok: false; error: string }> {
  if (!buffer || buffer.length === 0) return { ok: false, error: '音频内容为空' }
  if (buffer.length > 100 * 1024 * 1024) return { ok: false, error: '音频过大（上限 100 MB）' }
  const dir = musicLibraryDir()
  const base = sanitizeTrackName(rawName)
  const ext = (opts.ext && /^\.[a-z0-9]{1,6}$/i.test(opts.ext)) ? opts.ext.toLowerCase() : '.mp3'
  let fileName = `${base}${ext}`
  let file = join(dir, fileName)
  if (existsSync(file)) {
    fileName = `${base}-${Date.now().toString(36)}${ext}`
    file = join(dir, fileName)
  }
  try {
    writeFileSync(file, buffer)
    const st = statSync(file)
    const durationMs = await probeDurationMs(file)
    return {
      ok: true,
      track: {
        name: fileName,
        rel: `bgm/${fileName}`,
        bytes: st.size,
        ...(durationMs !== undefined ? { durationMs } : {}),
        source: 'library',
        createdAt: Date.now(),
      },
    }
  } catch (e) {
    return { ok: false, error: `写入曲库失败：${e instanceof Error ? e.message : String(e)}` }
  }
}

/** 上传曲库：接受 data URL。 */
export async function uploadMusic(input: {
  dataUrl?: string
  name?: string
}): Promise<{ ok: true; track: MusicTrack } | { ok: false; error: string }> {
  const raw = input?.dataUrl
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: '缺少 dataUrl' }
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(raw)
  if (!m) return { ok: false, error: 'dataUrl 格式不正确' }
  const mime = (m[1] || 'audio/mpeg').toLowerCase()
  if (!mime.startsWith('audio/') && mime !== 'application/octet-stream') {
    return { ok: false, error: `只支持音频 dataUrl，收到 ${mime}` }
  }
  let buffer: Buffer
  try {
    buffer = m[2] ? Buffer.from(m[3] ?? '', 'base64') : Buffer.from(decodeURIComponent(m[3] ?? ''), 'binary')
  } catch (e) {
    return { ok: false, error: `dataUrl 解码失败：${e instanceof Error ? e.message : String(e)}` }
  }
  if (buffer.length === 0) return { ok: false, error: '上传的音频为空' }
  const name = String(input.name ?? '').trim() || `bgm-${Date.now().toString(36)}`
  const extFromName = extname(name).toLowerCase()
  const ext = AUDIO_EXTS.has(extFromName) ? extFromName : extForAudioMime(mime)
  return await saveMusicBuffer(buffer, name, { ext })
}

// ─── Mureka 生成 ───────────────────────────────────────────────────────────

export interface MusicJob {
  id: string
  provider: 'mureka'
  status: 'pending' | 'running' | 'completed' | 'failed'
  prompt: string
  instrumental: boolean
  lyrics?: string
  remoteId?: string
  message?: string
  error?: string
  track?: MusicTrack
  createdAt: number
  updatedAt: number
}

const musicJobs = new Map<string, MusicJob>()

function jobsPath(): string {
  return join(dataRoot(), 'music-jobs.json')
}

function persistJobs(): void {
  try {
    const list = Array.from(musicJobs.values()).slice(-100)
    const p = jobsPath()
    const tmp = `${p}.tmp-${Date.now()}`
    writeFileSync(tmp, JSON.stringify({ jobs: list }, null, 2), 'utf8')
    renameSync(tmp, p)
  } catch { /* ignore */ }
}

function loadJobs(): void {
  if (musicJobs.size > 0) return
  try {
    const p = jobsPath()
    if (!existsSync(p)) return
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as { jobs?: MusicJob[] }
    for (const job of parsed?.jobs ?? []) {
      if (job && typeof job.id === 'string') musicJobs.set(job.id, job)
    }
  } catch { /* ignore */ }
}

export function getMusicJob(id: string): MusicJob | null {
  loadJobs()
  return musicJobs.get(id) ?? null
}

async function resolveMurekaKey(host?: {
  resolveCredential?(name: string, envName: string): Promise<string>
  resolveKey?(vendor: string): Promise<string>
}): Promise<string | null> {
  if (host?.resolveCredential) {
    try {
      const k = await host.resolveCredential('mureka', 'MUREKA_API_KEY')
      if (k) return k
    } catch { /* ignore */ }
  }
  if (host?.resolveKey) {
    try {
      const k = await host.resolveKey('mureka')
      if (k) return k
    } catch { /* ignore */ }
  }
  const env = process.env.MUREKA_API_KEY
  return env && env.length > 0 ? env : null
}

function murekaErrorMessage(json: any, fallback: string): string {
  const msg = json?.error?.message ?? json?.error ?? json?.message ?? json?.msg ?? json?.detail
  return typeof msg === 'string' && msg.trim() !== '' ? `${fallback}：${msg}` : fallback
}

function extractMurekaJobId(json: any): string {
  const candidates = [
    json?.id, json?.task_id, json?.job_id,
    json?.data?.id, json?.data?.task_id, json?.data?.job_id,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim()
    if (typeof c === 'number') return String(c)
  }
  return ''
}

function extractMurekaAudioUrl(json: any): string {
  const candidates = [
    json?.audio_url, json?.audioUrl, json?.url, json?.output?.url,
    json?.data?.audio_url, json?.data?.audioUrl, json?.data?.url,
    json?.result?.url, json?.result?.audio_url,
    json?.choices?.[0]?.audio_url, json?.choices?.[0]?.url,
    json?.choices?.[0]?.audio?.url,
    json?.data?.choices?.[0]?.audio_url, json?.data?.choices?.[0]?.url,
    json?.data?.choices?.[0]?.audio?.url,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && /^https?:\/\//i.test(c)) return c
  }
  // choices 里有时是相对路径或文件 id；一并当作 URL 线索返回
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c
  }
  return ''
}

function extractMurekaStatus(json: any): string {
  const s = json?.status ?? json?.state ?? json?.data?.status ?? json?.data?.state ?? ''
  return String(s).toLowerCase()
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: ac.signal })
  } finally {
    clearTimeout(timer)
  }
}

function downloadMusic(url: string, destHint: string, timeoutMs = 180_000): Promise<{ ok: true; track: MusicTrack } | { ok: false; error: string }> {
  return (async () => {
    const guarded = checkOutboundUrl(url)
    if (!guarded.ok) return { ok: false, error: `Mureka 返回的音频地址被拒绝：${guarded.reason}` }
    try {
      const r = await fetchWithTimeout(guarded.url.href, { method: 'GET' }, timeoutMs)
      if (!r.ok) return { ok: false, error: `下载 Mureka 音频失败 HTTP ${r.status}` }
      const buf = Buffer.from(await r.arrayBuffer())
      if (buf.length === 0) return { ok: false, error: 'Mureka 音频下载为空' }
      const ct = (r.headers.get('content-type') ?? '').toLowerCase()
      const urlPath = guarded.url.pathname
      const urlExt = extname(urlPath).toLowerCase()
      const ext = AUDIO_EXTS.has(urlExt) ? urlExt : ct.includes('wav') ? '.wav' : '.mp3'
      const saved = await saveMusicBuffer(buf, destHint, { ext })
      if (!saved.ok) return saved
      saved.track.source = 'library'
      return saved
    } catch (e) {
      return { ok: false, error: `下载 Mureka 音频失败：${e instanceof Error ? e.message : String(e)}` }
    }
  })()
}

async function pollMurekaJob(job: MusicJob, key: string): Promise<void> {
  const deadline = Date.now() + 10 * 60_000
  let waitMs = 2500
  let attempts = 0
  const remoteId = job.remoteId || job.id
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, waitMs))
    waitMs = 5000
    attempts++
    if (job.status === 'failed' || job.status === 'completed') return
    let json: any = null
    let lastErr = ''
    // 平台端点可能是 /song/status/{id} 或 /song/{id}，依次尝试
    for (const path of [`/v1/song/status/${encodeURIComponent(remoteId)}`, `/v1/song/${encodeURIComponent(remoteId)}`]) {
      try {
        const r = await fetchWithTimeout(`https://api.mureka.cn${path}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        }, 30_000)
        const text = await r.text()
        if (r.ok) {
          try { json = JSON.parse(text) } catch { lastErr = `响应不是 JSON：${text.slice(0, 160)}`; continue }
          break
        }
        lastErr = `HTTP ${r.status}: ${text.slice(0, 160)}`
        if (r.status === 404) continue
        break
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e)
      }
    }
    if (!json) {
      // 网络抖动允许重试几次；连续失败或 404 都汇总到时仍未拿到
      if (attempts >= 2 && /HTTP 404/.test(lastErr)) {
        job.status = 'failed'
        job.error = `无法查询 Mureka 任务状态（${lastErr}）；任务可能仍在平台侧生成，请到 Mureka 控制台查看。`
        job.updatedAt = Date.now()
        persistJobs()
        return
      }
      if (attempts >= 12) {
        job.status = 'failed'
        job.error = `查询 Mureka 任务状态失败：${lastErr || '未知错误'}`
        job.updatedAt = Date.now()
        persistJobs()
        return
      }
      continue
    }
    const state = extractMurekaStatus(json)
    job.status = 'running'
    job.message = `Mureka 状态：${state || '生成中'}`
    job.updatedAt = Date.now()
    persistJobs()
    if (['completed', 'complete', 'succeeded', 'success', 'done', 'finished'].includes(state)) {
      const url = extractMurekaAudioUrl(json)
      if (!url) {
        job.status = 'failed'
        job.error = 'Mureka 任务已完成，但响应里找不到音频地址（接口字段可能已变化）'
        job.updatedAt = Date.now()
        persistJobs()
        return
      }
      const downloadUrl = /^https?:\/\//i.test(url) ? url : `https://api.mureka.cn${url.startsWith('/') ? '' : '/'}${url}`
      const safeName = `mureka-${sanitizeTrackName(job.prompt)}-${job.id}`
      const saved = await downloadMusic(downloadUrl, safeName)
      if (saved.ok) {
        job.status = 'completed'
        job.track = saved.track
        job.message = '生成完成，已存入曲库'
        job.error = undefined
      } else {
        job.status = 'failed'
        job.error = saved.error
      }
      job.updatedAt = Date.now()
      persistJobs()
      return
    }
    if (['failed', 'fail', 'error', 'cancelled', 'canceled'].includes(state)) {
      job.status = 'failed'
      job.error = murekaErrorMessage(json, 'Mureka 生成失败')
      job.updatedAt = Date.now()
      persistJobs()
      return
    }
    // pending / queued / running / processing / generating → 继续等
  }
  job.status = 'failed'
  job.error = 'Mureka 生成超时（10 分钟内未完成）；任务可能仍在平台侧继续，请稍后到曲库或 Mureka 控制台查看。'
  job.updatedAt = Date.now()
  persistJobs()
}

/**
 * 提交 Mureka 音乐生成任务（异步）。返回任务 id，前端用 /api/music/status?id= 轮询。
 */
export async function startMusicGeneration(
  host: { resolveCredential?(name: string, envName: string): Promise<string>; resolveKey?(vendor: string): Promise<string> } | undefined,
  input: { prompt?: string; instrumental?: boolean; lyrics?: string },
): Promise<{ ok: boolean; id?: string; status?: string; error?: string; job?: MusicJob }> {
  const prompt = String(input?.prompt ?? '').trim()
  if (prompt === '') return { ok: false, error: '缺少 prompt（音乐风格描述）' }
  const key = await resolveMurekaKey(host)
  if (!key) {
    return {
      ok: false,
      error: '未配置 MUREKA_API_KEY：请在 DSH 设置/凭据中配置，或在本机 .env 写入 MUREKA_API_KEY=...。Mureka 音乐生成需要该 Key（没有 Key 也可以上传本地 BGM 到曲库）。',
    }
  }
  loadJobs()
  const id = `m-${randomUUID().slice(0, 10)}`
  const instrumental = input.instrumental === true
  const lyrics = typeof input.lyrics === 'string' && input.lyrics.trim() !== '' ? input.lyrics.trim() : undefined
  const job: MusicJob = {
    id,
    provider: 'mureka',
    status: 'pending',
    prompt,
    instrumental,
    ...(lyrics ? { lyrics } : {}),
    message: '正在提交到 Mureka…',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  musicJobs.set(id, job)
  persistJobs()

  const body: Record<string, unknown> = {
    model: 'auto',
    prompt,
    instrumental,
  }
  if (lyrics) body.lyrics = lyrics
  try {
    const r = await fetchWithTimeout('https://api.mureka.cn/v1/song/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, 60_000)
    const text = await r.text()
    let json: any = null
    try { json = JSON.parse(text) } catch { /* 保留原文在错误里 */ }
    if (!r.ok) {
      job.status = 'failed'
      job.error = `Mureka 提交失败 HTTP ${r.status}: ${json ? murekaErrorMessage(json, '请求被拒绝') : text.slice(0, 240)}`
      job.updatedAt = Date.now()
      persistJobs()
      return { ok: false, id, status: 'failed', error: job.error, job }
    }
    if (!json) {
      job.status = 'failed'
      job.error = `Mureka 返回不可解析：${text.slice(0, 240)}`
      job.updatedAt = Date.now()
      persistJobs()
      return { ok: false, id, status: 'failed', error: job.error, job }
    }
    const remoteId = extractMurekaJobId(json)
    if (!remoteId) {
      job.status = 'failed'
      job.error = murekaErrorMessage(json, 'Mureka 响应里没有任务 id（接口字段可能已变化）')
      job.updatedAt = Date.now()
      persistJobs()
      return { ok: false, id, status: 'failed', error: job.error, job }
    }
    job.remoteId = remoteId
    job.status = 'running'
    job.message = '已提交，等待 Mureka 生成…'
    job.updatedAt = Date.now()
    persistJobs()
    // 后台轮询；不阻塞接口
    void pollMurekaJob(job, key).catch(e => {
      job.status = 'failed'
      job.error = `Mureka 轮询异常：${e instanceof Error ? e.message : String(e)}`
      job.updatedAt = Date.now()
      persistJobs()
    })
    return { ok: true, id, status: job.status, job }
  } catch (e) {
    job.status = 'failed'
    job.error = `Mureka 提交失败：${e instanceof Error ? e.message : String(e)}`
    job.updatedAt = Date.now()
    persistJobs()
    return { ok: false, id, status: 'failed', error: job.error, job }
  }
}

/** 供测试 / 诊断：曲库目录路径。 */
export function musicDirForTests(): string {
  return musicLibraryDir()
}
