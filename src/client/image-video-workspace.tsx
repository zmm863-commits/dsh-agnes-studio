/**
 * 生图 / 生视频的工作区：中间预览 + 操作栏 + 右侧参数面板。
 *
 * 由 panel.tsx 主渲染内联拆出（原 699-922 行）。
 * 注意：短剧页签会占用这里的**预览位**，但右侧参数栏只对 image/video 渲染 ——
 * 短剧工作台自带右栏，再多渲染一个会留下一条 280px 的空侧栏（原注释里记着这个坑）。
 *
 * 设计约束：**纯展示 + 回调，state 仍由 panel 持有**。这是刻意选择：
 * 如果把 prompt / 加载态下沉到本组件，切到「短剧」再切回来会因组件卸载而丢状态，
 * 与改造前行为不一致。代价是 props 较多，但每一个都是显式的。
 */
import { iconSvg } from './icons.ts'
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t } from './i18n.ts'
import { TEXT_MODEL_OPTIONS, medianDuration, type GenHistoryItem, type KeyStatus, type PromptHistoryItem, type SeedMode, type StudioPreset, type StudioProject } from './studio.ts'
import { DramaPanel } from './drama-panel.tsx'
import { BatchSelector, ModelSelector, SeedSelector, SizeSelector, VideoModeSelector, type VideoMode } from './selector-sections.tsx'
import { copyImageViaFileActions } from './file-actions'
import type { PanelSeed } from './nav-bus.ts'
import { supportsNativeAudio, validateVideoParams } from '../model-capabilities.ts'
import { CsvBatchDialog, extractVariables, type CsvBuildContext } from './batch-csv.tsx'
import { RecipeActions, type RecipeView } from './recipe-ui.tsx'
import { ImageLightbox, type LightboxItem } from './image-lightbox.tsx'
import { ensureCharactersLoaded, getCharacters, subscribeCharacters, type CharacterCard } from './character-store.ts'

/** 生成结果。 */
export interface GenerationResult {
  type: 'image' | 'video'
  url: string
  /**
   * T1：`url` 是本地副本时的备用地址（厂商 URL）。
   * 只有从历史「回看」才会带上 —— 生成刚出来的结果本来就直接是厂商 URL。
   */
  fallbackUrl?: string
}

/**
 * T1：`<img>` 的 onError 兜底。
 *
 * 为什么需要它：历史优先展示宿主本地副本（mediaUrl），但副本可能已经不在
 * （宿主清了 dataRoot、路径迁移）。直接破图比没有图更糟 —— 先回落到厂商 URL，
 * 连厂商 URL 也挂了就藏掉这张 <img>，让按钮/容器的底色顶上，不留破图占位。
 * @param fallback - 备用地址；不传表示「没有第二手」。
 */
function imgFallback(fallback?: string) {
  return (e: Event) => {
    const img = e.currentTarget as HTMLImageElement
    const ds = img.dataset
    // dataset.fb 防的是「厂商 URL 也 404」时无限重试：回落只做一次
    if (fallback && ds && ds.fb !== '1') {
      ds.fb = '1'
      img.src = fallback
      return
    }
    img.style.display = 'none'
  }
}

/** 批量出图里的一张。 */
export interface BatchResultItem {
  url: string
  /** 这张用的种子（random 模式下由前端生成后记下）。 */
  seed: number | null
  /** 1.6.0：多模型 PK 时这张对应的模型 id（普通批量不带）。 */
  model?: string
}

/** 工作区的数据与回调。 */
export interface ImageVideoWorkspaceProps {
  /** 当前页签：image / video / storyboard。 */
  tab: string
  /** 图片 / 视频模型表（供短剧面板与各选择器使用）。 */
  imageModels: Record<string, string>
  videoModels: Record<string, string>

  // ── 生成状态 ──────────────────────────────────────────────────────────
  prompt: string
  onPromptChange: (value: string) => void
  loading: boolean
  loadingText: string
  progress: number
  result: GenerationResult | null
  onClearResult: () => void
  error: string

  // ── 生成动作 ──────────────────────────────────────────────────────────
  onGenerateImage: () => void
  onGenerateVideo: () => void
  onBatchGenerate: () => void
  onDownload: (url: string, filename: string) => void
  /**
   * 视频结果 →「以此帧续接下一段」（T5）。
   * MVP 直接把视频地址当新任务的首帧；真抽帧需宿主 ffmpeg。
   */
  onContinueVideo: (url: string) => void

  // ── 提交前校验 / 预设（T2）──────────────────────────────────────────────
  /**
   * 非空 = 有原因不能提交（如首尾帧模式缺首帧）。
   * 界面要把它写在控件旁边，而不是等失败了让用户从错误里猜。
   */
  blockReason: string
  /** 命名预设列表（模型 + 尺寸 + 比例 + 模式 + 时长）。 */
  presets: StudioPreset[]
  onApplyPreset: (p: StudioPreset) => void
  onSavePreset: (name: string) => void
  onDeletePreset: (id: string) => void

  // ── 项目 / 场景 ───────────────────────────────────────────────────────
  project: StudioProject | null
  selectedScene: number
  onSelectScene: (index: number) => void
  onUpdateScenePrompt: (index: number, prompt: string) => void
  onSaveScenePrompt: () => void
  onGenerateSceneImage: (index: number) => void

  // ── 模型选择 ──────────────────────────────────────────────────────────
  selectedImageModel: string
  selectedVideoModel: string
  onSelectImageModel: (id: string) => void
  onSelectVideoModel: (id: string) => void
  /** 1.6.0：多模型同屏 PK 选中的图片模型（>=2 时生成走 PK 模式）。 */
  compareModels?: string[]
  onCompareModelsChange?: (models: string[]) => void

  // ── 图片尺寸 ──────────────────────────────────────────────────────────
  availableImageSizes: string[]
  onAvailableSizesChange: (sizes: string[]) => void
  imageSize: string
  onImageSizeChange: (size: string) => void
  imageRatio: string
  onImageRatioChange: (ratio: string) => void

  // ── 视频参数 ──────────────────────────────────────────────────────────
  videoMode: VideoMode
  onVideoModeChange: (mode: VideoMode) => void
  firstFrame: string
  lastFrame: string
  onUploadFrame: (target: 'first' | 'last') => void
  videoResolution: string
  onVideoResolutionChange: (value: string) => void
  videoAspectRatio: string
  onVideoAspectRatioChange: (value: string) => void
  videoDuration: string
  onVideoDurationChange: (value: string) => void

  // ── 参数栏 ────────────────────────────────────────────────────────────
  /** 参数栏是否展开（收起后预览区占满整条）。 */
  paramsOpen: boolean
  /** 切换参数栏展开状态。 */
  onToggleParams: () => void
  /**
   * 本页是否只是「挂载着但被隐藏」（T3 懒挂载）。
   * 隐藏靠根节点内联 display:none —— 外面不再套一层 div，否则会破坏
   * `.agnes-main > .agnes-body` 的布局约定。
   */
  inactive: boolean
  /** 停止等待当前生成（不撤销平台侧任务）。 */
  onCancel: () => void
  /** 中性提示（非错误）。 */
  notice: string
  /** 生成历史（最新在前）。 */
  history: GenHistoryItem[]
  /** 把某条历史重新显示到预览区。 */
  onShowHistory: (item: GenHistoryItem) => void

  // ── 参考图 ────────────────────────────────────────────────────────────
  refImages: string[]
  onRefImagesChange: (urls: string[]) => void

  /** Agnes Key 状态（仅在设置页展示；创作区不再重复）。 */
  keyStatus: KeyStatus

  // ── 种子（v1.1.7）──────────────────────────────────────────────────────
  seedMode: SeedMode
  onSeedModeChange: (mode: SeedMode) => void
  /** 当前种子；random 模式下可为 null。 */
  seed: number | null
  onSeedChange: (seed: number | null) => void
  /** 最近一次真正发出去的种子。 */
  lastSeed: number | null

  // ── 批量出图（v1.1.7）──────────────────────────────────────────────────
  /** 本批张数（1 表示单张）。 */
  batch: number
  onBatchChange: (n: number) => void
  /** 本批已出的图（按顺序）。 */
  batchResults: BatchResultItem[]
  /** 当前预览的是本批第几张。 */
  selectedBatchIndex: number
  onSelectBatchResult: (index: number) => void

  // ── 提示词历史（v1.1.7）────────────────────────────────────────────────
  promptHistory: PromptHistoryItem[]
  onUsePrompt: (text: string) => void
  onStarPrompt: (text: string) => void

  // ── 历史动作（v1.1.7）──────────────────────────────────────────────────
  /** 回填一条历史的参数：全部 / 只要提示词 / 只要种子。 */
  onApplyHistory: (item: GenHistoryItem, mode: 'all' | 'prompt' | 'seed') => void
  onStarHistory: (id: string) => void
  onDeleteHistory: (id: string) => void

