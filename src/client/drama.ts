// ─── 短剧流水线客户端 API 模块 ─────────────────────────────────────────────
// 与 Host 端短剧 API 通信、管理任务状态、提供类型定义
// ─────────────────────────────────────────────────────────────────────────────
import { t } from './i18n.ts'

/** 1.4.0 D5：当前统一项目 id（localStorage `agnes-current-project`；全部/未归档返回 undefined）。 */
function currentUnifiedProjectId(): string | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    const raw = localStorage.getItem('agnes-current-project')
    if (raw === null || raw === '' || raw === 'all' || raw === 'unassigned') return undefined
    return raw
  } catch {
    return undefined
  }
}

// ─── 类型定义 ──────────────────────────────────────────────────────────────

/** 短剧任务状态 */
export interface DramaTask {
  drama_id: string;
  prompt: string;
  status: DramaStatus;
  step: string;
  message: string;
  // 文本内容
  story?: string;
  edited_story?: string;
  script?: string;
  edited_script?: string;
  storyboard?: { shots: DramaShot[] };
  shots?: DramaShot[];
  // 素材
  assets?: DramaAsset[];
  // 视频
  video_results?: VideoResult[];
  // 配置
  text_model: string;
  image_model: string;
  video_model: string;
  shot_duration: number;
  /** 视频单价（元/秒），只用于估算成本；0 表示不估算。 */
  cost_per_second?: number;

  // ── 绑定的创作项目 ──
  project_root?: string;
  project_dir?: string;
  /** 1.4.0 D5：统一 Project 层 id。 */
  project_id?: string;
  /** `short-drama.json#/format.aspect_ratio`（真实项目是 9:16）。 */
  aspect_ratio?: string;
  storyboard_notes?: string[];
  /** 《视频提示词.md》尾号 → 可复制正文。 */
  motion_prompts?: Record<string, string>;

  // ── 项目设置 ──
  voice_map?: Record<string, string>;
  bgm_file?: string;
  bgm_volume?: number;
  global_seed?: number;

  // ── 1.4.0 · 声音与表演（C1–C10 / D6 / D8）──
  bgm_loop?: boolean;
  bgm_fade_in?: number;
  bgm_fade_out?: number;
  bgm_ducking?: number;
  loudness_target?: number;
  keep_native_audio?: boolean;
  native_audio_mode?: 'replace' | 'mix';
  language?: string;
  subtitle_style?: string;
  speech_rate?: number;
  pause_ms?: number;
  reaction_tail?: number;
  voice_profiles?: Record<string, DramaVoiceProfile>;
  translations?: Record<string, Record<string, string>>;
  translate_lang?: string;

  /**
   * 连续性锁未命中的镜头（由状态接口带上）。
   * 没有此项 = 没绑定项目或全部命中。
   */
  lock_misses?: Array<{ shot_index: number; lock_ids: string[]; faces: string[] }>;

  // 时间戳
  created_at: number;
  updated_at: number;
}

export type DramaStatus =
  | 'started'
  | 'step1'
  | 'paused_story'
  | 'paused_script'
  | 'step2'
  | 'step3'
  | 'paused_assets'
  | 'step4'
  | 'paused_video'
  | 'merging'
  | 'completed'
  | 'failed'
  | 'stopped';

/** 分镜镜头 */
export interface DramaShot {
  shot_index: number;
  scene_desc: string;
  characters: string[];
  action: string;
  camera: string;
  camera_movement: { type: string; intent: string };
  dialogue?: string;
  prompt_en: string;
  transition: { type: string; description: string };

  // ── 绑定项目后由《分镜.md》解析（未绑定时为空）──
  shot_id?: string;
  source_scene?: string;
  duration_sec?: number;
  start_state?: string;
  end_state?: string;
  keyframe_prompt?: string;
  visual_refs?: string[];
  /** 分镜块里没解析的字段原样留档，绝不丢创作者写下的内容。 */
  raw?: Record<string, string>;

  // ── 首尾帧接力 ──
  first_frame?: string;
  last_frame?: string;

  // ── 配音 ──
  dialogue_speaker?: string;
  voice_id?: string;
  audio_file?: string;
  /** 1.4.0 · 逐镜声线覆盖与配音参数。 */
  voice_provider?: string;
  voice_profile?: DramaVoiceProfile;
  pause_ms?: number;
  reaction_tail?: number;
  speech_rate?: number;
  language?: string;

  // ── 1.4.0 · 音效层（C6）──
  audio_fx?: string;
  sfx?: DramaSfxItem[];

  /** 每镜种子覆盖；没有就用任务的 global_seed。 */
  seed?: number;

  // ── 连续性锁 ──
  lock_faces?: string[];
  lock_ids?: string[];
}

/** 素材 */
export interface DramaAsset {
  category: 'characters' | 'scenes' | 'props';
  name: string;
  desc: string;
  prompt_en?: string;
  img_prompt?: string;
  image_url?: string;
  local_file?: string;
  status: 'pending' | 'generating' | 'done' | 'error';
  /** 生成失败原因（界面上要显示，不能只剩一个「失败」徽标）。 */
  error?: string;
  /** 创作者点过「通过」的资产图才会作为参考图送进视频生成。 */
  approved?: boolean;
}

/** 制片审核结论（与生成状态正交：生成成功 ≠ 可进成片）。 */
export type ReviewStatus = 'pending' | 'approved' | 'rework' | 'skipped';

/**
 * 退回原因枚举。值直接用中文：它会被写进 task.json，也是界面上的最终文案，
 * 维护一份英文 key + 映射表只会多一处会漂移的地方。
 */
export const REWORK_REASONS = ['人脸漂移', '空间错乱', '动作不对', '时长不对', '台词字幕错', '其他'] as const;
export type ReworkReason = (typeof REWORK_REASONS)[number];

/** 一次生成尝试的版本记录（失败也留痕，才能算得清抽卡次数与成本）。 */
export interface VideoVersion {
  id: string;
  /** 文件名，只有 basename —— 媒体路由只接受 basename。 */
  file: string;
  prompt: string;
  mode: 'text' | 'image';
  /** 实际提交的请求模式（text / keyframe / reference）；与 mode 是两回事。 */
  req_mode?: 'text' | 'keyframe' | 'reference';
  model: string;
  seed?: number;
  refs?: string[];
  /**
   * 远端生成任务 id。重启后按它取回，**不重新提交** —— 重新提交就是二次扣费。
   */
  remote_job_id?: string;
  /** 提交时 prompt 里包含的连续性锁面。 */
  lock_faces?: string[];
  /** 进程中断留下的残局，可按 remote_job_id 取回。 */
  interrupted?: boolean;
  /** 跳过锁校验强制生成的原因。 */
  force_reason?: string;
  started_at: number;
  finished_at: number;
  /** 成片时长（秒）；失败版本为 0。 */
  duration: number;
  attempts: number;
  status: 'generating' | 'completed' | 'failed';
  note?: string;
  /** 1.4.0 · D6 审阅批注（按版本保存）。 */
  comments?: DramaComment[];
}

/** 视频结果 */
export interface VideoResult {
  shot_index: number;
  /** 绑定项目后的镜头 ID；老任务只有 shot_index。 */
  shot_id?: string;
  status: 'pending' | 'generating' | 'completed' | 'failed';
  video_url?: string;
  error?: string;
  prompt?: string;
  // ── 审核 ──
  review_status: ReviewStatus;
  rework_reason?: ReworkReason;
  reviewed_at?: number;
  // ── 多版本 ──
  versions: VideoVersion[];
  approved_version_id?: string;
  // ── 台账 ──
  attempts: number;
  started_at?: number;
  finished_at?: number;
  elapsed_ms: number;
  billed_seconds: number;
  /** 估算成本（元），单价为 0 时恒为 0。 */
  est_cost: number;
}

