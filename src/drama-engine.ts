/**
 * 短剧流水线引擎 — Host 端核心逻辑
 * 管理短剧任务的创建、状态、持久化和异步执行。
 */

import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, statSync, createReadStream, rmSync, renameSync } from 'node:fs'
import { join, resolve, basename, extname } from 'node:path'
import { modelFor } from './model-defaults.js'
import {
  concatVideos, buildSrt, buildAss, wrapForAss, burnSubtitles, probeMedia, ffmpegStatus, ffmpeg,
  dramaDir, dataRoot,
  // 1.1.9 T3 字幕交付包 / T4 画面修复链
  srtToVtt, applyPictureFixes, hasPictureFix, type PictureFixReport, type PictureFixOptions,
  // 1.2.0 T3 封面标题叠字（AI 生图写不好中文，标题一律事后 drawtext）
  drawTextOnImage, findCjkFont,
} from './ffmpeg.js'
import { containedPath } from './http-guard.js'
// 1.2.0 T2 出厂预检 2.0 / 一键归一化（只依赖 ffmpeg 能力层，单独成模块）
import { normalizeCut, normalizeSpecProfile, runSpecCheck, type SpecProfile } from './spec-engine.js'
// 1.2.0 T3 封面链路复用：解析出的标题/摘要 → 生图提示词（cover-engine 零改动）
import { COVER_STYLES, buildCoverPrompt, type NovelMeta } from './cover-engine.js'
import { VENDOR_BASE_URLS as VENDOR_URLS, getVendorFromModel as getVendor } from './vendors.js'
import { listDshWorkspaces, evaluateStoryRoot, safeJoin } from './ohstory-fs.js'
// 1.4.0 声音与表演（C1/C2/C4/C5/C6/C7/C8/C9/C10）
import { renderMixTrack, type MixVoicePart, type MixSfxPart } from './audio-mix.js'
import { ensureSfxFile, getSfxDefinition, isAudioFx, isSfxType, SFX_TYPES, AUDIO_FX_TYPES } from './sfx-engine.js'
import { synthesizeTts, parseAudioDataUrl, type TtsWord } from './tts-engine.js'
import { resolveMusicRel } from './music-engine.js'
import { stampProjectRef } from './project-engine.js'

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

export interface DramaVoiceProfile {
  provider?: string
  voice_id?: string
  voiceId?: string
  speed?: number
  pitch?: number
  emotion?: string
  style_prompt?: string
  stylePrompt?: string
  language?: string
}

export interface DramaSfxItem {
  type: string
  /** start / end 或相对镜头起点的秒数。 */
  at: 'start' | 'end' | number
  gain?: number
}

export interface DramaSubtitleWord {
  text: string
  startMs: number
  endMs: number
}

export type SubtitleStyle = 'default' | 'vertical' | 'cinema' | 'bilingual' | 'karaoke'

/** D6 审阅批注（挂在具体视频版本上，旧版本保留自己的评论）。 */
export interface DramaComment {
  id: string
  timecodeStart?: string | number
  timecodeEnd?: string | number
  text: string
  category?: string
  severity?: string
  resolved: boolean
  author?: string
  createdAt: number
  updatedAt?: number
}

export interface DramaShot {
  shot_index: number; scene_desc: string; characters: string[]; action: string
  camera: string; camera_movement: { type: string; intent: string }
  dialogue?: string; prompt_en: string; transition: { type: string; description: string }

  // ── 绑定项目后由《分镜.md》解析；未绑定时这些字段全空，走插件自己拼的提示词 ──
  /** 镜头 ID（`SHOT-EP001-001`）。与《视频提示词.md》的 `MOTION-...` 同尾号。 */
  shot_id?: string
  /** 「来源」：本镜声称承载的剧本场景 ID（`EP001-SC001`）。 */
  source_scene?: string
  /** 「时长」解析出的秒数；解析不到时为 undefined，请求侧回落 task.shot_duration。 */
  duration_sec?: number
  start_state?: string
  end_state?: string
  /** `### 冻结关键帧提示词` 的正文（只投影起点，终点在 end_state）。 */
  keyframe_prompt?: string
  /** 「视觉依据」按 `；` 拆开的条目原文。 */
  visual_refs?: string[]
  /**
   * 分镜块里**不认识**的字段原样留档（值为该 bullet 的完整正文）。
   *
   * 【为什么不丢】创作文档是真相：今天没解析的「目的」「声音」明天可能就被创作者
   * 补上，解析器一旦丢弃，绑定后的任务就永远看不到那一行，等于插件替作者删了稿。
   */
  raw?: Record<string, string>

  // ── 首尾帧接力 ──
  /** 首帧图片文件名（basename，落在该 drama 目录）。 */
  first_frame?: string
  /** 尾帧图片文件名（basename）。 */
  last_frame?: string

  // ── 统一声纹配音 ──
  /** 本镜说话人（角色名），用于查角色 → 音色映射。 */
  dialogue_speaker?: string
  /** 实际使用的 MiMo 音色 id。 */
  voice_id?: string
  /** 本镜配音文件名（basename）。 */
  audio_file?: string
  /** 本镜 TTS provider（留痕；缺省按 mimo）。 */
  voice_provider?: string
  /** 本镜声线覆盖（优先于 task.voice_profiles / voice_map）。 */
  voice_profile?: DramaVoiceProfile
  /** TTS 返回的逐词时间戳（相对本镜配音起点，毫秒）。 */
  subtitle_words?: DramaSubtitleWord[]
  /** 逐镜音效层（C6）。 */
  sfx?: DramaSfxItem[]
  /** 对白听感滤镜（C6）：telephone / auditorium / echo / robot。 */
  audio_fx?: 'telephone' | 'auditorium' | 'echo' | 'robot'
  /** 对白节奏（C4）：本镜覆盖任务设置。 */
  pause_ms?: number
  reaction_tail?: number
  speech_rate?: number
  language?: string

  /** 种子覆盖；未设置时用 task.global_seed，再没有就不传。 */
  seed?: number
  /**
   * 《视觉设定.md》里对本镜生效的连续性锁面（逐字，含 `全集` 范围的锁）。
   * 绑定时一次性算好写进镜头，之后每次提交都原样带走。
   */
  lock_faces?: string[]
  /** 与 `lock_faces` 一一对应的锁 ID，界面报「锁未命中：LOCK-xxx」时要用。 */
  lock_ids?: string[]
}

export interface DramaAsset {
  category: 'characters' | 'scenes' | 'props'; name: string; desc: string
  prompt_en?: string; img_prompt?: string; image_url?: string; local_file?: string
  status: 'pending' | 'generating' | 'done' | 'error'
  /** 生成失败的原因（界面上要显示，不能只有一个「失败」徽标）。 */
  error?: string
  /**
   * 创作者点过「通过」：只有通过的资产图才会作为参考图送进视频生成。
   * `status==='done'` 只说明图生成出来了，不等于有人看过并认可它。
   */
  approved?: boolean
}

/**
 * 制片审核结论。与视频生成状态（status）正交：生成成功不等于可进成片，
 * 必须有人看过这一镜并点了「通过」。
 */
export type ReviewStatus = 'pending' | 'approved' | 'rework' | 'skipped'

/**
 * 退回原因。值直接用中文：它会原样落进 task.json、也是给创作者看的最终文案，
 * 额外维护一份英文枚举 + 映射表只会多一处会漂移的地方。
 *
 * 「进程中断」是引擎自己写的（重启时把 generating 收敛成 rework），创作者也会
 * 在下拉里看到它 —— 这不是缺陷：中断确实是一种需要重做的原因，藏起来反而让人
 * 对不上「为什么这镜被标了需重做」。
 */
export const REWORK_REASONS = ['人脸漂移', '空间错乱', '动作不对', '时长不对', '台词字幕错', '进程中断', '其他'] as const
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
  /**
   * 实际提交给 `/v1/videos` 的 mode（text / keyframe / reference）。
   *
   * 【为什么不复用 mode】`mode` 只有两档且被客户端 normalize 强制收敛成
   * 'text'，把首帧/参考图模式塞进去会在下一次读取时被悄悄抹掉；另开一个字段
   * 才能既留痕又不破坏旧数据归一化。
   */
  req_mode?: 'text' | 'keyframe' | 'reference'
  model: string
  seed?: number
  refs?: string[]
  /**
   * 远端生成任务 id。**重启后先按它取回，绝不重新提交** —— 重新提交等于第二次
   * 扣费，而远端那一单其实还在跑（或者已经跑完、只是没下载）。
   */
  remote_job_id?: string
  /** 提交时 prompt 里逐字包含的连续性锁面，供回读核对「锁未命中」。 */
  lock_faces?: string[]
  /** 进程中断留下的残局：带 remote_job_id、可以按 id 取回。 */
  interrupted?: boolean
  /** 跳过锁校验强制生成的原因（没有原因就不许跳过）。 */
  force_reason?: string
  started_at: number
  /** 未结束时为 0。 */
  finished_at: number
  /** 成片时长（秒）；失败版本为 0。 */
  duration: number
  /** 这一版消耗的提交次数（目前每次提交算一版，留字段以容纳内部重试）。 */
  attempts: number
  status: 'generating' | 'completed' | 'failed'
  note?: string
  /** D6：针对本版本的审阅批注（旧版本各自保留）。 */
  comments?: DramaComment[]
}

export interface VideoResult {
  shot_index: number;
  /**
   * 绑定项目后的镜头 ID。**保留 shot_index 不删**：老任务只有镜号，任何按
   * shot_id 的查找都必须能回落到 shot_index，否则一升级旧任务就整批失联。
   */
  shot_id?: string
  status: 'pending' | 'generating' | 'completed' | 'failed'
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

  // ── 绑定的创作项目（P0-3）──────────────────────────────────────────────
  /** 工作区根（绝对路径）。绑定时校验过白名单，读取时不再放行新根。 */
  project_root?: string
  /** 项目目录（相对 project_root，如 `剧集/EP001`）。 */
  project_dir?: string
  /** 1.4.0 D5：统一 Project 层 id（可空；为空表示未归档）。 */
  project_id?: string
  /** `short-drama.json#/format.aspect_ratio`；真实项目是 `9:16`，此前从未被读过。 */
  aspect_ratio?: string
  /** 《分镜.md》里首个镜头之前的文档级 bullet（`- 未拍场次：…`），原样留档。 */
  storyboard_notes?: string[]
  /** 《视频提示词.md》：尾号（`EP001-001`）→ 可复制正文。 */
  motion_prompts?: Record<string, string>