  // ── 耗时与诊断（v1.1.7）────────────────────────────────────────────────
  /** 本次已用毫秒（生成中持续更新）。 */
  elapsedMs: number
  /** 同类任务中位耗时；样本不足时为 null。 */
  medianMs: number | null
  /** 上一张成品的耗时；没有时 null。 */
  lastDurationMs: number | null
  /** 出错误时点「复制诊断」回调。 */
  onCopyDiag: () => void

  // ── 对比（v1.1.7）──────────────────────────────────────────────────────
  /** 正在对比的两张图；null 表示没有在对比。 */
  compare: [string, string] | null
  onCompareChange: (pair: [string, string] | null) => void

  // ── 1.4.0 B3 / B6：外部入口带入的种子 ──────────────────────────────────
  /** 聊天图片右键「图生图 / 作为视频首帧」等外部入口保存的种子；消费后回调清空。 */
  panelSeed?: PanelSeed | null
  /** 种子消费完毕（panel 据此清空待处理种子）。 */
  onPanelSeedConsumed?: () => void
  /** 把种子里的首帧写回 panel 的 firstFrame state。 */
  onFirstFrameChange?: (url: string) => void
  /** 1.4.0 E1：原生音频偏好（受控时由 panel 持有，未传则组件内部状态）。 */
  nativeAudio?: boolean
  onNativeAudioChange?: (value: boolean) => void
}

/**
 * 提示词示例：short 是按钮上的短标签，text 是点击后填进输入框的完整提示词。
 *
 * 之前的新手路径是「盯着空 textarea 和一段 placeholder 发呆」—— placeholder
 * 只在没输入时可见，一旦敲了第一个字就没了，也没有一键可用的起点。
 */
const PROMPT_EXAMPLES: Record<'image' | 'video', Array<{ short: string; text: string }>> = {
  image: [
    { short: '赛博朋克街景', text: '赛博朋克城市街道，雨夜，霓虹灯倒映在湿漉漉的地面，低角度镜头，电影级光照' },
    { short: '治愈系插画', text: '治愈系插画，一只小猫趴在窗台晒太阳，暖色调，柔光，细腻笔触' },
    { short: '产品摄影', text: '产品摄影，白色背景，极简构图，柔和阴影，高细节，商业级打光' },
  ],
  video: [
    { short: '雨夜跑车', text: '雨后未来城市街道，霓虹灯倒映在地面，一辆银色跑车缓慢驶过，电影级运镜' },
    { short: '咖啡特写', text: '热咖啡倒入白色陶瓷杯，慢动作特写，蒸汽升腾，暖色灯光，浅景深' },
    { short: '云海日出', text: '航拍云海日出，金色阳光穿透云层，镜头缓慢前推，宏大氛围' },
  ],
}

/**
 * 把一个图片文件读成 dataURL；非图片或读取失败返回 null。
 * 点选文件与拖拽投递这两条路径共用它，避免两处各写一遍 FileReader。
 * @param file - 用户提供的文件。
 * @returns dataURL 或 null。
 */
function readImageFile(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/')) {
      resolve(null)
      return
    }
    const reader = new FileReader()
    reader.onload = (ev) => resolve((ev.target?.result as string) ?? null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

/** 把若干文件读成 dataURL 列表（跳过非图片）。 */
async function readImageFiles(files: File[]): Promise<string[]> {
  const urls: string[] = []
  for (const f of files) {
    const url = await readImageFile(f)
    if (url) urls.push(url)
  }
  return urls
}

/** 右下角说明小字的统一样式（原先内联重复了多次）。 */
const HINT_STYLE = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', marginTop: '8px' }

/**
 * 毫秒 → 人类可读的耗时。
 * @param ms - 毫秒。
 * @returns 如 `3.2s`、`1m 04s`。
 */
function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  const total = Math.round(ms / 1000)
  const min = Math.floor(total / 60)
  const sec = total % 60
  return `${min}m ${String(sec).padStart(2, '0')}s`
}

/** 历史项的一句话参数摘要（回填时用户能看出「这条是什么参数」）。 */
function historySummary(item: GenHistoryItem): string {
  const parts: string[] = []
  if (item.size) parts.push(item.type === 'video' ? String(item.size) : String(item.size).replace('x', '×'))
  if (item.ratio) parts.push(item.ratio)
  if (item.mode && item.mode !== 'text') parts.push(item.mode === 'keyframe' ? t('首尾帧') : t('参考图'))
  if (item.seconds) parts.push(`${item.seconds}s`)
  if (typeof item.seed === 'number') parts.push(t('种子 {0}', [item.seed]))
  return parts.join(' · ')
}

/** 预设的一句话参数摘要（悬停提示用，让用户点之前知道会改什么）。 */
function presetSummary(p: StudioPreset): string {
  const parts: string[] = []
  if (p.model) parts.push(p.model)
  if (p.size) parts.push(String(p.size).replace('x', '×'))
  if (p.ratio) parts.push(p.ratio)
  if (p.mode && p.mode !== 'text') parts.push(p.mode === 'keyframe' ? t('首尾帧') : t('参考图'))
  if (p.seconds) parts.push(`${p.seconds}s`)
  return parts.join(' · ')
}

/**
 * 生图 / 生视频工作区。
 * @param props - 数据与回调。
 */
