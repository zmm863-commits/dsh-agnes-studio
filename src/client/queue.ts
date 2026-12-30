/**
 * 生成队列 —— 排队 / 取消 / 失败原参重试（1.1.8 · T1）。
 *
 * 为什么自己写一个、不引队列库：
 *  1. 硬约束「不引入新依赖」；这里要的只是「一个接一个跑」的顺序 runner；
 *  2. 用户连点 5 次生成，真实诉求是「把这 5 个任务按顺序跑完」——并发只会
 *     一起撞在厂商限流上（宿主对 /images/generations 只有 3 次退避重试），
 *     四张全失败比慢 20 秒难受得多。串行不是偷懒，是这个接口的正确姿势。
 *
 * 持久化只存**元数据**：
 *  参数里的参考图 / 首尾帧常常是 dataURL（base64），存进 localStorage 会瞬间
 *  撑爆配额（生成历史层踩过同一个坑，见 studio.ts 的 GenHistoryItem 注释）。
 *  所以落盘前统一剔除 `data:` 开头的值，并记下剔了几张 —— 刷新之后点「重试」
 *  时界面必须如实说明「这次不带参考图」，不能静默丢参数。
 *
 * 刷新后的状态（不假装还在跑）：
 *  `running` → `interrupted`；`queued` 也标 `interrupted`。后者是刻意的：
 *  刷新页面后自动续跑等于「背着用户又花钱一次」，宁可让他手动点「重试」。
 *
 * 视频任务另存「平台侧任务 ID」（`remoteId` + `providerModel`）：提交成功那一刻
 * 就落盘，刷新后任务虽标 `interrupted`，用户仍可手动「继续查询」—— 只轮询结果，
 * **绝不重新提交**（不重复扣费）。同样不在刷新后自动轮询。
 */
import { t } from './i18n.ts'
import { pollVideoStatus } from './studio.ts'

// ─── 任务模型 ────────────────────────────────────────────────────────────────

/** 任务类型。 */
export type JobKind = 'image' | 'video'

/**
 * 任务状态。
 *
 * - `queued`     排队中（还没开始花钱）
 * - `running`    正在执行
 * - `done`       成功
 * - `failed`     失败（**保留原参数**，可重试）
 * - `canceled`   用户取消（图片断了请求 / 视频只停止等待）
 * - `interrupted`刷新页面导致的中断（不在本页生命周期里，绝不假装还在跑）
 */
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled' | 'interrupted'

/** 图片任务参数（提交时快照，重试时原样复用）。 */
export interface ImageJobParams {
  kind: 'image'
  prompt: string
  model: string
  size: string
  ratio: string
  /** 每一张用的种子：提交时就算好，重试必须复现同一批。
   *  允许 undefined = 「不传种子」；JSON 会把它写成 null，执行器要还原。 */
  seeds: Array<number | undefined>
  /** 本批张数（1 / 2 / 4）。批量整体是**一个任务**，内部串行。 */
  batch: number
  /** 参考图；dataURL 只活在内存里，落盘时被剔除。 */
  images?: string[]
  /** 1.4.0 D5：统一 Project 层 id（入队时快照）。 */
  projectId?: string
  /** 场景回写目标（提交时锁定，避免跑的时候用户换了项目还写错地方）。 */
  scene?: { projectId: string; index: number }
  /**
   * 1.6.0：多模型同屏 PK。>=2 个模型时每个模型按**同一提示词 / 尺寸 / 参考图 /
   * 首个种子**各出 1 张（`batch` 忽略），结果按 `batchResults[].model` 标注并共用
   * 一个 batchId 入历史。缺省或 1 个 = 普通单模型（或批量）行为不变。
   */
  models?: string[]
}

/** 视频任务参数。 */
export interface VideoJobParams {
  kind: 'video'
  prompt: string
  model: string
  mode: 'text' | 'keyframe' | 'reference'
  seconds: string
  size: string
  ratio: string
  firstFrame?: string
  lastFrame?: string
  images?: string[]
  seed?: number
  /** 1.4.0 E1：模型支持原生音频时请求「音画同出」。 */
  audio?: boolean
  /** 1.4.0 D5：统一 Project 层 id（入队时快照）。 */
  projectId?: string
  scene?: { projectId: string; index: number }
}

/** 任务参数联合。 */
export type JobParams = ImageJobParams | VideoJobParams