  // ── 项目设置 ──
  /** 角色 → MiMo 音色 id（项目设置里维护，缺省 mimo_default）。 */
  voice_map?: Record<string, string>
  /** 可选 BGM 文件名（basename，落在 drama 目录）。 */
  bgm_file?: string
  /** BGM 混音音量，0~1，缺省 0.4。 */
  bgm_volume?: number
  /** BGM 是否循环铺满（缺省 true）。 */
  bgm_loop?: boolean
  /** BGM 淡入秒数（缺省 0.5）。 */
  bgm_fade_in?: number
  /** BGM 淡出秒数（缺省 1.5）。 */
  bgm_fade_out?: number
  /** 人声侧链避让 BGM 强度 0~1（缺省 0.4；0 关闭）。 */
  bgm_ducking?: number
  /** 响度目标 LUFS（缺省 -14；0 关闭两遍 loudnorm）。 */
  loudness_target?: number
  /** E1：保留镜头视频原生音轨（默认 false，保持全 TTS 行为）。 */
  keep_native_audio?: boolean
  /** E1：原生音轨策略 —— replace=有原声的镜头用原声、无声镜头用 TTS；mix=两者混音。 */
  native_audio_mode?: 'replace' | 'mix'
  /** 角色 → 声线档案（覆盖 voice_map；镜头可再覆盖）。 */
  voice_profiles?: Record<string, DramaVoiceProfile>
  /** 项目级口播风格提示词（覆盖默认 TTS 风格）。 */
  style_prompt?: string
  /** 任务级语言（C8 多语言配音）。 */
  language?: string
  /** C4：任务级语速 / 段间停顿 ms / 句末留白秒。 */
  speech_rate?: number
  pause_ms?: number
  reaction_tail?: number
  /** C8：翻译缓存 lang → { shotIndex: 译文 }。 */
  translations?: Record<string, Record<string, string>>
  /** 当前双语字幕使用的译文语言。 */
  translate_lang?: string
  /** C5：字幕样式模板。 */
  subtitle_style?: SubtitleStyle
  /** 全局种子；空表示随机。每镜可用 shot.seed 覆盖。 */
  global_seed?: number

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

/** 流水线可以从哪一步进入。值就是「还没做的第一件事」。 */
type PipelineStep = 'story' | 'script' | 'storyboard' | 'assets' | 'video'

/**
 * 按**已有产物**推断续跑入口。
 *
 * 【为什么不看 task.step】`step` 是上一次进程写下的进度标签，重启后它可能停在
 * 任何位置，甚至和实际产物对不上（比如分镜已经落盘、step 还写着 'step2'）。
 * 产物不会骗人：剧本在，就绝不会再生成一次剧本去覆盖它。
 */
export function resumePoint(task: DramaTask): PipelineStep {
  const shots = task.shots || task.storyboard?.shots || []
  // 有分镜就绝不回头：分镜是花钱/花时间换来的产物，回退到故事或剧本意味着
  // 用一次新的生成把它盖掉 —— 这正是「resume 覆盖用户数据」那个事故的根源。
  if (shots.length > 0) {
    // 已经建了 video_results 就说明流水线走过素材确认了，直接回视频阶段。
    // 否则点「恢复」会先被拉去抽素材、再停在「素材待确认」，明明只是想续跑
    // 两个中断的镜头，却要先过一道不相干的闸。
    if ((task.video_results || []).length > 0) return 'video'
    if (!task.assets || task.assets.length === 0) return 'assets'
    return 'video'
  }
  if (task.script) return 'storyboard'
  // 故事生成了、但还停在「待确认」：回到故事闸门，别跳过审阅直接去写剧本
  if (task.story && (task.status === 'paused_story' || task.status === 'stopped')) return 'story'
  if (task.story) return 'script'
  return 'story'
}

/** 流水线阶段，顺序即执行顺序。 */
const PIPELINE_ORDER: PipelineStep[] = ['story', 'script', 'storyboard', 'assets', 'video']

async function runPipeline(task: DramaTask, apiKey: string, from: PipelineStep = 'story'): Promise<void> {
  const model = task.text_model
  const start = Math.max(0, PIPELINE_ORDER.indexOf(from))
  try {
    let scriptText = task.script || ''

    // ── Step 1 故事梗概 ──
    if (start <= 0) {
      if (!task.story) {
        updateTask(task, { status: 'step1', step: 'step1', message: '正在创作故事梗概...' })
        const story = await callTextModel(STORY_PROMPT, `请根据以下描述创作一个300～500字的短剧故事：\n${task.prompt}`, apiKey, model, 4096)
        updateTask(task, { story, status: 'paused_story', message: '故事梗概已生成，请确认' })
      } else if (task.status !== 'paused_story' && task.status !== 'paused_script') {
        // 已有故事：停回待确认，把审阅权还给创作者 —— 绝不重新生成覆盖它
        updateTask(task, { status: 'paused_story', message: '故事梗概已存在，请确认后继续' })
      }
      await waitConfirm(task, 'paused_story')
      if (task.status === 'stopped' || task.status === 'failed') return
    }

    // ── Step 1b 剧本 ──
    if (start <= 1) {
      scriptText = task.edited_script || task.script || ''
      if (!scriptText) {
        updateTask(task, { status: 'step2', message: '正在生成剧本...' })
        scriptText = await callTextModel(SCRIPT_PROMPT, `请将以下故事改编为专业短剧剧本：\n${task.edited_story || task.story || ''}`, apiKey, model, 16384)
        updateTask(task, { script: scriptText, status: 'paused_script', message: '剧本已生成，请确认' })
      } else if (task.status !== 'paused_script') {
        updateTask(task, { status: 'paused_script', message: '剧本已存在，请确认后继续' })
      }
      await waitConfirm(task, 'paused_script')
      if (task.status === 'stopped' || task.status === 'failed') return
      scriptText = task.edited_script || task.script || scriptText
    }

    // ── Step 2 分镜 ──
    const existingShots = task.shots || task.storyboard?.shots || []
    if (start <= 2) {
      if (existingShots.length > 0) {
        // 已有分镜（含绑定项目解析出来的）：跳过生成 —— 重跑一次就是覆盖创作者的稿
        updateTask(task, { status: 'step3', step: 'step3', message: `分镜已就绪，共 ${existingShots.length} 个镜头` })
      } else {
        updateTask(task, { status: 'step2', step: 'step2', message: '正在生成分镜...' })
        const sbText = await callTextModel(storyboardPrompt(task.shot_duration), `请将以下剧本改写为分镜脚本：\n${task.edited_script || scriptText}`, apiKey, model, 16384)
        const sb = parseJson(sbText); const shots: DramaShot[] = sb?.shots || []
        updateTask(task, { storyboard: { shots }, shots, status: 'step3', message: `分镜完成，共 ${shots.length} 个镜头` })
      }
    }

    // ── Step 3 素材提取 ──
    const shotsNow = task.shots || task.storyboard?.shots || []
    if (start <= 3) {
      if (task.assets && task.assets.length > 0) {
        updateTask(task, { status: 'paused_assets', message: `素材已就绪，共 ${task.assets.length} 个，请确认` })
      } else {
        updateTask(task, { status: 'step3', message: '正在提取素材...' })
        const aText = await callTextModel(ASSETS_PROMPT, `请从以下内容提取角色/场景/道具：\n剧本：${task.script || ''}\n分镜：${JSON.stringify({ shots: shotsNow })}`, apiKey, model, 16384)
        const aData = parseJson(aText); const allAssets: DramaAsset[] = []
        for (const cat of ['characters', 'scenes', 'props'] as const) { for (const item of (aData?.[cat] || [])) { allAssets.push({ category: cat, name: item.name || '', desc: item.desc || '', prompt_en: item.prompt_en || '', status: 'pending' }) } }
        updateTask(task, { assets: allAssets, status: 'paused_assets', message: `提取到 ${allAssets.length} 个素材，请确认` })
      }
      await waitConfirm(task, 'paused_assets')
      if (task.status === 'stopped' || task.status === 'failed') return
    }

    // ── Step 4 视频生成准备 ──
    // 只在还没有 video_results 时建表：重建会把已有的版本、审核结论和台账全冲掉
    if (!task.video_results || task.video_results.length === 0) {
      const vr: VideoResult[] = shotsNow.map(s => emptyVideoResult(s.shot_index))
      updateTask(task, { video_results: vr, status: 'paused_video', message: '素材已就绪，请逐个启动视频生成' })
    } else {
      updateTask(task, { status: 'paused_video', message: '素材已就绪，请逐个启动视频生成' })
    }
    await waitAllVideos(task)
    updateTask(task, { status: 'completed', message: '短剧制作完成' })
  } catch (e) {
    if (task.status === 'stopped') return
    updateTask(task, { status: 'failed', message: `流水线失败: ${e instanceof Error ? e.message : String(e)}` })
  } finally { runningDramas.delete(task.drama_id) }
}

/**
 * 确认动作之后把流水线接回去。
 *
 * 【为什么需要】流水线是一个**进程内**的等待循环。进程重启后它没了，但任务还停在
 * `paused_story` —— 此时点「确认并继续」只会把状态改成 `step2`，没有任何人在等这个
 * 状态，界面看起来就是「点了没反应」。这里在「确认时没有流水线在跑」的前提下补一条。
 */
function ensurePipeline(task: DramaTask, host: DramaHost, from: PipelineStep): void {
  if (runningDramas.has(task.drama_id)) return
  runningDramas.add(task.drama_id)
  host.resolveKey(getVendor(task.text_model))
    .then(k => runPipeline(task, k, from))
    .catch(e => {
      runningDramas.delete(task.drama_id)
      updateTask(task, { status: 'failed', message: `API Key 获取失败: ${e instanceof Error ? e.message : String(e)}` })
    })
}

// ─── 镜头视频生成（真实调用） ───────────────────────────────────────────────

/**
 * 正在生成的镜头（`dramaId:shotIndex`）。
 *
 * 【为什么需要】双击「生成」会起两个并发请求，各自真扣一次费；前端 disable 只
 * 防住手快，防不住两个标签页/断线重连，所以服务端必须自己挡一层。
 */
const generatingShots = new Set<string>()

/**
 * 正在跑批量的短剧（`dramaId`）。
 *
 * 【为什么还要第二把锁】`generatingShots` 只挡「同一镜」，挡不住「同一个任务被
 * 点了两次批量」：两个循环会各自把整批镜头排一遍，第一镜撞锁被跳过、第二镜却是
 * 第二个循环先拿到 —— 并发窗口里照样能双扣。批量是任务级互斥，得单独一把锁。
 */
const batchingDramas = new Set<string>()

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

/**
 * 把《视觉设定.md》的锁面**逐字**追加到提示词末尾。
 *
 * 【为什么原样追加、不改写】锁面是执行端要逐字带走的最小名词短语（例如
 * `pale blue chunky knit wool sweater`），翻译、缩写或「意译成更自然的英文」都会
 * 让它失去与参考图、与其它镜头的对齐能力 —— 这正是连续性锁存在的全部意义。
 */
function appendLockFaces(prompt: string, faces: string[] | undefined): string {
  const extra = (faces || []).map(f => String(f || '').trim()).filter(Boolean)
  if (extra.length === 0) return prompt
  const head = String(prompt || '').trim()
  return extra.reduce((acc, face) => (acc.toLowerCase().includes(face.toLowerCase()) ? acc : `${acc}\n${face}`), head)
}

/**
 * 某一镜最终没被锁面覆盖的锁（大小写不敏感，与 `creator_markdown_check.py` 同口径）。
 *
 * 正常情况下这里应该是空的：我们刚把锁面追加进去。它真正的用武之地是**回读**
 * —— 绑定项目之后，之前那版视频的 prompt 里没有这些锁，界面必须把这件事说出来，
 * 而不是让用户以为「锁已经生效了」。
 */
function lockMisses(prompt: string, faces: string[] | undefined): string[] {
  const hay = String(prompt || '').toLowerCase()
  return (faces || [])
    .map(f => String(f || '').trim())
    .filter(Boolean)
    .filter(f => !hay.includes(f.toLowerCase()))
}

/** 某一镜的连续性锁面（未绑定项目时恒为空）。 */
function locksOfShot(task: DramaTask, shot: DramaShot | undefined): string[] {
  return shot?.lock_faces ?? []
}

/**
 * 某一镜的「锁未命中」清单，界面红字与提交闸门吃同一份数据。
 *
 * 分两层看，缺一层都会骗人：
 *  - **即将提交的 prompt** 没带上锁 → 说明我们自己的追加逻辑坏了，必须拦下；
 *  - **已有版本的 prompt** 没带上锁 → 这一版成片是在锁生效之前出的，画面里压根
 *    没有这条连续性事实。不报出来，用户会以为「锁已经覆盖了」，然后在成片里
 *    看到毛衣颜色一镜一变。
 *
 * 还没有版本时不做回读比较 —— 那时候没有任何东西「没带锁」，把每一镜都标红
 * 只会让人对红字脱敏。
 */
function lockMissesForShot(task: DramaTask, shotIndex: number): string[] {
  const shot = (task.shots || task.storyboard?.shots || []).find(s => s.shot_index === shotIndex)
  const locks = locksOfShot(task, shot)
  if (locks.length === 0) return []

  const out: string[] = []
  const push = (list: string[]) => { for (const l of list) if (!out.includes(l)) out.push(l) }

  push(lockMisses(buildShotVideoPrompt(task, shot).prompt, locks))

  const vr = (task.video_results || []).find(r => r.shot_index === shotIndex)
  const latest = vr ? [...(vr.versions || [])].reverse().find(v => v.status === 'completed') : undefined
  if (latest) push(lockMisses(latest.prompt || '', locks))

  return out
}

/** 每一镜的锁未命中清单（合成前报告与状态轮询共用，避免两处各算各的）。 */
function lockMissesAll(task: DramaTask): Array<{ shot_index: number; lock_ids: string[]; faces: string[] }> {
  const out: Array<{ shot_index: number; lock_ids: string[]; faces: string[] }> = []
  for (const s of (task.shots || task.storyboard?.shots || [])) {
    const faces = lockMissesForShot(task, s.shot_index)
    if (faces.length === 0) continue
    out.push({ shot_index: s.shot_index, lock_ids: lockLabelsForFaces(s, faces), faces })
  }
  return out
}

/**
 * 把未命中的锁面翻译回 `LOCK-xxx`。
 *
 * 【为什么必须显示 ID 而不是锁面】锁面是给模型看的英文名词短语，人对不上号；
 * 创作者要在《视觉设定.md》里找到那一行，靠的是 `LOCK-SUIT` 这个 ID。
 */
function lockLabelsForFaces(shot: DramaShot | undefined, faces: string[]): string[] {
  return faces.map((f) => {
    const i = shot?.lock_faces ? shot.lock_faces.indexOf(f) : -1
    const id = i >= 0 ? shot?.lock_ids?.[i] : undefined
    return id || f
  })
}

/**
 * 组装送进 `/v1/videos` 的提示词，按**创作文档优先**的顺序取：
 *
 *   1. 《视频提示词.md》该镜 `MOTION-...` 的可复制正文 —— 它已经把「静态锚点 →
 *      起点 → 唯一动作 → 终点」写成一段可执行的话，是这几份文档里最接近提交态的；
 *   2. 《分镜.md》该镜正文 —— 冻结关键帧只投影**起点**，所以把「唯一动作」「终点」
 *      一并带上，否则生成出来的是一张会动的静帧而不是一个镜头；
 *   3. 插件自己拼的 `shotPrompt` —— 只有完全没绑定项目时才走这条。
 *
 * 锁面在**选定来源之后**追加，保证不管走哪条路都进得去。
 */
function buildShotVideoPrompt(task: DramaTask, shot: DramaShot | undefined): {
  prompt: string; source: 'motion' | 'storyboard' | 'builtin'; locks: string[]
} {
  const locks = locksOfShot(task, shot)
  if (!shot) {
    // 没有分镜对象（老任务只有 video_results）：退回调用方存下来的上一次 prompt
    return { prompt: 'cinematic scene', source: 'builtin', locks }
  }

  const tail = task.motion_prompts?.[shot.shot_id?.replace(/^SHOT-/, '') || '']
  if (tail && tail.trim()) {
    return { prompt: appendLockFaces(tail.trim(), locks), source: 'motion', locks }
  }

  const docParts = [
    shot.keyframe_prompt,
    shot.action ? `唯一动作：${shot.action}` : '',
    shot.end_state ? `终点：${shot.end_state}` : '',
    shot.camera ? `景别/机位：${shot.camera}` : '',
  ].map(s => String(s || '').trim()).filter(Boolean)
  if (docParts.length > 0) {
    return { prompt: appendLockFaces(docParts.join('\n'), locks), source: 'storyboard', locks }
  }

  return { prompt: appendLockFaces(shotPrompt(shot), locks), source: 'builtin', locks }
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

// ─── 退避 / 断点续跑 ───────────────────────────────────────────────────────

/**
 * 轮询起步间隔。
 *
 * 【为什么是 8 秒】5 秒的片子实际要跑几分钟；原来的 3 秒轮询既没让生成变快，
 * 又在上游限流时把「等待」本身变成了被限流的原因。
 */
const POLL_BASE_MS = 8000

/** 限流/上游抖动的退避阶梯：8s → 15s → 30s，之后一律按 30s 封顶。 */
const BACKOFF_STEPS_MS = [8000, 15000, 30000]

/**
 * 同一次调用里最多连续忍多少次限流。
 *
 * 超过这个数还拿不到响应，说明不是「稍等一下」而是账号/服务出了问题，继续等
 * 只会把 20 分钟的生成预算全耗在重试上。
 */
const MAX_RATE_STREAK = 6

/** 从 host.call 抛出的错误里抠出 HTTP 状态码（index.ts 的 vendorFetch 用 `API <code>:` 前缀）。 */
function statusFromError(e: unknown): number {
  const msg = e instanceof Error ? e.message : String(e)
  const m = /\bAPI\s+(\d{3})\b/.exec(msg)
  return m ? Number(m[1]) : 0
}

/**
 * 这次失败是不是「等一等还能好」。
 *
 * 429 = 明确没受理（可以安全重发）；502/503 = 网关没把请求转出去或上游不可用。
 * 三者都走退避。
 */
function isRetryableStatus(code: number): boolean {
  return code === 429 || code === 502 || code === 503
}

/** 按阶梯取下一次等待时长。 */
function backoffDelay(streak: number): number {
  return BACKOFF_STEPS_MS[Math.min(streak, BACKOFF_STEPS_MS.length - 1)]
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

/**
 * 带指数退避地调一次上游。
 *
 * 只在**幂等**的调用上用（轮询查询、图片生成、下载）。视频提交绝不用它：
 * 502 可能发生在上游**已经建单之后**，重发一次就是两条账单。
 */
async function callWithBackoff<T>(
  fn: () => Promise<T>,
  opts: { retries?: number; onRetry?: (streak: number, delayMs: number) => void } = {},
): Promise<T> {
  const max = opts.retries ?? MAX_RATE_STREAK
  let streak = 0
  for (;;) {
    try {
      return await fn()
    } catch (e) {
      if (!isRetryableStatus(statusFromError(e)) || streak >= max) throw e
      const delay = backoffDelay(streak)
      opts.onRetry?.(streak + 1, delay)
      streak++
      await sleep(delay)
    }
  }
}

/**
 * 从视频里抽一帧落到 `out`。
 *
 * 【为什么用 -sseof 而不是 -ss】末帧要的是「真正播完的那一格」：按 `-ss` 取
 * 会落在编码器 GOP 边界上，抽到的往往是半秒前的画面；`-sseof -0.2` 从文件末尾
 * 倒着取，才是观众看到的最后一格。
 *
 * 落 JPEG 而不是 PNG：首尾帧是要塞进 `/v1/videos` 请求体的 base64，一张 720×1280
 * 的 PNG 能到 2~3MB，JPEG 同画质只有零头，往返体积差 10 倍。
 *
 * @param file - 源视频绝对路径。
 * @param at - `first` 抽首帧 / `last` 抽末帧。
 * @param out - 输出文件路径（调用方决定扩展名，约定 `.jpg`）。
 */
export async function extractFrame(file: string, at: 'first' | 'last', out: string): Promise<{ ok: boolean; error?: string }> {
  if (!existsSync(file)) return { ok: false, error: `源视频不存在：${basename(file)}` }
  const args = at === 'last'
    ? ['-sseof', '-0.2', '-i', file, '-frames:v', '1', '-q:v', '3', out]
    : ['-i', file, '-frames:v', '1', '-q:v', '3', out]
  const r = await ffmpeg(args, 60_000)
  if (!r.ok) return { ok: false, error: r.error || '抽帧失败' }
  if (!existsSync(out) || statSync(out).size === 0) return { ok: false, error: '抽帧没有产出文件' }
  return { ok: true }
}

/** 把本地图片读成 data URL —— 厂商端点收不到本机文件路径，只能自带内容。 */
function fileToDataUrl(file: string): string {
  const buf = readFileSync(file)
  const ext = (extname(file) || '.png').toLowerCase().slice(1)
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
    : ext === 'webp' ? 'image/webp'
      : ext === 'png' ? 'image/png' : 'application/octet-stream'
  return `data:${mime};base64,${buf.toString('base64')}`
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
/**
 * 远端任务的当前状态。
 *
 * `gone` = 按 id 查不到（过期 / 从未建单）：这时候**可以**重新提交，因为远端
 * 没有单可取回，不存在双扣费。
 */
type RemoteState = { state: 'running' | 'done' | 'failed' | 'gone'; url?: string; error?: string }

/** 按远端任务 id 查一次状态（幂等查询，走退避）。 */
async function queryRemoteVideo(host: DramaHost, videoId: string): Promise<RemoteState> {
  try {
    const st = await callWithBackoff(
      () => host.call('agnes', `/v1/videos/${encodeURIComponent(videoId)}`, { method: 'GET', timeoutMs: 60_000 }),
      { retries: 3 },
    )
    const status = String(st?.status ?? '').toLowerCase()
    if (status === 'completed' || status === 'succeeded' || status === 'success') {
      const url = String(st?.metadata?.url || st?.url || '')
      if (!url) return { state: 'failed', error: '任务完成但未返回视频地址' }
      return { state: 'done', url }
    }
    if (status === 'failed' || status === 'error' || status === 'cancelled') {
      return { state: 'failed', error: String(st?.error?.message || st?.error || '视频生成失败') }
    }
    return { state: 'running' }
  } catch (e) {
    const code = statusFromError(e)
    if (code === 404 || code === 400) return { state: 'gone' }
    throw e
  }
}

/**
 * 轮询到出片。
 *
 * 【为什么起步 8 秒】原来的 3 秒轮询对一个要跑几分钟的任务毫无帮助，却在上游
 * 限流时把轮询本身变成压垮它的最后一根稻草。现在起步 8 秒，遇到 429/502/503
 * 按 8s → 15s → 30s 退避，连续 6 次还拿不到响应就认定不是「稍等一下」。
 */
async function pollVideoUrl(host: DramaHost, videoId: string, task: DramaTask, deadline: number): Promise<string> {
  let delay = POLL_BASE_MS
  let rateStreak = 0
  for (;;) {
    await sleep(delay)
    if (task.status === 'stopped') throw new Error('已手动停止')
    if (Date.now() >= deadline) return ''

    let st: RemoteState
    try {
      st = await queryRemoteVideo(host, videoId)
      rateStreak = 0
      delay = POLL_BASE_MS
    } catch (e) {
      if (!isRetryableStatus(statusFromError(e)) || rateStreak >= MAX_RATE_STREAK) throw e
      delay = backoffDelay(rateStreak)
      rateStreak++
      continue
    }

    if (st.state === 'done') return st.url || ''
    if (st.state === 'failed') throw new Error(st.error || '视频生成失败')
    if (st.state === 'gone') throw new Error('远端任务已失效（按 id 查不到），需要重新提交')
    // running → 继续等
  }
}

/**
 * 下载成片，**只重试下载、绝不重新提交生成**。
 *
 * 【为什么单独拆出来】下载失败的常见原因是 CDN 抖动，而远端那一单其实已经出片
 * 了。原来的做法是整条流水线重跑一次 —— 画面重生成一遍，钱再扣一遍，用户拿到的
 * 还是另一张「抽卡」结果。
 */
async function downloadWithRetry(url: string, dest: string, attempts = 3): Promise<number> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await downloadTo(url, dest)
    } catch (e) {
      lastErr = e
      if (i < attempts - 1) await sleep(backoffDelay(i))
    }
  }
  throw new Error(`下载失败（已重试 ${attempts} 次，未重新提交生成）：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
}

/**
 * 提交参数。首尾帧 / 参考图 / 画幅 / 种子都会改变请求形状，集中在这里拼，
 * 免得「加了一个字段」在三条分支里各漏一处。
 */
function buildVideoRequest(task: DramaTask, shot: DramaShot | undefined, prompt: string, model: string, seconds: string): {
  body: Record<string, unknown>; mode: 'text' | 'keyframe' | 'reference'; refs: string[]; droppedRefs: number
} {
  const dir = dramaDir(task.drama_id)
  const read = (name?: string): string => {
    if (!name) return ''
    const p = join(dir, basename(name))
    try { return existsSync(p) && statSync(p).size > 0 ? fileToDataUrl(p) : '' } catch { return '' }
  }

  const first = read(shot?.first_frame)
  const last = read(shot?.last_frame)

  // 参考图：本机文件对厂商不可达，一律转成 data URL 自带内容（见 referenceImagesForShot）
  const images = referenceImagesForShot(task, shot)

  // 首尾帧与多图参考在同一请求里互斥（VideoGenRequest 的 mode 只有一个值）。
  // 首尾帧钉的是「这一镜从哪一格开始、到哪一格结束」，比资产一致性更硬，
  // 所以两者同时存在时走 keyframe，被丢掉的参考图要如实记下来给人看。
  let mode: 'text' | 'keyframe' | 'reference' = 'text'
  if (first || last) mode = 'keyframe'
  else if (images.length > 0) mode = 'reference'
  const droppedRefs = mode === 'keyframe' ? images.length : 0

  const body: Record<string, unknown> = { model, prompt, mode, seconds, size: '720P' }
  // 真实项目 short-drama.json 里写的是 9:16，此前这个字段一次都没被读过
  if (task.aspect_ratio) body.aspect_ratio = task.aspect_ratio
  if (mode === 'keyframe') {
    if (first) body.first_frame = first
    if (last) body.last_frame = last
  }
  if (mode === 'reference') body.images = images

  // 全局种子 → 每镜覆盖。空 = 不传 = 随机，绝不把 0 当成「没设」
  const seed = typeof shot?.seed === 'number' && isFinite(shot.seed)
    ? shot.seed
    : (typeof task.global_seed === 'number' && isFinite(task.global_seed) ? task.global_seed : undefined)
  if (seed !== undefined) body.seed = seed

  const refs = mode === 'reference' ? images.map((_, i) => `ref${i + 1}`) : []
  return { body, mode, refs, droppedRefs }
}

/**
 * 按「视觉依据 / 图片提示词项」把已通过的资产图挂到镜头上。
 *
 * 【为什么只认 `approved`】`status==='done'` 只说明图生成出来了 —— 那可能是张
 * 脸画错的废片。参考图一旦送进视频生成，它的错误会传染给整条链，所以必须有人
 * 点过「通过」。
 */
function matchedAssetsForShot(task: DramaTask, shot: DramaShot | undefined): DramaAsset[] {
  if (!shot) return []
  const assets = task.assets || []
  const names = new Set<string>()

  for (const ref of shot.visual_refs || []) {
    const m = /「([^」]+)」/.exec(ref)
    if (m && m[1].trim().length >= 2) names.add(m[1].trim())
  }
  // 「图片提示词项：IMG-JIANGCHEN-SHEET《江辰角色板》」—— 中文名才是和资产对得上的那个
  const imgSection = String(shot.raw?.['图片提示词项'] || '')
  for (const m of imgSection.matchAll(/《([^》]+)》/g)) {
    const name = m[1].trim()
    if (name.length >= 2) names.add(name)
  }
  if (names.size === 0) return []

  return assets.filter(a => {
    if (!a.approved || a.status !== 'done') return false
    const mine = String(a.name || '').trim()
    if (mine.length < 2) return false
    for (const n of names) {
      if (n === mine || n.includes(mine) || mine.includes(n)) return true
    }
    return false
  })
}

/**
 * 本镜要用的资产参考图（data URL 列表）。
 *
 * 本机文件路径对厂商端点不可达，一律读成 base64 自带内容；读不到就当没有这张图，
 * 而不是把一个 404 的地址送过去让整次生成失败。
 */
function referenceImagesForShot(task: DramaTask, shot: DramaShot | undefined): string[] {
  const out: string[] = []
  for (const a of matchedAssetsForShot(task, shot)) {
    const abs = a.local_file ? dramaSubPath(task.drama_id, a.local_file) : null
    if (!abs || !existsSync(abs) || statSync(abs).size === 0) continue
    try { out.push(fileToDataUrl(abs)) } catch { /* 单张读失败不影响其余参考图 */ }
    if (out.length >= 4) break   // 参考图过多只会稀释 prompt，四张足够钉住身份与地理
  }
  return out
}

async function runShotVideo(
  task: DramaTask,
  shotIndex: number,
  host: DramaHost,
  opts: { force?: boolean; force_reason?: string; allowSubmit?: boolean } = {},
): Promise<'completed' | 'failed' | 'skipped'> {
  const model = modelFor('video', task.video_model)
  const vr = (task.video_results || []).find(r => r.shot_index === shotIndex)
  if (!vr) return 'skipped'

  // 服务端防并发：同一镜同时只允许一个请求在跑（双击会真扣两份钱）
  const guardKey = `${task.drama_id}:${shotIndex}`
  if (generatingShots.has(guardKey)) return 'skipped'
  generatingShots.add(guardKey)

  try {
    const shot = (task.shots || task.storyboard?.shots || []).find(s => s.shot_index === shotIndex)
    const requestedSeconds = Math.max(1, Math.round(shot?.duration_sec || task.shot_duration || 5))
    const built = buildShotVideoPrompt(task, shot)
    const prompt = built.prompt

    // ── 锁校验：提交前最后一道闸 ────────────────────────────────────────
    const misses = lockMissesForShot(task, shotIndex)
    if (misses.length > 0 && !opts.force) {
      // 没提交就没花钱：这里不加台账、不占版本号，只把红字摆到界面上
      vr.error = lockLabelsForFaces(shot, misses).map(m => `锁未命中：${m}`).join('；')
      updateTask(task, { video_results: task.video_results, message: `镜头 ${shotIndex} 被连续性锁拦下` })
      return 'failed'
    }
    if (opts.force && misses.length > 0 && !String(opts.force_reason || '').trim()) {
      vr.error = `锁未命中：${lockLabelsForFaces(shot, misses).join('、')}。强制生成必须填写原因。`
      updateTask(task, { video_results: task.video_results, message: `镜头 ${shotIndex} 需要填写强制生成原因` })
      return 'failed'
    }

    // ── 断点续跑：先按 id 取回，绝不重新提交 ────────────────────────────
    const stale = [...vr.versions].reverse().find(v => v.remote_job_id && v.interrupted && v.status !== 'completed')
    // 「恢复」只取回已经付过钱的单：没有可取回的残局就什么都不做，
    // 绝不能让「恢复」这个按钮顺手提交一次新的付费生成。
    if (opts.allowSubmit === false && !stale) return 'skipped'
    if (stale) {
      const resumed = await resumeVersion(task, vr, stale, shot, host, requestedSeconds, prompt)
      if (resumed !== 'resubmit') return resumed
      // 远端那单确实没了（gone / failed）。
      // 「恢复」只负责取回，不负责重新花钱：allowSubmit=false 时停在这里，
      // 把「要重新提交」这件事交回给用户点按钮决定。
      if (opts.allowSubmit === false) {
        stale.interrupted = false
        stale.status = 'failed'
        stale.note = '远端任务已失效，需重新提交生成'
        const hasGood = vr.versions.some(v => v.status === 'completed')
        vr.status = hasGood ? 'completed' : 'failed'
        vr.error = `镜头 ${shotIndex} 的远端任务已失效，需重新提交生成`
        updateTask(task, { video_results: task.video_results, message: `镜头 ${shotIndex} 远端任务已失效，等你决定是否重新提交` })
        return 'failed'
      }
      stale.interrupted = false
    }

    const started = Date.now()
    let submitted = false

    // 台账先写：哪怕进程半路挂掉，这次尝试也算进「抽卡次数」
    vr.attempts = (vr.attempts || 0) + 1
    vr.started_at = started
    vr.prompt = prompt
    vr.status = 'generating'
    vr.error = undefined

    const versionNo = nextVersionNumber(vr)
    const req = buildVideoRequest(task, shot, prompt, model, String(requestedSeconds))
    const version: VideoVersion = {
      id: `v${versionNo}`,
      file: versionFileName(shotIndex, versionNo),
      prompt,
      mode: 'text',
      req_mode: req.mode,
      model,
      seed: typeof req.body.seed === 'number' ? req.body.seed : undefined,
      refs: req.refs.length > 0 ? req.refs : undefined,
      lock_faces: built.locks.length > 0 ? built.locks : undefined,
      // 资产参考图没随请求带出去时必须说明，否则界面上明明挂着参考图 chips、
      // 实际提交却是纯首帧模式，两边对不上
      note: req.droppedRefs > 0
        ? `首尾帧模式已启用，本镜 ${req.droppedRefs} 张已通过资产参考图未随请求携带`
        : undefined,
      force_reason: opts.force && misses.length > 0 ? String(opts.force_reason || '').trim() : undefined,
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

      // 提交**不走**退避重试：502 可能发生在上游建单之后，重发就是两条账单。
      // 429 是明确「没受理」，可以安全地等一等再发一次。
      const submittedRes = await submitWithRateRetry(host, req.body)
      submitted = true
      const videoId = String(submittedRes?.video_id || submittedRes?.id || submittedRes?.task_id || '')
      if (!videoId) throw new Error('视频接口未返回任务 ID')
      version.remote_job_id = videoId

      // 持久化远端 id：进程此刻挂掉，下次重启也能按 id 取回而不是重新提交
      updateTask(task, { video_results: task.video_results })

      const deadline = Date.now() + 20 * 60_000
      const url = await pollVideoUrl(host, videoId, task, deadline)
      if (!url) throw new Error('视频生成超时（20 分钟）')

      const dest = versionFilePath(task.drama_id, shotIndex, versionNo)
      await downloadWithRetry(url, dest)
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
    }
  } finally {
    generatingShots.delete(guardKey)
    // 单镜 / 批量都靠这里把状态收回来；批量结束时 runShotVideos 还会再写一次汇总
    settleTaskStatus(task)
  }
}

/** 提交视频：429 退避重试，502/503 直接抛（建单状态未知，重发可能双扣费）。 */
async function submitWithRateRetry(host: DramaHost, body: Record<string, unknown>): Promise<any> {
  let streak = 0
  for (;;) {
    try {
      return await host.call('agnes', '/v1/videos', { method: 'POST', body, timeoutMs: 120_000 })
    } catch (e) {
      if (statusFromError(e) !== 429 || streak >= MAX_RATE_STREAK) throw e
      const delay = backoffDelay(streak)
      streak++
      await sleep(delay)
    }
  }
}

/**
 * 按 `remote_job_id` 取回一个中断的版本。
 *
 * 返回 `resubmit` 表示远端那单确实没了，调用方应走正常提交；其余值是最终结论。
 */
async function resumeVersion(
  task: DramaTask,
  vr: VideoResult,
  version: VideoVersion,
  shot: DramaShot | undefined,
  host: DramaHost,
  requestedSeconds: number,
  prompt: string,
): Promise<'completed' | 'failed' | 'resubmit'> {
  const shotIndex = vr.shot_index
  const jobId = String(version.remote_job_id || '')
  updateTask(task, {
    video_results: task.video_results,
    message: `镜头 ${shotIndex} 断点续跑：按远端任务 ${jobId} 取回（不重新提交）…`,
  })
  vr.status = 'generating'
  vr.error = undefined
  updateTask(task, { video_results: task.video_results })

  const started = Date.now()
  try {
    const deadline = Date.now() + 20 * 60_000
    let url = ''
    for (;;) {
      const st = await queryRemoteVideo(host, jobId)
      if (st.state === 'gone') return 'resubmit'
      if (st.state === 'failed') return 'resubmit'     // 远端失败：没有任何可取回的东西
      if (st.state === 'done') { url = st.url || ''; break }
      await sleep(POLL_BASE_MS)
      if (task.status === 'stopped') { /* 停止也要把版本收干净，下面统一处理 */ break }
      if (Date.now() >= deadline) break
    }
    if (!url) {
      if (task.status === 'stopped') throw new Error('已手动停止')
      throw new Error('断点续跑超时（20 分钟）')
    }

    // 落回该版本自己那份文件名：取回的是「同一版」，不是又抽了一张卡
    const dest = join(dramaDir(task.drama_id), basename(version.file))
    await downloadWithRetry(url, dest)
    const probe = await probeMedia(dest)
    version.status = 'completed'
    version.finished_at = Date.now()
    version.interrupted = false
    version.note = `断点续跑取回（远端任务 ${jobId}）`
    version.duration = probe.ok && probe.duration > 0 ? Number(probe.duration.toFixed(2)) : requestedSeconds
    vr.billed_seconds = (vr.billed_seconds || 0) + version.duration

    vr.review_status = 'pending'
    vr.reviewed_at = undefined
    vr.rework_reason = undefined
    vr.approved_version_id = undefined

    Object.assign(vr, { status: 'completed', video_url: url, error: undefined })
    vr.finished_at = Date.now()
    vr.elapsed_ms = (vr.elapsed_ms || 0) + Math.max(0, Date.now() - started)
    recalcCost(task)
    updateTask(task, {
      video_results: task.video_results,
      message: `镜头 ${shotIndex} 断点续跑成功（${version.id}${probe.ok ? `，${probe.duration.toFixed(1)}s` : ''}）`,
    })
    return 'completed'
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    // 下载失败不重新提交：远端那单还在，重试下载就能拿回来
    version.status = 'failed'
    version.finished_at = Date.now()
    version.note = `断点续跑失败：${reason}`
    vr.error = `镜头 ${shotIndex} 断点续跑失败：${reason}`
    updateTask(task, { video_results: task.video_results, message: `镜头 ${shotIndex} 断点续跑失败` })
    return 'failed'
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
async function runShotVideos(
  task: DramaTask,
  shotIndexes: number[],
  host: DramaHost,
  opts: { force?: boolean; force_reason?: string } = {},
): Promise<{ ok: number; failed: number }> {
  let ok = 0, failed = 0
  for (const idx of shotIndexes) {
    if (task.status === 'stopped') return { ok, failed }
    const outcome = await runShotVideo(task, idx, host, opts)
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
  /**
   * 连续性锁未命中的镜头。
   *
   * 【为什么进合成前报告】锁没命中意味着成片里那条跨镜不变的事实可能对不上。
   * 悄悄跳过、等观众看出来，比在合成前拦一句代价大得多。
   */
  lock_misses: Array<{ shot_index: number; lock_ids: string[]; faces: string[] }>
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
  const lockMisses = lockMissesAll(task)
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
  if (lockMisses.length > 0) {
    messages.push(
      `⚠️ 连续性锁未命中 ${lockMisses.length} 镜：` +
      lockMisses.map(l => `镜头 ${l.shot_index}（${l.lock_ids.join('、') || l.faces.join('、')}）`).join('、') +
      '。这些镜头的已有成片没带上《视觉设定.md》的锁面，重生成前请确认。',
    )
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
    lock_misses: lockMisses,
  }
}

interface MergeItem { shotIndex: number; file: string; shot?: DramaShot }

// ─── 统一声纹配音（P1-5）────────────────────────────────────────────────────

/** 默认口播风格指令（与 tts-engine 同口径；项目级 style_prompt 可覆盖）。 */
const VOICE_STYLE = '自然、清晰、适合中文口播解说。语气有感染力、有起伏，像在给观众讲故事，不要平淡机械。语速中等，节奏稳定。'

/** 素材子目录路径（防逃逸：只接受 drama 目录内的相对路径）。 */
function dramaSubPath(dramaId: string, rel: string): string | null {
  const dir = resolve(dramaDir(dramaId))
  const clean = String(rel || '').replace(/\\/g, '/').split('/').filter(s => s && s !== '.' && s !== '..').join('/')
  if (!clean) return null
  const abs = resolve(dir, clean)
  return abs.startsWith(dir + '/') || abs.startsWith(dir + '\\') ? abs : null
}

function normalizeTtsProvider(value: unknown): 'mimo' | 'minimax' | 'edge' | null {
  const p = String(value ?? '').trim().toLowerCase()
  if (p === 'mimo' || p === 'mimo-tts' || p === 'mimo_tts') return 'mimo'
  if (p === 'minimax' || p === 'minimax-speech' || p === 'speech') return 'minimax'
  if (p === 'edge' || p === 'edge-tts' || p === 'edge_tts') return 'edge'
  return null
}

interface ResolvedVoiceConfig {
  provider: 'mimo' | 'minimax' | 'edge'
  voiceId?: string
  speed?: number
  pitch?: number
  emotion?: string
  stylePrompt?: string
  language?: string
}

/** 解析一镜的声线配置：shot.voice_profile > task.voice_profiles[speaker] > voice_map / voice_id。 */
function resolveShotVoice(task: DramaTask, shot: DramaShot): ResolvedVoiceConfig {
  const speaker = String(shot.dialogue_speaker || shot.characters?.[0] || '').trim()
  const profile: DramaVoiceProfile | undefined = shot.voice_profile
    ?? (speaker ? task.voice_profiles?.[speaker] : undefined)
  let providerRaw = String(profile?.provider ?? shot.voice_provider ?? '').trim().toLowerCase()
  let voiceId = String(
    profile?.voice_id ?? profile?.voiceId ?? shot.voice_id
    ?? (speaker ? task.voice_map?.[speaker] : '') ?? '',
  ).trim()
  // voice_map 里允许写 "provider:voiceId"
  if (voiceId.includes(':')) {
    const [p, ...rest] = voiceId.split(':')
    const pn = normalizeTtsProvider(p)
    if (pn) {
      if (!providerRaw) providerRaw = pn
      voiceId = rest.join(':').trim()
    }
  }
  const provider = normalizeTtsProvider(providerRaw) ?? 'mimo'
  if (provider === 'mimo' && voiceId === '') voiceId = 'mimo_default'
  if (provider !== 'mimo' && voiceId.startsWith('mimo_')) voiceId = ''
  const num = (v: unknown): number | undefined => {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  const speedRaw = num(shot.speech_rate ?? profile?.speed ?? task.speech_rate)
  const pitchRaw = num(profile?.pitch)
  const stylePrompt = profile?.style_prompt ?? profile?.stylePrompt ?? task.style_prompt
  const language = shot.language ?? profile?.language ?? task.language
  return {
    provider,
    voiceId: voiceId || undefined,
    speed: speedRaw !== undefined ? Math.min(2, Math.max(0.5, speedRaw)) : undefined,
    pitch: pitchRaw !== undefined ? Math.min(12, Math.max(-12, pitchRaw)) : undefined,
    emotion: profile?.emotion,
    stylePrompt: typeof stylePrompt === 'string' && stylePrompt.trim() !== '' ? stylePrompt.trim() : undefined,
    language: typeof language === 'string' && language.trim() !== '' ? language.trim() : undefined,
  }
}

function ttsOptsFor(cfg: ResolvedVoiceConfig, text: string) {
  return {
    provider: cfg.provider,
    voiceId: cfg.voiceId,
    voice: cfg.voiceId,
    text,
    speed: cfg.speed,
    pitch: cfg.pitch,
    emotion: cfg.emotion,
    stylePrompt: cfg.stylePrompt,
    language: cfg.language,
    timeoutMs: 180_000,
  }
}

/**
 * 合成一镜的配音并落盘。
 *
 * 1.4.0 起走统一 TTS 层（MiMo / MiniMax / Edge）；`tp-` MiMo Key 由 tts-engine
 * 直连 `mimoBaseUrl(key)` 修复 401。多行台词（显式换行）按 pause_ms 拆段合成再拼。
 */
async function synthesizeShotVoice(task: DramaTask, shot: DramaShot, host: DramaHost): Promise<{ ok: boolean; error?: string; durationSec?: number }> {
  const text = String(shot.dialogue || '').trim()
  if (!text) return { ok: false, error: '本镜没有台词，跳过配音' }

  const cfg = resolveShotVoice(task, shot)
  const speaker = String(shot.dialogue_speaker || shot.characters?.[0] || '').trim()
  const dir = dramaDir(task.drama_id)
  const lines = text.split(/\r?\n+/).map(s => s.trim()).filter(Boolean)

  if (lines.length > 1) {
    // 多行台词：逐行合成 + 按 pause_ms 停顿拼接（单行不受影响，保持旧行为）
    const pauseMsRaw = Number(shot.pause_ms ?? task.pause_ms ?? 0)
    const pauseMs = Number.isFinite(pauseMsRaw) && pauseMsRaw > 0 ? pauseMsRaw : 0
    const tmpFiles: string[] = []
    const parts: Array<{ file: string; dur: number }> = []
    try {
      for (let i = 0; i < lines.length; i++) {
        const r = await synthesizeTts(host, ttsOptsFor(cfg, lines[i]!))
        if (!r.ok || !r.audio) {
          return { ok: false, error: `第 ${i + 1} 行 TTS 失败：${r.error || '未知错误'}` }
        }
        const ext = (r.mime || '').includes('wav') ? '.wav' : '.mp3'
        const f = join(dir, `voice-${shot.shot_index}-line-${i}${ext}`)
        writeFileSync(f, r.audio)
        tmpFiles.push(f)
        const probe = await probeMedia(f)
        const dur = probe.ok && probe.duration > 0 ? probe.duration : 0
        parts.push({ file: f, dur })
      }
      const mixParts: MixVoicePart[] = []
      let cursorMs = 0
      for (const part of parts) {
        mixParts.push({ file: part.file, delayMs: cursorMs })
        cursorMs += Math.round(part.dur * 1000) + pauseMs
      }
      const totalSec = Math.max(0.1, cursorMs / 1000)
      const outWav = join(dir, `voice-${shot.shot_index}.wav`)
      const mixed = await renderMixTrack({
        durationSec: totalSec,
        voice: mixParts,
        loudness: false,
        output: outWav,
        timeoutMs: 300_000,
      })
      if (!mixed.ok || !mixed.file) return { ok: false, error: mixed.error || '多行台词汇总失败' }
      if (shot.audio_file) {
        const old = dramaSubPath(task.drama_id, shot.audio_file)
        if (old && old !== outWav) { try { rmSync(old, { force: true }) } catch { /* ignore */ } }
      }
      shot.audio_file = basename(outWav)
      shot.voice_id = cfg.voiceId || undefined
      shot.voice_provider = cfg.provider
      shot.subtitle_words = undefined
      if (speaker) shot.dialogue_speaker = speaker
      return { ok: true, durationSec: totalSec }
    } finally {
      for (const f of tmpFiles) { try { rmSync(f, { force: true }) } catch { /* ignore */ } }
    }
  }

  const r = await synthesizeTts(host, ttsOptsFor(cfg, text))
  if (!r.ok || !r.audio) return { ok: false, error: r.error || 'TTS 失败' }
  const ext = (r.mime || '').includes('wav') ? '.wav' : '.mp3'
  const out = join(dir, `voice-${shot.shot_index}${ext}`)
  writeFileSync(out, r.audio)
  if (shot.audio_file) {
    const old = dramaSubPath(task.drama_id, shot.audio_file)
    if (old && old !== out) { try { rmSync(old, { force: true }) } catch { /* ignore */ } }
  }
  shot.audio_file = basename(out)
  shot.voice_id = r.voiceId || cfg.voiceId || undefined
  shot.voice_provider = cfg.provider
  shot.subtitle_words = r.words && r.words.length > 0
    ? r.words.map(w => ({ text: w.text, startMs: w.startMs, endMs: w.endMs }))
    : undefined
  if (speaker) shot.dialogue_speaker = speaker
  return { ok: true }
}

/**
 * 把逐镜配音 / 原生音轨 / 音效 / BGM 在混音总线上铺成一条音轨。
 *
 * 时间定位用**该镜在成片里的起始偏移**；BGM 循环铺满；人声侧链避让（sidechain
 * 支路已补到全片时长）；SFX 按 at 定位；对白按 audio_fx 套滤镜；末端两遍 loudnorm。
 * E1：keep_native_audio 为 true 时探测每镜是否有原声音轨（replace 用原声替 TTS，
 * mix 两者都留）。
 */
async function buildVoiceTrack(
  task: DramaTask,
  items: MergeItem[],
): Promise<{ ok: boolean; file?: string; error?: string; placed: number; skipped?: boolean; warnings?: string[]; totalDurationSec?: number; native?: number }> {
  const dir = dramaDir(task.drama_id)
  const probes = await Promise.all(items.map(async it => {
    const probe = await probeMedia(it.file)
    const dur = probe.ok && probe.duration > 0 ? Number(probe.duration.toFixed(2)) : await probeDurationSeconds(it.file)
    return { probe, dur }
  }))
  let total = 0
  const durations = probes.map(p => { total += p.dur; return p.dur })
  if (!(total > 0)) return { ok: false, error: '无法读取镜头时长，音轨合成中止', placed: 0 }

  const keepNative = task.keep_native_audio === true
  const nativeMode = task.native_audio_mode === 'mix' ? 'mix' : 'replace'
  const voiceParts: MixVoicePart[] = []
  const sfxParts: MixSfxPart[] = []
  const warnings: string[] = []
  let placed = 0
  let nativeCount = 0
  let cursor = 0

  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    const dur = durations[i]!
    const shot = it.shot
    const startMs = Math.round(cursor * 1000)
    let ttsFile: string | null = null
    const rel = shot?.audio_file
    if (rel) {
      const abs = dramaSubPath(task.drama_id, rel)
      if (abs && existsSync(abs) && statSync(abs).size > 0) ttsFile = abs
    }
    const hasNative = keepNative && probes[i]!.probe.ok && probes[i]!.probe.hasAudio
    if (hasNative) nativeCount++
    let useTts = ttsFile !== null
    if (keepNative && hasNative) {
      // 有原声的镜头：replace 模式用原声（丢 TTS）；mix 模式两者都混
      if (nativeMode === 'replace') useTts = false
      voiceParts.push({ file: it.file, delayMs: startMs })
    }
    if (useTts && ttsFile) {
      const fx = shot?.audio_fx && isAudioFx(shot.audio_fx) ? shot.audio_fx : undefined
      voiceParts.push({ file: ttsFile, delayMs: startMs, gain: 1, ...(fx ? { audioFx: fx } : {}) })
      placed++
    }
    for (const item of shot?.sfx ?? []) {
      if (!item || typeof item !== 'object') continue
      const type = String(item.type ?? '')
      if (!isSfxType(type)) { warnings.push(`镜头 ${it.shotIndex} 的音效类型「${type}」不支持，已跳过`); continue }
      const ensured = await ensureSfxFile(type)
      if (!ensured.ok || !ensured.file) { warnings.push(`镜头 ${it.shotIndex} 的音效 ${type} 生成失败：${ensured.error || '未知原因'}`); continue }
      const def = getSfxDefinition(type)!
      let atSec = 0
      if (item.at === 'end') atSec = Math.max(0, dur - def.durationSec)
      else if (typeof item.at === 'number' && Number.isFinite(item.at)) atSec = Math.min(dur, Math.max(0, item.at))
      const gainRaw = Number(item.gain)
      const gain = Number.isFinite(gainRaw) ? Math.min(4, Math.max(0, gainRaw)) : 1
      sfxParts.push({ file: ensured.file, delayMs: startMs + Math.round(atSec * 1000), gain })
    }
    cursor += dur
  }

  let bgm: { file: string; volume: number; loop: boolean; fadeIn?: number; fadeOut?: number; ducking?: number } | undefined
  const bgmRel = String(task.bgm_file || '')
  const bgmAbs = bgmRel ? dramaSubPath(task.drama_id, bgmRel) : null
  if (bgmAbs && existsSync(bgmAbs) && statSync(bgmAbs).size > 0) {
    const vol = Number(task.bgm_volume)
    bgm = {
      file: bgmAbs,
      volume: Number.isFinite(vol) && vol >= 0 ? Math.min(1, vol) : 0.4,
      loop: task.bgm_loop !== false,
      fadeIn: task.bgm_fade_in,
      fadeOut: task.bgm_fade_out,
      ducking: task.bgm_ducking === undefined ? 0.4 : task.bgm_ducking,
    }
  }

  if (voiceParts.length === 0 && sfxParts.length === 0 && !bgm) {
    return { ok: false, skipped: true, error: '没有可用的音源（无配音 / BGM / 音效）', placed: 0, warnings }
  }

  const out = join(dir, 'voice-track.m4a')
  const targetRaw = task.loudness_target
  const targetNum = Number(targetRaw)
  const loudnessTarget = targetRaw === undefined ? -14 : (Number.isFinite(targetNum) ? targetNum : -14)
  const mix = await renderMixTrack({
    durationSec: total,
    voice: voiceParts,
    sfx: sfxParts,
    bgm,
    loudnessTarget,
    output: out,
    timeoutMs: 600_000,
  })
  if (!mix.ok || !mix.file) {
    return { ok: false, error: mix.error || '音轨合成失败', placed, warnings, totalDurationSec: total, native: nativeCount }
  }
  return {
    ok: true,
    file: mix.file,
    placed,
    warnings,
    totalDurationSec: total,
    native: nativeCount,
  }
}

/** 配音铺轨 + 混入成片。返回可直接播放的成片路径。 */
async function muxVoiceIntoCut(task: DramaTask, videoFile: string, items: MergeItem[]): Promise<{ ok: boolean; file?: string; placed: number; error?: string; warnings?: string[] }> {
  const track = await buildVoiceTrack(task, items)
  if (!track.ok) return { ok: false, placed: 0, error: track.error, warnings: track.warnings }
  const dir = dramaDir(task.drama_id)
  const out = join(dir, 'final-voiced.mp4')
  const r = await ffmpeg([
    '-i', videoFile, '-i', track.file!,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-shortest', out,
  ], 600_000)
  if (!r.ok) return { ok: false, placed: track.placed, error: r.error || '配音混入失败', warnings: track.warnings }
  return { ok: true, file: out, placed: track.placed, warnings: track.warnings }
}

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

// ─── C5 字幕：样式模板 / 逐词卡拉 OK / 双语 ───────────────────────────────

interface StyledCue {
  start: number
  end: number
  text: string
  translation?: string
  words?: DramaSubtitleWord[]
  shotIndex?: number
}

export const SUBTITLE_STYLES: readonly SubtitleStyle[] = ['default', 'vertical', 'cinema', 'bilingual', 'karaoke'] as const

export function normalizeSubtitleStyle(value: unknown): SubtitleStyle {
  const v = String(value ?? '').trim().toLowerCase()
  return (SUBTITLE_STYLES as readonly string[]).includes(v) ? v as SubtitleStyle : 'default'
}

function fontFamilyFromFile(file: string): string {
  const lower = file.toLowerCase()
  if (lower.includes('wqy-zenhei')) return 'WenQuanYi Zen Hei'
  if (lower.includes('wqy-microhei')) return 'WenQuanYi Micro Hei'
  if (lower.includes('pingfang')) return 'PingFang SC'
  if (lower.includes('hiragino')) return 'Hiragino Sans GB'
  if (lower.includes('msyh')) return 'Microsoft YaHei'
  if (lower.includes('simhei')) return 'SimHei'
  if (lower.includes('simsun')) return 'SimSun'
  if (lower.includes('noto')) return 'Noto Sans CJK SC'
  return 'sans-serif'
}

function assTimeLocal(sec: number): string {
  const s = Math.max(0, sec)
  const hh = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = Math.floor(s % 60)
  const cs = Math.round((s - Math.floor(s)) * 100)
  return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(Math.min(99, cs)).padStart(2, '0')}`
}

function escapeAssLocal(t: string): string {
  return String(t)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N')
    .trim()
}

function escapeFilterPathLocal(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

function assScriptHeader(width: number, height: number, styleLine: string): string {
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n')
}

function charAdvance(ch: string): number {
  const c = ch.codePointAt(0) ?? 0
  const wide =
    (c >= 0x1100 && c <= 0x115f) ||
    c === 0x2329 || c === 0x232a ||
    (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe6f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6)
  if (wide) return 1
  if (c === 0x20 || c === 0x3000) return 0.3
  return 0.55
}

function estimateKaraokeTokens(text: string): Array<{ text: string; weight: number }> {
  const raw = String(text ?? '').replace(/\r?\n/g, ' ').trim()
  const tokens: Array<{ text: string; weight: number }> = []
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]!
    if (/\s/.test(ch)) {
      if (tokens.length > 0) tokens[tokens.length - 1]!.text += ch
      i++
      continue
    }
    if (/[A-Za-z0-9']/.test(ch)) {
      let j = i
      while (j < raw.length && /[A-Za-z0-9']/.test(raw[j]!)) j++
      const token = raw.slice(i, j)
      tokens.push({ text: token, weight: Array.from(token).reduce((sum, c) => sum + charAdvance(c), 0) })
      i = j
      continue
    }
    tokens.push({ text: ch, weight: charAdvance(ch) })
    i++
  }
  return tokens.length > 0 ? tokens : [{ text: raw || ' ', weight: 1 }]
}

function buildKaraokeEventText(cue: StyledCue, maxUnits: number): string {
  const durMs = Math.max(100, Math.round((cue.end - cue.start) * 1000))
  const totalCs = Math.max(1, Math.round(durMs / 10))
  const parts: string[] = []
  let widthUsed = 0
  const push = (display: string, tag: string, width: number) => {
    if (widthUsed > 0 && widthUsed + width > maxUnits) {
      parts.push('\\N')
      widthUsed = 0
    }
    parts.push(tag + display)
    widthUsed += width
  }
  if (cue.words && cue.words.length > 0) {
    // 有词级时间戳：按词起止做 \kf，词间空隙用 \k 占位
    let cursorMs = 0
    for (const w of cue.words) {
      const ws = Math.min(durMs, Math.max(cursorMs, Math.round(w.startMs)))
      const we = Math.min(durMs, Math.max(ws + 1, Math.round(w.endMs)))
      const gapCs = Math.round((ws - cursorMs) / 10)
      if (gapCs >= 1) parts.push(`{\\k${gapCs}}`)
      const durCs = Math.max(1, Math.round((we - ws) / 10))
      const display = escapeAssLocal(w.text)
      const width = Array.from(String(w.text).replace(/\s/g, '')).reduce((sum, c) => sum + charAdvance(c), 0) || 0.5
      push(display, `{\\kf${durCs}}`, width)
      cursorMs = we
      if (cursorMs >= durMs) break
    }
    const tailCs = Math.round((durMs - cursorMs) / 10)
    if (tailCs >= 1) parts.push(`{\\k${tailCs}}`)
    return parts.join('')
  }
  // 无词级时间戳：按字数/字宽比例估算
  const tokens = estimateKaraokeTokens(cue.text)
  const totalWeight = tokens.reduce((sum, t) => sum + t.weight, 0) || 1
  let usedCs = 0
  tokens.forEach((t, i) => {
    let cs = Math.max(1, Math.round((t.weight / totalWeight) * totalCs))
    if (i === tokens.length - 1) cs = Math.max(1, totalCs - usedCs)
    if (usedCs + cs > totalCs) cs = Math.max(1, totalCs - usedCs)
    usedCs += cs
    push(escapeAssLocal(t.text), `{\\kf${cs}}`, t.weight)
  })
  return parts.join('')
}

function verticalAssText(text: string, height: number, fontSize: number): string {
  const chars = Array.from(String(text ?? '').replace(/\s+/g, ''))
  if (chars.length === 0) return ''
  const maxPerCol = Math.max(4, Math.floor((height * 0.55) / fontSize))
  const chunks: string[][] = []
  for (let i = 0; i < chars.length; i += maxPerCol) chunks.push(chars.slice(i, i + maxPerCol))
  const maxLen = Math.max(...chunks.map(c => c.length))
  const lines: string[] = []
  for (let r = 0; r < maxLen; r++) {
    lines.push(chunks.map(c => c[r] ?? '　').join(' '))
  }
  return escapeAssLocal(lines.join('\n'))
}

/**
 * 按样式模板生成 ASS 字幕。default 保持与 ffmpeg.ts buildAss 完全一致；
 * vertical / cinema / bilingual / karaoke 输出各自的样式与标签。
 */
export function buildStyledAss(
  cues: StyledCue[],
  opts: { width: number; height: number; fontName: string; style: SubtitleStyle },
): string {
  const { width, height, fontName, style } = opts
  if (style === 'default') {
    return buildAss(cues.map(c => ({ start: c.start, end: c.end, text: c.text })), { width, height, fontName })
  }
  const outline = Math.max(1, Math.round(height * 0.004))
  const marginV = Math.max(18, Math.round(height * 0.055))
  const baseFont = Math.max(18, Math.round(height * 0.058))
  const usable = Math.max(200, width - 80)

  if (style === 'vertical') {
    const fontSize = Math.max(18, Math.round(height * 0.036))
    const maxUnits = Math.max(6, Math.floor((height * 0.55) / fontSize))
    const styleLine = `Style: Vertical,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,1,0,0,0,100,100,0,0,1,${outline},0,5,40,40,40,1`
    const events = cues
      .filter(c => String(c.text ?? '').trim() !== '')
      .map(c => {
        const v = verticalAssText(c.text, height, fontSize)
        return `Dialogue: 0,${assTimeLocal(c.start)},${assTimeLocal(c.end)},Vertical,,0,0,0,,${v}`
      })
      .join('\n')
    return `${assScriptHeader(width, height, styleLine)}\n${events}\n`
  }

  if (style === 'cinema') {
    const fontSize = Math.max(18, Math.round(height * 0.045))
    const margin = Math.max(16, Math.round(height * 0.05))
    const maxUnits = Math.max(8, Math.floor((width - 120) / fontSize))
    const styleLine = `Style: Cinema,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00101010,&H90000000,0,0,0,0,100,100,1.2,0,1,${outline + 1},1,2,60,60,${margin},1`
    const events = cues
      .filter(c => String(c.text ?? '').trim() !== '')
      .map(c => {
        const wrapped = wrapForAss(c.text, maxUnits).split('\n').map(escapeAssLocal).join('\\N')
        return `Dialogue: 0,${assTimeLocal(c.start)},${assTimeLocal(c.end)},Cinema,,0,0,0,,{\\fad(180,180)}${wrapped}`
      })
      .join('\n')
    return `${assScriptHeader(width, height, styleLine)}\n${events}\n`
  }

  if (style === 'bilingual') {
    const maxUnits = Math.max(8, Math.floor(usable / baseFont))
    const smaller = Math.max(12, Math.round(baseFont * 0.72))
    const styleLine = `Style: Default,${fontName},${baseFont},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,${outline},0,2,40,40,${marginV},1`
    const events = cues
      .filter(c => String(c.text ?? '').trim() !== '')
      .map(c => {
        const main = wrapForAss(c.text, maxUnits).split('\n').map(escapeAssLocal).join('\\N')
        let body = main
        if (c.translation && c.translation.trim() !== '') {
          const trans = wrapForAss(c.translation, maxUnits).split('\n').map(escapeAssLocal).join('\\N')
          body += `\\N{\\fs${smaller}}${trans}`
        }
        return `Dialogue: 0,${assTimeLocal(c.start)},${assTimeLocal(c.end)},Default,,0,0,0,,${body}`
      })
      .join('\n')
    return `${assScriptHeader(width, height, styleLine)}\n${events}\n`
  }

  // karaoke
  const maxUnits = Math.max(8, Math.floor(usable / baseFont))
  const styleLine = `Style: Karaoke,${fontName},${baseFont},&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,${outline},0,2,40,40,${marginV},1`
  const events = cues
    .filter(c => String(c.text ?? '').trim() !== '')
    .map(c => `Dialogue: 0,${assTimeLocal(c.start)},${assTimeLocal(c.end)},Karaoke,,0,0,0,,${buildKaraokeEventText(c, maxUnits)}`)
    .join('\n')
  return `${assScriptHeader(width, height, styleLine)}\n${events}\n`
}

async function burnStyledAss(input: string, assText: string, output: string, assPath: string): Promise<{ ok: boolean; error?: string }> {
  try {
    writeFileSync(assPath, assText, 'utf8')
  } catch (e) {
    return { ok: false, error: `无法写入字幕文件：${String(e)}` }
  }
  const r = await ffmpeg([
    '-i', input,
    '-vf', `subtitles=${escapeFilterPathLocal(assPath)}`,
    '-c:a', 'copy',
    output,
  ], 1_800_000)
  return r.ok ? { ok: true } : { ok: false, error: r.error || '字幕烧录失败' }
}

/** 从任务与镜头收集字幕 cue（含词级时间戳、句末留白与译文）。 */
async function buildSubtitleCues(task: DramaTask, items: MergeItem[], style: SubtitleStyle = 'default'): Promise<StyledCue[]> {
  const cues: StyledCue[] = []
  const lang = task.translate_lang || Object.keys(task.translations ?? {})[0] || 'en'
  const karaoke = style === 'karaoke'
  let cursor = 0
  for (const it of items) {
    const dur = await probeDurationSeconds(it.file)
    const shot = it.shot
    const text = String(shot?.dialogue ?? '').trim()
    if (text) {
      const audioRel = shot?.audio_file
      const audioAbs = audioRel ? dramaSubPath(task.drama_id, audioRel) : null
      const audioDur = audioAbs && existsSync(audioAbs) ? await probeDurationSeconds(audioAbs) : 0
      const tailRaw = Number(shot?.reaction_tail ?? task.reaction_tail ?? 0)
      const tail = Number.isFinite(tailRaw) && tailRaw > 0 ? Math.min(10, tailRaw) : 0
      const span = audioDur > 0 ? Math.min(audioDur + tail, dur) : dur
      // 卡拉 OK 的字级时间戳相对配音起点（=镜头起点），cue 不能提前 0.2s 否则整句高亮偏晚
      const start = cursor + (karaoke ? 0 : Math.min(0.2, Math.max(0, dur - 0.1)))
      let end: number
      if (karaoke) {
        end = Math.min(cursor + dur, Math.max(cursor + 0.3, cursor + span))
      } else {
        end = Math.max(cursor + 1.2, cursor + span - 0.2)
        end = Math.min(cursor + dur, Math.max(start + 0.2, end))
      }
      const translation = shot ? task.translations?.[lang]?.[String(shot.shot_index)] : undefined
      cues.push({
        start,
        end,
        text,
        ...(translation ? { translation } : {}),
        ...(shot?.subtitle_words && shot.subtitle_words.length > 0 ? { words: shot.subtitle_words } : {}),
        ...(shot ? { shotIndex: shot.shot_index } : {}),
      })
    }
    cursor += dur
  }
  return cues
}

/**
 * Merge the shots that passed review into a final cut.
 *
 * 默认只拼接 approved 的镜头；未通过镜头会以可读清单返回，而不是被悄悄跳过。
 * Subtitles are opt-in and come from each shot's dialogue.
 */
async function mergeDrama(task: DramaTask, opts: {
  subtitles?: boolean; reencode?: boolean; include_unreviewed?: boolean
  /** T4 画面修复链：默认全 off，不传就完全走 1.1.8 的老路。 */
  fix?: PictureFixOptions
}): Promise<{
  ok: boolean; file?: string; duration?: number; mode?: string; shots?: number; error?: string
  /** 实际混进成片的配音镜数。 */
  voiced?: number
  /** 配音混入失败时的说明（画面仍会正常交付）。 */
  voice_warning?: string
  /** T4 修复链报告（请求了 fix 才带）。 */
  fix?: PictureFixReport
  /** T4 修复没跑成/全被跳过时的说明（成片仍按原样交付）。 */
  fix_warning?: string
  /** T3 字幕交付包（有字幕时才有）。 */
  subtitles?: { srt: string; ass: string; vtt: string }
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

  // ── 画面修复链（T4）──
  // 默认全关：不传 fix 就一个多余的编码都不多跑，行为与 1.1.8 逐字一致。
  // 修复是**增强项**，任何一步没跑成都不拦成片 —— 只把原因带回去给人看。
  let currentFile = outFile
  let fixReport: PictureFixReport | undefined
  let fixWarning: string | undefined
  if (hasPictureFix(opts.fix)) {
    const fixedFile = join(dir, 'final-fixed.mp4')
    fixReport = await applyPictureFixes(outFile, fixedFile, opts.fix)
    if (fixReport.ok && fixReport.file !== undefined) {
      currentFile = fixReport.file
    } else if (!fixReport.ok) {
      fixWarning = `画面修复未生效：${fixReport.error || '未知原因'}（成片已按原样交付）`
    } else {
      // 全部被跳过（缺滤镜 / detect 失败）：如实告知，绝不静默
      fixWarning = `画面修复全部跳过：${fixReport.skipped.map(s => `${s.item}（${s.reason}）`).join('；')}`
    }
  }

  // ── 配音 / 混音总线（C1 + E1）──
  // 有配音 / BGM / 原生音轨就先铺轨混进去（混在修复后的 currentFile 上，别把修复结果丢了）；
  // 混不进去**不卡成片**，但必须把原因带回去给人看，静默交付无声音的成片才是最坏的结果。
  let voiced = 0
  let voiceWarning: string | undefined
  const bgmAbsForMix = task.bgm_file ? dramaSubPath(task.drama_id, task.bgm_file) : null
  const hasBgm = Boolean(bgmAbsForMix && existsSync(bgmAbsForMix) && statSync(bgmAbsForMix).size > 0)
  let needMix = items.some(i => Boolean(i.shot?.audio_file)) || hasBgm
  if (!needMix && task.keep_native_audio === true) {
    for (const it of items) {
      const p = await probeMedia(it.file)
      if (p.ok && p.hasAudio) { needMix = true; break }
    }
  }
  if (needMix) {
    const v = await muxVoiceIntoCut(task, currentFile, items)
    if (v.ok && v.file) {
      currentFile = v.file
      voiced = v.placed
      if (v.warnings && v.warnings.length > 0) voiceWarning = `混音提示：${v.warnings.join('；')}`
    } else if (v.error && !/没有可用的音源/.test(v.error)) {
      voiceWarning = `配音混入失败：${v.error || '未知原因'}（画面已正常合成）`
    }
  }

  if (opts.subtitles) {
    if (!ff.font) {
      updateTask(task, { status: 'paused_video', message: '缺中文字体，未烧字幕' })
      return { ok: false, error: `缺少中文字体，无法烧录字幕。${ff.hint}`, report }
    }
    const style = normalizeSubtitleStyle(task.subtitle_style)
    const cues = await buildSubtitleCues(task, items, style)
    if (cues.length > 0) {
      // T3 字幕交付包：SRT / VTT / ASS 三份一起落盘（只在真有字幕时生成）
      const srtCues = cues.map(c => ({
        start: c.start,
        end: c.end,
        text: style === 'bilingual' && c.translation ? `${c.text}\n${c.translation}` : c.text,
      }))
      const srtText = buildSrt(srtCues)
      writeFileSync(join(dir, 'final.srt'), srtText, 'utf8')
      writeFileSync(join(dir, 'final.vtt'), srtToVtt(srtText), 'utf8')
      const subProbeInput = await probeMedia(currentFile)
      const width = subProbeInput.width || 1280
      const height = subProbeInput.height || 720
      const fontName = fontFamilyFromFile(ff.font)
      // 样式模板（C5）：default 与官方 buildAss 逐字一致；其余样式由 buildStyledAss 生成
      const assText = buildStyledAss(cues, { width, height, fontName, style })
      const subOut = join(dir, 'final-subbed.mp4')
      const burned = await burnStyledAss(currentFile, assText, subOut, join(dir, 'final.ass'))
      if (!burned.ok) {
        updateTask(task, { status: 'paused_video', message: '字幕烧录失败' })
        return { ok: false, error: `字幕烧录失败：${burned.error}`, report }
      }
      const probe = await probeMedia(subOut)
      updateTask(task, { status: 'completed', message: `成片已生成（含字幕，${items.length} 镜${voiced > 0 ? `，${voiced} 镜配音` : ''}）` })
      return {
        ok: true, file: subOut, duration: probe.duration, mode: res.mode, shots: items.length,
        voiced, voice_warning: voiceWarning,
        subtitles: { srt: 'final.srt', ass: 'final.ass', vtt: 'final.vtt' },
        fix: fixReport, fix_warning: fixWarning,
        report,
      }
    } else {
      // 要了字幕却一句台词都没有：**一个文件都不留**，顺手清掉上一次合成留下的
      // 交付物 —— 目录里躺着一份旧 final.srt 而本次响应说「没有字幕」，迟早有人
      // 按文件名去下载，拿到的是过期内容。
      for (const stale of ['final.srt', 'final.ass', 'final.vtt']) {
        try { rmSync(join(dir, stale), { force: true }) } catch { /* ignore */ }
      }
    }
  }

  const probe = await probeMedia(currentFile)
  updateTask(task, { status: 'completed', message: `成片已生成（${items.length} 镜${voiced > 0 ? `，${voiced} 镜配音` : ''}）` })
  return {
    ok: true, file: currentFile, duration: probe.duration, mode: res.mode, shots: items.length,
    voiced, voice_warning: voiceWarning,
    fix: fixReport, fix_warning: fixWarning,
    report,
  }
}

/**
 * Restrict a media request to files inside a drama's own directory.
 *
 * 1.2.0 起支持**一层或多层子目录**（`delivery/cover-9x16.jpg` 投稿包）：
 * 穿越防护交给 `containedPath` 逐段校验（拒绝 `..` / `.` / 空段 / 越界），
 * 与旧的 basename-only 写法等价安全 —— 单段文件名的解析结果完全不变。
 */
export function resolveDramaMedia(dramaId: string, filename: string): string | null {
  if (!dramaId || !filename) return null
  const dir = resolve(dramaDir(dramaId))
  const segments = filename.split('/').filter(s => s !== '')
  if (segments.length === 0) return null
  const candidate = containedPath(dir, ...segments)
  if (candidate === null) return null
  try {
    return existsSync(candidate) && statSync(candidate).isFile() ? candidate : null
  } catch {
    return null
  }
}

// ─── 创作文档解析（P0-3：绑定项目）────────────────────────────────────────
//
// 【为什么解析而不是另存一份】创作文档是真相。插件自己跑出来的分镜只是「未绑定
// 项目时的临时方案」，一旦绑定，所有提示词都必须回到创作者写下的那几行字上；
// 插件再生成一份自己的分镜，只会在两份不一致时让人不知道该信哪一份。

/** 分镜块标题：`## SHOT-EP001-001 · 门外停步`。 */
const SHOT_HEADING_RE = /^##[ \t]+(SHOT-[A-Za-z0-9-]+)(?:[ \t]*·[ \t]*(.*))?$/
/** 视频提示词块标题：`## MOTION-EP001-001 · 中文名`，与 SHOT 同尾号。 */
const MOTION_HEADING_RE = /^##[ \t]+(MOTION-[A-Za-z0-9-]+)(?:[ \t]*·[ \t]*(.*))?$/
/** 固定 bullet：`- 来源：EP001-SC001`。标签到第一个中/英文冒号为止。 */
const FIELD_RE = /^[-*+][ \t]*([^：:\n]+?)[：:][ \t]*(.*)$/
/**
 * 连续性锁行。与 `creator_markdown_check.py` 的 LOCK_RE 保持同一语法：
 * 少一个括号就解析不出来，而解析不出来的锁等于没锁 —— 所以这里宁可报错也不猜。
 */
const LOCK_RE = /^[ \t]*[-*+][ \t]*连续性锁：(LOCK-[A-Za-z0-9-]+)《([^》\n]+)》（镜头：([^；）\n]+)(?:；图片提示词项：([^；）\n]+))?）[ \t]*·[ \t]*锁面：(.+)$/

/** 一条连续性锁。 */
interface ContinuityLock {
  id: string
  /** 中文名称（`《…》` 里的内容）。 */
  name: string
  /** `全集` 或 SHOT id 列表；两者不混写（校验脚本同口径）。 */
  scope: string[]
  /** 被逐字带走的最小名词短语。 */
  face: string
}

/** 把 Markdown 切成 `## <ID>` 段落，段体原样保留。 */
function splitIdSections(md: string, re: RegExp): Array<{ id: string; title: string; body: string }> {
  const lines = String(md || '').split(/\r?\n/)
  const out: Array<{ id: string; title: string; body: string }> = []
  let cur: { id: string; title: string; body: string } | null = null
  for (const line of lines) {
    const m = re.exec(line)
    if (m) {
      if (cur) out.push(cur)
      cur = { id: m[1], title: (m[2] || '').trim(), body: '' }
      continue
    }
    if (cur) cur.body += (cur.body === '' ? '' : '\n') + line
  }
  if (cur) out.push(cur)
  // 段体首尾空行去掉，方便后面逐行比对
  return out.map(s => ({ ...s, body: s.body.replace(/^\n+|\n+$/g, '') }))
}

/** 从段体里取 `### <名字>` 小节正文；找不到返回 ''。 */
function subSection(body: string, name: string): string {
  const lines = body.split('\n')
  let hit = false
  const out: string[] = []
  for (const line of lines) {
    const h = /^###\s+(.*)$/.exec(line)
    if (h) {
      if (hit) break
      if (h[1].trim() === name) { hit = true; continue }
      continue
    }
    if (hit) out.push(line)
  }
  if (!hit) return ''
  // 可复制正文是 Markdown 引用块（每行以 `>` 开头），剥掉后才是送进模型的原话
  return out.join('\n').split('\n').map(l => l.replace(/^>\s?/, '')).join('\n').trim()
}

/** 段体里的固定 bullet 表；同时返回「我们不认识的字段」的原文。 */
function parseFields(body: string): { fields: Record<string, string>; unknown: Record<string, string> } {
  const known = new Set([
    '来源', '时长', '目的', '景别/机位', '起点', '唯一动作', '终点', '声音',
    '图片提示词项', '输入参考图', '视觉依据', '分镜', '生成方式', '静态视觉锚点',
    '状态链', '对白', '台词', '画面', '运镜', '转场',
  ])
  const fields: Record<string, string> = {}
  const unknown: Record<string, string> = {}
  for (const line of body.split('\n')) {
    const m = FIELD_RE.exec(line)
    if (!m) continue
    const key = m[1].trim()
    const value = m[2].trim()
    if (known.has(key)) fields[key] = value
    else unknown[key] = value
  }
  return { fields, unknown }
}

/** `4s` / `4 秒` / `4.5` → 4 / 4 / 4.5；认不出返回 undefined。 */
function parseDurationSeconds(text: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(?:s\b|sec\b|秒)?/i.exec(String(text || ''))
  if (!m) return undefined
  const v = Number(m[1])
  return isFinite(v) && v > 0 ? v : undefined
}

/** 把 `### 冻结关键帧提示词` 之后的引用块正文抽出来（没有小节标题时退回整段）。 */
function keyframeBody(body: string): string {
  const named = subSection(body, '冻结关键帧提示词')
  if (named) return named
  // 老文档可能没写小节标题，直接给整段；引用块照样剥掉
  return body.split('\n').map(l => l.replace(/^>\s?/, '')).join('\n').trim()
}

/**
 * 解析《分镜.md》。
 *
 * 认识的字段进结构化槽位，不认识的字段整条进 `raw` —— 解析器的职责是**搬运**，
 * 不是替创作者删稿。
 */
export function parseStoryboardMarkdown(md: string): { shots: DramaShot[]; notes: string[] } {
  const text = String(md || '')
  const sections = splitIdSections(text, SHOT_HEADING_RE)

  // 首个 `## SHOT-` 之前的文档级 bullet（例如 `- 未拍场次：SC002（理由：…）`）也是
  // 创作者写下的内容，解析器不能因为它不在镜头块里就丢掉。
  const notes: string[] = []
  const firstShotAt = text.search(/^[ \t]*##[ \t]+SHOT-[A-Za-z0-9-]+/m)
  const head = firstShotAt >= 0 ? text.slice(0, firstShotAt) : ''
  for (const line of head.split(/\r?\n/)) {
    if (FIELD_RE.test(line)) notes.push(line.trim())
  }

  const shots: DramaShot[] = sections.map((sec, idx) => {
    const { fields, unknown } = parseFields(sec.body)
    const visualRaw = fields['视觉依据'] || ''
    const visual_refs = visualRaw
      .split('；').map(s => s.trim()).filter(Boolean)
    // 「视觉依据」就是这一格画面的人物清单；配音要按人分声，这里先给它一个来源
    const characters = visual_refs
      .filter(r => r.startsWith('人物「') || r.includes('·人物「'))
      .map(r => /人物「([^」]+)」/.exec(r)?.[1] || '')
      .filter(Boolean)

    const sceneDesc = fields['画面'] || sec.title || ''
    const shot: DramaShot = {
      shot_index: idx + 1,
      scene_desc: sceneDesc,
      characters,
      action: fields['唯一动作'] || '',
      camera: fields['景别/机位'] || '',
      camera_movement: { type: '', intent: fields['景别/机位'] || '' },
      // 分镜文档没有独立的对白字段；有就用，没有就留空 —— 绝不拿「声音」估时
      // 依据去当字幕烧进成片，那会把 `…4s，说完留 0.5s 反应` 这种话烧到画面上。
      dialogue: fields['对白'] || fields['台词'] || undefined,
      prompt_en: '',
      transition: { type: '', description: '' },
      shot_id: sec.id,
      source_scene: fields['来源'] || undefined,
      duration_sec: parseDurationSeconds(fields['时长']),
      start_state: fields['起点'] || undefined,
      end_state: fields['终点'] || undefined,
      keyframe_prompt: keyframeBody(sec.body) || undefined,
      visual_refs: visual_refs.length > 0 ? visual_refs : undefined,
      raw: Object.keys(unknown).length > 0 ? unknown : undefined,
    }
    return shot
  })

  return { shots, notes }
}

/** 解析《视觉设定.md》里的连续性锁。解析失败的行原样留档，不静默吞掉。 */
export function parseContinuityLocks(md: string): { locks: ContinuityLock[]; broken: string[] } {
  const locks: ContinuityLock[] = []
  const broken: string[] = []
  for (const line of String(md || '').split(/\r?\n/)) {
    if (!/连续性锁[：:]/.test(line)) continue
    const m = LOCK_RE.exec(line.trim())
    if (!m) { broken.push(line.trim()); continue }
    const scopeRaw = m[3].trim()
    locks.push({
      id: m[1],
      name: m[2],
      scope: scopeRaw === '全集' ? ['全集'] : scopeRaw.split('、').map(s => s.trim()).filter(Boolean),
      face: m[5].trim(),
    })
  }
  return { locks, broken }
}

/**
 * 解析《视频提示词.md》的 `MOTION-...` → 可复制正文。
 *
 * 键用**尾号**（`EP001-001`）而不是完整 ID：`SHOT-` 与 `MOTION-` 前缀不同但
 * 指向同一镜，用尾号对齐就不必在两处各存一份 ID 映射。
 */
export function parseVideoMotionPrompts(md: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const sec of splitIdSections(String(md || ''), MOTION_HEADING_RE)) {
    const body = subSection(sec.body, '可复制提示词')
    if (body) out[sec.id.replace(/^MOTION-/, '')] = body
  }
  return out
}

/** 从 `<项目>/short-drama.json` 读出我们真正要用的那一项。 */
function readProjectConfig(absDir: string, root: string): { aspect_ratio?: string; title?: string } {
  // 配置在项目根、集目录在 `剧集/EP001`：从集目录往上找，最多找到白名单根
  let dir = absDir
  for (let i = 0; i < 6; i++) {
    const p = join(dir, 'short-drama.json')
    if (existsSync(p)) {
      try {
        const cfg = JSON.parse(readFileSync(p, 'utf8')) as any
        const ratio = String(cfg?.format?.aspect_ratio || '').trim()
        const title = String(cfg?.title || '').trim()
        return { aspect_ratio: ratio || undefined, title: title || undefined }
      } catch {
        return {}   // 配置坏了不阻断绑定：分镜本身才是生成要用的东西
      }
    }
    if (dir === root || dir === resolve(dir, '..')) break
    dir = resolve(dir, '..')
  }
  return {}
}

// ─── 项目候选扫描（P0-3）──────────────────────────────────────────────────

/** 一次扫描最多访问多少个目录，避免在超大工作区里把请求拖死。 */
const PROJECT_SCAN_BUDGET = 4000

export interface DramaProjectCandidate {
  /** 白名单根（绝对路径）。 */
  root: string
  /** 项目目录（相对 root，如 `娜娜的餐厅-短剧/剧集/EP001`）。 */
  dir: string
  /** 展示名：优先 `short-drama.json` 的 title，否则目录名。 */
  name: string
  /** 有没有《分镜.md》—— 没有它这个目录还不能投产。 */
  has_storyboard: boolean
  /** 有没有 `short-drama.json`（可能在上层项目根）。 */
  has_config: boolean
  aspect_ratio?: string
}

/**
 * 扫出可绑定的短剧项目目录。
 *
 * 【为什么不只扫 DSH 工作区注册表】真实项目的两个根（`文学小说创作区`、
 * `dsh2-作品区`）都没登记成 DSH 工作区，只扫注册表会一个都列不出来。白名单的
 * 真正职责是**挡住越界**（`evaluateStoryRoot`），所以这里用 HOME + 工作区作为
 * 扫描起点，每个起点仍先过一遍白名单。
 */
export function listDramaProjects(): DramaProjectCandidate[] {
  const roots = new Set<string>()
  try { if (process.env.HOME) roots.add(resolve(process.env.HOME)) } catch { /* ignore */ }
  try { if (process.env.DSH_HOME) roots.add(resolve(process.env.DSH_HOME)) } catch { /* ignore */ }
  try { for (const w of listDshWorkspaces(process.env.DSH_HOME)) roots.add(resolve(w.path)) } catch { /* ignore */ }

  const out: DramaProjectCandidate[] = []
  let budget = PROJECT_SCAN_BUDGET

  for (const root of roots) {
    const gate = evaluateStoryRoot(root, {
      platform: process.platform, env: process.env, homeDir: safeHomedir(),
      workspaces: [...roots],
    })
    if (!gate.ok) continue

    // BFS：只往下走，遇到候选目录照样继续往下（`剧集/EP001` 还能有子集）
    const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: root, rel: '', depth: 0 }]
    while (queue.length > 0 && budget > 0) {
      const node = queue.shift()!
      let entries: string[] = []
      try { entries = readdirSync(node.abs) } catch { continue }
      const files = new Set(entries)
      const isCandidate = files.has('分镜.md') || files.has('short-drama.json')
      if (isCandidate && node.rel !== '') {
        budget--
        const cfg = readProjectConfig(node.abs, root)
        out.push({
          root,
          dir: node.rel,
          name: cfg.title ? `${cfg.title} · ${basename(node.rel)}` : basename(node.rel),
          has_storyboard: files.has('分镜.md'),
          has_config: files.has('short-drama.json') || cfg.aspect_ratio !== undefined,
          aspect_ratio: cfg.aspect_ratio,
        })
      }
      if (node.depth >= 3) continue
      for (const name of entries) {
        if (name.startsWith('.') || SKIP_PROJECT_DIRS.has(name)) continue
        const abs = join(node.abs, name)
        try { if (!statSync(abs).isDirectory()) continue } catch { continue }
        if (budget <= 0) break
        queue.push({ abs, rel: node.rel === '' ? name : `${node.rel}/${name}`, depth: node.depth + 1 })
      }
    }
  }

  // 同一目录可能被 HOME 与工作区各扫一次（`/dsh` 下还有 `/root` 的镜像），
  // 按**绝对路径**去重：按 root+dir 去重会把同一个项目列两遍，用户会以为有两个
  const seen = new Set<string>()
  return out.filter(c => {
    const key = resolve(c.root, c.dir)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).sort((a, b) => (Number(b.has_storyboard) - Number(a.has_storyboard)) || a.dir.localeCompare(b.dir))
}

function safeHomedir(): string {
  return process.env.HOME || ''
}

/** 扫描时跳过的目录（与 ohstory-fs 的 SKIP_DIRS 同口径，另加短剧自己的产物目录）。 */
const SKIP_PROJECT_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'lib', '制作成果', '交付', '审查'])



// ─── T2：成片来源选择（出厂预检 / 归一化的输入）────────────────────────────

/**
 * 选一个「当前成片」做规格检查或归一化的源。
 *
 * 【为什么按 mtime 而不是写死 final.mp4】合成带字幕时产出的是 final-subbed.mp4，
 * 归一化之后又多出 final-normalized.mp4 —— 写死一个名字会检查到上一次的旧文件。
 * 默认取候选中**最新**的那个；显式传 file 时只在白名单里找（任意文件名一律
 * 不认，防止拿 spec-report.json 当视频去转码）。
 *
 * `skipNormalized`（归一化路由专用）：输出文件自己不能当源 —— 实测第二次点
 * 「归一化」时 mtime 最新的正是 final-normalized.mp4，ffmpeg 会以
 * 「Output same as Input」拒绝原地改写。归一化的源永远是**原始成片**。
 */
function resolveSpecSource(
  task: DramaTask,
  wanted?: unknown,
  opts: { skipNormalized?: boolean } = {},
): { name: string; abs: string } | null {
  const dir = dramaDir(task.drama_id)
  const all = ['final-normalized.mp4', 'final-subbed.mp4', 'final.mp4']
  const name = typeof wanted === 'string' ? wanted.trim() : ''
  // 显式指定永远按全量白名单找；只有「默认挑最新」时才排除输出文件
  const names = name !== ''
    ? all.filter(c => c === name)
    : all.filter(c => !(opts.skipNormalized === true && c === 'final-normalized.mp4'))
  let best: { name: string; abs: string; mtime: number } | null = null
  for (const n of names) {
    const abs = join(dir, n)
    try {
      if (!existsSync(abs)) continue
      const st = statSync(abs)
      if (!st.isFile() || st.size <= 0) continue
      if (best === null || st.mtimeMs > best.mtime) best = { name: n, abs, mtime: st.mtimeMs }
    } catch {
      // 单个候选 stat 失败不影响其余候选
    }
  }
  return best === null ? null : { name: best.name, abs: best.abs }
}

// ─── T3：投稿包（封面 + 发布文案，1.2.0）───────────────────────────────────

/** 投稿包里的一张封面。 */
interface DeliveryCover {
  name: string
  url: string
  bytes: number
  /** 标题是否真的叠上去了（缺字体 / 叠字失败时为 false，图仍会交付）。 */
  title_drawn: boolean
}

/** 发布文案（结构化返回 + 落盘 publish-copy.txt）。 */
interface DeliveryCopy {
  file: string
  url: string
  /** model = 文本模型生成；template = 模型不可用时的模板降级（绝不阻塞）。 */
  source: 'model' | 'template'
  titles: string[]
  summary: string
  hashtags: string[]
}

/**
 * 多平台投稿文案（1.3.0 W2-B）。
 *
 * `platform` 用稳定 id（与 crop-engine 的 PlatformProfile.id 对齐，方便同一份
 * 成片裁出来的规格和文案对应上）；tags 统一带 `#` 前缀，方便直接粘贴。
 */
export interface PlatformCopy {
  platform: string
  title: string
  description: string
  tags: string[]
  /** 平台注意点 / 被程序截断补齐的记录（可选）。 */
  notes?: string[]
}

/** 一个投稿平台及其文案硬约束（保守档）。 */
export interface PublishPlatform {
  id: string
  name: string
  /** 标题字数上限（按 Unicode 码点计，中文/emoji 都算 1 个字）。 */
  titleMax: number
  /** 简介/描述字数上限（保守档，避免平台截断）。 */
  descMax: number
  tagMin: number
  tagMax: number
  note: string
}

/**
 * 投稿平台清单。
 *
 * 【数值来源】平台规则会变，下面是人工核对过的**通用保守档**（2026-12 周期
 * 调研后按「宁短勿长」取整：小红书标题≤20、B站≤80、YouTube≤100 等），
 * 运行时不联网校验；发布前请以各平台创作者后台最新规则为准。
 * 标题/简介由模型生成后再经 fitPlatformCopy 强制过一遍上限，超了按标点截断
 * 并在 notes 写明，绝不静默丢字。
 */
export const PUBLISH_PLATFORMS: readonly PublishPlatform[] = [
  { id: 'douyin', name: '抖音', titleMax: 30, descMax: 300, tagMin: 3, tagMax: 5, note: '话题 3~5 个，标题短促有钩子' },
  { id: 'kuaishou', name: '快手', titleMax: 30, descMax: 300, tagMin: 3, tagMax: 5, note: '口语化、接地气，话题 3~5 个' },
  { id: 'wechat-channels', name: '视频号', titleMax: 20, descMax: 300, tagMin: 3, tagMax: 5, note: '标题宜短（20 字内），描述可带剧情摘要' },
  { id: 'xiaohongshu', name: '小红书', titleMax: 20, descMax: 500, tagMin: 5, tagMax: 10, note: '标题≤20 字；话题 5~10 个，带情绪/场景关键词' },
  { id: 'bilibili', name: 'B站', titleMax: 80, descMax: 500, tagMin: 5, tagMax: 10, note: '标题≤80 字；简介可写看点，话题 5~10 个' },
  { id: 'xigua', name: '西瓜视频', titleMax: 30, descMax: 300, tagMin: 3, tagMax: 5, note: '标题 30 字内、信息明确，话题 3~5 个' },
  { id: 'youtube', name: 'YouTube', titleMax: 100, descMax: 1000, tagMin: 3, tagMax: 8, note: '标题≤100 字符；描述可长，带 # 话题 3~8 个' },
  { id: 'youtube-shorts', name: 'YouTube Shorts', titleMax: 100, descMax: 300, tagMin: 3, tagMax: 5, note: '标题可复用 YouTube 标题；描述简短 + 3~5 个话题' },
]

interface DeliveryOutcome {
  ok: boolean
  error?: string
  /** 相对 dataRoot 的目录，如 `dramas/abc/delivery`。 */
  dir: string
  covers: DeliveryCover[]
  copy: DeliveryCopy | null
  /** 多平台文案（1.3.0 新增；旧字段保持不变，调用方可忽略）。 */
  platforms?: PlatformCopy[]
  /** 多平台文案来源：model = 文本模型 JSON；template = 模板降级。 */
  platforms_source?: 'model' | 'template'
  /** 结构化落盘的 delivery/publish-copy.json 引用；未生成时为 null。 */
  copy_json?: { file: string; url: string } | null
  /** 所有没成的事都要在这里有人话原因 —— 不允许静默留空文件。 */
  warnings: string[]
}

/** `project_dir` 最后一段：绑定项目时是分集名（如 EP001），否则是「短剧」。 */
function episodeLabel(task: DramaTask): string {
  const rel = String(task.project_dir || '').trim().replace(/[\\/]+$/, '')
  if (rel === '') return '短剧'
  const parts = rel.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || '短剧'
}

/** `project_dir` 第一段：通常就是项目/书名，用作标题与话题的底料。 */
function seriesLabel(task: DramaTask): string {
  const rel = String(task.project_dir || '').trim().replace(/[\\/]+$/, '')
  if (rel === '') return ''
  const parts = rel.split(/[\\/]/).filter(Boolean)
  return parts.length >= 2 ? parts[0] : ''
}

/**
 * 标题推导：显式传入 > 项目名 > 创作提示首行 > 兜底。
 *
 * 标题会同时用在封面叠字与文案里，所以它必须**稳定**（同一任务重跑投稿包
 * 得到同一个标题），绝不能随机或带时间戳。超长时在标点处断句 —— 实测直接
 * 按字数切会得到「…妹妹，每」这种断在半个词上的标题，并且它会被烧到封面上。
 */
function deriveTitle(task: DramaTask, override?: unknown): string {
  const given = typeof override === 'string' ? override.trim() : ''
  if (given !== '') return given.slice(0, 30)
  const series = seriesLabel(task)
  if (series !== '' && series !== '短剧') return series.slice(0, 30)
  const first = String(task.prompt || '').split(/\r?\n/)[0]?.trim() ?? ''
  if (first !== '') return cutAtBoundary(first, 20)
  return '未命名短剧'
}

/** 按字数截断，但优先停在标点上（找不到标点才硬切）。 */
function cutAtBoundary(s: string, max: number): string {
  const chars = Array.from(s)
  if (chars.length <= max) return s
  const head = chars.slice(0, max)
  for (let i = head.length - 1; i >= Math.floor(max / 2); i--) {
    if (/[，。！？、；：,!?;:]/.test(head[i]!)) return head.slice(0, i).join('')
  }
  return head.join('')
}

/** 按题材关键词挑封面风格（cover-engine 的六个风格键）。 */
function pickCoverStyleKey(task: DramaTask): string {
  const text = `${task.prompt || ''} ${task.edited_story || task.story || ''}`.slice(0, 600)
  const rules: Array<[RegExp, string]> = [
    [/悬疑|惊悚|推理|刑侦|追凶|凶案/, 'xuanyi'],
    [/仙侠|玄幻|修仙|古装|武侠|宫廷|宫斗|江湖/, 'xianxia'],
    [/甜宠|言情|恋爱|婚恋|追妻|总裁|相亲/, 'yanqing'],
    [/科幻|末世|机甲|赛博|星际/, 'kehuan'],
    [/水墨|国风|历史|年代|民国/, 'guofeng'],
  ]
  for (const [re, key] of rules) if (re.test(text)) return key
  return 'dushi'
}

/** 把任务内容装进 cover-engine 的 NovelMeta 形状（复用其提示词链路）。 */
function coverMetaFor(task: DramaTask, title: string): NovelMeta {
  const body = String(task.edited_story || task.story || task.edited_script || task.script || task.prompt || '').trim()
  return { title, author: '', summary: body.slice(0, 400), charCount: body.length, source: task.drama_id }
}

/** 解析模型输出的【标题】【简介】【话题】三段；一段都认不出就返回 null。 */
function parsePublishCopy(text: string): { titles: string[]; summary: string; hashtags: string[] } | null {
  const block = (head: string): string => {
    const m = new RegExp(`【${head}】([\\s\\S]*?)(?=【|$)`).exec(text)
    return (m?.[1] ?? '').trim()
  }
  const titles: string[] = []
  for (const line of block('标题').split(/\r?\n/)) {
    const m = /^\s*\d+[.、)）]\s*(.+)$/.exec(line) ?? /^\s*[-•·]\s*(.+)$/.exec(line) ?? /^\s*(\S.*)$/.exec(line)
    const v = m?.[1]?.trim() ?? ''
    if (v !== '' && !titles.includes(v)) titles.push(v)
  }
  const summary = block('简介')
  const hashtags = [...block('话题').matchAll(/#[^\s#，,、。]+/g)].map(m => m[0])
  if (titles.length === 0 && summary === '' && hashtags.length === 0) return null
  return { titles: titles.slice(0, 3), summary, hashtags }
}

/** 模板降级文案：分集名 + 剧本前 N 字（模型不可用时**不阻塞**投稿包）。 */
function templatePublishCopy(task: DramaTask, title: string, episode: string): {
  titles: string[]; summary: string; hashtags: string[]
} {
  const body = String(task.edited_script || task.script || task.edited_story || task.story || task.prompt || '').trim()
  const flat = body.replace(/\s+/g, ' ')
  // 标题钩子优先取故事梗概：剧本开头是「第一场 夜 外 …」这种场记格式，
  // 直接当标题尾巴会带出 ▲ / vo： 之类的排版符号
  const storyFlat = String(task.edited_story || task.story || '').replace(/\s+/g, ' ').trim()
  const hook = (storyFlat !== '' ? storyFlat : flat).slice(0, 14)

  const titles: string[] = []
  const candidates = [
    title,
    `${title}｜${episode}`,
    hook !== '' ? `${title}：${hook}` : '',
    `${title}（${episode}）`,
    `追剧｜${title}`,
  ]
  for (const c of candidates) {
    const v = c.trim()
    if (v !== '' && !titles.includes(v)) titles.push(v)
    if (titles.length >= 3) break
  }

  const summary = flat !== ''
    ? `${episode}：${flat.slice(0, 120)}${flat.length > 120 ? '…' : ''}`
    : `${title}：本集成片已就绪，剧情以画面为准。`

  const tags = ['#短剧', '#微短剧', '#好剧推荐']
  const clean = (s: string): string => s.replace(/[^\w一-龥]+/g, '')
  // 没绑项目时 seriesLabel 为空、episode 是「短剧」——不查重就会把 #短剧 加两遍
  const pushTag = (raw: string): void => {
    const tag = `#${raw}`
    if (raw.length >= 2 && raw.length <= 16 && !tags.includes(tag)) tags.push(tag)
  }
  pushTag(clean(seriesLabel(task) || title))
  pushTag(clean(episode))

  return { titles, summary, hashtags: tags.slice(0, 6) }
}

// ─── 多平台投稿文案（1.3.0 W2-B）────────────────────────────────────────────

/** 字数按 Unicode 码点算（中文/emoji 都算 1 个字），与平台后台的「字」一致。 */
function charLen(s: string): number {
  return Array.from(s).length
}

/** 话题统一成 `#xxx`（模型有时漏 # 或多带空格）。 */
function platformTag(raw: unknown): string {
  const t = String(raw ?? '').trim().replace(/^#+/, '')
  return t === '' ? '' : `#${t.replace(/\s+/g, '')}`
}

/**
 * 把请求里的 platforms 收成合法平台列表（纯函数）。
 *
 * - 缺省 / 空数组 → 全部平台（向后兼容：老请求不带 platforms 时照样出全平台文案）；
 * - 支持 id 或中文名（模型/前端传「抖音」也认）；
 * - 不认识的项收进 unknown 由调用方写 warning，不让整包失败；
 * - 一个都不认识时回退到全部平台（脏参数不能把投稿包打空）。
 */
export function resolvePublishPlatforms(raw: unknown): { list: PublishPlatform[]; unknown: string[] } {
  const items: unknown[] = typeof raw === 'string'
    ? raw.split(/[,，\s]+/).filter(Boolean)
    : Array.isArray(raw) ? raw : []
  if (items.length === 0) return { list: [...PUBLISH_PLATFORMS], unknown: [] }
  const list: PublishPlatform[] = []
  const unknown: string[] = []
  for (const item of items) {
    const key = String(item ?? '').trim().toLowerCase()
    if (key === '') continue
    const p = PUBLISH_PLATFORMS.find(x => x.id === key || x.name.toLowerCase() === key)
    if (!p) { unknown.push(String(item)); continue }
    if (!list.some(x => x.id === p.id)) list.push(p)
  }
  if (list.length === 0) return { list: [...PUBLISH_PLATFORMS], unknown }
  return { list, unknown }
}

export const PLATFORM_COPY_SYSTEM_PROMPT =
  '你是短视频平台的多平台投稿运营专家。根据材料为每个平台分别写可直接粘贴的投稿文案，严格输出合法 JSON，不要 markdown 代码块或额外解释。'

export interface PlatformCopyPromptInput {
  title: string
  episode?: string
  story?: string
  script?: string
  shotLines?: string
  /** 目标平台；缺省全部 PUBLISH_PLATFORMS。 */
  platforms?: readonly PublishPlatform[]
}

/** 构造多平台文案的 user prompt（纯函数，单测可直接断言平台约束写进去了）。 */
export function buildPlatformCopyPrompt(input: PlatformCopyPromptInput): string {
  const platforms = input.platforms && input.platforms.length > 0 ? input.platforms : PUBLISH_PLATFORMS
  const rules = platforms
    .map(p => `- ${p.id}（${p.name}）：标题 ≤ ${p.titleMax} 字；简介/描述 ≤ ${p.descMax} 字；话题 ${p.tagMin}~${p.tagMax} 个，每个以 # 开头；${p.note}`)
    .join('\n')
  return [
    `短剧标题：${input.title}`,
    `分集：${input.episode ?? ''}`,
    `故事梗概：${String(input.story ?? '').slice(0, 500)}`,
    `剧本节选：${String(input.script ?? '').slice(0, 600)}`,
    `分镜节选：\n${String(input.shotLines ?? '').slice(0, 600)}`,
    '',
    '平台与硬约束（必须遵守，超出会被程序截断）：',
    rules,
    '',
    '请只输出如下 JSON（不要 markdown 代码块，不要解释；platforms 必须覆盖上面列出的每个平台 id）：',
    '{"platforms":[{"platform":"<平台id>","title":"标题","description":"简介/描述","tags":["#话题"],"notes":["平台注意点"]}]}',
  ].join('\n')
}

/**
 * 解析模型返回的多平台 JSON（纯函数）。失败返回 null，由调用方降级。
 *
 * 容错：允许被 markdown 代码围栏包住、前后带解释文字；platform 可写 id 或
 * 中文名；tags 可以是数组或空白分隔字符串；缺 title 也缺 description 的条目
 * 丢掉；同一平台重复出现只取第一条；未知平台忽略。严格不抛异常。
 */
export function parsePlatformCopy(text: string): PlatformCopy[] | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  let raw = text.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw)
  if (fence) raw = fence[1]!.trim()
  const tryParse = (s: string): unknown => {
    try { return JSON.parse(s) } catch { return undefined }
  }
  let data = tryParse(raw)
  if (data === undefined) {
    const candidates: string[] = []
    const firstBrace = raw.indexOf('{')
    const lastBrace = raw.lastIndexOf('}')
    if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(raw.slice(firstBrace, lastBrace + 1))
    const firstBracket = raw.indexOf('[')
    const lastBracket = raw.lastIndexOf(']')
    if (firstBracket >= 0 && lastBracket > firstBracket) candidates.push(raw.slice(firstBracket, lastBracket + 1))
    for (const c of candidates) {
      const v = tryParse(c)
      if (v !== undefined) { data = v; break }
    }
  }
  if (data === null || typeof data !== 'object') return null
  const obj = data as Record<string, unknown>
  const list: unknown[] = Array.isArray(data) ? data : (Array.isArray(obj.platforms) ? obj.platforms : [])
  const out: PlatformCopy[] = []
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const keyRaw = String(o.platform ?? o.id ?? o.name ?? '').trim().toLowerCase()
    const p = PUBLISH_PLATFORMS.find(x => x.id === keyRaw || x.name.toLowerCase() === keyRaw)
    if (!p) continue
    const title = typeof o.title === 'string' ? o.title.trim() : ''
    const description = typeof o.description === 'string'
      ? o.description.trim()
      : (typeof o.summary === 'string' ? o.summary.trim() : '')
    if (title === '' && description === '') continue
    let tagsRaw: unknown = o.tags ?? o.hashtags ?? []
    if (typeof tagsRaw === 'string') tagsRaw = tagsRaw.split(/[\s,，、]+/)
    const tags: string[] = []
    if (Array.isArray(tagsRaw)) {
      for (const t of tagsRaw) {
        const tag = platformTag(t)
        if (tag.length > 1 && !tags.includes(tag)) tags.push(tag)
      }
    }
    let notes: string[] | undefined
    if (Array.isArray(o.notes)) {
      notes = o.notes.map(x => String(x ?? '').trim()).filter(Boolean).slice(0, 5)
    } else if (typeof o.notes === 'string' && o.notes.trim() !== '') {
      notes = [o.notes.trim()]
    }
    if (out.some(x => x.platform === p.id)) continue
    out.push({
      platform: p.id,
      title,
      description,
      tags,
      ...(notes && notes.length > 0 ? { notes } : {}),
    })
  }
  return out.length > 0 ? out : null
}