/** 合成前检查报告（Host 端 DramaPreflightReport 的镜像）。 */
export interface PreflightShot {
  shot_index: number;
  review_status: ReviewStatus;
  rework_reason?: ReworkReason;
  file?: string;
  duration: number;
  note: string;
}

export interface DramaPreflightReport {
  drama_id: string;
  generated_at: number;
  include_unreviewed: boolean;
  total_shots: number;
  target_duration: number;
  included_shots: number[];
  approved: PreflightShot[];
  unapproved: PreflightShot[];
  missing: Array<{ shot_index: number; note: string }>;
  all_have_video: boolean;
  total_duration: number;
  subtitle_count: number;
  ok: boolean;
  messages: string[];
  /** 连续性锁未命中的镜头（合成前必须看见，不静默）。 */
  lock_misses: Array<{ shot_index: number; lock_ids: string[]; faces: string[] }>;
}

/** 审核汇总 */
export interface ReviewCounts {
  total: number;
  approved: number;
  rework: number;
  pending: number;
  skipped: number;
}

/** 成本 / 耗时台账汇总 */
export interface LedgerTotals {
  attempts: number;
  billed_seconds: number;
  est_cost: number;
  elapsed_ms: number;
  priced: boolean;
}

/** 创建短剧请求 */
export interface CreateDramaRequest {
  prompt: string;
  text_model?: string;
  image_model?: string;
  video_model?: string;
  shot_duration?: number;
  /** 1.4.0 D5：统一 Project 层 id（可空）。 */
  project_id?: string;
}

/** 1.4.0 D5：把短剧任务归入 / 移出统一项目（空串 = 取消归档）。 */
export async function assignDramaProject(dramaId: string, projectId: string): Promise<void> {
  const resp = await fetch(`${API_BASE}/drama/${encodeURIComponent(dramaId)}/project`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project_id: projectId }),
  });
  if (!resp.ok) throw new Error(t('归入项目失败'));
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
}

// ─── 1.4.0 · P8 声音 / 审阅 / 交换 / 质检 类型 ──────────────────────────────

/** 角色声线档案（与宿主 DramaVoiceProfile 字段一致，voice_id 为准）。 */
export interface DramaVoiceProfile {
  provider?: string;
  voice_id?: string;
  speed?: number;
  pitch?: number;
  emotion?: string;
  style_prompt?: string;
  language?: string;
}

/** 逐镜音效项。 */
export interface DramaSfxItem {
  type: string;
  at: 'start' | 'end' | number;
  gain?: number;
}

/** 审阅批注（宿主 DramaComment 的镜像）。 */
export interface DramaComment {
  id: string;
  timecodeStart?: string | number;
  timecodeEnd?: string | number;
  text: string;
  category?: string;
  severity?: string;
  resolved: boolean;
  author?: string;
  createdAt?: number;
  updatedAt?: number;
}

/** TTS 引擎（来自 GET /audio/providers）。 */
export interface TtsProviderInfo {
  id: string;
  name: string;
  configured: boolean;
  keyEnv: string;
  voices: Array<{ id: string; name: string; lang?: string }>;
}

/** 自定义音色（来自音色库）。 */
export interface CustomVoice {
  id: string;
  name: string;
  provider: string;
  voiceId: string;
  speed?: number;
  pitch?: number;
  emotion?: string;
  stylePrompt?: string;
  language?: string;
  cloned?: boolean;
  createdAt?: number;
}

/** 曲库曲目（来自 GET /music/library）。 */
export interface MusicTrack {
  name: string;
  rel: string;
  bytes: number;
  durationMs?: number;
  source?: string;
  drama_id?: string;
}

/** 配音先行结果（每镜）。 */
export interface VoiceFirstShotResult {
  index: number;
  shot_id?: string | null;
  text: string;
  durationMs: number;
  videoSec: number;
  overSec: number;
  suggestedSec: number;
  cached?: boolean;
}

/** 台词翻译行。 */
export interface TranslateLine {
  index: number;
  zh: string;
  translated: string;
}

/** 成片质检问题。 */
export interface ReconIssue {
  shot: number;
  issue: string;
  severity: 'info' | 'warn' | 'blocker' | string;
  confidence: number;
  t?: number;
  source?: string;
  kind?: string;
}

export interface ReconReport {
  drama_id: string;
  generatedAt?: string;
  issues: ReconIssue[];
  checkedShots: number;
  skipped: Array<{ shot: number; reason: string }>;
  summary: { blockers: number; warns: number; infos: number };
}

export interface ReconResult {
  ok: boolean;
  report?: ReconReport;
  error?: string;
}

export interface JianyingExportResult {
  ok: boolean;
  kind?: string;
  filename?: string;
  rel?: string;
  url?: string;
  bytes?: number;
  shots?: number;
  entries?: string[];
  warnings?: string[];
  beta?: boolean;
  note?: string;
  error?: string;
}

export interface ExchangeExportResult {
  ok: boolean;
  filename: string;
  content: string;
  error?: string;
}

export interface ExchangeScene {
  heading: string;
  action: string;
  dialogue: string;
}

export interface ExchangeImportResult {
  ok: boolean;
  scenes: ExchangeScene[];
  title?: string;
  error?: string;
}

export interface RemakeCreateResult {
  ok: boolean;
  drama_id?: string;
  shots?: number;
  status?: string;
  error?: string;
}

// ─── API 基础 ──────────────────────────────────────────────────────────────

const API_BASE = '/agnes-studio/api';

// ─── API 函数 ──────────────────────────────────────────────────────────────

/** 导入剧本，跳过故事+剧本步骤，直接从分镜开始 */
export async function importScript(req: {
  script: string;
  prompt?: string;
  text_model?: string;
  image_model?: string;
  video_model?: string;
  shot_duration?: number;
  project_id?: string;
}): Promise<{ drama_id: string }> {
  const resp = await fetch(`${API_BASE}/drama/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...req, project_id: req.project_id ?? currentUnifiedProjectId() }),
  });
  if (!resp.ok) throw new Error(t('导入剧本失败'));
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
  return data;
}

/** 创建短剧任务 */
export async function createDrama(
  req: CreateDramaRequest,
): Promise<{ drama_id: string }> {
  const resp = await fetch(`${API_BASE}/drama/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!resp.ok) throw new Error(t('创建短剧失败'));
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
  return data;
}

/** 查询短剧状态 */
export async function getDramaStatus(dramaId: string): Promise<DramaTask> {
  const resp = await fetch(`${API_BASE}/drama/status/${dramaId}`);
  if (!resp.ok) throw new Error(t('查询短剧状态失败'));
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
  // 离线/旧宿主返回的数据也可能是老结构，渲染前统一补齐
  return normalizeDramaTask(data as DramaTask);
}

/** 停止短剧 */
export async function stopDrama(dramaId: string): Promise<void> {
  await fetch(`${API_BASE}/drama/${dramaId}/stop`, { method: 'POST' });
}

/** 恢复短剧 */
export async function resumeDrama(dramaId: string): Promise<void> {
  await fetch(`${API_BASE}/drama/${dramaId}/resume`, { method: 'POST' });
}

