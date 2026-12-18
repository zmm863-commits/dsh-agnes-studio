/**
 * 1.4.0 · C7 对口型适配器（Wan2.2-S2V / Sync.so）。
 *
 * 两家服务都要求**公网可访问的素材 URL**：
 *   - wan ：DashScope 原生异步 API（图片 + 音频 → 说话视频）；
 *   - sync：Sync.so v2（已有视频 + 音频 → 对口型视频）。
 *
 * 本机文件（口播 TTS 产物、上传的本地素材）外部服务读不到：此时返回可读错误，
 * 由调用方决定让任务明确失败（lipsync 开启时绝不静默降级成普通口播）。
 *
 * 真实调用依赖对应 Key 与公网 URL；请求构造与错误路径经过单测，外部服务行为
 * 未经真机验证的部分在 1.4.0 报告中如实标注。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { checkOutboundUrl } from './http-guard.js'

export type LipsyncProvider = 'wan' | 'sync'

export interface LipsyncHost {
  resolveCredential?(name: string, envName: string): Promise<string>
  resolveKey?(vendor: string): Promise<string>
}

export interface LipsyncRequest {
  provider: LipsyncProvider | string
  /** 生成结果落盘路径（mp4）。 */
  destFile: string
  /** wan 需要：公网图片 URL（角色形象/首帧）。 */
  imageUrl?: string
  /** wan/sync 需要：公网音频 URL（说话音频）。 */
  audioUrl?: string
  /** sync 需要：公网视频 URL（已有视频）。 */
  videoUrl?: string
  prompt?: string
  resolution?: string
  /** 仅 Sync.so：模型名（默认 lipsync-2）。 */
  model?: string
  timeoutMs?: number
  pollIntervalMs?: number
}

export interface LipsyncResult {
  ok: boolean
  provider: string
  file?: string
  taskId?: string
  error?: string
  detail?: string
}

const WAN_ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis'
const WAN_TASK_ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1/tasks'
const SYNTHESIS_MODEL = 'wan2.2-s2v'
const SYNC_ENDPOINT = 'https://api.sync.so/v2/generate'

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function normalizeProvider(value: unknown): LipsyncProvider | null {
  const p = String(value ?? '').trim().toLowerCase()
  if (p === 'wan' || p === 'wan2.2-s2v' || p === 'dashscope' || p === 'qwen') return 'wan'
  if (p === 'sync' || p === 'sync.so' || p === 'syncso') return 'sync'
  return null
}

/** 校验素材地址必须是公网 http(s) URL（本地路径/内网地址给出具体原因）。 */
export function checkPublicMediaUrl(raw: unknown, label: string): { ok: true; url: string } | { ok: false; error: string } {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value === '') {
    return {
      ok: false,
      error: `对口型需要公网可访问的${label} URL，但当前没有提供。本机文件无法被外部服务读取，请先上传到公网地址。`,
    }
  }
  if (!/^https?:\/\//i.test(value)) {
    return {
      ok: false,
      error: `对口型需要公网可访问的${label} URL，收到的是本机路径「${value.slice(0, 120)}」。外部服务读不到本机文件，请先上传到公网地址。`,
    }
  }
  const guarded = checkOutboundUrl(value)
  if (!guarded.ok) {
    return { ok: false, error: `对口型的${label} URL 不可用：${guarded.reason}（必须是公网可访问地址）` }
  }
  return { ok: true, url: value }
}

async function resolveDashScopeKey(host: LipsyncHost): Promise<{ key: string; env: string } | null> {
  if (host?.resolveCredential) {
    for (const [name, env] of [['qwen', 'QWEN_API_KEY'], ['qwen', 'DASHSCOPE_API_KEY']] as const) {
      try {
        const key = await host.resolveCredential(name, env)
        if (key) return { key, env }
      } catch { /* 继续 */ }
    }
  }
  if (host?.resolveKey) {
    try {
      const key = await host.resolveKey('qwen')
      if (key) return { key, env: 'QWEN_API_KEY' }
    } catch { /* ignore */ }
  }
  for (const env of ['QWEN_API_KEY', 'DASHSCOPE_API_KEY']) {
    const key = process.env[env]
    if (key && key.length > 0) return { key, env }
  }
  return null
}