/**
 * 把一条平台文案收进硬约束（纯函数）：标题/描述超长按标点截断，话题数量
 * 夹在 [tagMin, tagMax]，不足用通用短剧话题补齐；所有调整都写进 notes，
 * 让用户看到「哪里被改过」，不静默改稿。
 */
function fitPlatformCopy(entry: PlatformCopy, p: PublishPlatform): PlatformCopy {
  const notes: string[] = [...(entry.notes ?? [])]
  let title = entry.title.replace(/\s+/g, ' ').trim()
  if (charLen(title) > p.titleMax) {
    title = cutAtBoundary(title, p.titleMax)
    notes.push(`标题超过 ${p.name} 上限 ${p.titleMax} 字，已按标点截断`)
  }
  let description = entry.description.replace(/\s+/g, ' ').trim()
  if (charLen(description) > p.descMax) {
    description = Array.from(description).slice(0, p.descMax).join('')
    notes.push(`描述超过 ${p.name} 上限 ${p.descMax} 字，已截断`)
  }
  let tags = entry.tags.map(platformTag).filter(t => t.length > 1)
  tags = tags.filter((t, i) => tags.indexOf(t) === i)
  if (tags.length > p.tagMax) {
    tags = tags.slice(0, p.tagMax)
    notes.push(`话题超过 ${p.name} 上限 ${p.tagMax} 个，已截断`)
  }
  if (tags.length < p.tagMin) {
    for (const fill of ['#短剧', '#微短剧', '#好剧推荐', '#追剧', '#新剧推荐', '#热门短剧']) {
      if (tags.length >= p.tagMin) break
      if (!tags.includes(fill)) tags.push(fill)
    }
    notes.push(`话题不足 ${p.name} 下限 ${p.tagMin} 个，已用通用短剧话题补齐`)
  }
  return {
    platform: p.id,
    title,
    description,
    tags: tags.slice(0, p.tagMax),
    ...(notes.length > 0 ? { notes } : {}),
  }
}