export function ImageVideoWorkspace(props: ImageVideoWorkspaceProps): unknown {
  const {
    tab, imageModels, videoModels,
    compareModels, onCompareModelsChange,
    prompt, onPromptChange, loading, loadingText, progress, result, onClearResult, error,
    onGenerateImage, onGenerateVideo, onBatchGenerate, onDownload,
    project, selectedScene, onSelectScene, onUpdateScenePrompt, onSaveScenePrompt, onGenerateSceneImage,
    selectedImageModel, selectedVideoModel, onSelectImageModel, onSelectVideoModel,
    availableImageSizes, onAvailableSizesChange, imageSize, onImageSizeChange, imageRatio, onImageRatioChange,
    videoMode, onVideoModeChange, firstFrame, lastFrame, onUploadFrame,
    videoResolution, onVideoResolutionChange, videoAspectRatio, onVideoAspectRatioChange,
    videoDuration, onVideoDurationChange,
    refImages, onRefImagesChange, keyStatus,
    paramsOpen, onToggleParams, inactive, onCancel, notice, history, onShowHistory,
    blockReason, presets, onApplyPreset, onSavePreset, onDeletePreset,
    onContinueVideo,
    seedMode, onSeedModeChange, seed, onSeedChange, lastSeed,
    batch, onBatchChange, batchResults, selectedBatchIndex, onSelectBatchResult,
    promptHistory, onUsePrompt, onStarPrompt,
    onApplyHistory, onStarHistory, onDeleteHistory,
    elapsedMs, medianMs, lastDurationMs, onCopyDiag,
    compare, onCompareChange,
    panelSeed, onPanelSeedConsumed, onFirstFrameChange,
    nativeAudio: nativeAudioProp, onNativeAudioChange,
  } = props

  /**
   * 当前展开动作菜单的历史项 id。
   *
   * 这是一个纯 UI 展开态（不是业务数据），所以留在组件内：切页签卸载后丢失没有
   * 副作用，反而避免把二十几个回调再往 panel 里塞。业务状态（history 本身）仍由
   * panel 持有。
   */
  const [openHistoryId, setOpenHistoryId] = useState<string | null>(null)
  /**
   * T3：历史搜索词与筛选（纯 UI state，刻意留在组件内）。
   *
   * 不上提到 panel：它们只影响「这一行缩略图显示什么」，切页签卸载后丢失
   * 没有任何副作用，反而省掉两个回调 props。存储侧（localStorage）完全不动 ——
   * 筛选是视图问题，不是数据问题。
   * 三态筛选：'all' 全部 / 'image' 仅图片 / 'video' 仅视频（不写类型标注是因为
   * react-shim 的 useState 是 any，加类型参数会触发 TS2347 基线错误）。
   */
  const [historyQuery, setHistoryQuery] = useState('')
  const [historyType, setHistoryType] = useState('all')
  const [historyStarredOnly, setHistoryStarredOnly] = useState(false)
  /**
   * T2：已展开的批次 id（null = 全部收起）。
   *
   * 与上面三个筛选态同理：纯 UI 态留在组件内，不进 localStorage ——
   * 归组是视图问题，数据（batchId）1.1.9 就已经存好了。
   * 不写 `useState<string | null>`：shim 的 useState 是 any，带类型参数会多吃
   * 一条 TS2347（见同文件 historyQuery 的注释）。
   */
  const [expandedBatch, setExpandedBatch] = useState(null)
  /** 对比滑杆位置：0 表示全是左边那张，100 表示全是右边。 */
  const [compareSplit, setCompareSplit] = useState(50)
  /** 1.5.0：全屏图片查看器当前显示第几张（-1 = 关闭）。纯 UI 态，不持久化。 */
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  /** 「存为预设」的内联输入态（面板是浮层，能不弹模态就不弹）。 */
  const [presetDraftOpen, setPresetDraftOpen] = useState(false)
  const [presetDraft, setPresetDraft] = useState('')
  /** 1.4.0 D4：提示词里 `{{变量}}` 的填值（纯 UI 草稿，不持久化）。 */
  const [variableValues, setVariableValues] = useState({} as Record<string, string>)
  /** 1.4.0 D4：已读取的 CSV（弹窗展示预览，确认后才入队）。 */
  const [csvDialog, setCsvDialog] = useState(null as null | { name: string; text: string })
  /** CSV 批量入队后的本地提示。 */
  const [csvMessage, setCsvMessage] = useState('')
  /** 1.4.0 E1：原生音频开关（仅支持原生音频的模型显示；受控时由 panel 持有）。 */
  const [nativeAudioLocal, setNativeAudioLocal] = useState(false)
  const nativeAudio = nativeAudioProp ?? nativeAudioLocal
  const setNativeAudio = onNativeAudioChange ?? setNativeAudioLocal
  /** 1.7.0：角色卡列表（与角色卡页共用 store）+ 套用后的行内提示。 */
  const [characters, setCharacters] = useState<CharacterCard[]>(() => getCharacters())
  const [charNotice, setCharNotice] = useState('')
  useEffect(() => {
    ensureCharactersLoaded()
    return subscribeCharacters(() => { setCharacters(getCharacters()) })
  }, [])
  /** 1.4.0 B3/B6：记录已消费的种子对象，防 React 严格模式 / 重渲染重复追加参考图。 */
  const consumedSeedRef = useRef(null as PanelSeed | null)
  /**
   * 短剧页是否已经激活过（T3）。
   *
   * 它是工作区里的一个**互斥预览分支**，不这么记的话每次切走都会卸载，
   * 任务列表、当前步骤与轮询全部重来。激活一次之后就一直挂着，切走只隐藏。
   */
  const [dramaMounted, setDramaMounted] = useState(tab === 'storyboard')
  if (tab === 'storyboard' && !dramaMounted) setDramaMounted(true)

  const isMedia = tab === 'image' || tab === 'video'
  /** 1.6.0：多模型同屏 PK —— 选中的模型（最多 4 个，>=2 才生效）。 */
  const pkModels: string[] = Array.isArray(compareModels) ? compareModels.filter((m: unknown): m is string => typeof m === 'string' && m !== '') : []
  const isPk = tab === 'image' && pkModels.length >= 2
  /** 模型 id → 显示名（原 panel 内的 getModelDisplayName，逻辑仅此一行）。 */
  const modelName = (id: string, models: Record<string, string>): string => models[id] || id
  const currentScene = project?.scenes[selectedScene]
  /** 只显示当前页签那一类预设：生图页不会想看到视频的时长参数。 */
  const visiblePresets = presets.filter((p: StudioPreset) => p.kind === (tab === 'video' ? 'video' : 'image'))

  /**
   * 1.4.0 B3 / B6：消费外部入口（聊天右键 / 命令面板 / 快捷键）带进来的种子。
   * 参考图追加进现有列表；首帧写回 panel 并切到 keyframe 模式；最后通知 panel 清空。
   * 依赖只放 panelSeed：其他回调/列表都是本次渲染的闭包值，种子一变就会用新值重跑。
   */
  useEffect(() => {
    if (panelSeed === null || panelSeed === undefined) return
    if (consumedSeedRef.current === panelSeed) return
    consumedSeedRef.current = panelSeed
    const seed = panelSeed
    if (Array.isArray(seed.refImages) && seed.refImages.length > 0) {
      const incoming = seed.refImages.filter((u): u is string => typeof u === 'string' && u !== '')
      if (incoming.length > 0) onRefImagesChange([...refImages, ...incoming])
    }
    if (typeof seed.firstFrame === 'string' && seed.firstFrame !== '') {
      onFirstFrameChange?.(seed.firstFrame)
      onVideoModeChange('keyframe')
    }
    if (seed.videoMode === 'text' || seed.videoMode === 'keyframe' || seed.videoMode === 'reference') {
      onVideoModeChange(seed.videoMode)
    }
    onPanelSeedConsumed?.()
  }, [panelSeed])

  /**
   * 1.4.0 D1 回填：产物库的「回填到生图」通过 window 事件把 prompt / 模型 / 尺寸 / 比例送进来。
   * 事件由面板内页面派发；工作区从首次进入就常驻挂载，所以不会丢。
   */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const handler = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail
      if (detail === null || typeof detail !== 'object') return
      const d = detail as Record<string, unknown>
      if (typeof d.prompt === 'string') onPromptChange(d.prompt)
      const model = typeof d.model === 'string' ? d.model.trim() : ''
      const size = typeof d.size === 'string' ? d.size.trim() : ''
      const ratio = typeof d.ratio === 'string' ? d.ratio.trim() : ''
      const isVideoModel = model !== '' && videoModels[model] !== undefined
      const isImageModel = model !== '' && imageModels[model] !== undefined
      if (isImageModel) onSelectImageModel(model)
      else if (isVideoModel) onSelectVideoModel(model)
      if (size !== '') {
        if (isVideoModel && !isImageModel) onVideoResolutionChange(size)
        else {
          if (!availableImageSizes.includes(size)) onAvailableSizesChange([...availableImageSizes, size])
          onImageSizeChange(size)
        }
      }
      if (ratio !== '') {
        if (isVideoModel && !isImageModel) onVideoAspectRatioChange(ratio)
        else onImageRatioChange(ratio)
      }
    }
    window.addEventListener('agnes-fill-prompt', handler as EventListener)
    return () => window.removeEventListener('agnes-fill-prompt', handler as EventListener)
  }, [
    imageModels, videoModels, availableImageSizes,
    onPromptChange, onSelectImageModel, onSelectVideoModel, onAvailableSizesChange,
    onImageSizeChange, onImageRatioChange, onVideoResolutionChange, onVideoAspectRatioChange,
  ])

  /** 1.4.0 D4：提示词里的变量名（去重、保序）。 */
  const promptVariables = extractVariables(prompt)

  /**
   * 1.4.0 E1：按模型能力表校验当前视频参数。
   * 未知模型不拦（能力表只对已知模型断言）；错误合并进控件旁的提示。
   */
  const videoCapabilityErrors = tab === 'video'
    ? validateVideoParams(selectedVideoModel, {
        seconds: videoDuration,
        size: videoResolution,
        ratio: videoAspectRatio,
        mode: videoMode,
        images: videoMode === 'reference' ? refImages : undefined,
        firstFrame: videoMode === 'keyframe' ? firstFrame : undefined,
        lastFrame: videoMode === 'keyframe' ? lastFrame : undefined,
      }).errors
    : []
  /** 控件旁的合并阻止原因（panel 的原有校验 + 模型能力校验）。 */
  const capabilityBlockReason = (() => {
    const parts: string[] = []
    if (blockReason) parts.push(blockReason)
    for (const err of videoCapabilityErrors) if (!parts.includes(err)) parts.push(err)
    return parts.join('；')
  })()
  /** 原生音频开关只在模型能力表声明 nativeAudio 时显示（未知模型按不支持）。 */
  const audioSupported = tab === 'video' && supportsNativeAudio(selectedVideoModel)

  /** 1.4.0 D4：读取 CSV 文件（UTF-8，去 BOM 在 parseCsv 里做）。 */
  const openCsvPicker = (): void => {
    if (typeof document === 'undefined') return
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv,text/csv,text/plain'
    input.onchange = (e) => {
      const files = Array.from((e.target as HTMLInputElement).files ?? [])
      const file = files[0]
      if (!file) return
      setCsvMessage('')
      void file.text()
        .then((text) => { setCsvDialog({ name: file.name, text }) })
        .catch((err: unknown) => {
          setCsvMessage(t('读取 CSV 失败：{0}', [err instanceof Error ? err.message : String(err)]))
        })
    }
    input.click()
  }

  /** 当前表单参数 → CSV 构建上下文。 */
  const buildCsvContext = (): CsvBuildContext => {
    const projectRef = project ? { projectId: project.id, index: selectedScene } : undefined
    if (tab === 'video') {
      return {
        kind: 'video',
        template: prompt,
        variables: variableValues,
        video: {
          model: selectedVideoModel,
          size: videoResolution,
          ratio: videoAspectRatio,
          seconds: videoDuration,
          mode: videoMode,
          firstFrame: videoMode === 'keyframe' ? firstFrame : undefined,
          lastFrame: videoMode === 'keyframe' ? lastFrame : undefined,
          images: refImages,
          seedMode,
          seed,
          lastSeed,
          projectRef,
        },
      }
    }
    return {
      kind: 'image',
      template: prompt,
      variables: variableValues,
      image: {
        model: selectedImageModel,
        size: imageSize,
        ratio: imageRatio,
        batch,
        images: refImages,
        seedMode,
        seed,
        lastSeed,
        projectRef,
      },
    }
  }

  /** 1.4.0 D2：套用配方只回填表单，不自动生成。 */
  const applyRecipe = (recipe: RecipeView): void => {
    onPromptChange(recipe.promptTemplate)
    const p = recipe.params ?? {}
    if (recipe.kind === 'image') {
      if (typeof p.model === 'string' && p.model !== '' && imageModels[p.model] !== undefined) onSelectImageModel(p.model)
      if (typeof p.size === 'string' && p.size !== '') {
        if (!availableImageSizes.includes(p.size)) onAvailableSizesChange([...availableImageSizes, p.size])
        onImageSizeChange(p.size)
      }
      if (typeof p.ratio === 'string' && p.ratio !== '') onImageRatioChange(p.ratio)
    } else {
      if (typeof p.model === 'string' && p.model !== '' && videoModels[p.model] !== undefined) onSelectVideoModel(p.model)
      if (typeof p.size === 'string' && p.size !== '') onVideoResolutionChange(p.size)
      if (typeof p.ratio === 'string' && p.ratio !== '') onVideoAspectRatioChange(p.ratio)
      if (p.mode === 'text' || p.mode === 'keyframe' || p.mode === 'reference') onVideoModeChange(p.mode)
      if (p.seconds !== undefined && p.seconds !== null && String(p.seconds).trim() !== '') onVideoDurationChange(String(p.seconds))
    }
    if (typeof p.seed === 'number' && Number.isFinite(p.seed)) {
      onSeedModeChange('fixed')
      onSeedChange(Math.trunc(p.seed))
    }
  }

  /**
   * T3：历史的渲染层过滤（关键词 × 类型 × 收藏，三者是「与」的关系）。
   *
   * 关键词同时匹配提示词与模型名，大小写不敏感 —— 用户记得住的是「用哪个模型
   * 出的那批」，不一定是提示词原文。只过滤**渲染**，listHistory / localStorage
   * 一个字节都不改，否则筛选状态会被当成数据存下来。
   */
  const query = historyQuery.trim().toLowerCase()
  const visibleHistory = history.filter(h =>
    (historyType === 'all' || h.type === historyType) &&
    (!historyStarredOnly || h.starred === true) &&
    (query === '' ||
      String(h.prompt ?? '').toLowerCase().includes(query) ||
      String(h.model ?? '').toLowerCase().includes(query)),
  )
  /**
   * 1.5.0：灯箱里的图片列表 —— 当前结果（若有）+ 批量结果 + 筛选后历史里的图片，
   * 按 src 去重。生视频页结果是视频，不进列表；但历史里的旧图仍可放大看。
   */
  /**
   * 1.7.0：套用一张角色卡 —— 提示词追加到输入框（已在的不重复追加），
   * 参考图并入当前参考图列表（去重）。不自动提交生成。
   */
  const applyCharacter = (id: string): void => {
    const card = characters.find(c => c.id === id)
    if (card === undefined) return
    const hadPrompt = card.prompt === '' || prompt.includes(card.prompt)
    if (!hadPrompt) {
      onPromptChange(prompt.trim() === '' ? card.prompt : `${prompt.trimEnd()}\n${card.prompt}`)
    }
    const missing = card.refImages.filter(u => !refImages.includes(u))
    if (missing.length > 0) onRefImagesChange([...refImages, ...missing])
    const parts: string[] = []
    if (!hadPrompt) parts.push(t('提示词'))
    if (missing.length > 0) parts.push(t('{0} 张参考图', [missing.length]))
    setCharNotice(parts.length === 0
      ? t('「{0}」的提示词与参考图都已在当前设置中', [card.name])
      : t('已套用「{0}」：{1}', [card.name, parts.join('、')]))
  }

  const lightboxImages: LightboxItem[] = (() => {
    const out: LightboxItem[] = []
    const seen = new Set<string>()
    const push = (src: string, fallbackSrc?: string, alt?: string): void => {
      if (typeof src !== 'string' || src === '' || seen.has(src)) return
      seen.add(src)
      out.push({ src, fallbackSrc, alt })
    }
    if (Array.isArray(batchResults)) {
      for (const it of batchResults) push(it.url, undefined, it.model ? (imageModels[it.model] || it.model) : t('批量结果'))
    }
    if (result !== null && result !== undefined && result.type === 'image') {
      push(result.url, result.fallbackUrl, t('生成结果'))
    }
    for (const h of visibleHistory) {
      if (h.type === 'image') push(h.mediaUrl || h.url, h.mediaUrl ? h.url : undefined, h.prompt)
    }
    return out
  })()
  /** 按图片地址打开灯箱（地址不在列表里就忽略，绝不打开错的那张）。 */
  const openLightbox = (src: string): void => {
    const i = lightboxImages.findIndex((x: LightboxItem) => x.src === src)
    if (i >= 0) setLightboxIndex(i)
  }
  /** 筛选 chip（四个共用一套观感，active 态由样式层给描边）。 */
  const filterChip = (label: string, active: boolean, onClick: () => unknown): unknown =>
    createElement('button', {
      className: `agnes-history-filter ${active ? 'active' : ''}`,
      onClick,
    }, label)

  /**
   * T2：一枚历史缩略图（单张与批次组头 / 组内成员共用）。
   *
   * 组头带 `×N` 角标，点一下展开（或收起）组内其余张并把动作条切到组头；
   * 展开后的成员再点只切换动作条，不收起 —— 连点几张比较时反复展开太吵。
   * @param h - 要展示的条目。
   * @param batchTotal - >1 表示这是批次组头，值为组内可见条数（渲染角标）。
   * @param member - 是否为展开后的组内成员（加个视觉标记，与组头区分）。
   */
  const historyThumb = (h: GenHistoryItem, batchTotal = 0, member = false): unknown => {
    const isHead = batchTotal > 1
    const bid = h.batchId
    return createElement('button', {
      // 组头按 batchId 取 key：成员会随筛选增减，按条目 id 取会让组头反复重挂
      key: isHead && bid ? `b:${bid}` : h.id,
      className: `agnes-history-thumb${openHistoryId === h.id ? ' active' : ''}`
        + `${isHead ? ' batch-head' : ''}${member ? ' batch-member' : ''}`,
      title: `${h.prompt.length > 80 ? h.prompt.slice(0, 80) + '…' : h.prompt}\n${historySummary(h)}`
        + (isHead ? '\n' + t('同批 {0} 张 — 点击展开 / 收起', [batchTotal]) : '')
        + (h.type === 'image' ? '\n' + t('双击放大查看') : ''),
      onClick: () => {
        if (isHead && bid) {
          setExpandedBatch(expandedBatch === bid ? null : bid)
          setOpenHistoryId(h.id)
          return
        }
        setOpenHistoryId(openHistoryId === h.id ? null : h.id)
      },
      // 1.5.0：历史缩略图双击直接进全屏查看器（单击仍是展开动作条）
      onDoubleClick: () => {
        if (h.type === 'image') openLightbox(h.mediaUrl || h.url)
      },
    },
      h.type === 'image'
        // T1：优先本地副本，厂商 URL 24h 过期；副本挂了 onError 回落
        ? createElement('img', {
            src: h.mediaUrl || h.url,
            alt: '',
            style: { width: '100%', height: '100%', objectFit: 'cover' },
            onError: imgFallback(h.mediaUrl ? h.url : undefined),
          })
        : createElement('span', { style: { fontSize: '18px' } }, '🎬'),
      h.starred === true ? createElement('span', { className: 'agnes-history-star' }, '★') : null,
      // ×N 角标压在左下角：右上角已经被收藏星占了
      isHead ? createElement('span', { className: 'agnes-batch-badge' }, `×${batchTotal}`) : null,
    )
  }

  /**
   * T2：把筛选后的历史排成「缩略图行」。
   *
   * 归组规则：**有 batchId 的才归组，没有的（单张生成、1.1.9 之前的存量）原样平铺**
   * —— 给老数据硬安一个批次，会让「第 1/1 张」这种没有信息量的标注到处都是。
   * 组的位置取组内最新一条的位置（列表是最新在前），组内其余条目不再单独出现。
   */
  const renderHistoryThumbs = (): unknown[] => {
    const out: unknown[] = []
    const seen = new Set<string>()
    for (const h of visibleHistory) {
      const bid = h.batchId
      if (!bid) { out.push(historyThumb(h)); continue }
      if (seen.has(bid)) continue
      seen.add(bid)
      const members = visibleHistory.filter((x: GenHistoryItem) => x.batchId === bid)
      out.push(historyThumb(members[0], members.length))
      if (expandedBatch === bid) {
        for (const m of members.slice(1)) out.push(historyThumb(m, 0, true))
      }
    }
    return out
  }

  return createElement('div', {
    className: 'agnes-body',
    // T3 懒挂载：切走后本页仍挂着，只把根节点藏起来（内联样式压过 .agnes-body 的 display:flex）
    style: inactive ? { display: 'none' } : undefined,
  },
    createElement('div', { className: 'agnes-center' },
      createElement('div', { className: 'agnes-preview-area', style: tab === 'storyboard' ? { alignItems: 'stretch', justifyContent: 'stretch' } : undefined },
        // 短剧页常驻（T3）：切走只隐藏，组件内部状态与轮询都留着
        dramaMounted
          ? createElement('div', {
              className: 'agnes-drama-slot',
              style: tab === 'storyboard'
                ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }
                : { display: 'none' },
            },
              createElement(DramaPanel, { textModels: TEXT_MODEL_OPTIONS, imageModels, videoModels }),
            )
          : null,
        tab === 'storyboard' ? null : (
          // ── 对比模式：两张叠放，滑杆擦除左边那张 ──
          compare !== null
            ? createElement('div', { className: 'agnes-compare' },
                // T1：历史侧优先本地副本（厂商 URL 24h 过期，对比会变两张破图）
                createElement('img', { src: compare[1], alt: 'B', className: 'agnes-compare-img', onError: imgFallback() }),
                // A 叠在 B 上方，用 clip-path 裁掉右侧。不能用「外层定宽 + overflow:hidden」：
                // 裁剪层一旦定宽，里面的图 max-width:100% 会跟着缩，两张图就变成并排而不是叠放
                // （2026-12-14 真机截图时发现）。clip-path 裁的是显示区域，不影响图的渲染尺寸。
                createElement('img', {
                  src: compare[0],
                  alt: 'A',
                  className: 'agnes-compare-img agnes-compare-top',
                  style: { clipPath: `inset(0 ${100 - compareSplit}% 0 0)` },
                  onError: imgFallback(),
                }),
                createElement('div', { className: 'agnes-compare-bar' },
                  createElement('span', { className: 'agnes-compare-tag' }, 'A'),
                  createElement('input', {
                    className: 'agnes-compare-range',
                    type: 'range',
                    min: 0,
                    max: 100,
                    value: compareSplit,
                    onChange: (e: Event) => setCompareSplit(Number((e.target as HTMLInputElement).value)),
                  }),
                  createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                    onClick: () => onCompareChange(null),
                  }, t('✕ 退出对比')),
                ),
              )
            : loading ? createElement('div', { className: 'agnes-skeleton' },
              createElement('div', { style: { fontSize: '24px' } }, '✨'),
              createElement('div', { className: 'agnes-skeleton-text' }, loadingText),
              /*
               * 只有视频有真实进度。图片没有 —— 之前这里用定时器每 500ms 加 8% 假装进度，
               * 5 秒就冲到 90% 再卡住，用户以为卡死。没有真实数据时，不确定进度条 + 秒表
               * 比一个编出来的百分比诚实。
               */
              progress > 0
                ? createElement('div', { className: 'agnes-progress-bar' },
                    createElement('div', { className: 'agnes-progress-fill', style: { width: `${progress}%` } }),
                  )
                : createElement('div', { className: 'agnes-progress-bar agnes-progress-indeterminate' },
                    createElement('div', { className: 'agnes-progress-fill' }),
                  ),
              createElement('div', { className: 'agnes-skeleton-meta' },
                t('已用 {0}', [formatMs(elapsedMs)]),
                medianMs !== null ? t(' · 同类中位 {0}', [formatMs(medianMs)]) : '',
              ),
            )
            // ── 批量出图 / 多模型 PK：大图定稿 + 下方待选小样（PK 时标模型名）──
            : (batch > 1 || isPk) && batchResults.length > 0
              ? createElement('div', { className: 'agnes-batch-view' },
                  createElement('div', { className: 'agnes-batch-main' },
                    result
                      ? createElement('img', {
                          src: result.url,
                          alt: t('选中结果'),
                          className: 'agnes-preview-img agnes-preview-zoomable',
                          title: t('点击放大查看'),
                          style: { maxWidth: '100%', maxHeight: '100%', cursor: 'zoom-in' },
                          // T1：本地副本 404 时回落厂商 URL，两边都挂就藏掉（不留破图）
                          onError: imgFallback(result.fallbackUrl),
                          // 1.5.0：点大图进全屏查看器（缩放 / 平移 / 双击复位 / 左右切换）
                          onClick: () => { openLightbox(result.url) },
                        })
                      : null,
                  ),
                  createElement('div', { className: 'agnes-batch-strip' },
                    ...batchResults.map((item, i) =>
                      createElement('button', {
                        // 不能用 url 当 key：固定种子 + 同提示词会得到完全相同的 URL，
                        // 两个同 key 的元素 React 只渲染一个（真机实测：2 张只显示 1 张）
                        key: `${i}:${item.url}`,
                        className: `agnes-batch-thumb${item.model ? ' agnes-batch-thumb-with-model' : ''} ${i === selectedBatchIndex ? 'active' : ''}`,
                        title: (item.model ? (imageModels[item.model] || item.model) + ' · ' : '')
                          + (item.seed !== null ? t('种子 {0}', [item.seed]) : t('第 {0} 张', [i + 1])),
                        onClick: () => onSelectBatchResult(i),
                      },
                        createElement('img', { src: item.url, alt: item.model ? (imageModels[item.model] || item.model) : t('第 {0} 张', [i + 1]) }),
                        item.model
                          ? createElement('span', { className: 'agnes-batch-thumb-index agnes-batch-thumb-model' }, imageModels[item.model] || item.model)
                          : createElement('span', { className: 'agnes-batch-thumb-index' }, `#${i + 1}`),
                      ),
                    ),
                    loading
                      ? createElement('div', { className: 'agnes-batch-pending' },
                          isPk
                            ? t('正在出下一个模型… {0}', [formatMs(elapsedMs)])
                            : t('正在出第 {0} 张… {1}', [batchResults.length + 1, formatMs(elapsedMs)]))
                      : null,
                  ),
                )
              : result ? createElement('div', { style: { textAlign: 'center', width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' } },
                result.type === 'image'
                  ? createElement('img', {
                      src: result.url,
                      alt: t('生成结果'),
                      className: 'agnes-preview-img agnes-preview-zoomable',
                      title: t('点击放大查看'),
                      style: { maxWidth: '100%', maxHeight: 'calc(100% - 40px)', cursor: 'zoom-in' },
                      // T1：从历史回看时 url 是本地副本，404 就回落厂商 URL
                      onError: imgFallback(result.fallbackUrl),
                      // 1.5.0：点大图进全屏查看器
                      onClick: () => { openLightbox(result.url) },
                    })
                  : createElement('video', {
                      src: result.url,
                      controls: true,
                      className: 'agnes-preview-video',
                      style: { maxWidth: '100%', maxHeight: 'calc(100% - 40px)' },
                      onError: imgFallback(result.fallbackUrl),
                    }),
                createElement('div', { style: { marginTop: '8px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' } },
                  createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                    onClick: () => onDownload(result.url, `agnes-${Date.now()}.${result.type === 'image' ? 'png' : 'mp4'}`),
                  }, t('下载')),
                  createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                    title: t('复制到剪贴板：有官方文件服务时复制图片（可粘贴为图），否则复制链接文本'),
                    onClick: () => { void copyImageViaFileActions(result.url) },
                  }, t('复制链接')),
                  // 视频 →「末帧续接下一段」（T5）：把这一段当新任务的首帧
                  result.type === 'video' ? createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                    title: t('把这一段设为下一段的首帧（当前直接用视频地址当帧源，真·抽帧需宿主 ffmpeg 配合）'),
                    onClick: () => onContinueVideo(result.url),
                  }, t('↻ 以此帧续接下一段')) : null,
                  // 只有图片能当参考图；视频结果是任务产物，不能回灌进 images 参数
                  result.type === 'image' ? createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                    title: refImages.includes(result.url) ? t('已在参考图里') : t('把它加入参考图，接着做下一张'),
                    onClick: () => {
                      if (!refImages.includes(result.url)) onRefImagesChange([...refImages, result.url])
                    },
                  }, refImages.includes(result.url) ? t('已加入参考图') : t('作为参考图')) : null,
                  // 和历史里最近一张不同的图对比：A/B 是判断「哪张能用」最快的办法
                  result.type === 'image' && history.some(h => h.type === 'image' && h.url !== result.url)
                    ? createElement('button', {
                        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                        title: t('和最近一张历史图叠起来对比'),
                        onClick: () => {
                          const other = history.find(h => h.type === 'image' && h.url !== result.url)
                          // T1：历史侧优先本地副本，厂商 URL 24h 过期后对比就废了
                          if (other) onCompareChange([result.url, other.mediaUrl || other.url])
                        },
                      }, t('⇄ 对比最近一张')) : null,
                ),
                result.type === 'image' && lastDurationMs !== null
                  ? createElement('div', { className: 'agnes-hint' },
                      t('用时 {0}', [formatMs(lastDurationMs)]),
                      medianMs !== null ? t(' · 同类中位 {0}', [formatMs(medianMs)]) : '',
                    )
                  : null,
              )
              : createElement('div', { className: 'agnes-empty' },
                  createElement('div', {
                    className: 'agnes-empty-icon',
                    dangerouslySetInnerHTML: {
                      __html: iconSvg(tab === 'image' ? 'image' : tab === 'video' ? 'video' : 'novel', 22),
                    },
                  }),
                  createElement('div', { className: 'agnes-empty-title' },
                    tab === 'image' ? t('AI 生图') : tab === 'video' ? t('AI 生视频') : t('短剧工作台'),
                  ),
                  createElement('div', { className: 'agnes-empty-desc' },
                    tab === 'image' ? t('在右侧输入提示词，选择模型和尺寸，点击生成') :
                    tab === 'video' ? t('在右侧输入提示词，选择模型和模式，描述想要的视频内容') :
                    t('在「短剧」标签页中开始创作'),
                  ),
                )
        ),
      ),

      // 展示区底部：次要动作与状态（生成与参数开关在 dock 上）
      // 只在生图/生视频页显示：短剧等页签有自己的工作台，底下再挂一条
      // 生图的预览动作与历史会让人以为「这张图是这个页面生成的」。
      isMedia && (result || loading || project || notice || error)
        ? createElement('div', { className: 'agnes-action-bar' },
        (isMedia && project) ? createElement('button', {
          className: 'agnes-btn agnes-btn-secondary',
          disabled: loading,
          onClick: onBatchGenerate,
        }, t('批量生成所有场景')) : null,
        result ? createElement('button', {
          className: 'agnes-btn agnes-btn-ghost',
          onClick: onClearResult,
        }, t('✕ 清除预览')) : null,
        loading ? createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          onClick: onCancel,
          title: t('停止等待（平台侧任务可能仍在生成）'),
        }, t('停止')) : null,
        notice ? createElement('div', {
          style: { marginLeft: 'auto', fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)' },
        }, notice) : null,
        error ? createElement('div', {
          style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px', maxWidth: '60%' },
        },
          createElement('span', { style: { fontSize: '12px', color: '#ff6b6b', overflow: 'hidden', textOverflow: 'ellipsis' } }, error),
          // 只说「失败了」没法排查：给一份脱敏诊断，用户可以整段贴出来
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            title: t('复制一份脱敏的故障信息（不含 Key）'),
            onClick: onCopyDiag,
          }, t('复制诊断')),
        ) : null,
      ) : null,

      // ── 生成历史：搜索筛选行 + 缩略图条 + 点开后的动作菜单 ──
      isMedia && history.length > 0 ? createElement('div', { className: 'agnes-history' },
        /*
         * T3：一行搜索 + 四个筛选 chip。刻意压成一行 —— 面板是浮层、底部历史条
         * 是常驻元素，多占一行就会把预览区和右栏参数区一起往上顶。
         * 放在缩略图条**之前**：先决定「看哪些」，再看缩略图。
         */
        createElement('div', { className: 'agnes-history-search' },
          createElement('input', {
            className: 'agnes-history-search-input',
            type: 'search',
            placeholder: t('搜索提示词 / 模型'),
            value: historyQuery,
            onChange: (e: Event) => setHistoryQuery((e.target as HTMLInputElement).value),
          }),
          createElement('span', { className: 'agnes-history-filters' },
            filterChip(t('全部'), historyType === 'all', () => setHistoryType('all')),
            filterChip(t('仅图片'), historyType === 'image', () => setHistoryType('image')),
            filterChip(t('仅视频'), historyType === 'video', () => setHistoryType('video')),
            filterChip(historyStarredOnly ? t('★ 仅收藏中') : t('★ 仅收藏'), historyStarredOnly, () => setHistoryStarredOnly(!historyStarredOnly)),
          ),
        ),
        createElement('div', { className: 'agnes-history-strip' },
          // T2：同 batchId 归成一组（组头 + ×N 角标），无 batchId 的照旧平铺
          ...renderHistoryThumbs(),
        ),
        // 筛选后一条不剩时给一句人话：留白会让用户以为历史被清空了
        visibleHistory.length === 0
          ? createElement('div', { className: 'agnes-history-empty' }, t('没有匹配的历史'))
          : null,
        /*
         * 动作菜单：一根 46px 的缩略图塞不下六个动作，所以「点一下选中、下面出动作条」。
         * 这是 InvokeAI 图库右键菜单的同款语义（Reuse / Use prompt / Use seed /
         * Use as reference），只是换成点击而不是右键 —— 浮层面板里右键容易被外壳吃掉。
         */
        (() => {
          // 在**过滤后**的列表里找：被筛选藏起来的那条不该还留着动作条
          const active = visibleHistory.find(h => h.id === openHistoryId)
          if (!active) return null
          const other = active.type === 'image'
            ? visibleHistory.find(h => h.id !== active.id && h.type === 'image')
            : undefined
          const summary = historySummary(active)
          /*
           * T2：组级信息与组级动作。
           *
           * 组用**筛选后**的 visibleHistory 算，和缩略图行保持一致 —— 被筛选藏起来
           * 的成员不该被算进「第 i/N 张」，否则角标 4、meta 却写 1/6，两处对不上。
           * 没有 batchId（单张 / 1.1.9 之前的存量）时 grp 为空，下面全部走平铺原样。
           */
          const grp: GenHistoryItem[] = active.batchId
            ? visibleHistory.filter((x: GenHistoryItem) => x.batchId === active.batchId)
            : []
          const grouped = grp.length > 1
          const grpIdx = grouped ? grp.findIndex((x: GenHistoryItem) => x.id === active.id) + 1 : 0
          const allStarred = grouped && grp.every((m: GenHistoryItem) => m.starred === true)
          /** 组里能当参考图的（视频不算）；去重交给 refImages.includes 判断。 */
          const refTargets = grouped
            ? grp.filter((m: GenHistoryItem) => m.type === 'image').map((m: GenHistoryItem) => m.url)
            : []
          const refMissing = refTargets.filter((u: string) => !refImages.includes(u)).length
          /**
           * 本组耗时（粗略）：中位单次耗时 × 组内累计跑次。
           *
           * 样本不足时 medianDuration 返回 null —— 退回各条实测 durationMs 之和；
           * 两者都没有就不显示（**绝不编费用**：没有单价就没有「多少钱」这一说）。
           */
          const groupTime = (() => {
            if (!grouped) return ''
            const runs = grp.reduce((s: number, m: GenHistoryItem) => s + (m.runs ?? 1), 0)
            const median = medianDuration(active.type, active.model)
            const ms = median !== null
              ? median * runs
              : grp.reduce((s: number, m: GenHistoryItem) => s + (m.durationMs ?? 0), 0)
            return ms > 0 ? t(' · 累计约 {0}', [formatMs(ms)]) : ''
          })()
          return createElement('div', { className: 'agnes-history-actions' },
            createElement('span', { className: 'agnes-history-meta' },
              active.type === 'image' ? t('图片') : t('视频'),
              summary ? ` · ${summary}` : '',
              // T2：组头 meta —— 第几张 / 共几张 / 这组参数跑过几次
              grouped ? t(' · 第 {0}/{1} 张', [grpIdx, grp.length]) : '',
              grouped ? t(' · 已跑 {0} 次', [active.runs ?? 1]) : '',
              // T2：平铺条目保留 1.1.9 的「已跑 N 次」；组内已由上一行说明，不重复
              !grouped && (active.runs ?? 1) > 1 ? t(' · 重复参数 · 已跑 {0} 次', [active.runs]) : '',
              groupTime,
            ),
            // ── 组级动作：一组一次，省掉逐张点 ──
            refTargets.length > 0 ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('把这一批 {0} 张图一起加进参考图', [refTargets.length]),
              onClick: () => {
                if (refMissing === 0) return
                onRefImagesChange([
                  ...refImages,
                  ...refTargets.filter((u: string) => !refImages.includes(u)),
                ])
              },
            }, refMissing === 0 ? t('整组已在参考图') : t('整组作参考图（+{0}）', [refMissing])) : null,
            grouped ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: allStarred ? t('把这一批全部取消收藏') : t('把这一批全部收藏'),
              onClick: () => {
                // 逐条走 onStarHistory：它内部重读 localStorage，连续调用不会互相覆盖
                for (const m of grp) {
                  if (allStarred ? m.starred === true : m.starred !== true) onStarHistory(m.id)
                }
              },
            }, allStarred ? t('★ 整组取消收藏') : t('★ 整组收藏')) : null,
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              title: t('把这条的提示词、模型、尺寸、种子全部回填'),
              onClick: () => onApplyHistory(active, 'all'),
            }, t('↺ 回填参数')),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => onApplyHistory(active, 'prompt'),
            }, t('只用提示词')),
            typeof active.seed === 'number' ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => onApplyHistory(active, 'seed'),
            }, t('复用种子 {0}', [active.seed])) : null,
            // 1.5.0：全屏查看这张图（滚轮缩放 / 拖动平移 / 左右切换）
            active.type === 'image' ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('全屏查看这张图（滚轮缩放 / 拖动平移）'),
              onClick: () => openLightbox(active.mediaUrl || active.url),
            }, t('放大')) : null,
            other ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              // T1：两侧都优先本地副本，厂商 URL 过期后对比就是两张破图
              onClick: () => onCompareChange([active.mediaUrl || active.url, other.mediaUrl || other.url]),
            }, t('⇄ 对比')) : null,
            // InvokeAI 图库把「Use as reference image」做成一级动作：看到满意的图，
            // 下一个动作往往就是拿它改写，而不是重新描述一遍。
            active.type === 'image' ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('把这张图加进参考图，用来改图或做图生视频'),
              onClick: () => {
                if (!refImages.includes(active.url)) onRefImagesChange([...refImages, active.url])
              },
            }, refImages.includes(active.url) ? t('已在参考图') : t('作为参考图')) : null,
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => onShowHistory(active),
            }, t('回看')),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => onStarHistory(active.id),
            }, active.starred === true ? t('★ 取消收藏') : t('☆ 收藏')),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => onDeleteHistory(active.id),
            }, t('删除')),
          )
        })(),
      ) : null,
    ),

    // ═══ 右栏 —— 仅 image / video；收起后让预览占满 ═══
    isMedia && paramsOpen
      ? createElement('div', { className: 'agnes-right' },
          createElement('div', { className: 'agnes-right-scroll' },

        /*
         * 预设行（T2）：参数栏最上面一排 chip。
         *
         * 复用提示词历史的 chip 样式（同一排视觉语言，也少一套 CSS）；
         * 「存为预设」就地展开一个输入框而不是弹模态 —— 浮层面板里多一层
         * 模态只会挡住参数区。
         */
        isMedia ? createElement('div', { className: 'agnes-prompt-history agnes-preset-row' },
          createElement('span', { className: 'agnes-hint', style: { marginTop: 0 } }, t('预设：')),
          ...visiblePresets.map((p: StudioPreset) =>
            createElement('span', { key: p.id, className: 'agnes-prompt-chip' },
              createElement('button', {
                className: 'agnes-prompt-chip-main',
                title: presetSummary(p),
                onClick: () => { onApplyPreset(p) },
              }, p.name),
              createElement('button', {
                className: 'agnes-prompt-chip-star',
                title: t('删除预设「{0}」（内置的也能删，删了不再回来）', [p.name]),
                onClick: () => { onDeletePreset(p.id) },
              }, '✕'),
            ),
          ),
          presetDraftOpen
            ? createElement('span', { className: 'agnes-preset-save' },
                createElement('input', {
                  className: 'agnes-seed-input',
                  value: presetDraft,
                  placeholder: t('预设名'),
                  'aria-label': t('预设名'),
                  autoFocus: true,
                  onChange: (e: Event) => setPresetDraft((e.target as HTMLInputElement).value),
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'Enter') { onSavePreset(presetDraft); setPresetDraft(''); setPresetDraftOpen(false) }
                    if (e.key === 'Escape') { setPresetDraft(''); setPresetDraftOpen(false) }
                  },
                }),
                createElement('button', {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
                  onClick: () => { onSavePreset(presetDraft); setPresetDraft(''); setPresetDraftOpen(false) },
                }, t('存')),
                createElement('button', {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  onClick: () => { setPresetDraft(''); setPresetDraftOpen(false) },
                }, '×'),
              )
            : createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                title: t('把当前的模型 / 尺寸 / 比例（视频还含模式与时长）存成一个名字'),
                onClick: () => { setPresetDraftOpen(true); setPresetDraft('') },
              }, t('＋ 存为预设')),
          // 1.4.0 D2：配方（提示词模板 + 参数；存 / 套用 / 导入导出，套用不自动生成）
          createElement(RecipeActions, {
            kind: tab === 'video' ? 'video' : 'image',
            prompt,
            params: tab === 'video'
              ? {
                  model: selectedVideoModel,
                  size: videoResolution,
                  ratio: videoAspectRatio,
                  mode: videoMode,
                  seconds: videoDuration,
                  ...(typeof seed === 'number' ? { seed } : {}),
                }
              : {
                  model: selectedImageModel,
                  size: imageSize,
                  ratio: imageRatio,
                  ...(typeof seed === 'number' ? { seed } : {}),
                },
            onApply: applyRecipe,
          }),
        ) : null,

        isMedia ? createElement('div', { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('提示词')),
          createElement('textarea', {
            className: 'agnes-textarea',
            value: prompt,
            onChange: (e: Event) => onPromptChange((e.target as HTMLTextAreaElement).value),
            placeholder: tab === 'image'
              ? t('描述你想要生成的图片...\n\n例如：赛博朋克城市街道，雨夜，霓虹灯倒映在湿漉漉的地面，低角度镜头，电影级光照')
              : t('描述你想要生成的视频...\n\n例如：雨后的未来城市街道，霓虹灯倒映在地面，一辆银色跑车缓慢驶过，电影级运镜'),
            rows: 5,
          }),
          // 本地 ComfyUI（实验性）：所有本地模型都提示实验性；SD1.5 等 CLIP 模型另提示只认英文。
          tab === 'image' && selectedImageModel.startsWith('comfyui:')
            ? createElement('div', {
                className: 'agnes-hint', 'data-agnes-local-experimental-hint': '',
                'data-agnes-local-english-hint': selectedImageModel !== 'comfyui:local-flux2-klein-4b' ? '' : undefined,
                style: { marginTop: '4px' },
              },
              t('本地生图（ComfyUI）为实验性功能，效果与速度取决于本机硬件；未来会继续探索更多本地化实验。'),
              selectedImageModel !== 'comfyui:local-flux2-klein-4b'
                ? t('SD1.5 等本地模型的文本编码器只认英文，中文提示词会出乱码或跑偏，请改用英文描述；FLUX.2 Klein 4B 与云端模型支持中文。')
                : '')
            : null,
          // 1.4.0 D4：提示词里的 {{变量}} → 变量面板（填值；CSV 批量的同名列优先）
          promptVariables.length > 0
            ? createElement('div', {
                style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '8px' },
              },
                createElement('div', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
                  t('变量（提示词里的 {{变量}} 在这里填值；CSV 批量时同名列优先）')),
                ...promptVariables.map((name: string) =>
                  createElement('label', {
                    key: name,
                    style: { display: 'flex', alignItems: 'center', gap: '6px' },
                  },
                    createElement('span', {
                      title: name,
                      style: { flex: '0 0 92px', fontSize: '11px', color: 'var(--ag-text-2, #c3cbe0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    }, `{{${name}}}`),
                    createElement('input', {
                      className: 'agnes-seed-input',
                      value: variableValues[name] ?? '',
                      placeholder: name,
                      'aria-label': t('变量 {0}', [name]),
                      onChange: (e: Event) => {
                        const value = (e.target as HTMLInputElement).value
                        setVariableValues((prev: Record<string, string>) => ({ ...prev, [name]: value }))
                      },
                    }),
                  ),
                ),
              )
            : null,
          createElement('div', {
            style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '8px' },
          },
            createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } }, t('试试：')),
            ...PROMPT_EXAMPLES[tab === 'video' ? 'video' : 'image'].map(ex =>
              createElement('button', {
                key: ex.short,
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                title: ex.text,
                onClick: () => onPromptChange(ex.text),
              }, t(ex.short)),
            ),
            // 1.4.0 D4：CSV 批量（一行一个任务，保留列覆盖参数，其余列填 {{变量}}）
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('上传 CSV：一行一个任务；保留列 _model / _size / _ratio / _seed / _seconds / _mode / _file，其余列填充 {{变量}}'),
              onClick: openCsvPicker,
            }, t('CSV 批量')),
          ),
          csvMessage !== ''
            ? createElement('div', { style: { ...HINT_STYLE, color: 'var(--ag-accent, #6aa3ff)' } }, csvMessage)
            : null,
          /*
           * 示例解决「第一次写什么」，解决不了「上次那句写得不错，叫什么来着」。
           * 社区前端（InvokeAI Prompt history / A1111 Styles）是同一需求的两半：
           * 流水 + 收藏。这里合成一排，★ 的永远排前面。
           */
          promptHistory.length > 0 ? createElement('div', { className: 'agnes-prompt-history' },
            createElement('span', { className: 'agnes-hint', style: { marginBottom: 0 } }, t('最近：')),
            ...promptHistory.slice(0, 6).map(p =>
              createElement('span', { key: p.text, className: 'agnes-prompt-chip' },
                createElement('button', {
                  className: 'agnes-prompt-chip-main',
                  title: p.text,
                  onClick: () => onUsePrompt(p.text),
                }, (p.starred === true ? '★ ' : '') + (p.text.length > 14 ? `${p.text.slice(0, 14)}…` : p.text)),
                createElement('button', {
                  className: 'agnes-prompt-chip-star',
                  title: p.starred === true ? t('取消收藏') : t('收藏这句'),
                  onClick: () => onStarPrompt(p.text),
                }, p.starred === true ? '★' : '☆'),
              ),
            ),
          ) : null,
        ) : null,

        isMedia && currentScene ? createElement('div', { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('场景 {0} 提示词', [selectedScene + 1])),
          createElement('textarea', {
            className: 'agnes-textarea',
            value: currentScene.prompt,
            onChange: (e: Event) => onUpdateScenePrompt(selectedScene, (e.target as HTMLTextAreaElement).value),
            onBlur: onSaveScenePrompt,
            placeholder: t('为场景 {0} 编写提示词...', [selectedScene + 1]),
            rows: 4,
          }),
          createElement('div', { style: { marginTop: '8px', display: 'flex', gap: '6px' } },
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
              disabled: loading || !currentScene.prompt.trim(),
              onClick: () => onGenerateSceneImage(selectedScene),
              style: { flex: 1 },
            }, t('生成此场景')),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => { if (selectedScene > 0) onSelectScene(selectedScene - 1) },
              disabled: selectedScene === 0,
            }, '←'),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              onClick: () => { if (project && selectedScene < project.scenes.length - 1) onSelectScene(selectedScene + 1) },
              disabled: !project || selectedScene >= project.scenes.length - 1,
            }, '→'),
          ),
        ) : null,

        isMedia ? createElement(ModelSelector, {
          kind: tab as 'image' | 'video',
          models: tab === 'image' ? imageModels : videoModels,
          value: tab === 'image' ? selectedImageModel : selectedVideoModel,
          imageSize,
          onValueChange: tab === 'image' ? onSelectImageModel : onSelectVideoModel,
          onSizesChange: onAvailableSizesChange,
          onImageSizeChange: onImageSizeChange,
        }) : null,
        // 1.6.0：多模型同屏 PK —— 同一个提示词串行跑多个图片模型，结果并排对比
        tab === 'image' && typeof onCompareModelsChange === 'function'
          ? createElement('div', { className: 'agnes-section agnes-pk-section' },
              createElement('div', { className: 'agnes-section-title' }, t('多模型同屏 PK（最多 4 个）')),
              createElement('div', { className: 'agnes-pk-chips' },
                ...Object.entries(imageModels).map(([id, name]) =>
                  createElement('button', {
                    key: id,
                    type: 'button',
                    className: `agnes-pk-chip${pkModels.includes(id) ? ' active' : ''}`,
                    title: t('同一个提示词并行对比多个模型的出图'),
                    onClick: () => {
                      const next = pkModels.includes(id)
                        ? pkModels.filter((m: string) => m !== id)
                        : pkModels.length >= 4 ? pkModels : [...pkModels, id]
                      onCompareModelsChange(next)
                    },
                  }, t(name)),
                ),
              ),
              createElement('div', { className: 'agnes-hint', style: { marginTop: '4px' } },
                isPk
                  ? t('已选 {0} 个模型：每个模型出 1 张（同一提示词与种子），结果在预览区同屏对比', [pkModels.length])
                  : t('选 2–4 个模型后点「生成」，一次跑完同屏对比')),
            )
          : null,
        tab === 'image' ? createElement(SizeSelector, {
          sizes: availableImageSizes,
          size: imageSize,
          onSizeChange: onImageSizeChange,
          ratio: imageRatio,
          onRatioChange: onImageRatioChange,
        }) : null,
        tab === 'video' ? createElement(VideoModeSelector, {
          mode: videoMode,
          onModeChange: onVideoModeChange,
          firstFrame,
          lastFrame,
          onUploadFrame: onUploadFrame,
          resolution: videoResolution,
          onResolutionChange: onVideoResolutionChange,
          aspectRatio: videoAspectRatio,
          onAspectRatioChange: onVideoAspectRatioChange,
          duration: videoDuration,
          onDurationChange: onVideoDurationChange,
          // 1.4.0 E1：panel 的原有校验 + 模型能力表校验（时长 / 分辨率 / 模式 / 参考图数量）
          blockReason: capabilityBlockReason,
          // 运镜：追加而不是替换，且同一句只加一次（连点不会堆一排重复描述）
          onAppendPrompt: (text: string) => {
            if (prompt.includes(text)) return
            const base = prompt.trim()
            onPromptChange(base ? `${base}，${text}` : text)
          },
        }) : null,
        // 1.4.0 E1：原生音频开关只在模型声明支持时出现（当前宿主请求尚未透传 audio 字段，UI 先记录偏好）
        audioSupported ? createElement('div', { className: 'agnes-section', style: { paddingTop: 0, paddingBottom: 0 } },
          createElement('label', {
            style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--ag-text-2, #c3cbe0)', cursor: 'pointer' },
            title: t('该模型支持原生音频（视频自带音轨）'),
          },
            createElement('input', {
              type: 'checkbox',
              checked: nativeAudio,
              onChange: (e: Event) => setNativeAudio((e.target as HTMLInputElement).checked),
            }),
            t('原生音频（模型自带音轨）'),
          ),
          nativeAudio
            ? createElement('div', { style: { ...HINT_STYLE, marginTop: '4px' } },
                t('已开启：生成请求会带上原生音频参数（仅模型支持时生效）。'))
            : null,
        ) : null,
        isMedia ? createElement('div', { className: 'agnes-divider' }) : null,

        // ── 种子：图片和视频都吃 seed，放在同一位置，用户不用换页找 ──
        isMedia ? createElement(SeedSelector, {
          mode: seedMode,
          onModeChange: onSeedModeChange,
          seed,
          onSeedChange,
          lastSeed,
          batch: tab === 'image' ? batch : 1,
          model: tab === 'video' ? selectedVideoModel : selectedImageModel,
        }) : null,
        tab === 'image' ? createElement(BatchSelector, {
          batch,
          onBatchChange,
        }) : null,

        isMedia ? createElement('div', { className: 'agnes-divider' }) : null,

        // 1.7.0：角色卡（人物提示词 + 参考图），选一张即套用
        isMedia ? createElement('div', { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('角色卡')),
          createElement('select', {
            className: 'agnes-char-apply-select',
            value: '',
            'aria-label': t('套用角色卡'),
            disabled: characters.length === 0,
            title: characters.length === 0
              ? t('还没有角色卡：到「更多 → 角色卡」新建')
              : t('选择一张角色卡，把它的提示词与参考图套用到当前设置'),
            onChange: (e: Event) => {
              const select = e.target as HTMLSelectElement
              const id = select.value
              select.value = ''
              if (id !== '') applyCharacter(id)
            },
          },
            createElement('option', { value: '' },
              characters.length === 0
                ? t('还没有角色卡（到「更多 → 角色卡」新建）')
                : t('选择一个角色并套用…')),
            ...characters.map(c => createElement('option', { key: c.id, value: c.id },
              c.refImages.length > 0 ? t('{0}（{1} 张参考图）', [c.name, c.refImages.length]) : c.name)),
          ),
          charNotice !== ''
            ? createElement('div', { style: HINT_STYLE, className: 'agnes-char-apply-note', role: 'status' }, charNotice)
            : null,
        ) : null,

        isMedia ? createElement('div', { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('参考图片')),
          createElement('div', {
            className: 'agnes-ref-chips',
            // 支持把图片直接拖进来（与点「+」选文件等效）
            onDragOver: (e: Event) => { e.preventDefault() },
            onDrop: (e: Event) => {
              e.preventDefault()
              const files = Array.from((e as DragEvent).dataTransfer?.files ?? [])
              if (files.length === 0) return
              void (async () => {
                const urls = await readImageFiles(files)
                if (urls.length > 0) onRefImagesChange([...refImages, ...urls])
              })()
            },
          },
            ...refImages.map((url, i) =>
              createElement('div', { key: i, className: 'agnes-ref-chip' },
                createElement('img', { src: url, alt: t('参考 {0}', [i + 1]) }),
                createElement('button', {
                  className: 'agnes-ref-chip-remove',
                  onClick: () => onRefImagesChange(refImages.filter((_, j) => j !== i)),
                }, '×'),
              ),
            ),
            createElement('button', {
              className: 'agnes-ref-chip-add',
              onClick: () => {
                const input = document.createElement('input')
                input.type = 'file'
                input.accept = 'image/*'
                input.multiple = true
                input.onchange = (e) => {
                  const files = Array.from((e.target as HTMLInputElement).files ?? [])
                  if (files.length === 0) return
                  void (async () => {
                    const urls = await readImageFiles(files)
                    if (urls.length > 0) onRefImagesChange([...refImages, ...urls])
                  })()
                }
                input.click()
              },
            }, '+'),
          ),
          refImages.length > 0
            ? createElement('div', { style: HINT_STYLE }, t('{0} 张参考图', [refImages.length]))
            : createElement('div', { style: HINT_STYLE },
                tab === 'video' && videoMode === 'keyframe' ? t('纯文生视频模式（或上传首尾帧）') : t('无参考图（纯文生模式）')),
        ) : null,

          ),
        )
      : null,
    // 1.5.0：全屏图片查看器（挂在页面根内，绝对定位盖住整页，不逃出浮层）
    lightboxIndex >= 0 && lightboxImages.length > 0
      ? createElement(ImageLightbox, {
          items: lightboxImages,
          index: lightboxIndex,
          onIndexChange: setLightboxIndex,
          onClose: () => { setLightboxIndex(-1) },
        })
      : null,
    // 1.4.0 D4：CSV 批量确认弹窗（预览行数 × 张数、坏行列表、确认后逐行入队）
    csvDialog !== null
      ? createElement(CsvBatchDialog, {
          fileName: csvDialog.name,
          csvText: csvDialog.text,
          ctx: buildCsvContext(),
          onClose: () => setCsvDialog(null),
          onEnqueued: (message: string) => setCsvMessage(message),
        })
      : null,
  )
}
