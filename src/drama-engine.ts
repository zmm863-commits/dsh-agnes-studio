/**
 * 短剧流水线引擎 — Host 端核心逻辑
 * 管理短剧任务的创建、状态、持久化和异步执行。
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, statSync, createReadStream } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { modelFor } from './model-defaults.js'
import {
  concatVideos, buildSrt, burnSubtitles, probeMedia, ffmpegStatus,
  dramaDir, dataRoot,
} from './ffmpeg.js'
import { VENDOR_BASE_URLS as VENDOR_URLS, getVendorFromModel as getVendor } from './vendors.js'

// ─── Host 能力注入 ──────────────────────────────────────────────────────────

/**
 * Host-side capabilities the drama engine needs. Injected by index.ts so this
 * module stays free of webServer/credential internals.
 */
export interface DramaHost {
  /** API key for a vendor (agnes/deepseek/...). Throws when unconfigured. */
  resolveKey(vendor: string): Promise<string>
  /** Call a vendor API and return parsed JSON. Throws Error on failure. */
  call(vendor: string, endpoint: string, opts?: {
    method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number
  }): Promise<any>
  /** Resolve a non-vendor credential, e.g. the TTS key. */
  resolveCredential(name: string, envName: string): Promise<string>
}

// ─── 类型定义 ──────────────────────────────────────────────────────────────

export type DramaStatus =
  | 'started' | 'step1' | 'paused_story' | 'paused_script'
  | 'step2' | 'step3' | 'paused_assets' | 'step4'
  | 'paused_video' | 'merging' | 'completed' | 'failed' | 'stopped'

export interface DramaShot {
  shot_index: number; scene_desc: string; characters: string[]; action: string
  camera: string; camera_movement: { type: string; intent: string }
  dialogue?: string; prompt_en: string; transition: { type: string; description: string }
}

export interface DramaAsset {
  category: 'characters' | 'scenes' | 'props'; name: string; desc: string
  prompt_en?: string; img_prompt?: string; image_url?: string; local_file?: string
  status: 'pending' | 'generating' | 'done' | 'error'
}

/**
 * 制片审核结论。与视频生成状态（status）正交：生成成功不等于可进成片，
 * 必须有人看过这一镜并点了「通过」。
 */
export type ReviewStatus = 'pending' | 'approved' | 'rework' | 'skipped'

/**
 * 退回原因。值直接用中文：它会原样落进 task.json、也是给创作者看的最终文案，
 * 额外维护一份英文枚举 + 映射表只会多一处会漂移的地方。
 */
export const REWORK_REASONS = ['人脸漂移', '空间错乱', '动作不对', '时长不对', '台词字幕错', '其他'] as const
export type ReworkReason = (typeof REWORK_REASONS)[number]

/**
 * 一次生成尝试的版本记录。
 *
 * 【为什么留失败版本】失败也真的付过钱：只留成功版本，台账里的「抽卡次数」和
 * 估算成本就会低于实际，用户会以为重跑是免费的。
 */
export interface VideoVersion {
  /** 版本号，形如 v1 / v2；同一个镜头内唯一。 */
  id: string
  /**
   * 该版本的文件名（**只有 basename**）。媒体路由只接受 basename，
   * 存相对路径或绝对路径会让预览直接 404。
   */
  file: string
  prompt: string
  mode: 'text' | 'image'
  model: string
  seed?: number
  refs?: string[]
  started_at: number
  /** 未结束时为 0。 */
  finished_at: number
  /** 成片时长（秒）；失败版本为 0。 */
  duration: number
  /** 这一版消耗的提交次数（目前每次提交算一版，留字段以容纳内部重试）。 */
  attempts: number
  status: 'generating' | 'completed' | 'failed'
  note?: string
}

export interface VideoResult {
  shot_index: number; status: 'pending' | 'generating' | 'completed' | 'failed'
  video_url?: string; error?: string; prompt?: string

  // ── 制片审核 ──
  review_status: ReviewStatus
  /** 只在 review_status === 'rework' 时有意义。 */
  rework_reason?: ReworkReason
  reviewed_at?: number

  // ── 多版本留存 ──
  /** 按生成先后追加；旧任务在读取时由 normalizeTask 补成 v1。 */
  versions: VideoVersion[]
  /** 人工认定为「可进成片」的那一版；未通过时为空。 */
  approved_version_id?: string

  // ── 成本 / 耗时台账 ──
  /** 累计提交次数（含失败）。 */
  attempts: number
  /** 最近一次尝试的开始 / 结束时间（毫秒时间戳）。 */
  started_at?: number
  finished_at?: number
  /** 累计耗时（毫秒，跨尝试累加）。 */
  elapsed_ms: number
  /** 估算计费秒数：成功版本按实际时长、失败版本按请求时长计（见 runShotVideo 注释）。 */
  billed_seconds: number
  /** 派生值：billed_seconds × task.cost_per_second，读取时重算。 */
  est_cost: number
}

export interface DramaTask {
  drama_id: string; prompt: string; status: DramaStatus; step: string; message: string
  story?: string; edited_story?: string; script?: string; edited_script?: string
  storyboard?: { shots: DramaShot[] }; shots?: DramaShot[]
  assets?: DramaAsset[]; video_results?: VideoResult[]
  text_model: string; image_model: string; video_model: string; shot_duration: number
  /** 视频单价（元/秒），只用于估算，0 表示不估算。 */
  cost_per_second?: number
  created_at: number; updated_at: number
}

// ─── 存储 ──────────────────────────────────────────────────────────────────

const dramaTasks = new Map<string, DramaTask>()
const runningDramas = new Set<string>()
// Cross-platform (Linux /tmp, Windows %TEMP%) via the ffmpeg module's dataRoot.
const DRAMA_DIR = join(dataRoot(), 'dramas')

function getDramaPath(id: string): string {
  const dir = dramaDir(id); return join(dir, 'task.json')
}
function saveToDisk(task: DramaTask): void {
  try { writeFileSync(getDramaPath(task.drama_id), JSON.stringify(task, null, 2), 'utf8') } catch {}
}
function loadFromDisk(id: string): DramaTask | null {
  try { const p = getDramaPath(id); return existsSync(p) ? normalizeTask(JSON.parse(readFileSync(p, 'utf8')) as DramaTask) : null } catch { return null }
}
function updateTask(task: DramaTask, patch: Partial<DramaTask>): void {
  Object.assign(task, patch, { updated_at: Date.now() })
  dramaTasks.set(task.drama_id, task); saveToDisk(task)
}

// ─── 旧数据归一化（读取处迁移，不写迁移脚本、不改磁盘）─────────────────────

/**
 * 把一条视频结果补齐到当前数据结构。幂等：可以每读一次跑一次。
 *
 * 迁移口径：
 *  - 老任务没有 versions → 现有 `shot-{n}.mp4` 认作 v1；
 *  - 老任务没有审核状态 → pending（绝不当成已通过，否则新的合成门禁会把
 *    没人看过的成片直接放出去）；
 *  - 老任务没有台账 → 计数 0，宁少算也不凭空编费用。
 */