export interface PlatformCopySource {
  title: string
  episode?: string
  story?: string
  script?: string
  /** 基础模板文案（generatePublishCopy 的模板结果），有则复用其标题/简介/话题。 */
  base?: { titles: string[]; summary: string; hashtags: string[] }
}

/**
 * 模板降级多平台文案（纯函数）。
 *
 * 不调用模型：以基础文案（标题候选 / 简介 / 话题）为料，按每个平台的
 * 标题上限挑一条能放下的标题（放不下就按标点截断第一条），描述超长截断，
 * 话题夹到平台区间；同样把调整写进 notes。模型不可用 / 解析失败 / 模型漏
 * 了某平台时都用它兜底，绝不阻塞投稿包。
 */
export function templatePlatformCopy(
  source: PlatformCopySource,
  platforms?: readonly PublishPlatform[],
): PlatformCopy[] {
  const list = platforms && platforms.length > 0 ? platforms : PUBLISH_PLATFORMS
  const title = String(source.title ?? '').trim() || '未命名短剧'
  const episode = String(source.episode ?? '').trim()
  const baseTitles = (source.base?.titles ?? []).map(t => String(t).trim()).filter(Boolean)
  const titles = baseTitles.length > 0
    ? baseTitles
    : [title, episode !== '' ? `${title}｜${episode}` : title, `追剧｜${title}`]
  const rawSummary = String(source.base?.summary || source.story || source.script || '').replace(/\s+/g, ' ').trim()
  const summary = rawSummary !== ''
    ? rawSummary
    : (episode !== '' ? `${episode}：本集成片已就绪，剧情以画面为准。` : `${title}：本集成片已就绪，剧情以画面为准。`)
  const baseTags = (source.base?.hashtags ?? []).map(platformTag).filter(t => t.length > 1)
  const seedTags = baseTags.length > 0 ? baseTags : ['#短剧', '#微短剧', '#好剧推荐']
  const clean = (s: string): string => s.replace(/[^\w一-龥]+/g, '')
  const extraTags = [platformTag(clean(title)), episode !== '' ? platformTag(clean(episode)) : '']
    .filter(t => t.length > 2)

  return list.map(p => {
    const notes: string[] = []
    const fit = titles.find(t => charLen(t) <= p.titleMax)
    let chosen = fit ?? cutAtBoundary(titles[0]!, p.titleMax)
    if (fit === undefined) notes.push(`标题超过 ${p.name} 上限 ${p.titleMax} 字，已按标点截断`)
    if (chosen === '') chosen = Array.from(title).slice(0, p.titleMax).join('')
    let description = summary
    if (charLen(description) > p.descMax) {
      description = Array.from(description).slice(0, Math.max(1, p.descMax - 1)).join('') + '…'
      notes.push(`描述超过 ${p.name} 上限 ${p.descMax} 字，已截断`)
    }
    let tags = [...seedTags, ...extraTags].map(platformTag).filter(t => t.length > 1)
    tags = tags.filter((t, i) => tags.indexOf(t) === i)
    if (tags.length > p.tagMax) {
      tags = tags.slice(0, p.tagMax)
      notes.push(`话题超过 ${p.name} 上限 ${p.tagMax} 个，已截断`)
    }
    if (tags.length < p.tagMin) {
      const before = tags.length
      for (const fill of ['#短剧', '#微剧', '#好剧推荐', '#追剧', '#新剧推荐', '#热门短剧']) {
        if (tags.length >= p.tagMin) break
        if (!tags.includes(fill)) tags.push(fill)
      }
      if (tags.length > before) notes.push(`话题不足 ${p.name} 下限 ${p.tagMin} 个，已用通用短剧话题补齐`)
    }
    return {
      platform: p.id,
      title: chosen,
      description,
      tags: tags.slice(0, p.tagMax),
      ...(notes.length > 0 ? { notes } : {}),
    }
  })
}

