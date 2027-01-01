/**
 * Agnes Creative Studio — Main Panel Component
 *
 * Multi-vendor AI creative studio panel supporting image, video, storyboard,
 * and settings tabs. Uses plain React.createElement (no JSX). React is
 * resolved from DSH's client module loader.
 */

import { React, shellRequire, useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'
import { t, useI18n } from './i18n.ts'

import { injectStyles } from './styles.ts'
import { generateImage, generateVideo, pollVideoStatus, fetchKeyStatus, fetchModels, generateProjectId, saveProject, listProjects, deleteProject, getCustomModels, addCustomModel, removeCustomModel, IMAGE_MODEL_OPTIONS, VIDEO_MODEL_OPTIONS, TEXT_MODEL_OPTIONS, type KeyStatus, type StudioProject, type CustomModel, type GenHistoryItem, listHistory, pushHistory, attachHistoryMedia, toggleHistoryStar, removeHistoryItem, medianDuration, listPromptHistory, pushPromptHistory, togglePromptStar, readSeedMode, writeSeedMode, readLastSeed, writeLastSeed, randomSeed, PLUGIN_VERSION, type PromptHistoryItem, type SeedMode, getImageSizeOptions, listPresets, pushPreset, removePreset, listOpenTimes, pushOpenTime, type StudioPreset } from './studio.ts'
import { queue, type JobRecord, type JobControl, type JobOutcome, type ImageJobParams, type VideoJobParams } from './queue.ts'
import { parseScript, isSupportedScript } from './import.ts'
import { PromptExpertPanel } from './prompt-expert-panel.tsx'
import { AnchorPanel } from './anchor-panel.tsx'
import { CanvasPanel } from './canvas-panel.tsx'
import { CoverPanel } from './cover-panel.tsx'
import { SettingsTab, AddModelModal, TaskNotifyCard } from './settings-tab.tsx'
import { ModelConfigPanel } from './model-config-panel.tsx'
import { PanelTitlebar, KeyGuide, NavRail, MODULES } from './panel-chrome.tsx'
import { supportsNativeAudio, validateVideoParams } from '../model-capabilities.ts'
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
import { CharactersPanel } from './characters-panel.tsx'
import { WechatPanel } from './wechat-panel.tsx'
import { VptPanel } from './vpt-panel.tsx'
import { MediaLibraryPanel } from './media-library-panel.tsx'
import { downloadViaFileActions, copyTextToClipboard } from './file-actions'
import { subscribePanelPage, subscribePanelSeed, takePanelSeed, type PanelSeed } from './nav-bus.ts'
import { startSessionWithPrompt } from './workspace-sender.ts'
import { CommandPalette } from './command-palette.tsx'
import { OnboardingChecklist } from './onboarding.tsx'
import { getColorScheme, subscribeColorScheme, type ColorScheme } from './theme-store.ts'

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
  // 1.7.0：角色卡
  | 'characters'
  // 1.2.0 · T1：跨页产物总览（产物库）
  | 'library'

/** 合法页签（导航 MODULES + 历史遗留的 models 页）。外部入口传进来的 id 先校验。 */
const KNOWN_TABS: ReadonlySet<string> = new Set<string>([
  ...MODULES.map((m: { id: string }) => m.id),
  'models',
])

function isKnownTab(id: string): boolean {
  return KNOWN_TABS.has(id)
}



/** True when an error message means "no/invalid API key" rather than a build error. */
function looksLikeKeyProblem(message: string): boolean {
  // 只认宿主现在真正会给出的措辞：`未配置` / 401。以前靠 `agnes-api-key`
  // 这个连字符 ref 名判断，宿主改成 `AGNES_API_KEY` 后那条永远匹配不上（issue #3）。
  return message.includes('未配置')
    || /\b401\b/.test(message)
    || /invalid api key|api key is invalid|unauthorized|no api key/i.test(message)
}

// ═════════════════════════════════════════════════════════════════════════
// ── 页签懒挂载 / 页级错误边界 / 队列徽标（1.1.8 · T1 · T3）─────────────────
// ═════════════════════════════════════════════════════════════════════════

/**
 * 页签 → 页面槽位。
 *
 * 生图 / 生视频 / 短剧共用同一个工作区实例（ImageVideoWorkspace 吃 tab prop），
 * 拆成三个槽只会多两份 DOM 与两份内部状态；「模型」与「设置」历史上渲染的是
 * 同一个面板，挂两份等于把配置页的状态复制一遍。
 * @param tab - 页签 id。
 * @returns 页面槽位 id。
 */
function pageOfTab(tab: TabType): string {
  if (tab === 'image' || tab === 'video' || tab === 'storyboard') return 'workspace'
  if (tab === 'models') return 'settings'
  return tab
}

/**
 * 队列列表里的一行摘要。
 *
 * 提示词原样塞进去会把徽标撑爆，所以截断；批量任务带上 ×N，
 * 用户一眼能看出「这一个任务里有几张」。
 * @param prompt - 提示词正文。
 * @param batch - 本任务张数。
 * @returns 摘要文本。
 */
function jobLabel(prompt: string, batch: number): string {
  const head = prompt.length > 18 ? `${prompt.slice(0, 18)}…` : (prompt || t('（空提示词）'))
  return batch > 1 ? `${head} ×${batch}` : head
}

/**
 * 1.4.0 D5：当前统一项目 id（产物库项目栏写入 localStorage `agnes-current-project`）。
 * 「全部项目」「未归档」或读不到时返回 undefined —— 队列/历史不记 projectId。
 */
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

/**
 * 单调时间源（毫秒）。
 *
 * 用 performance.now 而不是 Date.now：埋点量的是「挂载 → 首帧」这种亚秒级
 * 间隔，Date.now 的精度在部分浏览器上只有 16ms 起步，量出来全是整数抖动。
 * 没有 performance 的环境退回 Date.now，绝不让埋点把面板搞崩。
 */
function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

/**
 * 下一帧（或兜底 60ms 后）执行一次，返回取消函数。
 *
 * 双 rAF 是「浏览器已经画完这一帧」的常用近似：单 rAF 回调仍在绘制前，
 * 量到的不是首帧。
 * @param cb - 到点要跑的回调。
 * @returns 取消函数。
 */
function afterNextFrame(cb: () => void): () => void {
  if (typeof requestAnimationFrame !== 'function') {
    const timer = setTimeout(cb, 60)
    return () => { clearTimeout(timer) }
  }
  let inner = 0
  const outer = requestAnimationFrame(() => {
    inner = requestAnimationFrame(cb)
  })
  return () => {
    cancelAnimationFrame(outer)
    if (inner !== 0) cancelAnimationFrame(inner)
  }
}

/** 崩溃兜底卡：真实错误边界与退化分支共用同一套文案与动作。 */
function pageCrashCard(page: string, error: unknown, onReload: () => void): unknown {
  const err = error instanceof Error ? error : new Error(String(error))
  return createElement('div', { className: 'agnes-page-crash', 'data-ag-page-crash': page },
    createElement('div', { className: 'agnes-page-crash-title' }, t('「{0}」页崩了', [page])),
    createElement('div', { className: 'agnes-page-crash-msg' }, (err.message || String(error)).slice(0, 400)),
    createElement('div', { className: 'agnes-page-crash-actions' },
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
        title: t('复制一份脱敏的故障信息（不含 Key）'),
        onClick: () => {
          const lines = [
            t('插件：dsh-agnes-studio v{0}', [PLUGIN_VERSION]),
            t('页签：{0}', [page]),
            t('错误：{0}', [err.message]),
            t('堆栈：{0}', [(err.stack ?? '').slice(0, 600)]),
            t('时间：{0}', [new Date().toISOString()]),
            t('UA：{0}', [navigator.userAgent]),
          ]
          void copyTextToClipboard(lines.join('\n'))
        },
      }, t('复制诊断')),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
        onClick: onReload,
      }, t('仅重载此页')),
    ),
    createElement('div', { className: 'agnes-page-crash-hint' }, t('只有这一页受影响，其它页签照常可用。')),
  )
}

/** 退化分支：拿不到 class 组件时的透传（抓不到子树异常，见交付说明）。 */
function pagePassthrough(props: { children?: unknown }): unknown {
  return props.children ?? null
}

/** 边界类的缓存（惰性构造：模块加载期绝不能碰 React.Component）。 */
let boundaryCache: any = null
let boundaryResolved = false

/**
 * 页级错误边界。
 *
 * 为什么必须是 class：React 的错误边界**只有类组件**能实现
 * （static getDerivedStateFromError / componentDidCatch），函数组件没有等价物。
 * react-shim 没导出这两个东西，但它导出的 `React` 就是壳里的真 React ——
 * 所以运行时只要 `React.Component` 存在，就地继承一个类即可。
 *
 * 拿不到 Component（smoke 的 React 桩就没有）时返回 null，调用方退化成
 * 透传组件 + panel 里包住 createElement 的 try/catch。那条路只能兜住
 * 「构建期」错误，抓不到子组件 render 里抛的错 —— 局限写在交付说明里。
 */
function pageBoundary(): any {
  if (boundaryResolved) return boundaryCache
  boundaryResolved = true
  const Base: any = (React as any)?.Component
  if (typeof Base !== 'function') {
    boundaryCache = null
    return null
  }
  try {
    boundaryCache = class PageBoundary extends Base {
      constructor(props: any) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error: unknown): { error: unknown } {
        return { error }
      }
      componentDidCatch(error: unknown): void {
        // 只记日志：兜底 UI 由 render 里的 error 分支负责
        console.warn('[dsh-agnes-studio] 页内渲染异常：', error)
      }
      render(): any {
        if (this.state?.error !== null && this.state?.error !== undefined) {
          return pageCrashCard(this.props.page, this.state.error, this.props.onReload)
        }
        return this.props.children ?? null
      }
    }
  } catch {
    boundaryCache = null
  }
  return boundaryCache
}

