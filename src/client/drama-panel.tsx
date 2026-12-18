/**
 * Agnes Creative Studio — Drama Pipeline Panel
 *
 * Complete short-drama creation workbench: story → script → storyboard →
 * assets → video, with per-step editing, confirmation, regeneration, and
 * live polling.  Uses plain React.createElement (no JSX). React is resolved
 * from DSH's client module loader.
 */

import { useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'
import { t, getLocaleTag } from './i18n.ts'

// ─── Imports ──────────────────────────────────────────────────────────────

import { injectStyles } from './styles.ts'
import { renderNewTaskForm, renderTaskList, renderCenter, renderRight, type DramaViewVars } from './drama-views.tsx'
import {
  type DramaTask, type DramaPreflightReport, type ReworkReason, type VideoResult, type VideoVersion,
  type DramaProjectCandidate, type DramaShot, type DramaAsset,
  type SpecItem, type NormalizeResult, type DeliveryResult,
  type CropApiResult, type InterpolateResult, type SuperResProbeResult, type SuperResolveResult,
  createDrama, getDramaStatus, stopDrama, resumeDrama, confirmDrama, regenerateDrama,
  generateAllShotVideos, mergeDrama, pollDramaStatus, saveDramaTask, listDramaTasks, deleteDramaTask,
  reviewShot, requestPreflight, loadCostPerSecond, saveCostPerSecond,
  listDramaProjects, bindDramaProject, extractShotFrame, assetAction, voiceAction, updateShotSettings,
  confirmVideoShot, matchedAssetNames,
  requestSpecCheck, normalizeDramaCut, generateDelivery,
  cropDramaCut, interpolateDramaCut, probeSuperRes, superResolveDramaCut,
  CROP_PROFILES, PUBLISH_PLATFORM_OPTIONS,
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

  // ── P0-3 项目绑定 ──
  const [projects, setProjects] = useTypedState<DramaProjectCandidate[]>([])
  const [bindOpen, setBindOpen] = useTypedState(false)
  const [bindBusy, setBindBusy] = useTypedState(false)
  const [bindMessage, setBindMessage] = useTypedState('')

  // ── P0-2 首尾帧 / 锁 ──
  const [extracting, setExtracting] = useTypedState<number | null>(null)
  const [forceReasons, setForceReasons] = useTypedState<Record<number, string>>({})

  // ── P1-4 资产图 / 种子 ──
  const [assetImages, setAssetImages] = useTypedState<Record<number, string>>({})
  const [assetGenerating, setAssetGenerating] = useTypedState<number | null>(null)
  const [globalSeed, setGlobalSeed] = useTypedState<number | undefined>(undefined)

  // ── P1-5 配音 ──
  const [voicing, setVoicing] = useTypedState<number | null>(null)
  const [voiceBusy, setVoiceBusy] = useTypedState(false)
  const [voiceMap, setVoiceMap] = useTypedState<Record<string, string>>({})
  const [bgmVolume, setBgmVolume] = useTypedState(0.4)

  // ── T2 出厂预检 2.0 / 一键归一化 ──
  const [specReport, setSpecReport] = useTypedState<SpecItem[] | null>(null)
  const [specFile, setSpecFile] = useTypedState<string | null>(null)
  const [specBusy, setSpecBusy] = useTypedState(false)
  const [specNote, setSpecNote] = useTypedState('')
  const [normalizing, setNormalizing] = useTypedState(false)
  /** 归一化按钮的「已武装」态：第一次点只提示，第二次点才真正转码。 */
  const [normalizeArmed, setNormalizeArmed] = useTypedState(false)
  const [normalizeResult, setNormalizeResult] = useTypedState<NormalizeResult | null>(null)

  // ── T3 投稿包（封面 + 发布文案）──
  const [delivery, setDelivery] = useTypedState<DeliveryResult | null>(null)
  const [deliveryBusy, setDeliveryBusy] = useTypedState(false)
  /** 1.3.0：投稿平台多选（默认全选 8 个，与宿主 PUBLISH_PLATFORMS 同 id）。 */
  const [deliveryPlatforms, setDeliveryPlatforms] = useTypedState<string[]>(
    () => PUBLISH_PLATFORM_OPTIONS.map((p) => p.id),
  )

  // ── 1.3.0 成片增强：一版多裁 / 插帧 60fps / 超分可选 ──
  const [cropBusy, setCropBusy] = useTypedState(false)
  const [cropResult, setCropResult] = useTypedState<CropApiResult | null>(null)
  const [interpolating, setInterpolating] = useTypedState(false)
  const [interpolateResult, setInterpolateResult] = useTypedState<InterpolateResult | null>(null)
  const [superresProbe, setSuperresProbe] = useTypedState<SuperResProbeResult | null>(null)
  const [superresBusy, setSuperresBusy] = useTypedState(false)
  const [superresResult, setSuperresResult] = useTypedState<SuperResolveResult | null>(null)
  const [postError, setPostError] = useTypedState('')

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

  // 1.3.0：打开面板时探测一次超分可选组件（不联网、不安装；缺了只禁用按钮并显示原因）
  useEffect(() => {
    void probeSuperRes().then((p) => { setSuperresProbe(p) })
  }, [setSuperresProbe])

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

  /**
   * 重新拉一次当前任务：
   * 1.4.0 的子区域（声线档案 / BGM / 字幕样式 / 批注 / 版权限）改完后都走这里，
   * 让配音区、分镜卡、成片区拿到宿主落盘后的真实字段，而不是各自维护一份副本。
   */
  const handleRefreshTask = useCallback(async () => {
    if (!currentTask) return
    try {
      const fresh = await getDramaStatus(currentTask.drama_id)
      setCurrentTask(fresh)
      saveDramaTask(fresh)
      void listDramaTasks().then(setTaskList)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('刷新任务失败'))
    }
  }, [currentTask])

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
        project_id: (() => {
          try {
            const raw = localStorage.getItem('agnes-current-project')
            return raw !== null && raw !== '' && raw !== 'all' && raw !== 'unassigned' ? raw : undefined
          } catch { return undefined }
        })(),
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
      setError(e instanceof Error ? e.message : t('启动失败'))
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
          .catch(() => setError(t('加载任务失败')))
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
      setError(e instanceof Error ? e.message : t('停止失败'))
    }
  }, [currentTask, stopPollingNow])

  const handleResume = useCallback(async () => {
    if (!currentTask) return
    try {
      await resumeDrama(currentTask.drama_id)
      startPolling(currentTask.drama_id)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('恢复失败'))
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
        setError(e instanceof Error ? e.message : t('确认失败'))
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
        setError(e instanceof Error ? e.message : t('重新生成失败'))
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
        // 用会带错误回来的版本：锁被拦下时必须当场看见红字，而不是等下一次轮询
        const r = await confirmVideoShot(currentTask.drama_id, {
          shot_index: shotIndex,
          cost_per_second: costPerSecond,
        })
        if (!r.ok) {
          setError(r.error || t('生成视频失败'))
          const fresh = await getDramaStatus(currentTask.drama_id).catch(() => null)
          if (fresh) { setCurrentTask(fresh); saveDramaTask(fresh) }
          return
        }
        // 乐观置为生成中，防连点；服务端还有 409 + 并发锁兜底
        patchShotLocal(shotIndex, { status: 'generating', error: undefined })
        startPolling(currentTask.drama_id)
      } catch (e) {
        setError(e instanceof Error ? e.message : t('生成视频失败'))
      }
    },
    [currentTask, costPerSecond, patchShotLocal, startPolling],
  )

  // ── P0-3 项目绑定 ──────────────────────────────────────────────────────
  const handleToggleProjects = useCallback(async () => {
    if (bindOpen) { setBindOpen(false); return }
    setBindOpen(true)
    setBindMessage('')
    setBindBusy(true)
    try {
      const list = await listDramaProjects()
      setProjects(list)
      if (list.length === 0) setBindMessage(t('没找到可绑定的项目目录。'))
    } catch (e) {
      setBindMessage(`❌ ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBindBusy(false)
    }
  }, [bindOpen, setProjects, setBindMessage, setBindBusy])

  const handleBindProject = useCallback(
    async (root: string, dir: string) => {
      if (!currentTask) return
      setBindBusy(true)
      setBindMessage('')
      try {
        const r = await bindDramaProject(currentTask.drama_id, root, dir)
        if (!r.ok) { setBindMessage(`❌ ${r.error || t('绑定失败')}`); return }
        const warn = (r.warnings || []).map((w) => `⚠ ${w}`).join(' ')
        setBindMessage(
          t('已绑定 {0}：{1} 镜', [dir, r.shots]) +
            (r.aspect_ratio ? ` · ${r.aspect_ratio}` : '') +
            (r.locks ? t(' · {0} 条连续性锁', [r.locks]) : '') +
            (warn ? ` ${warn}` : ''),
        )
        setBindOpen(false)
        const fresh = await getDramaStatus(currentTask.drama_id)
        setCurrentTask(fresh)
        saveDramaTask(fresh)
        void listDramaTasks().then(setTaskList)
        startPolling(currentTask.drama_id)
      } catch (e) {
        setBindMessage(`❌ ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        setBindBusy(false)
      }
    },
    [currentTask, startPolling, setBindBusy, setBindMessage, setBindOpen, setTaskList],
  )

  // ── P0-2 首尾帧接力 ────────────────────────────────────────────────────
  const handleExtractFrame = useCallback(
    async (shotIndex: number, at: 'first' | 'last', fromShotIndex?: number) => {
      if (!currentTask) return
      setExtracting(shotIndex)
      setError('')
      setNotice('')
      try {
        const r = await extractShotFrame(currentTask.drama_id, {
          shot_index: shotIndex,
          at,
          from_shot_index: fromShotIndex,
        })
        if (!r.ok) { setError(r.error || t('抽帧失败')); return }
        const fresh = await getDramaStatus(currentTask.drama_id)
        setCurrentTask(fresh)
        saveDramaTask(fresh)
        setNotice(
          t('已取{0}的{1} → 镜头 {2}', [r.from_version ? t('镜头 {0} 所在版本', [r.from_version]) : '', at === 'last' ? t('末帧') : t('首帧'), shotIndex]),
        )
      } catch (e) {
        setError(e instanceof Error ? e.message : t('抽帧失败'))
      } finally {
        setExtracting(null)
      }
    },
    [currentTask, setExtracting, setError, setNotice],
  )

  // ── 锁面：强制生成 ─────────────────────────────────────────────────────
  const handleForceReasonChange = useCallback((shotIndex: number, value: string) => {
    setForceReasons((prev) => ({ ...prev, [shotIndex]: value }))
  }, [setForceReasons])

  const handleForceGenerate = useCallback(
    async (shotIndex: number, reason: string) => {
      if (!currentTask) return
      try {
        setError('')
        setNotice('')
        const r = await confirmVideoShot(currentTask.drama_id, {
          shot_index: shotIndex,
          cost_per_second: costPerSecond,
          force: true,
          force_reason: reason,
        })
        if (!r.ok) { setError(r.error || t('强制生成失败')); return }
        setForceReasons((prev) => { const next = { ...prev }; delete next[shotIndex]; return next })
        patchShotLocal(shotIndex, { status: 'generating', error: undefined })
        setNotice(t('镜头 {0} 已强制生成，原因已记录：{1}', [shotIndex, reason]))
        startPolling(currentTask.drama_id)
      } catch (e) {
        setError(e instanceof Error ? e.message : t('强制生成失败'))
      }
    },
    [currentTask, costPerSecond, patchShotLocal, startPolling, setForceReasons, setNotice],
  )

  // ── P1-4 资产图 ────────────────────────────────────────────────────────
  const loadAssetImage = useCallback(
    async (assetIndex: number) => {
      if (!currentTask) return
      try {
        const r = await assetAction(currentTask.drama_id, { action: 'read', asset_index: assetIndex })
        if (r.ok && r.data_url) setAssetImages((prev) => ({ ...prev, [assetIndex]: r.data_url as string }))
      } catch { /* 单张读失败不影响其余图片 */ }
    },
    [currentTask, setAssetImages],
  )

  const handleGenerateAsset = useCallback(
    async (assetIndex: number) => {
      if (!currentTask) return
      setAssetGenerating(assetIndex)
      setError('')
      try {
        const r = await assetAction(currentTask.drama_id, { action: 'generate', asset_index: assetIndex })
        if (!r.ok) { setError(r.error || t('素材图生成失败')); return }
        const fresh = await getDramaStatus(currentTask.drama_id)
        setCurrentTask(fresh)
        saveDramaTask(fresh)
        await loadAssetImage(assetIndex)
      } catch (e) {
        setError(e instanceof Error ? e.message : t('素材图生成失败'))
      } finally {
        setAssetGenerating(null)
      }
    },
    [currentTask, loadAssetImage, setAssetGenerating, setError],
  )

  const handleApproveAsset = useCallback(
    async (assetIndex: number, approve: boolean) => {
      if (!currentTask) return
      setError('')
      try {
        const r = await assetAction(currentTask.drama_id, {
          action: approve ? 'approve' : 'unapprove',
          asset_index: assetIndex,
        })
        if (!r.ok) { setError(r.error || t('操作失败')); return }
        const fresh = await getDramaStatus(currentTask.drama_id)
        setCurrentTask(fresh)
        saveDramaTask(fresh)
      } catch (e) {
        setError(e instanceof Error ? e.message : t('操作失败'))
      }
    },
    [currentTask, setError],
  )

  // ── P1-4 种子 ──────────────────────────────────────────────────────────
  const handleGlobalSeedChange = useCallback(
    (value: number | undefined) => {
      setGlobalSeed(value)
      if (!currentTask) return
      void voiceAction(currentTask.drama_id, { action: 'settings', global_seed: value })
        .then((r) => { if (!r.ok) setError(r.error || t('种子保存失败')) })
        .catch(() => { /* 保存失败会在下一次状态轮询里被真实值覆盖 */ })
    },
    [currentTask, setGlobalSeed, setError],
  )

  const handleSeedChange = useCallback(
    (shotIndex: number, seed: number | undefined) => {
      if (!currentTask) return
      // 乐观更新：种子是纯本地视图输入，先让输入框跟手，再让宿主确认
      const shots = (currentTask.shots || []).map((s: DramaShot) => (s.shot_index === shotIndex ? { ...s, seed } : s))
      const next: DramaTask = {
        ...currentTask,
        shots,
        storyboard: currentTask.storyboard ? { shots } : currentTask.storyboard,
      }
      setCurrentTask(next)
      saveDramaTask(next)
      void updateShotSettings(currentTask.drama_id, { shot_index: shotIndex, seed: seed ?? null }).then((r) => {
        if (!r.ok) setError(r.error || t('种子保存失败'))
      })
    },
    [currentTask, setCurrentTask, setError],
  )

  // ── P1-5 配音 ──────────────────────────────────────────────────────────
  const handleVoiceShot = useCallback(
    async (shotIndex: number) => {
      if (!currentTask) return
      setVoicing(shotIndex)
      setError('')
      try {
        const r = await voiceAction(currentTask.drama_id, { action: 'synthesize', shot_index: shotIndex })
        if (!r.ok) { setError(r.error || t('配音失败')); return }
        const fresh = await getDramaStatus(currentTask.drama_id)
        setCurrentTask(fresh)
        saveDramaTask(fresh)
        setNotice(t('镜头 {0} 配音完成', [shotIndex]))
      } catch (e) {
        setError(e instanceof Error ? e.message : t('配音失败'))
      } finally {
        setVoicing(null)
      }
    },
    [currentTask, setVoicing, setError, setNotice],
  )

  const handleVoiceAll = useCallback(async () => {
    if (!currentTask) return
    setVoiceBusy(true)
    setError('')
    setNotice('')
    try {
      const r = await voiceAction(currentTask.drama_id, { action: 'synthesize_all' })
      if (!r.ok) { setError(r.error || t('全片配音启动失败')); return }
      setNotice(t('已排队 {0} 镜配音，进度看任务状态条…', [r.queued]))
      startPolling(currentTask.drama_id)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('全片配音启动失败'))
    } finally {
      setVoiceBusy(false)
    }
  }, [currentTask, setVoiceBusy, setError, setNotice, startPolling])

  const handleVoiceMapChange = useCallback(
    (speaker: string, voice: string) => {
      const next = { ...(voiceMap || {}), [speaker]: voice }
      setVoiceMap(next)
      if (!currentTask) return
      void voiceAction(currentTask.drama_id, { action: 'settings', voice_map: next }).then((r) => {
        if (!r.ok) setError(r.error || t('音色映射保存失败'))
      })
    },
    [voiceMap, currentTask, setVoiceMap, setError],
  )

  const handleBgmVolumeChange = useCallback(
    (value: number) => {
      const v = isFinite(value) && value >= 0 ? Math.min(1, value) : 0.4
      setBgmVolume(v)
      if (!currentTask) return
      void voiceAction(currentTask.drama_id, { action: 'settings', bgm_volume: v })
    },
    [currentTask, setBgmVolume],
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
        const label = scope === 'failed' ? t('失败镜头') : scope === 'rework' ? t('需重做镜头') : t('未生成镜头')
        setNotice(
          r.queued > 0
            ? t('已排队 {0} 个{1}，正在依次生成（每镜约 2-4 分钟）…', [r.queued, label])
            : r.message || t('没有需要生成的镜头'),
        )
        startPolling(currentTask.drama_id)
      } catch (e) {
        setError(e instanceof Error ? e.message : t('启动失败'))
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
        setError(e instanceof Error ? e.message : t('审核失败'))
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

  // ── 素材图按需读取 ─────────────────────────────────────────────────────
  // 素材存在 `dramas/<id>/assets/` 子目录，而媒体路由只放行 basename，所以走
  // `read` 转成 data URL。用「状态+文件名」当签名：只在真的变了时才取一次，
  // 否则每 3 秒的轮询都会把所有素材重新 base64 一遍。
  const assetSig = (currentTask?.assets || []).map((a: DramaAsset) => `${a.status}:${a.local_file || ''}`).join('|')
  useEffect(() => {
    if (!currentTask) return
    const list = currentTask.assets || []
    const dramaId = currentTask.drama_id
    let alive = true
    void (async () => {
      for (let i = 0; i < list.length; i++) {
        const a = list[i]
        if (a.status !== 'done' || !a.local_file) continue
        try {
          const r = await assetAction(dramaId, { action: 'read', asset_index: i })
          if (!alive) return
          if (r.ok && r.data_url) {
            const url = r.data_url
            setAssetImages((prev) => (prev[i] ? prev : { ...prev, [i]: url }))
          }
        } catch { /* 单张读失败不影响其余图片 */ }
      }
    })()
    return () => { alive = false }
  }, [currentTask?.drama_id, assetSig])

  // ── 项目设置回读 ──────────────────────────────────────────────────────
  // 只在换任务时同步一次：放进 updated_at 的依赖里会让用户刚填的种子被
  // 下一次轮询带回来的旧值冲掉。
  useEffect(() => {
    if (!currentTask) return
    setGlobalSeed(currentTask.global_seed)
    setVoiceMap(currentTask.voice_map || {})
    setBgmVolume(typeof currentTask.bgm_volume === 'number' ? currentTask.bgm_volume : 0.4)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTask?.drama_id])

  /** 把「已通过」的镜头合成为成片；未通过时由门禁给出可读清单 */  const handleMerge = useCallback(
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
          setError(r.error || t('合成失败'))
          return
        }
        setFinalCut({ url: r.url || '', duration: r.duration || 0, shots: r.shots || 0 })
        // 新成片出炉：沿用上一版成片的裁切 / 插帧 / 超分结果会误导，清掉
        setCropResult(null)
        setInterpolateResult(null)
        setSuperresResult(null)
        setPostError('')
        setNotice(
          t('成片已生成：{0} 个镜头，{1} 秒', [r.shots, Number(r.duration || 0).toFixed(1)]) +
            (r.voiced ? t('，{0} 镜配音', [r.voiced]) : '') +
            (includeUnreviewed ? t('（包含未审镜头）') : '') +
            // 配音没混进去不能藏着：画面交付了，但声音缺了必须当场说
            (r.voice_warning ? ` ⚠ ${r.voice_warning}` : ''),
        )
        startPolling(currentTask.drama_id)
        // 合成完顺手做出厂预检：主角刚出炉时这份报告最有用。**不 await** ——
        // 检测要解码整条片，不能把「合成完成」的提示拖到几十秒之后。
        void requestSpecCheck(currentTask.drama_id).then((spec) => {
          if (spec.ok && spec.specReport) {
            setSpecReport(spec.specReport)
            setSpecFile(spec.file || null)
          }
        })
      } catch (e) {
        setError(e instanceof Error ? e.message : t('合成失败'))
      } finally {
        setMerging(false)
      }
    },
    [currentTask, merging, includeUnreviewed, startPolling],
  )

  // ── T2 出厂预检 2.0 ──────────────────────────────────────────────────────
  /**
   * 检测要解码整条成片（黑场 / 冻结 / 响度都得读一遍），所以**只在点按钮 /
   * 合成完成后**调，绝不挂进轮询 —— 每 3 秒解码一遍成片会把宿主拖死。
   */
  const handleRunSpec = useCallback(async () => {
    if (!currentTask || specBusy) return
    setSpecBusy(true)
    setError('')
    setSpecNote('')
    try {
      const r = await requestSpecCheck(currentTask.drama_id)
      if (!r.ok || !r.specReport) {
        setError(r.error || t('出厂预检失败'))
        return
      }
      setSpecReport(r.specReport)
      setSpecFile(r.file || null)
      const bad = r.specReport.filter((i) => !i.skipped && !i.ok)
      const skipped = r.specReport.filter((i) => i.skipped)
      setSpecNote(
        bad.length === 0
          ? t('出厂预检：全部达标{0}', [skipped.length > 0 ? t('（另有 {0} 项跳过，见表内说明）', [skipped.length]) : ''])
          : t('出厂预检：{0} 项不达标 —— {1}', [bad.length, bad.map((b) => b.name).join(getLocaleTag() === 'en' ? ', ' : '、')]),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : t('出厂预检失败'))
    } finally {
      setSpecBusy(false)
    }
  }, [currentTask, specBusy, setSpecReport, setSpecFile, setSpecNote, setSpecBusy, setError])

  /**
   * 一键归一化：第一次点只「武装」并说明后果，第二次点才调接口 —— 二次转码
   * 会重编码画质，不能一击即发。宿主侧另有 confirm:true 的第二道闸。
   */
  const handleNormalize = useCallback(async () => {
    if (!currentTask || normalizing) return
    if (!normalizeArmed) {
      setNormalizeArmed(true)
      setNotice(t('归一化会把成片重新编码一遍（画质有损）：再点一次「确认归一化」执行，或点「取消」'))
      return
    }
    setNormalizeArmed(false)
    setNormalizing(true)
    setError('')
    setNotice('')
    try {
      const r = await normalizeDramaCut(currentTask.drama_id, { confirm: true })
      if (!r.ok) {
        setError(r.error || t('归一化失败'))
        return
      }
      setNormalizeResult(r)
      // 归一化响应里带着对新文件的实测报告：直接覆盖旧报告，省一次检测
      if (r.specReport && r.specReport.length > 0) {
        setSpecReport(r.specReport)
        setSpecFile(r.file || 'final-normalized.mp4')
      }
      setNotice(
        t('已归一化 → {0}', [r.file || 'final-normalized.mp4']) +
          ((r.warnings || []).length > 0 ? ` ⚠ ${(r.warnings || []).join(getLocaleTag() === 'en' ? '; ' : '；')}` : ''),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : t('归一化失败'))
    } finally {
      setNormalizing(false)
    }
  }, [currentTask, normalizing, normalizeArmed, setNormalizeArmed, setNormalizing, setNormalizeResult, setSpecReport, setSpecFile, setNotice, setError])

  const handleCancelNormalize = useCallback(() => {
    setNormalizeArmed(false)
    setNotice('')
  }, [setNormalizeArmed, setNotice])

  // ── T3 投稿包 ────────────────────────────────────────────────────────────
  const handleGenerateDelivery = useCallback(async () => {
    if (!currentTask || deliveryBusy) return
    if (deliveryPlatforms.length === 0) {
      setError(t('至少选择一个投稿平台'))
      return
    }
    setDeliveryBusy(true)
    setError('')
    setNotice('')
    try {
      const r = await generateDelivery(currentTask.drama_id, { platforms: deliveryPlatforms })
      // 成功与失败都存下来：失败时 warnings 里有可读原因，界面上不能只剩红条
      setDelivery(r)
      if (!r.ok) {
        setError(r.error || t('投稿包生成失败'))
        return
      }
      const platformCopies = Array.isArray(r.platforms) ? r.platforms : []
      const platformNames = platformCopies
        .map((p) => {
          const found = PUBLISH_PLATFORM_OPTIONS.find((opt) => opt.id === p.platform)
          return found ? t(found.name) : p.platform
        })
      setNotice(
        t('投稿包已生成：封面 {0} 张{1}', [(r.covers || []).length, r.copy ? t(' + 发布文案') : '']) +
          (platformNames.length > 0
            ? t(' + 分平台文案 {0} 个（{1}）', [platformNames.length, platformNames.join(getLocaleTag() === 'en' ? ', ' : '、')])
            : '') +
          t(' → dramas/{0}/delivery/', [currentTask.drama_id]),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : t('投稿包生成失败'))
    } finally {
      setDeliveryBusy(false)
    }
  }, [currentTask, deliveryBusy, deliveryPlatforms, setDelivery, setDeliveryBusy, setNotice, setError])

  /** 1.3.0：投稿平台勾选（至少留一个才能生成 —— 空数组会被宿主当成「全部」，与界面不一致）。 */
  const handleToggleDeliveryPlatform = useCallback((id: string) => {
    setDeliveryPlatforms((prev: string[]) => (
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    ))
  }, [setDeliveryPlatforms])

  // ── 1.3.0 成片增强 ────────────────────────────────────────────────────────
  /** 一版多裁：以成片 URL 作为 ref，默认请求全部 8 个平台规格。 */
  const handleCrop = useCallback(async () => {
    if (cropBusy) return
    const url = finalCut?.url || ''
    if (url === '') {
      setPostError(t('请先合成成片，再做一版多裁'))
      return
    }
    setCropBusy(true)
    setPostError('')
    setCropResult(null)
    try {
      const r = await cropDramaCut(url, { profiles: CROP_PROFILES.map((p) => p.id) })
      setCropResult(r)
      if (!r.ok) {
        setPostError(r.error || t('一版多裁失败'))
        return
      }
      const outputs = r.outputs || r.report?.outputs || []
      setNotice(t('一版多裁完成：{0} 个平台输出成功 → 成片同目录 crops/', [outputs.filter((o) => o.ok).length]))
    } catch (e) {
      setPostError(e instanceof Error ? e.message : t('一版多裁失败'))
    } finally {
      setCropBusy(false)
    }
  }, [finalCut, cropBusy, setCropBusy, setPostError, setCropResult, setNotice])

  /** 插帧 60fps：以成片 URL 作为 ref，宿主输出同目录 final-60fps.mp4。 */
  const handleInterpolate = useCallback(async () => {
    if (interpolating) return
    const url = finalCut?.url || ''
    if (url === '') {
      setPostError(t('请先合成成片，再插帧 60fps'))
      return
    }
    setInterpolating(true)
    setPostError('')
    setInterpolateResult(null)
    try {
      const r = await interpolateDramaCut(url, 60)
      setInterpolateResult(r)
      if (!r.ok) {
        setPostError(r.error || t('插帧失败'))
        return
      }
      setNotice(
        t('插帧完成 → {0}', [r.file || 'final-60fps.mp4']) +
          (typeof r.outputFps === 'number' ? t('（输出帧率 {0} fps）', [r.outputFps]) : ''),
      )
    } catch (e) {
      setPostError(e instanceof Error ? e.message : t('插帧失败'))
    } finally {
      setInterpolating(false)
    }
  }, [finalCut, interpolating, setInterpolating, setPostError, setInterpolateResult, setNotice])

  /**
   * 超分（可选组件，仅支持图片）：先看探测结果与成片类型。
   * 短剧成片是视频 —— 不伪造视频超分，直接给出可读提示而不是发一次必然失败的请求。
   */
  const handleSuperresolve = useCallback(async () => {
    if (superresBusy) return
    const url = finalCut?.url || ''
    if (url === '') {
      setPostError(t('请先合成成片'))
      return
    }
    if (superresProbe === null || superresProbe.available !== true) {
      setPostError(superresProbe?.reason || superresProbe?.error || t('未检测到 realesrgan-ncnn-vulkan 可选组件（本机无 GPU）'))
      return
    }
    const cleanUrl = url.split('?')[0].split('#')[0]
    const ext = (cleanUrl.split('.').pop() || '').toLowerCase()
    if (!['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) {
      setPostError(t('超分可选组件只支持单张图片：当前成片是视频，不提供视频超分（不伪造结果）'))
      return
    }
    setSuperresBusy(true)
    setPostError('')
    setSuperresResult(null)
    try {
      const r = await superResolveDramaCut(url, 2)
      setSuperresResult(r)
      if (!r.ok) {
        setPostError(r.error || t('超分失败'))
        return
      }
      setNotice(t('超分完成 → {0}', [r.file || t('超分图片')]))
    } catch (e) {
      setPostError(e instanceof Error ? e.message : t('超分失败'))
    } finally {
      setSuperresBusy(false)
    }
  }, [finalCut, superresBusy, superresProbe, setSuperresBusy, setPostError, setSuperresResult, setNotice])

  // 换任务时清空 T2/T3 状态：把上一个任务的规格报告 / 投稿包挂在当前任务
  // 下面，比「没有报告」更误导。
  useEffect(() => {
    setSpecReport(null)
    setSpecFile(null)
    setSpecNote('')
    setNormalizeArmed(false)
    setNormalizeResult(null)
    setDelivery(null)
    setCropResult(null)
    setInterpolateResult(null)
    setSuperresResult(null)
    setPostError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTask?.drama_id])

  // ── New task panel ────────────────────────────────────────────────────
  // ── 新增视图变量（P0/P1）──────────────────────────────────────────────
  const shotsForTask = currentTask?.shots || currentTask?.storyboard?.shots || []
  const shotRefs: Record<number, string[]> = {}
  if (currentTask) {
    for (const s of shotsForTask) {
      const names = matchedAssetNames(currentTask, s)
      if (names.length > 0) shotRefs[s.shot_index] = names
    }
  }

  // ── 视图变量汇总（传给 drama-views.tsx 的四个视图）────────────────────────
  const viewVars: DramaViewVars = {
    currentTask, taskList, prompt, textModel, imageModel, videoModel, shotDuration, loading, error,
    editContent, selectedTaskId, merging, ffStatus, notice, finalCut,
    preflight, costPerSecond, includeUnreviewed, previewVersions,
    projects, bindOpen, bindBusy, bindMessage,
    extracting, forceReasons, assetImages, assetGenerating, shotRefs,
    globalSeed, voicing, voiceBusy, voiceMap, bgmVolume,
    setPrompt, setTextModel, setImageModel, setVideoModel, setShotDuration, setLoading, setError, setEditContent,
    setTaskList, setSelectedTaskId, setIncludeUnreviewed, setCostPerSecond: handleCostPerSecondChange,
    handleStart, handleSelectTask, handleStop, handleResume, handleDeleteTask, handleConfirmField,
    handleRegenerateStep, handleConfirmVideoShot, handleGenerateBatch, handleReviewShot,
    handlePreviewVersion, handleMerge,
    onToggleProjects: handleToggleProjects,
    onBindProject: handleBindProject,
    onExtractFrame: handleExtractFrame,
    onForceReasonChange: handleForceReasonChange,
    onForceGenerate: handleForceGenerate,
    onGenerateAsset: handleGenerateAsset,
    onApproveAsset: handleApproveAsset,
    onGlobalSeedChange: handleGlobalSeedChange,
    onSeedChange: handleSeedChange,
    onVoiceShot: handleVoiceShot,
    onVoiceAll: handleVoiceAll,
    onVoiceMapChange: handleVoiceMapChange,
    onBgmVolumeChange: handleBgmVolumeChange,
    // T2 出厂预检 2.0 / 一键归一化，T3 投稿包
    specReport, specFile, specBusy, specNote,
    normalizing, normalizeArmed, normalizeResult,
    onRunSpec: handleRunSpec,
    onNormalize: handleNormalize,
    onCancelNormalize: handleCancelNormalize,
    delivery, deliveryBusy, onGenerateDelivery: handleGenerateDelivery,
    deliveryPlatforms, onToggleDeliveryPlatform: handleToggleDeliveryPlatform,
    // 1.3.0 成片增强
    cropBusy, cropResult, onCrop: handleCrop,
    interpolating, interpolateResult, onInterpolate: handleInterpolate,
    superresProbe, superresBusy, superresResult, onSuperresolve: handleSuperresolve,
    postError,
    imgOpts, vidOpts,
    onRefreshTask: handleRefreshTask,
    onNotice: setNotice,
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
      createElement('span', null, t('短剧流水线')),
      createElement('span', null, '·'),
      createElement('span', null, t('{0} 个任务', [taskList.length])),
      currentTask && !TERMINAL.has(currentTask.status)
        ? createElement('span', { style: { marginLeft: 'auto', color: '#fdcb6e' } }, t('制作中'))
        : null,
    ),
  )
}
