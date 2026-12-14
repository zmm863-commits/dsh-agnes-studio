/**
 * Agnes Creative Studio — Main Panel Component
 *
 * Multi-vendor AI creative studio panel supporting image, video, storyboard,
 * and settings tabs. Uses plain React.createElement (no JSX). React is
 * resolved from DSH's client module loader.
 */

import { React, shellRequire, useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'

import { injectStyles } from './styles.ts'
import { generateImage, generateVideo, pollVideoStatus, fetchKeyStatus, fetchModels, generateProjectId, saveProject, listProjects, deleteProject, getCustomModels, addCustomModel, removeCustomModel, IMAGE_MODEL_OPTIONS, VIDEO_MODEL_OPTIONS, TEXT_MODEL_OPTIONS, type KeyStatus, type StudioProject, type CustomModel, type GenHistoryItem, listHistory, pushHistory, toggleHistoryStar, removeHistoryItem, medianDuration, listPromptHistory, pushPromptHistory, togglePromptStar, readSeedMode, writeSeedMode, readLastSeed, writeLastSeed, randomSeed, PLUGIN_VERSION, type PromptHistoryItem, type SeedMode } from './studio.ts'
import { parseScript, isSupportedScript } from './import.ts'
import { PromptExpertPanel } from './prompt-expert-panel.tsx'
import { AnchorPanel } from './anchor-panel.tsx'
import { CanvasPanel } from './canvas-panel.tsx'
import { CoverPanel } from './cover-panel.tsx'
import { SettingsTab, AddModelModal } from './settings-tab.tsx'
import { ModelConfigPanel } from './model-config-panel.tsx'
import { PanelTitlebar, KeyGuide, NavRail } from './panel-chrome.tsx'
import { ImageVideoWorkspace } from './image-video-workspace.tsx'
import {
  PANEL_SIZE_KEY, PANEL_SIZE_ORDER, PARAMS_OPEN_KEY, resolvePanelSize, resolveParamsOpen, type PanelSize,
} from './constants.ts'
import { OhStoryPanel } from './ohstory-panel.tsx'
import { BgVideoPanel } from './bgvideo-panel.tsx'
import { MvPanel } from './mv-panel.tsx'
import { NovelSplitPanel } from './novel-split-panel.tsx'
import { ToolboxPanel } from './toolbox-panel.tsx'
import { VideoparsePanel } from './videoparse-panel.tsx'
import { WechatPanel } from './wechat-panel.tsx'
import { VptPanel } from './vpt-panel.tsx'

/**
 * Mount a component into a container with React 18's createRoot.
 * @returns a disposer unmounting the tree.
 */
export function mountReact(
  container: HTMLElement,
  Component: (props: PanelProps) => unknown,
  props: PanelProps,
): () => void {
  if (React === null) {
    throw new Error('[dsh-agnes-studio] React runtime is not available from the shell')
  }
  const ReactDOM = shellRequire('react-dom/client')
  if (ReactDOM?.createRoot === undefined) {
    throw new Error('[dsh-agnes-studio] react-dom/client is not available from the shell')
  }
  const root = ReactDOM.createRoot(container)
  root.render(createElement(Component, props))
  return () => { root.unmount() }
}

/** Panel props. */
interface PanelProps {
  onClose: () => void
  /** 向当前会话发一条提示词（由槽位 inject 注入；拿不到时为 undefined）。 */
  sendTask?: (text: string) => void
}

/** Tab type. */



type TabType =
  | 'image' | 'video' | 'storyboard'
  | 'anchor' | 'canvas' | 'cover'
  | 'expert' | 'models' | 'settings'
  | 'ohstory' | 'bgvideo' | 'mv' | 'novel-split' | 'toolbox' | 'videoparse' | 'wechat'
  | 'vpt'



/** True when an error message means "no/invalid API key" rather than a build error. */
function looksLikeKeyProblem(message: string): boolean {
  // 只认宿主现在真正会给出的措辞：`未配置` / 401。以前靠 `agnes-api-key`
  // 这个连字符 ref 名判断，宿主改成 `AGNES_API_KEY` 后那条永远匹配不上（issue #3）。
  return message.includes('未配置')
    || /\b401\b/.test(message)
    || /invalid api key|api key is invalid|unauthorized|no api key/i.test(message)
}

/** Main panel component. */
export function StudioPanel({ onClose, sendTask }: PanelProps) {
  injectStyles()

  // ── Core state ─────────────────────────────────────────────────────────
  const [tab, setTab] = useState<TabType>('image')
  // Light/dark are BOTH supported; this only picks the starting one.
  // 只有深色一套皮肤：不再读取、也不允许切换主题。
  const theme = 'dark' as const
  const [panelSize, setPanelSize] = useState<PanelSize>(() => resolvePanelSize())
  const [paramsOpen, setParamsOpen] = useState<boolean>(() => resolveParamsOpen())
  const [prompt, setPrompt] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingText, setLoadingText] = useState('')
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<{ type: 'image' | 'video'; url: string } | null>(null)
  const [error, setError] = useState('')
  /** 生成历史（localStorage 持久化）。 */
  const [history, setHistory] = useState<GenHistoryItem[]>(() => listHistory())
  /** 中性提示（如「已停止等待」）—— 不是错误，别用 setError 显示。 */
  const [notice, setNotice] = useState('')

  // ── 种子 / 批量 / 提示词历史（v1.1.7）──────────────────────────────────
  const [seedMode, setSeedMode] = useState<SeedMode>(() => readSeedMode())
  const [seed, setSeed] = useState<number | null>(() => readLastSeed())
  const [lastSeed, setLastSeed] = useState<number | null>(() => readLastSeed())
  const [batch, setBatch] = useState(1)
  /** 本批已出的图；批量时预览区显示「大图定稿 + 小样条」。 */
  const [batchResults, setBatchResults] = useState<Array<{ url: string; seed: number | null }>>([])
  const [selectedBatchIndex, setSelectedBatchIndex] = useState(0)
  const [promptHistory, setPromptHistory] = useState<PromptHistoryItem[]>(() => listPromptHistory())
  /** 本次已用毫秒（生成中由定时器刷新）。 */
  const [elapsedMs, setElapsedMs] = useState(0)
  /** 同类任务中位耗时（样本不足时 null）。 */
  const [medianMs, setMedianMs] = useState<number | null>(null)
  /** 上一张成品的耗时。 */
  const [lastDurationMs, setLastDurationMs] = useState<number | null>(null)
  /** 对比模式的两张图。 */
  const [compare, setCompare] = useState<[string, string] | null>(null)

  // ── Reference images ───────────────────────────────────────────────────
  const [refImages, setRefImages] = useState<string[]>([])

  // ── Model selection ────────────────────────────────────────────────────
  const [selectedImageModel, setSelectedImageModel] = useState('agnes-image-2.5-flash')
  const [selectedVideoModel, setSelectedVideoModel] = useState('agnes-video-2.5-flash')
  const [availableImageSizes, setAvailableImageSizes] = useState<string[]>(['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'])
  const [imageSize, setImageSize] = useState('1024x1024')
  const [imageRatio, setImageRatio] = useState('16:9')
  const [videoDuration, setVideoDuration] = useState('5')

  // ── Model lists (from Host + custom) ───────────────────────────────────
  const [imageModels, setImageModels] = useState<Record<string, string>>(IMAGE_MODEL_OPTIONS)
  const [videoModels, setVideoModels] = useState<Record<string, string>>(VIDEO_MODEL_OPTIONS)

  // ── Vendor key status ──────────────────────────────────────────────────
  const [vendorStatus, setVendorStatus] = useState<Record<string, { configured: boolean; source: string | null }>>({})

  // ── Custom models ──────────────────────────────────────────────────────
  const [customModels, setCustomModels] = useState<CustomModel[]>([])
  const [showAddModelModal, setShowAddModelModal] = useState(false)
  const [newModel, setNewModel] = useState<{ id: string; name: string; type: 'text' | 'image' | 'video'; base_url: string; api_key: string }>({
    id: '', name: '', type: 'image', base_url: '', api_key: '',
  })

  // ── Video mode ─────────────────────────────────────────────────────────
  const [videoMode, setVideoMode] = useState<'text' | 'keyframe' | 'reference'>('text')
  const [firstFrame, setFirstFrame] = useState<string>('')
  const [lastFrame, setLastFrame] = useState<string>('')
  const [videoResolution, setVideoResolution] = useState('720P')
  const [videoAspectRatio, setVideoAspectRatio] = useState('16:9')

  // ── Storyboard ─────────────────────────────────────────────────────────
  const [project, setProject] = useState<StudioProject | null>(null)
  const [selectedScene, setSelectedScene] = useState<number>(0)
  const [projects, setProjects] = useState<StudioProject[]>([])

  // ── Drag state ─────────────────────────────────────────────────────────
  const [dragging, setDragging] = useState(false)
  const dragOrigin = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  /**
   * 视频生成的轮询取消标记。置 true 后，下一次 tick 跳出轮询循环。
   * 注意：只停「等待」，不撤销已经在平台侧跑起来的任务 —— 文案里要讲清楚。
   */
  const cancelRef = useRef(false)
  const panelRef = useRef<HTMLDivElement>(null)

  // ── API key onboarding ─────────────────────────────────────────────────
  const [keyStatus, setKeyStatus] = useState<KeyStatus>('unknown')
  const [guideOpen, setGuideOpen] = useState(false)
  const [checkingKey, setCheckingKey] = useState(false)

  // ── Initialization ─────────────────────────────────────────────────────
  useEffect(() => {
    setProjects(listProjects())
    setCustomModels(getCustomModels())

    // Fetch available models from Host
    fetchModels().then(models => {
      const custom = getCustomModels()
      const imgModels = { ...models.image }
      const vidModels = { ...models.video }
      custom.forEach(m => {
        if (m.type === 'image') imgModels[m.id] = `${m.name} (自定义)`
        if (m.type === 'video') vidModels[m.id] = `${m.name} (自定义)`
      })
      setImageModels(imgModels)
      setVideoModels(vidModels)
    }).catch(() => {})

    // Fetch vendor key status
    fetchKeyStatus().then(status => {
      if (status.vendors) setVendorStatus(status.vendors)
    }).catch(() => {})
  }, [])

  const checkKey = useCallback(async (openWhenMissing: boolean) => {
    setCheckingKey(true)
    const status = await fetchKeyStatus()
    setKeyStatus(status.configured ? 'ready' : 'missing')
    if (!status.configured && openWhenMissing) setGuideOpen(true)
    if (status.vendors) setVendorStatus(status.vendors)
    setCheckingKey(false)
  }, [])

  useEffect(() => { void checkKey(true) }, [checkKey])

  // ── Drag handlers ──────────────────────────────────────────────────────
  const onDragStart = useCallback((e: MouseEvent) => {
    const panel = panelRef.current
    if (panel === null) return
    const target = e.target as HTMLElement | null
    if (target !== null && typeof target.closest === 'function'
      && target.closest('button, input, select, textarea, a, [data-no-drag]') !== null) return
    const rect = panel.getBoundingClientRect()
    panel.style.left = rect.left + 'px'
    panel.style.top = rect.top + 'px'
    panel.style.transform = 'none'
    dragOrigin.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top }
    setDragging(true)
  }, [])

  useEffect(() => {
    if (!dragging) return
    const onMove = (e: MouseEvent) => {
      const panel = panelRef.current
      const origin = dragOrigin.current
      if (panel === null || origin === null) return
      const width = panel.offsetWidth
      const lower = 200 - width
      const upper = Math.max(window.innerWidth - width, lower)
      const nextLeft = Math.min(Math.max(origin.left + e.clientX - origin.x, lower), upper)
      const nextTop = Math.min(Math.max(origin.top + e.clientY - origin.y, 0), Math.max(0, window.innerHeight - 60))
      panel.style.left = nextLeft + 'px'
      panel.style.top = nextTop + 'px'
    }
    const onUp = () => {
      dragOrigin.current = null
      setDragging(false)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [dragging])

  // ── Image generation ───────────────────────────────────────────────────
  /**
   * 按当前种子模式算出这一次要下发的种子。
   *
   * random 模式下批量出图每张都要换（四张一样的图没有抽卡意义）；fixed 固定；
   * increment 在基准值上 +index。返回 undefined 表示**不传** seed —— 让厂商用
   * 它自己的默认随机，比我们编一个更贴合它的真实行为。
   * @param index - 本批第几张（从 0 开始）。
   * @returns 种子或 undefined。
   */
  const seedFor = useCallback((index: number): number | undefined => {
    if (seedMode === 'random') return randomSeed(tab === 'video' ? selectedVideoModel : selectedImageModel)
    const base = seed ?? lastSeed
    if (base === null) return undefined
    return seedMode === 'increment' ? base + index : base
  }, [seedMode, seed, lastSeed, tab, selectedImageModel, selectedVideoModel])

  /**
   * 生成图片（支持一次 N 张）。
   *
   * 批量是**串行**的：宿主对 /images/generations 只有 3 次退避重试，一次打 4 个
   * 并发很容易一起撞在厂商限流上 —— 四张全失败比慢 20 秒难受得多。
   */
  const handleGenerateImage = useCallback(async () => {
    if (!prompt.trim() || loading) return
    const total = Math.max(1, batch)
    setLoading(true)
    setLoadingText(total > 1 ? `生成图片中（1/${total}）...` : '生成图片中...')
    // 单张没有真实进度：保持 0，界面显示不确定进度条 + 秒表（不再用定时器假装）
    setProgress(0)
    setError('')
    setNotice('')
    setResult(null)
    setBatchResults([])
    setSelectedBatchIndex(0)
    setMedianMs(medianDuration('image', selectedImageModel))
    const startedAt = Date.now()

    try {
      const produced: Array<{ url: string; seed: number | null }> = []
      let lastUrl = ''
      for (let i = 0; i < total; i++) {
        if (total > 1) setLoadingText(`生成图片中（${i + 1}/${total}）...`)
        const usedSeed = seedFor(i)
        const resp = await generateImage({
          prompt: prompt.trim(),
          model: selectedImageModel,
          size: imageSize,
          ratio: imageRatio,
          images: refImages.length > 0 ? refImages : undefined,
          seed: usedSeed,
        })
        // 单张耗时按张数摊平：比「整批耗时」更接近单张的真实成本
        const durationMs = Math.round((Date.now() - startedAt) / (i + 1))
        produced.push({ url: resp.url, seed: usedSeed ?? null })
        lastUrl = resp.url
        setBatchResults([...produced])
        setSelectedBatchIndex(i)
        setResult({ type: 'image', url: resp.url })
        setLastDurationMs(durationMs)
        if (usedSeed !== undefined) {
          setLastSeed(usedSeed)
          writeLastSeed(usedSeed)
        }
        setHistory(pushHistory({
          type: 'image',
          url: resp.url,
          prompt: prompt.trim(),
          model: selectedImageModel,
          size: imageSize,
          ratio: imageRatio,
          seed: usedSeed,
          durationMs,
        }))
        // 批量时进度表示「第几张」；单张保持 0，交给不确定进度条
        if (total > 1) setProgress(Math.round(((i + 1) / total) * 100))
      }
      setProgress(100)
      setPromptHistory(pushPromptHistory(prompt.trim(), {
        model: selectedImageModel,
        size: imageSize,
        ratio: imageRatio,
      }))

      if (project && lastUrl) {
        const scenes = [...project.scenes]
        if (scenes[selectedScene]) {
          scenes[selectedScene] = { ...scenes[selectedScene], imageUrl: lastUrl, status: 'done' }
          const updated = { ...project, scenes, updatedAt: Date.now() }
          setProject(updated)
          saveProject(updated)
          setProjects(listProjects())
          // 回写是静默的，用户不知道结果已经进了项目 —— 说一声
          setNotice(`已写入「场景 ${selectedScene + 1}」${total > 1 ? '（取最后一张）' : ''}`)
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : '图片生成失败'
      setError(message)
      if (looksLikeKeyProblem(message)) {
        setKeyStatus('missing')
        setGuideOpen(true)
      }
    } finally {
      setLoading(false)
      setLoadingText('')
    }
  }, [prompt, selectedImageModel, imageSize, imageRatio, refImages, loading, project, selectedScene, batch, seedFor])

  // ── Video generation ───────────────────────────────────────────────────
  const handleGenerateVideo = useCallback(async () => {
    if (!prompt.trim() || loading) return
    setLoading(true)
    setLoadingText('提交视频任务...')
    setProgress(0)
    setError('')
    setNotice('')
    setResult(null)
    setBatchResults([])
    setMedianMs(medianDuration('video', selectedVideoModel))
    const startedAt = Date.now()
    const usedSeed = seedFor(0)
    if (usedSeed !== undefined) {
      setLastSeed(usedSeed)
      writeLastSeed(usedSeed)
    }

    try {
      const resp = await generateVideo({
        prompt: prompt.trim(),
        model: selectedVideoModel,
        mode: videoMode,
        seconds: videoDuration,
        size: videoResolution,
        aspectRatio: videoAspectRatio,
        firstFrame: videoMode === 'keyframe' ? firstFrame : undefined,
        lastFrame: videoMode === 'keyframe' ? lastFrame : undefined,
        images: videoMode === 'reference' ? refImages : undefined,
        seed: usedSeed,
      })

      setLoadingText('视频生成中...')

      let attempts = 0
      const maxAttempts = 180
      cancelRef.current = false
      while (attempts < maxAttempts) {
        await new Promise(r => setTimeout(r, 3000))
        if (cancelRef.current) {
          // 只是不再等它；平台侧的任务可能还在跑，所以措辞要准确
          setNotice('已停止等待。任务可能仍在平台侧生成，稍后可从平台查看。')
          break
        }
        attempts++

        const status = await pollVideoStatus(resp.videoId)
        setProgress(Math.min(status.progress || 0, 99))

        if (status.status === 'completed' && status.url) {
          const durationMs = Date.now() - startedAt
          setProgress(100)
          setResult({ type: 'video', url: status.url })
          setLastDurationMs(durationMs)
          setHistory(pushHistory({
            type: 'video',
            url: status.url,
            prompt: prompt.trim(),
            model: selectedVideoModel,
            size: videoResolution,
            ratio: videoAspectRatio,
            mode: videoMode,
            seconds: videoDuration,
            seed: usedSeed,
            durationMs,
          }))
          setPromptHistory(pushPromptHistory(prompt.trim(), { model: selectedVideoModel, size: videoResolution, ratio: videoAspectRatio }))

          if (project) {
            const scenes = [...project.scenes]
            if (scenes[selectedScene]) {
              scenes[selectedScene] = { ...scenes[selectedScene], videoUrl: status.url, status: 'done' }
              // 同上：回写要有个回执
              setNotice(`已写入「场景 ${selectedScene + 1}」`)
              const updated = { ...project, scenes, updatedAt: Date.now() }
              setProject(updated)
              saveProject(updated)
              setProjects(listProjects())
            }
          }
          break
        }

        if (status.status === 'failed') {
          throw new Error(status.error || '视频生成失败')
        }

        setLoadingText(`视频生成中... ${status.progress || 0}%`)
      }

      if (attempts >= maxAttempts) {
        throw new Error('视频生成超时')
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : '视频生成失败'
      setError(message)
      if (looksLikeKeyProblem(message)) {
        setKeyStatus('missing')
        setGuideOpen(true)
      }
    } finally {
      setLoading(false)
      setLoadingText('')
    }
  }, [prompt, selectedVideoModel, videoMode, videoDuration, videoResolution, videoAspectRatio, firstFrame, lastFrame, refImages, loading, project, selectedScene, seedFor])

  // ── 生成中的秒表 ───────────────────────────────────────────────────────
  /**
   * 生成期间每 200ms 刷新「已用时间」。
   *
   * 图片接口没有进度回调，之前用一个每 500ms +8% 的定时器假装进度 —— 5 秒冲到
   * 90% 然后卡住，看起来像死了。真实数据没有就不编：给秒表，让用户自己判断
   * 「这张图比平常慢」还是「真卡住了」。
   */
  useEffect(() => {
    if (!loading) return
    const startedAt = Date.now()
    setElapsedMs(0)
    const timer = setInterval(() => setElapsedMs(Date.now() - startedAt), 200)
    return () => clearInterval(timer)
  }, [loading])

  // ── 历史动作 ───────────────────────────────────────────────────────────
  /**
   * 回填一条历史。
   * @param item - 历史项。
   * @param mode - all 全部参数 / prompt 只回填提示词 / seed 只锁种子。
   */
  const handleApplyHistory = useCallback((item: GenHistoryItem, mode: 'all' | 'prompt' | 'seed') => {
    if (mode !== 'seed') {
      setPrompt(item.prompt)
      setTab(item.type === 'image' ? 'image' : 'video')
    }
    if (mode === 'all') {
      if (item.type === 'image') {
        if (item.model && imageModels[item.model] !== undefined) setSelectedImageModel(item.model)
        if (item.size) setImageSize(item.size)
        if (item.ratio) setImageRatio(item.ratio)
      } else {
        if (item.model && videoModels[item.model] !== undefined) setSelectedVideoModel(item.model)
        if (item.size) setVideoResolution(item.size)
        if (item.ratio) setVideoAspectRatio(item.ratio)
        if (item.seconds) setVideoDuration(item.seconds)
        if (item.mode === 'text' || item.mode === 'keyframe' || item.mode === 'reference') setVideoMode(item.mode)
      }
    }
    if ((mode === 'all' || mode === 'seed') && typeof item.seed === 'number') {
      // 回填种子必须同时切到 fixed：留在 random 会让「回填」在下次生成时失效
      setSeedMode('fixed')
      writeSeedMode('fixed')
      setSeed(item.seed)
      setLastSeed(item.seed)
    }
    setNotice(
      mode === 'seed'
        ? `已锁定种子 ${item.seed}`
        : mode === 'prompt' ? '已回填提示词' : '已回填这条的参数',
    )
  }, [imageModels, videoModels])

  const handleStarHistory = useCallback((id: string) => {
    setHistory(toggleHistoryStar(id))
  }, [])

  const handleDeleteHistory = useCallback((id: string) => {
    setHistory(removeHistoryItem(id))
    setNotice('已删除该条历史')
  }, [])

  const handleUsePrompt = useCallback((text: string) => setPrompt(text), [])

  const handleStarPrompt = useCallback((text: string) => {
    setPromptHistory(togglePromptStar(text))
  }, [])

  // ── 复制诊断 ───────────────────────────────────────────────────────────
  /**
   * 生成一份可整段粘贴的故障信息。
   *
   * 只说「失败了」没法排查。社区做法（dsh-market 的日志导出）都是给脱敏证据：
   * 这里每项都是用户本来就能看到的值，不含 Key、不含提示词正文之外的隐私。
   */
  const handleCopyDiag = useCallback(() => {
    const lines = [
      `插件：dsh-agnes-studio v${PLUGIN_VERSION}`,
      `页签：${tab}`,
      `模型：${tab === 'video' ? selectedVideoModel : selectedImageModel}`,
      `参数：${tab === 'video'
        ? `${videoResolution} ${videoAspectRatio} ${videoDuration}s ${videoMode}`
        : `${imageSize} ${imageRatio}${batch > 1 ? ` ×${batch}` : ''}`}`,
      `种子：${seedMode === 'random' ? '随机' : `${String(seed)}（${seedMode}）`}`,
      `已用：${(elapsedMs / 1000).toFixed(1)}s`,
      `时间：${new Date().toISOString()}`,
      `错误：${error}`,
      `UA：${navigator.userAgent}`,
    ]
    void navigator.clipboard?.writeText(lines.join('\n'))
    setNotice('诊断信息已复制（不含 Key）')
  }, [tab, selectedImageModel, selectedVideoModel, imageSize, imageRatio, videoResolution, videoAspectRatio, videoDuration, videoMode, seed, seedMode, batch, elapsedMs, error])

  // ── 键盘与粘贴 ─────────────────────────────────────────────────────────
  /**
   * 快捷键：Ctrl/Cmd+Enter 直接开跑。
   *
   * 挂在 capture 阶段：面板里任何输入框都在冒泡之前被我们接住，用户在提示词框里
   * 按 Ctrl+Enter 不需要先点一下别处。Esc 在生成中用来「停止等待」——
   * 必须 stopPropagation，否则会被外壳的 Esc=关面板先吃掉。
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (tab !== 'image' && tab !== 'video') return
        if (loading || !prompt.trim()) return
        e.preventDefault()
        e.stopPropagation()
        if (tab === 'image') void handleGenerateImage()
        else void handleGenerateVideo()
        return
      }
      if (e.key === 'Escape' && loading) {
        e.preventDefault()
        e.stopPropagation()
        cancelRef.current = true
        setNotice('已停止等待。任务可能仍在平台侧生成。')
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [tab, loading, prompt, handleGenerateImage, handleGenerateVideo])

  /**
   * 粘贴上传：截图直接进参考图。
   *
   * 图像工作流里「图从外面进来」是高频动作（ComfyUI 把拖图/粘贴当主要输入方式），
   * 而我们的面板是浮层，用户刚在别的窗口截完图，最顺手的动作就是 Ctrl+V。
   */
  useEffect(() => {
    if (tab !== 'image' && tab !== 'video') return
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return
      const files: File[] = []
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) files.push(file)
        }
      }
      if (files.length === 0) return
      e.preventDefault()
      void (async () => {
        const urls: string[] = []
        for (const file of files) {
          const url = await new Promise<string | null>((resolve) => {
            const reader = new FileReader()
            reader.onload = (ev) => resolve((ev.target?.result as string) ?? null)
            reader.onerror = () => resolve(null)
            reader.readAsDataURL(file)
          })
          if (url) urls.push(url)
        }
        if (urls.length > 0) {
          setRefImages(prev => [...prev, ...urls])
          setNotice(`已粘贴 ${urls.length} 张图作为参考图`)
        }
      })()
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [tab])

  // ── Script import ──────────────────────────────────────────────────────
  const handleImport = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.txt,.md,.markdown,.json'
    input.onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (!file) return

      if (!isSupportedScript(file.name)) {
        setError('不支持的文件格式。支持 .txt, .md, .json')
        return
      }

      const reader = new FileReader()
      reader.onload = (ev) => {
        const content = ev.target?.result as string
        if (!content) return

        try {
          const scenes = parseScript(file.name, content)
          if (scenes.length === 0) {
            setError('未能从文件中解析出任何场景')
            return
          }

          const newProject: StudioProject = {
            id: generateProjectId(),
            name: file.name.replace(/\.[^.]+$/, ''),
            scenes,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }

          setProject(newProject)
          setSelectedScene(0)
          saveProject(newProject)
          setProjects(listProjects())
          setTab('storyboard')
          setError('')
        } catch (e) {
          setError(e instanceof Error ? e.message : '解析失败')
        }
      }
      reader.readAsText(file)
    }
    input.click()
  }, [])

  // ── New project ────────────────────────────────────────────────────────
  const handleNewProject = useCallback(() => {
    const newProject: StudioProject = {
      id: generateProjectId(),
      name: '新项目',
      scenes: [
        { name: '场景 1', prompt: '', status: 'pending' },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    setProject(newProject)
    setSelectedScene(0)
    saveProject(newProject)
    setProjects(listProjects())
    setTab('storyboard')
  }, [])

  // ── Load project ───────────────────────────────────────────────────────
  const handleLoadProject = useCallback((proj: StudioProject) => {
    setProject(proj)
    setSelectedScene(0)
    setTab('storyboard')
  }, [])

  // ── Delete project ─────────────────────────────────────────────────────
  const handleDeleteProject = useCallback((id: string) => {
    deleteProject(id)
    setProjects(listProjects())
    if (project?.id === id) {
      setProject(null)
    }
  }, [project])

  // ── Add scene to storyboard ────────────────────────────────────────────
  const handleAddScene = useCallback(() => {
    if (!project) return
    const scenes = [...project.scenes, {
      name: `场景 ${project.scenes.length + 1}`,
      prompt: '',
      status: 'pending' as const,
    }]
    const updated = { ...project, scenes, updatedAt: Date.now() }
    setProject(updated)
    saveProject(updated)
  }, [project])

  // ── Update scene prompt ────────────────────────────────────────────────
  const handleUpdateScenePrompt = useCallback((idx: number, newPrompt: string) => {
    if (!project) return
    const scenes = [...project.scenes]
    scenes[idx] = { ...scenes[idx], prompt: newPrompt }
    const updated = { ...project, scenes, updatedAt: Date.now() }
    setProject(updated)
  }, [project])

  // ── Save scene prompt on blur ──────────────────────────────────────────
  const handleSaveScenePrompt = useCallback(() => {
    if (project) saveProject(project)
  }, [project])

  // ── Generate scene image ───────────────────────────────────────────────
  const handleGenerateSceneImage = useCallback(async (idx: number) => {
    if (!project || loading) return
    const scene = project.scenes[idx]
    if (!scene.prompt.trim()) return

    setLoading(true)
    setLoadingText(`生成场景 ${idx + 1} 图片...`)
    setProgress(0)
    setError('')

    try {
      // 单张图片没有真实进度：保持 0，界面走不确定进度条 + 秒表（原先这里用 500ms
      // 定时器每拍 +8% 假装进度，5 秒就冲到 90% 再卡住，反而像卡死）
      const usedSeed = seedFor(0)
      const resp = await generateImage({
        prompt: scene.prompt,
        model: selectedImageModel,
        size: imageSize,
        ratio: imageRatio,
        seed: usedSeed,
      })
      if (usedSeed !== undefined) {
        setLastSeed(usedSeed)
        writeLastSeed(usedSeed)
      }

      const scenes = [...project.scenes]
      scenes[idx] = { ...scenes[idx], imageUrl: resp.url, status: 'done' }
      const updated = { ...project, scenes, updatedAt: Date.now() }
      setProject(updated)
      saveProject(updated)
      setProjects(listProjects())
      setProgress(100)
    } catch (e) {
      const scenes = [...project.scenes]
      scenes[idx] = { ...scenes[idx], status: 'error', error: e instanceof Error ? e.message : '失败' }
      const updated = { ...project, scenes, updatedAt: Date.now() }
      setProject(updated)
      saveProject(updated)
      setError(e instanceof Error ? e.message : '生成失败')
    } finally {
      setLoading(false)
      setLoadingText('')
    }
  }, [project, loading, selectedImageModel, imageSize, imageRatio, seedFor])

  // ── Batch generate all scenes ──────────────────────────────────────────
  const handleBatchGenerate = useCallback(async () => {
    if (!project || loading) return

    setLoading(true)
    setProgress(0)
    setError('')

    const total = project.scenes.filter(s => s.prompt.trim()).length
    let done = 0
    let failed = 0

    for (let i = 0; i < project.scenes.length; i++) {
      const scene = project.scenes[i]
      if (!scene.prompt.trim()) continue

      setLoadingText(`生成场景 ${i + 1}/${project.scenes.length}...`)
      setProgress(Math.round((done / total) * 100))

      try {
        const usedSeed = seedFor(done)
        const startedAt = Date.now()
        const resp = await generateImage({
          prompt: scene.prompt,
          model: selectedImageModel,
          size: imageSize,
          ratio: imageRatio,
          seed: usedSeed,
        })
        if (usedSeed !== undefined) {
          setLastSeed(usedSeed)
          writeLastSeed(usedSeed)
        }
        setHistory(pushHistory({
          type: 'image',
          url: resp.url,
          prompt: scene.prompt,
          model: selectedImageModel,
          size: imageSize,
          ratio: imageRatio,
          seed: usedSeed,
          durationMs: Date.now() - startedAt,
        }))

        const scenes = [...project.scenes]
        scenes[i] = { ...scenes[i], imageUrl: resp.url, status: 'done' }
        const updated = { ...project, scenes, updatedAt: Date.now() }
        setProject(updated)
        saveProject(updated)
        setProjects(listProjects())
      } catch (e) {
        failed++
        const scenes = [...project.scenes]
        // 失败原因原样写回场景：只写「生成失败」等于让用户猜是哪一层挂了
        scenes[i] = { ...scenes[i], status: 'error', error: e instanceof Error ? e.message : '生成失败' }
        const updated = { ...project, scenes, updatedAt: Date.now() }
        setProject(updated)
        saveProject(updated)
      }

      done++
      setProgress(Math.round((done / total) * 100))
    }

    setLoading(false)
    setLoadingText('')
    setProgress(100)
    setNotice(failed > 0
      ? `批量完成：成功 ${total - failed} 张、失败 ${failed} 张（失败原因已写回各场景）`
      : `批量完成：${total} 张`)
  }, [project, loading, selectedImageModel, imageSize, imageRatio, seedFor])

  // ── Download ───────────────────────────────────────────────────────────
  const handleDownload = useCallback((url: string, filename: string) => {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.target = '_blank'
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }, [])

  // ── Frame upload helper ────────────────────────────────────────────────
  const handleUploadFrame = useCallback((target: 'first' | 'last') => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = (ev) => {
        const url = ev.target?.result as string
        if (url) {
          if (target === 'first') setFirstFrame(url)
          else setLastFrame(url)
        }
      }
      reader.readAsDataURL(file)
    }
    input.click()
  }, [])

  // ═════════════════════════════════════════════════════════════════════════
  // ── Render helpers ────────────────────────────────────────────────────
  // ═════════════════════════════════════════════════════════════════════════

  /** Get the display name for the currently selected model. */
  const getModelDisplayName = (modelId: string, models: Record<string, string>): string => {
    return models[modelId] || modelId
  }

  // ── Settings panel ─────────────────────────────────────────────────────
  /**
   * 新增自定义模型，并把它并进图片 / 视频模型下拉列表。
   * 由 AddModelModal 的 onConfirm 触发（业务副作用留在 panel，组件只管展示）。
   */
  const handleAddCustomModel = useCallback(() => {
    if (!(newModel.id && newModel.name && newModel.base_url)) return
    addCustomModel(newModel as CustomModel)
    const updated = getCustomModels()
    setCustomModels(updated)
    const imgModels = { ...IMAGE_MODEL_OPTIONS }
    const vidModels = { ...VIDEO_MODEL_OPTIONS }
    updated.forEach(m => {
      if (m.type === 'image') imgModels[m.id] = `${m.name} (自定义)`
      if (m.type === 'video') vidModels[m.id] = `${m.name} (自定义)`
    })
    setImageModels(imgModels)
    setVideoModels(vidModels)
    setShowAddModelModal(false)
    setNewModel({ id: '', name: '', type: 'image', base_url: '', api_key: '' })
  }, [newModel])

  /**
   * 删除一个自定义模型并重建模型下拉列表。
   * 由 SettingsTab 的 onRemoveCustomModel 触发。
   */
  const handleRemoveCustomModel = useCallback((modelId: string) => {
    removeCustomModel(modelId)
    const updated = getCustomModels()
    setCustomModels(updated)
    const imgModels = { ...IMAGE_MODEL_OPTIONS }
    const vidModels = { ...VIDEO_MODEL_OPTIONS }
    updated.forEach(m => {
      if (m.type === 'image') imgModels[m.id] = `${m.name} (自定义)`
      if (m.type === 'video') vidModels[m.id] = `${m.name} (自定义)`
    })
    setImageModels(imgModels)
    setVideoModels(vidModels)
  }, [])
  // ═════════════════════════════════════════════════════════════════════════
  // ── Main render ───────────────────────────────────────────────────────
  // ═════════════════════════════════════════════════════════════════════════

  return createElement('div', {
    ref: panelRef,
    className: `agnes-root agnes-mod-${tab}`,
    'data-dsh-agnes-studio': '',
    'data-ag-tab': tab,
    'data-ag-theme': theme,
    'data-ag-size': panelSize,
  },
    createElement(PanelTitlebar, {
      tab,
      panelSize,
      onCycleSize: () => {
        const i = PANEL_SIZE_ORDER.indexOf(panelSize)
        const next = PANEL_SIZE_ORDER[(i + 1) % PANEL_SIZE_ORDER.length]
        setPanelSize(next)
        try { localStorage?.setItem(PANEL_SIZE_KEY, next) } catch { /* ignore */ }
      },
      onClose,
      onDragStart,
    }),
    guideOpen ? createElement(KeyGuide, {
      checkingKey,
      keyStatus,
      onClose: () => setGuideOpen(false),
      onRecheck: () => { void checkKey(false) },
    }) : null,
    // ── Workspace: vertical nav rail + content ──
    createElement('div', { className: 'agnes-shell' },
      createElement(NavRail, {
        tab,
        onSelect: (id) => setTab(id as TabType),
        // 主操作固定挂在 dock 右端：导航全列出，动作仍然在动线终点
        trailing: (tab === 'image' || tab === 'video')
          ? createElement('div', { className: 'agnes-dock-primary' },
              createElement('button', {
                className: 'agnes-btn agnes-btn-ghost agnes-dock-params',
                onClick: () => {
                  const next = !paramsOpen
                  setParamsOpen(next)
                  try { localStorage?.setItem(PARAMS_OPEN_KEY, next ? '1' : '0') } catch { /* ignore */ }
                },
                title: paramsOpen ? '收起参数区，让画面更大' : '展开参数区',
              }, paramsOpen ? '收起参数' : '参数'),
              createElement('button', {
                className: 'agnes-btn agnes-btn-primary agnes-dock-go',
                disabled: loading || !prompt.trim(),
                onClick: tab === 'image' ? handleGenerateImage : handleGenerateVideo,
              }, loading ? loadingText : '生成'),
            )
          : null,
      }),
      createElement('div', { className: 'agnes-main' },

    // ── Content area ──
    tab === 'canvas'
      // The canvas owns the full area (pan/zoom needs room).
      ? createElement('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } },
          createElement(CanvasPanel, { textModels: TEXT_MODEL_OPTIONS, imageModels, videoModels }),
        )
      : (tab === 'expert' || tab === 'settings' || tab === 'anchor' || tab === 'cover' || tab === 'models' || tab === 'ohstory' || tab === 'bgvideo' || tab === 'mv' || tab === 'novel-split' || tab === 'toolbox' || tab === 'videoparse' || tab === 'wechat' || tab === 'vpt')
      // Full-width panels
      ? createElement('div', { style: { flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column' } },
          tab === 'expert'
            ? createElement(PromptExpertPanel, {
                textModels: TEXT_MODEL_OPTIONS,
                onUseForImage: (text) => { setPrompt(text); setTab('image') },
                onUseForVideo: (text) => { setPrompt(text); setTab('video') },
              })
            : tab === 'anchor'
              ? createElement(AnchorPanel)
              : tab === 'ohstory'
                ? createElement(OhStoryPanel, { sendTask })
                : tab === 'bgvideo'
                  ? createElement(BgVideoPanel)
                  : tab === 'mv'
                    ? createElement(MvPanel)
                    : tab === 'novel-split'
                      ? createElement(NovelSplitPanel)
                      : tab === 'toolbox'
                        ? createElement(ToolboxPanel)
                        : tab === 'videoparse'
                          ? createElement(VideoparsePanel)
                          : tab === 'wechat'
                            ? createElement(WechatPanel)
                            : tab === 'vpt'
                              ? createElement(VptPanel, { textModels: TEXT_MODEL_OPTIONS })
                            : tab === 'cover'
                              ? createElement(CoverPanel, { imageModels })
                              : createElement(ModelConfigPanel, {})
        )
      // Three-column layout (image / video / storyboard)
      : createElement(ImageVideoWorkspace, {
          tab,
          paramsOpen,
          onCancel: () => { cancelRef.current = true },
          notice,
          history,
          onShowHistory: (item) => {
            setBatchResults([])
            setResult({ type: item.type, url: item.url })
          },
          onToggleParams: () => {
            const next = !paramsOpen
            setParamsOpen(next)
            try { localStorage?.setItem(PARAMS_OPEN_KEY, next ? '1' : '0') } catch { /* ignore */ }
          },
          imageModels,
          videoModels,
          prompt,
          onPromptChange: setPrompt,
          loading,
          loadingText,
          progress,
          result,
          onClearResult: () => {
            setBatchResults([])
            setResult(null)
          },
          error,
          onGenerateImage: handleGenerateImage,
          onGenerateVideo: handleGenerateVideo,
          onBatchGenerate: handleBatchGenerate,
          onDownload: handleDownload,
          project,
          selectedScene,
          onSelectScene: setSelectedScene,
          onUpdateScenePrompt: handleUpdateScenePrompt,
          onSaveScenePrompt: handleSaveScenePrompt,
          onGenerateSceneImage: handleGenerateSceneImage,
          selectedImageModel,
          selectedVideoModel,
          onSelectImageModel: setSelectedImageModel,
          onSelectVideoModel: setSelectedVideoModel,
          availableImageSizes,
          onAvailableSizesChange: setAvailableImageSizes,
          imageSize,
          onImageSizeChange: setImageSize,
          imageRatio,
          onImageRatioChange: setImageRatio,
          videoMode,
          onVideoModeChange: setVideoMode,
          firstFrame,
          lastFrame,
          onUploadFrame: handleUploadFrame,
          videoResolution,
          onVideoResolutionChange: setVideoResolution,
          videoAspectRatio,
          onVideoAspectRatioChange: setVideoAspectRatio,
          videoDuration,
          onVideoDurationChange: setVideoDuration,
          refImages,
          onRefImagesChange: setRefImages,
          keyStatus,
          // ── 种子 / 批量 / 提示词历史 / 诊断 / 对比（v1.1.7）──
          seedMode,
          onSeedModeChange: (mode: SeedMode) => {
            setSeedMode(mode)
            writeSeedMode(mode)
            // 从「随机」切到固定/递增时必须落一个具体值，否则「固定」无从固定
            if (mode !== 'random' && seed === null) setSeed(lastSeed ?? randomSeed(tab === 'video' ? selectedVideoModel : selectedImageModel))
          },
          seed,
          onSeedChange: setSeed,
          lastSeed,
          batch,
          onBatchChange: setBatch,
          batchResults,
          selectedBatchIndex,
          onSelectBatchResult: (index: number) => {
            setSelectedBatchIndex(index)
            const item = batchResults[index]
            if (item) setResult({ type: image, url: item.url })
          },
          promptHistory,
          onUsePrompt: handleUsePrompt,
          onStarPrompt: handleStarPrompt,
          onApplyHistory: handleApplyHistory,
          onStarHistory: handleStarHistory,
          onDeleteHistory: handleDeleteHistory,
          elapsedMs,
          medianMs,
          lastDurationMs,
          onCopyDiag: handleCopyDiag,
          compare,
          onCompareChange: setCompare,
        }),

      ),
    ),

    // ── Status bar ──

    createElement('div', { className: 'agnes-statusbar' },
      createElement('div', { className: 'agnes-status-dot' }),
      createElement('span', null, keyStatus === 'missing' ? 'API 未连接（缺 Key）' : 'API 已连接'),
      keyStatus === 'missing' ? createElement('button', {
        className: 'agnes-statusbar-link',
        onClick: () => setGuideOpen(true),
      }, '如何配置 Key') : null,
      project ? createElement('span', null, `${project.scenes.length} 个场景`) : null,
      result ? createElement('span', null, `已生成 ${result.type === 'image' ? '图片' : '视频'}`) : null,
      (tab === 'image' || tab === 'video') ? createElement('span', {
        style: { marginLeft: 'auto', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' },
      }, tab === 'image'
        ? `${getModelDisplayName(selectedImageModel, imageModels).split('(')[0].trim()}`
        : `${getModelDisplayName(selectedVideoModel, videoModels).split('(')[0].trim()}`) : null,
    ),

    // ── Modals ──
    createElement(AddModelModal, {
      open: showAddModelModal,
      draft: newModel,
      onDraftChange: setNewModel,
      onClose: () => setShowAddModelModal(false),
      onConfirm: handleAddCustomModel,
    }),
  )
}