/** 任务状态 → 一句中文。 */
const JOB_STATUS_LABEL: Record<string, string> = {
  queued: '排队中', running: '运行中', done: '已完成',
  failed: '失败', canceled: '已取消', interrupted: '已中断',
}

/**
 * dock 上的队列徽标 + 展开的任务列表（T1 的唯一常驻入口）。
 *
 * 只在「有活儿」时出现：跑完 / 清空之后 dock 恢复原样，不常驻占位。
 * @param props - 队列快照与动作。
 */
function QueueChip(props: {
  jobs: JobRecord[]
  open: boolean
  onToggle: () => void
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onResume: (id: string) => void
  onClear: () => void
  notice?: string
}): unknown {
  const { jobs, open, onToggle, onCancel, onRetry, onResume, onClear, notice } = props
  const running = jobs.filter((j: JobRecord) => j.status === 'running').length
  const queued = jobs.filter((j: JobRecord) => j.status === 'queued').length
  const pending = jobs.filter((j: JobRecord) => j.status === 'failed' || j.status === 'canceled' || j.status === 'interrupted').length
  const parts: string[] = []
  if (running > 0) parts.push(t('{0} 运行', [running]))
  if (queued > 0) parts.push(t('{0} 排队', [queued]))
  if (pending > 0) parts.push(t('{0} 待处理', [pending]))
  if (parts.length === 0) return null

  // 最新在前：用户关心的是「刚排的那个」
  const rows: JobRecord[] = [...jobs].reverse().slice(0, 8)

  return createElement('div', { className: 'agnes-queue-wrap' },
    createElement('button', {
      className: `agnes-queue-chip${open ? ' active' : ''}`,
      onClick: onToggle,
      title: t('生成队列：点开可逐条取消 / 重试'),
    }, `⚡ ${parts.join(' · ')}`),
    open
      ? createElement('div', { className: 'agnes-queue-pop' },
          createElement('div', { className: 'agnes-queue-head' },
            createElement('span', null, t('生成队列')),
            createElement('span', { className: 'agnes-queue-head-actions' },
              createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                onClick: onToggle,
              }, t('收起')),
              createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                onClick: onClear,
                title: t('只清掉已结束的，运行中与排队中的保留'),
              }, t('清空已结束')),
            ),
          ),
          createElement('div', { className: 'agnes-queue-list' },
            ...rows.map((j: JobRecord) =>
              createElement('div', { key: j.id, className: `agnes-queue-row s-${j.status}` },
                createElement('span', { className: 'agnes-queue-dot' }),
                createElement('span', { className: 'agnes-queue-label', title: j.label }, j.label),
                createElement('span', { className: 'agnes-queue-state' },
                  j.canceling ? t('取消中…') : t(JOB_STATUS_LABEL[j.status] ?? j.status),
                ),
                // 1.4.0 · A9：带平台侧任务 ID 的视频任务可手动续查（只轮询，不重新提交）
                j.kind === 'video' && typeof j.remoteId === 'string' && j.remoteId !== '' && j.status !== 'done'
                  ? createElement('button', {
                      className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                      onClick: () => onResume(j.id),
                      title: t('按已保存的平台任务 ID 继续查询进度（不会重新提交、不重复扣费）'),
                    }, t('继续查询'))
                  : null,
                j.status === 'running'
                  ? createElement('button', {
                      className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                      onClick: () => onCancel(j.id),
                      title: j.kind === 'video'
                        ? t('只停止等待：平台侧任务撤销不了')
                        : t('中断这次请求'),
                    }, j.kind === 'video' ? t('停止等待') : t('取消'))
                  : j.status === 'queued'
                    ? createElement('button', {
                        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                        onClick: () => onCancel(j.id),
                      }, t('取消'))
                      : (j.status === 'failed' || j.status === 'canceled' || j.status === 'interrupted')
                        ? createElement('button', {
                            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                            onClick: () => onRetry(j.id),
                            title: j.dropped && j.dropped > 0
                              ? t('原参数里有 {0} 张本机图片没存下来，重试将不带它们', [j.dropped])
                              : t('用提交时的原参数再跑一次'),
                          }, t('重试'))
                      : null,
              ),
            ),
          ),
          jobs.some((j: JobRecord) => j.status === 'failed')
            ? createElement('div', { className: 'agnes-queue-note' }, t('失败任务的原参数已保留，点「重试」原样再跑一次。'))
            : null,
          notice
            ? createElement('div', { className: 'agnes-queue-note', style: { color: 'var(--ag-danger, #ff6b6b)' } }, notice)
            : null,
        )
      : null,
  )
}

/**
 * 设置页顶部的「面板打开耗时」卡片（T3 埋点展示，最近 10 次）。
 * @param props - 耗时列表（最新在前）。
 */
function OpenMetrics(props: { times: number[] }): unknown {
  const { times } = props
  if (times.length === 0) return null
  const sorted = [...times].sort((a, b) => a - b)
  const mid = sorted.length % 2 === 0
    ? Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2)
    : sorted[(sorted.length - 1) / 2]
  return createElement('div', { className: 'agnes-open-metrics' },
    createElement('div', { className: 'agnes-section-title' }, t('面板打开耗时（最近 10 次）')),
    createElement('div', { className: 'agnes-open-metrics-row' },
      ...times.map((ms, i) => createElement('span', { key: `${i}:${ms}`, className: 'agnes-open-metrics-chip' }, `${ms}ms`)),
    ),
    createElement('div', { className: 'agnes-hint', style: { marginTop: '4px' } },
      t('中位 {0}ms。口径：面板挂载 → 首帧绘制（不含点击侧栏的等待）。', [mid]),
    ),
  )
}