function normalizeVideoResult(vr: VideoResult, task: DramaTask): void {
  if (!Array.isArray(vr.versions)) vr.versions = []

  if (vr.versions.length === 0 && vr.status === 'completed') {
    const at = typeof vr.started_at === 'number' ? vr.started_at : (task.updated_at || Date.now())
    vr.versions.push({
      id: 'v1',
      file: `shot-${vr.shot_index}.mp4`,
      prompt: vr.prompt || '',
      mode: 'text',
      model: task.video_model || '',
      started_at: at,
      finished_at: typeof vr.finished_at === 'number' ? vr.finished_at : at,
      duration: 0,
      attempts: 1,
      status: 'completed',
      note: `旧数据迁移：老任务只有 shot-${vr.shot_index}.mp4，按 v1 处理`,
    })
  }

  for (const v of vr.versions) {
    if (!v.id) v.id = v.file ? String(v.file).replace(/\.mp4$/i, '').replace(/^.*__/, '') : `v${vr.versions.indexOf(v) + 1}`
    if (typeof v.duration !== 'number' || !isFinite(v.duration)) v.duration = 0
    if (typeof v.attempts !== 'number' || v.attempts < 1) v.attempts = 1
    if (typeof v.started_at !== 'number') v.started_at = 0
    if (typeof v.finished_at !== 'number') v.finished_at = 0
    if (v.mode !== 'image') v.mode = 'text'
    if (!v.model) v.model = task.video_model || ''
    // generating 必须原样保留：状态接口每 3 秒被轮询一次，在这里改写会把
    // 正在生成的版本「提前判定完成」。中断遗留由 rehydrateDramas 处理。
    if (v.status !== 'completed' && v.status !== 'failed' && v.status !== 'generating') v.status = 'completed'
  }

  if (vr.review_status !== 'approved' && vr.review_status !== 'rework' && vr.review_status !== 'skipped') {
    vr.review_status = 'pending'
  }
  // 手改过 task.json 或历史遗留的非法原因，收敛到「其他」，避免下拉框出现空值
  if (vr.rework_reason !== undefined && !(REWORK_REASONS as readonly string[]).includes(String(vr.rework_reason))) {
    vr.rework_reason = '其他'
  }
  if (typeof vr.attempts !== 'number' || vr.attempts < 0) vr.attempts = vr.versions.length
  if (typeof vr.elapsed_ms !== 'number' || !isFinite(vr.elapsed_ms)) vr.elapsed_ms = 0
  if (typeof vr.billed_seconds !== 'number' || !isFinite(vr.billed_seconds)) vr.billed_seconds = 0
  if (vr.approved_version_id && !vr.versions.some(v => v.id === vr.approved_version_id)) {
    // 指向的版本已经不在了（例如手工删了文件/数据）：门禁上按未通过处理
    vr.approved_version_id = undefined
    if (vr.review_status === 'approved') vr.review_status = 'pending'
  }
}

/** 估算成本：唯一口径。单价变了以后，读取时会按新单价重算全部历史记录。 */
function recalcCost(task: DramaTask): void {
  const price = Number(task.cost_per_second) || 0
  for (const vr of task.video_results || []) {
    vr.est_cost = price > 0 ? Math.round(vr.billed_seconds * price * 100) / 100 : 0
  }
}

/** 读取路径上的统一入口：旧数据补齐 + 成本重算。 */
export function normalizeTask(task: DramaTask): DramaTask {
  const price = Number(task.cost_per_second)
  task.cost_per_second = isFinite(price) && price > 0 ? price : 0
  for (const vr of task.video_results || []) normalizeVideoResult(vr, task)
  recalcCost(task)
  return task
}

// ─── Prompt 模板 ──────────────────────────────────────────────────────────

const STORY_PROMPT = '你是一位才华横溢的短剧作家。根据用户描述创作一个300～500字的故事梗概。要求：完整起承转合，场景有画面感，包含核心冲突和高潮。直接输出故事正文，不要标题。'
const SCRIPT_PROMPT = '你是专业短剧编剧。将故事1:1精准还原为专业短剧剧本。格式：每场以「编号 日/夜、内/外、场景名」开头，画面用「▲」，旁白用「vo：」。直接输出剧本。'
function storyboardPrompt(dur: number) {
  return `你是资深分镜师。将剧本转为分镜脚本，每镜约${dur}秒。动作拆分起势→发力→收势，标注运镜和转场。输出JSON：{"shots":[{"shot_index":1,"scene_desc":"画面描述","characters":[],"action":"起势→发力→收势","camera":"景别","camera_movement":{"type":"运镜","intent":"意图"},"dialogue":"","prompt_en":"English prompt","transition":{"type":"转场","description":"说明"}}]}`
}
const ASSETS_PROMPT = '从剧本和分镜提取角色/场景/道具的视觉特征。输出JSON：{"characters":[{"name":"","desc":"中文描述","prompt_en":"English for three-view"}],"scenes":[{"name":"","desc":"","prompt_en":""}],"props":[{"name":"","desc":"","prompt_en":""}]}'

// ─── 文本模型调用 ──────────────────────────────────────────────────────────


async function callTextModel(sysPrompt: string, userPrompt: string, apiKey: string, model: string, maxTokens = 4096): Promise<string> {
  const baseUrl = VENDOR_URLS[getVendor(model)] || VENDOR_URLS.agnes
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 300_000)
  try {
    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST', signal: ac.signal,
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: sysPrompt }, { role: 'user', content: userPrompt }], max_tokens: maxTokens, temperature: 0.7 }),
    })
    if (!r.ok) throw new Error(`API ${r.status}: ${(await r.text()).slice(0, 300)}`)
    const res = await r.json() as any; return res.choices?.[0]?.message?.content || ''
  } finally { clearTimeout(t) }
}

// ─── JSON 解析 ────────────────────────────────────────────────────────────

function parseJson(text: string): any {
  let c = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  if (c.startsWith('```')) { const lines = c.split('\n'); let end = lines.length; for (let i = lines.length - 1; i > 0; i--) { if (lines[i].trim().startsWith('```')) { end = i; break } } c = lines.slice(1, end).join('\n').trim() }
  try { return JSON.parse(c) } catch {} const i = c.indexOf('{'); if (i > 0) { try { return JSON.parse(c.slice(i)) } catch {} } return null
}

// ─── 等待机制 ──────────────────────────────────────────────────────────────

function waitConfirm(task: DramaTask, expected: string): Promise<void> {
  return new Promise(resolve => { const check = () => { if (task.status !== expected || task.status === 'stopped' || task.status === 'failed') { resolve(); return }; setTimeout(check, 1000) }; check() })
}
function waitAllVideos(task: DramaTask): Promise<void> {
  return new Promise(resolve => { const check = () => { if (task.status === 'stopped' || task.status === 'failed') { resolve(); return }; const vr = task.video_results || []; if (vr.length > 0 && vr.every(r => r.status === 'completed' || r.status === 'failed')) { resolve(); return }; setTimeout(check, 3000) }; check() })
}

// ─── 流水线 ────────────────────────────────────────────────────────────────