async function resolveSyncKey(host: LipsyncHost): Promise<{ key: string; env: string } | null> {
  if (host?.resolveCredential) {
    try {
      const key = await host.resolveCredential('sync', 'SYNC_API_KEY')
      if (key) return { key, env: 'SYNC_API_KEY' }
    } catch { /* ignore */ }
  }
  if (host?.resolveKey) {
    try {
      const key = await host.resolveKey('sync')
      if (key) return { key, env: 'SYNC_API_KEY' }
    } catch { /* ignore */ }
  }
  const env = process.env.SYNC_API_KEY
  if (env && env.length > 0) return { key: env, env: 'SYNC_API_KEY' }
  return null
}

async function fetchJsonTimed(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; json?: any; text?: string; error?: string }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, { ...init, signal: ac.signal })
    const text = await r.text()
    let json: any = undefined
    try { json = text ? JSON.parse(text) : {} } catch { /* 保留 text */ }
    if (!r.ok) {
      const detail = json?.error?.message ?? json?.message ?? json?.output?.message ?? text.slice(0, 240)
      return { ok: false, status: r.status, json, text, error: `HTTP ${r.status}: ${String(detail).slice(0, 240)}` }
    }
    return { ok: true, status: r.status, json, text }
  } catch (e) {
    return { ok: false, status: 0, error: errMsg(e) }
  } finally {
    clearTimeout(timer)
  }
}

async function downloadVideo(url: string, destFile: string, timeoutMs: number): Promise<{ ok: boolean; error?: string }> {
  const guarded = checkOutboundUrl(url)
  if (!guarded.ok) return { ok: false, error: `生成视频地址被拒绝：${guarded.reason}` }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(guarded.url.href, { signal: ac.signal })
    if (!r.ok) return { ok: false, error: `下载生成视频失败 HTTP ${r.status}` }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length === 0) return { ok: false, error: '下载的生成视频为空' }
    try { mkdirSync(dirname(destFile), { recursive: true }) } catch { /* ignore */ }
    writeFileSync(destFile, buf)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `下载生成视频失败：${errMsg(e)}` }
  } finally {
    clearTimeout(timer)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, Math.max(0, ms)))
}

// ─── Wan2.2-S2V（DashScope 原生异步 API）───────────────────────────────────

