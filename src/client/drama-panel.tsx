/**
 * Agnes Creative Studio — Drama Pipeline Panel
 *
 * Complete short-drama creation workbench: story → script → storyboard →
 * assets → video, with per-step editing, confirmation, regeneration, and
 * live polling.  Uses plain React.createElement (no JSX). React is resolved
 * from DSH's client module loader.
 */

import { useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'

// ─── Imports ──────────────────────────────────────────────────────────────

import { injectStyles } from './styles.ts'
import { renderNewTaskForm, renderTaskList, renderCenter, renderRight, type DramaViewVars } from './drama-views.tsx'
import {
  type DramaTask, type DramaPreflightReport, type ReworkReason, type VideoResult, type VideoVersion,
  createDrama, getDramaStatus, stopDrama, resumeDrama, confirmDrama, regenerateDrama,
  generateAllShotVideos, mergeDrama, pollDramaStatus, saveDramaTask, listDramaTasks, deleteDramaTask,
  reviewShot, requestPreflight, loadCostPerSecond, saveCostPerSecond,
} from './drama.ts'

// ─── Constants ────────────────────────────────────────────────────────────


// ─── Renderers（原同文件上半部，已切到单独模块）─────────────────────────────

import { IMAGE_MODELS_DEFAULT, VIDEO_MODELS_DEFAULT, TERMINAL, buildModelOptions } from './drama-renderers.tsx'

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * 带类型的 useState 包装。
 *
 * react-shim 把 useState 声明成 `any`，直接写 `useState<T>` 会报 TS2347，
 * 且 setter 里的回调参数会退化成隐式 any。新加状态一律走这里，免得每加一个
 * 状态就多两条类型噪音（老状态保持原样，避免顺手改动无关代码）。
 */
function useTypedState<T>(
  initial: T | (() => T),
): [T, (value: T | ((prev: T) => T)) => void] {
  return useState(initial) as unknown as [T, (value: T | ((prev: T) => T)) => void]
}

// ─── Props ────────────────────────────────────────────────────────────────

export interface DramaPanelProps {
  imageModels: Record<string, string>
  videoModels: Record<string, string>
  onGenerateImage?: (prompt: string, model: string) => void
}

// ─── Helpers ──────────────────────────────────────────────────────────────

export function DramaPanel({ imageModels, videoModels }: DramaPanelProps) {
  injectStyles()

  // ── State ─────────────────────────────────────────────────────────────
  const [currentTask, setCurrentTask] = useState<DramaTask | null>(null)
  const [taskList, setTaskList] = useState<DramaTask[]>([])
  const [prompt, setPrompt] = useState('')
  const [textModel, setTextModel] = useState('agnes-3.0-flash')
  const [imageModel, setImageModel] = useState('agnes-image-2.5-flash')
  const [videoModel, setVideoModel] = useState('agnes-video-2.5-flash')
  const [shotDuration, setShotDuration] = useState(5)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [editContent, setEditContent] = useState('')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [merging, setMerging] = useState(false)
  const [ffStatus, setFfStatus] = useState<{ available: boolean; hint: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [finalCut, setFinalCut] = useState<{ url: string; duration: number; shots: number } | null>(null)
  // 合成前检查报告：每次审核 / 生成完成 / 单价变化后刷新
  const [preflight, setPreflight] = useTypedState<DramaPreflightReport | null>(null)
  // 合成门禁的显式逃生门：默认关，打开后成片会带上未通过镜头
  const [includeUnreviewed, setIncludeUnreviewed] = useTypedState(false)
  // 单价是「本地估算设置」，默认 0 表示不估算
  const [costPerSecond, setCostPerSecondState] = useTypedState<number>(() => loadCostPerSecond())
  // 每镜预览哪一版：纯本地视图状态，不写回 Host
  const [previewVersions, setPreviewVersions] = useTypedState<Record<number, string>>({})

  // Polling ref so we can clean up on unmount
  const stopPollRef = useRef<(() => void) | null>(null)

  // 合成需要 ffmpeg：提前探测，缺了就在成片区预警而不是等到点按钮才报错
  useEffect(() => {
    fetch('/agnes-studio/api/ffmpeg')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        // null = route missing / probe failed → unknown, do NOT warn.
        if (!d || typeof d.available !== 'boolean') { setFfStatus(null); return }
        setFfStatus({ available: d.available, hint: String(d.hint ?? '') })
      })
      .catch(() => setFfStatus(null))
  }, [])

  // ── 轮询：统一入口 ────────────────────────────────────────────────────
  /**
   * 开始轮询（已在轮询时不重复启动）。
   *
   * 为什么必须能在「已完成」之后再次启动：终态任务被审核、退回或重做后状态会变，
   * 而轮询一进终态就停了 —— 原来的实现只能靠刷新页面才看得到新进度。
   */
  const startPolling = useCallback((dramaId: string) => {
    if (stopPollRef.current) return
    const stopPolling = pollDramaStatus(dramaId, (task) => {
      // 换任务时旧请求可能已经在路上：晚到的旧任务不能覆盖当前任务
      if (!task || task.drama_id !== dramaId) return
      setCurrentTask(task)
      saveDramaTask(task)
      void listDramaTasks().then(setTaskList)
      if (TERMINAL.has(task.status)) {
        stopPolling()
        stopPollRef.current = null
      }
    })
    stopPollRef.current = stopPolling
  }, [])

  /** 换任务前先掐掉旧轮询，否则旧任务的回调会覆盖新任务的 currentTask。 */
  const stopPollingNow = useCallback(() => {
    if (stopPollRef.current) {
      stopPollRef.current()
      stopPollRef.current = null
    }
  }, [])

  // ── Model option lists ────────────────────────────────────────────────
  const imgOpts = buildModelOptions(imageModels, IMAGE_MODELS_DEFAULT)
  const vidOpts = buildModelOptions(videoModels, VIDEO_MODELS_DEFAULT)

  // ── Load task list on mount ────────────────────────────────────────────
  useEffect(() => {
    void listDramaTasks().then(setTaskList)
    return () => {
      if (stopPollRef.current) stopPollRef.current()
    }
  }, [])

  // ── Keep task list synced when currentTask changes ─────────────────────
  useEffect(() => {
    if (currentTask) {
      void listDramaTasks().then(setTaskList)
    }
  }, [currentTask])

  // ── Start new drama ───────────────────────────────────────────────────
  const handleStart = useCallback(async () => {
    if (!prompt.trim() || loading) return
    setLoading(true)
    setError('')
    setEditContent('')
    try {
      const { drama_id } = await createDrama({
        prompt: prompt.trim(),
        text_model: textModel,
        image_model: imageModel,
        video_model: videoModel,
        shot_duration: shotDuration,
      })

      const initialTask: DramaTask = {
        drama_id,
        prompt: prompt.trim(),
        status: 'started',
        step: '',
        message: '正在启动...',
        text_model: textModel,
        image_model: imageModel,
        video_model: videoModel,
        shot_duration: shotDuration,
        created_at: Date.now(),
        updated_at: Date.now(),
      }
      setCurrentTask(initialTask)
      setSelectedTaskId(drama_id)
      saveDramaTask(initialTask)
      void listDramaTasks().then(setTaskList)

      stopPollingNow()
      startPolling(drama_id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '启动失败')
    } finally {
      setLoading(false)
    }
  }, [prompt, textModel, imageModel, videoModel, shotDuration, loading, startPolling, stopPollingNow])

  // ── Select a task from history ────────────────────────────────────────
  const handleSelectTask = useCallback(
    (dramaId: string) => {
      stopPollingNow()

      setSelectedTaskId(dramaId)
      setEditContent('')

      const found = taskList.find((t) => t.drama_id === dramaId)
      if (found) {
        setCurrentTask(found)
        // 终态任务也要能轮询：审核/重做之后状态可能再变
        startPolling(dramaId)
      } else {
        setLoading(true)
        getDramaStatus(dramaId)
          .then((task) => {
            setCurrentTask(task)
            saveDramaTask(task)
            void listDramaTasks().then(setTaskList)
            startPolling(dramaId)
          })
          .catch(() => setError('加载任务失败'))
          .finally(() => setLoading(false))
      }
    },
    [taskList, startPolling, stopPollingNow],
  )

  // ── Stop / Resume / Delete ────────────────────────────────────────────
  const handleStop = useCallback(async () => {
    if (!currentTask) return
    try {
      await stopDrama(currentTask.drama_id)
      stopPollingNow()
      const updated = { ...currentTask, status: 'stopped' as const }
      setCurrentTask(updated)
      saveDramaTask(updated)
      void listDramaTasks().then(setTaskList)
    } catch (e) {
      setError(e instanceof Error ? e.message : '停止失败')
    }
  }, [currentTask, stopPollingNow])

  const handleResume = useCallback(async () => {
    if (!currentTask) return
    try {
      await resumeDrama(currentTask.drama_id)
      startPolling(currentTask.drama_id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复失败')
    }
  }, [currentTask, startPolling])

  const handleDeleteTask = useCallback(
    (dramaId: string) => {
      deleteDramaTask(dramaId)
      void listDramaTasks().then(setTaskList)
      if (selectedTaskId === dramaId) {
        if (stopPollRef.current) {
          stopPollRef.current()
          stopPollRef.current = null
        }
        setCurrentTask(null)
        setSelectedTaskId(null)
        setEditContent('')
      }
    },
    [selectedTaskId],
  )

  // ── Confirm / regenerate wrappers ────────────────────────────────────
  const handleConfirmField = useCallback(
    async (field: 'story' | 'script', content: string) => {
      if (!currentTask) return
      try {
        await confirmDrama(currentTask.drama_id, { field, content })
        setEditContent('')
      } catch (e) {
        setError(e instanceof Error ? e.message : '确认失败')
      }
    },
    [currentTask],
  )

  const handleRegenerateStep = useCallback(
    async (step: 'story' | 'script') => {
      if (!currentTask) return
      try {
        setEditContent('')
        await regenerateDrama(currentTask.drama_id, { step })
      } catch (e) {
        setError(e instanceof Error ? e.message : '重新生成失败')
      }
    },
    [currentTask],
  )

  /** 本地打一个补丁：终态任务不再轮询，审核/生成后必须自己刷新视图 */
  const patchShotLocal = useCallback(
    (shotIndex: number, patch: Partial<VideoResult>) => {
      if (!currentTask) return
      const next: DramaTask = {
        ...currentTask,
        video_results: (currentTask.video_results || []).map((v: VideoResult) =>
          v.shot_index === shotIndex ? { ...v, ...patch } : v,
        ),
      }
      setCurrentTask(next)
      saveDramaTask(next)
    },
    [currentTask],
  )

  const handleConfirmVideoShot = useCallback(
    async (shotIndex: number) => {
      if (!currentTask) return
      try {
        setError('')
        await confirmDrama(currentTask.drama_id, {
          field: 'video',
          shot_index: shotIndex,
          action: 'start',
          cost_per_second: costPerSecond,
        })
        // 乐观置为生成中，防连点；服务端还有 409 + 并发锁兜底
        patchShotLocal(shotIndex, { status: 'generating', error: undefined })
        startPolling(currentTask.drama_id)
      } catch (e) {
        setError(e instanceof Error ? e.message : '生成视频失败')
      }
    },
    [currentTask, costPerSecond, patchShotLocal, startPolling],
  )

  /**
   * 批量生成，按范围拆开。
   *
   * 已通过的镜头由引擎跳过，所以这里不需要再过滤一遍 —— 但也正因为跳过逻辑在
   * 服务端，界面上的按钮只负责把「用户到底想补哪一批」说清楚。
   */
  const handleGenerateBatch = useCallback(
    async (scope: 'missing' | 'failed' | 'rework') => {
      if (!currentTask) return
      try {
        setError('')
        setNotice('')
        const r = await generateAllShotVideos(currentTask.drama_id, { scope, cost_per_second: costPerSecond })
        const label = scope === 'failed' ? '失败镜头' : scope === 'rework' ? '需重做镜头' : '未生成镜头'
        setNotice(
          r.queued > 0
            ? `已排队 ${r.queued} 个${label}，正在依次生成（每镜约 2-4 分钟）…`
            : r.message || '没有需要生成的镜头',
        )
        startPolling(currentTask.drama_id)
      } catch (e) {
        setError(e instanceof Error ? e.message : '启动失败')
      }
    },
    [currentTask, costPerSecond, startPolling],
  )

  /** 逐镜审核：通过 / 退回 / 跳过 / 重置 */
  const handleReviewShot = useCallback(
    async (
      shotIndex: number,
      action: 'approve' | 'rework' | 'skip' | 'reset',
      reason?: ReworkReason,
      versionId?: string,
    ) => {
      if (!currentTask) return
      try {
        setError('')
        const r = await reviewShot(currentTask.drama_id, {
          shot_index: shotIndex,
          action,
          reason,
          version_id: versionId,
          cost_per_second: costPerSecond,
        })
        if (r.report) setPreflight(r.report)
        // 同步一份本地状态：Host 返回后不一定还有轮询在跑
        const vr = (currentTask.video_results || []).find((v: VideoResult) => v.shot_index === shotIndex)
        const approveTarget =
          versionId ||
          vr?.approved_version_id ||
          [...(vr?.versions || [])].reverse().find((v: VideoVersion) => v.status === 'completed')?.id
        patchShotLocal(shotIndex, {
          review_status:
            action === 'approve' ? 'approved' : action === 'rework' ? 'rework' : action === 'skip' ? 'skipped' : 'pending',
          rework_reason: action === 'rework' ? reason : undefined,
          reviewed_at: action === 'reset' ? undefined : Date.now(),
          approved_version_id: action === 'approve' ? approveTarget : undefined,
        })
        void listDramaTasks().then(setTaskList)
      } catch (e) {
        setError(e instanceof Error ? e.message : '审核失败')
      }
    },
    [currentTask, costPerSecond, patchShotLocal, setPreflight],
  )

  /** 切换某镜预览的版本（纯本地视图状态） */
  const handlePreviewVersion = useCallback((shotIndex: number, versionId: string) => {
    setPreviewVersions((prev) => ({ ...prev, [shotIndex]: versionId }))
  }, [])

  /**
   * 单价改动：本地记住 + 立刻按新单价重算展示。
   *
   * Host 只在下次读取时按同一口径重算 est_cost，所以这里同步刷一份本地任务，
   * 否则刚填完单价、汇总条还写着「未设单价」。
   */
  const handleCostPerSecondChange = useCallback((value: number) => {
    const v = isFinite(value) && value > 0 ? value : 0
    setCostPerSecondState(v)
    saveCostPerSecond(v)
    if (!currentTask) return
    const next: DramaTask = {
      ...currentTask,
      cost_per_second: v,
      video_results: (currentTask.video_results || []).map((x: VideoResult) => ({
        ...x,
        est_cost: v > 0 ? Math.round((Number(x.billed_seconds) || 0) * v * 100) / 100 : 0,
      })),
    }
    setCurrentTask(next)
    saveDramaTask(next)
  }, [currentTask])

  /**
   * 刷新合成前检查报告。
   *
   * 触发点是「任务内容变了」（updated_at 变）和「审核/单价/开关变了」，不是每次
   * 轮询都拉：预检要 stat 视频文件，没必要每 3 秒来一遍。
   */
  useEffect(() => {
    if (!currentTask) {
      setPreflight(null)
      return
    }
    let alive = true
    void requestPreflight(currentTask.drama_id, {
      include_unreviewed: includeUnreviewed,
      cost_per_second: costPerSecond,
    }).then((report) => {
      if (alive && report) setPreflight(report)
    })
    return () => {
      alive = false
    }
  }, [currentTask?.drama_id, currentTask?.updated_at, includeUnreviewed, costPerSecond])

  /** 把「已通过」的镜头合成为成片；未通过时由门禁给出可读清单 */
  const handleMerge = useCallback(
    async (withSubtitles: boolean) => {
      if (!currentTask || merging) return
      setMerging(true)
      setError('')
      setNotice('')
      try {
        const r = await mergeDrama(currentTask.drama_id, {
          subtitles: withSubtitles,
          include_unreviewed: includeUnreviewed,
        })
        if (r.report) setPreflight(r.report)
        if (!r.ok) {
          // 门禁拦住不是异常：把可读清单留在错误条里，别把界面弄成崩溃样
          setError(r.error || '合成失败')
          return
        }
        setFinalCut({ url: r.url || '', duration: r.duration || 0, shots: r.shots || 0 })
        setNotice(
          `成片已生成：${r.shots} 个镜头，${Number(r.duration || 0).toFixed(1)} 秒` +
            (includeUnreviewed ? '（包含未审镜头）' : ''),
        )
        startPolling(currentTask.drama_id)
      } catch (e) {
        setError(e instanceof Error ? e.message : '合成失败')
      } finally {
        setMerging(false)
      }
    },
    [currentTask, merging, includeUnreviewed, startPolling],
  )

  // ── New task panel ────────────────────────────────────────────────────
  // ── 视图变量汇总（传给 drama-views.tsx 的四个视图）────────────────────────
  const viewVars: DramaViewVars = {
    currentTask, taskList, prompt, textModel, imageModel, videoModel, shotDuration, loading, error,
    editContent, selectedTaskId, merging, ffStatus, notice, finalCut,
    preflight, costPerSecond, includeUnreviewed, previewVersions,
    setPrompt, setTextModel, setImageModel, setVideoModel, setShotDuration, setLoading, setError, setEditContent,
    setTaskList, setSelectedTaskId, setIncludeUnreviewed, setCostPerSecond: handleCostPerSecondChange,
    handleStart, handleSelectTask, handleStop, handleResume, handleDeleteTask, handleConfirmField,
    handleRegenerateStep, handleConfirmVideoShot, handleGenerateBatch, handleReviewShot,
    handlePreviewVersion, handleMerge,
    imgOpts, vidOpts,
  }

  // ── Root layout ──────────────────────────────────────────────────────
  return createElement(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        overflow: 'hidden',
      },
    },
    createElement(
      'div',
      { className: 'agnes-body', style: { flex: 1, minHeight: 0 } },
      renderTaskList(viewVars),
      renderCenter(viewVars),
      renderRight(viewVars, renderNewTaskForm(viewVars)),
    ),
    createElement(
      'div',
      { className: 'agnes-statusbar' },
      createElement('div', { className: 'agnes-status-dot' }),
      createElement('span', null, '短剧流水线'),
      createElement('span', null, '·'),
      createElement('span', null, taskList.length + ' 个任务'),
      currentTask && !TERMINAL.has(currentTask.status)
        ? createElement('span', { style: { marginLeft: 'auto', color: '#fdcb6e' } }, '制作中')
        : null,
    ),
  )
}