async function runPipeline(task: DramaTask, apiKey: string, startStep?: string): Promise<void> {
  const model = task.text_model
  try {
    let scriptText = task.script || ''

    // ── 如果是导入模式（startStep='script' 且已有剧本），跳过故事+剧本 ──
    if (startStep === 'script' && scriptText) {
      updateTask(task, { status: 'step2', step: 'step2', message: '已导入剧本，正在生成分镜...' })
    } else {
      // Step 1: 故事梗概
      updateTask(task, { status: 'step1', step: 'step1', message: '正在创作故事梗概...' })
      const story = await callTextModel(STORY_PROMPT, `请根据以下描述创作一个300～500字的短剧故事：\n${task.prompt}`, apiKey, model, 4096)
      updateTask(task, { story, status: 'paused_story', message: '故事梗概已生成，请确认' })
      await waitConfirm(task, 'paused_story')
      if (task.status === 'stopped' || task.status === 'failed') return

      // Step 1b: 剧本
      updateTask(task, { status: 'step2', message: '正在生成剧本...' })
      scriptText = await callTextModel(SCRIPT_PROMPT, `请将以下故事改编为专业短剧剧本：\n${task.edited_story || task.story || ''}`, apiKey, model, 16384)
      updateTask(task, { script: scriptText, status: 'paused_script', message: '剧本已生成，请确认' })
      await waitConfirm(task, 'paused_script')
      if (task.status === 'stopped' || task.status === 'failed') return
      scriptText = task.edited_script || task.script || scriptText
    }

    // Step 2: 分镜
    updateTask(task, { status: 'step2', step: 'step2', message: '正在生成分镜...' })
    const sbText = await callTextModel(storyboardPrompt(task.shot_duration), `请将以下剧本改写为分镜脚本：\n${task.edited_script || scriptText}`, apiKey, model, 16384)
    const sb = parseJson(sbText); const shots: DramaShot[] = sb?.shots || []
    updateTask(task, { storyboard: { shots }, shots, status: 'step3', message: `分镜完成，共 ${shots.length} 个镜头` })

    // Step 3: 素材提取
    updateTask(task, { status: 'step3', message: '正在提取素材...' })
    const aText = await callTextModel(ASSETS_PROMPT, `请从以下内容提取角色/场景/道具：\n剧本：${task.script || ''}\n分镜：${JSON.stringify({ shots })}`, apiKey, model, 16384)
    const aData = parseJson(aText); const allAssets: DramaAsset[] = []
    for (const cat of ['characters', 'scenes', 'props'] as const) { for (const item of (aData?.[cat] || [])) { allAssets.push({ category: cat, name: item.name || '', desc: item.desc || '', prompt_en: item.prompt_en || '', status: 'pending' }) } }
    updateTask(task, { assets: allAssets, status: 'paused_assets', message: `提取到 ${allAssets.length} 个素材，请确认` })
    await waitConfirm(task, 'paused_assets')
    if (task.status === 'stopped' || task.status === 'failed') return

    // Step 4: 视频生成准备
    const vr: VideoResult[] = shots.map(s => emptyVideoResult(s.shot_index))
    updateTask(task, { video_results: vr, status: 'paused_video', message: '素材已就绪，请逐个启动视频生成' })
    await waitAllVideos(task)
    updateTask(task, { status: 'completed', message: '短剧制作完成' })
  } catch (e) {
    if (task.status === 'stopped') return
    updateTask(task, { status: 'failed', message: `流水线失败: ${e instanceof Error ? e.message : String(e)}` })
  } finally { runningDramas.delete(task.drama_id) }
}

// ─── 镜头视频生成（真实调用） ───────────────────────────────────────────────

/**
 * 正在生成的镜头（`dramaId:shotIndex`）。
 *
 * 【为什么需要】双击「生成」会起两个并发请求，各自真扣一次费；前端 disable 只
 * 防住手快，防不住两个标签页/断线重连，所以服务端必须自己挡一层。
 */
const generatingShots = new Set<string>()

/** 一条空的视频结果（字段齐全，省得各处漏填）。 */
function emptyVideoResult(shotIndex: number): VideoResult {
  return {
    shot_index: shotIndex,
    status: 'pending',
    review_status: 'pending',
    versions: [],
    attempts: 0,
    elapsed_ms: 0,
    billed_seconds: 0,
    est_cost: 0,
  }
}

/** 新版本的文件名：扁平 basename，媒体路由只认 basename。 */
function versionFileName(shotIndex: number, version: number): string {
  return `shot-${shotIndex}__v${version}.mp4`
}

/** 版本文件的绝对路径。 */
function versionFilePath(dramaId: string, shotIndex: number, version: number): string {
  return join(dramaDir(dramaId), versionFileName(shotIndex, version))
}

/** 老任务的固定文件名（只读，新生成不再写这里）。 */
function legacyShotFilePath(dramaId: string, shotIndex: number): string {
  return join(dramaDir(dramaId), `shot-${shotIndex}.mp4`)
}

/** 分配下一个版本号：从已有的 id / 文件名里取最大值 +1，删过版本也不会撞号。 */
function nextVersionNumber(vr: VideoResult): number {
  let max = 0
  for (const v of vr.versions) {
    const byFile = /__v(\d+)\.mp4$/i.exec(v.file || '')
    if (byFile) max = Math.max(max, Number(byFile[1]))
    const byId = /^v(\d+)$/.exec(v.id || '')
    if (byId) max = Math.max(max, Number(byId[1]))
  }
  return max + 1
}

/** 一个镜头当前「可用」的文件：优先通过版本，其次最后一个成功版本。 */
function shotFileForResult(dramaId: string, vr: VideoResult): { file: string; version?: VideoVersion } | null {
  const approved = vr.approved_version_id ? vr.versions.find(v => v.id === vr.approved_version_id) : undefined
  if (approved && approved.status === 'completed' && approved.file) {
    return { file: join(dramaDir(dramaId), basename(approved.file)), version: approved }
  }
  for (let i = vr.versions.length - 1; i >= 0; i--) {
    const v = vr.versions[i]
    if (v.status === 'completed' && v.file) return { file: join(dramaDir(dramaId), basename(v.file)), version: v }
  }
  return null
}

/** Build the video prompt for a shot (English prompt preferred). */
function shotPrompt(shot: DramaShot): string {
  const parts = [shot.prompt_en, shot.scene_desc, shot.action]
    .map(s => String(s ?? '').trim())
    .filter(Boolean)
  const camera = String(shot.camera ?? '').trim()
  const move = String(shot.camera_movement?.type ?? '').trim()
  let prompt = parts.join('. ')
  if (camera) prompt += `, ${camera} shot`
  if (move) prompt += `, camera ${move}`
  return prompt || 'cinematic scene'
}

/** Download a URL to a local file. Returns the byte size. */
async function downloadTo(url: string, dest: string, timeoutMs = 300_000): Promise<number> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, { signal: ac.signal })
    if (!r.ok) throw new Error(`下载失败 HTTP ${r.status}`)
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length === 0) throw new Error('下载内容为空')
    writeFileSync(dest, buf)
    return buf.length
  } finally { clearTimeout(timer) }
}

/**
 * 开始生成前把任务从终态拉回「进行中」。
 *
 * 前端只在非终态时轮询：任务原本 completed 时点「重做」，若状态不动，整个生成
 * 过程在界面上都看不到（按钮卡在禁用、版本条永远不刷新）。
 */
function markGenerationActive(task: DramaTask): void {
  if (task.status === 'completed' || task.status === 'failed') task.status = 'paused_video'
}

/**
 * 单镜跑完后收敛任务状态。
 *
 * 与 markGenerationActive 配对：状态必须离开终态才能被轮询看到，也就必须有人把它
 * 重新停下来，否则前端每 3 秒白问一次、永远不停。
 */