/** 一条任务（元数据 + 参数）。 */
export interface JobRecord {
  id: string
  kind: JobKind
  /** 列表里的一句话摘要（提示词前若干字），不含完整正文以外的隐私。 */
  label: string
  params: JobParams
  status: JobStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  /** 失败原因 / 中断原因（可重试时用户要能看懂为什么）。 */
  error?: string
  /** 已请求取消但执行器还没回来（视频最明显：只是不再等它）。 */
  canceling?: boolean
  /** 落盘时被剔除的本机图片数量（参考图 / 首尾帧）。 */
  dropped?: number
  /**
   * 平台侧远程视频任务 ID。`generateVideo` 一返回就由执行器写进任务并落盘，
   * 刷新后据此调用 `resumeRemote` 续查；没有它就只能重试（重新提交）。
   */
  remoteId?: string
  /** 提交视频时实际使用的模型（续查要按同一个 `model_name` 查询）。 */
  providerModel?: string
  /** 续查得到的成片地址（`done` 时写入，界面可直接展示/下载）。 */
  resultUrl?: string
  /** 续查得到的最新进度（0–100）。 */
  progress?: number
}

/**
 * 执行器拿到的控制柄。
 *
 * 图片与视频的「取消」语义不同，这里刻意分开：
 *  - 图片：真正断掉到 `/agnes-studio/api/proxy` 的 fetch（AbortController）；
 *  - 视频：任务已经在平台侧跑起来，撤销不了，只能**停止等待** —— 界面话术
 *    必须讲清楚「任务可能仍在平台侧生成」，不能骗用户说取消成功了。
 */
export interface JobControl {
  /** 当前任务 id（执行器回写远程任务信息时用）。 */
  readonly jobId: string
  /** 图片任务用：中断 fetch。 */
  readonly signal: AbortSignal
  /** 主动断请求（仅图片；视频调用它只置停止标记）。 */
  abort: () => void
  /** 视频任务轮询里每圈问一次：要不要停止等待。 */
  stopRequested: () => boolean
  /** 请求停止等待（视频取消走这里）。 */
  requestStop: () => void
  /**
   * 记录平台侧远程任务 ID（视频提交成功后立刻调用）。立即落盘，刷新后仍在，
   * 用户可手动「继续查询」而不重新提交。
   */
  attachRemote: (remoteId: string, providerModel?: string) => void
}

/** 执行结果：`canceled` 与 `done` 分开，队列据此落不同状态。 */
export type JobOutcome = 'done' | 'canceled'

/** 任务执行器：由面板注入（真正的生成代码在 panel.tsx）。 */
export type JobExecutor = (job: JobRecord, ctl: JobControl) => Promise<JobOutcome>

/** 计数（界面徽标用）。 */
export interface JobCounts {
  running: number
  queued: number
  /** 可重试的（failed / canceled / interrupted）。 */
  retryable: number
  /** 全部条数（列表长度）。 */
  total: number
}

/** 队列对外接口。 */
export interface JobQueue {
  subscribe(fn: () => void): () => void
  snapshot(): JobRecord[]
  counts(): JobCounts
  enqueue(kind: JobKind, label: string, params: JobParams): JobRecord
  cancel(id: string): void
  cancelRunning(): void
  retry(id: string): void
  clearFinished(): void
  setExecutor(fn: JobExecutor | null): void
  /** 记录视频任务在平台侧的远程 ID（提交成功后由执行器调用）。 */
  attachRemote(id: string, remoteId: string, providerModel?: string): void
  /**
   * 手动续查带 `remoteId` 的视频任务：只调用 `pollVideoStatus`，绝不重新提交。
   * 成功 → done + resultUrl；失败 → failed + 可读 error；仍在进行 → running。
   */
  resumeRemote(id: string): Promise<void>
}

// ─── 持久化 ──────────────────────────────────────────────────────────────────

const JOBS_KEY = 'agnes-studio-jobs'
/**
 * 最多保留多少条。
 *
 * 20 条 ≈ 5 次批量出图。任务元数据只有提示词摘要与参数（不含图），
 * 每条几百字节，20 条远够；再多列表本身就没法看了。
 */
const JOBS_MAX = 20

/**
 * 剔除参数里的本机图片（dataURL），返回是否需要记账。
 *
 * 为什么是 `data:` 而不是「长度 > N」：远程图是 http(s) 开头的短 URL，
 * 本机上传 / 粘贴的图是 `data:image/png;base64,...`，前缀判别既准又便宜。
 * @param params - 任务参数（会被浅拷贝）。
 * @returns 剔除了几张。
 */
