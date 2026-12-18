/**
 * 视频解析 → 镜头清单 → 一键建复刻项目（1.4.0 E5）。
 *
 * 输入是「视频解析」页签得到的镜头清单（每镜的起止时间、可选缩略图与提示词），
 * 输出是一个真正的短剧任务：`dataRoot()/dramas/<id>/task.json`，状态停在
 * 「已有分镜、等待逐镜生成」。**绝不自动提交付费视频生成** —— 建项目本身不花钱，
 * 后续逐镜生成由创作者在面板里点，或由 Agent 工具走审批后触发。
 *
 * 任务形状按 drama-engine 的 `DramaTask` 写：
 *  - `shots` 每项同时带 drama-engine 读的 `shot_index` / `prompt_en` / `action` /
 *    `camera_movement` / `transition`，以及镜头清单原始口径的 `index` / `prompt` /
 *    `duration_sec` / `status:'pending'` / `characters`（两边字段都留着，谁读都不缺）；
 *  - `video_results` 逐镜预置一条 `pending`，面板才会出现「生成」按钮；
 *  - `status:'paused_video'` + `step:'step4'`：有分镜与 video_results、等人生成，
 *    重启后 rehydrateDramas 也不会把它标成失败；
 *  - `source:'remake'` / `source_name` 写入任务（DramaTask 接口上没有这两个字段，
 *    作为扩展字段原样落盘；normalizeTask 不会剥掉未知字段）。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { containedPath, isSafeId } from './http-guard.js'
import { modelFor } from './model-defaults.js'
import { dataRoot } from './ffmpeg.js'
import { normalizeTask, rehydrateDramas, type DramaShot, type DramaTask, type VideoResult } from './drama-engine.js'
import { stampProjectRef } from './project-engine.js'

/** 单镜提示词上限（字符）。 */
export const REMAKE_MAX_PROMPT_CHARS = 2000
/** 一次最多导入的镜头数。 */
export const REMAKE_MAX_SHOTS = 500
/** 标题 / 来源名上限。 */
const MAX_TITLE = 120
const MAX_SOURCE_NAME = 200

export interface RemakeShotInput {
  start?: unknown
  end?: unknown
  thumb?: unknown
  prompt?: unknown
  action?: unknown
}

export interface RemakeCreateInput {
  title?: unknown
  source_name?: unknown
  ratio?: unknown
  shots?: unknown
  duration_sec?: unknown
  /** 1.4.0 D5：直接归入某个统一项目（可空）。 */
  project_id?: unknown
}

export interface RemakeCreateSuccess {
  ok: true
  drama_id: string
  shots: number
  status: 'paused_video'
  /** 明确告知调用方：没有自动生成、没有产生费用。 */
  auto_generate: false
  tutorial?: string
}

export interface RemakeCreateFailure {
  ok: false
  status: number
  error: string
}

export type RemakeCreateOutcome = RemakeCreateSuccess | RemakeCreateFailure

interface NormalizedShot {
  start: number
  end: number
  duration: number
  prompt: string
  action: string
  thumb?: string
}

function charLen(s: string): number {
  return Array.from(s).length
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
}

function validateRatio(raw: unknown): { ok: true; ratio?: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, ratio: undefined }
  if (typeof raw !== 'string') return { ok: false, error: 'ratio 必须是字符串（如 9:16、16:9）' }
  const ratio = raw.trim()
  const m = /^(\d{1,3}):(\d{1,3})$/.exec(ratio)
  if (!m || Number(m[1]) <= 0 || Number(m[2]) <= 0) {
    return { ok: false, error: `ratio 不合法：「${ratio}」（应为 宽:高，如 9:16 / 16:9 / 1:1）` }
  }
  return { ok: true, ratio }
}