function settleTaskStatus(task: DramaTask): void {
  if (task.status === 'stopped' || task.status === 'merging') return
  const results = task.video_results || []
  if (results.some(r => r.status === 'generating')) return
  const unfinished = results.filter(r => r.status !== 'completed').length
  if (unfinished === 0) {
    updateTask(task, { status: 'completed', message: '全部镜头已完成，可审核后合成成片' })
  } else {
    updateTask(task, { status: 'paused_video', message: `还剩 ${unfinished} 个镜头没有可用视频` })
  }
}

/**
 * Generate one shot's video for real: submit → poll → download.
 *
 * Agnes video models are verified end-to-end (submit /v1/videos, poll
 * /v1/videos/{id}, download metadata.url). Other vendors have different
 * contracts, so we fail loudly rather than silently producing nothing.
 *
 * 每次调用都会新增一个版本文件 `shot-{n}__v{k}.mp4`，不再覆盖老文件；
 * 失败也留记录（抽卡次数和成本要算得出来）。
 */
async function runShotVideo(task: DramaTask, shotIndex: number, host: DramaHost): Promise<'completed' | 'failed' | 'skipped'> {
  const model = modelFor('video', task.video_model)
  const vr = (task.video_results || []).find(r => r.shot_index === shotIndex)
  if (!vr) return 'skipped'

  // 服务端防并发：同一镜同时只允许一个请求在跑（双击会真扣两份钱）
  const guardKey = `${task.drama_id}:${shotIndex}`
  if (generatingShots.has(guardKey)) return 'skipped'
  generatingShots.add(guardKey)

  const shot = (task.shots || task.storyboard?.shots || []).find(s => s.shot_index === shotIndex)
  const requestedSeconds = Math.max(1, Math.round(task.shot_duration || 5))
  const prompt = shot ? shotPrompt(shot) : (vr.prompt || 'cinematic scene')
  const started = Date.now()
  let submitted = false

  // 台账先写：哪怕进程半路挂掉，这次尝试也算进「抽卡次数」
  vr.attempts = (vr.attempts || 0) + 1
  vr.started_at = started
  vr.prompt = prompt
  vr.status = 'generating'
  vr.error = undefined

  const versionNo = nextVersionNumber(vr)
  const version: VideoVersion = {
    id: `v${versionNo}`,
    file: versionFileName(shotIndex, versionNo),
    prompt,
    mode: 'text',
    model,
    started_at: started,
    finished_at: 0,
    duration: 0,
    attempts: 1,
    status: 'generating',
  }
  vr.versions.push(version)
  updateTask(task, { video_results: task.video_results, message: `镜头 ${shotIndex} 开始生成（v${versionNo}）…` })

  /** 收尾：累计耗时、重算估算成本、落盘。 */
  const finish = (patch: Partial<VideoResult>) => {
    Object.assign(vr, patch)
    const now = Date.now()
    vr.finished_at = now
    vr.elapsed_ms = (vr.elapsed_ms || 0) + Math.max(0, now - started)
    recalcCost(task)
    updateTask(task, { video_results: task.video_results })
  }

  try {
    const lower = model.toLowerCase()
    if (!lower.startsWith('agnes-video')) {
      throw new Error(`当前仅支持 Agnes 视频模型（agnes-video-*）自动生成，收到「${model}」。请在短剧设置中改用 agnes-video-2.5-flash。`)
    }
    const seconds = String(requestedSeconds)

    const submittedRes = await host.call('agnes', '/v1/videos', {
      method: 'POST',
      body: { model, prompt, mode: 'text', seconds, size: '720P' },
      timeoutMs: 120_000,
    })
    submitted = true
    const videoId = String(submittedRes?.video_id || submittedRes?.id || submittedRes?.task_id || '')
    if (!videoId) throw new Error('视频接口未返回任务 ID')

    // Poll until terminal. Generous budget: a 5s clip takes minutes in practice.
    const deadline = Date.now() + 20 * 60_000
    let url = ''
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 8000))
      if (task.status === 'stopped') throw new Error('已手动停止')
      const st = await host.call('agnes', `/v1/videos/${encodeURIComponent(videoId)}`, {
        method: 'GET', timeoutMs: 60_000,
      })
      const status = String(st?.status ?? '')
      if (status === 'completed') {
        url = String(st?.metadata?.url || st?.url || '')
        if (!url) throw new Error('任务完成但未返回视频地址')
        break
      }
      if (status === 'failed') {
        throw new Error(String(st?.error?.message || st?.error || '视频生成失败'))
      }
    }
    if (!url) throw new Error('视频生成超时（20 分钟）')

    const dest = versionFilePath(task.drama_id, shotIndex, versionNo)
    await downloadTo(url, dest)
    const probe = await probeMedia(dest)
    version.status = 'completed'
    version.finished_at = Date.now()
    version.duration = probe.ok && probe.duration > 0 ? Number(probe.duration.toFixed(2)) : requestedSeconds
    // 计费秒数按实际成片时长估；拿不到时退回请求时长
    vr.billed_seconds = (vr.billed_seconds || 0) + version.duration

    // 新版本一出现，旧审核结论就不作数了 —— 必须有人重新看一遍这一镜
    vr.review_status = 'pending'
    vr.reviewed_at = undefined
    vr.rework_reason = undefined
    vr.approved_version_id = undefined

    finish({ status: 'completed', video_url: url, error: undefined })
    updateTask(task, {
      video_results: task.video_results,
      message: `镜头 ${shotIndex} 完成（v${versionNo}${probe.ok ? `，${probe.duration.toFixed(1)}s` : ''}）`,
    })
    return 'completed'
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    version.status = 'failed'
    version.finished_at = Date.now()
    version.note = reason
    // 提交过就按请求时长计入估算（失败请求多数仍计费，这里宁可按贵的算）
    if (submitted) vr.billed_seconds = (vr.billed_seconds || 0) + requestedSeconds

    // 好版本不能被坏版本冲掉：只要还有成功版本，这一镜就仍然可用
    const hasGoodVersion = vr.versions.some(v => v.status === 'completed')
    finish({
      status: hasGoodVersion ? 'completed' : 'failed',
      error: `v${versionNo} 失败：${reason}${hasGoodVersion ? '（已保留之前可用版本）' : ''}`,
    })
    updateTask(task, { video_results: task.video_results, message: `镜头 ${shotIndex} 的 v${versionNo} 失败` })
    return 'failed'
  } finally {
    generatingShots.delete(guardKey)
    // 单镜 / 批量都靠这里把状态收回来；批量结束时 runShotVideos 还会再写一次汇总
    settleTaskStatus(task)
  }
}

/** 批量生成范围：未生成 / 失败 / 需重做。已通过的镜头在所有范围里都跳过。 */
type VideoScope = 'missing' | 'failed' | 'rework' | 'all'

/**
 * 按范围挑出要跑的镜头号。
 *
 * 已经通过的镜头默认跳过：重跑一次就是一次新的费用，不该由「批量」按钮顺手花掉。
 */
function shotsForScope(task: DramaTask, scope: VideoScope): number[] {
  const out: number[] = []
  for (const vr of (task.video_results || [])) {
    if (vr.status === 'generating') continue            // 正在跑，绝不再提交
    if (vr.review_status === 'approved' && scope !== 'rework') continue
    if (scope === 'missing' && vr.status !== 'pending') continue
    if (scope === 'failed' && vr.status !== 'failed') continue
    if (scope === 'rework' && vr.review_status !== 'rework') continue
    out.push(vr.shot_index)
  }
  return out
}