function stripLocalImages(params: JobParams): { params: JobParams; dropped: number } {
  const next: JobParams = { ...params } as JobParams
  let dropped = 0
  const isLocal = (v: unknown): boolean => typeof v === 'string' && v.startsWith('data:')
  const cleanList = (list: string[] | undefined): string[] | undefined => {
    if (!list) return undefined
    const kept = list.filter(v => !isLocal(v))
    dropped += list.length - kept.length
    return kept.length > 0 ? kept : undefined
  }
  const images = cleanList(next.images)
  if (images !== undefined) next.images = images
  else if (next.images !== undefined) delete next.images

  if (next.kind === 'video') {
    if (isLocal(next.firstFrame)) { dropped++; delete next.firstFrame }
    if (isLocal(next.lastFrame)) { dropped++; delete next.lastFrame }
  }
  return { params: next, dropped }
}

/**
 * 裁到上限：先挤掉最老的「已结束」任务，running / queued 永不被挤掉。
 * @param list - 当前列表。
 * @returns 裁剪后的列表。
 */
function trimJobs(list: JobRecord[]): JobRecord[] {
  if (list.length <= JOBS_MAX) return list
  const rank: Record<JobStatus, number> = {
    running: 0, queued: 1, failed: 2, interrupted: 3, canceled: 4, done: 5,
  }
  const droppable = list
    .filter(j => j.status !== 'running' && j.status !== 'queued')
    .sort((a, b) => (rank[a.status] - rank[b.status]) || (a.createdAt - b.createdAt))
  const need = list.length - JOBS_MAX
  const drop = new Set(droppable.slice(0, Math.max(0, need)).map(j => j.id))
  return list.filter(j => !drop.has(j.id))
}

// ─── 单例状态 ────────────────────────────────────────────────────────────────

let jobs: JobRecord[] | null = null
const listeners = new Set<() => void>()
let executor: JobExecutor | null = null
/** 当前正在跑的任务与其控制柄（同一时刻最多一个）。 */
let active: { id: string; ctl: JobControl } | null = null
/** 正在续查远程结果的任务（防连点「继续查询」并发轮询同一条）。 */
const resuming = new Set<string>()

/** 读 localStorage：任何异常都当作「没有记录」，绝不让面板读崩。 */
function loadJobs(): JobRecord[] {
  if (jobs !== null) return jobs
  let list: JobRecord[] = []
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(JOBS_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        list = parsed
          .filter((j): j is JobRecord => j !== null && typeof j === 'object'
            && typeof (j as JobRecord).id === 'string'
            && ((j as JobRecord).kind === 'image' || (j as JobRecord).kind === 'video'))
          // 旧数据 / 手改过的数据：状态字段不合法就当已结束，避免 runner 起飞
          .map(j => (['queued', 'running', 'done', 'failed', 'canceled', 'interrupted'].includes(j.status)
            ? j : { ...j, status: 'interrupted' as JobStatus }))
      }
    }
  } catch {
    list = []
  }
  // 刷新 = 本页生命周期之外：running 不可能还在跑，queued 也不自动续跑（花钱的事）
  // 视频任务若已存了 remoteId，中断文案要点明「可继续查询」——但绝不自动查。
  list = list.map(j => {
    if (j.status === 'running') {
      const canResume = j.kind === 'video' && typeof j.remoteId === 'string' && j.remoteId !== ''
      return {
        ...j,
        status: 'interrupted' as JobStatus,
        error: canResume
          ? t('刷新后中断，可继续查询远程任务（不会重新提交）')
          : t('刷新后中断，未继续执行'),
      }
    }
    if (j.status === 'queued') {
      return { ...j, status: 'interrupted' as JobStatus, error: t('刷新后未自动续跑（要跑请点「重试」）') }
    }
    return j
  })
  jobs = trimJobs(list)
  return jobs
}

/** 落盘（剔除本机图片 + 裁上限）。 */
function persist(): void {
  if (jobs === null) return
  try {
    const rows = jobs.map(j => {
      const { params, dropped } = stripLocalImages(j.params)
      return { ...j, params, dropped: dropped > 0 ? dropped : j.dropped }
    })
    localStorage.setItem(JOBS_KEY, JSON.stringify(trimJobs(rows)))
  } catch {
    // 配额满 / 隐私模式：队列继续在内存里跑，只是刷新后不恢复
  }
}

/** 通知订阅者（并顺手落盘）。 */
function notify(): void {
  persist()
  listeners.forEach(fn => {
    try { fn() } catch { /* 单个订阅者抛错不能拖垮队列 */ }
  })
}