function normalizeShots(raw: unknown, totalDuration: number | undefined): { ok: true; shots: NormalizedShot[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: 'shots 必须是数组（至少一个镜头）' }
  if (raw.length === 0) return { ok: false, error: 'shots 不能为空：至少需要一个镜头' }
  if (raw.length > REMAKE_MAX_SHOTS) return { ok: false, error: `镜头数过多（${raw.length} > ${REMAKE_MAX_SHOTS}），请分批导入` }

  const shots: NormalizedShot[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as RemakeShotInput | null
    const label = `第 ${i + 1} 个镜头`
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `${label}格式不对（应为对象）` }
    }
    const start = typeof item.start === 'number' ? item.start : Number(item.start)
    const end = typeof item.end === 'number' ? item.end : Number(item.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return { ok: false, error: `${label}的 start/end 必须是数字` }
    }
    if (start < 0) return { ok: false, error: `${label}的 start 不能为负数（收到 ${start}）` }
    if (end <= start) return { ok: false, error: `${label}的 end（${end}）必须大于 start（${start}）` }
    const duration = end - start
    if (duration < 0.2) return { ok: false, error: `${label}时长过短（${duration.toFixed(2)} 秒），至少 0.2 秒` }
    if (duration > 600) return { ok: false, error: `${label}时长过长（${duration.toFixed(1)} 秒），单镜最多 600 秒` }

    if (!isBlank(item.prompt) && typeof item.prompt !== 'string') return { ok: false, error: `${label}的 prompt 必须是字符串` }
    if (!isBlank(item.action) && typeof item.action !== 'string') return { ok: false, error: `${label}的 action 必须是字符串` }
    const promptRaw = typeof item.prompt === 'string' ? item.prompt.trim() : ''
    if (charLen(promptRaw) > REMAKE_MAX_PROMPT_CHARS) {
      return { ok: false, error: `${label}的 prompt 过长（${charLen(promptRaw)} 字符 > ${REMAKE_MAX_PROMPT_CHARS}）` }
    }
    const actionRaw = typeof item.action === 'string' ? item.action.trim() : ''
    // prompt 缺省时用 action 兜底；两者都没有就生成一条可读的占位提示词，
    // 不让空提示词一路流到付费视频接口才报错。
    const prompt = promptRaw !== '' ? promptRaw : actionRaw !== '' ? actionRaw : `复刻原视频 ${start.toFixed(1)}s–${end.toFixed(1)}s 的画面与动作`
    if (charLen(prompt) > REMAKE_MAX_PROMPT_CHARS) {
      return { ok: false, error: `${label}的 prompt 过长（${charLen(prompt)} 字符 > ${REMAKE_MAX_PROMPT_CHARS}）` }
    }
    const thumb = typeof item.thumb === 'string' && item.thumb.trim() !== '' ? item.thumb.trim() : undefined
    shots.push({ start, end, duration, prompt, action: actionRaw, thumb })
  }

  // 时间轴校验：按镜头顺序不得倒退（允许相邻镜头有极小重叠，但 start 必须非递减）
  for (let i = 1; i < shots.length; i++) {
    if (shots[i].start < shots[i - 1].start) {
      return { ok: false, error: `第 ${i + 1} 个镜头的 start（${shots[i].start}）早于第 ${i} 个镜头（${shots[i - 1].start}）：请按时间顺序排列` }
    }
  }
  if (totalDuration !== undefined) {
    const maxEnd = Math.max(...shots.map(s => s.end))
    if (maxEnd > totalDuration + 0.5) {
      return { ok: false, error: `镜头结束时间（${maxEnd.toFixed(2)}s）超出视频总时长 duration_sec（${totalDuration}s）` }
    }
  }
  return { ok: true, shots }
}

function buildRemakeTask(
  dramaId: string,
  input: { title: string; sourceName: string; ratio: string | undefined; durationSec: number; shots: NormalizedShot[]; projectId?: string },
  now: number,
): DramaTask & { source: 'remake'; source_name: string; remake: Record<string, unknown> } {
  const shots: Array<DramaShot & Record<string, unknown>> = []
  const videoResults: VideoResult[] = []
  input.shots.forEach((s, i) => {
    const idx = i + 1
    const pad = String(idx).padStart(3, '0')
    const shotId = `SHOT-RMK-${pad}`
    const sceneDesc = s.action !== '' ? s.action : `复刻镜头 ${idx}（${s.start.toFixed(1)}s–${s.end.toFixed(1)}s）`
    shots.push({
      // drama-engine 读取的字段
      shot_index: idx,
      scene_desc: sceneDesc,
      characters: [],
      action: s.action !== '' ? s.action : '复刻原视频镜头动作',
      camera: '',
      camera_movement: { type: '', intent: '' },
      dialogue: '',
      prompt_en: s.prompt,
      transition: { type: '', description: '' },
      shot_id: shotId,
      duration_sec: Number(s.duration.toFixed(2)),
      // 镜头清单原始口径（解析/面板侧读取）
      index: idx,
      prompt: s.prompt,
      status: 'pending',
      start: s.start,
      end: s.end,
      source_start: s.start,
      source_end: s.end,
    })
    videoResults.push({
      shot_index: idx,
      shot_id: shotId,
      status: 'pending',
      review_status: 'pending',
      versions: [],
      attempts: 0,
      elapsed_ms: 0,
      billed_seconds: 0,
      est_cost: 0,
    })
  })

  const firstDur = input.shots[0]?.duration ?? 5
  const shotDuration = Math.max(1, Math.min(30, Math.round(firstDur * 10) / 10))
  const task = {
    drama_id: dramaId,
    prompt: input.title !== '' ? `视频复刻：${input.title}` : input.sourceName !== '' ? `视频复刻：${input.sourceName}` : '视频复刻项目',
    status: 'paused_video' as const,
    step: 'step4',
    message: `已从视频解析创建复刻项目，共 ${input.shots.length} 镜，等待逐镜生成（未自动生成、未产生费用）`,
    shots,
    storyboard: { shots },
    video_results: videoResults,
    text_model: modelFor('text'),
    image_model: modelFor('image'),
    video_model: modelFor('video'),
    shot_duration: shotDuration,
    created_at: now,
    updated_at: now,
    source: 'remake' as const,
    source_name: input.sourceName,
    ...(input.projectId !== undefined ? { project_id: input.projectId } : {}),
    remake: {
      title: input.title,
      source_name: input.sourceName,
      duration_sec: input.durationSec,
      ratio: input.ratio ?? null,
      shot_count: input.shots.length,
      // 缩略图可能很大（data URL），只留引用、不落盘到 task.json，避免把任务文件撑爆
      thumbs: input.shots.map(s => (s.thumb !== undefined ? true : false)),
    },
  }
  if (input.ratio !== undefined) (task as Record<string, unknown>).aspect_ratio = input.ratio
  return task as unknown as DramaTask & { source: 'remake'; source_name: string; remake: Record<string, unknown> }
}