/** Kick off the given shots sequentially (keeps API quota predictable). */
async function runShotVideos(task: DramaTask, shotIndexes: number[], host: DramaHost): Promise<{ ok: number; failed: number }> {
  let ok = 0, failed = 0
  for (const idx of shotIndexes) {
    if (task.status === 'stopped') return { ok, failed }
    const outcome = await runShotVideo(task, idx, host)
    if (outcome === 'completed') ok++
    else if (outcome === 'failed') failed++
  }
  const remaining = (task.video_results || []).filter(r => r.status !== 'completed')
  const summary = `${ok} 镜成功${failed > 0 ? `，${failed} 镜失败` : ''}`
  if (remaining.length === 0) {
    updateTask(task, { status: 'completed', message: `全部镜头已完成（${summary}），可审核后合成成片` })
  } else {
    updateTask(task, {
      status: 'paused_video',
      message: `本轮 ${summary}，还剩 ${remaining.length} 个镜头没有可用视频`,
    })
  }
  return { ok, failed }
}

/** 批量范围参数收敛：未知值一律当「未生成」，避免手拼请求体把付费按钮变成重跑全部。 */
function normalizeScope(value: unknown): VideoScope {
  const v = String(value || 'missing')
  return v === 'failed' || v === 'rework' || v === 'all' ? v : 'missing'
}

function scopeLabel(scope: VideoScope): string {
  return scope === 'failed' ? '重跑失败' : scope === 'rework' ? '重跑需重做' : scope === 'all' ? '全部未通过' : '生成未生成'
}

/**
 * 记录「设置里的单价」：只影响估算，不参与计费。
 *
 * 值变了就立刻落盘：单价是用户设置，不是一次请求的临时参数。只在内存里改的话，
 * 下一个请求重新从 task.json 读出来又变回 0，界面上的「估算 ¥」会来回跳。
 */
function applyCostSetting(task: DramaTask, value: unknown): void {
  const price = Number(value)
  const valid = value !== undefined && isFinite(price) && price >= 0
  if (valid && price !== task.cost_per_second) {
    task.cost_per_second = price
    recalcCost(task)
    task.updated_at = Date.now()
    dramaTasks.set(task.drama_id, task)
    saveToDisk(task)
  } else if (task.cost_per_second === undefined) {
    task.cost_per_second = 0
  }
}

/** 审核汇总：顶栏那一行「已通过 12/20 · 需重做 3 · 待审 5」的数据源。 */
export function reviewSummary(task: DramaTask): {
  total: number; approved: number; rework: number; pending: number; skipped: number
} {
  const videos = task.video_results || []
  const count = (s: ReviewStatus) => videos.filter(v => v.review_status === s).length
  return {
    total: videos.length,
    approved: count('approved'),
    rework: count('rework'),
    pending: count('pending'),
    skipped: count('skipped'),
  }
}

/** 台账汇总：抽卡次数 / 估算成本 / 累计耗时。 */
export function ledgerSummary(task: DramaTask): {
  attempts: number; billed_seconds: number; est_cost: number; elapsed_ms: number; priced: boolean
} {
  const videos = task.video_results || []
  const sum = (pick: (v: VideoResult) => number) => videos.reduce((acc, v) => acc + (Number(pick(v)) || 0), 0)
  return {
    attempts: sum(v => v.attempts || v.versions.length),
    billed_seconds: Number(sum(v => v.billed_seconds).toFixed(2)),
    est_cost: Number(sum(v => v.est_cost).toFixed(2)),
    elapsed_ms: sum(v => v.elapsed_ms),
    // 单价为 0 时不做估算，界面上要明确写「未设单价」
    priced: (Number(task.cost_per_second) || 0) > 0,
  }
}

// ─── 合成门禁 / 合成前检查 ──────────────────────────────────────────────────

/**
 * 一次成片预检的结果。
 *
 * 【为什么单独成结构】除了给前端展示，`mergeDrama` 也吃同一份报告 —— 检查和
 * 真正拼接若各算各的，就会出现「报告说 12 镜、成片里 9 镜」这种对不上的情况。
 */
export interface PreflightShot {
  shot_index: number
  review_status: ReviewStatus
  rework_reason?: ReworkReason
  file?: string
  duration: number
  /** 给人看的一句话说明（前端直接展示）。 */
  note: string
}

export interface DramaPreflightReport {
  drama_id: string
  generated_at: number
  include_unreviewed: boolean
  total_shots: number
  /** 目标时长 = 镜头数 × 每镜秒数。 */
  target_duration: number
  /** 实际会进成片的镜号（分镜顺序）。 */
  included_shots: number[]
  approved: PreflightShot[]
  /** 有视频但未通过：待审 / 需重做 / 已跳过。 */
  unapproved: PreflightShot[]
  /** 没有可用视频文件的镜号。 */
  missing: Array<{ shot_index: number; note: string }>
  all_have_video: boolean
  /** 实际会进成片的镜头总时长（秒）。 */
  total_duration: number
  /** 会烧进成片的字幕条数（= 有台词且进成片的镜头数）。 */
  subtitle_count: number
  /** 当前门禁下是否可以合成。 */
  ok: boolean
  /** 可读清单：前端不必自己拼句子。 */
  messages: string[]
}

/**
 * 视频时长缓存（按文件大小 + mtime 作 key）。
 *
 * 预检在每次审核动作后都会重跑，而老任务没有 version.duration，只能 ffprobe；
 * 20 个镜头 × 每点一次都探一遍会明显卡手，所以缓存一层。
 */
const durationCache = new Map<string, number>()

async function probeDurationSeconds(file: string): Promise<number> {
  try {
    const st = statSync(file)
    const key = `${file}|${st.size}|${Math.round(st.mtimeMs)}`
    const hit = durationCache.get(key)
    if (hit !== undefined) return hit
    const probe = await probeMedia(file)
    const dur = probe.ok && probe.duration > 0 ? Number(probe.duration.toFixed(2)) : 0
    if (durationCache.size > 500) durationCache.clear()
    durationCache.set(key, dur)
    return dur
  } catch { return 0 }
}

function describeReview(vr: VideoResult): string {
  if (vr.review_status === 'approved') return '已通过'
  if (vr.review_status === 'rework') return `需重做${vr.rework_reason ? `（${vr.rework_reason}）` : ''}`
  if (vr.review_status === 'skipped') return '已跳过'
  return '待审'
}

/** 分镜顺序下的镜头号列表。 */
function shotOrder(task: DramaTask): number[] {
  const shots = task.shots || task.storyboard?.shots || []
  if (shots.length > 0) return shots.map(s => s.shot_index)
  return (task.video_results || []).map(r => r.shot_index)
}