// ─── 控制柄 ──────────────────────────────────────────────────────────────────

/**
 * 造一个控制柄。
 *
 * AbortController 在极老的环境里可能不存在（smoke 的沙箱就没有），
 * 所以这里必须兜底而不是直接 new —— 队列是模块级单例，加载期不能抛。
 */
function createControl(jobId: string): JobControl {
  let stop = false
  let ctrl: AbortController | null = null
  try {
    if (typeof AbortController === 'function') ctrl = new AbortController()
  } catch { ctrl = null }
  const signal = (ctrl !== null ? ctrl.signal : { aborted: false }) as AbortSignal
  return {
    jobId,
    signal,
    abort: () => {
      stop = true
      try { ctrl?.abort() } catch { /* 已经 abort 过 */ }
    },
    stopRequested: () => stop,
    requestStop: () => { stop = true },
    attachRemote: (remoteId, providerModel) => { attachRemoteToJob(jobId, remoteId, providerModel) },
  }
}

/**
 * 把平台侧任务 ID 写进任务并立即落盘。
 *
 * 提交成功但还没来得及写的话，刷新一次这条视频就彻底找不回来了（只能重新提交
 * 再花一次钱）。所以这里不走延迟更新：`notify()` 同步 persist。
 * @param jobId - 任务 id。
 * @param remoteId - 平台侧任务 id（空串忽略）。
 * @param providerModel - 提交时用的模型。
 */
function attachRemoteToJob(jobId: string, remoteId: string, providerModel?: string): void {
  if (typeof remoteId !== 'string' || remoteId === '') return
  const job = loadJobs().find(j => j.id === jobId)
  if (job === undefined || job.kind !== 'video') return
  job.remoteId = remoteId
  if (typeof providerModel === 'string' && providerModel !== '') job.providerModel = providerModel
  notify()
}

// ─── runner ──────────────────────────────────────────────────────────────────

/** 找到下一条排队任务。 */
function nextQueued(): JobRecord | undefined {
  return loadJobs().find(j => j.status === 'queued')
}

/**
 * 顺序 runner：一次只跑一条，跑完自动接下一条。
 *
 * 用 `active` 而不是布尔标志做闸门：enqueue / cancel / setExecutor 都可能
 * 在任意时刻触发本函数，同步地把 active 置位才能保证不会起两条。
 */
function pump(): void {
  if (active !== null || executor === null) return
  const job = nextQueued()
  if (job === undefined) return

  job.status = 'running'
  job.startedAt = Date.now()
  job.error = undefined
  job.canceling = false
  notify()

  const ctl = createControl(job.id)
  active = { id: job.id, ctl }
  const run = executor

  void Promise.resolve()
    .then(() => run(job, ctl))
    .then(outcome => {
      job.status = outcome === 'canceled' ? 'canceled' : 'done'
      if (outcome === 'canceled') job.error = undefined
      job.finishedAt = Date.now()
      job.canceling = false
    })
    .catch((e: unknown) => {
      // 执行器自己已经把错误显示在界面上了；这里只负责把任务标成可重试
      job.status = 'failed'
      job.error = e instanceof Error ? e.message : String(e)
      job.finishedAt = Date.now()
      job.canceling = false
    })
    .then(() => {
      active = null
      notify()
      pump()
    })
}

// ─── 对外接口 ────────────────────────────────────────────────────────────────

let seq = 0