/** 主面板组件。 */
export function StudioPanel({ onClose, sendTask }: PanelProps) {
  useI18n()
  injectStyles()

  // ── Core state ─────────────────────────────────────────────────────────
  const [tab, setTab] = useState<TabType>('image')
  // 1.4.0 · B10：主题跟随 DSH（ctx.theme 由 P5 写入 theme-store）。
  // 拿不到信号时默认 dark，保持改造前的外观。
  const [colorScheme, setColorScheme] = useState<ColorScheme>(() => getColorScheme())
  useEffect(() => subscribeColorScheme(() => { setColorScheme(getColorScheme()) }), [])
  const theme: ColorScheme = colorScheme === 'light' ? 'light' : 'dark'
  const [panelSize, setPanelSize] = useState<PanelSize>(() => resolvePanelSize())
  const [paramsOpen, setParamsOpen] = useState<boolean>(() => resolveParamsOpen())
  const [prompt, setPrompt] = useState('')
  // 1.4.0 · P7 契约：从 nav-bus 带进来的种子（参考图 / 首帧），交给工作区消费。
  const [pendingSeed, setPendingSeed] = useState<PanelSeed | null>(null)
  /** 队列抽屉里「继续查询」的反馈（成功 / 失败都写在这里，用户不用切回生视频页）。 */
  const [queueNotice, setQueueNotice] = useState('')

  // ── 生成队列（T1）────────────────────────────────────────────────────────
  /** 队列快照：徽标、「生成中」判定、取消/重试都读它。 */
  const [jobs, setJobs] = useState<JobRecord[]>(() => queue.snapshot())
  const [queueOpen, setQueueOpen] = useState(false)
  /**
   * **不经队列**的生成流程（分镜单场景 / 批量生成所有场景）的进行态。
   *
   * 队列任务的进行态改由 `jobs` 推导：如果还用一个 loading flag 挡着，
   * 「连点排队」就永远排不进去 —— 队列就白做了。
   */
  const [loadingState, setLoadingState] = useState(false)
  const [loadingText, setLoadingText] = useState('')
  /** 显示给用户的「生成中」：队列在跑，或分镜流程在跑。 */
  const loading = loadingState || jobs.some((j: JobRecord) => j.status === 'running')
  const [progress, setProgress] = useState(0)
  /**
   * 当前预览结果。
   * `fallbackUrl`（T1）：从历史「回看」时 url 指向本地副本，这里留一份厂商 URL ——
   * 本地副本 404（宿主清了 dataRoot）时 <img onError> 用它兜底，不留破图。
   */
  const [result, setResult] = useState<{ type: 'image' | 'video'; url: string; fallbackUrl?: string } | null>(null)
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
  /** 1.6.0：多模型同屏 PK 选中的图片模型（>=2 时生成走 PK 模式；空 = 普通）。 */
  const [compareModels, setCompareModels] = useState<string[]>([])
  /** 本批已出的图；批量时预览区显示「大图定稿 + 小样条」。 */
  const [batchResults, setBatchResults] = useState<Array<{ url: string; seed: number | null; model?: string }>>([])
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

  // ── 提示词预设（T2）──────────────────────────────────────────────────────
  /** 命名预设（模型 + 尺寸 + 比例 + 模式 + 时长）；首次读取时会种入内置起点。 */
  const [presets, setPresets] = useState<StudioPreset[]>(() => listPresets())

  // ── 页签懒挂载 / 页级错误边界（T3）──────────────────────────────────────
  /**
   * 已经激活过的页面槽位。挂上就**不再卸载**：切走再切回来，页内状态
   * （输入框、轮询、展开的菜单）都还在 —— 这正是懒挂载要保住的东西。
   */
  const [mountedPages, setMountedPages] = useState<string[]>(() => [pageOfTab('image')])
  /** 每页的「仅重载此页」计数：改 key 就把这一页连边界一起重建。 */
  const [pageNonce, setPageNonce] = useState<Record<string, number>>({})
  /** 打开耗时的起点（首次渲染时记下，effect 里量到首帧）。 */
  const openStartRef = useRef(0)
  /** 最近 10 次打开耗时（最新在前），设置页展示。 */
  const [openTimes, setOpenTimes] = useState<number[]>(() => listOpenTimes())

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
  // 1.9.1：文本模型也走宿主过滤后的列表（只含已配置厂商）；此前提示词专家 / VPT / 画布直接传全量常量，会列出未配 Key 的模型。
  const [textModels, setTextModels] = useState<Record<string, string>>(TEXT_MODEL_OPTIONS)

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
  /** 1.4.0 E1：模型原生音频偏好（仅声明 nativeAudio 的模型可开启）。 */
  const [nativeAudio, setNativeAudio] = useState(false)
  // 1.4.0 E1：切到支持原生音频的模型时默认开启（Seedance 的 generate_audio 默认 true），
  // 切到不支持时关闭。用户仍可手动关掉。
  useEffect(() => { setNativeAudio(supportsNativeAudio(selectedVideoModel)) }, [selectedVideoModel])
  const [lastFrame, setLastFrame] = useState<string>('')
  const [videoResolution, setVideoResolution] = useState('720P')
  const [videoAspectRatio, setVideoAspectRatio] = useState('16:9')

  // ── Storyboard ─────────────────────────────────────────────────────────
  const [project, setProject] = useState<StudioProject | null>(null)
  const [selectedScene, setSelectedScene] = useState<number>(0)
  const [projects, setProjects] = useState<StudioProject[]>([])
  /**
   * 项目当前值的实时引用。
   *
   * 队列任务是异步的：真正回写时可能已经过了好几秒、用户也切过项目了，
   * 用闭包里的旧 `project` 会写错地方，所以回写时读这个 ref。
   */
  const projectRef = useRef<StudioProject | null>(null)
  useEffect(() => { projectRef.current = project }, [project])

  // ── Drag state ─────────────────────────────────────────────────────────
  const [dragging, setDragging] = useState(false)
  const dragOrigin = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  /**
   * 取消已改由生成队列统一接管（见 stopCurrentJob）：图片任务断掉 fetch，
   * 视频任务只置停止标记。语义仍然是「只停等待，不撤销平台侧任务」——
   * 这句诚实话术写在队列与界面文案里。
   */
  const panelRef = useRef<HTMLDivElement>(null)
  /** 队列执行器的最新闭包（每帧刷新，队列本身只注册一次）。 */
  const runJobRef = useRef<((job: JobRecord, ctl: JobControl) => Promise<JobOutcome>) | null>(null)

  // ── API key onboarding ─────────────────────────────────────────────────
  const [keyStatus, setKeyStatus] = useState<KeyStatus>('unknown')
  const [guideOpen, setGuideOpen] = useState(false)
  const [checkingKey, setCheckingKey] = useState(false)

  // ── Initialization ─────────────────────────────────────────────────────
  useEffect(() => {
    setProjects(listProjects())
    setCustomModels(getCustomModels())

    // Fetch available models from Host
    // 1.8.0：设置页保存 / 测试 ComfyUI 后广播 agnes-refresh-models，让本地模型立即
    // 出现在生图页下拉里（不必刷新整个页面）。
    // 1.9.0：一键准备 / 下载本地模型完成时事件带 detail.preferredModel，顺手把生图页
    // 切到刚装好的本地模型（并按模型调整尺寸候选，核显默认 512×512）。
    const refreshModels = (ev?: Event): void => {
      const detail = ev instanceof CustomEvent
        ? (ev.detail as { autoLocal?: boolean; preferredModel?: string } | null)
        : null
      const wantLocal = detail?.autoLocal === true
      const preferred = typeof detail?.preferredModel === 'string' ? detail.preferredModel : ''
      fetchModels().then(models => {
        const custom = getCustomModels()
        const imgModels = { ...models.image }
        const vidModels = { ...models.video }
        custom.forEach(m => {
          if (m.type === 'image') imgModels[m.id] = t('{0} (自定义)', [m.name])
          if (m.type === 'video') vidModels[m.id] = t('{0} (自定义)', [m.name])
        })
        setImageModels(imgModels)
        setVideoModels(vidModels)
        setTextModels(models.text)
        if (wantLocal) {
          const localIds = Object.keys(imgModels).filter(id => id.startsWith('comfyui:'))
          const target = preferred !== '' && imgModels[preferred] !== undefined ? preferred : localIds[0]
          if (target !== undefined) {
            setSelectedImageModel(target)
            const sizes = getImageSizeOptions(target)
            if (sizes.length > 0) {
              setAvailableImageSizes(sizes)
              setImageSize(sizes[0]!)
            }
          }
        }
      }).catch(() => {})
    }
    refreshModels()
    window.addEventListener('agnes-refresh-models', refreshModels)

    // Fetch vendor key status
    fetchKeyStatus().then(status => {
      if (status.vendors) setVendorStatus(status.vendors)
    }).catch(() => {})
    return () => { window.removeEventListener('agnes-refresh-models', refreshModels) }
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

  // ── 1.4.0 · P5/P7 契约：外部入口（命令面板 / 快捷键 / 右键菜单）的页签与种子 ──
  useEffect(() => {
    const applySeed = (): void => {
      const next = takePanelSeed()
      if (next === null) return
      setPendingSeed(next)
      if (typeof next.page === 'string' && isKnownTab(next.page)) setTab(next.page as TabType)
      if (next.videoMode === 'text' || next.videoMode === 'keyframe' || next.videoMode === 'reference') {
        setVideoMode(next.videoMode)
      }
    }
    const offPage = subscribePanelPage((page: string) => {
      if (isKnownTab(page)) setTab(page as TabType)
    })
    // 面板隐藏时不挂载（座位返回 null），订阅瞬间补发一次待处理种子，避免丢弃
    applySeed()
    const offSeed = subscribePanelSeed(applySeed)
    return () => {
      offPage()
      offSeed()
    }
  }, [])

  // ── 1.4.0 · B6：无会话时「发送到会话」改走官方 startSessionWithPrompt ──────
  /**
   * 发一条提示词到当前会话；`sendTask` 为空（没有会话 / 槽位没注入）时
   * 用官方 uiWorkspace.startSession 新建空白会话并把提示词放进草稿。
   */
  const sendToSession = useCallback((text: string) => {
    if (typeof sendTask === 'function') {
      sendTask(text)
      return
    }
    setNotice(t('正在新建会话并放入提示词…'))
    void startSessionWithPrompt(text).then((ok: boolean) => {
      if (ok) {
        setNotice(t('已发送到新会话的输入框'))
      } else {
        setNotice(t('发送失败：当前没有可用会话，且新建会话服务不可用'))
      }
    }).catch((error: unknown) => {
      setNotice(t('发送失败：{0}', [error instanceof Error ? error.message : String(error)]))
    })
  }, [sendTask])

  // ── 打开耗时埋点（T3）：挂载 → 首帧 ─────────────────────────────────────
  // 起点在渲染期就记下（effect 里再记就已经画完一帧了），这里只负责等到
  // 「浏览器真的画完」再落盘，最多留 10 条。
  if (openStartRef.current === 0) openStartRef.current = nowMs()
  useEffect(() => {
    const cancel = afterNextFrame(() => {
      setOpenTimes(pushOpenTime(Math.max(0, nowMs() - openStartRef.current)))
    })
    return cancel
  }, [])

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

  // ── 场景回写 ─────────────────────────────────────────────────────────────
  /**
   * 把生成结果写回分镜场景（目标在**提交时**锁定）。
   *
   * 队列里可能压着好几个任务，真正跑起来时用户早就切到别的项目了 ——
   * 所以按 projectId 找项目，找不到就静默跳过，绝不把结果写进用户此刻
   * 正看着的另一个项目里。
   * @param scene - 提交时记下的 { projectId, 下标 }。
   * @param kind - 写图片还是视频字段。
   * @param url - 成品地址。
   * @param note - 自定义回执（批量时要说明「取最后一张」）。
   */
  const applySceneResult = useCallback((
    scene: { projectId: string; index: number } | undefined,
    kind: 'image' | 'video',
    url: string,
    note?: string,
  ) => {
    if (!scene) return
    const proj = listProjects().find(p => p.id === scene.projectId)
    if (!proj) return
    const scenes = [...proj.scenes]
    const target = scenes[scene.index]
    if (!target) return
    scenes[scene.index] = kind === 'video'
      ? { ...target, videoUrl: url, status: 'done' }
      : { ...target, imageUrl: url, status: 'done' }
    const updated = { ...proj, scenes, updatedAt: Date.now() }
    saveProject(updated)
    setProjects(listProjects())
    // 只有当前打开的那份才同步进内存，否则会把用户正在看的项目覆盖掉
    if (projectRef.current?.id === updated.id) setProject(updated)
    // 回写是静默的，用户不知道结果已经进了项目 —— 说一声
    setNotice(note ?? t('已写入「场景 {0}」', [scene.index + 1]))
  }, [])

  // ── 生成队列：参数快照 / 执行器 / 入队（T1）─────────────────────────────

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
   * 把「此刻右栏的参数」拍成快照。
   *
   * 队列语义的关键：任务在**提交那一刻**锁定参数与种子。排完队再改提示词，
   * 已排队的任务不该跟着变 —— 否则「排队执行」和「立即执行」就是两种行为，
   * 用户没法预测自己排的到底是什么。种子也在这一刻算好：失败重试要能复现。
   * @returns 图片任务参数。
   */
  const buildImageParams = useCallback((): ImageJobParams => {
    // 1.6.0：生图页选 2–4 个可用模型 → PK（每模型 1 张，同提示词/尺寸/参考图/种子）
    const pkModels = tab === 'image' && compareModels.length >= 2
      ? compareModels.filter((m: string) => Object.prototype.hasOwnProperty.call(imageModels, m)).slice(0, 4)
      : []
    const isPk = pkModels.length >= 2
    const total = isPk ? 1 : Math.max(1, batch)
    const seeds: Array<number | undefined> = []
    for (let i = 0; i < total; i++) seeds.push(seedFor(i))
    return {
      kind: 'image',
      prompt: prompt.trim(),
      model: isPk ? pkModels[0] : selectedImageModel,
      models: isPk ? pkModels : undefined,
      size: imageSize,
      ratio: imageRatio,
      seeds,
      batch: total,
      // 参考图可能是 dataURL：只活在内存，落盘时由队列剔除（绝不存 base64）
      images: refImages.length > 0 ? [...refImages] : undefined,
      projectId: currentUnifiedProjectId(),
      scene: projectRef.current ? { projectId: projectRef.current.id, index: selectedScene } : undefined,
    }
  }, [prompt, selectedImageModel, imageSize, imageRatio, refImages, batch, seedFor, selectedScene, tab, compareModels, imageModels])

  /** 同上，视频任务参数。 */
  const buildVideoParams = useCallback((): VideoJobParams => {
    const usedSeed = seedFor(0)
    return {
      kind: 'video',
      prompt: prompt.trim(),
      model: selectedVideoModel,
      mode: videoMode,
      seconds: videoDuration,
      size: videoResolution,
      ratio: videoAspectRatio,
      firstFrame: videoMode === 'keyframe' ? firstFrame : undefined,
      lastFrame: videoMode === 'keyframe' ? lastFrame : undefined,
      images: videoMode === 'reference' && refImages.length > 0 ? [...refImages] : undefined,
      seed: usedSeed,
      audio: supportsNativeAudio(selectedVideoModel) ? nativeAudio : undefined,
      projectId: currentUnifiedProjectId(),
      scene: projectRef.current ? { projectId: projectRef.current.id, index: selectedScene } : undefined,
    }
  }, [prompt, selectedVideoModel, videoMode, videoDuration, videoResolution, videoAspectRatio, firstFrame, lastFrame, refImages, seedFor, selectedScene, nativeAudio])

  /**
   * T1：把刚记下的生成历史**异步**落到宿主磁盘（fire-and-forget）。
   *
   * 为什么必须落：历史只存厂商 URL，而厂商 URL 24 小时后就过期 —— 第二天打开
   * 面板，历史条全是一屏破图。宿主侧 `POST /agnes-studio/api/agent/save` 会把图
   * 拷进 dataRoot 并回一个 `rel/mediaUrl`，展示层改用它就不再受厂商寿命约束。
   *
   * 为什么 `void` 而不 await：这是**纯增强**，不是流程的一环。旧宿主没有这个
   * 接口（404）、磁盘满、断网，任何失败都必须静默 —— 历史照常回落厂商 URL，
   * 生成流程更不能因为「存副本失败」而变慢或报错。
   * @param list - pushHistory 返回的新列表。
   * @param url - 本条的厂商 URL，用来在列表里定位刚写入的那条（同 URL 只此一条）。
   */
  const persistHistoryMedia = useCallback((list: GenHistoryItem[], url: string): void => {
    const item = list.find(h => h.url === url)
    if (!item || !item.id) return
    void (async () => {
      try {
        const resp = await fetch('/agnes-studio/api/agent/save', {
          method: 'POST',
          // 同源凭据：宿主若靠 cookie 鉴权，不带它会直接 401
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          // 字段名与宿主契约逐字一致：url/type/prompt/model/size/ratio/mode/seconds/seed/batchId/durationMs
          body: JSON.stringify({
            url: item.url,
            type: item.type,
            prompt: item.prompt,
            model: item.model,
            size: item.size,
            ratio: item.ratio,
            mode: item.mode,
            seconds: item.seconds,
            seed: item.seed,
            batchId: item.batchId,
            durationMs: item.durationMs,
            projectId: currentUnifiedProjectId(),
          }),
        })
        if (!resp.ok) return // 旧宿主 = 404：静默回落
        const data = await resp.json() as { ok?: boolean; rel?: unknown; mediaUrl?: unknown }
        const rel = data?.ok === true && typeof data.rel === 'string' ? data.rel : null
        const mediaUrl = data?.ok === true && typeof data.mediaUrl === 'string' ? data.mediaUrl : null
        if (rel === null || mediaUrl === null) return // 契约不满足：当它没发生
        attachHistoryMedia(item.id, rel, mediaUrl)
        // React 侧同步刷新；用函数式更新，避免覆盖这期间新插入的历史条
        setHistory((prev: GenHistoryItem[]) => prev.map(h => (h.id === item.id ? { ...h, rel, mediaUrl } : h)))
      } catch { /* 接口不存在 / 网络错误：静默，历史回落厂商 URL */ }
    })()
  }, [])

  /** 一次批量任务的批次 id（单张不出批）：同一串结果靠它重新串起来，本轮只存不展示。 */
  const newBatchId = useCallback((count: number): string | undefined => (
    count > 1 ? `bat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}` : undefined
  ), [])

  /**
   * 执行一个图片任务（队列执行体）。
   *
   * 批量是**一个任务、内部串行**：宿主对 /images/generations 只有 3 次退避重试，
   * 一次打 4 个并发很容易一起撞在厂商限流上 —— 四张全失败比慢 20 秒难受得多。
   * @param params - 提交时的参数快照。
   * @param ctl - 取消控制柄；图片取消 = 真正断掉这次 fetch。
   * @returns done / canceled（失败则抛出，由队列落成 failed 并保留原参数）。
   */
  const runImageJob = useCallback(async (params: ImageJobParams, ctl: JobControl): Promise<JobOutcome> => {
    const pkModels = Array.isArray(params.models)
      ? params.models.filter((m: unknown): m is string => typeof m === 'string' && m !== '')
      : []
    const isPk = pkModels.length >= 2
    const total = isPk ? pkModels.length : Math.max(1, params.batch)
    setLoadingText(isPk
      ? t('多模型 PK 中（1/{0}）...', [total])
      : total > 1 ? t('生成图片中（1/{0}）...', [total]) : t('生成图片中...'))
    // 单张没有真实进度：保持 0，界面显示不确定进度条 + 秒表（不再用定时器假装）
    setProgress(0)
    setError('')
    setNotice('')
    setResult(null)
    setBatchResults([])
    setSelectedBatchIndex(0)
    setMedianMs(medianDuration('image', params.model))
    const startedAt = Date.now()
    /** 本任务已出的图：中途取消时已出的那几张要留着，不能一起丢。 */
    const produced: Array<{ url: string; seed: number | null; model?: string }> = []
    /**
     * 1.6.0：批次 id 提到循环外只生成一次。原先在循环里每次调 newBatchId() 都
     * 返回新随机串，批量出的几张图各自成组，历史里的「×N」分组对刚生成的批次失效。
     */
    const batchId = newBatchId(total)
    const failedModels: string[] = []
    let pkError = ''

    try {
      let lastUrl = ''
      for (let i = 0; i < total; i++) {
        if (ctl.signal.aborted) {
          setNotice(produced.length > 0
            ? t('已取消本任务（已出的 {0} 张保留，剩余未提交）', [produced.length])
            : t('已取消本次请求（宿主若已转发给厂商，仍可能计一次调用）'))
          return 'canceled'
        }
        const usedModel = isPk ? pkModels[i] : params.model
        // PK 用同一个种子喂所有模型，横向对比才公平；普通批量仍每张不同种子
        const usedSeed = isPk ? params.seeds[0] : params.seeds[i]
        if (isPk) setLoadingText(t('多模型 PK 中（{0}/{1}）...', [i + 1, total]))
        else if (total > 1) setLoadingText(t('生成图片中（{0}/{1}）...', [i + 1, total]))
        // JSON 会把数组里的 undefined 写成 null，读回来要还原成「不传种子」
        let resp: { url: string }
        try {
          resp = await generateImage({
            prompt: params.prompt,
            model: usedModel,
            size: params.size,
            ratio: params.ratio,
            images: params.images,
            seed: usedSeed,
          }, ctl.signal)
        } catch (e) {
          // PK：单个模型失败不拖累其余模型（已成功的照常保留）；全部失败才抛给队列
          if (isPk && !ctl.signal.aborted) {
            failedModels.push(usedModel)
            pkError = e instanceof Error ? e.message : String(e)
            continue
          }
          throw e
        }
        // 单张耗时按张数摊平：比「整批耗时」更接近单张的真实成本
        const durationMs = Math.round((Date.now() - startedAt) / (produced.length + 1))
        produced.push(isPk
          ? { url: resp.url, seed: usedSeed ?? null, model: usedModel }
          : { url: resp.url, seed: usedSeed ?? null })
        lastUrl = resp.url
        setBatchResults([...produced])
        setSelectedBatchIndex(produced.length - 1)
        setResult({ type: 'image', url: resp.url })
        setLastDurationMs(durationMs)
        if (usedSeed !== undefined) {
          setLastSeed(usedSeed)
          writeLastSeed(usedSeed)
        }
        const pushed = pushHistory({
          type: 'image',
          url: resp.url,
          prompt: params.prompt,
          model: usedModel,
          size: params.size,
          ratio: params.ratio,
          seed: usedSeed,
          durationMs,
          // 批次 id 只在批量 / PK 时给：单张没有「一串结果」可串
          batchId,
        })
        setHistory(pushed)
        // T1：异步落盘，不阻塞本次生成（失败静默，历史回落厂商 URL）
        persistHistoryMedia(pushed, resp.url)
        // 批量 / PK 时进度表示「第几个」；单张保持 0，交给不确定进度条
        if (total > 1) setProgress(Math.round((produced.length / total) * 100))
      }
      if (isPk && produced.length === 0) {
        throw new Error(pkError || t('图片生成失败'))
      }
      if (isPk && failedModels.length > 0) {
        setNotice(t('多模型 PK 完成：{0} 个成功，{1} 个失败（{2}）', [produced.length, failedModels.length, failedModels.join('、')]))
      }
      setProgress(100)
      setPromptHistory(pushPromptHistory(params.prompt, {
        model: params.model,
        size: params.size,
        ratio: params.ratio,
      }))
      applySceneResult(
        params.scene,
        'image',
        lastUrl,
        params.scene && total > 1 ? t('已写入「场景 {0}」（取最后一张）', [params.scene.index + 1]) : undefined,
      )
      return 'done'
    } catch (e) {
      if (ctl.signal.aborted) {
        setNotice(produced.length > 0
          ? t('已取消本任务（已出的 {0} 张保留）', [produced.length])
          : t('已取消本次请求（宿主若已转发给厂商，仍可能计一次调用）'))
        return 'canceled'
      }
      const message = e instanceof Error ? e.message : t('图片生成失败')
      setError(message)
      if (looksLikeKeyProblem(message)) {
        setKeyStatus('missing')
        setGuideOpen(true)
      }
      // 抛回去：队列据此把任务标成 failed，原参数留在列表里可「重试」
      throw e
    } finally {
      setLoadingText('')
    }
  }, [applySceneResult, persistHistoryMedia, newBatchId])

  /**
   * 执行一个视频任务（队列执行体）。
   *
   * 取消语义与图片**不同**：任务提交后在平台侧跑，撤销不了，只能停止等待 ——
   * 话术必须如实说明，不能骗用户「已取消」。
   * @param params - 提交时的参数快照。
   * @param ctl - 取消控制柄；视频取消 = 置停止标记，下一轮轮询退出。
   */
  const runVideoJob = useCallback(async (params: VideoJobParams, ctl: JobControl): Promise<JobOutcome> => {
    setLoadingText(t('提交视频任务...'))
    setProgress(0)
    setError('')
    setNotice('')
    setResult(null)
    setBatchResults([])
    setMedianMs(medianDuration('video', params.model))
    const startedAt = Date.now()
    const usedSeed = params.seed
    if (usedSeed !== undefined) {
      setLastSeed(usedSeed)
      writeLastSeed(usedSeed)
    }

    try {
      const resp = await generateVideo({
        prompt: params.prompt,
        model: params.model,
        mode: params.mode,
        seconds: params.seconds,
        size: params.size,
        aspectRatio: params.ratio,
        firstFrame: params.mode === 'keyframe' ? params.firstFrame : undefined,
        lastFrame: params.mode === 'keyframe' ? params.lastFrame : undefined,
        images: params.mode === 'reference' ? params.images : undefined,
        seed: usedSeed,
        audio: params.audio,
      })

      // 1.4.0 · A9：提交成功那一刻就把平台侧任务 ID 记进队列并落盘 ——
      // 之后刷新页面可以手动「继续查询」，绝不重新提交（不重复扣费）。
      if (typeof resp.videoId === 'string' && resp.videoId !== '') {
        try {
          ctl.attachRemote(resp.videoId, params.model)
        } catch { /* 队列侧落盘失败不阻塞生成流程 */ }
      }

      setLoadingText(t('视频生成中...'))

      let attempts = 0
      const maxAttempts = 180
      let pollFailures = 0
      while (attempts < maxAttempts) {
        await new Promise(r => setTimeout(r, 3000))
        if (ctl.stopRequested()) {
          // 只是不再等它；平台侧的任务可能还在跑，所以措辞要准确
          setNotice(t('已停止等待。任务可能仍在平台侧生成，稍后可从平台查看。'))
          return 'canceled'
        }
        attempts++

        // 1.6.0：轮询是「读取状态」，偶发网络错误（尤其是刷新页面时 fetch 被浏览器取消，
        // 报 Failed to fetch）不能直接把任务判成 failed —— 那会把一次刷新变成看起来
        // 失败的记录。连续 3 次失败才抛错；页面卸载时循环随页面销毁，落盘里的任务仍
        // 是 running，刷新后由 loadJobs() 标成「已中断（可继续查询）」。
        let status: Awaited<ReturnType<typeof pollVideoStatus>>
        try {
          status = await pollVideoStatus(resp.videoId, params.model)
          pollFailures = 0
        } catch (pollError) {
          pollFailures += 1
          if (ctl.stopRequested()) {
            setNotice(t('已停止等待。任务可能仍在平台侧生成，稍后可从平台查看。'))
            return 'canceled'
          }
          if (pollFailures >= 3) throw pollError
          setLoadingText(t('视频状态查询失败，重试中（{0}/3）...', [pollFailures]))
          continue
        }
        setProgress(Math.min(status.progress || 0, 99))

        if (status.status === 'completed' && status.url) {
          const durationMs = Date.now() - startedAt
          setProgress(100)
          setResult({ type: 'video', url: status.url })
          setLastDurationMs(durationMs)
          const pushed = pushHistory({
            type: 'video',
            url: status.url,
            prompt: params.prompt,
            model: params.model,
            size: params.size,
            ratio: params.ratio,
            mode: params.mode,
            seconds: params.seconds,
            seed: usedSeed,
            durationMs,
          })
          setHistory(pushed)
          // T1：视频同样落盘（否则厂商任务链接过期后历史里的 🎬 打不开）
          persistHistoryMedia(pushed, status.url)
          setPromptHistory(pushPromptHistory(params.prompt, { model: params.model, size: params.size, ratio: params.ratio }))
          applySceneResult(params.scene, 'video', status.url)
          return 'done'
        }

        if (status.status === 'failed') {
          throw new Error(status.error || t('视频生成失败'))
        }

        setLoadingText(t('视频生成中... {0}%', [status.progress || 0]))
      }

      throw new Error(t('视频生成超时'))
    } catch (e) {
      const message = e instanceof Error ? e.message : t('视频生成失败')
      setError(message)
      if (looksLikeKeyProblem(message)) {
        setKeyStatus('missing')
        setGuideOpen(true)
      }
      throw e
    } finally {
      setLoadingText('')
    }
  }, [applySceneResult, persistHistoryMedia])

  /** 队列执行器：按任务类型分发到上面两个执行体。 */
  const runJob = useCallback((job: JobRecord, ctl: JobControl): Promise<JobOutcome> => (
    job.params.kind === 'image' ? runImageJob(job.params, ctl) : runVideoJob(job.params, ctl)
  ), [runImageJob, runVideoJob])

  // ── 订阅与执行器注入（必须在 runJob 定义之后声明）───────────────────────
  // 订阅：队列一变就把快照拉进 React 状态（徽标 / 「生成中」都读它）。
  useEffect(() => queue.subscribe(() => { setJobs(queue.snapshot()) }), [])

  // 执行器用「最新渲染的闭包」转发：重渲染只换 ref，不重挂队列。
  // 面板**关闭时不注销**执行器 —— 关面板是关 UI，不是取消已排上的任务；
  // 重新打开时新实例会把 ref 接管过去。
  useEffect(() => { runJobRef.current = runJob })
  useEffect(() => {
    queue.setExecutor((job, ctl) => {
      const fn = runJobRef.current
      // 首帧时 assignment effect 可能还没跑：等一拍再取，别把任务吞成 canceled
      if (fn === null) return new Promise<JobOutcome>(resolve => {
        setTimeout(() => {
          const later = runJobRef.current
          if (later === null) { queue.cancel(job.id); resolve('canceled'); return }
          void later(job, ctl).then(resolve, resolve)
        }, 0)
      })
      return fn(job, ctl)
    })
  }, [])

  /**
   * 提交前校验（T2）：错要在点提交**之前**就摆出来。
   *
   * 首尾帧模式没有首帧，发出去不是 400 就是出废片 —— 按钮直接禁掉，
   * 并把原因写在控件旁边，而不是等失败了让用户从错误里猜。
   */
  const blockReason = (tab === 'video' && videoMode === 'keyframe' && !firstFrame
    ? t('首尾帧模式需要先上传首帧（尾帧可选）')
    : '')
    // 1.4.0 E1：模型能力表校验（秒数/分辨率/模式/参考图数）失败时也挡住提交
    || (tab === 'video'
      ? (validateVideoParams(selectedVideoModel, {
          seconds: videoDuration, size: videoResolution, ratio: videoAspectRatio, mode: videoMode,
          images: videoMode === 'reference' ? refImages : undefined,
          firstFrame: videoMode === 'keyframe' ? firstFrame : undefined,
          lastFrame: videoMode === 'keyframe' ? lastFrame : undefined,
        }).errors[0] ?? '')
      : '')

  /**
   * 入队一个图片任务：生图页的「生成」与 Ctrl+Enter 都走这里。
   *
   * 不再用 loading 挡重复点击：正在跑的时候再点就是**排队**，这正是
   * 「连点排 N 个」的语义。要挡的只有两种情况 —— 没写提示词，以及
   * 分镜流程正在跑（它不走队列，两套系统不能并行打架）。
   */
  const handleGenerateImage = useCallback(() => {
    if (!prompt.trim()) return
    if (loadingState) { setNotice(t('场景生成进行中，稍后再排队')); return }
    const params = buildImageParams()
    const isPk = Array.isArray(params.models) && params.models.length >= 2
    queue.enqueue('image', isPk
      ? t('PK {0} 模型：{1}', [params.models!.length, jobLabel(params.prompt, 1)])
      : jobLabel(params.prompt, params.batch), params)
    setNotice(isPk
      ? t('已排队：{0} 个模型同屏 PK，每个模型出 1 张（同提示词、同种子），结果按模型并排对比', [params.models!.length])
      : params.batch > 1
        ? t('已排队：本批 {0} 张，队列会一张接一张出', [params.batch])
        : t('已排队，队列会按顺序执行'))
  }, [prompt, loadingState, buildImageParams])

  /** 入队一个视频任务（同上）。 */
  const handleGenerateVideo = useCallback(() => {
    if (!prompt.trim()) return
    if (blockReason) { setNotice(blockReason); return }
    if (loadingState) { setNotice(t('场景生成进行中，稍后再排队')); return }
    const params = buildVideoParams()
    queue.enqueue('video', jobLabel(params.prompt, 1), params)
    setNotice(t('已排队：提交后按顺序执行'))
  }, [prompt, blockReason, loadingState, buildVideoParams])

  /**
   * 1.4.0 · A9：续查带 remoteId 的视频任务（只轮询，不重新提交）。
   * 失败原因原样展示在队列抽屉里；不把错误只丢进 console 或别的页签。
   */
  const handleResumeRemote = useCallback((id: string) => {
    setQueueNotice('')
    void queue.resumeRemote(id).then(() => {
      setQueueNotice(t('已继续查询：结果会回写到队列'))
    }).catch((error: unknown) => {
      setQueueNotice(t('继续查询失败：{0}', [error instanceof Error ? error.message : String(error)]))
    })
  }, [])

  /**
   * Esc 与「停止」共用的取消入口。
   *
   * 图片与视频的取消语义不同（断请求 vs 只停止等待），话术也必须分开 ——
   * 说成「已取消」会让用户以为平台侧那份也停了。
   */
  const stopCurrentJob = useCallback(() => {
    const running = queue.snapshot().find(j => j.status === 'running')
    if (running === undefined) { setNotice(t('当前没有在跑的任务')); return }
    queue.cancelRunning()
    setNotice(running.kind === 'video'
      ? t('已停止等待。任务可能仍在平台侧生成，稍后可从平台查看。')
      : t('已请求取消：正在中断这次请求…'))
  }, [])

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
        ? t('已锁定种子 {0}', [item.seed])
        : mode === 'prompt' ? t('已回填提示词') : t('已回填这条的参数'),
    )
  }, [imageModels, videoModels])

  const handleStarHistory = useCallback((id: string) => {
    setHistory(toggleHistoryStar(id))
  }, [])

  const handleDeleteHistory = useCallback((id: string) => {
    setHistory(removeHistoryItem(id))
    setNotice(t('已删除该条历史'))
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
      t('插件：dsh-agnes-studio v{0}', [PLUGIN_VERSION]),
      t('页签：{0}', [tab]),
      t('模型：{0}', [tab === 'video' ? selectedVideoModel : selectedImageModel]),
      t('参数：{0}', [tab === 'video'
        ? `${videoResolution} ${videoAspectRatio} ${videoDuration}s ${videoMode}`
        : `${imageSize} ${imageRatio}${batch > 1 ? ` ×${batch}` : ''}`]),
      t('种子：{0}', [seedMode === 'random' ? t('随机') : `${String(seed)}（${seedMode}）`]),
      t('已用：{0}s', [(elapsedMs / 1000).toFixed(1)]),
      t('时间：{0}', [new Date().toISOString()]),
      t('错误：{0}', [error]),
      t('UA：{0}', [navigator.userAgent]),
    ]
    void copyTextToClipboard(lines.join('\n'))
    setNotice(t('诊断信息已复制（不含 Key）'))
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
        // 不再用 loading 挡：生成中再按一次 = 排队（队列语义）
        if (blockReason) {
          // 错在点提交之前：键盘和按钮一样，要把原因说出来而不是静默吞掉
          setNotice(blockReason)
          return
        }
        if (!prompt.trim()) return
        e.preventDefault()
        e.stopPropagation()
        if (tab === 'image') handleGenerateImage()
        else handleGenerateVideo()
        return
      }
      if (e.key === 'Escape' && loading) {
        e.preventDefault()
        e.stopPropagation()
        stopCurrentJob()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [tab, loading, prompt, blockReason, handleGenerateImage, handleGenerateVideo, stopCurrentJob])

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
          setNotice(t('已粘贴 {0} 张图作为参考图', [urls.length]))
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
        setError(t('不支持的文件格式。支持 .txt, .md, .json'))
        return
      }

      const reader = new FileReader()
      reader.onload = (ev) => {
        const content = ev.target?.result as string
        if (!content) return

        try {
          const scenes = parseScript(file.name, content)
          if (scenes.length === 0) {
            setError(t('未能从文件中解析出任何场景'))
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
          setError(e instanceof Error ? e.message : t('解析失败'))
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

    setLoadingState(true)
    setLoadingText(t('生成场景 {0} 图片...', [idx + 1]))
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
      setError(e instanceof Error ? e.message : t('生成失败'))
    } finally {
      setLoadingState(false)
      setLoadingText('')
    }
  }, [project, loading, selectedImageModel, imageSize, imageRatio, seedFor])

  // ── Batch generate all scenes ──────────────────────────────────────────
  const handleBatchGenerate = useCallback(async () => {
    if (!project || loading) return

    setLoadingState(true)
    setProgress(0)
    setError('')

    const total = project.scenes.filter(s => s.prompt.trim()).length
    const batchSceneId = newBatchId(total)
    let done = 0
    let failed = 0

    for (let i = 0; i < project.scenes.length; i++) {
      const scene = project.scenes[i]
      if (!scene.prompt.trim()) continue

      setLoadingText(t('生成场景 {0}/{1}...', [i + 1, project.scenes.length]))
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
        const pushed = pushHistory({
          type: 'image',
          url: resp.url,
          prompt: scene.prompt,
          model: selectedImageModel,
          size: imageSize,
          ratio: imageRatio,
          seed: usedSeed,
          durationMs: Date.now() - startedAt,
          // 整轮场景生成共享一个批次 id（本轮只存不展示）
          batchId: batchSceneId,
        })
        setHistory(pushed)
        // T1：异步落盘，不阻塞场景循环
        persistHistoryMedia(pushed, resp.url)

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

    setLoadingState(false)
    setLoadingText('')
    setProgress(100)
    setNotice(failed > 0
      ? t('批量完成：成功 {0} 张、失败 {1} 张（失败原因已写回各场景）', [total - failed, failed])
      : t('批量完成：{0} 张', [total]))
  }, [project, loading, selectedImageModel, imageSize, imageRatio, seedFor, newBatchId, persistHistoryMedia])

  // ── Download ───────────────────────────────────────────────────────────
  const handleDownload = useCallback((url: string, filename: string) => {
    // 优先官方 fileActions（Desktop 走原生下载链路），无服务/失败时 helper 内
    // 回退到原来的 anchor 下载；保留原有回调签名，调用方不用改。
    void downloadViaFileActions(url, filename)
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
      if (m.type === 'image') imgModels[m.id] = t('{0} (自定义)', [m.name])
      if (m.type === 'video') vidModels[m.id] = t('{0} (自定义)', [m.name])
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
      if (m.type === 'image') imgModels[m.id] = t('{0} (自定义)', [m.name])
      if (m.type === 'video') vidModels[m.id] = t('{0} (自定义)', [m.name])
    })
    setImageModels(imgModels)
    setVideoModels(vidModels)
  }, [])
  // ═════════════════════════════════════════════════════════════════════════
  // ── Main render ───────────────────────────────────────────────────────
  // ═════════════════════════════════════════════════════════════════════════

  // ── 提示词预设（1.1.8 · T2）──────────────────────────────────────────────

  /**
   * 应用一个预设：只动参数，不动提示词正文。
   *
   * 正文有自己的历史（右栏「最近」那排 chip），预设存的是「那套参数叫什么」，
   * 两件事分开才不会互相覆盖。
   * @param p - 预设。
   */
  const handleApplyPreset = useCallback((p: StudioPreset) => {
    if (p.kind === 'image') {
      const model = p.model && imageModels[p.model] !== undefined ? p.model : selectedImageModel
      setSelectedImageModel(model)
      // 尺寸白名单随模型走：不在新白名单里的尺寸发出去只会 400
      const sizes = getImageSizeOptions(model)
      setAvailableImageSizes(sizes)
      setImageSize(p.size && sizes.includes(p.size) ? p.size : (sizes[0] ?? imageSize))
      if (p.ratio) setImageRatio(p.ratio)
      setTab('image')
    } else {
      if (p.model && videoModels[p.model] !== undefined) setSelectedVideoModel(p.model)
      if (p.size) setVideoResolution(p.size)
      if (p.ratio) setVideoAspectRatio(p.ratio)
      if (p.mode === 'text' || p.mode === 'keyframe' || p.mode === 'reference') setVideoMode(p.mode)
      if (p.seconds) setVideoDuration(p.seconds)
      setTab('video')
    }
    setNotice(t('已应用预设「{0}」', [p.name]))
  }, [imageModels, videoModels, selectedImageModel, imageSize, selectedVideoModel])

  /**
   * 把当前参数存成命名预设。
   * @param name - 用户输入的名字（空名直接忽略，不弹错误打断输入）。
   */
  const handleSavePreset = useCallback((name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const base: Omit<StudioPreset, 'id'> = tab === 'video'
      ? { kind: 'video', name: trimmed, model: selectedVideoModel, size: videoResolution, ratio: videoAspectRatio, mode: videoMode, seconds: videoDuration }
      : { kind: 'image', name: trimmed, model: selectedImageModel, size: imageSize, ratio: imageRatio }
    setPresets(pushPreset(base))
    setNotice(t('已存为预设「{0}」', [trimmed]))
  }, [tab, selectedImageModel, imageSize, imageRatio, selectedVideoModel, videoResolution, videoAspectRatio, videoMode, videoDuration])

  /** 删除一个预设（内置的也允许删，删了不会被重新种回来）。 */
  const handleDeletePreset = useCallback((id: string) => {
    setPresets(removePreset(id))
  }, [])

  // ── T5：视频续接 ─────────────────────────────────────────────────────────

  /**
   * 「以此帧续接下一段」：把上一段的地址当作新任务的首帧。
   *
   * MVP 直接把**视频地址**塞进 firstFrame（同一地址可被当作帧源使用）。
   * 真正的抽帧要 ffmpeg，那在宿主侧、不在本模块作用域内 —— 界面与交付说明
   * 都如实标注，不假装我们已经抽好了帧。
   * @param url - 上一段视频地址。
   */
  const handleContinueVideo = useCallback((url: string) => {
    setTab('video')
    setVideoMode('keyframe')
    setFirstFrame(url)
    setLastFrame('')
    setNotice(t('已把上一段设为首帧：改写提示词即可生成下一段（当前直接传视频地址，真·抽帧需宿主配合）'))
  }, [])

  // ── T4：画布 → 生成页的跨节点动作 ────────────────────────────────────────

  /**
   * 写到提示词页：切页签 + 填 prompt。
   * 这两个 state 都在 panel 手里，画布只能通过回调拿（刻意不下沉）。
   * @param text - 节点正文。
   * @param target - 写到生图页还是生视频页。
   */
  const handleCanvasWritePrompt = useCallback((text: string, target: 'image' | 'video') => {
    setPrompt(text)
    setTab(target)
    setNotice(t('已写到提示词页，可继续修改后生成'))
  }, [])

  /**
   * 图片节点 → 图生视频：**直接入队**一个首帧任务（会产生费用）。
   * 画布侧会先弹一次轻确认，这里只负责排队与切页。
   * @param url - 图片地址（作为首帧）。
   * @param text - 节点里的提示词。
   */
  const handleCanvasToVideo = useCallback((url: string, text: string) => {
    const params: VideoJobParams = {
      kind: 'video',
      prompt: (text || '').trim() || '画面自然运动，镜头缓慢推近，保持主体一致',
      model: selectedVideoModel,
      mode: 'keyframe',
      seconds: videoDuration,
      size: videoResolution,
      ratio: videoAspectRatio,
      firstFrame: url,
    }
    setTab('video')
    queue.enqueue('video', jobLabel(params.prompt, 1), params)
    setNotice(t('已排队：图生视频任务（可在 dock 的队列里取消）'))
  }, [selectedVideoModel, videoDuration, videoResolution, videoAspectRatio])

  /**
   * 图片节点 → 作为参考图新建生图：只导航与预填，**不产生费用**。
   * @param url - 图片地址。
   * @param text - 节点提示词（为空则保留当前提示词）。
   */
  const handleCanvasToEdit = useCallback((url: string, text: string) => {
    setTab('image')
    if (!refImages.includes(url)) setRefImages([...refImages, url])
    if (text.trim()) setPrompt(text)
    setNotice(t('已把这张图放进参考图，写好提示词即可生成'))
  }, [refImages])

  /**
   * 文本节点 → 生成配图：**直接入队**一个图片任务（会产生费用）。
   * @param text - 文本节点正文。
   */
  const handleCanvasToImage = useCallback((text: string) => {
    const body = (text || '').trim()
    if (!body) return
    const seeds: Array<number | undefined> = [seedFor(0)]
    setTab('image')
    queue.enqueue('image', jobLabel(body, 1), {
      kind: 'image',
      prompt: body,
      model: selectedImageModel,
      size: imageSize,
      ratio: imageRatio,
      seeds,
      batch: 1,
    })
    setNotice(t('已排队：配图任务（可在 dock 的队列里取消）'))
  }, [seedFor, selectedImageModel, imageSize, imageRatio])

  /**
   * 视频节点 → 抽帧再编辑：切到生视频页并把该视频地址设为首帧。
   * 与 T5 的续接同一套限制：真·抽帧需宿主 ffmpeg，这里先直接传地址。
   * @param url - 视频地址。
   * @param text - 节点提示词。
   */
  const handleCanvasVideoContinue = useCallback((url: string, text: string) => {
    setTab('video')
    setVideoMode('keyframe')
    setFirstFrame(url)
    setLastFrame('')
    if (text.trim()) setPrompt(text)
    setNotice(t('已把该视频地址设为首帧：确认提示词后生成（真·抽帧需宿主配合）'))
  }, [])

  // ═════════════════════════════════════════════════════════════════════════
  // ── 页面槽位：懒挂载 + 页级错误边界（1.1.8 · T3）─────────────────────────
  // ═════════════════════════════════════════════════════════════════════════

  /** 当前激活的页面槽位。 */
  const activePage = pageOfTab(tab)
  /**
   * 本次要挂载的页面 = 已挂过的 + 当前激活的。
   *
   * 在**渲染期**补齐而不是放 effect 里：放 effect 会让首次切过去的那一帧
   * 先画一个空容器再挂内容，肉眼就是闪一下。React 允许在同一组件的渲染期
   * 调 setState（会立刻重渲染一次并丢弃本次输出），这里正是该用的地方；
   * React 缺失时 setState 是空实现，局部变量 `pages` 仍然包含当前页，不影响渲染。
   */
  let pages = mountedPages
  if (!pages.includes(activePage)) {
    pages = [...mountedPages, activePage]
    setMountedPages(pages)
  }

  /** 「仅重载此页」：把这一页连边界一起重建（key 变了就整个重挂）。 */
  const reloadPage = (id: string): void => {
    setPageNonce((prev: Record<string, number>) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
  }

  /**
   * 给一个页面包上错误边界。
   *
   * 拿得到 class 边界（真 React）时它是**真边界**：子树渲染抛错只崩这一页；
   * 拿不到时退化成透传组件 —— 那种环境里子树异常抓不到，只能靠下面
   * pageContent 的 try/catch 兜「构建期」的错（局限见交付说明）。
   */
  const guard = (id: string, content: unknown): unknown => {
    const Boundary: any = pageBoundary() ?? pagePassthrough
    return createElement(Boundary, {
      key: `${id}:${pageNonce[id] ?? 0}`,
      page: id,
      onReload: () => { reloadPage(id) },
    }, content)
  }

  /** 构建页内容：把 createElement 这段包进 try/catch（退化方案的第一道网）。 */
  const pageContent = (id: string, build: () => unknown): unknown => {
    try {
      return build()
    } catch (e) {
      return pageCrashCard(id, e, () => { reloadPage(id) })
    }
  }

  /** 全宽页的组件分发（顺序与导航 rail 一致）。 */
  const fullPageContent = (page: string): unknown => {
    switch (page) {
      case 'expert':
        return createElement(PromptExpertPanel, {
          textModels,
          onUseForImage: (text) => { setPrompt(text); setTab('image') },
          onUseForVideo: (text) => { setPrompt(text); setTab('video') },
        })
      case 'anchor':
        return createElement(AnchorPanel)
      case 'ohstory':
        return createElement(OhStoryPanel, { sendTask: sendToSession })
      case 'bgvideo':
        return createElement(BgVideoPanel)
      case 'mv':
        return createElement(MvPanel)
      case 'novel-split':
        return createElement(NovelSplitPanel)
      case 'toolbox':
        return createElement(ToolboxPanel)
      case 'videoparse':
        return createElement(VideoparsePanel)
      case 'wechat':
        return createElement(WechatPanel)
      case 'vpt':
        return createElement(VptPanel, { textModels })
      case 'cover':
        return createElement(CoverPanel, { imageModels })
      case 'characters':
        return createElement(CharactersPanel)
      case 'library':
        /*
         * 1.2.0 · T1：跨页产物总览。
         *
         * 走的是与其它全宽页完全相同的分发 —— 懒挂载（挂过就不再卸载）由
         * renderPage 的 pages 机制天然覆盖，本页的筛选词、大图状态因此在
         * 切走再切回来之后原样保留。
         */
        return createElement(MediaLibraryPanel, {
          refImages,
          // 复用 panel 的 setRefImages：参考图只有一份真相，页里不另存一份
          onInsertRefImages: (urls: string[]) => {
            setRefImages((prev: string[]) => {
              const next = [...prev]
              for (const u of urls) if (!next.includes(u)) next.push(u)
              return next
            })
          },
          onGoImage: () => { setTab('image') },
        })
      case 'settings':
        // 1.9.1：设置页分类后，打开耗时与任务提醒卡归入「高级」分类（由 ModelConfigPanel 内部分栏渲染），
        // 不再常驻设置页顶部；默认页签只显示「模型与密钥」相关内容。
        return createElement(ModelConfigPanel, {
          advancedTop: createElement('div', { 'data-agnes-settings-advanced-top': '' },
            createElement(OpenMetrics, { times: openTimes }),
            // 1.4.0 · A10：任务提醒设置（完成/失败开关、声音、通知权限）
            createElement(TaskNotifyCard),
          ),
        })
      default:
        return createElement(ModelConfigPanel, {})
    }
  }

  /**
   * 渲染一个页面槽位：边界 → 显隐容器 → 内容。
   *
   * 显隐用 `display:none` 而不是卸载：切回去时页内状态（输入框、轮询、
   * 展开的菜单）全都还在。工作区例外 —— 它的根节点自带布局类，靠传进去的
   * `inactive` 自己加内联 display:none，外面不再套一层（多套一层会破坏
   * `.agnes-main > .agnes-body` 的布局约定）。
   */
  const renderPage = (page: string): unknown => {
    const active = page === activePage

    if (page === 'workspace') {
      return guard('workspace', createElement(ImageVideoWorkspace, {
        inactive: !active,
        tab,
        // P7 契约（lead 定名，避免与数值种子 prop `seed` 冲突）：
        // 带进来的参考图 / 首帧种子；工作区消费后回调清空
        panelSeed: pendingSeed,
        onPanelSeedConsumed: () => setPendingSeed(null),
        paramsOpen,
        // 停止 =交给队列：图片断请求、视频只停止等待（话术见 stopCurrentJob）
        onCancel: stopCurrentJob,
        notice,
        history,
        onShowHistory: (item) => {
          setBatchResults([])
          // T1：大图优先用本地副本；厂商 URL 留作 fallback，副本挂了还能看原图
          setResult(item.mediaUrl
            ? { type: item.type, url: item.mediaUrl, fallbackUrl: item.url }
            : { type: item.type, url: item.url })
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
        loadingText: loadingText || (loading
          ? (jobs.find((j: JobRecord) => j.status === 'running')?.kind === 'video' ? t('视频生成中...') : t('生成图片中...'))
          : ''),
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
        // T5：视频结果 → 以此帧续接下一段
        onContinueVideo: handleContinueVideo,
        // T2：提交前校验的说明（首尾帧缺首帧时禁用生成按钮）
        blockReason,
        // T2：命名预设
        presets,
        onApplyPreset: handleApplyPreset,
        onSavePreset: handleSavePreset,
        onDeletePreset: handleDeletePreset,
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
        compareModels,
        onCompareModelsChange: setCompareModels,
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
        nativeAudio,
        onNativeAudioChange: setNativeAudio,
        refImages,
        onRefImagesChange: setRefImages,
        onFirstFrameChange: setFirstFrame,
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
          // 必须是字面量 'image'：裸标识符会在点击批量小样时抛 ReferenceError
          // （2026-12-15 发现：TS2552 在基线里存在往往被当成“历史噪音”滑过）
          if (item) setResult({ type: 'image', url: item.url })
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
      }))
    }

    const style = page === 'canvas'
      ? (active
          ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }
          : { display: 'none' })
      : (active
          ? { flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column' }
          : { display: 'none' })

    return guard(page, createElement('div', {
      style,
      'data-ag-page': page,
    },
      pageContent(page, () => (page === 'canvas'
        ? createElement(CanvasPanel, {
            textModels,
            imageModels,
            videoModels,
            // 1.2.0 · T3：画布的撤销快捷键挂在 document 上，必须知道本页是否隐藏
            inactive: !active,
            // T4：跨节点动作 —— setTab / setPrompt / 队列都在 panel 手里
            onWritePrompt: handleCanvasWritePrompt,
            onImageToVideo: handleCanvasToVideo,
            onImageToEdit: handleCanvasToEdit,
            onTextToImage: handleCanvasToImage,
            onVideoContinue: handleCanvasVideoContinue,
          })
        : fullPageContent(page))),
    ))
  }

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
      onOpenSettings: () => {
        setGuideOpen(false)
        setTab('settings')
      },
    }) : null,
    // ── Workspace: vertical nav rail + content ──
    createElement('div', { className: 'agnes-shell' },
      createElement(NavRail, {
        tab,
        onSelect: (id) => setTab(id as TabType),
        // 主操作固定挂在 dock 右端：导航全列出，动作仍然在动线终点；
        // 队列徽标常驻在最右（没有任务时它自己返回 null，不占位）。
        trailing: createElement('div', { className: 'agnes-dock-trailing' },
          (tab === 'image' || tab === 'video')
            ? createElement('div', { className: 'agnes-dock-primary' },
                createElement('button', {
                  className: 'agnes-btn agnes-btn-ghost agnes-dock-params',
                  onClick: () => {
                    const next = !paramsOpen
                    setParamsOpen(next)
                    try { localStorage?.setItem(PARAMS_OPEN_KEY, next ? '1' : '0') } catch { /* ignore */ }
                  },
                  title: paramsOpen ? t('收起参数区，让画面更大') : t('展开参数区'),
                }, paramsOpen ? t('收起参数') : t('参数')),
                createElement('button', {
                  className: 'agnes-btn agnes-btn-primary agnes-dock-go',
                  // 生成中**不**禁用：再点一次就是排队（T1 的连点排 N 个）。
                  // 只有「没写提示词」和「提交前校验没过」才拦。
                  disabled: loadingState || !prompt.trim() || blockReason !== '',
                  title: blockReason
                    || (loadingState ? t('场景生成进行中，稍后再排队')
                      : jobs.some((j: JobRecord) => j.status === 'queued') ? t('队列里还有任务，点一下继续排队') : ''),
                  onClick: tab === 'image' ? handleGenerateImage : handleGenerateVideo,
                  // 文案恒定是「生成」：这个按钮的语义已经变成「入队」，
                  // 生成中的进度在预览区（骨架 + 秒表）里看，按钮不兼职当状态灯
                }, jobs.some((j: JobRecord) => j.status === 'queued')
                  ? t('生成（{0} 排队）', [jobs.filter((j: JobRecord) => j.status === 'queued').length])
                  : t('生成')),
              )
            : null,
          createElement(QueueChip, {
            jobs,
            open: queueOpen,
            onToggle: () => setQueueOpen((v: boolean) => !v),
            onCancel: (id: string) => queue.cancel(id),
            onRetry: (id: string) => queue.retry(id),
            onResume: handleResumeRemote,
            onClear: () => queue.clearFinished(),
            notice: queueNotice,
          }),
        ),
      }),
      createElement('div', { className: 'agnes-main' },

    // ── Content area（T3：首次激活才挂载，之后保持挂载，切回去不丢状态）──
    ...pages.map(renderPage),

      ),
    ),
    // ── Status bar ──

    createElement('div', { className: 'agnes-statusbar' },
      createElement('div', { className: 'agnes-status-dot' }),
      createElement('span', null, keyStatus === 'missing' ? t('API 未连接（缺 Key）') : t('API 已连接')),
      // 1.4.0 D3：首启三步清单收进状态栏（胶囊触发 + 点开浮层），不占内容区、不遮控件
      createElement(OnboardingChecklist, {
        onOpenPage: (id: string) => { if (isKnownTab(id)) setTab(id as TabType) },
        onOpenSettings: () => setTab('settings'),
      }),
      keyStatus === 'missing' ? createElement('button', {
        className: 'agnes-statusbar-link',
        onClick: () => setGuideOpen(true),
      }, t('如何配置 Key')) : null,
      project ? createElement('span', null, t('{0} 个场景', [project.scenes.length])) : null,
      result ? createElement('span', null, t('已生成 {0}', [result.type === 'image' ? t('图片') : t('视频')])) : null,
      // 队列状态常驻状态栏：dock 可以横向滑走，这里保证随时看得到
      (() => {
        const running = jobs.filter((j: JobRecord) => j.status === 'running').length
        const queued = jobs.filter((j: JobRecord) => j.status === 'queued').length
        if (running === 0 && queued === 0) return null
        return createElement('span', {
          style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', fontVariantNumeric: 'tabular-nums' },
          title: t('生成队列（点 dock 右侧的 ⚡ 可逐条取消 / 重试）'),
        }, t('{0} 运行 · {1} 排队', [running, queued]))
      })(),
      (tab === 'image' || tab === 'video') ? createElement('span', {
        style: { marginLeft: 'auto', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' },
      }, tab === 'image'
        ? `${getModelDisplayName(selectedImageModel, imageModels).split('(')[0].trim()}`
        : `${getModelDisplayName(selectedVideoModel, videoModels).split('(')[0].trim()}`) : null,
    ),

    // ── Modals ──
    // 1.4.0 · P7 契约：命令面板 ⌘K 与首启三步清单（桩阶段返回 null，不占位）
    createElement(CommandPalette, {
      onOpenPage: (id: string) => { if (isKnownTab(id)) setTab(id as TabType) },
      onOpenSettings: () => setTab('settings'),
    }),
    createElement(AddModelModal, {
      open: showAddModelModal,
      draft: newModel,
      onDraftChange: setNewModel,
      onClose: () => setShowAddModelModal(false),
      onConfirm: handleAddCustomModel,
    }),
  )
}