async function buildPreflight(task: DramaTask, opts: { include_unreviewed?: boolean } = {}): Promise<DramaPreflightReport> {
  const includeUnreviewed = opts.include_unreviewed === true
  const shots = task.shots || task.storyboard?.shots || []
  const order = shotOrder(task)

  const approved: PreflightShot[] = []
  const unapproved: PreflightShot[] = []
  const missing: Array<{ shot_index: number; note: string }> = []
  const included: number[] = []
  let totalDuration = 0
  let subtitleCount = 0

  for (const idx of order) {
    const vr = (task.video_results || []).find(v => v.shot_index === idx)
    const shot = shots.find(s => s.shot_index === idx)
    const resolved = vr ? shotFileForResult(task.drama_id, vr) : null
    const hasFile = resolved !== null && existsSync(resolved.file) && statSync(resolved.file).size > 0

    if (!vr) {
      missing.push({ shot_index: idx, note: '还没有视频结果' })
      continue
    }
    if (!hasFile) {
      missing.push({
        shot_index: idx,
        note: vr.status === 'generating' ? '正在生成中' : (vr.review_status === 'approved' ? '已通过，但视频文件缺失' : '没有可用视频文件'),
      })
      continue
    }

    const duration = resolved && resolved.version && resolved.version.duration > 0
      ? resolved.version.duration
      : await probeDurationSeconds(resolved!.file)
    const item: PreflightShot = {
      shot_index: idx,
      review_status: vr.review_status,
      rework_reason: vr.rework_reason,
      file: basename(resolved!.file),
      duration,
      note: describeReview(vr),
    }

    if (vr.review_status === 'approved') {
      approved.push(item)
      included.push(idx)
    } else {
      unapproved.push(item)
      // 门禁默认关：未通过的镜头不进成片；用户显式打开开关才带上
      if (includeUnreviewed) included.push(idx)
    }
    if (included.includes(idx)) {
      totalDuration += duration
      if (String(shot?.dialogue ?? '').trim()) subtitleCount++
    }
  }

  const messages: string[] = []
  if (approved.length > 0) {
    messages.push(`已通过 ${approved.length} 镜：${approved.map(a => `镜头 ${a.shot_index}`).join('、')}`)
  }
  if (unapproved.length > 0) {
    messages.push(`未通过 ${unapproved.length} 镜：${unapproved.map(u => `镜头 ${u.shot_index}（${u.note}）`).join('、')}`)
  }
  if (missing.length > 0) {
    messages.push(`缺少视频 ${missing.length} 镜：${missing.map(m => `镜头 ${m.shot_index}（${m.note}）`).join('、')}`)
  }
  if (includeUnreviewed && unapproved.length > 0) {
    messages.push('⚠️ 已开启「包含未审镜头」：成片里会带上未通过/需重做的镜头，风险自负。')
  }

  // 未通过镜头是硬门禁：静默跳过才是真正危险的事，所以默认直接拦住并给出清单
  const blockedByReview = unapproved.length > 0 && !includeUnreviewed
  const ok = included.length > 0 && !blockedByReview
  if (!ok && included.length === 0 && unapproved.length === 0 && missing.length > 0) {
    messages.push('没有任何可用视频，无法合成。')
  }

  return {
    drama_id: task.drama_id,
    generated_at: Date.now(),
    include_unreviewed: includeUnreviewed,
    total_shots: order.length,
    target_duration: order.length * Math.max(1, Math.round(task.shot_duration || 5)),
    included_shots: included,
    approved,
    unapproved,
    missing,
    all_have_video: missing.length === 0,
    total_duration: Number(totalDuration.toFixed(2)),
    subtitle_count: subtitleCount,
    ok,
    messages,
  }
}

interface MergeItem { shotIndex: number; file: string; shot?: DramaShot }

/** 把预检里「会进成片」的镜号解析成真实文件（顺序即分镜顺序）。 */
function mergeItemsFromReport(task: DramaTask, report: DramaPreflightReport): MergeItem[] {
  const shots = task.shots || task.storyboard?.shots || []
  const out: MergeItem[] = []
  for (const idx of report.included_shots) {
    const vr = (task.video_results || []).find(v => v.shot_index === idx)
    if (!vr) continue
    const resolved = shotFileForResult(task.drama_id, vr)
    if (!resolved) continue
    if (!existsSync(resolved.file) || statSync(resolved.file).size === 0) continue
    out.push({ shotIndex: idx, file: resolved.file, shot: shots.find(s => s.shot_index === idx) })
  }
  return out
}

/**
 * Merge the shots that passed review into a final cut.
 *
 * 默认只拼接 approved 的镜头；未通过镜头会以可读清单返回，而不是被悄悄跳过。
 * Subtitles are opt-in and come from each shot's dialogue.
 */
async function mergeDrama(task: DramaTask, opts: {
  subtitles?: boolean; reencode?: boolean; include_unreviewed?: boolean
}): Promise<{
  ok: boolean; file?: string; duration?: number; mode?: string; shots?: number; error?: string
  report: DramaPreflightReport
}> {
  const report = await buildPreflight(task, { include_unreviewed: opts.include_unreviewed })

  if (!report.ok) {
    const error = report.messages.length > 0
      ? `按审核门禁暂不能合成：${report.messages.join('；')}。请先逐个审核，或显式打开「包含未审镜头」。`
      : '没有可合成的镜头，请先生成并通过至少一个镜头。'
    return { ok: false, error, report }
  }

  const items = mergeItemsFromReport(task, report)
  if (items.length === 0) {
    return { ok: false, error: '没有可合成的镜头文件（预检通过但文件解析失败）。', report }
  }

  const ff = await ffmpegStatus()
  if (!ff.available) return { ok: false, error: ff.hint, report }

  const dir = dramaDir(task.drama_id)
  const outFile = join(dir, 'final.mp4')

  updateTask(task, {
    status: 'merging',
    message: `正在合成 ${items.length} 个已通过镜头${report.missing.length > 0 ? `（另有 ${report.missing.length} 镜缺少视频，未包含）` : ''}...`,
  })

  const res = await concatVideos(items.map(i => i.file), outFile, { reencode: opts.reencode })
  if (!res.ok) {
    updateTask(task, { status: 'paused_video', message: '合成失败' })
    return { ok: false, error: res.error, report }
  }

  if (opts.subtitles) {
    if (!ff.font) {
      updateTask(task, { status: 'paused_video', message: '缺中文字体，未烧字幕' })
      return { ok: false, error: `缺少中文字体，无法烧录字幕。${ff.hint}`, report }
    }
    const cues: Array<{ start: number; end: number; text: string }> = []
    let cursor = 0
    for (const it of items) {
      const dur = await probeDurationSeconds(it.file)
      const text = String(it.shot?.dialogue ?? '').trim()
      if (text) cues.push({ start: cursor + 0.2, end: Math.max(cursor + 1.2, cursor + dur - 0.2), text })
      cursor += dur
    }
    if (cues.length > 0) {
      // Keep an SRT next to the output for download/inspection; the burn itself
      // goes through ASS so font size and margins are true pixels.
      const srtPath = join(dir, 'final.srt')
      writeFileSync(srtPath, buildSrt(cues), 'utf8')
      const subOut = join(dir, 'final-subbed.mp4')
      const burned = await burnSubtitles(outFile, cues, subOut)
      if (!burned.ok) {
        updateTask(task, { status: 'paused_video', message: '字幕烧录失败' })
        return { ok: false, error: `字幕烧录失败：${burned.error}`, report }
      }
      const probe = await probeMedia(subOut)
      updateTask(task, { status: 'completed', message: `成片已生成（含字幕，${items.length} 镜）` })
      return { ok: true, file: subOut, duration: probe.duration, mode: res.mode, shots: items.length, report }
    }
  }

  const probe = await probeMedia(outFile)
  updateTask(task, { status: 'completed', message: `成片已生成（${items.length} 镜）` })
  return { ok: true, file: outFile, duration: probe.duration, mode: res.mode, shots: items.length, report }
}