/**
 * 把文案渲染成 publish-copy.txt 正文。
 *
 * 4.0 之前的三段（【标题候选】【简介】【话题标签】）原样保留在文件开头，
 * 多平台段落追加在后面 —— 老工具/旧测试按原格式读取仍然有效。
 */
export function renderPublishCopyText(
  title: string,
  copy: { titles: string[]; summary: string; hashtags: string[] },
  source: 'model' | 'template',
  platforms?: PlatformCopy[],
): string {
  const lines = [
    `投稿包文案 · ${title}`,
    `生成时间：${new Date().toLocaleString('zh-CN')}`,
    `来源：${source === 'model' ? '文本模型' : '模板降级（模型不可用）'}`,
    '',
    '【标题候选】',
    ...copy.titles.map((t, i) => `${i + 1}. ${t}`),
    '',
    '【简介】',
    copy.summary || '（无）',
    '',
    '【话题标签】',
    copy.hashtags.length > 0 ? copy.hashtags.join(' ') : '（无）',
    '',
  ]
  if (platforms && platforms.length > 0) {
    lines.push('【分平台文案】', '')
    for (const pc of platforms) {
      const name = PUBLISH_PLATFORMS.find(p => p.id === pc.platform)?.name ?? pc.platform
      lines.push(`── ${name}（${pc.platform}）──`)
      lines.push(`标题：${pc.title || '（无）'}`)
      lines.push(`简介：${pc.description || '（无）'}`)
      lines.push(`话题：${pc.tags.length > 0 ? pc.tags.join(' ') : '（无）'}`)
      if (pc.notes && pc.notes.length > 0) lines.push(`备注：${pc.notes.join('；')}`)
      lines.push('')
    }
  }
  return lines.join('\n')
}

/**
 * 多平台文案模型调用：一次 chat 请求要全部目标平台的结构化 JSON。
 * 返回 null 表示失败/不可解析（由调用方整份模板降级）；成功时缺失的平台
 * 用模板补齐（不让一个平台漏写毁掉整包），并给出 warning。
 */