/** 队列单例（模块级，跨面板开合存活：关面板不会取消已经在跑的任务）。 */
export const queue: JobQueue = {
  subscribe(fn) {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  },

  snapshot() {
    return [...loadJobs()]
  },

  counts() {
    const list = loadJobs()
    return {
      running: list.filter(j => j.status === 'running').length,
      queued: list.filter(j => j.status === 'queued').length,
      retryable: list.filter(j => j.status === 'failed' || j.status === 'canceled' || j.status === 'interrupted').length,
      total: list.length,
    }
  },

  enqueue(kind, label, params) {
    const list = loadJobs()
    seq += 1
    const job: JobRecord = {
      // 时间戳 + 序号 + 随机尾巴：同毫秒连点也不会撞 id
      id: `j${Date.now().toString(36)}_${seq}_${Math.random().toString(36).slice(2, 6)}`,
      kind,
      label,
      params,
      status: 'queued',
      createdAt: Date.now(),
    }
    list.push(job)
    jobs = trimJobs(list)
    notify()
    pump()
    return job
  },

  cancel(id) {
    const job = loadJobs().find(j => j.id === id)
    if (job === undefined) return
    if (job.status === 'queued') {
      job.status = 'canceled'
      job.finishedAt = Date.now()
      notify()
      return
    }
    if (job.status === 'running') {
      job.canceling = true
      if (active !== null && active.id === id) {
        if (job.kind === 'image') active.ctl.abort()
        else active.ctl.requestStop()
      } else if (!resuming.has(id)) {
        // 续查后仍在平台侧生成的任务不在本页执行器里：停止等待 = 只结束本页状态，
        // 平台侧任务照旧（与视频取消语义一致，界面话术也这么写）。
        job.status = 'canceled'
        job.finishedAt = Date.now()
        job.canceling = false
      }
      notify()
    }
  },

  cancelRunning() {
    if (active !== null) queue.cancel(active.id)
  },

  retry(id) {
    const job = loadJobs().find(j => j.id === id)
    if (job === undefined) return
    if (job.status !== 'failed' && job.status !== 'canceled' && job.status !== 'interrupted') return
    job.status = 'queued'
    job.error = undefined
    job.canceling = false
    job.startedAt = undefined
    job.finishedAt = undefined
    // 重试 = 重新提交（可能再次花钱），旧的远程任务不再续查
    job.remoteId = undefined
    job.providerModel = undefined
    job.resultUrl = undefined
    job.progress = undefined
    notify()
    pump()
  },

  clearFinished() {
    const list = loadJobs().filter(j => j.status === 'running' || j.status === 'queued')
    jobs = list
    notify()
  },

  setExecutor(fn) {
    executor = fn
    // 面板挂载（或重新挂载）时把排队中的任务接上
    if (fn !== null) pump()
  },

  attachRemote(id, remoteId, providerModel) {
    attachRemoteToJob(id, remoteId, providerModel)
  },

  async resumeRemote(id) {
    const job = loadJobs().find(j => j.id === id)
    if (job === undefined) throw new Error(t('找不到这条任务'))
    if (job.kind !== 'video') throw new Error(t('只有视频任务支持继续查询'))
    if (typeof job.remoteId !== 'string' || job.remoteId === '') {
      throw new Error(t('这条任务没有保存远程任务 ID，无法继续查询（可点「重试」重新提交）'))
    }
    if (resuming.has(id)) throw new Error(t('正在查询这条任务，请稍候'))
    if (active !== null) {
      throw new Error(active.id === id
        ? t('这条任务正在执行中，请稍候')
        : t('队列正在执行其它任务，请稍候再继续查询'))
    }

    resuming.add(id)
    job.status = 'running'
    job.error = undefined
    job.canceling = false
    if (job.startedAt === undefined) job.startedAt = Date.now()
    job.finishedAt = undefined
    const ctl = createControl(id)
    // 占住 runner 的闸门：续查期间不启动排队任务，取消按钮也能走「停止等待」
    active = { id, ctl }
    notify()

    try {
      const status = await pollVideoStatus(job.remoteId, job.providerModel)
      // 轮询期间任务可能被清掉（例如用户清空已结束任务）；按 id 重新取一次
      const current = loadJobs().find(j => j.id === id)
      if (current === undefined) return
      if (ctl.stopRequested()) {
        current.status = 'canceled'
        current.finishedAt = Date.now()
        current.canceling = false
        notify()
        return
      }

      if (status.status === 'completed') {
        if (typeof status.url === 'string' && status.url !== '') {
          current.status = 'done'
          current.resultUrl = status.url
          current.progress = 100
          current.error = undefined
        } else {
          current.status = 'failed'
          current.error = t('远程任务已完成，但未返回成片地址')
        }
        current.finishedAt = Date.now()
      } else if (status.status === 'failed') {
        current.status = 'failed'
        current.error = status.error || t('视频生成失败')
        current.finishedAt = Date.now()
      } else {
        // 还在平台侧生成：保持 running，用户可以稍后再点一次「继续查询」
        current.status = 'running'
        if (typeof status.progress === 'number') current.progress = status.progress
        current.error = undefined
      }
      current.canceling = false
      notify()
    } catch (e) {
      const current = loadJobs().find(j => j.id === id)
      if (current === undefined) return
      current.status = 'failed'
      current.error = e instanceof Error ? e.message : String(e)
      current.finishedAt = Date.now()
      current.canceling = false
      notify()
    } finally {
      resuming.delete(id)
      if (active !== null && active.id === id) {
        active = null
        // 续查结束（或取消）后，把队列里排着的任务接上
        pump()
      }
    }
  },
}