/** Restrict a media request to files inside a drama's own directory. */
export function resolveDramaMedia(dramaId: string, filename: string): string | null {
  if (!dramaId || !filename) return null
  const dir = resolve(dramaDir(dramaId))
  const candidate = resolve(dir, basename(filename))
  if (!candidate.startsWith(dir + '/') && !candidate.startsWith(dir + '\\')) return null
  return existsSync(candidate) && statSync(candidate).isFile() ? candidate : null
}

// ─── 路由处理 ──────────────────────────────────────────────────────────────

export async function handleDramaRoute(method: string, urlPath: string, body: any, host: DramaHost): Promise<{ status: number; data: any } | null> {
  const dp = urlPath.replace(/^\/agnes-studio\/api\/?/, '').replace(/^drama\/?/, '')
  const resolveApiKey = (v: string) => host.resolveKey(v)

  if (method === 'POST' && dp === 'start') {
    const id = randomUUID().slice(0, 12)
    const task: DramaTask = { drama_id: id, prompt: body.prompt || '', status: 'started', step: '', message: '正在启动...', text_model: modelFor('text', body.text_model), image_model: modelFor('image', body.image_model), video_model: modelFor('video', body.video_model), shot_duration: body.shot_duration || 5, created_at: Date.now(), updated_at: Date.now() }
    dramaTasks.set(id, task); saveToDisk(task)
    resolveApiKey(getVendor(task.text_model)).then(k => { runningDramas.add(id); runPipeline(task, k) }).catch(e => updateTask(task, { status: 'failed', message: `API Key 获取失败: ${e}` }))
    return { status: 200, data: { drama_id: id, status: 'started' } }
  }

  // POST /drama/import — 导入已有剧本，跳过故事+剧本步骤，直接从分镜开始
  if (method === 'POST' && dp === 'import') {
    const id = randomUUID().slice(0, 12)
    const scriptContent = body.script || ''
    if (!scriptContent.trim()) return { status: 400, data: { error: '剧本内容为空' } }
    const task: DramaTask = {
      drama_id: id, prompt: body.prompt || scriptContent.slice(0, 100), status: 'started', step: '',
      message: '正在从导入的剧本生成分镜...',
      script: scriptContent, // 直接设置剧本，流水线会跳过故事+剧本步骤
      text_model: modelFor('text', body.text_model), image_model: modelFor('image', body.image_model),
      video_model: modelFor('video', body.video_model), shot_duration: body.shot_duration || 5,
      created_at: Date.now(), updated_at: Date.now(),
    }
    dramaTasks.set(id, task); saveToDisk(task)
    resolveApiKey(getVendor(task.text_model)).then(k => { runningDramas.add(id); runPipeline(task, k, 'script') }).catch(e => updateTask(task, { status: 'failed', message: `API Key 获取失败: ${e}` }))
    return { status: 200, data: { drama_id: id, status: 'started' } }
  }
  if (method === 'GET' && dp === 'list') return { status: 200, data: { tasks: Array.from(dramaTasks.values()).slice(0, 20) } }

  // The panel polls `/drama/status/:id`. Keep that shape working (it never
  // matched a route before, so polling silently returned 404).
  const statusMatch = /^status\/(.+)$/.exec(dp)
  if (method === 'GET' && statusMatch) {
    const statusId = statusMatch[1]
    const statusTask = dramaTasks.get(statusId) || loadFromDisk(statusId)
    if (!statusTask) return { status: 404, data: { error: '任务不存在' } }
    normalizeTask(statusTask)
    return {
      status: 200,
      data: {
        ...statusTask,
        completed: (statusTask.video_results || []).filter(r => r.status === 'completed').length,
        review: reviewSummary(statusTask),
        ledger: ledgerSummary(statusTask),
        final: existsSync(join(dramaDir(statusTask.drama_id), 'final.mp4')),
      },
    }
  }

  const parts = dp.split('/'); const id = parts[0]
  if (!id) return null
  let task = dramaTasks.get(id) || loadFromDisk(id)
  if (!task) return { status: 404, data: { error: '任务不存在' } }
  // 内存里的对象也可能是旧版本写进去的（进程先跑起来、后来才升级代码）
  task = normalizeTask(task)

  if (method === 'GET' && parts.length === 1) return { status: 200, data: task }
  if (method === 'POST' && parts[1] === 'stop') { updateTask(task, { status: 'stopped', message: '已停止' }); runningDramas.delete(id); return { status: 200, data: { ok: true } } }
  if (method === 'POST' && parts[1] === 'resume') { if (!runningDramas.has(id) && task.status !== 'failed' && task.status !== 'completed') { runningDramas.add(id); resolveApiKey(getVendor(task.text_model)).then(k => runPipeline(task, k)) } return { status: 200, data: { ok: true } } }
  if (method === 'POST' && parts[1] === 'confirm') {
    const { field, content, action, shot_index } = body
    // 注意：waitConfirm 等的是「状态变了」，所以确认时**必须**改状态。
    // 之前 story/script 只更新文本不改状态，流水线会永远停在 paused_story/paused_script
    // —— 界面上点了确认也毫无反应。
    if (field === 'story') {
      updateTask(task, {
        ...(content ? { edited_story: content, story: content } : {}),
        status: 'step2',
        message: '故事已确认，正在生成剧本...',
      })
    } else if (field === 'script') {
      updateTask(task, {
        ...(content ? { edited_script: content, script: content } : {}),
        status: 'step3',
        message: '剧本已确认，正在生成分镜...',
      })
    }
    else if (field === 'assets' && action === 'approve') {
      // User approved assets → advance pipeline past paused_assets
      // The pipeline's waitConfirm detects status change from 'paused_assets'
      if (task.status === 'paused_assets') updateTask(task, { status: 'step4', message: '素材已确认，准备生成视频...' })
    }
    else if (field === 'video') {
      if (shot_index !== undefined) {
        // Start generating a single shot's video for REAL (background).
        const vr = (task.video_results || []).find(r => r.shot_index === shot_index)
        if (!vr) return { status: 404, data: { error: `镜头 ${shot_index} 不存在` } }
        // 双击/多标签页防重：真的并发两次会各扣一次费
        if (vr.status === 'generating' || generatingShots.has(`${task.drama_id}:${shot_index}`)) {
          return { status: 409, data: { error: `镜头 ${shot_index} 正在生成中，请等它结束` } }
        }
        if (task.status === 'stopped') {
          return { status: 409, data: { error: '任务已停止，请先点「恢复」再生成' } }
        }
        applyCostSetting(task, body.cost_per_second)
        markGenerationActive(task)
        updateTask(task, { video_results: task.video_results, status: task.status, message: `镜头 ${shot_index} 生成中...` })
        void runShotVideo(task, shot_index, host)
      } else if (action === 'complete') {
        const pending = (task.video_results || []).filter(r => r.status !== 'completed')
        if (pending.length > 0) {
          return { status: 400, data: { error: `还有 ${pending.length} 个镜头未完成，请先生成或等其完成` } }
        }
        const unapproved = (task.video_results || []).filter(r => r.review_status !== 'approved').length
        updateTask(task, {
          status: 'completed',
          message: unapproved > 0 ? `短剧制作完成，但还有 ${unapproved} 个镜头没通过审核，缺省不会进成片` : '短剧制作完成',
        })
      }
    }
    return { status: 200, data: { ok: true } }
  }

  // POST /drama/:id/review — 逐镜审核：approve / rework / skip / reset
  if (method === 'POST' && parts[1] === 'review') {
    const shotIndex = Number(body?.shot_index)
    const vr = (task.video_results || []).find(r => r.shot_index === shotIndex)
    if (!vr) return { status: 404, data: { error: `镜头 ${body?.shot_index} 不存在` } }

    const action = String(body?.action || '')
    const now = Date.now()
    if (action === 'approve') {
      // 指定版本优先；没指定就用「当前通过版本」或最后一个成功版本
      const wanted = body?.version_id ? vr.versions.find(v => v.id === String(body.version_id)) : undefined
      if (body?.version_id && !wanted) return { status: 404, data: { error: `版本 ${body.version_id} 不存在` } }
      const fallback = vr.approved_version_id
        ? vr.versions.find(v => v.id === vr.approved_version_id)
        : [...vr.versions].reverse().find(v => v.status === 'completed')
      const target = wanted || fallback
      if (!target || target.status !== 'completed') {
        return { status: 400, data: { error: '这一镜还没有可用的视频版本，无法通过。请先生成视频。' } }
      }
      vr.review_status = 'approved'
      vr.approved_version_id = target.id
      vr.reviewed_at = now
      vr.rework_reason = undefined
    } else if (action === 'rework') {
      const raw = String(body?.reason ?? '')
      const why = (REWORK_REASONS as readonly string[]).includes(raw) ? raw as ReworkReason : '其他'
      vr.review_status = 'rework'
      vr.rework_reason = why
      vr.reviewed_at = now
      vr.approved_version_id = undefined
    } else if (action === 'skip') {
      vr.review_status = 'skipped'
      vr.reviewed_at = now
      vr.rework_reason = undefined
      vr.approved_version_id = undefined
    } else if (action === 'reset') {
      vr.review_status = 'pending'
      vr.reviewed_at = undefined
      vr.rework_reason = undefined
      vr.approved_version_id = undefined
    } else {
      return { status: 400, data: { error: `未知审核动作「${action}」` } }
    }

    updateTask(task, {
      video_results: task.video_results,
      message: `镜头 ${shotIndex}：${describeReview(vr)}`,
    })
    // 顺手把最新门禁报告带回去：审核一次就能刷新成片区，少一次往返
    applyCostSetting(task, body?.cost_per_second)
    const report = await buildPreflight(task)
    return { status: 200, data: { ok: true, review_status: vr.review_status, report } }
  }

  // GET/POST /drama/:id/preflight — 合成前检查（不合成）
  if (parts[1] === 'preflight' && (method === 'GET' || method === 'POST')) {
    // 单价随预检一起带上：估算口径跟设置走，不用等下一次生成
    applyCostSetting(task, body?.cost_per_second)
    const report = await buildPreflight(task, { include_unreviewed: body?.include_unreviewed === true })
    return { status: 200, data: report }
  }

  // POST /drama/:id/videos — generate shots by scope (background)
  if (method === 'POST' && parts[1] === 'videos') {
    if ((task.video_results || []).length === 0) {
      return { status: 400, data: { error: '还没有分镜，无法生成视频' } }
    }
    if (task.status === 'stopped') {
      return { status: 409, data: { error: '任务已停止，请先点「恢复」再批量生成' } }
    }
    const scope = normalizeScope(body?.scope)
    applyCostSetting(task, body?.cost_per_second)
    const targets = shotsForScope(task, scope)
    if (targets.length === 0) {
      const why = scope === 'rework' ? '没有需要重做的镜头'
        : scope === 'failed' ? '没有失败的镜头'
          : scope === 'all' ? '没有需要生成的镜头' : '所有镜头都已生成过'
      updateTask(task, { video_results: task.video_results, message: why + '（已通过的镜头会自动跳过）' })
      return { status: 200, data: { ok: true, queued: 0, scope, shots: [], message: why } }
    }
    markGenerationActive(task)
    updateTask(task, {
      video_results: task.video_results,
      status: task.status,
      message: `正在依次生成 ${targets.length} 个镜头（${scopeLabel(scope)}）...`,
    })
    void runShotVideos(task, targets, host)
    return { status: 200, data: { ok: true, queued: targets.length, scope, shots: targets } }
  }

  // POST /drama/:id/merge — 合成成片（默认只拼 approved）
  if (method === 'POST' && parts[1] === 'merge') {
    const result = await mergeDrama(task, {
      subtitles: body?.subtitles === true,
      reencode: body?.reencode === true,
      include_unreviewed: body?.include_unreviewed === true,
    })
    if (!result.ok) return { status: 400, data: { error: result.error, report: result.report } }
    const file = basename(result.file || '')
    return {
      status: 200,
      data: {
        ok: true,
        shots: result.shots,
        duration: result.duration,
        mode: result.mode,
        file,
        url: `/agnes-studio/api/media/${task.drama_id}/${file}`,
        report: result.report,
      },
    }
  }

  // GET /drama/:id/status — lightweight polling payload
  if (method === 'GET' && parts[1] === 'status') {
    const videos = task.video_results || []
    return {
      status: 200,
      data: {
        drama_id: task.drama_id,
        status: task.status,
        message: task.message,
        shots: (task.shots || task.storyboard?.shots || []).length,
        videos: videos.map(r => ({
          shot_index: r.shot_index, status: r.status, error: r.error ?? null,
          review_status: r.review_status, approved_version_id: r.approved_version_id ?? null,
        })),
        completed: videos.filter(r => r.status === 'completed').length,
        review: reviewSummary(task),
        ledger: ledgerSummary(task),
        cost_per_second: task.cost_per_second ?? 0,
        final: existsSync(join(dramaDir(task.drama_id), 'final.mp4')),
      },
    }
  }

  if (method === 'POST' && parts[1] === 'regenerate') { const { step } = body; if (step === 'story') updateTask(task, { story: undefined, edited_story: undefined, status: 'step1' }); else if (step === 'script') updateTask(task, { script: undefined, edited_script: undefined }); return { status: 200, data: { ok: true } } }
  return null
}