/** 确认/编辑内容 */
export async function confirmDrama(
  dramaId: string,
  payload: {
    field: 'story' | 'script' | 'assets' | 'video';
    content?: string;
    action?: 'approve' | 'start' | 'complete';
    shot_index?: number;
    /** 视频单价（元/秒），只用于估算成本。 */
    cost_per_second?: number;
    /** 锁未命中时强制生成（必须带 force_reason，宿主会校验）。 */
    force?: boolean;
    force_reason?: string;
  },
): Promise<void> {
  await fetch(`${API_BASE}/drama/${dramaId}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** 批量生成范围：已通过的镜头在所有范围里都会跳过 */
export type VideoScope = 'missing' | 'failed' | 'rework' | 'all';

/**
 * 按范围生成镜头视频（后台依次跑）。
 *
 * 默认 `missing`：只补「从来没生成过」的镜头。重跑失败 / 重做必须由用户显式选择，
 * 否则一次批量点击就会把已经付过钱的镜头全部重刷一遍。
 */
export async function generateAllShotVideos(
  dramaId: string,
  opts: { scope?: VideoScope; cost_per_second?: number; force?: boolean; force_reason?: string } = {},
): Promise<{ queued: number; scope?: VideoScope; shots?: number[]; message?: string }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/videos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: opts.scope || 'missing',
      cost_per_second: opts.cost_per_second,
      force: opts.force === true,
      force_reason: opts.force_reason,
    }),
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) throw new Error(data?.error || t('启动失败（HTTP {0}）', [resp.status]))
  return data
}

/** 逐镜审核：通过 / 退回 / 跳过 / 重置 */
export async function reviewShot(
  dramaId: string,
  payload: {
    shot_index: number;
    action: 'approve' | 'rework' | 'skip' | 'reset';
    reason?: ReworkReason;
    /** 只有 approve 用：指定哪一版作为通过版本。 */
    version_id?: string;
    /** 视频单价（元/秒），随审核带过去让估算立刻生效。 */
    cost_per_second?: number;
  },
): Promise<{ ok: boolean; review_status: ReviewStatus; report?: DramaPreflightReport }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) throw new Error(data?.error || t('审核失败（HTTP {0}）', [resp.status]))
  return data
}

/** 合成前检查：拿到结构化报告，不触发合成。失败返回 null（不阻塞界面）。 */
export async function requestPreflight(
  dramaId: string,
  opts: { include_unreviewed?: boolean; cost_per_second?: number } = {},
): Promise<DramaPreflightReport | null> {
  try {
    const resp = await fetch(`${API_BASE}/drama/${dramaId}/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        include_unreviewed: opts.include_unreviewed === true,
        cost_per_second: opts.cost_per_second,
      }),
    })
    if (!resp.ok) return null
    const data = await resp.json().catch(() => null)
    return data && Array.isArray(data.included_shots) ? (data as DramaPreflightReport) : null
  } catch {
    return null
  }
}

/** 合成结果。`blocked` 表示被审核门禁拦住（不是技术失败）。 */
export interface MergeResult {
  ok: boolean;
  url?: string;
  file?: string;
  duration?: number;
  shots?: number;
  mode?: string;
  /** 实际混进成片的配音镜数。 */
  voiced?: number;
  /** 配音混入失败时的说明（画面仍会正常交付）。 */
  voice_warning?: string | null;
  error?: string;
  blocked?: boolean;
  report?: DramaPreflightReport;
}

/** 合成成片：默认只拼接审核通过的镜头，可选烧录字幕 */
export async function mergeDrama(
  dramaId: string,
  opts: { subtitles?: boolean; reencode?: boolean; include_unreviewed?: boolean } = {},
): Promise<MergeResult> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) {
    return {
      ok: false,
      blocked: Boolean(data?.report),
      error: data?.error || t('合成失败（HTTP {0}）', [resp.status]),
      report: data?.report,
    }
  }
  return data as MergeResult
}

// ─── T2 出厂预检 2.0 / 一键归一化 · T3 投稿包（1.2.0）───────────────────────

/** 一项规格检查（与 Host 端 SpecItem 逐字段一致，勿改名）。 */
export interface SpecItem {
  name: string;
  value: string;
  expected: string;
  ok: boolean;
  /**
   * 有值 = 该项**没跑成**（缺滤镜 / 无音轨 / 检测失败）。
   * 渲染顺序：先看 skipped（灰色「已跳过」），再按 ok 画绿 / 红；
   * 统计「不达标」时必须先剔除 skipped，否则环境问题会被误报成成片问题。
   */
  skipped?: string;
}

/** 目标规格的可覆盖项（不传就用宿主默认：1080p / 30fps / bt709 limited / AAC 128k）。 */
export interface SpecProfilePatch {
  shortSide?: number;
  fps?: number;
  matrix?: string;
  primaries?: string;
  transfer?: string;
  range?: string;
  minVideoKbps?: number;
  maxVideoKbps?: number;
  audioCodec?: string;
  audioKbps?: number;
  targetLufs?: number;
  lufsTolerance?: number;
  maxTp?: number;
  blackMinSec?: number;
  freezeMinSec?: number;
}

export interface SpecCheckResult {
  ok: boolean;
  file?: string;
  url?: string;
  specReport?: SpecItem[];
  analysis_error?: string | null;
  duration_ms?: number;
  checked_at?: number;
  error?: string;
}

/**
 * 出厂预检（规格 / 色彩 / 响度 / 黑场 / 冻结）——只读检测，不改任何文件。
 *
 * 检测要解码整条成片，所以**只在人点按钮时调**，不放进轮询或审核回调。
 */