export async function runWanLipsync(host: LipsyncHost, req: LipsyncRequest): Promise<LipsyncResult> {
  const image = checkPublicMediaUrl(req.imageUrl, '图片')
  if (!image.ok) return { ok: false, provider: 'wan', error: image.error }
  const audio = checkPublicMediaUrl(req.audioUrl, '音频')
  if (!audio.ok) return { ok: false, provider: 'wan', error: audio.error }
  const resolved = await resolveDashScopeKey(host)
  if (!resolved) {
    return {
      ok: false,
      provider: 'wan',
      error: '未配置 QWEN_API_KEY / DASHSCOPE_API_KEY：Wan2.2-S2V 对口型需要 DashScope Key，请在 DSH 设置或本机 .env 中配置后重试。',
    }
  }
  const timeoutMs = req.timeoutMs ?? 10 * 60_000
  const pollInterval = req.pollIntervalMs ?? 5000
  const body = {
    model: SYNTHESIS_MODEL,
    input: {
      image_url: image.url,
      audio_url: audio.url,
      ...(req.prompt ? { prompt: req.prompt } : {}),
    },
    parameters: {
      resolution: req.resolution || '480P',
    },
  }
  const submit = await fetchJsonTimed(WAN_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resolved.key}`,
      'Content-Type': 'application/json',
      'X-DashScope-Async': 'enable',
    },
    body: JSON.stringify(body),
  }, 60_000)
  if (!submit.ok) {
    return {
      ok: false,
      provider: 'wan',
      error: `Wan2.2-S2V 提交失败：${submit.error}。请确认 QWEN_API_KEY/DASHSCOPE_API_KEY 有效、已开通 Wan2.2-S2V，且图/音频 URL 公网可访问。`,
    }
  }
  const json = submit.json
  if (json?.code || json?.message) {
    if (json?.code) {
      return { ok: false, provider: 'wan', error: `Wan2.2-S2V 提交失败：${json.code} ${json.message || ''}`.trim() }
    }
  }
  const taskId = String(json?.output?.task_id ?? json?.output?.taskId ?? json?.task_id ?? '').trim()
  if (!taskId) {
    return { ok: false, provider: 'wan', error: `Wan2.2-S2V 响应里没有 output.task_id：${String(submit.text ?? '').slice(0, 200)}` }
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(pollInterval)
    const poll = await fetchJsonTimed(`${WAN_TASK_ENDPOINT}/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${resolved.key}` },
    }, 30_000)
    if (!poll.ok) {
      if (poll.status === 429 || poll.status >= 500) continue
      return { ok: false, provider: 'wan', taskId, error: `查询 Wan2.2-S2V 任务失败：${poll.error}` }
    }
    const out = poll.json?.output ?? poll.json ?? {}
    const status = String(out.task_status ?? out.status ?? '').toUpperCase()
    if (status === 'SUCCEEDED' || status === 'SUCCESS' || status === 'COMPLETED') {
      const videoUrl = String(out.video_url ?? out.videoUrl ?? out.results?.video_url ?? '').trim()
      if (!videoUrl) return { ok: false, provider: 'wan', taskId, error: 'Wan2.2-S2V 任务成功但响应里没有 video_url' }
      const dl = await downloadVideo(videoUrl, req.destFile, 300_000)
      if (!dl.ok) return { ok: false, provider: 'wan', taskId, error: dl.error }
      return { ok: true, provider: 'wan', taskId, file: req.destFile }
    }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'CANCELLED' || status === 'UNKNOWN' || status === 'ERROR') {
      const msg = String(out.message ?? out.code ?? poll.json?.message ?? '').trim()
      return { ok: false, provider: 'wan', taskId, error: `Wan2.2-S2V 任务失败（${status}${msg ? `：${msg}` : ''}）` }
    }
  }
  return { ok: false, provider: 'wan', taskId, error: `Wan2.2-S2V 任务超时（${Math.round(timeoutMs / 1000)}s 未完成）` }
}

// ─── Sync.so v2 ────────────────────────────────────────────────────────────

export async function runSyncLipsync(host: LipsyncHost, req: LipsyncRequest): Promise<LipsyncResult> {
  const video = checkPublicMediaUrl(req.videoUrl, '视频')
  if (!video.ok) return { ok: false, provider: 'sync', error: video.error }
  const audio = checkPublicMediaUrl(req.audioUrl, '音频')
  if (!audio.ok) return { ok: false, provider: 'sync', error: audio.error }
  const resolved = await resolveSyncKey(host)
  if (!resolved) {
    return {
      ok: false,
      provider: 'sync',
      error: '未配置 SYNC_API_KEY：Sync.so 对口型需要该 Key，请在 DSH 设置/凭据中配置，或在本机 .env 写入 SYNC_API_KEY=...。',
    }
  }
  const timeoutMs = req.timeoutMs ?? 10 * 60_000
  const pollInterval = req.pollIntervalMs ?? 5000
  const body = {
    model: req.model || 'lipsync-2',
    input: [
      { type: 'video', url: video.url },
      { type: 'audio', url: audio.url },
    ],
    ...(req.prompt ? { options: { prompt: req.prompt } } : {}),
  }
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': resolved.key,
  }
  const submit = await fetchJsonTimed(SYNC_ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }, 60_000)
  if (!submit.ok) {
    return {
      ok: false,
      provider: 'sync',
      error: `Sync.so 提交失败：${submit.error}。请确认 SYNC_API_KEY 有效、账户有额度，且视频/音频 URL 公网可访问。`,
    }
  }
  const json = submit.json
  const id = String(json?.id ?? json?.jobId ?? json?.job_id ?? json?.data?.id ?? '').trim()
  if (!id) {
    return { ok: false, provider: 'sync', error: `Sync.so 响应里没有任务 id：${String(submit.text ?? '').slice(0, 200)}` }
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(pollInterval)
    const poll = await fetchJsonTimed(`${SYNC_ENDPOINT}/${encodeURIComponent(id)}`, { method: 'GET', headers }, 30_000)
    if (!poll.ok) {
      if (poll.status === 429 || poll.status >= 500) continue
      return { ok: false, provider: 'sync', taskId: id, error: `查询 Sync.so 任务失败：${poll.error}` }
    }
    const pj = poll.json ?? {}
    const status = String(pj.status ?? pj.state ?? pj.data?.status ?? '').toUpperCase()
    if (status === 'COMPLETED' || status === 'SUCCEEDED' || status === 'SUCCESS' || status === 'DONE') {
      const outputUrl = String(pj.outputUrl ?? pj.output_url ?? pj.videoUrl ?? pj.video_url ?? pj.url ?? pj.data?.outputUrl ?? pj.data?.url ?? '').trim()
      if (!outputUrl) return { ok: false, provider: 'sync', taskId: id, error: 'Sync.so 任务完成但响应里没有 outputUrl' }
      const dl = await downloadVideo(outputUrl, req.destFile, 300_000)
      if (!dl.ok) return { ok: false, provider: 'sync', taskId: id, error: dl.error }
      return { ok: true, provider: 'sync', taskId: id, file: req.destFile }
    }
    if (status === 'FAILED' || status === 'ERROR' || status === 'REJECTED' || status === 'CANCELED' || status === 'CANCELLED') {
      const msg = String(pj.error ?? pj.message ?? pj.data?.error ?? '').trim()
      return { ok: false, provider: 'sync', taskId: id, error: `Sync.so 任务失败（${status}${msg ? `：${msg}` : ''}）` }
    }
  }
  return { ok: false, provider: 'sync', taskId: id, error: `Sync.so 任务超时（${Math.round(timeoutMs / 1000)}s 未完成）` }
}

/**
 * 统一入口：根据 provider 调用对应适配器；任何异常收敛成可读错误。
 */
export async function runLipsync(host: LipsyncHost, req: LipsyncRequest): Promise<LipsyncResult> {
  const provider = normalizeProvider(req?.provider)
  if (!provider) {
    return {
      ok: false,
      provider: String(req?.provider ?? ''),
      error: `未知对口型 provider「${String(req?.provider)}」；可选：wan（Wan2.2-S2V，图片+音频） / sync（Sync.so，视频+音频）。`,
    }
  }
  if (!req.destFile) return { ok: false, provider, error: '缺少对口型输出文件路径 destFile' }
  try {
    return provider === 'wan' ? await runWanLipsync(host, req) : await runSyncLipsync(host, req)
  } catch (e) {
    return { ok: false, provider, error: `对口型调用异常：${errMsg(e)}` }
  }
}

/** 常用检查：开启对口型时，provider 是否与素材形态匹配。 */
export function lipsyncHintFor(provider: string, hasImage: boolean, hasVideo: boolean): string | null {
  const p = normalizeProvider(provider)
  if (!p) return null
  if (p === 'wan' && !hasImage) return 'Wan2.2-S2V 需要角色图片（image_url）+ 音频（audio_url）'
  if (p === 'sync' && !hasVideo) return 'Sync.so 需要已有视频（video_url）+ 音频（audio_url）'
  return null
}