// ─── 启动恢复 ──────────────────────────────────────────────────────────────

export function rehydrateDramas(): void {
  try { if (!existsSync(DRAMA_DIR)) return; const dirs = readdirSync(DRAMA_DIR); let count = 0
    for (const d of dirs) {
      const t = loadFromDisk(d); if (!t) continue; dramaTasks.set(d, t)
      // 重启后不可能还有请求在跑：把「生成中」的镜头和版本判为中断失败，
      // 否则它永远卡在 generating，批量按钮再也不会碰它（也永远合不了成片）。
      let interrupted = false
      for (const vr of t.video_results || []) {
        if (vr.status === 'generating') {
          vr.status = vr.versions.some(v => v.status === 'completed') ? 'completed' : 'failed'
          vr.error = '进程重启导致中断'
          interrupted = true
        }
        for (const v of vr.versions) {
          if (v.status === 'generating') { v.status = 'failed'; v.note = v.note || '进程重启导致中断'; interrupted = true }
        }
      }
      if (interrupted) saveToDisk(t)
      if (['started', 'step1', 'step2', 'step3', 'step4'].includes(t.status)) { updateTask(t, { status: 'failed', message: '进程重启导致中断' }); count++ }
    }
    if (count) console.log(`[短剧] 已恢复 ${count} 个历史任务`)
  } catch (e) { console.error('[短剧] 恢复失败:', e) }
}