export async function requestSpecCheck(
  dramaId: string,
  opts: { file?: string; profile?: SpecProfilePatch } = {},
): Promise<SpecCheckResult> {
  try {
    const resp = await fetch(`${API_BASE}/drama/${dramaId}/spec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: opts.file, profile: opts.profile }),
    });
    const data = (await resp.json().catch(() => ({}))) as SpecCheckResult;
    if (!resp.ok || data.error) {
      return { ok: false, error: data.error || t('出厂预检失败（HTTP {0}）', [resp.status]) };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : t('出厂预检失败') };
  }
}

export interface NormalizeResult {
  ok: boolean;
  file?: string;
  url?: string;
  report_file?: string;
  report_url?: string;
  specReport?: SpecItem[];
  spec_error?: string | null;
  applied?: string[];
  skipped?: Array<{ item: string; reason: string }>;
  warnings?: string[];
  duration_ms?: number;
  error?: string;
}

/**
 * 一键归一化（二次转码 → final-normalized.mp4 + spec-report.json）。
 *
 * `confirm` 必须显式为 true —— 宿主侧同样有一道闸，两边一起保证
 * 「没有用户确认就不会重编码」。界面负责二次点击 / 勾选这类确认动作。
 */
export async function normalizeDramaCut(
  dramaId: string,
  opts: { confirm: boolean; file?: string; profile?: SpecProfilePatch },
): Promise<NormalizeResult> {
  try {
    const resp = await fetch(`${API_BASE}/drama/${dramaId}/normalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirm: opts.confirm === true,
        file: opts.file,
        profile: opts.profile,
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as NormalizeResult;
    if (!resp.ok || data.error) {
      return { ...data, ok: false, error: data.error || t('归一化失败（HTTP {0}）', [resp.status]) };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : t('归一化失败') };
  }
}

/** 投稿包里的一张封面。 */
export interface DeliveryCover {
  name: string;
  url: string;
  bytes: number;
  /** 标题是否真的叠上去了（缺中文字体 / 叠字失败时为 false，图仍会交付）。 */
  title_drawn: boolean;
}

/** 发布文案（结构化）+ 落盘文件。 */
export interface DeliveryCopy {
  file: string;
  url: string;
  /** model = 文本模型；template = 模型不可用时的模板降级（不阻塞）。 */
  source: 'model' | 'template';
  titles: string[];
  summary: string;
  hashtags: string[];
}

/** 1.3.0：分平台文案（与宿主 PUBLISH_PLATFORMS / PlatformCopy 字段一致）。 */
export interface PlatformCopyResult {
  platform: string;
  title: string;
  description: string;
  tags: string[];
  notes?: string[];
}

/**
 * 投稿平台清单（客户端硬编码一份，与宿主 `PUBLISH_PLATFORMS` 的 8 个 id 一一对应）。
 * 为什么不在运行时向宿主拉：面板打开即可勾选，少一次请求；id 是跨包契约，
 * 宿主侧 resolvePublishPlatforms 会拒绝未知 id，这里保持同名同序。
 */
export const PUBLISH_PLATFORM_OPTIONS: { id: string; name: string }[] = [
  { id: 'douyin', name: '抖音' },
  { id: 'kuaishou', name: '快手' },
  { id: 'wechat-channels', name: '视频号' },
  { id: 'xiaohongshu', name: '小红书' },
  { id: 'bilibili', name: 'B站' },
  { id: 'xigua', name: '西瓜视频' },
  { id: 'youtube', name: 'YouTube' },
  { id: 'youtube-shorts', name: 'YouTube Shorts' },
];

/**
 * 一版多裁的客户端平台映射（与 crop-engine 的 PLATFORM_PROFILES 同 id 同名，
 * 展示名带目标比例便于一眼看懂）。仅用于勾选/说明；实际宽高以宿主引擎为准。
 */
export const CROP_PROFILES: { id: string; name: string }[] = [
  { id: 'douyin', name: '抖音 9:16' },
  { id: 'kuaishou', name: '快手 9:16' },
  { id: 'wechat-channels', name: '视频号 9:16' },
  { id: 'xiaohongshu', name: '小红书 3:4' },
  { id: 'bilibili', name: 'B站 16:9' },
  { id: 'youtube', name: 'YouTube 16:9' },
  { id: 'youtube-shorts', name: 'YouTube Shorts 9:16' },
  { id: 'square', name: '方形 1:1' },
];

export interface DeliveryResult {
  ok: boolean;
  error?: string;
  dir?: string;
  covers?: DeliveryCover[];
  copy?: DeliveryCopy | null;
  /** 1.3.0：分平台文案（按勾选平台生成；旧宿主不返回则为 undefined）。 */
  platforms?: PlatformCopyResult[] | null;
  /** 多平台文案来源：model = 文本模型；template = 模板降级。 */
  platforms_source?: 'model' | 'template';
  /** 结构化落盘 delivery/publish-copy.json 的引用（若生成）。 */
  copy_json?: { file: string; url: string } | null;
  /** 所有没成的事都有人话原因（封面缺字、文案降级…），绝不静默。 */
  warnings?: string[];
}

/**
 * 一键投稿包：封面 ×2（9:16 / 16:9，标题后期 drawtext 叠）+ publish-copy.txt。
 * 会调用图像模型与文本模型（产生费用），因此按钮上要写清楚。
 */
export async function generateDelivery(
  dramaId: string,
  opts: { title?: string; style?: string; cover?: boolean; copy?: boolean; platforms?: string[] } = {},
): Promise<DeliveryResult> {
  try {
    const resp = await fetch(`${API_BASE}/drama/${dramaId}/delivery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    const data = (await resp.json().catch(() => ({}))) as DeliveryResult;
    if (!resp.ok || data.error) {
      return { ...data, ok: false, error: data.error || t('投稿包生成失败（HTTP {0}）', [resp.status]) };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : t('投稿包生成失败') };
  }
}

// ─── 1.3.0 成片增强：一版多裁 / 插帧 60fps / 超分可选组件 ─────────────────────

export interface CropOutputResult {
  id: string;
  name: string;
  file: string;
  width: number;
  height: number;
  durationSec: number;
  ok: boolean;
  error?: string;
  mode?: 'crop' | 'pad';
  /** 由宿主反向映射出的可访问 URL；失败项为空串。 */
  url?: string;
}

export interface CropApiResult {
  ok: boolean;
  error?: string;
  report?: {
    ok: boolean;
    input: string;
    outDir: string;
    source: { width: number; height: number; durationSec: number; hasAudio: boolean };
    outputs: CropOutputResult[];
    warnings: string[];
    errors: string[];
  };
  outputs?: CropOutputResult[];
}

/**
 * 一版多裁：把成片按多平台规格裁/补边输出到源文件同目录 crops/。
 * 宿主返回每项的 url（可直接打开/下载）；失败也在可读 error 里说明。
 */
export async function cropDramaCut(
  ref: string,
  opts: { profiles?: string[]; focus?: { x: number; y: number } } = {},
): Promise<CropApiResult> {
  try {
    const resp = await fetch('/agnes-studio/api/crop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ref,
        ...(opts.profiles ? { profiles: opts.profiles } : {}),
        ...(opts.focus ? { focus: opts.focus } : {}),
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as CropApiResult;
    if (!resp.ok || data.ok !== true) {
      return { ...data, ok: false, error: data.error || t('一版多裁失败（HTTP {0}）', [resp.status]) };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : t('一版多裁失败') };
  }
}

export interface InterpolateResult {
  ok: boolean;
  url?: string;
  file?: string;
  /** 宿主回读的实际输出帧率（探测不到时为 null/缺省）。 */
  outputFps?: number | null;
  error?: string;
}

/** 插帧到目标帧率（默认 60fps），输出成片同目录 final-60fps.mp4。 */
export async function interpolateDramaCut(ref: string, fps?: number): Promise<InterpolateResult> {
  try {
    const resp = await fetch('/agnes-studio/api/post/interpolate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref, ...(fps !== undefined ? { fps } : {}) }),
    });
    const data = (await resp.json().catch(() => ({}))) as InterpolateResult;
    if (!resp.ok || data.ok !== true) {
      return { ...data, ok: false, error: data.error || t('插帧失败（HTTP {0}）', [resp.status]) };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : t('插帧失败') };
  }
}

export interface SuperResProbeResult {
  ok?: boolean;
  available: boolean;
  binary?: string;
  variant?: string;
  reason?: string;
  gpu?: boolean;
  error?: string;
}

/** 探测本机 realesrgan-ncnn-vulkan 可选组件（不联网、不安装）。 */
export async function probeSuperRes(): Promise<SuperResProbeResult> {
  try {
    const resp = await fetch('/agnes-studio/api/post/superres-probe');
    const data = (await resp.json().catch(() => ({}))) as SuperResProbeResult;
    if (!resp.ok) {
      return { available: false, error: data.error || t('超分组件探测失败（HTTP {0}）', [resp.status]) };
    }
    if (typeof data.available !== 'boolean') {
      return { available: false, error: data.error || t('超分组件探测响应缺少 available 字段') };
    }
    return data;
  } catch (e) {
    return { available: false, error: e instanceof Error ? e.message : t('超分组件探测失败') };
  }
}

export interface SuperResolveResult {
  ok: boolean;
  url?: string;
  file?: string;
  unavailable?: boolean;
  error?: string;
}

/** 超分（可选组件，仅支持单张图片）：输出同目录 <name>-x<scale>.png。 */
export async function superResolveDramaCut(ref: string, scale: 2 | 4 = 2): Promise<SuperResolveResult> {
  try {
    const resp = await fetch('/agnes-studio/api/post/superresolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref, scale }),
    });
    const data = (await resp.json().catch(() => ({}))) as SuperResolveResult;
    if (!resp.ok || data.ok !== true) {
      return { ...data, ok: false, error: data.error || t('超分失败（HTTP {0}）', [resp.status]) };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : t('超分失败') };
  }
}

/** 重新生成某步 */
export async function regenerateDrama(
  dramaId: string,
  payload: {
    step: 'story' | 'script' | 'storyboard' | 'asset';
    asset_index?: number;
  },
): Promise<void> {
  await fetch(`${API_BASE}/drama/${dramaId}/regenerate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// ─── 项目绑定 / 首尾帧 / 资产图 / 配音 ──────────────────────────────────────

/** 一个可绑定的短剧项目目录。 */
export interface DramaProjectCandidate {
  root: string;
  dir: string;
  name: string;
  has_storyboard: boolean;
  has_config: boolean;
  aspect_ratio?: string;
}

/** 列出工作区白名单内、含《分镜.md》或 short-drama.json 的目录。 */
export async function listDramaProjects(): Promise<DramaProjectCandidate[]> {
  try {
    const resp = await fetch(`${API_BASE}/drama/projects`);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { projects?: DramaProjectCandidate[] };
    return Array.isArray(data.projects) ? data.projects : [];
  } catch {
    // 列不出来不该让整个面板报错：界面上显示「没找到项目」即可
    return [];
  }
}

/** 绑定结果。`error` 时宿主不会改动任务。 */
export interface BindProjectResult {
  ok: boolean;
  shots?: number;
  aspect_ratio?: string | null;
  locks?: number;
  motion_prompts?: number;
  notes?: string[];
  warnings?: string[];
  error?: string;
}

/** 绑定创作项目：把《分镜.md》等文档解析进任务，之后提示词以文档为准。 */
export async function bindDramaProject(
  dramaId: string,
  root: string,
  dir: string,
): Promise<BindProjectResult> {
  const resp = await fetch(`${API_BASE}/drama/bind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, root, dir }),
  });
  const data = (await resp.json().catch(() => ({}))) as BindProjectResult;
  if (!resp.ok || data.error) {
    return { ok: false, error: data.error || t('绑定失败（HTTP {0}）', [resp.status]) };
  }
  return { ...data, ok: true };
}

/** 从某个视频抽一帧接到本镜首/尾帧上。 */
export async function extractShotFrame(
  dramaId: string,
  payload: { shot_index: number; at: 'first' | 'last'; from_shot_index?: number },
): Promise<{ ok: boolean; file?: string; from_version?: string; error?: string }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; file?: string; from_version?: string; error?: string };
  if (!resp.ok || data.error) return { ok: false, error: data.error || t('抽帧失败（HTTP {0}）', [resp.status]) };
  return { ok: true, file: data.file, from_version: data.from_version };
}

/** 素材图动作。`read` 返回 data URL（素材在 assets/ 子目录，媒体路由只放行 basename）。 */
export async function assetAction(
  dramaId: string,
  payload: {
    action: 'generate' | 'read' | 'approve' | 'unapprove';
    asset_index: number;
    prompt?: string;
    model?: string;
    size?: string;
  },
): Promise<{ ok: boolean; data_url?: string; local_file?: string; approved?: boolean; error?: string }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/asset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean; data_url?: string; local_file?: string; approved?: boolean; error?: string;
  };
  if (!resp.ok || data.error) return { ok: false, error: data.error || t('操作失败（HTTP {0}）', [resp.status]) };
  return { ok: true, ...data };
}

/** 配音动作。 */
export async function voiceAction(
  dramaId: string,
  payload: {
    action: 'settings' | 'synthesize' | 'synthesize_all' | 'reset';
    shot_index?: number;
    voice_map?: Record<string, string>;
    voice_profiles?: Record<string, DramaVoiceProfile> | null;
    bgm_file?: string;
    bgm_volume?: number;
    bgm_loop?: boolean;
    bgm_fade_in?: number;
    bgm_fade_out?: number;
    bgm_ducking?: number;
    loudness_target?: number;
    keep_native_audio?: boolean;
    native_audio_mode?: 'replace' | 'mix';
    language?: string;
    style_prompt?: string;
    speech_rate?: number;
    pause_ms?: number;
    reaction_tail?: number;
    global_seed?: number | null;
    retry_failed?: boolean;
  },
): Promise<{ ok: boolean; queued?: number; error?: string; [k: string]: unknown }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/voice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok || data.error) return { ok: false, error: data.error || t('操作失败（HTTP {0}）', [resp.status]) };
  return { ok: true, ...data };
}

/** 逐镜设置（宿主侧有白名单校验：种子 / 说话人 / 音效 / 对白滤镜 / 声线覆盖 / 节奏）。 */
export async function updateShotSettings(
  dramaId: string,
  payload: {
    shot_index: number;
    seed?: number | null;
    dialogue_speaker?: string;
    audio_fx?: string | null;
    sfx?: DramaSfxItem[] | null;
    voice_provider?: string | null;
    voice_profile?: DramaVoiceProfile | null;
    pause_ms?: number | null;
    reaction_tail?: number | null;
    speech_rate?: number | null;
    language?: string;
  },
): Promise<{ ok: boolean; error?: string }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/shot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok || data.error) return { ok: false, error: data.error || t('更新失败（HTTP {0}）', [resp.status]) };
  return { ok: true };
}

/**
 * 单镜生成：与 `confirmDrama` 的区别是**会把宿主的拒绝带回来**。
 *
 * 锁未命中时宿主返回 409 + 可读原因；`confirmDrama` 吞掉状态码，界面上就会
 * 「点了没反应」，而那正是这个功能最不能出的故障。
 */
export async function confirmVideoShot(
  dramaId: string,
  payload: {
    shot_index: number;
    cost_per_second?: number;
    force?: boolean;
    force_reason?: string;
  },
): Promise<{ ok: boolean; error?: string; lock_misses?: string[] }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ field: 'video', action: 'start', ...payload }),
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string; lock_misses?: string[] };
  if (!resp.ok || data.error) {
    return { ok: false, error: data.error || t('生成失败（HTTP {0}）', [resp.status]), lock_misses: data.lock_misses };
  }
  return { ok: true };
}

/**
 * 按「视觉依据 / 图片提示词项」算出这一镜命中的**已通过**资产名。
 *
 * 与宿主端 `matchedAssetsForShot` 同口径：两边对不上时，界面挂着参考图、
 * 实际提交却没有，是最难查的一类问题。
 */
export function matchedAssetNames(task: DramaTask, shot: DramaShot | undefined): string[] {
  if (!shot) return [];
  const assets = task.assets || [];
  const names = new Set<string>();
  for (const ref of shot.visual_refs || []) {
    const m = /「([^」]+)」/.exec(ref);
    if (m && m[1].trim().length >= 2) names.add(m[1].trim());
  }
  const imgSection = String(shot.raw?.['图片提示词项'] || '');
  for (const m of imgSection.matchAll(/《([^》]+)》/g)) {
    const name = m[1].trim();
    if (name.length >= 2) names.add(name);
  }
  if (names.size === 0) return [];
  return assets
    .filter((a) => {
      if (!a.approved || a.status !== 'done') return false;
      const mine = String(a.name || '').trim();
      if (mine.length < 2) return false;
      for (const n of names) if (n === mine || n.includes(mine) || mine.includes(n)) return true;
      return false;
    })
    .map((a) => a.name);
}

/** 轮询短剧状态（自动间隔） */
export function pollDramaStatus(
  dramaId: string,
  callback: (task: DramaTask) => void,
  intervalMs: number = 3000,
): () => void {
  let stopped = false;
  const poll = async () => {
    if (stopped) return;
    try {
      const task = await getDramaStatus(dramaId);
      callback(task);
      if (
        task.status !== 'completed' &&
        task.status !== 'failed' &&
        task.status !== 'stopped'
      ) {
        setTimeout(poll, intervalMs);
      }
    } catch {
      if (!stopped) setTimeout(poll, intervalMs * 2);
    }
  };
  poll();
  return () => {
    stopped = true;
  };
}

// ─── 旧数据兼容（读取处迁移，不写迁移脚本）─────────────────────────────────

/**
 * 单条视频结果的旧数据补齐。幂等，渲染前跑一遍即可。
 *
 * 与 Host 端 normalizeVideoResult 保持同一口径：
 *  - 没有 versions 的老任务，把现有 `shot-{n}.mp4` 认作 v1；
 *  - 没有审核状态 → pending（绝不当成已通过）；
 *  - 没有台账字段 → 0。
 */
export function normalizeVideoResult(vr: VideoResult, task: DramaTask): VideoResult {
  if (!Array.isArray(vr.versions)) vr.versions = [];

  if (vr.versions.length === 0 && vr.status === 'completed') {
    const at = typeof vr.started_at === 'number' ? vr.started_at : (task.updated_at || Date.now());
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
    });
  }

  for (const v of vr.versions) {
    if (!v.id) v.id = `v${vr.versions.indexOf(v) + 1}`;
    if (typeof v.duration !== 'number' || !isFinite(v.duration)) v.duration = 0;
    if (typeof v.attempts !== 'number' || v.attempts < 1) v.attempts = 1;
    if (typeof v.started_at !== 'number') v.started_at = 0;
    if (typeof v.finished_at !== 'number') v.finished_at = 0;
    if (v.mode !== 'image') v.mode = 'text';
    if (!v.model) v.model = task.video_model || '';
    if (v.status !== 'completed' && v.status !== 'failed' && v.status !== 'generating') v.status = 'completed';
  }

  if (vr.review_status !== 'approved' && vr.review_status !== 'rework' && vr.review_status !== 'skipped') {
    vr.review_status = 'pending';
  }
  if (vr.rework_reason !== undefined && !(REWORK_REASONS as readonly string[]).includes(String(vr.rework_reason))) {
    vr.rework_reason = '其他';
  }
  if (typeof vr.attempts !== 'number' || vr.attempts < 0) vr.attempts = vr.versions.length;
  if (typeof vr.elapsed_ms !== 'number' || !isFinite(vr.elapsed_ms)) vr.elapsed_ms = 0;
  if (typeof vr.billed_seconds !== 'number' || !isFinite(vr.billed_seconds)) vr.billed_seconds = 0;
  if (typeof vr.est_cost !== 'number' || !isFinite(vr.est_cost)) vr.est_cost = 0;
  if (vr.approved_version_id && !vr.versions.some((v) => v.id === vr.approved_version_id)) {
    vr.approved_version_id = undefined;
    if (vr.review_status === 'approved') vr.review_status = 'pending';
  }
  return vr;
}

/** 任务级旧数据补齐。localStorage 里的历史任务也要过这一层，否则一升级就白屏。 */
export function normalizeDramaTask(task: DramaTask): DramaTask {
  for (const vr of task.video_results || []) normalizeVideoResult(vr, task);
  const price = Number(task.cost_per_second);
  task.cost_per_second = isFinite(price) && price > 0 ? price : 0;
  return task;
}

// ─── 派生工具（渲染层共用）─────────────────────────────────────────────────

/** 版本数组（容错空值）。 */
export function versionsOf(vr: VideoResult | undefined): VideoVersion[] {
  return vr && Array.isArray(vr.versions) ? vr.versions : [];
}

/** 审核状态（容错空值）。 */
export function reviewStatusOf(vr: VideoResult | undefined): ReviewStatus {
  if (!vr) return 'pending';
  const s = vr.review_status;
  return s === 'approved' || s === 'rework' || s === 'skipped' ? s : 'pending';
}

/** 指定版本；不存在时返回 null。 */
export function findVersion(vr: VideoResult | undefined, versionId?: string): VideoVersion | null {
  if (!vr || !versionId) return null;
  return versionsOf(vr).find((v) => v.id === versionId) || null;
}

/** 最后一个成功版本（老数据回退用）。 */
export function lastCompletedVersion(vr: VideoResult | undefined): VideoVersion | null {
  const list = versionsOf(vr).filter((v) => v.status === 'completed');
  return list.length > 0 ? list[list.length - 1] : null;
}

/**
 * 卡片要预览哪一版：用户手工点选 > 通过版本 > 最后一个成功版本。
 * 手工点选只是本地视图状态，不写回 Host。
 */
export function previewVersion(vr: VideoResult | undefined, pickedId?: string): VideoVersion | null {
  return (
    findVersion(vr, pickedId) ||
    findVersion(vr, vr?.approved_version_id) ||
    lastCompletedVersion(vr) ||
    (versionsOf(vr).length > 0 ? versionsOf(vr)[versionsOf(vr).length - 1] : null)
  );
}

/** 媒体路由 URL：只吃 basename，和 Host 端 resolveDramaMedia 对齐。 */
export function mediaUrl(dramaId: string, file: string): string {
  const name = String(file || '').split(/[\\/]/).pop() || '';
  return `${API_BASE}/media/${encodeURIComponent(dramaId)}/${encodeURIComponent(name)}`;
}

/** 某版本的预览地址。 */
export function versionMediaUrl(dramaId: string, version: VideoVersion | null): string | null {
  if (!version || !version.file) return null;
  return mediaUrl(dramaId, version.file);
}

/** 审核汇总 */
export function reviewCounts(task: DramaTask | null): ReviewCounts {
  const videos = task?.video_results || [];
  const count = (s: ReviewStatus) => videos.filter((v) => reviewStatusOf(v) === s).length;
  return {
    total: videos.length,
    approved: count('approved'),
    rework: count('rework'),
    pending: count('pending'),
    skipped: count('skipped'),
  };
}

/**
 * 台账汇总：抽卡次数 / 计费秒数 / 估算成本 / 累计耗时。
 *
 * @param costPerSecond - 界面上的当前单价（元/秒）。传了就按它算，
 *   这样改单价后不用等 Host 下一次轮询，汇总条立刻是新的数。
 */
export function ledgerTotals(task: DramaTask | null, costPerSecond?: number): LedgerTotals {
  const videos = task?.video_results || [];
  const sum = (pick: (v: VideoResult) => number) =>
    videos.reduce((acc, v) => acc + (Number(pick(v)) || 0), 0);
  const override = Number(costPerSecond);
  const price = isFinite(override) && override >= 0
    ? override
    : (Number(task?.cost_per_second) || 0);
  const billed = sum((v) => v.billed_seconds);
  return {
    attempts: sum((v) => v.attempts || versionsOf(v).length),
    billed_seconds: Math.round(billed * 100) / 100,
    // 与 Host 同一口径：计费秒数 × 单价
    est_cost: price > 0 ? Math.round(billed * price * 100) / 100 : 0,
    elapsed_ms: sum((v) => v.elapsed_ms),
    priced: price > 0,
  };
}

// ─── 本地存储 ──────────────────────────────────────────────────────────────

const STORAGE_KEY = 'agnes-studio-drama-tasks';
const MAX_TASKS = 20;

/** 同步读取本地任务（保存/删除用到，不能再 await —— 这里曾经把 Promise 当数组用）。 */
function readLocalTasks(): DramaTask[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((t) => normalizeDramaTask(t as DramaTask));
  } catch {
    return [];
  }
}

/** 保存短剧任务到 localStorage */
export function saveDramaTask(task: DramaTask): void {
  try {
    const tasks = readLocalTasks();
    const idx = tasks.findIndex((t) => t.drama_id === task.drama_id);
    if (idx >= 0) tasks[idx] = task;
    else tasks.unshift(task);
    if (tasks.length > MAX_TASKS) tasks.length = MAX_TASKS;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // localStorage 不可用时静默失败
  }
}

/** 加载所有短剧任务 */
/**
 * 任务列表：**宿主优先**，本地 localStorage 只做离线兜底。
 *
 * 之前只读 localStorage —— 换浏览器、清缓存、或者任务是在别的机器上跑出来的，
 * 列表就永远是空的，明明宿主那边有任务。现在先问宿主再合并。
 */
export async function listDramaTasks(): Promise<DramaTask[]> {
  const local = readLocalTasks();
  try {
    const resp = await fetch(`${API_BASE}/drama/list`);
    if (!resp.ok) return local;
    const data = (await resp.json()) as { tasks?: DramaTask[] };
    const remote = data.tasks ?? [];
    const byId = new Map<string, DramaTask>();
    for (const task of remote) byId.set(task.drama_id, normalizeDramaTask(task));
    for (const task of local) if (!byId.has(task.drama_id)) byId.set(task.drama_id, task);
    const merged = [...byId.values()].sort((a, b) => b.created_at - a.created_at);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(merged.slice(0, 30))); } catch { /* 配额满了不影响返回 */ }
    return merged;
  } catch {
    return local;
  }
}

/** 删除短剧任务 */
export function deleteDramaTask(dramaId: string): void {
  const tasks = readLocalTasks().filter((t) => t.drama_id !== dramaId);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks)); } catch { /* 忽略 */ }
}

// ─── 设置：视频单价（只用于成本估算）─────────────────────────────────────────

/** 记住「视频单价（元/秒）」的 localStorage 键。默认 0 = 不估算。 */
const COST_KEY = 'agnes-drama-cost-per-second';

/** 读取单价设置（元/秒）。 */
export function loadCostPerSecond(): number {
  try {
    const v = Number(localStorage.getItem(COST_KEY));
    return isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

/** 保存单价设置（元/秒）。0 表示不估算。 */
export function saveCostPerSecond(value: number): void {
  try {
    const v = Number(value);
    localStorage.setItem(COST_KEY, String(isFinite(v) && v > 0 ? v : 0));
  } catch {
    // 忽略
  }
}

/** 生成唯一 ID */
export function generateDramaId(): string {
  return (
    'drama_' +
    Date.now().toString(36) +
    '_' +
    Math.random().toString(36).slice(2, 8)
  );
}

// ─── 1.4.0 · P8 音频 / 审阅批注 / 交换 / 质检 / 复刻 API ──────────────────────

/** 统一的 JSON POST：失败时把宿主的中文错误抛给界面，绝不吞成「没反应」。 */
async function postApi<T = any>(path: string, body?: unknown): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>
  if (!resp.ok || data?.error !== undefined) {
    throw new Error(typeof data?.error === 'string' && data.error !== ''
      ? data.error
      : t('请求失败（HTTP {0}）', [resp.status]))
  }
  return data as T
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : (typeof e === 'string' && e !== '' ? e : fallback)
}

/** TTS 引擎清单 + 自定义音色库。 */
export async function fetchTtsProviders(): Promise<{ providers: TtsProviderInfo[]; customVoices: CustomVoice[] }> {
  const resp = await fetch(`${API_BASE}/audio/providers`)
  const data = (await resp.json().catch(() => ({}))) as {
    providers?: TtsProviderInfo[]; customVoices?: CustomVoice[]; error?: string
  }
  if (!resp.ok || data.error) throw new Error(data.error || t('读取配音引擎失败（HTTP {0}）', [resp.status]))
  return {
    providers: Array.isArray(data.providers) ? data.providers : [],
    customVoices: Array.isArray(data.customVoices) ? data.customVoices : [],
  }
}

/** 试听固定短句（最多 30 字，宿主会校验）。 */
export async function previewTts(payload: {
  provider: string
  voiceId: string
  text: string
  speed?: number
  pitch?: number
  emotion?: string
  stylePrompt?: string
  language?: string
}): Promise<{ audioDataUrl: string; durationMs?: number }> {
  const data = await postApi<{ audioDataUrl?: string; durationMs?: number }>('/audio/preview', payload)
  if (!data.audioDataUrl) throw new Error(t('试听接口没有返回音频'))
  return { audioDataUrl: data.audioDataUrl, durationMs: data.durationMs }
}

/** 保存自定义音色到音色库。 */
export async function saveCustomVoice(voice: {
  name: string
  provider: string
  voiceId: string
  speed?: number
  pitch?: number
  emotion?: string
  stylePrompt?: string
  language?: string
}): Promise<{ voice?: CustomVoice }> {
  return postApi('/audio/voice/save', { voice })
}

/** 删除自定义音色。 */
export async function deleteCustomVoice(id: string): Promise<void> {
  await postApi('/audio/voice/delete', { id })
}

/** 音色设计（描述 + 试听文案 → 生成音色并入音色库）。 */
export async function designCustomVoice(payload: {
  prompt: string
  previewText?: string
  name?: string
}): Promise<{ voiceId?: string; audioDataUrl?: string; voice?: CustomVoice; warning?: string }> {
  return postApi('/audio/voice-design', payload)
}

/** 音色复刻（上传音频 → 复刻音色）。 */
export async function cloneCustomVoice(payload: {
  name: string
  audioDataUrl: string
}): Promise<{ voiceId?: string; demoAudioDataUrl?: string; voice?: CustomVoice }> {
  return postApi('/audio/voice-clone', payload)
}

/** 素材音频清洗（降噪 / 去齿音 / 响度归一）。返回原始结果，失败时 error 可读。 */
export async function cleanAudioInput(
  dataUrl: string,
  preset: 'light' | 'medium' | 'strong',
): Promise<{ ok: boolean; rel?: string; url?: string; bytes?: number; durationMs?: number; preset?: string; error?: string }> {
  try {
    const resp = await fetch(`${API_BASE}/audio/clean`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl, preset }),
    })
    const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>
    if (!resp.ok || data.ok !== true) {
      return { ok: false, error: typeof data.error === 'string' && data.error !== '' ? data.error : t('音频清洗失败（HTTP {0}）', [resp.status]) }
    }
    return data as { ok: boolean; rel?: string; url?: string; bytes?: number; durationMs?: number; preset?: string }
  } catch (e) {
    return { ok: false, error: errorMessage(e, t('音频清洗失败')) }
  }
}

/** 曲库列表（失败返回空列表，界面显示为空曲库而不是崩）。 */
export async function listMusicTracks(): Promise<MusicTrack[]> {
  try {
    const resp = await fetch(`${API_BASE}/music/library`)
    const data = (await resp.json().catch(() => ({}))) as { tracks?: MusicTrack[] }
    return Array.isArray(data.tracks) ? data.tracks : []
  } catch {
    return []
  }
}

/** 上传曲目到曲库。 */
export async function uploadMusicTrack(dataUrl: string, name: string): Promise<{ track?: MusicTrack; error?: string }> {
  try {
    const data = await postApi<{ track?: MusicTrack }>('/music/upload', { dataUrl, name })
    return { track: data.track }
  } catch (e) {
    return { error: errorMessage(e, t('上传曲库失败')) }
  }
}

/** 提交音乐生成（Mureka）。失败返回 error 可读。 */
export async function startMusicGeneration(payload: {
  prompt: string
  instrumental?: boolean
  lyrics?: string
}): Promise<{ id?: string; status?: string; error?: string }> {
  try {
    const data = await postApi<{ id?: string; status?: string }>('/music/generate', payload)
    return { id: data.id, status: data.status }
  } catch (e) {
    return { error: errorMessage(e, t('音乐生成提交失败')) }
  }
}

/** 查询音乐生成任务。 */
export async function getMusicGeneration(id: string): Promise<{
  ok: boolean; id?: string; status?: string; message?: string | null; error?: string | null; track?: MusicTrack | null
}> {
  try {
    const resp = await fetch(`${API_BASE}/music/status?id=${encodeURIComponent(id)}`)
    const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>
    if (!resp.ok) {
      return { ok: false, status: 'failed', error: typeof data.error === 'string' ? data.error : t('查询音乐任务失败（HTTP {0}）', [resp.status]) }
    }
    return {
      ok: true,
      id: typeof data.id === 'string' ? data.id : id,
      status: typeof data.status === 'string' ? data.status : 'running',
      message: typeof data.message === 'string' ? data.message : null,
      error: typeof data.error === 'string' ? data.error : null,
      track: (data.track && typeof data.track === 'object') ? data.track as MusicTrack : null,
    }
  } catch (e) {
    return { ok: false, status: 'failed', error: errorMessage(e, t('查询音乐任务失败')) }
  }
}

/** 导入 BGM（dataUrl 上传或曲库 rel）。 */
export async function importDramaBgm(
  dramaId: string,
  payload: { dataUrl?: string; filename?: string; rel?: string },
): Promise<{ bgm_file: string; url?: string; bytes?: number }> {
  return postApi(`/drama/${encodeURIComponent(dramaId)}/bgm`, payload)
}

/** 配音先行：估算每镜配音时长 vs 画面时长（只估算，不改镜头时长）。 */
export async function runVoiceFirst(
  dramaId: string,
): Promise<{ shots: VoiceFirstShotResult[]; totalMs: number }> {
  const resp = await fetch(`${API_BASE}/drama/${encodeURIComponent(dramaId)}/voice-first`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  const data = (await resp.json().catch(() => ({}))) as { shots?: VoiceFirstShotResult[]; totalMs?: number; error?: string }
  if (!resp.ok || data.error) throw new Error(data.error || t('配音先行失败（HTTP {0}）', [resp.status]))
  return { shots: Array.isArray(data.shots) ? data.shots : [], totalMs: Number(data.totalMs) || 0 }
}

/** 设置字幕样式（default / vertical / cinema / bilingual / karaoke）。 */
export async function setSubtitleStyle(dramaId: string, style: string): Promise<void> {
  await postApi(`/drama/${encodeURIComponent(dramaId)}/subtitle-style`, { style })
}

/** 翻译带台词的镜头（写入 task.translations[lang]）。 */
export async function translateDramaLines(
  dramaId: string,
  lang: string,
): Promise<{ lines: TranslateLine[]; warnings?: string[] }> {
  const resp = await fetch(`${API_BASE}/drama/${encodeURIComponent(dramaId)}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lang }),
  })
  const data = (await resp.json().catch(() => ({}))) as {
    lines?: TranslateLine[]; warnings?: string[]; error?: string
  }
  if (!resp.ok || data.error) throw new Error(data.error || t('翻译失败（HTTP {0}）', [resp.status]))
  return { lines: Array.isArray(data.lines) ? data.lines : [], warnings: data.warnings }
}

/** 审阅批注动作（add / resolve / update / delete）。 */
export async function commentAction(
  dramaId: string,
  payload: {
    action: 'add' | 'resolve' | 'update' | 'delete'
    shot_index: number
    version_id?: string
    comment_id?: string
    comment?: Record<string, unknown>
    resolved?: boolean
  },
): Promise<{ comment?: DramaComment; comments?: DramaComment[]; deleted?: string }> {
  return postApi(`/drama/${encodeURIComponent(dramaId)}/comment`, payload)
}

/** 导出全部批注为 CSV。 */
export async function exportCommentsCsv(dramaId: string): Promise<{ csv: string; count: number }> {
  const data = await postApi<{ csv?: string; count?: number }>(`/drama/${encodeURIComponent(dramaId)}/comments/export`, {})
  return { csv: String(data.csv ?? ''), count: Number(data.count) || 0 }
}

/** 导出剧本/分镜交换格式（csv / edl / fcpxml）。 */
export async function exportExchange(
  dramaId: string,
  format: 'csv' | 'edl' | 'fcpxml',
): Promise<ExchangeExportResult> {
  try {
    const data = await postApi<{ filename?: string; content?: string }>('/exchange/export', { drama_id: dramaId, format })
    return { ok: true, filename: String(data.filename || ''), content: String(data.content || '') }
  } catch (e) {
    return { ok: false, filename: '', content: '', error: errorMessage(e, t('导出失败')) }
  }
}

/** 导入 Fountain / FDX 文本。 */
export async function importExchangeFile(
  format: 'fountain' | 'fdx',
  text: string,
): Promise<ExchangeImportResult> {
  try {
    const data = await postApi<{ scenes?: ExchangeScene[]; title?: string }>('/exchange/import', { format, text })
    return {
      ok: true,
      scenes: Array.isArray(data.scenes) ? data.scenes : [],
      ...(typeof data.title === 'string' && data.title !== '' ? { title: data.title } : {}),
    }
  } catch (e) {
    return { ok: false, scenes: [], error: errorMessage(e, t('导入失败')) }
  }
}

/** 成片导出：剪映草稿（beta）/ 剪辑素材包。 */
export async function exportJianying(
  dramaId: string,
  kind: 'draft' | 'clip-pack',
): Promise<JianyingExportResult> {
  try {
    const data = await postApi<JianyingExportResult>('/jianying/export', { drama_id: dramaId, kind })
    return { ...data, ok: true }
  } catch (e) {
    return { ok: false, error: errorMessage(e, t('导出失败')) }
  }
}

/** 成片质检 3.0（只给建议，不改任务状态）。 */
export async function runReconCheck(dramaId: string): Promise<ReconResult> {
  try {
    const resp = await fetch(`${API_BASE}/recon/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drama_id: dramaId }),
    })
    const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; report?: ReconReport; error?: string }
    if (!resp.ok || data.ok !== true) {
      return {
        ok: false,
        error: data.error || t('成片质检失败（HTTP {0}）', [resp.status]),
        ...(data.report ? { report: data.report } : {}),
      }
    }
    return { ok: true, ...(data.report ? { report: data.report } : {}) }
  } catch (e) {
    return { ok: false, error: errorMessage(e, t('成片质检失败')) }
  }
}

/** 视频解析镜头清单 → 新建复刻项目。 */
export async function createRemakeProject(payload: {
  title?: string
  source_name?: string
  ratio?: string
  shots: Array<{ start: number; end: number; prompt?: string; action?: string; thumb?: string }>
  duration_sec?: number
  project_id?: string
}): Promise<RemakeCreateResult> {
  try {
    const data = await postApi<{ drama_id?: string; shots?: number; status?: string }>('/remake/create', {
      ...payload,
      ...(payload.project_id === undefined && currentUnifiedProjectId() !== undefined ? { project_id: currentUnifiedProjectId() } : {}),
    })
    return {
      ok: true,
      drama_id: typeof data.drama_id === 'string' ? data.drama_id : undefined,
      shots: Number(data.shots) || 0,
      status: typeof data.status === 'string' ? data.status : undefined,
    }
  } catch (e) {
    return { ok: false, error: errorMessage(e, t('新建复刻项目失败')) }
  }
}

/**
 * 客户端生成文本文件并触发下载（CSV / EDL / FCPXML / JSON）。
 * 用 Blob URL → 临时 <a download>；不依赖宿主文件服务。
 */
export function downloadTextFile(filename: string, content: string, mime: string = 'text/plain;charset=utf-8'): boolean {
  try {
    if (typeof document === 'undefined') return false
    let url = ''
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      url = URL.createObjectURL(new Blob([content], { type: mime }))
    } else {
      url = `data:${mime},${encodeURIComponent(content)}`
    }
    const a = document.createElement('a')
    a.href = url
    a.download = filename || 'download.txt'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    if (url.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 2000)
    }
    return true
  } catch {
    return false
  }
}

/** 把 File 读成 data URL（上传 BGM / 音色复刻 / 曲库 / 音频清洗共用）。 */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error(t('读取文件失败')))
      reader.readAsDataURL(file)
    } catch (e) {
      reject(e instanceof Error ? e : new Error(t('读取文件失败')))
    }
  })
}

/** 把镜头清单草稿拼成脚本正文（Fountain/FDX 导入与复刻共用）。 */
export function scenesToScriptText(scenes: ExchangeScene[]): string {
  const parts: string[] = []
  for (const scene of scenes) {
    const block: string[] = []
    if (scene.heading) block.push(scene.heading)
    if (scene.action) block.push(scene.action)
    if (scene.dialogue) block.push(scene.dialogue)
    if (block.length > 0) parts.push(block.join('\n'))
  }
  return parts.join('\n\n')
}
