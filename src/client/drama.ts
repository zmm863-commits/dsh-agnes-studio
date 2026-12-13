// ─── 短剧流水线客户端 API 模块 ─────────────────────────────────────────────
// 与 Host 端短剧 API 通信、管理任务状态、提供类型定义
// ─────────────────────────────────────────────────────────────────────────────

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
}

/** 素材 */
export interface DramaAsset {
  category: 'characters' | 'scenes' | 'props';
  name: string;
  desc: string;
  prompt_en?: string;
  img_prompt?: string;
  image_url?: string;
  status: 'pending' | 'generating' | 'done' | 'error';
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
  model: string;
  seed?: number;
  refs?: string[];
  started_at: number;
  finished_at: number;
  /** 成片时长（秒）；失败版本为 0。 */
  duration: number;
  attempts: number;
  status: 'generating' | 'completed' | 'failed';
  note?: string;
}

/** 视频结果 */
export interface VideoResult {
  shot_index: number;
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
}): Promise<{ drama_id: string }> {
  const resp = await fetch(`${API_BASE}/drama/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!resp.ok) throw new Error('导入剧本失败');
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
  if (!resp.ok) throw new Error('创建短剧失败');
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
  return data;
}

/** 查询短剧状态 */
export async function getDramaStatus(dramaId: string): Promise<DramaTask> {
  const resp = await fetch(`${API_BASE}/drama/status/${dramaId}`);
  if (!resp.ok) throw new Error('查询短剧状态失败');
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
  opts: { scope?: VideoScope; cost_per_second?: number } = {},
): Promise<{ queued: number; scope?: VideoScope; shots?: number[]; message?: string }> {
  const resp = await fetch(`${API_BASE}/drama/${dramaId}/videos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: opts.scope || 'missing', cost_per_second: opts.cost_per_second }),
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) throw new Error(data?.error || `启动失败（HTTP ${resp.status}）`)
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
  if (!resp.ok || data?.error) throw new Error(data?.error || `审核失败（HTTP ${resp.status}）`)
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
      error: data?.error || `合成失败（HTTP ${resp.status}）`,
      report: data?.report,
    }
  }
  return data as MergeResult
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