async function generatePlatformCopy(
  task: DramaTask,
  host: DramaHost,
  title: string,
  episode: string,
  platforms: PublishPlatform[],
  base: { titles: string[]; summary: string; hashtags: string[] },
): Promise<{ platforms: PlatformCopy[]; source: 'model' | 'template'; warning?: string }> {
  const story = String(task.edited_story || task.story || '').replace(/\s+/g, ' ').slice(0, 500)
  const script = String(task.edited_script || task.script || '').replace(/\s+/g, ' ').slice(0, 600)
  const shotLines = (task.shots || task.storyboard?.shots || []).slice(0, 8)
    .map(s => `${s.shot_index}. ${s.scene_desc}：${s.action}${s.dialogue ? `（台词：${s.dialogue}）` : ''}`)
    .join('\n')
  const templateAll = (): PlatformCopy[] => templatePlatformCopy({ title, episode, story, script, base }, platforms)
  const fallback = (warning: string): { platforms: PlatformCopy[]; source: 'template'; warning: string } => ({
    platforms: templateAll(),
    source: 'template',
    warning,
  })
  try {
    const model = task.text_model
    const res = await host.call(getVendor(model), '/v1/chat/completions', {
      method: 'POST',
      timeoutMs: 120_000,
      body: {
        model,
        messages: [
          { role: 'system', content: PLATFORM_COPY_SYSTEM_PROMPT },
          {
            role: 'user',
            content: buildPlatformCopyPrompt({ title, episode, story, script, shotLines, platforms }),
          },
        ],
        max_tokens: 2048,
        temperature: 0.8,
      },
    })
    const text = String(res?.choices?.[0]?.message?.content ?? '')
    const parsed = text !== '' ? parsePlatformCopy(text) : null
    if (parsed === null) {
      return fallback('多平台文案模型返回的 JSON 无法解析，已用模板降级生成分平台文案（不阻塞投稿包）')
    }
    const tpl = templateAll()
    const merged: PlatformCopy[] = []
    const missing: string[] = []
    for (const p of platforms) {
      const good = parsed.find(x => x.platform === p.id)
      const tplEntry = tpl.find(x => x.platform === p.id)
      if (!good) {
        missing.push(p.name)
        if (tplEntry) merged.push(tplEntry)
        continue
      }
      // 模型漏了标题/描述时借模板的同一字段填上，再过平台上限。
      merged.push(fitPlatformCopy({
        ...good,
        title: good.title || tplEntry?.title || title,
        description: good.description || tplEntry?.description || base.summary || '',
      }, p))
    }
    const warning = missing.length > 0
      ? `多平台文案模型漏了 ${missing.join('、')}，已用模板补齐该平台文案`
      : undefined
    return { platforms: merged, source: 'model', ...(warning ? { warning } : {}) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return fallback(`多平台文案模型不可用（${msg}），已用模板降级生成分平台文案（不阻塞投稿包）`)
  }
}

/**
 * 文本模型生成发布文案 + 多平台文案；**失败降级到模板**（不抛）。
 *
 * 文案是投稿包的一部分而不是主流程：模型没 Key、超时、返回格式看不懂时，
 * 降级出一版能用的文案 + 一句 warning，比整包失败好得多。
 * 基础文案（【标题】【简介】【话题】）保持 1.2.0 的提示词与解析不变；基础
 * 文案成功后再发一次请求生成多平台结构化 JSON（基础失败就直接模板降级，
 * 不再多打一次必然失败的模型调用）。
 */
async function generatePublishCopy(
  task: DramaTask,
  host: DramaHost,
  title: string,
  episode: string,
  platforms: PublishPlatform[],
): Promise<{
  copy: { titles: string[]; summary: string; hashtags: string[] }
  source: 'model' | 'template'
  platforms: PlatformCopy[]
  platforms_source: 'model' | 'template'
  platform_warnings: string[]
  warning?: string
}> {
  const story = String(task.edited_story || task.story || '').replace(/\s+/g, ' ').slice(0, 500)
  const script = String(task.edited_script || task.script || '').replace(/\s+/g, ' ').slice(0, 600)
  const shotLines = (task.shots || task.storyboard?.shots || []).slice(0, 8)
    .map(s => `${s.shot_index}. ${s.scene_desc}：${s.action}${s.dialogue ? `（台词：${s.dialogue}）` : ''}`)
    .join('\n')
  const fallback = (warning: string): {
    copy: ReturnType<typeof templatePublishCopy>
    source: 'template'
    platforms: PlatformCopy[]
    platforms_source: 'template'
    platform_warnings: string[]
    warning: string
  } => {
    const base = templatePublishCopy(task, title, episode)
    const storyRaw = String(task.edited_story || task.story || '')
    const scriptRaw = String(task.edited_script || task.script || '')
    return {
      copy: base,
      source: 'template',
      platforms: templatePlatformCopy({ title, episode, story: storyRaw, script: scriptRaw, base }, platforms),
      platforms_source: 'template',
      platform_warnings: [],
      warning,
    }
  }

  try {
    const model = task.text_model
    const res = await host.call(getVendor(model), '/v1/chat/completions', {
      method: 'POST',
      timeoutMs: 120_000,
      body: {
        model,
        messages: [
          {
            role: 'system',
            content: '你是短视频平台的投稿运营专家。根据材料写投稿文案，严格按给定格式输出，不要输出格式之外的任何内容。',
          },
          {
            role: 'user',
            content:
              `短剧标题：${title}\n` +
              `分集：${episode}\n` +
              `故事梗概：${story}\n` +
              `剧本节选：${script}\n` +
              `分镜节选：\n${shotLines}\n\n` +
              '输出格式（严格遵守）：\n' +
              '【标题】\n1. 标题一\n2. 标题二\n3. 标题三\n' +
              '【简介】\n80~160 字简介，必须包含分集剧情摘要，让人一眼看懂讲了什么。\n' +
              '【话题】\n#话题1 #话题2 #话题3（5~8 个，覆盖题材与剧情关键词）',
          },
        ],
        max_tokens: 1024,
        temperature: 0.8,
      },
    })
    const text = String(res?.choices?.[0]?.message?.content ?? '')
    const parsed = text !== '' ? parsePublishCopy(text) : null
    if (parsed === null) {
      return fallback('文案模型返回的格式无法解析，已用模板降级生成（分集名 + 剧本前 N 字；分平台文案同步模板降级）')
    }
    const pc = await generatePlatformCopy(task, host, title, episode, platforms, parsed)
    return {
      copy: parsed,
      source: 'model',
      platforms: pc.platforms,
      platforms_source: pc.source,
      platform_warnings: pc.warning ? [pc.warning] : [],
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return fallback(`文案模型不可用（${msg}），已用模板降级生成（不阻塞投稿包；分平台文案同步模板降级）`)
  }
}

/**
 * 一键产出投稿包：封面 ×2（9:16 / 16:9）+ publish-copy.txt。
 *
 * 三条不可破的规则：
 *  · **AI 生图不画字** —— 提示词明确要求 No text，标题用 ffmpeg drawtext
 *    后期叠；缺中文字体就跳过叠字并写进 warnings，绝不生成乱码；
 *  · **文案走文本模型**，不可用时模板降级（分集名 + 剧本前 N 字），不阻塞；
 *  · **任何失败都给可读原因**，失败的封面直接删掉半截文件，不留空壳。
 */
async function runDelivery(task: DramaTask, host: DramaHost, body: any): Promise<DeliveryOutcome> {
  const warnings: string[] = []
  const dirRel = `dramas/${task.drama_id}/delivery`
  const dir = join(dramaDir(task.drama_id), 'delivery')
  mkdirSync(dir, { recursive: true })

  const title = deriveTitle(task, body?.title)
  const episode = episodeLabel(task)
  // 1.3.0 多平台：body.platforms 限定要出的平台（缺省全部）；未知平台只 warning，
  // 不让脏参数把整个投稿包打挂（路由本身只把 body 原样传进来，这里读取即可）。
  const platformPick = resolvePublishPlatforms(body?.platforms)
  if (platformPick.unknown.length > 0) {
    warnings.push(`未知投稿平台已忽略：${platformPick.unknown.join('、')}（可用：${PUBLISH_PLATFORMS.map(p => p.id).join('、')}）`)
  }
  const styleKey = typeof body?.style === 'string' && COVER_STYLES.some(s => s.key === String(body.style))
    ? String(body.style)
    : pickCoverStyleKey(task)

  if (resolveSpecSource(task) === null) {
    warnings.push('还没有成片（final*.mp4）：本次只出封面与文案，合成后建议再生成一次投稿包')
  }

  // ── 封面：cover-engine 的「解析 → 生图提示词」链路，生图走短剧同一条 host.call ──
  const covers: DeliveryCover[] = []
  if (body?.cover !== false) {
    const meta = coverMetaFor(task, title)
    const font = findCjkFont()
    const targets = [
      { name: 'cover-9x16.jpg', size: '720x1280', orientation: 'vertical' as const, yRatio: 0.06 },
      { name: 'cover-16x9.jpg', size: '1280x720', orientation: 'horizontal' as const, yRatio: 0.10 },
    ]
    for (const t of targets) {
      const abs = join(dir, t.name)
      try {
        const res = await host.call(getVendor(task.image_model), '/v1/images/generations', {
          method: 'POST',
          timeoutMs: 240_000,
          body: {
            model: task.image_model,
            prompt: buildCoverPrompt(meta, styleKey, '', t.orientation),
            size: t.size,
            extra_body: { response_format: 'url' },
          },
        })
        const url = String(res?.data?.[0]?.url || res?.url || '')
        if (url === '') throw new Error('图片接口未返回地址')
        await downloadWithRetry(url, abs, 3)
        if (!existsSync(abs) || statSync(abs).size === 0) throw new Error('下载后的文件为空')

        let titleDrawn = false
        if (font !== '') {
          const tmp = join(dir, `${t.name}.titled.jpg`)
          const drawn = await drawTextOnImage(abs, tmp, { text: title, fontFile: font, yRatio: t.yRatio })
          if (drawn.ok && existsSync(tmp) && statSync(tmp).size > 0) {
            try {
              rmSync(abs, { force: true })
              renameSync(tmp, abs)
              titleDrawn = true
            } catch {
              try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
              warnings.push(`封面 ${t.name} 覆盖原图失败，标题未上图（原因：写盘错误）`)
            }
          } else {
            warnings.push(`封面 ${t.name} 叠标题失败：${drawn.error || '未知原因'}（图片已保留，标题未上图）`)
            try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
          }
        } else {
          warnings.push(`未找到中文字体，${t.name} 未叠标题（AI 生图写不好中文；安装中文字体后重新生成即可）`)
        }

        covers.push({
          name: t.name,
          url: `/agnes-studio/api/media/${task.drama_id}/delivery/${t.name}`,
          bytes: statSync(abs).size,
          title_drawn: titleDrawn,
        })
      } catch (e) {
        // 失败的封面不留半截文件：宁可少一张图，也不给一个 0 字节的壳
        warnings.push(`封面 ${t.name} 生成失败：${e instanceof Error ? e.message : String(e)}`)
        try { rmSync(abs, { force: true }) } catch { /* ignore */ }
      }
    }
  }

  // ── 发布文案 ──
  let copy: DeliveryCopy | null = null
  let platformCopies: PlatformCopy[] | undefined
  let platformsSource: 'model' | 'template' | undefined
  let copyJson: { file: string; url: string } | null = null
  if (body?.copy !== false) {
    const gen = await generatePublishCopy(task, host, title, episode, platformPick.list)
    if (gen.warning !== undefined && gen.warning !== '') warnings.push(gen.warning)
    for (const w of gen.platform_warnings) if (w !== '') warnings.push(w)
    platformCopies = gen.platforms
    platformsSource = gen.platforms_source
    const file = 'publish-copy.txt'
    try {
      // 老的三段格式保持原样，分平台段落追加在文件后半（旧工具仍可读前半）
      writeFileSync(join(dir, file), renderPublishCopyText(title, gen.copy, gen.source, gen.platforms), 'utf8')
      copy = {
        file,
        url: `/agnes-studio/api/media/${task.drama_id}/delivery/${file}`,
        source: gen.source,
        titles: gen.copy.titles,
        summary: gen.copy.summary,
        hashtags: gen.copy.hashtags,
      }
    } catch (e) {
      warnings.push(`publish-copy.txt 写入失败：${e instanceof Error ? e.message : String(e)}`)
    }
    // 结构化 JSON 独立落盘：txt 写失败不影响它，反之亦然。
    const jsonFile = 'publish-copy.json'
    try {
      writeFileSync(join(dir, jsonFile), JSON.stringify({
        title,
        episode,
        generatedAt: new Date().toISOString(),
        source: gen.source,
        platformsSource: gen.platforms_source,
        copy: { titles: gen.copy.titles, summary: gen.copy.summary, hashtags: gen.copy.hashtags },
        platforms: gen.platforms,
      }, null, 2), 'utf8')
      copyJson = { file: jsonFile, url: `/agnes-studio/api/media/${task.drama_id}/delivery/${jsonFile}` }
    } catch (e) {
      warnings.push(`publish-copy.json 写入失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  if (covers.length === 0 && copy === null) {
    return {
      ok: false,
      error: `投稿包生成失败：${warnings.join('；') || '封面与文案都被跳过，请检查请求参数'}`,
      dir: dirRel,
      covers,
      copy,
      warnings,
    }
  }
  return {
    ok: true,
    dir: dirRel,
    covers,
    copy,
    warnings,
    ...(platformCopies !== undefined ? {
      platforms: platformCopies,
      platforms_source: platformsSource,
      copy_json: copyJson,
    } : {}),
  }
}

// ─── 1.4.0 路由辅助（BGM 导入 / 配音先行 / 翻译 / 批注）────────────────────

function sanitizeFileStem(raw: unknown): string {
  const base = String(raw ?? '').trim().replace(/\\/g, '/').split('/').pop() ?? ''
  const noExt = base.replace(/\.[A-Za-z0-9]{1,6}$/, '')
  return noExt.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60)
}

function audioExtFromMime(mime: string): string {
  const m = mime.toLowerCase()
  if (m.includes('wav') || m.includes('wave')) return '.wav'
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3'
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return '.m4a'
  if (m.includes('ogg')) return '.ogg'
  if (m.includes('webm')) return '.webm'
  if (m.includes('flac')) return '.flac'
  return '.mp3'
}

const AUDIO_FILE_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.webm'])

/**
 * 把上传（dataUrl）或曲库/短剧内已有文件（rel）导入 drama 目录，并写 task.bgm_file。
 */
function importDramaBgm(
  task: DramaTask,
  input: { dataUrl?: unknown; filename?: unknown; rel?: unknown },
): { ok: boolean; bgm_file?: string; bytes?: number; error?: string } {
  const dir = dramaDir(task.drama_id)
  const relInput = typeof input.rel === 'string' ? input.rel.trim() : ''
  if (relInput !== '') {
    // 1) 曲库 rel（bgm/xxx）或 dramas/... rel
    const libAbs = resolveMusicRel(relInput)
    if (libAbs) {
      try {
        const base = basename(libAbs)
        const name = `bgm-${sanitizeFileStem(base) || 'track'}${extname(base).toLowerCase() || '.mp3'}`
        writeFileSync(join(dir, name), readFileSync(libAbs))
        return { ok: true, bgm_file: name, bytes: statSync(join(dir, name)).size }
      } catch (e) {
        return { ok: false, error: `导入 BGM 失败：${e instanceof Error ? e.message : String(e)}` }
      }
    }
    // 2) 短剧自己的目录内文件
    const inDrama = dramaSubPath(task.drama_id, relInput)
    if (inDrama && existsSync(inDrama) && statSync(inDrama).isFile()) {
      const rel = relInput.replace(/\\/g, '/')
      return { ok: true, bgm_file: rel, bytes: statSync(inDrama).size }
    }
    return { ok: false, error: `找不到 BGM 文件「${relInput}」：需要曲库 rel（如 bgm/xxx.mp3）或短剧目录内路径` }
  }
  const parsed = parseAudioDataUrl(input.dataUrl)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  if (parsed.buffer.length > 100 * 1024 * 1024) return { ok: false, error: 'BGM 过大（上限 100 MB）' }
  const rawName = typeof input.filename === 'string' ? input.filename.trim() : ''
  let ext = audioExtFromMime(parsed.mime)
  let stem = ''
  if (rawName !== '') {
    const safeBase = basename(rawName.replace(/\\/g, '/'))
    const e = extname(safeBase).toLowerCase()
    if (AUDIO_FILE_EXTS.has(e)) ext = e
    stem = sanitizeFileStem(safeBase)
  }
  if (stem === '') stem = `bgm-${Date.now().toString(36)}`
  const name = `bgm-${stem}${ext}`
  try {
    writeFileSync(join(dir, name), parsed.buffer)
    return { ok: true, bgm_file: name, bytes: parsed.buffer.length }
  } catch (e) {
    return { ok: false, error: `保存 BGM 失败：${e instanceof Error ? e.message : String(e)}` }
  }
}

interface VoiceFirstShot {
  index: number
  shot_id: string | null
  text: string
  durationMs: number
  videoSec: number
  overSec: number
  suggestedSec: number
  cached: boolean
}

async function runVoiceFirst(
  task: DramaTask,
  host: DramaHost,
): Promise<{ ok: true; shots: VoiceFirstShot[]; totalMs: number } | { ok: false; error: string; status: number; shot_index?: number }> {
  const shots = (task.shots || task.storyboard?.shots || []).filter(s => String(s.dialogue || '').trim() !== '')
  if (shots.length === 0) return { ok: false, status: 400, error: '没有任何镜头带台词，无法配音先行' }
  const cacheDir = join(dramaDir(task.drama_id), 'voice-first')
  try { mkdirSync(cacheDir, { recursive: true }) } catch { /* ignore */ }
  const out: VoiceFirstShot[] = []
  let totalMs = 0
  for (const shot of shots) {
    const text = String(shot.dialogue || '').trim()
    const cfg = resolveShotVoice(task, shot)
    const hash = createHash('sha256')
      .update(JSON.stringify({
        text,
        provider: cfg.provider,
        voiceId: cfg.voiceId ?? '',
        speed: cfg.speed ?? null,
        pitch: cfg.pitch ?? null,
        emotion: cfg.emotion ?? null,
        stylePrompt: cfg.stylePrompt ?? '',
        language: cfg.language ?? '',
      }))
      .digest('hex')
      .slice(0, 16)
    const key = `${shot.shot_index}-${hash}`
    const sidecar = join(cacheDir, `${key}.json`)
    let durationMs = 0
    let cached = false
    try {
      if (existsSync(sidecar)) {
        const meta = JSON.parse(readFileSync(sidecar, 'utf8')) as { file?: string; durationMs?: number }
        const audioPath = meta.file ? join(cacheDir, basename(meta.file)) : ''
        if (audioPath && existsSync(audioPath) && statSync(audioPath).size > 0 && Number(meta.durationMs) > 0) {
          durationMs = Math.round(Number(meta.durationMs))
          cached = true
        }
      }
    } catch { /* 缓存损坏 → 重新合成 */ }
    if (!cached) {
      const r = await synthesizeTts(host, ttsOptsFor(cfg, text))
      if (!r.ok || !r.audio) {
        return { ok: false, status: 502, error: `镜头 ${shot.shot_index} 配音失败：${r.error || '未知错误'}`, shot_index: shot.shot_index }
      }
      const ext = (r.mime || '').includes('wav') ? '.wav' : '.mp3'
      const file = join(cacheDir, `${key}${ext}`)
      writeFileSync(file, r.audio)
      const probe = await probeMedia(file)
      const durSec = probe.ok && probe.duration > 0 ? probe.duration : 0
      durationMs = Math.max(0, Math.round(durSec * 1000))
      try {
        writeFileSync(sidecar, JSON.stringify({
          file: basename(file),
          mime: r.mime || 'audio/mpeg',
          durationMs,
          words: r.words ?? [],
          provider: cfg.provider,
          voiceId: r.voiceId ?? cfg.voiceId ?? '',
          createdAt: Date.now(),
        }, null, 2), 'utf8')
      } catch { /* 缓存元数据写失败不影响本次结果 */ }
    }
    const durationSec = durationMs / 1000
    const videoSecRaw = Number(shot.duration_sec ?? task.shot_duration ?? 5)
    const videoSec = Number.isFinite(videoSecRaw) && videoSecRaw > 0 ? videoSecRaw : 5
    const tailRaw = Number(shot.reaction_tail ?? task.reaction_tail ?? 0)
    const tail = Number.isFinite(tailRaw) && tailRaw > 0 ? Math.min(10, tailRaw) : 0
    const overSec = Math.max(0, Math.round((durationSec - videoSec) * 1000) / 1000)
    const suggestedSec = Math.max(videoSec, Math.ceil((durationSec + tail) * 10) / 10)
    totalMs += durationMs
    out.push({
      index: shot.shot_index,
      shot_id: shot.shot_id ?? null,
      text,
      durationMs,
      videoSec,
      overSec,
      suggestedSec,
      cached,
    })
  }
  return { ok: true, shots: out, totalMs }
}

function parseTranslationJson(raw: string, shots: DramaShot[]): Map<number, string> {
  const result = new Map<number, string>()
  const text = String(raw ?? '').trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const body = fenced ? fenced[1]! : text
  const firstBrace = body.indexOf('{')
  const firstBracket = body.indexOf('[')
  let slice = body
  if (firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket)) slice = body.slice(firstBrace)
  else if (firstBracket >= 0) slice = body.slice(firstBracket)
  let parsed: any = null
  try {
    parsed = JSON.parse(slice)
  } catch {
    for (let end = slice.length; end > 1; end--) {
      if (slice[end - 1] !== '}' && slice[end - 1] !== ']') continue
      try { parsed = JSON.parse(slice.slice(0, end)); break } catch { /* 继续缩短 */ }
    }
  }
  if (!parsed) return result
  const byShotId = new Map(shots.filter(s => s.shot_id).map(s => [String(s.shot_id), s.shot_index]))
  const addPair = (key: unknown, val: unknown) => {
    if (typeof val !== 'string') return
    const idx = Number(key)
    if (Number.isFinite(idx)) { result.set(idx, val); return }
    const byId = byShotId.get(String(key))
    if (byId !== undefined) result.set(byId, val)
  }
  const collectArray = (arr: any[]): boolean => {
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const val = rec.translated ?? rec.translation ?? rec.text ?? rec.zh
      const key = rec.index ?? rec.shot_index ?? rec.shot_id ?? rec.id
      if (typeof val === 'string' && key !== undefined) addPair(key, val)
    }
    return result.size > 0
  }
  if (Array.isArray(parsed)) {
    if (parsed.length > 0 && parsed.every((x: any) => typeof x === 'string')) {
      shots.forEach((s, i) => { if (typeof parsed[i] === 'string') result.set(s.shot_index, parsed[i]) })
    } else collectArray(parsed)
  } else if (typeof parsed === 'object') {
    const obj = parsed as Record<string, any>
    if (Array.isArray(obj.translations)) collectArray(obj.translations)
    else if (obj.translations && typeof obj.translations === 'object') {
      for (const [k, v] of Object.entries(obj.translations as Record<string, unknown>)) {
        if (typeof v === 'string') addPair(k, v)
      }
    }
    if (Array.isArray(obj.lines)) collectArray(obj.lines)
    if (result.size === 0) {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string') addPair(k, v)
      }
    }
  }
  return result
}

function pickCommentVersion(
  task: DramaTask,
  shotIndex: number,
  versionId?: unknown,
): { ok: true; vr: VideoResult; version: VideoVersion } | { ok: false; status: number; error: string } {
  const vr = (task.video_results || []).find(r => r.shot_index === shotIndex)
  if (!vr) return { ok: false, status: 404, error: `镜头 ${shotIndex} 不存在` }
  let version: VideoVersion | undefined
  if (versionId !== undefined && versionId !== null && String(versionId).trim() !== '') {
    version = vr.versions.find(v => v.id === String(versionId))
    if (!version) return { ok: false, status: 404, error: `镜头 ${shotIndex} 的版本 ${String(versionId)} 不存在` }
  } else {
    version = (vr.approved_version_id ? vr.versions.find(v => v.id === vr.approved_version_id) : undefined)
      ?? [...vr.versions].reverse().find(v => v.status === 'completed')
      ?? vr.versions[vr.versions.length - 1]
  }
  if (!version) return { ok: false, status: 400, error: `镜头 ${shotIndex} 还没有视频版本，无法添加批注` }
  return { ok: true, vr, version }
}

function normalizeCommentTimecode(v: unknown): string | number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  const s = String(v).trim()
  if (s === '') return undefined
  return s.slice(0, 40)
}

function csvCell(value: unknown): string {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function normalizeVoiceProfile(raw: unknown): DramaVoiceProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const out: DramaVoiceProfile = {}
  const provider = String(r.provider ?? '').trim().toLowerCase()
  if (provider !== '') {
    const p = normalizeTtsProvider(provider)
    if (!p) return null
    out.provider = p
  }
  const vid = r.voice_id ?? r.voiceId ?? r.voice
  if (typeof vid === 'string' && vid.trim() !== '') out.voice_id = vid.trim().slice(0, 120)
  const speed = Number(r.speed)
  if (r.speed !== undefined && Number.isFinite(speed)) out.speed = Math.min(2, Math.max(0.5, speed))
  const pitch = Number(r.pitch)
  if (r.pitch !== undefined && Number.isFinite(pitch)) out.pitch = Math.min(12, Math.max(-12, pitch))
  if (typeof r.emotion === 'string' && r.emotion.trim() !== '') out.emotion = r.emotion.trim().slice(0, 40)
  const sp = r.style_prompt ?? r.stylePrompt
  if (typeof sp === 'string' && sp.trim() !== '') out.style_prompt = sp.trim().slice(0, 1000)
  if (typeof r.language === 'string' && r.language.trim() !== '') out.language = r.language.trim().slice(0, 20)
  return Object.keys(out).length > 0 ? out : null
}

export async function handleDramaRoute(method: string, urlPath: string, body: any, host: DramaHost): Promise<{ status: number; data: any } | null> {
  const dp = urlPath.replace(/^\/agnes-studio\/api\/?/, '').replace(/^drama\/?/, '')
  const resolveApiKey = (v: string) => host.resolveKey(v)

  if (method === 'POST' && dp === 'start') {
    const id = randomUUID().slice(0, 12)
    const projectId = typeof body.project_id === 'string' && body.project_id.trim() !== '' ? body.project_id.trim() : undefined
    const task: DramaTask = { drama_id: id, prompt: body.prompt || '', status: 'started', step: '', message: '正在启动...', text_model: modelFor('text', body.text_model), image_model: modelFor('image', body.image_model), video_model: modelFor('video', body.video_model), shot_duration: body.shot_duration || 5, ...(projectId !== undefined ? { project_id: projectId } : {}), created_at: Date.now(), updated_at: Date.now() }
    if (projectId !== undefined) { try { stampProjectRef(projectId, { dramaId: id }) } catch { /* 项目层失败不影响主流程 */ } }
    dramaTasks.set(id, task); saveToDisk(task)
    resolveApiKey(getVendor(task.text_model)).then(k => { runningDramas.add(id); runPipeline(task, k) }).catch(e => updateTask(task, { status: 'failed', message: `API Key 获取失败: ${e}` }))
    return { status: 200, data: { drama_id: id, status: 'started' } }
  }

  // POST /drama/import — 导入已有剧本，跳过故事+剧本步骤，直接从分镜开始
  if (method === 'POST' && dp === 'import') {
    const id = randomUUID().slice(0, 12)
    const scriptContent = body.script || ''
    if (!scriptContent.trim()) return { status: 400, data: { error: '剧本内容为空' } }
    const importProjectId = typeof body.project_id === 'string' && body.project_id.trim() !== '' ? body.project_id.trim() : undefined
    const task: DramaTask = {
      drama_id: id, prompt: body.prompt || scriptContent.slice(0, 100), status: 'started', step: '',
      message: '正在从导入的剧本生成分镜...',
      script: scriptContent, // 直接设置剧本，流水线会跳过故事+剧本步骤
      text_model: modelFor('text', body.text_model), image_model: modelFor('image', body.image_model),
      video_model: modelFor('video', body.video_model), shot_duration: body.shot_duration || 5,
      ...(importProjectId !== undefined ? { project_id: importProjectId } : {}),
      created_at: Date.now(), updated_at: Date.now(),
    }
    if (importProjectId !== undefined) { try { stampProjectRef(importProjectId, { dramaId: id }) } catch { /* 项目层失败不影响主流程 */ } }
    dramaTasks.set(id, task); saveToDisk(task)
    // 导入的剧本已经落盘，入口必须是「分镜」而不是「故事」：走错一步就会把
    // 用户刚导入的稿子当成待生成的东西重新跑一遍
    resolveApiKey(getVendor(task.text_model)).then(k => { runningDramas.add(id); runPipeline(task, k, resumePoint(task)) }).catch(e => updateTask(task, { status: 'failed', message: `API Key 获取失败: ${e}` }))
    return { status: 200, data: { drama_id: id, status: 'started' } }
  }
  if (method === 'GET' && dp === 'list') return { status: 200, data: { tasks: Array.from(dramaTasks.values()).slice(0, 20) } }

  // ── P0-3 项目绑定 ──────────────────────────────────────────────────────

  /** 列出可绑定的短剧项目（工作区白名单内、含《分镜.md》或 short-drama.json 的目录）。 */
  if (method === 'GET' && dp === 'projects') {
    return { status: 200, data: { projects: listDramaProjects() } }
  }

  /** 绑定创作项目：把《分镜.md》等五份文档解析进任务，之后提示词以文档为准。 */
  if (method === 'POST' && dp === 'bind') {
    const bindId = String(body?.drama_id || '')
    const target = dramaTasks.get(bindId) || loadFromDisk(bindId)
    if (!target) return { status: 404, data: { error: '任务不存在' } }

    const root = String(body?.root || '')
    const rel = String(body?.dir || '')
    let homeDir = ''
    try { homeDir = process.env.HOME || '' } catch { /* ignore */ }
    const gate = evaluateStoryRoot(root, {
      platform: process.platform, env: process.env, homeDir,
      workspaces: listDshWorkspaces(process.env.DSH_HOME).map(w => w.path),
    })
    if (!gate.ok) return { status: 403, data: { error: `工作区不在允许范围：${gate.reason}` } }

    let abs = ''
    try { abs = safeJoin(root, rel) } catch (e) {
      return { status: 400, data: { error: e instanceof Error ? e.message : '项目路径不合法' } }
    }

    const sbPath = join(abs, '分镜.md')
    if (!existsSync(sbPath)) {
      // 创作文档不存在时**不代写**：分镜是创作决策，插件自动生成一份只会制造
      // 「两份分镜不一致该信谁」的问题。这里只把下一步说清楚。
      return {
        status: 400,
        data: {
          error: `该项目目录下没有《分镜.md》（${rel}）。请先在短剧项目里用 $short-drama-storyboard 生成分镜，再回来绑定；本插件不会替你改写创作文档。`,
        },
      }
    }

    let parsed
    try { parsed = parseStoryboardMarkdown(readFileSync(sbPath, 'utf8')) }
    catch (e) { return { status: 500, data: { error: `《分镜.md》读取失败：${e instanceof Error ? e.message : String(e)}` } } }
    if (parsed.shots.length === 0) {
      return { status: 400, data: { error: '《分镜.md》里没有解析到 `## SHOT-...` 镜头段落，先用 $short-drama-storyboard 补齐分镜。' } }
    }

    // 视觉设定 / 视频提示词是可选的：缺一份不该挡住绑定，缺了就在返回里说清楚
    const warnings: string[] = []
    const visualPath = join(abs, '视觉设定.md')
    let lockList: ContinuityLock[] = []
    if (existsSync(visualPath)) {
      const r = parseContinuityLocks(readFileSync(visualPath, 'utf8'))
      lockList = r.locks
      if (r.broken.length > 0) warnings.push(`《视觉设定.md》有 ${r.broken.length} 行连续性锁语法不完整，已忽略（不会静默当成没有锁）`)
    } else {
      warnings.push('未找到《视觉设定.md》，本项目没有连续性锁可注入')
    }

    const motionPath = join(abs, '视频提示词.md')
    const motion = existsSync(motionPath) ? parseVideoMotionPrompts(readFileSync(motionPath, 'utf8')) : {}
    if (Object.keys(motion).length === 0) warnings.push('未找到可用的《视频提示词.md》，提交时回落到《分镜.md》正文')

    // 把锁面按镜头范围摊到每一镜：`全集` 的锁进每一镜，`SHOT-...` 列表只进点名的
    for (const s of parsed.shots) {
      const hit = lockList.filter(l => l.scope.includes('全集') || (s.shot_id !== undefined && l.scope.includes(s.shot_id)))
      if (hit.length > 0) {
        s.lock_faces = hit.map(l => l.face)
        s.lock_ids = hit.map(l => l.id)
      }
    }

    // video_results 按镜号合并：绑定**不能**冲掉已经生成的版本、审核结论和台账
    const prev = target.video_results || []
    const byIndex = new Map(prev.map(v => [v.shot_index, v]))
    const used = new Set<VideoResult>()
    const merged: VideoResult[] = parsed.shots.map(s => {
      const old = byIndex.get(s.shot_index)
      if (old) { used.add(old); return { ...old, shot_id: s.shot_id } }
      return emptyVideoResult(s.shot_index)
    })
    for (const v of prev) if (!used.has(v)) merged.push(v)

    const cfg = readProjectConfig(abs, root)
    const patch: Partial<DramaTask> = {
      project_root: root,
      project_dir: rel,
      aspect_ratio: cfg.aspect_ratio || target.aspect_ratio,
      storyboard_notes: parsed.notes.length > 0 ? parsed.notes : undefined,
      motion_prompts: Object.keys(motion).length > 0 ? motion : undefined,
      shots: parsed.shots,
      storyboard: { shots: parsed.shots },
      video_results: merged,
    }
    // 流水线正在等确认时**不能**动状态：waitConfirm 看到状态变化会当成「已确认」，
    // 直接把还没给人看过的稿子往下推
    if (!runningDramas.has(bindId)) {
      patch.status = 'paused_video'
      patch.message = `已绑定项目 ${rel}：以《分镜.md》为准，共 ${parsed.shots.length} 镜`
      patch.step = 'step4'
    }
    updateTask(target, patch)
    normalizeTask(target)

    return {
      status: 200,
      data: {
        ok: true,
        drama_id: bindId,
        shots: parsed.shots.length,
        aspect_ratio: target.aspect_ratio || null,
        locks: parsed.shots.reduce((n, s) => n + (s.lock_ids?.length || 0), 0),
        motion_prompts: Object.keys(motion).length,
        notes: parsed.notes,
        warnings,
      },
    }
  }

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
        lock_misses: lockMissesAll(statusTask),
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
  // 1.4.0 D5：把任务归入 / 移出统一项目（空串 = 取消归档），同时回写项目引用的 dramaIds
  if (method === 'POST' && parts[1] === 'project') {
    const raw = typeof body?.project_id === 'string' ? body.project_id.trim() : ''
    if (raw === '') {
      delete task.project_id
      updateTask(task, { project_id: undefined })
      return { status: 200, data: { ok: true, project_id: null } }
    }
    try { stampProjectRef(raw, { dramaId: id }) } catch { /* 项目层失败不影响任务本身 */ }
    updateTask(task, { project_id: raw })
    return { status: 200, data: { ok: true, project_id: raw } }
  }
  if (method === 'POST' && parts[1] === 'stop') { updateTask(task, { status: 'stopped', message: '已停止' }); runningDramas.delete(id); return { status: 200, data: { ok: true } } }
  // POST /drama/:id/resume —— 按**已有产物**续跑，绝不回退到 Step 1 覆盖产物
  if (method === 'POST' && parts[1] === 'resume') {
    if (runningDramas.has(id) || batchingDramas.has(id)) {
      return { status: 409, data: { error: '这个任务正在运行，等它结束再恢复' } }
    }
    const point = resumePoint(task)

    // 镜头阶段没有「流水线」可续：只把进程中断留下的远端单取回来，
    // 取不回来的留给用户点「生成」——恢复按钮本身不许产生新的扣费。
    if (point === 'video') {
      const targets = (task.video_results || [])
        .filter(vr => (vr.versions || []).some(v => v.remote_job_id && v.interrupted && v.status !== 'completed'))
        .map(vr => vr.shot_index)
      if (targets.length === 0) {
        updateTask(task, { status: 'paused_video', message: '没有可取回的中断任务；需要新素材请点「生成」' })
        return { status: 200, data: { ok: true, resume: 'video', targets: [], message: task.message } }
      }
      runningDramas.add(id)
      markGenerationActive(task)
      updateTask(task, { message: `正在按远端任务取回 ${targets.length} 个中断镜头（不重新提交）…` })
      void (async () => {
        try {
          for (const idx of targets) {
            if (task.status === 'stopped') break
            await runShotVideo(task, idx, host, { allowSubmit: false })
          }
        } finally {
          runningDramas.delete(id)
          settleTaskStatus(task)
        }
      })()
      return { status: 200, data: { ok: true, resume: 'video', targets } }
    }

    runningDramas.add(id)
    markGenerationActive(task)
    resolveApiKey(getVendor(task.text_model))
      .then(k => runPipeline(task, k, point))
      .catch(e => {
        runningDramas.delete(id)
        updateTask(task, { status: 'failed', message: `恢复失败：${e instanceof Error ? e.message : String(e)}` })
      })
    return { status: 200, data: { ok: true, resume: point } }
  }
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
      // 进程重启后没有流水线在等这个状态：不补一条，点了确认就永远停在 step2
      ensurePipeline(task, host, 'script')
    } else if (field === 'script') {
      updateTask(task, {
        ...(content ? { edited_script: content, script: content } : {}),
        status: 'step3',
        message: '剧本已确认，正在生成分镜...',
      })
      ensurePipeline(task, host, 'storyboard')
    }
    else if (field === 'assets' && action === 'approve') {
      // User approved assets → advance pipeline past paused_assets
      // The pipeline's waitConfirm detects status change from 'paused_assets'
      if (task.status === 'paused_assets') updateTask(task, { status: 'step4', message: '素材已确认，准备生成视频...' })
      ensurePipeline(task, host, 'video')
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
        // 锁校验放在**返回之前**同步做：拦下时不产生任何网络请求与费用，
        // 界面这一跳就能拿到红字，不必等下一次轮询
        const misses = lockMissesForShot(task, shot_index)
        if (misses.length > 0 && body?.force !== true) {
          const lockShot = (task.shots || task.storyboard?.shots || []).find(s => s.shot_index === shot_index)
          const labels = lockLabelsForFaces(lockShot, misses)
          vr.error = labels.map(m => `锁未命中：${m}`).join('；')
          updateTask(task, { video_results: task.video_results, message: `镜头 ${shot_index} 被连续性锁拦下` })
          return {
            status: 409,
            data: {
              error: `镜头 ${shot_index} ${vr.error}。确认无误后可用「强制生成（记录原因）」继续。`,
              lock_misses: misses,
              lock_ids: labels,
              shot_index,
            },
          }
        }
        if (body?.force === true && misses.length > 0 && !String(body?.force_reason || '').trim()) {
          const lockShot = (task.shots || task.storyboard?.shots || []).find(s => s.shot_index === shot_index)
          return {
            status: 400,
            data: { error: '强制生成必须填写原因', lock_misses: misses, lock_ids: lockLabelsForFaces(lockShot, misses), shot_index },
          }
        }
        applyCostSetting(task, body.cost_per_second)
        markGenerationActive(task)
        updateTask(task, { video_results: task.video_results, status: task.status, message: `镜头 ${shot_index} 生成中...` })
        void runShotVideo(task, shot_index, host, {
          force: body?.force === true,
          force_reason: String(body?.force_reason || ''),
        })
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

  // ── T2：成片出厂预检 2.0（规格 / 色彩 / 响度 / 画质缺陷）───────────────
  //
  // 与 preflight 分开：黑场 / 冻结 / 响度都要**解码整条片**，塞进 preflight
  // 会让每次审核都多跑一遍完整解码。这条只在人点「出厂预检」时触发。
  if ((method === 'GET' || method === 'POST') && parts[1] === 'spec') {
    const source = resolveSpecSource(task, body?.file)
    if (!source) {
      const explicit = typeof body?.file === 'string' && body.file.trim() !== ''
      return {
        status: 400,
        data: {
          error: explicit
            ? `指定的成片不存在或不是有效文件：${String(body.file)}`
            : '还没有成片可检查：先在「成片区」点「合成成片」。',
        },
      }
    }
    const profile: SpecProfile = normalizeSpecProfile(body?.profile)
    const r = await runSpecCheck(source.abs, profile)
    if (!r.ok) return { status: 400, data: { error: r.error, specReport: [] } }
    return {
      status: 200,
      data: {
        ok: true,
        file: source.name,
        url: `/agnes-studio/api/media/${task.drama_id}/${source.name}`,
        specReport: r.specReport,
        profile,
        analysis_error: r.analysisError ?? null,
        duration_ms: r.durationMs,
        checked_at: Date.now(),
      },
    }
  }

  // ── T2：一键归一化（二次转码 → final-normalized.mp4 + spec-report.json）──
  //
  // 归一化会**重新编码**（有画质损失），所以要求请求体显式带 confirm:true：
  // 界面负责让用户确认（二次点击 / 勾选），接口这道闸保证「没确认就不会跑」。
  if (method === 'POST' && parts[1] === 'normalize') {
    if (body?.confirm !== true) {
      return {
        status: 400,
        data: { error: '归一化会把成片重新编码一遍（二次转码，有画质损失），需要先在界面确认后再调用。' },
      }
    }
    const source = resolveSpecSource(task, body?.file, { skipNormalized: true })
    if (!source) {
      return { status: 400, data: { error: '还没有可归一化的原始成片（final.mp4 / final-subbed.mp4）：先合成。' } }
    }
    const ff = await ffmpegStatus()
    if (!ff.available) return { status: 400, data: { error: ff.hint || '未找到 ffmpeg，无法归一化。' } }

    const profile: SpecProfile = normalizeSpecProfile(body?.profile)
    const dir = dramaDir(task.drama_id)
    const outAbs = join(dir, 'final-normalized.mp4')
    // 先写临时文件、成功后再替换：① 源与输出相同 ffmpeg 会以「Output same as
    // Input」拒绝原地改写（显式 file=final-normalized.mp4 就会撞上）；② 转码
    // 中途失败时上一次的归一化成片仍然完好，绝不留半截文件。
    const tmpAbs = join(dir, `final-normalized.tmp-${Date.now()}.mp4`)
    const run = await normalizeCut(source.abs, tmpAbs, profile)
    if (!run.ok) {
      try { rmSync(tmpAbs, { force: true }) } catch { /* ignore */ }
      return { status: 400, data: { error: run.error, skipped: run.skipped, warnings: run.warnings } }
    }
    try {
      renameSync(tmpAbs, outAbs)
    } catch (e) {
      try { rmSync(tmpAbs, { force: true }) } catch { /* ignore */ }
      return {
        status: 400,
        data: {
          error: `归一化成品落盘失败：${e instanceof Error ? e.message : String(e)}`,
          skipped: run.skipped,
          warnings: run.warnings,
        },
      }
    }

    // 归一化后的实测规格写成 spec-report.json，和成片一起交付
    const check = await runSpecCheck(outAbs, profile)
    const warnings = [...run.warnings]
    const reportDoc = {
      drama_id: task.drama_id,
      generated_at: Date.now(),
      source: source.name,
      output: 'final-normalized.mp4',
      profile,
      ok: check.ok,
      error: check.error ?? null,
      analysis_error: check.analysisError ?? null,
      spec_report: check.specReport,
      applied: run.applied,
      skipped: run.skipped,
      warnings,
    }
    try {
      writeFileSync(join(dir, 'spec-report.json'), JSON.stringify(reportDoc, null, 2), 'utf8')
    } catch (e) {
      // 报告文件写不进去不影响成片交付，但必须说清楚（接口里的报告仍可用）
      warnings.push(`spec-report.json 写入失败：${e instanceof Error ? e.message : String(e)}（接口返回的报告仍然可用）`)
    }

    return {
      status: 200,
      data: {
        ok: true,
        file: 'final-normalized.mp4',
        url: `/agnes-studio/api/media/${task.drama_id}/final-normalized.mp4`,
        report_file: 'spec-report.json',
        report_url: `/agnes-studio/api/media/${task.drama_id}/spec-report.json`,
        specReport: check.ok ? check.specReport : [],
        spec_error: check.error ?? null,
        profile,
        applied: run.applied,
        skipped: run.skipped,
        warnings,
        duration_ms: run.durationMs,
      },
    }
  }

  // ── T3：投稿包（封面 ×2 + 发布文案，一键触发）──────────────────────────
  if (method === 'POST' && parts[1] === 'delivery') {
    const outcome = await runDelivery(task, host, body)
    if (!outcome.ok) {
      return { status: 400, data: { ok: false, error: outcome.error, warnings: outcome.warnings, dir: outcome.dir } }
    }
    // outcome.ok 在上面的分支里已经确认为 true，直接展开（再写 ok:true 会被覆盖）
    return { status: 200, data: { ...outcome } }
  }

  // POST /drama/:id/videos — generate shots by scope (background)
  if (method === 'POST' && parts[1] === 'videos') {
    if ((task.video_results || []).length === 0) {
      return { status: 400, data: { error: '还没有分镜，无法生成视频' } }
    }
    if (task.status === 'stopped') {
      return { status: 409, data: { error: '任务已停止，请先点「恢复」再批量生成' } }
    }
    // 任务级互斥：第二个「批量」请求在排队之前就被挡掉，而不是等它撞上镜头锁
    if (batchingDramas.has(id)) {
      return { status: 409, data: { error: '这个任务已经有一批镜头在生成，等它跑完再点' } }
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
    batchingDramas.add(id)
    void runShotVideos(task, targets, host, {
      force: body?.force === true,
      force_reason: String(body?.force_reason || ''),
    }).finally(() => batchingDramas.delete(id))
    return { status: 200, data: { ok: true, queued: targets.length, scope, shots: targets } }
  }

  // POST /drama/:id/merge — 合成成片（默认只拼 approved）
  if (method === 'POST' && parts[1] === 'merge') {
    const result = await mergeDrama(task, {
      subtitles: body?.subtitles === true,
      reencode: body?.reencode === true,
      include_unreviewed: body?.include_unreviewed === true,
      // T4 画面修复链：形状不对 / 字段缺失都由 applyPictureFixes 内部按「关」处理，
      // 不传就完全走 1.1.8 的老路，绝不因为一个脏字段让合成报错。
      fix: body?.fix,
    })
    if (!result.ok) return { status: 400, data: { error: result.error, report: result.report } }
    const file = basename(result.file || '')
    const urls = (name: string): string => `/agnes-studio/api/media/${task.drama_id}/${name}`
    return {
      status: 200,
      data: {
        ok: true,
        shots: result.shots,
        duration: result.duration,
        mode: result.mode,
        voiced: result.voiced ?? 0,
        voice_warning: result.voice_warning ?? null,
        file,
        url: `/agnes-studio/api/media/${task.drama_id}/${file}`,
        // T3 字幕交付包：三个文件名 + 可直接打开的地址，前端据此展示「交付物」。
        // 没有字幕时为 null（不给空文件、也不给 404 的链接）。
        subtitles: result.subtitles
          ? {
              ...result.subtitles,
              urls: {
                srt: urls(result.subtitles.srt),
                ass: urls(result.subtitles.ass),
                vtt: urls(result.subtitles.vtt),
              },
            }
          : null,
        // T4 修复链报告：applied / skipped / cropped 都在里面，缺滤镜时如实可见。
        fix: result.fix ?? null,
        fix_warning: result.fix_warning ?? null,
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
        lock_misses: lockMissesAll(task),
        project_dir: task.project_dir ?? null,
        aspect_ratio: task.aspect_ratio ?? null,
        final: existsSync(join(dramaDir(task.drama_id), 'final.mp4')),
      },
    }
  }

  // ── P0-2 首尾帧接力 ────────────────────────────────────────────────────
  // POST /drama/:id/frame —— 从某个已通过版本抽帧，接到本镜的首/尾帧上
  if (method === 'POST' && parts[1] === 'frame') {
    const shotIndex = Number(body?.shot_index)
    const at: 'first' | 'last' = body?.at === 'first' ? 'first' : 'last'
    const shots = task.shots || task.storyboard?.shots || []
    const shot = shots.find(s => s.shot_index === shotIndex)
    if (!shot) return { status: 404, data: { error: `镜头 ${shotIndex} 不存在` } }

    const srcIndex = body?.from_shot_index !== undefined && body?.from_shot_index !== null
      ? Number(body.from_shot_index)
      : shotIndex
    const srcVr = (task.video_results || []).find(r => r.shot_index === srcIndex)
    if (!srcVr) return { status: 404, data: { error: `镜头 ${srcIndex} 还没有视频` } }

    // 承接上一镜必须用**已通过版本**：没审过的画面接过来，等于把没验收的东西
    // 变成下游所有镜头的起点，而且它已经是「需重做」状态
    const approved = srcVr.approved_version_id
      ? srcVr.versions.find(v => v.id === srcVr.approved_version_id)
      : undefined
    if (srcIndex !== shotIndex && (!approved || srcVr.review_status !== 'approved')) {
      return {
        status: 409,
        data: { error: `镜头 ${srcIndex} 还没有「已通过」的版本，不能承接它的${at === 'last' ? '末帧' : '首帧'}。先审核通过那一镜。` },
      }
    }
    const source = approved || [...srcVr.versions].reverse().find(v => v.status === 'completed')
    if (!source) return { status: 400, data: { error: `镜头 ${srcIndex} 没有可抽帧的视频` } }

    const srcFile = join(dramaDir(task.drama_id), basename(source.file))
    const outName = `frame-${shotIndex}-${at}.jpg`
    const outAbs = join(dramaDir(task.drama_id), outName)
    const drawn = await extractFrame(srcFile, at, outAbs)
    if (!drawn.ok) return { status: 500, data: { error: `抽帧失败：${drawn.error}` } }

    if (at === 'first') shot.first_frame = outName
    else shot.last_frame = outName
    updateTask(task, { shots: task.shots, storyboard: task.storyboard })
    return {
      status: 200,
      data: { ok: true, shot_index: shotIndex, at, file: outName, from_shot_index: srcIndex, from_version: source.id },
    }
  }

  // ── P1-4 角色 / 场景资产图 ────────────────────────────────────────────
  if (method === 'POST' && parts[1] === 'asset') {
    const action = String(body?.action || '')
    const idx = Number(body?.asset_index)
    const assets = task.assets || []
    const asset = assets[idx]
    if (!asset) return { status: 404, data: { error: `素材 ${body?.asset_index} 不存在` } }

    // 读图：素材存在 dramas/<id>/assets/ 下，而媒体路由只放行 basename，
    // 所以子目录文件走这条按需转 data URL 的路，task.json 里不留 base64
    if (action === 'read') {
      const abs = asset.local_file ? dramaSubPath(task.drama_id, asset.local_file) : null
      if (!abs || !existsSync(abs) || statSync(abs).size === 0) {
        return { status: 404, data: { error: '素材图片文件不存在' } }
      }
      const buf = readFileSync(abs)
      const ext = extname(abs).toLowerCase()
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
      return { status: 200, data: { ok: true, data_url: `data:${mime};base64,${buf.toString('base64')}` } }
    }

    if (action === 'approve' || action === 'unapprove') {
      asset.approved = action === 'approve'
      if (asset.approved && asset.status !== 'done') {
        return { status: 400, data: { error: '还没有生成成功的图片，无法通过' } }
      }
      updateTask(task, { assets: task.assets, message: `${asset.name}：${asset.approved ? '已通过，将作为参考图' : '已取消通过'}` })
      return { status: 200, data: { ok: true, approved: asset.approved === true } }
    }

    if (action !== 'generate') {
      return { status: 400, data: { error: `未知素材动作「${action}」` } }
    }

    const prompt = String(body?.prompt || asset.img_prompt || asset.prompt_en || asset.desc || '').trim()
    if (!prompt) return { status: 400, data: { error: `素材「${asset.name}」没有可用的图片提示词` } }

    const model = modelFor('image', body?.model || task.image_model)
    asset.status = 'generating'
    updateTask(task, { assets: task.assets, message: `正在生成素材图：${asset.name}…` })
    try {
      const res = await host.call(getVendor(model), '/v1/images/generations', {
        method: 'POST',
        timeoutMs: 240_000,
        body: {
          model, prompt,
          size: String(body?.size || '1024x1024'),
          extra_body: { response_format: 'url' },
        },
      })
      const url = String(res?.data?.[0]?.url || res?.url || '')
      if (!url) throw new Error('图片接口未返回地址')
      const dir = join(dramaDir(task.drama_id), 'assets')
      mkdirSync(dir, { recursive: true })
      const safe = asset.name.replace(/[^\w一-龥-]+/g, '_').slice(0, 40) || `asset${idx}`
      const fileName = `asset-${idx}-${safe}.png`
      await downloadWithRetry(url, join(dir, fileName), 3)
      asset.local_file = `assets/${fileName}`
      asset.image_url = undefined   // 远端 URL 可能过期；本地文件才是真相
      asset.status = 'done'
      asset.error = undefined
      updateTask(task, { assets: task.assets, message: `素材图已生成：${asset.name}` })
      return { status: 200, data: { ok: true, asset_index: idx, local_file: asset.local_file } }
    } catch (e) {
      asset.status = 'error'
      asset.error = e instanceof Error ? e.message : String(e)
      updateTask(task, { assets: task.assets, message: `素材图生成失败：${asset.name}` })
      return { status: 502, data: { error: asset.error, asset_index: idx } }
    }
  }

  // ── C5 字幕样式模板 ─────────────────────────────────────────────────────
  if (method === 'POST' && parts[1] === 'subtitle-style') {
    const style = String(body?.style ?? '').trim().toLowerCase()
    if (!(SUBTITLE_STYLES as readonly string[]).includes(style)) {
      return { status: 400, data: { error: `未知字幕样式「${style}」；可选：${SUBTITLE_STYLES.join(' / ')}` } }
    }
    updateTask(task, { subtitle_style: style as SubtitleStyle, message: `字幕样式已切换为 ${style}` })
    return { status: 200, data: { ok: true, subtitle_style: style } }
  }

  // ── C1 BGM 上传（dataUrl / 曲库 rel）────────────────────────────────────
  if (method === 'POST' && parts[1] === 'bgm') {
    const imp = importDramaBgm(task, { dataUrl: body?.dataUrl, filename: body?.filename, rel: body?.rel })
    if (!imp.ok || !imp.bgm_file) return { status: 400, data: { error: imp.error || 'BGM 导入失败' } }
    updateTask(task, { bgm_file: imp.bgm_file, message: `BGM 已更新：${imp.bgm_file}` })
    const encoded = imp.bgm_file.split('/').map(encodeURIComponent).join('/')
    return {
      status: 200,
      data: {
        ok: true,
        bgm_file: imp.bgm_file,
        bytes: imp.bytes,
        url: `/agnes-studio/api/media/${task.drama_id}/${encoded}`,
      },
    }
  }

  // ── C4 配音先行（只估算时长给建议，不改镜头时长；带缓存避免重复扣费）──
  if (method === 'POST' && parts[1] === 'voice-first') {
    const r = await runVoiceFirst(task, host)
    if (!r.ok) {
      return {
        status: r.status,
        data: { ok: false, error: r.error, ...(r.shot_index !== undefined ? { shot_index: r.shot_index } : {}) },
      }
    }
    return { status: 200, data: { ok: true, shots: r.shots, totalMs: r.totalMs } }
  }

  // ── C8 多语言翻译（台词 → task.translations[lang]）────────────────────
  if (method === 'POST' && parts[1] === 'translate') {
    const lang = String(body?.lang ?? '').trim()
    if (lang === '') return { status: 400, data: { error: '缺少目标语言 lang' } }
    if (lang.length > 20) return { status: 400, data: { error: 'lang 过长（应为语言代码或名称，如 en / ja / 英语）' } }
    const shots = (task.shots || task.storyboard?.shots || []).filter(s => String(s.dialogue ?? '').trim() !== '')
    if (shots.length === 0) return { status: 400, data: { error: '没有任何镜头带台词，无法翻译' } }
    const model = task.text_model || 'deepseek-chat'
    const vendor = getVendor(model)
    try { await host.resolveKey(vendor) } catch (e) {
      return { status: 400, data: { error: `翻译需要文本模型 Key：${e instanceof Error ? e.message : String(e)}` } }
    }
    const systemPrompt =
      `你是短剧本地化翻译。把每个镜头的台词翻译成目标语言（${lang}）。\n` +
      '要求：保留角色口吻与情绪；译文简洁，长度尽量不超过原文的 1.6 倍（便于字幕显示）；不要添加解释。\n' +
      '只输出 JSON：{"translations":[{"index":1,"translated":"..."}]}。index 用给定镜号。'
    const userPrompt = JSON.stringify({
      lang,
      lines: shots.map(s => ({
        index: s.shot_index,
        speaker: s.dialogue_speaker ?? (s.characters && s.characters[0]) ?? '',
        text: String(s.dialogue ?? '').trim(),
        ...(s.sfx ? {} : {}),
      })),
    })
    let content = ''
    try {
      const res = await host.call(vendor, '/chat/completions', {
        method: 'POST',
        timeoutMs: 180_000,
        body: {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.2,
          max_tokens: 4096,
        },
      })
      content = String(res?.choices?.[0]?.message?.content ?? '')
      if (content.trim() === '') throw new Error('文本模型返回空内容')
    } catch (e) {
      return { status: 502, data: { error: `翻译失败：${e instanceof Error ? e.message : String(e)}` } }
    }
    const map = parseTranslationJson(content, shots)
    if (map.size === 0) {
      return {
        status: 502,
        data: { error: `翻译模型没有返回可解析的 JSON 译文；原始响应：${content.slice(0, 200)}` },
      }
    }
    const lines = shots.map(s => ({
      index: s.shot_index,
      zh: String(s.dialogue ?? '').trim(),
      translated: map.get(s.shot_index) ?? '',
    }))
    const missing = lines.filter(l => l.translated === '').map(l => l.index)
    const stored: Record<string, string> = { ...(task.translations?.[lang] ?? {}) }
    for (const l of lines) if (l.translated !== '') stored[String(l.index)] = l.translated
    const translations = { ...(task.translations ?? {}), [lang]: stored }
    updateTask(task, {
      translations,
      translate_lang: lang,
      message: `已翻译 ${lines.length - missing.length}/${lines.length} 镜台词（${lang}）`,
    })
    return {
      status: 200,
      data: {
        ok: true,
        lang,
        lines,
        ...(missing.length > 0 ? { warnings: [`镜头 ${missing.join('、')} 未返回译文，已保留空值`] } : {}),
      },
    }
  }

  // ── D6 审阅批注（按版本保存）──────────────────────────────────────────
  if (method === 'POST' && parts[1] === 'comment') {
    const action = String(body?.action ?? 'add').trim().toLowerCase()
    if (!['add', 'resolve', 'delete', 'update'].includes(action)) {
      return { status: 400, data: { error: `未知批注动作「${action}」；可选 add / resolve / update / delete` } }
    }
    const shotIndex = Number(body?.shot_index)
    if (!Number.isFinite(shotIndex)) return { status: 400, data: { error: '缺少有效的 shot_index' } }
    const picked = pickCommentVersion(task, shotIndex, body?.version_id)
    if (!picked.ok) return { status: picked.status, data: { error: picked.error } }
    const rawComment = body?.comment
    const cObj: Record<string, any> = rawComment && typeof rawComment === 'object'
      ? rawComment as Record<string, any>
      : (typeof rawComment === 'string' ? { text: rawComment } : {})
    const commentId = String(body?.comment_id ?? cObj.id ?? body?.id ?? '').trim()
    // 非 add 动作：当前版本找不到该批注时，在同一个镜头的其它版本里找
    // （旧版本各自保留评论；客户端只传 comment_id 也能定位）
    let version = picked.version
    if (action !== 'add' && commentId !== '' && !(version.comments ?? []).some(c => c.id === commentId)) {
      const other = picked.vr.versions.find(v => v !== version && (v.comments ?? []).some(c => c.id === commentId))
      if (other) version = other
    }
    if (!Array.isArray(version.comments)) version.comments = []
    let resultComment: DramaComment | undefined

    if (action === 'add') {
      const text = String(cObj.text ?? body?.text ?? '').trim()
      if (text === '') return { status: 400, data: { error: '批注内容 text 不能为空' } }
      if (text.length > 4000) return { status: 400, data: { error: '批注内容过长（上限 4000 字）' } }
      const comment: DramaComment = {
        id: String(cObj.id ?? `c-${randomUUID().slice(0, 8)}`),
        text,
        resolved: cObj.resolved === true,
        createdAt: Date.now(),
        ...(normalizeCommentTimecode(cObj.timecodeStart ?? body?.timecode_start ?? body?.timecodeStart) !== undefined
          ? { timecodeStart: normalizeCommentTimecode(cObj.timecodeStart ?? body?.timecode_start ?? body?.timecodeStart) } : {}),
        ...(normalizeCommentTimecode(cObj.timecodeEnd ?? body?.timecode_end ?? body?.timecodeEnd) !== undefined
          ? { timecodeEnd: normalizeCommentTimecode(cObj.timecodeEnd ?? body?.timecode_end ?? body?.timecodeEnd) } : {}),
        ...(typeof (cObj.category ?? body?.category) === 'string' && String(cObj.category ?? body?.category).trim() !== ''
          ? { category: String(cObj.category ?? body?.category).trim().slice(0, 40) } : {}),
        ...(typeof (cObj.severity ?? body?.severity) === 'string' && String(cObj.severity ?? body?.severity).trim() !== ''
          ? { severity: String(cObj.severity ?? body?.severity).trim().slice(0, 20) } : {}),
        ...(typeof (cObj.author ?? body?.author) === 'string' && String(cObj.author ?? body?.author).trim() !== ''
          ? { author: String(cObj.author ?? body?.author).trim().slice(0, 60) } : {}),
      }
      if (version.comments.some(c => c.id === comment.id)) {
        return { status: 409, data: { error: `批注 id ${comment.id} 已存在` } }
      }
      version.comments.push(comment)
      resultComment = comment
    } else {
      if (commentId === '') return { status: 400, data: { error: `${action} 需要指定批注 id（comment.id 或 comment_id）` } }
      const idx = version.comments.findIndex(c => c.id === commentId)
      if (idx < 0) return { status: 404, data: { error: `批注 ${commentId} 不存在（版本 ${version.id}）` } }
      const existing = version.comments[idx]!
      if (action === 'delete') {
        version.comments.splice(idx, 1)
      } else if (action === 'resolve') {
        const nextResolved = body?.resolved !== undefined
          ? body.resolved === true
          : (cObj.resolved !== undefined ? cObj.resolved === true : true)
        existing.resolved = nextResolved
        existing.updatedAt = Date.now()
        resultComment = existing
      } else {
        if (cObj.text !== undefined || body?.text !== undefined) {
          const text = String(cObj.text ?? body?.text ?? '').trim()
          if (text === '') return { status: 400, data: { error: '批注内容 text 不能为空' } }
          if (text.length > 4000) return { status: 400, data: { error: '批注内容过长（上限 4000 字）' } }
          existing.text = text
        }
        const tcStart = normalizeCommentTimecode(cObj.timecodeStart ?? body?.timecode_start ?? body?.timecodeStart)
        if (tcStart !== undefined) existing.timecodeStart = tcStart
        else if (cObj.timecodeStart === null || body?.timecode_start === null) existing.timecodeStart = undefined
        const tcEnd = normalizeCommentTimecode(cObj.timecodeEnd ?? body?.timecode_end ?? body?.timecodeEnd)
        if (tcEnd !== undefined) existing.timecodeEnd = tcEnd
        else if (cObj.timecodeEnd === null || body?.timecode_end === null) existing.timecodeEnd = undefined
        if (typeof (cObj.category ?? body?.category) === 'string') existing.category = String(cObj.category ?? body?.category).trim().slice(0, 40) || undefined
        if (typeof (cObj.severity ?? body?.severity) === 'string') existing.severity = String(cObj.severity ?? body?.severity).trim().slice(0, 20) || undefined
        if (typeof (cObj.author ?? body?.author) === 'string') existing.author = String(cObj.author ?? body?.author).trim().slice(0, 60) || undefined
        if (body?.resolved !== undefined || cObj.resolved !== undefined) existing.resolved = (body?.resolved ?? cObj.resolved) === true
        existing.updatedAt = Date.now()
        resultComment = existing
      }
    }
    updateTask(task, {
      video_results: task.video_results,
      message: `镜头 ${shotIndex} 版本 ${version.id}：${action === 'delete' ? '删除批注' : action === 'resolve' ? '更新批注状态' : action === 'update' ? '更新批注' : '添加批注'}`,
    })
    return {
      status: 200,
      data: {
        ok: true,
        shot_index: shotIndex,
        version_id: version.id,
        ...(resultComment ? { comment: resultComment } : { deleted: commentId }),
        comments: version.comments,
      },
    }
  }

  // ── D6 批注导出 CSV（UTF-8 BOM）───────────────────────────────────────
  if (method === 'POST' && parts[1] === 'comments' && parts[2] === 'export') {
    const header = ['镜号', '版本', '状态', '时间码', '分类', '意见', '是否解决']
    const rows: string[] = [header.map(csvCell).join(',')]
    let count = 0
    const sorted = [...(task.video_results || [])].sort((a, b) => a.shot_index - b.shot_index)
    for (const vr of sorted) {
      for (const v of vr.versions || []) {
        for (const c of v.comments || []) {
          const tcStart = c.timecodeStart !== undefined ? c.timecodeStart : undefined
          const tcEnd = c.timecodeEnd !== undefined ? c.timecodeEnd : undefined
          const timecode = tcStart !== undefined && tcEnd !== undefined
            ? `${tcStart}-${tcEnd}`
            : tcStart !== undefined
              ? String(tcStart)
              : tcEnd !== undefined ? String(tcEnd) : ''
          rows.push([
            vr.shot_index,
            v.id,
            v.status,
            timecode,
            c.category ?? '',
            c.text,
            c.resolved ? '是' : '否',
          ].map(csvCell).join(','))
          count++
        }
      }
    }
    const csv = '\uFEFF' + rows.join('\r\n') + '\r\n'
    return { status: 200, data: { ok: true, csv, count } }
  }

  // ── P1-5 声纹配音 ──────────────────────────────────────────────────────
  if (method === 'POST' && parts[1] === 'voice') {
    const action = String(body?.action || '')
    const shots = task.shots || task.storyboard?.shots || []

    if (action === 'settings') {
      const patch: Partial<DramaTask> = {}
      if (body?.voice_map && typeof body.voice_map === 'object') {
        patch.voice_map = Object.fromEntries(
          Object.entries(body.voice_map as Record<string, unknown>)
            .filter(([, v]) => typeof v === 'string')
            .map(([k, v]) => [k, String(v)]),
        )
      }
      if (body?.voice_profiles !== undefined) {
        if (body.voice_profiles === null) patch.voice_profiles = undefined
        else if (typeof body.voice_profiles === 'object') {
          const next: Record<string, DramaVoiceProfile> = {}
          for (const [name, raw] of Object.entries(body.voice_profiles as Record<string, unknown>)) {
            if (raw === null || raw === undefined) continue
            const p = normalizeVoiceProfile(raw)
            if (!p) return { status: 400, data: { error: `角色「${name}」的声线档案不合法（检查 provider / voice_id / 参数范围）` } }
            next[name] = p
          }
          patch.voice_profiles = next
        } else {
          return { status: 400, data: { error: 'voice_profiles 需为对象（角色 → 声线档案）' } }
        }
      }
      if (body?.bgm_file !== undefined) {
        const val = String(body.bgm_file || '').trim()
        if (val === '') patch.bgm_file = undefined
        else if (resolveMusicRel(val)) {
          // 从曲库/短剧目录里挑的歌：复制进本剧目录，成片不依赖外部文件
          const imp = importDramaBgm(task, { rel: val })
          if (!imp.ok) return { status: 400, data: { error: imp.error } }
          patch.bgm_file = imp.bgm_file
        } else {
          patch.bgm_file = val
        }
      }
      if (body?.bgm_volume !== undefined) {
        const v = Number(body.bgm_volume)
        patch.bgm_volume = isFinite(v) && v >= 0 ? Math.min(1, v) : 0.4
      }
      if (body?.bgm_loop !== undefined) patch.bgm_loop = body.bgm_loop !== false
      if (body?.bgm_fade_in !== undefined) {
        const v = Number(body.bgm_fade_in)
        patch.bgm_fade_in = Number.isFinite(v) && v >= 0 ? Math.min(60, v) : 0.5
      }
      if (body?.bgm_fade_out !== undefined) {
        const v = Number(body.bgm_fade_out)
        patch.bgm_fade_out = Number.isFinite(v) && v >= 0 ? Math.min(60, v) : 1.5
      }
      if (body?.bgm_ducking !== undefined) {
        const v = Number(body.bgm_ducking)
        patch.bgm_ducking = Number.isFinite(v) && v >= 0 ? Math.min(1, v) : 0.4
      }
      if (body?.loudness_target !== undefined) {
        if (body.loudness_target === null || body.loudness_target === false) patch.loudness_target = 0
        else {
          const v = Number(body.loudness_target)
          patch.loudness_target = Number.isFinite(v) ? Math.min(0, Math.max(-60, v)) : -14
        }
      }
      if (body?.keep_native_audio !== undefined) patch.keep_native_audio = body.keep_native_audio === true
      if (body?.native_audio_mode !== undefined) {
        const m = String(body.native_audio_mode || '').trim().toLowerCase()
        patch.native_audio_mode = m === 'mix' ? 'mix' : 'replace'
      }
      if (body?.language !== undefined) {
        const lang = String(body.language || '').trim()
        patch.language = lang === '' ? undefined : lang.slice(0, 20)
      }
      if (body?.style_prompt !== undefined) {
        const sp = String(body.style_prompt || '').trim()
        patch.style_prompt = sp === '' ? undefined : sp.slice(0, 1000)
      }
      if (body?.speech_rate !== undefined) {
        const v = Number(body.speech_rate)
        patch.speech_rate = Number.isFinite(v) && v > 0 ? Math.min(2, Math.max(0.5, v)) : 1
      }
      if (body?.pause_ms !== undefined) {
        const v = Number(body.pause_ms)
        patch.pause_ms = Number.isFinite(v) && v >= 0 ? Math.min(20000, Math.round(v)) : 250
      }
      if (body?.reaction_tail !== undefined) {
        const v = Number(body.reaction_tail)
        patch.reaction_tail = Number.isFinite(v) && v >= 0 ? Math.min(10, v) : 0
      }
      if (body?.global_seed !== undefined) {
        const v = Number(body.global_seed)
        patch.global_seed = Number.isFinite(v) ? Math.trunc(v) : undefined
      }
      updateTask(task, patch)
      return {
        status: 200,
        data: {
          ok: true,
          voice_map: task.voice_map || {},
          voice_profiles: task.voice_profiles || {},
          bgm_file: task.bgm_file ?? null,
          bgm_volume: task.bgm_volume ?? 0.4,
          bgm_loop: task.bgm_loop !== false,
          bgm_fade_in: task.bgm_fade_in ?? 0.5,
          bgm_fade_out: task.bgm_fade_out ?? 1.5,
          bgm_ducking: task.bgm_ducking ?? 0.4,
          loudness_target: task.loudness_target ?? -14,
          keep_native_audio: task.keep_native_audio === true,
          native_audio_mode: task.native_audio_mode ?? 'replace',
          language: task.language ?? null,
          style_prompt: task.style_prompt ?? null,
          speech_rate: task.speech_rate ?? 1,
          pause_ms: task.pause_ms ?? 250,
          reaction_tail: task.reaction_tail ?? 0,
          global_seed: task.global_seed ?? null,
        },
      }
    }

    if (action === 'synthesize') {
      const shot = shots.find(s => s.shot_index === Number(body?.shot_index))
      if (!shot) return { status: 404, data: { error: `镜头 ${body?.shot_index} 不存在` } }
      try {
        const r = await synthesizeShotVoice(task, shot, host)
        updateTask(task, { shots: task.shots, storyboard: task.storyboard, message: r.ok ? `镜头 ${shot.shot_index} 配音完成` : `镜头 ${shot.shot_index} 配音失败：${r.error}` })
        if (!r.ok) return { status: 400, data: { error: r.error, shot_index: shot.shot_index } }
        return { status: 200, data: { ok: true, shot_index: shot.shot_index, audio_file: shot.audio_file, voice_id: shot.voice_id } }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        updateTask(task, { message: `配音失败：${msg}` })
        return { status: 502, data: { error: msg } }
      }
    }

    if (action === 'synthesize_all') {
      const targets = shots.filter(s => String(s.dialogue || '').trim() !== '')
      if (targets.length === 0) return { status: 400, data: { error: '没有任何镜头带台词，无需配音' } }
      if (batchingDramas.has(id)) return { status: 409, data: { error: '这个任务正在跑批处理，等它结束' } }
      const retryFailed = body?.retry_failed !== false
      batchingDramas.add(id)
      void (async () => {
        const failed: Array<{ shot_index: number; error: string }> = []
        try {
          let done = 0
          for (const s of targets) {
            if (task.status === 'stopped') break
            // 只重跑没有音轨的镜头；retry_failed=false 时连失败过的也跳过
            const hasAudio = Boolean(s.audio_file && dramaSubPath(task.drama_id, s.audio_file) && existsSync(dramaSubPath(task.drama_id, s.audio_file)!))
            if (hasAudio) { done++; continue }
            if (!retryFailed && s.audio_file) { done++; continue }
            updateTask(task, { message: `配音进度 ${done}/${targets.length}：镜头 ${s.shot_index}` })
            try {
              const r = await synthesizeShotVoice(task, s, host)
              if (!r.ok) failed.push({ shot_index: s.shot_index, error: r.error || '未知错误' })
            } catch (e) {
              failed.push({ shot_index: s.shot_index, error: e instanceof Error ? e.message : String(e) })
            }
            done++
          }
          updateTask(task, {
            shots: task.shots, storyboard: task.storyboard,
            message: failed.length === 0
              ? `全片配音完成（${done}/${targets.length}）`
              : `配音完成 ${done - failed.length}/${targets.length}，${failed.length} 镜失败：${failed.map(f => f.shot_index).join('、')}`,
          })
        } finally {
          batchingDramas.delete(id)
        }
      })()
      return { status: 200, data: { ok: true, queued: targets.length } }
    }

    if (action === 'reset') {
      const shot = shots.find(s => s.shot_index === Number(body?.shot_index))
      if (!shot) return { status: 404, data: { error: `镜头 ${body?.shot_index} 不存在` } }
      const abs = shot.audio_file ? dramaSubPath(task.drama_id, shot.audio_file) : null
      if (abs) { try { rmSync(abs, { force: true }) } catch { /* 已经不在了 */ } }
      shot.audio_file = undefined
      shot.subtitle_words = undefined
      updateTask(task, { shots: task.shots, storyboard: task.storyboard, message: `镜头 ${shot.shot_index} 的配音已清除` })
      return { status: 200, data: { ok: true } }
    }

    return { status: 400, data: { error: `未知配音动作「${action}」` } }
  }

  // ── 逐镜设置（种子 / 说话人）────────────────────────────────────────────
  // 只放行白名单字段：这是个通用 patch 口子，一旦接受任意字段就能被手拼请求
  // 改掉 shot_id、lock_faces 这类由创作文档决定的东西。
  if (method === 'POST' && parts[1] === 'shot') {
    const shotIndex = Number(body?.shot_index)
    const shots = task.shots || task.storyboard?.shots || []
    const shot = shots.find(s => s.shot_index === shotIndex)
    if (!shot) return { status: 404, data: { error: `镜头 ${shotIndex} 不存在` } }

    const touched: string[] = []
    if (body?.seed !== undefined) {
      if (body.seed === null || body.seed === '') shot.seed = undefined
      else {
        const n = Number(body.seed)
        if (!Number.isFinite(n)) return { status: 400, data: { error: '种子必须是整数' } }
        shot.seed = Math.trunc(n)
      }
      touched.push('种子')
    }
    if (body?.dialogue_speaker !== undefined) {
      shot.dialogue_speaker = String(body.dialogue_speaker || '').trim() || undefined
      touched.push('说话人')
    }
    if (body?.sfx !== undefined) {
      if (body.sfx === null) {
        shot.sfx = undefined
        touched.push('音效')
      } else if (!Array.isArray(body.sfx)) {
        return { status: 400, data: { error: 'sfx 需为数组：[{type, at: "start"|"end"|秒数, gain?}]' } }
      } else {
        const list: DramaSfxItem[] = []
        for (const raw of body.sfx) {
          if (!raw || typeof raw !== 'object') return { status: 400, data: { error: 'sfx 的元素需为对象' } }
          const item = raw as Record<string, unknown>
          const type = String(item.type ?? '').trim()
          if (!isSfxType(type)) {
            return { status: 400, data: { error: `未知音效类型「${type}」；可选：${SFX_TYPES.join(' / ')}` } }
          }
          const atRaw = item.at === undefined ? 'start' : item.at
          let at: 'start' | 'end' | number
          if (atRaw === 'start' || atRaw === 'end') at = atRaw
          else if (typeof atRaw === 'number' && Number.isFinite(atRaw)) at = atRaw
          else return { status: 400, data: { error: 'sfx.at 需为 "start" / "end" 或相对镜头起点的秒数' } }
          let gain: number | undefined
          if (item.gain !== undefined) {
            const g = Number(item.gain)
            if (!Number.isFinite(g) || g < 0 || g > 4) return { status: 400, data: { error: 'sfx.gain 需在 0~4 之间' } }
            gain = g
          }
          list.push({ type, at, ...(gain !== undefined ? { gain } : {}) })
          if (list.length > 8) return { status: 400, data: { error: '每镜最多 8 个音效' } }
        }
        shot.sfx = list.length > 0 ? list : undefined
        touched.push('音效')
      }
    }
    if (body?.audio_fx !== undefined) {
      if (body.audio_fx === null || body.audio_fx === '') {
        shot.audio_fx = undefined
        touched.push('对白滤镜')
      } else if (!isAudioFx(body.audio_fx)) {
        return { status: 400, data: { error: `未知 audio_fx「${String(body.audio_fx)}」；可选：${AUDIO_FX_TYPES.join(' / ')}` } }
      } else {
        shot.audio_fx = body.audio_fx
        touched.push('对白滤镜')
      }
    }
    if (body?.voice_provider !== undefined) {
      const raw = String(body.voice_provider ?? '').trim().toLowerCase()
      if (raw === '') shot.voice_provider = undefined
      else {
        const p = normalizeTtsProvider(raw)
        if (!p) return { status: 400, data: { error: `未知配音 provider「${raw}」；可选：mimo / minimax / edge` } }
        shot.voice_provider = p
      }
      touched.push('配音服务')
    }
    if (body?.voice_profile !== undefined) {
      if (body.voice_profile === null) shot.voice_profile = undefined
      else {
        const p = normalizeVoiceProfile(body.voice_profile)
        if (!p) return { status: 400, data: { error: 'voice_profile 不合法（检查 provider / voice_id / 参数范围）' } }
        shot.voice_profile = p
      }
      touched.push('声线覆盖')
    }
    if (body?.pause_ms !== undefined) {
      if (body.pause_ms === null) shot.pause_ms = undefined
      else {
        const v = Number(body.pause_ms)
        if (!Number.isFinite(v) || v < 0) return { status: 400, data: { error: 'pause_ms 需为非负数（毫秒）' } }
        shot.pause_ms = Math.min(20000, Math.round(v))
      }
      touched.push('停顿')
    }
    if (body?.reaction_tail !== undefined) {
      if (body.reaction_tail === null) shot.reaction_tail = undefined
      else {
        const v = Number(body.reaction_tail)
        if (!Number.isFinite(v) || v < 0) return { status: 400, data: { error: 'reaction_tail 需为非负数（秒）' } }
        shot.reaction_tail = Math.min(10, v)
      }
      touched.push('句末留白')
    }
    if (body?.speech_rate !== undefined) {
      if (body.speech_rate === null) shot.speech_rate = undefined
      else {
        const v = Number(body.speech_rate)
        if (!Number.isFinite(v) || v < 0.5 || v > 2) return { status: 400, data: { error: 'speech_rate 需在 0.5~2 之间' } }
        shot.speech_rate = v
      }
      touched.push('语速')
    }
    if (body?.language !== undefined) {
      const v = String(body.language ?? '').trim()
      shot.language = v === '' ? undefined : v.slice(0, 20)
      touched.push('语言')
    }
    if (touched.length === 0) return { status: 400, data: { error: '没有可更新的字段' } }

    updateTask(task, {
      shots: task.shots,
      storyboard: task.storyboard,
      message: `镜头 ${shotIndex}：已更新${touched.join('、')}`,
    })
    return { status: 200, data: { ok: true, shot_index: shotIndex } }
  }

  if (method === 'POST' && parts[1] === 'regenerate') { const { step } = body; if (step === 'story') updateTask(task, { story: undefined, edited_story: undefined, status: 'step1' }); else if (step === 'script') updateTask(task, { script: undefined, edited_script: undefined }); return { status: 200, data: { ok: true } } }
  return null
}

// ─── 启动恢复 ──────────────────────────────────────────────────────────────

/**
 * 启动时把磁盘上的任务收敛成「可恢复」的状态。
 *
 * 三条原则：
 *  1. **中断要留痕，不是抹掉**。带 `remote_job_id` 的残局保留 id 并标 `interrupted`，
 *     下一次「生成 / 恢复」先按 id 取回，绝不重新提交（重新提交就是双扣费）。
 *  2. **中断的镜头标 `rework`（原因「进程中断」）**，让人一眼看出这一镜需要重做，
 *     而不是混在「待审」里被误当成可进成片。
 *  3. **停在 `paused_*` 的任务不许标 failed**。它们本来就该停在那里等人；
 *     标成 failed 会让界面把「恢复」按钮和错误态一起摆出来，而实际上产物都在。
 */
export function rehydrateDramas(): void {
  try {
    if (!existsSync(DRAMA_DIR)) return
    const dirs = readdirSync(DRAMA_DIR)
    let count = 0
    for (const d of dirs) {
      const t = loadFromDisk(d)
      if (!t) continue
      dramaTasks.set(d, t)

      let interrupted = false
      for (const vr of t.video_results || []) {
        if (vr.status === 'generating') {
          const hasGood = vr.versions.some(v => v.status === 'completed')
          vr.status = hasGood ? 'completed' : 'failed'
          vr.error = '进程中断，待按远端任务取回'
          // 生成中断 ≠ 有人审过：退回重做，并写明原因，避免它混进「待审」
          if (vr.review_status !== 'approved') {
            vr.review_status = 'rework'
            vr.rework_reason = '进程中断'
            vr.reviewed_at = Date.now()
          }
          interrupted = true
        }
        for (const v of vr.versions) {
          if (v.status === 'generating') {
            v.status = 'failed'
            v.note = v.note || '进程中断'
            // 关键：**不删 remote_job_id**。删了就只能重新提交，钱白花一次
            v.interrupted = Boolean(v.remote_job_id)
            interrupted = true
          }
        }
      }

      // 合成中途挂掉：final.mp4 可能是半截文件，状态必须退回可操作的 paused_video
      if (t.status === 'merging') {
        updateTask(t, { status: 'paused_video', message: '进程重启导致合成中断，请重新合成' })
        count++
        continue
      }

      // 只有「流水线正跑在中间」的任务才标 failed；paused_* 本来就该停着等人
      if (['started', 'step1', 'step2', 'step3', 'step4'].includes(t.status)) {
        updateTask(t, { status: 'failed', message: '进程重启导致中断，点「重试」按已有产物续跑' })
        count++
        continue
      }

      if (interrupted) saveToDisk(t)
    }
    if (count) console.log(`[短剧] 已恢复 ${count} 个历史任务`)
  } catch (e) { console.error('[短剧] 恢复失败:', e) }
}