/**
 * 创建复刻项目（只落盘任务，不自动生成）。
 *
 * @returns 成功 `{ok:true, drama_id}`；校验失败 400 / 写盘失败 500 的可读错误。
 */
export function createRemakeProject(body: RemakeCreateInput): RemakeCreateOutcome {
  const input = body !== null && typeof body === 'object' ? body : {}

  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (charLen(title) > MAX_TITLE) return { ok: false, status: 400, error: `title 过长（${charLen(title)} 字符 > ${MAX_TITLE}）` }
  const sourceName = typeof input.source_name === 'string' ? input.source_name.trim() : ''
  if (charLen(sourceName) > MAX_SOURCE_NAME) {
    return { ok: false, status: 400, error: `source_name 过长（${charLen(sourceName)} 字符 > ${MAX_SOURCE_NAME}）` }
  }

  const ratioCheck = validateRatio(input.ratio)
  if (!ratioCheck.ok) return { ok: false, status: 400, error: ratioCheck.error }

  let durationSec: number | undefined
  if (!isBlank(input.duration_sec)) {
    const d = typeof input.duration_sec === 'number' ? input.duration_sec : Number(input.duration_sec)
    if (!Number.isFinite(d) || d <= 0) return { ok: false, status: 400, error: 'duration_sec 必须是正数（秒）' }
    if (d > 86_400) return { ok: false, status: 400, error: 'duration_sec 过大（最多 86400 秒）' }
    durationSec = d
  }

  const shotsCheck = normalizeShots(input.shots, durationSec)
  if (!shotsCheck.ok) return { ok: false, status: 400, error: shotsCheck.error }
  const shots = shotsCheck.shots
  const effectiveDuration = durationSec ?? Math.max(...shots.map(s => s.end))
  const projectId = typeof input.project_id === 'string' && input.project_id.trim() !== '' ? input.project_id.trim().slice(0, 120) : undefined

  const dramasRoot = join(dataRoot(), 'dramas')
  const id = randomUUID().slice(0, 12)
  if (!isSafeId(id)) return { ok: false, status: 500, error: '生成的 drama_id 不合法' }
  const dir = containedPath(dramasRoot, id)
  const taskPath = containedPath(dramasRoot, id, 'task.json')
  if (dir === null || taskPath === null) return { ok: false, status: 500, error: '任务路径越界' }
  if (existsSync(taskPath)) return { ok: false, status: 409, error: '生成的任务 id 冲突，请重试' }

  const now = Date.now()
  const task = buildRemakeTask(id, {
    title,
    sourceName,
    ratio: ratioCheck.ratio,
    durationSec: effectiveDuration,
    shots,
    projectId,
  }, now)
  if (projectId !== undefined) { try { stampProjectRef(projectId, { dramaId: id }) } catch { /* 项目层失败不影响任务创建 */ } }

  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(taskPath, JSON.stringify(task, null, 2), 'utf8')
  } catch (e) {
    return { ok: false, status: 500, error: `task.json 写入失败：${e instanceof Error ? e.message : String(e)}` }
  }

  // 让内存任务表加载刚写下的任务（与启动时同一入口）。新任务是 paused_video，
  // rehydrateDramas 不会把它标成失败；也不触发任何上游生成。
  try {
    normalizeTask(task as unknown as DramaTask)
    rehydrateDramas()
  } catch (e) {
    // 落盘已经成功：即使内存加载失败，任务在磁盘上仍然可用，下一次读取会从磁盘补回
    return {
      ok: true,
      drama_id: id,
      shots: shots.length,
      status: 'paused_video',
      auto_generate: false,
      tutorial: `任务已落盘，但内存加载出现异常：${e instanceof Error ? e.message : String(e)}（重启/刷新后会自动加载）`,
    }
  }

  return { ok: true, drama_id: id, shots: shots.length, status: 'paused_video', auto_generate: false }
}
