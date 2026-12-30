/**
 * 跨页「生成产物」总览页（1.2.0 · T1）。
 *
 * 【为什么有这一页】1.1.9 起每次生成都会把结果落盘到宿主 dataRoot（`agent/save`
 * 拿回 rel/mediaUrl），历史条里也留了本地副本 —— 但那只覆盖「本页签刚生成的」。
 * 短剧、口播、封面、画布……各页签各自产出的文件散在十几个目录里，用户换个页签
 * 就找不回上一张满意的图。宿主侧 `mediaRoots()` 扫目录的能力已经实现，
 * 这一页就是它唯一的消费者：一个网格把所有产物摊开，再按来源 / 关键词收窄。
 *
 * 【三条硬约定】
 *  1. **只用宿主返回的 `url` 展示**，绝不用 `rel` 自己拼 —— `rel` 已含 `agent/`
 *     前缀，拼出来必然 404（1.1.9 踩过）；
 *  2. **接口不存在也能看**（旧宿主 404）：降级成一行说明 + 重试，而不是白屏；
 *  3. **缩略图挂了就藏掉那一项**：索引里可能有已被清理的文件，`onError` 换破图
 *     占位只会让人以为整页坏了。
 *
 * 样式见 `styles/34-media-library.ts`（需 lead 在 styles.ts 注册，见交付说明）。
 */
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t } from './i18n.ts'
import { injectStyles } from './styles.ts'
import { copyTextToClipboard } from './file-actions'
import { AgnesImage } from './drag-image.tsx'
import { ImageLightbox } from './image-lightbox.tsx'
import { openMediaInSidebar } from './sidebar-tab.tsx'
import { openPanelPage } from './nav-bus.ts'
import {
  ALL_PROJECTS,
  ProjectBar,
  UNASSIGNED_PROJECT,
  loadProjects,
  readStoredProject,
  writeStoredProject,
  type ProjectView,
} from './project-bar.tsx'

/** 契约：`GET /agnes-studio/api/media/index` 返回的 items 元素。 */
export interface MediaLibraryItem {
  /** 相对 dataRoot 的落盘路径。只用于「复制 rel」，**不许拿它拼 URL**。 */
  rel: string
  /** 宿主派生的可访问地址，展示一律用它。 */
  url: string
  /** 文件种类（image / video …，宿主说了算，客户端只做弱判断）。 */
  kind: string
  /** 来源目录名（agent-images / dramas / anchors …）。 */
  source: string
  /** 字节数；宿主没给就是 0。 */
  bytes: number
  /** 修改时间；单位按秒或毫秒都能容错（见 fmtTime）。 */
  mtime: number
  /** 1.4.0 D7：侧车里的用户标签（没有侧车时为空数组）。 */
  tags?: string[]
  /** 1.4.0 D7：侧车里的备注。 */
  note?: string
  /** 1.4.0 D1：侧车里的来源 URL。 */
  sourceUrl?: string
  /** 1.4.0 D5：侧车里的项目 id。 */
  projectId?: string
  /** 1.4.0 D1：配方参数摘要（prompt / model / size …）。 */
  params?: Record<string, unknown>
}

/** 本页 props。 */
export interface MediaLibraryProps {
  /** 生图页当前的参考图清单：用来把动作标成「已在参考」。 */
  refImages: string[]
  /** 插入参考图（回调直通 panel 的 setRefImages，本页不自己存一份）。 */
  onInsertRefImages: (urls: string[]) => void
  /** 插完之后跳去生图页（不插也能跳，作为动线出口）。 */
  onGoImage?: () => void
}

/** 索引接口地址（与宿主契约逐字一致）。 */
const INDEX_API = '/agnes-studio/api/media/index'
/** 1.4.0 · 存储统计 / 清理 / 资产元数据 / 参数读取。 */
const STORAGE_STATS_API = '/agnes-studio/api/storage/stats'
const STORAGE_CLEANUP_API = '/agnes-studio/api/storage/cleanup'
const ASSET_META_API = '/agnes-studio/api/asset/meta'
const ASSET_INSPECT_API = '/agnes-studio/api/asset/inspect'
/** 1.3.0：质量评分（ffmpeg 本地指标）/ 美学分（视觉模型）接口。 */
const QUALITY_SCORE_API = '/agnes-studio/api/quality/score'
const QUALITY_VISION_API = '/agnes-studio/api/quality/vision'
/** 一次最多评分 16 张：与宿主上限一致，超了宿主回 400。 */
const MAX_SCORE_ITEMS = 16
/** 单次请求的条数上限：契约里宿主默认 500、封顶 1000，这里取默认档。 */
const PAGE_LIMIT = 500
/** 关键词输入 → 服务端 q 的防抖（毫秒）。 */
const SEARCH_DEBOUNCE_MS = 400

/** 质量等级中文映射（引擎给英文枚举，界面必须说人话）。 */
const GRADE_LABEL: Record<string, string> = {
  excellent: '优秀', good: '良好', fair: '一般', poor: '较差', invalid: '无效',
}
/** 人脸同一人判定中文映射。 */
const FACE_LABEL: Record<string, string> = { yes: '一致', no: '不一致', unknown: '不确定' }

/** 一条产物的质量评分结果（客户端视图态）。 */
interface QualityEntry {
  ok: boolean
  valid: boolean
  score: number
  grade: string
  error?: string
  best?: boolean
}

/** 一条产物的美学分结果（客户端视图态）。 */
interface VisionEntry {
  error?: string
  aesthetic?: number
  notes?: string
  /** 本次评分是否带了参考图；没带时不显示人脸一致性，避免误导。 */
  referenceUsed?: boolean
  samePerson?: string
  consistency?: number | null
  warnings?: string[]
}

/** 与卡片渲染同口径：只有非 video / 非 other 才当图片类条目。 */
function isImageKind(kind: string): boolean {
  return kind !== 'video' && kind !== 'other'
}

/** 一次读取的结果（三态之外再细分失败原因）。 */
type LoadOutcome =
  | { state: 'ok'; items: MediaLibraryItem[] }
  /** 旧宿主没有这条路由（404）：不是「没产物」，是「宿主还不会扫」。 */
  | { state: 'unsupported' }
  | { state: 'failed'; detail: string }

/** 只认形状合法的条目：宿主返回的数组里混进脏数据时，坏一条不能坏一页。 */
function isMediaLibraryItem(v: unknown): v is MediaLibraryItem {
  if (v === null || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.rel === 'string' && o.rel !== ''
    && typeof o.url === 'string' && o.url !== ''
}

/**
 * 读一次产物索引。
 * @param source - 来源目录名；`all` 表示不筛。
 * @param q - 关键词（服务端过滤，见契约 q 参数）。
 * @param projectFilter - 项目筛选：'all' / 'unassigned' / 项目 id。
 * @param tag - 标签筛选（空串不筛）。
 * @returns 三态结果；网络/契约问题一律落成 failed，不向渲染层抛异常。
 */
async function loadIndex(source: string, q: string, projectFilter = ALL_PROJECTS, tag = ''): Promise<LoadOutcome> {
  try {
    const params = new URLSearchParams()
    if (source !== 'all') params.set('source', source)
    if (q) params.set('q', q)
    if (tag !== '' && tag !== 'all') params.set('tag', tag)
    if (projectFilter !== ALL_PROJECTS && projectFilter !== UNASSIGNED_PROJECT && projectFilter !== '') {
      params.set('projectId', projectFilter)
    }
    params.set('limit', String(PAGE_LIMIT))
    const resp = await fetch(`${INDEX_API}?${params.toString()}`, { credentials: 'same-origin' })
    if (resp.status === 404) return { state: 'unsupported' }
    if (!resp.ok) return { state: 'failed', detail: `HTTP ${resp.status}` }
    const data = await resp.json().catch(() => null) as { ok?: boolean; items?: unknown } | null
    // 宿主的「扫描失败」按契约返回 { ok: true, items: [] } —— 那是空态不是错误；
    // ok 不为 true 或 items 不是数组才是响应不合规。
    if (data === null || data.ok !== true || !Array.isArray(data.items)) {
      return { state: 'failed', detail: t('响应不符合索引契约') }
    }
    let list = (data.items as unknown[]).filter(isMediaLibraryItem)
    // 「未归档」= 没有 projectId 的条目：宿主不支持否定过滤，客户端再筛一遍
    if (projectFilter === UNASSIGNED_PROJECT) list = list.filter(it => it.projectId === undefined || it.projectId === '')
    return { state: 'ok', items: list }
  } catch (e) {
    return { state: 'failed', detail: e instanceof Error ? e.message : String(e) }
  }
}

/** 字节数 → 人类可读（没给就返回空串，不编 0KB）。 */
function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 修改时间 → 本地时间串（宿主给秒或毫秒都能容错）。 */
function fmtTime(mtime: number): string {
  if (!Number.isFinite(mtime) || mtime <= 0) return ''
  // 2001 年之前的毫秒时间戳不会出现在产物目录里，故 <1e12 判为秒
  const ms = mtime < 1e12 ? mtime * 1000 : mtime
  try { return new Date(ms).toLocaleString() } catch { return '' }
}

/** rel → 文件名（网格卡片的标签；完整 rel 放在 title 里）。 */
function baseName(rel: string): string {
  const cut = Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\'))
  return cut >= 0 ? rel.slice(cut + 1) : rel
}

/** 存储统计（GET /storage/stats）。 */
interface StorageStatsView {
  total: { bytes: number; files: number }
  bySource?: Array<{ source: string; bytes: number; files: number }>
}

/** 字节数展示：0 也显示 0 B（看板里不能凭空消失）。 */
function fmtSizeOrZero(bytes: number): string {
  return fmtSize(bytes) || '0 B'
}

/** 标签输入 → 去重数组（支持英文逗号与中文逗号分隔）。 */
function parseTagInput(text: string): string[] {
  const out: string[] = []
  for (const part of String(text ?? '').split(/[,，]/)) {
    const tag = part.trim()
    if (tag === '' || out.includes(tag)) continue
    out.push(tag)
  }
  return out
}

/** 参数读取结果的来源标签。 */
const ASSET_SOURCE_LABEL: Record<string, string> = {
  agnes: '自有（Agnes）',
  a1111: 'A1111',
  comfyui: 'ComfyUI',
  unknown: '未知',
}

/** 从参数元数据里抽出的展示字段。 */
interface InspectFields {
  prompt?: string
  negativePrompt?: string
  model?: string
  size?: string
  ratio?: string
  mode?: string
  seconds?: string
  seed?: number
  settings?: string
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** ComfyUI 的 prompt 是节点图：尽量捞出文本输入（找不到就留给原始 JSON）。 */
function collectComfyTexts(node: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 6 || node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const item of node) collectComfyTexts(item, depth + 1, out)
    return out
  }
  if (!isPlainRecord(node)) return out
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && /^(text|prompt|positive|negative|Text)$/i.test(key) && value.trim() !== '') {
      if (out.length < 4 && !out.includes(value) && value.length <= 4000) out.push(value)
    } else {
      collectComfyTexts(value, depth + 1, out)
    }
  }
  return out
}

/**
 * 把 /asset/inspect 返回的 meta 归一成展示字段。
 * 来源可能是自有侧车（recipe / params）、A1111（prompt + settings 文本）或 ComfyUI（节点图）。
 */
function extractInspectFields(meta: unknown): InspectFields {
  const out: InspectFields = {}
  if (!isPlainRecord(meta)) return out
  const recipe = isPlainRecord(meta.recipe) ? meta.recipe : {}
  const params = isPlainRecord(meta.params) ? meta.params : {}
  const pick = (key: string): unknown => (recipe[key] !== undefined
    ? recipe[key]
    : params[key] !== undefined
      ? params[key]
      : meta[key])
  const prompt = pick('prompt')
  if (typeof prompt === 'string' && prompt.trim() !== '') out.prompt = prompt
  else if (isPlainRecord(prompt)) {
    const texts = collectComfyTexts(prompt)
    if (texts.length > 0) out.prompt = texts.join('\n')
  }
  const negative = pick('negativePrompt')
  if (typeof negative === 'string' && negative.trim() !== '') out.negativePrompt = negative
  for (const key of ['model', 'size', 'ratio', 'mode'] as const) {
    const value = pick(key)
    if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim()
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = String(value)
  }
  const seconds = pick('seconds')
  if (typeof seconds === 'string' && seconds.trim() !== '') out.seconds = seconds.trim()
  else if (typeof seconds === 'number' && Number.isFinite(seconds)) out.seconds = String(seconds)
  const seed = pick('seed')
  if (typeof seed === 'number' && Number.isFinite(seed)) out.seed = seed
  else if (typeof seed === 'string' && /^\d+$/.test(seed.trim())) out.seed = Number(seed.trim())
  // A1111：prompt 已在 meta.prompt；参数在 settings 文本里（"Steps: 20, Seed: 123, Size: 512x512, Model: ..."）
  const settings = typeof meta.settings === 'string' ? meta.settings : ''
  if (settings !== '') {
    out.settings = settings
    if (out.size === undefined) {
      const m = /(?:^|,\s*)Size:\s*([^,]+)/i.exec(settings)
      if (m) out.size = m[1]!.trim()
    }
    if (out.seed === undefined) {
      const m = /(?:^|,\s*)Seed:\s*(\d+)/i.exec(settings)
      if (m) out.seed = Number(m[1])
    }
    if (out.model === undefined) {
      const m = /(?:^|,\s*)Model:\s*([^,]+)/i.exec(settings)
      if (m) out.model = m[1]!.trim()
    }
  }
  if (out.prompt === undefined && typeof meta.parameters === 'string') {
    const raw = meta.parameters
    const cut = raw.search(/\n(?:Negative prompt:|Steps:\s)/)
    const text = (cut >= 0 ? raw.slice(0, cut) : raw).trim()
    if (text !== '') out.prompt = text
  }
  return out
}

/** 一条产物参数读取的视图态。 */
interface InspectState {
  rel: string
  name: string
  busy: boolean
  ok: boolean
  source: string
  meta?: Record<string, unknown>
  error?: string
}

/**
 * 产物总览页。
 * @param props - 数据与回调。
 */
export function MediaLibraryPanel(props: MediaLibraryProps): unknown {
  injectStyles()
  const { refImages, onInsertRefImages, onGoImage } = props

  /** 读取状态：loading 首屏 / ready 有结果（可能 0 条）/ failed 读取失败。 */
  const [status, setStatus] = useState('loading')
  /** 最近一次失败的细节（unsupported 时写「宿主暂不支持」）。 */
  const [failDetail, setFailDetail] = useState('')
  const [items, setItems] = useState([] as MediaLibraryItem[])
  /** 已见到的来源目录并集 —— 下拉选项只增不减：按 source 筛过之后列表只剩一列，
   *  若据此重建选项，下拉会自己塌掉，用户就没法再切回去。 */
  const [sources, setSources] = useState([] as string[])
  const [source, setSource] = useState('all')
  const [query, setQuery] = useState('')
  /** 已生效的关键词（防抖后的值）；回车会连同强制刷新一起推进它。 */
  const [appliedQuery, setAppliedQuery] = useState('')
  /** 手动刷新/重试的计数，只用来触发重读。 */
  const [reloadToken, setReloadToken] = useState(0)
  /** 加载失败的条目（rel → true）：网格里直接跳过，不留破图。 */
  const [broken, setBroken] = useState({} as Record<string, boolean>)
  /** 打开的大图；null = 关闭。 */
  const [zoom, setZoom] = useState(null as MediaLibraryItem | null)
  /** 大图本身也挂了时的占位开关（跟着 zoom 一起复位）。 */
  const [zoomBroken, setZoomBroken] = useState(false)
  /** 一次性提示（复制成功 / 已插入参考图）。 */
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef(null)
  /** ── 1.3.0 质量评分 / 自动挑最佳 ── */
  const [qualityBusy, setQualityBusy] = useState(false)
  const [qualityMap, setQualityMap] = useState({} as Record<string, QualityEntry>)
  const [qualityError, setQualityError] = useState('')
  /** ── 1.3.0 美学分 / 人脸一致性（参考图只在本次面板会话内记住）── */
  const [referenceUrl, setReferenceUrl] = useState('')
  const [visionBusyRel, setVisionBusyRel] = useState('')
  const [visionMap, setVisionMap] = useState({} as Record<string, VisionEntry>)
  /** 请求序号：防抖连续触发时，只认最后一次的响应。 */
  const seqRef = useRef(0)
  /** ── 1.4.0 D5 项目层 ── */
  const [projects, setProjects] = useState([] as ProjectView[])
  const [projectFilter, setProjectFilter] = useState(() => readStoredProject())
  /** ── 1.4.0 D7 标签筛选 + 存储统计 + 清理选择 ── */
  const [tags, setTags] = useState([] as string[])
  const [tag, setTag] = useState('all')
  const [stats, setStats] = useState(null as StorageStatsView | null)
  const [selected, setSelected] = useState({} as Record<string, boolean>)
  const [cleanupBusy, setCleanupBusy] = useState(false)
  /** 1.6.0：素材库多选图片合成 GIF 进行中。 */
  const [gifBusy, setGifBusy] = useState(false)
  /** 1.7.0：GIF 输出参数（图片合成与视频截取共用）。 */
  const [gifFps, setGifFps] = useState(2)
  const [gifSide, setGifSide] = useState(480)
  /** 1.7.0：视频截 GIF（弹层里的开始秒/时长与进行中状态）。 */
  const [videoGifBusy, setVideoGifBusy] = useState(false)
  const [videoGifStart, setVideoGifStart] = useState('0')
  const [videoGifDuration, setVideoGifDuration] = useState('5')
  /** ── 1.4.0 D7 资产元数据编辑（标签 / 备注 / 来源 URL）── */
  const [editingRel, setEditingRel] = useState(null as string | null)
  const [editTags, setEditTags] = useState('')
  const [editNote, setEditNote] = useState('')
  const [editSourceUrl, setEditSourceUrl] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  /** ── 1.4.0 D1 读取参数弹窗 ── */
  const [inspect, setInspect] = useState(null as InspectState | null)

  /** 弹一条 2.4s 后自动消失的提示。 */
  const flash = (msg: string): void => {
    setNotice(msg)
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => { setNotice('') }, 2400)
  }

  // 卸载时清掉定时器，避免对已卸载组件 setState
  useEffect(() => () => {
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
  }, [])

  // 1.4.0 D5：项目列表（选择器 + 「归入项目」共用一份真相）
  useEffect(() => {
    let alive = true
    void loadProjects().then((list) => {
      if (!alive) return
      setProjects(list)
      // 上次选的项目被删了：回落到「全部项目」，避免卡在一个不存在的筛选上
      const stored = readStoredProject()
      if (stored !== ALL_PROJECTS && stored !== UNASSIGNED_PROJECT && !list.some(p => p.id === stored)) {
        setProjectFilter(ALL_PROJECTS)
        writeStoredProject(ALL_PROJECTS)
      }
    })
    return () => { alive = false }
  }, [])

  // 1.4.0 D7：存储统计（跟刷新一起更新）
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const resp = await fetch(STORAGE_STATS_API, { credentials: 'same-origin' })
        if (!resp.ok) return
        const data = await resp.json().catch(() => null) as { ok?: boolean; total?: { bytes?: number; files?: number }; bySource?: unknown } | null
        if (!alive || data === null || data.ok !== true || data.total === undefined) return
        setStats({
          total: {
            bytes: Number(data.total.bytes) || 0,
            files: Number(data.total.files) || 0,
          },
          bySource: Array.isArray(data.bySource)
            ? (data.bySource as unknown[]).filter(isPlainRecord).map((row) => ({
                source: String(row.source ?? ''),
                bytes: Number(row.bytes) || 0,
                files: Number(row.files) || 0,
              }))
            : undefined,
        })
      } catch { /* 统计失败不影响产物列表 */ }
    })()
    return () => { alive = false }
  }, [reloadToken])

  // 关键词防抖：每敲一个字都打一次宿主接口没有意义（扫描是同步 IO）。
  // Enter 在 onKeyDown 里直接推进 appliedQuery，不等这 400ms。
  useEffect(() => {
    const t = setTimeout(() => { setAppliedQuery(query.trim()) }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [query])

  // 真正的读取：来源 / 关键词 / 项目 / 标签 / 手动刷新 任一变化都重读一次。
  useEffect(() => {
    let alive = true
    const seq = ++seqRef.current
    setStatus('loading')
    void loadIndex(source, appliedQuery, projectFilter, tag === 'all' ? '' : tag).then((outcome) => {
      // 已经被后来的请求取代，或组件已卸载：丢弃，避免旧响应盖掉新响应
      if (!alive || seq !== seqRef.current) return
      if (outcome.state === 'ok') {
        setItems(outcome.items)
        setBroken({})
        setSources((prev: string[]) => {
          const seen = new Set(prev)
          for (const it of outcome.items) if (it.source) seen.add(it.source)
          return [...seen].sort()
        })
        setTags((prev: string[]) => {
          const seen = new Set(prev)
          for (const it of outcome.items) {
            if (Array.isArray(it.tags)) for (const tg of it.tags) if (typeof tg === 'string' && tg !== '') seen.add(tg)
          }
          return [...seen].sort()
        })
        setStatus('ready')
      } else if (outcome.state === 'unsupported') {
        setFailDetail(t('当前宿主还没有产物索引接口（升级/重启 DSH 后可用）'))
        setStatus('error')
      } else {
        setFailDetail(outcome.detail)
        setStatus('error')
      }
    })
    return () => { alive = false }
  }, [source, appliedQuery, projectFilter, tag, reloadToken])

  /** 立即搜索（回车 / 搜索按钮）：推进关键词并强制重读一次。 */
  const applyNow = (): void => {
    setAppliedQuery(query.trim())
    setReloadToken((t: number) => t + 1)
  }

  /** 手动刷新：清掉已知的坏图标记再重读（文件可能又回来了）。 */
  const reload = (): void => {
    setBroken({})
    setSelected({})
    setReloadToken((t: number) => t + 1)
  }

  /** 切换清理选择。 */
  const toggleSelect = (rel: string, checked: boolean): void => {
    setSelected((prev: Record<string, boolean>) => {
      const next = { ...prev }
      if (checked) next[rel] = true
      else delete next[rel]
      return next
    })
  }

  /** 1.4.0 D5：把产物归入项目（projectId 为空串 = 取消归类）。 */
  const assignProject = async (item: MediaLibraryItem, projectId: string): Promise<void> => {
    try {
      const resp = await fetch(ASSET_META_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: item.rel, projectId }),
      })
      const data = await resp.json().catch(() => null) as { ok?: boolean; error?: string } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('归入项目失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      const project = projects.find((p: ProjectView) => p.id === projectId)
      flash(projectId === ''
        ? t('已取消项目归类')
        : t('已归入项目「{0}」', [project?.name ?? projectId]))
      reload()
    } catch (e) {
      flash(t('归入项目失败：{0}', [e instanceof Error ? e.message : String(e)]))
    }
  }

  /** 1.4.0 D7：打开卡片内的资产编辑（标签 / 备注 / 来源 URL）。 */
  const startEdit = (item: MediaLibraryItem): void => {
    setEditingRel(item.rel)
    setEditTags(Array.isArray(item.tags) ? item.tags.join(', ') : '')
    setEditNote(typeof item.note === 'string' ? item.note : '')
    setEditSourceUrl(typeof item.sourceUrl === 'string' ? item.sourceUrl : '')
  }

  const cancelEdit = (): void => {
    setEditingRel(null)
    setEditTags('')
    setEditNote('')
    setEditSourceUrl('')
  }

  /** 保存资产元数据（POST /asset/meta），成功后刷新列表。 */
  const saveMeta = async (item: MediaLibraryItem): Promise<void> => {
    if (editBusy) return
    setEditBusy(true)
    try {
      const resp = await fetch(ASSET_META_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: item.rel,
          tags: parseTagInput(editTags),
          note: editNote,
          sourceUrl: editSourceUrl.trim(),
        }),
      })
      const data = await resp.json().catch(() => null) as { ok?: boolean; error?: string } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('保存失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      flash(t('已保存标签 / 备注'))
      cancelEdit()
      reload()
    } catch (e) {
      flash(t('保存失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setEditBusy(false)
    }
  }

  /** 1.6.0：把勾选的图片（按当前列表顺序）合成循环 GIF，落盘后刷新素材库。 */
  const gifSelected = async (): Promise<void> => {
    if (gifBusy) return
    const targets = visibleItems.filter((it: MediaLibraryItem) =>
      selected[it.rel] === true && isImageKind(it.kind) && !/\.gif$/i.test(it.rel))
    if (targets.length < 2) { flash(t('请先勾选至少 2 张图片（不含 GIF）')); return }
    setGifBusy(true)
    try {
      const resp = await fetch('/agnes-studio/api/media/gif', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rels: targets.map((it: MediaLibraryItem) => it.rel), fps: gifFps, maxSide: gifSide }),
      })
      const data = await resp.json().catch(() => null) as {
        ok?: boolean; error?: string; name?: string; frames?: number; fps?: number
      } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('GIF 合成失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      flash(t('已合成 GIF：{0}（{1} 张 → {2} fps 循环）', [data.name || '', data.frames || targets.length, data.fps || 2]))
      reload()
    } catch (e) {
      flash(t('GIF 合成失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setGifBusy(false)
    }
  }

  /**
   * 1.7.0：视频截取一段 → 循环 GIF（宿主 ffmpeg，按弹层里的开始秒/时长）。
   * 帧率 / 最长边沿用工具条上的 GIF 设置。
   */
  const gifFromVideo = async (item: MediaLibraryItem): Promise<void> => {
    if (videoGifBusy) return
    const start = Number(videoGifStart)
    const duration = Number(videoGifDuration)
    if (!Number.isFinite(start) || start < 0) { flash(t('起始秒不合法')); return }
    if (!Number.isFinite(duration) || duration <= 0) { flash(t('时长不合法')); return }
    setVideoGifBusy(true)
    try {
      const resp = await fetch('/agnes-studio/api/media/gif', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video: item.rel, start, duration, fps: gifFps, maxSide: gifSide }),
      })
      const data = await resp.json().catch(() => null) as {
        ok?: boolean; error?: string; name?: string; fps?: number; startSec?: number; durationSec?: number
      } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('GIF 合成失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      setZoom(null)
      flash(t('已合成视频 GIF：{0}（{1}s 起 {2}s，{3} fps）', [
        data.name || '', data.startSec ?? start, data.durationSec ?? duration, data.fps || gifFps,
      ]))
      reload()
    } catch (e) {
      flash(t('GIF 合成失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setVideoGifBusy(false)
    }
  }

  /** 1.4.0 D7：清理所选（移动到回收站，二次确认；确认后刷新列表）。 */
  const cleanupSelected = async (): Promise<void> => {
    if (cleanupBusy) return
    const rels = visibleItems.filter((it: MediaLibraryItem) => selected[it.rel] === true).map((it: MediaLibraryItem) => it.rel)
    if (rels.length === 0) { flash(t('先勾选要清理的产物')); return }
    if (rels.length > 500) { flash(t('一次最多清理 500 个文件，请分批选择')); return }
    let confirmed = true
    try {
      confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function'
        ? true
        : window.confirm(t('确定把选中的 {0} 个产物移到回收站吗？只移动文件（含侧车），不会立即删除，但列表里将不再出现。', [rels.length]))
    } catch { confirmed = true }
    if (!confirmed) return
    setCleanupBusy(true)
    try {
      const resp = await fetch(STORAGE_CLEANUP_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rels }),
      })
      const data = await resp.json().catch(() => null) as {
        ok?: boolean
        moved?: unknown[]
        failed?: unknown[]
        error?: string
      } | null
      if (!resp.ok || data === null || data.ok !== true) {
        flash(t('清理失败：{0}', [data?.error || `HTTP ${resp.status}`]))
        return
      }
      const moved = Array.isArray(data.moved) ? data.moved.length : 0
      const failed = Array.isArray(data.failed) ? data.failed.length : 0
      flash(failed > 0
        ? t('已清理 {0} 个，{1} 个失败', [moved, failed])
        : t('已清理 {0} 个产物（移入回收站）', [moved]))
      setSelected({})
      reload()
    } catch (e) {
      flash(t('清理失败：{0}', [e instanceof Error ? e.message : String(e)]))
    } finally {
      setCleanupBusy(false)
    }
  }

  /**
   * 1.4.0 B9：在右侧栏打开；服务不可用或类型不支持时回退页内查看器（不报错）。
   */
  const openInSidebar = (item: MediaLibraryItem): void => {
    let opened = false
    if (item.kind !== 'other' && item.url !== '') {
      opened = openMediaInSidebar(item.url, item.kind === 'video' ? 'video' : 'image', baseName(item.rel))
    }
    if (!opened) {
      setZoom(item)
      setZoomBroken(false)
    }
  }

  /** 1.4.0 D1：读取产物内嵌/侧车参数。 */
  const runInspect = async (item: MediaLibraryItem): Promise<void> => {
    setInspect({ rel: item.rel, name: baseName(item.rel), busy: true, ok: false, source: 'unknown' })
    try {
      const resp = await fetch(ASSET_INSPECT_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: item.rel }),
      })
      const data = await resp.json().catch(() => null) as {
        ok?: boolean
        source?: string
        meta?: Record<string, unknown>
        error?: string
      } | null
      if (!resp.ok || data === null || data.ok !== true) {
        setInspect({
          rel: item.rel,
          name: baseName(item.rel),
          busy: false,
          ok: false,
          source: typeof data?.source === 'string' ? data.source : 'unknown',
          error: data?.error || t('读取参数失败（HTTP {0}）', [resp.status]),
        })
        return
      }
      setInspect({
        rel: item.rel,
        name: baseName(item.rel),
        busy: false,
        ok: true,
        source: typeof data.source === 'string' ? data.source : 'unknown',
        meta: isPlainRecord(data.meta) ? data.meta : undefined,
      })
    } catch (e) {
      setInspect({
        rel: item.rel,
        name: baseName(item.rel),
        busy: false,
        ok: false,
        source: 'unknown',
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }

  /** 插入参考图（幂等：已在里面的不再重复插）。 */
  const insertRef = (item: MediaLibraryItem): void => {
    if (refImages.includes(item.url)) { flash(t('这张已经在参考图里了')); return }
    onInsertRefImages([item.url])
    flash(t('已加入参考图（共 {0} 张）', [refImages.length + 1]))
  }

  /** 复制 rel：粘给 Agent / 写脚本时用得上，比截图可靠。 */
  const copyRel = (item: MediaLibraryItem): void => {
    // 走统一 helper（内部判空剪贴板并捕获异常），失败不谎报成功
    void copyTextToClipboard(item.rel)
      .then((ok) => { flash(ok ? t('已复制 rel 路径') : t('复制失败（当前环境不支持剪贴板或浏览器限制）')) })
  }

  /** 缩略图加载失败：藏掉这一项而不是显示破图。 */
  const markBroken = (rel: string): void => {
    setBroken((prev: Record<string, boolean>) => (prev[rel] === true ? prev : { ...prev, [rel]: true }))
  }

  /** 当前可见条目（剔掉缩略图加载失败的）。工具条批量评分与网格共用同一份。 */
  const visibleItems = items.filter((it: MediaLibraryItem) => broken[it.rel] !== true)
  /** 1.5.0：灯箱里可左右切换的图片（当前可见条目里的 image 类）。 */
  const zoomImageItems = visibleItems.filter((it: MediaLibraryItem) => isImageKind(it.kind))
  const zoomImageIndex = zoom === null ? -1 : zoomImageItems.findIndex((it: MediaLibraryItem) => it.rel === zoom.rel)
  /** 批量评分只打当前可见的图片类条目（最多 16 个，按列表顺序；视频/其它跳过）。 */
  const scoreTargets = visibleItems.filter((it: MediaLibraryItem) => isImageKind(it.kind)).slice(0, MAX_SCORE_ITEMS)

  /**
   * 质量评分 / 自动挑最佳：把当前可见图片的媒体 URL 作为 ref 发给宿主。
   * 注意用 item.url（不是 rel 自己拼）：index 契约里 url 才是可访问地址。
   */
  const runQualityScore = async (): Promise<void> => {
    if (qualityBusy) return
    if (scoreTargets.length === 0) { flash(t('当前没有可评分的图片')); return }
    setQualityBusy(true)
    setQualityError('')
    setQualityMap({})
    try {
      const resp = await fetch(QUALITY_SCORE_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refs: scoreTargets.map((it: MediaLibraryItem) => it.url) }),
      })
      const data = await resp.json().catch(() => null) as {
        ok?: boolean
        error?: string
        results?: Array<Record<string, unknown>>
        top?: Array<Record<string, unknown>>
      } | null
      if (!resp.ok || data === null || data.ok !== true) {
        setQualityError(data?.error || t('质量评分失败（HTTP {0}）', [resp.status]))
        return
      }
      const results = Array.isArray(data.results) ? data.results : []
      const next: Record<string, QualityEntry> = {}
      results.forEach((r, i) => {
        const target = scoreTargets[i]
        if (target === undefined) return
        const scoreNum = Number(r.score)
        next[target.rel] = {
          ok: r.ok !== false,
          valid: r.valid !== false,
          score: Number.isFinite(scoreNum) ? scoreNum : 0,
          grade: typeof r.grade === 'string' ? r.grade : '',
          ...(typeof r.error === 'string' && r.error !== '' ? { error: r.error } : {}),
        }
      })
      const top = Array.isArray(data.top) ? data.top : []
      const bestIdx = top.length > 0 && typeof top[0]?.index === 'number' ? Number(top[0].index) : -1
      const bestItem = bestIdx >= 0 ? scoreTargets[bestIdx] : undefined
      if (bestItem !== undefined && next[bestItem.rel] !== undefined) {
        next[bestItem.rel] = { ...next[bestItem.rel]!, best: true }
      }
      setQualityMap(next)
      flash(bestItem !== undefined
        ? t('已评分 {0} 张，最佳：{1}', [results.length, baseName(bestItem.rel)])
        : t('已完成质量评分（没有可用候选图）'))
    } catch (e) {
      setQualityError(e instanceof Error ? e.message : String(e))
    } finally {
      setQualityBusy(false)
    }
  }

  /**
   * 单张美学分：有参考图时一起请求人脸一致性（宿主 engine 只在给了 reference
   * 时才解读 faces；没给时界面也不显示一致性，避免把 unknown 当结论）。
   */
  const runVisionScore = async (item: MediaLibraryItem): Promise<void> => {
    if (visionBusyRel !== '') return
    setVisionBusyRel(item.rel)
    try {
      const refUsed = referenceUrl !== ''
      const payload: Record<string, unknown> = { refs: [item.url] }
      if (refUsed) payload.reference = referenceUrl
      const resp = await fetch(QUALITY_VISION_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await resp.json().catch(() => null) as Record<string, unknown> | null
      if (!resp.ok || data === null || data.ok !== true) {
        const err = data !== null && typeof data.error === 'string' && data.error !== ''
          ? data.error
          : t('美学评分失败（HTTP {0}）', [resp.status])
        setVisionMap((prev: Record<string, VisionEntry>) => ({ ...prev, [item.rel]: { error: err } }))
        return
      }
      const faceSummary = data.faceSummary !== null && typeof data.faceSummary === 'object'
        ? data.faceSummary as Record<string, unknown>
        : null
      const aesthetic = Number(data.aesthetic)
      setVisionMap((prev: Record<string, VisionEntry>) => ({
        ...prev,
        [item.rel]: {
          aesthetic: Number.isFinite(aesthetic) ? aesthetic : undefined,
          notes: typeof data.notes === 'string' ? data.notes : '',
          referenceUsed: refUsed,
          samePerson: refUsed && faceSummary !== null && typeof faceSummary.samePerson === 'string'
            ? faceSummary.samePerson
            : 'unknown',
          consistency: refUsed && faceSummary !== null && typeof faceSummary.consistency === 'number'
            ? faceSummary.consistency
            : null,
          warnings: Array.isArray(data.warnings) ? (data.warnings as unknown[]).map(String) : [],
        },
      }))
    } catch (e) {
      setVisionMap((prev: Record<string, VisionEntry>) => ({
        ...prev, [item.rel]: { error: e instanceof Error ? e.message : String(e) },
      }))
    } finally {
      setVisionBusyRel('')
    }
  }

  /** 设 / 取消参考图（同一面板会话内记住；再点同一张即取消）。 */
  const toggleReference = (item: MediaLibraryItem): void => {
    if (referenceUrl === item.url) {
      setReferenceUrl('')
      flash(t('已取消参考图'))
      return
    }
    setReferenceUrl(item.url)
    flash(t('已设为参考图：{0}', [baseName(item.rel)]))
  }

  /** 一张产物卡片。 */
  const card = (item: MediaLibraryItem): unknown => {
    const inRef = refImages.includes(item.url)
    const isImg = isImageKind(item.kind)
    const q = qualityMap[item.rel]
    const v = visionMap[item.rel]
    const isRefImage = referenceUrl !== '' && referenceUrl === item.url
    const tip = [item.rel, [fmtSize(item.bytes), fmtTime(item.mtime)].filter(Boolean).join(' · ')]
      .filter(Boolean).join('\n')
    return createElement('div', { key: item.rel, className: 'agnes-lib-card' },
      createElement('button', {
        className: 'agnes-lib-thumb',
        title: `${tip}\n${t('点击打开大图')}`,
        onClick: () => { setZoom(item); setZoomBroken(false) },
        'aria-label': t('打开 {0}', [baseName(item.rel)]),
      },
        // 只有 image 才用 <img>：video 与 other（task.json / 字幕 / 发布文案）塞进
        // <img> 会必然 onError，于是被 markBroken 藏掉 —— 2026-12-15 真机实测
        // 61 项里 16 个 other 全部不可见（26%）。三类各给自己的占位。
        item.kind === 'video'
          ? createElement('span', { className: 'agnes-lib-video-mark' }, '🎬')
          : item.kind === 'other'
            ? createElement('span', { className: 'agnes-lib-file-mark', title: item.rel }, '📄')
            : createElement(AgnesImage, {
                src: item.url,
                alt: '',
                onError: () => { markBroken(item.rel) },
              }),
      ),
      createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
        createElement('input', {
          type: 'checkbox',
          checked: selected[item.rel] === true,
          title: t('选中用于清理（移入回收站）'),
          'aria-label': t('选择 {0}', [baseName(item.rel)]),
          style: { flex: '0 0 auto', margin: 0 },
          onChange: (e: Event) => { toggleSelect(item.rel, (e.target as HTMLInputElement).checked) },
          onClick: (e: Event) => { e.stopPropagation() },
        }),
        createElement('div', { className: 'agnes-lib-name', title: item.rel }, baseName(item.rel)),
      ),
      // ── 1.4.0 D7：标签 / 备注摘要 ──
      (Array.isArray(item.tags) && item.tags.length > 0) || (typeof item.note === 'string' && item.note !== '')
        ? createElement('div', {
            style: { display: 'flex', flexWrap: 'wrap', gap: '3px', padding: '0 2px', fontSize: '10px', lineHeight: 1.5, color: 'var(--ag-text-3, #6e80a3)' },
          },
            ...(Array.isArray(item.tags) ? item.tags : []).slice(0, 4).map((tg: string) =>
              createElement('span', {
                key: tg,
                style: { padding: '0 5px', borderRadius: '999px', border: '1px solid var(--ag-line, rgba(255,255,255,0.14))' },
              }, '#' + tg),
            ),
            typeof item.note === 'string' && item.note !== ''
              ? createElement('span', { title: item.note, style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' } }, item.note)
              : null,
          )
        : null,
      // ── 1.3.0 评分徽标（质量分 + 美学分）──
      (q !== undefined || v !== undefined)
        ? createElement('div', {
            className: 'agnes-lib-badges',
            style: { display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '0 8px 4px', fontSize: '11px', lineHeight: '1.5' },
          },
          q !== undefined
            ? createElement('span', {
                className: 'agnes-lib-quality',
                title: q.error
                  ? t('评分失败：{0}', [q.error])
                  : t('质量分 {0}（{1}）{2}', [q.score, t(GRADE_LABEL[q.grade] || q.grade || '未分级'), q.valid ? '' : t('：纯色/无效画面，不参与挑图')]),
                style: {
                  padding: '0 6px', borderRadius: '8px',
                  border: '1px solid var(--ag-line, rgba(255,255,255,0.15))',
                  color: q.best ? '#2ecc71' : 'var(--ag-text-2, #c3cbe0)',
                  fontWeight: q.best ? 600 : undefined,
                },
              }, q.ok
                ? t('{0} 分 · {1}{2}{3}', [q.score.toFixed(1), t(GRADE_LABEL[q.grade] || q.grade || '未分级'), q.best ? t(' · 最佳') : '', q.valid ? '' : t(' · 无效')])
                : t('评分失败：{0}', [q.error || t('未知原因')]))
            : null,
          v !== undefined
            ? (v.error
                ? createElement('span', {
                    className: 'agnes-lib-vision-badge',
                    title: v.error,
                    style: { padding: '0 6px', borderRadius: '8px', border: '1px solid rgba(255,107,107,0.4)', color: '#ff6b6b' },
                  }, t('美学分失败'))
                : createElement('span', {
                    className: 'agnes-lib-vision-badge',
                    title: [v.notes, ...(v.warnings || [])].filter(Boolean).join('\n') || t('视觉模型美学评审'),
                    style: { padding: '0 6px', borderRadius: '8px', border: '1px solid var(--ag-line, rgba(255,255,255,0.15))', color: 'var(--ag-text-2, #c3cbe0)' },
                  },
                  t('美学 {0}', [v.aesthetic ?? '—']) +
                  (v.referenceUsed
                    ? t(' · 人脸一致性：{0}{1}', [t(FACE_LABEL[v.samePerson || 'unknown'] || '不确定'), typeof v.consistency === 'number' ? t('（{0}）', [v.consistency]) : ''])
                    : t(' · 未设参考图（人脸一致性 unknown）'))))
            : null,
        )
        : null,
      createElement('div', { className: 'agnes-lib-card-actions' },
        createElement('button', {
          className: 'agnes-lib-act',
          disabled: inRef,
          title: inRef ? t('已经在参考图里') : t('把这张图加进生图页的参考图'),
          onClick: () => { insertRef(item) },
        }, inRef ? t('已在参考') : t('参考')),
        createElement('button', {
          className: 'agnes-lib-act',
          title: t('复制相对路径 rel（不要用它拼 URL）'),
          onClick: () => { copyRel(item) },
        }, t('复制')),
        createElement('button', {
          className: 'agnes-lib-act',
          title: t('放大查看'),
          onClick: () => { setZoom(item); setZoomBroken(false) },
        }, t('大图')),
        // 1.4.0 B9：在右侧栏打开；返回 false 时回退页内查看器
        createElement('button', {
          className: 'agnes-lib-act',
          title: t('在右侧栏打开'),
          onClick: () => { openInSidebar(item) },
        }, t('右侧栏')),
        // 1.4.0 D7：编辑标签 / 备注 / 来源 URL
        createElement('button', {
          className: 'agnes-lib-act',
          title: t('编辑标签 / 备注 / 来源 URL'),
          onClick: () => {
            if (editingRel === item.rel) cancelEdit()
            else startEdit(item)
          },
        }, editingRel === item.rel ? t('收起') : t('编辑')),
        // 1.4.0 D1：读取内嵌/侧车参数（图片卡片）
        isImg
          ? createElement('button', {
              className: 'agnes-lib-act',
              title: t('读取文件里的提示词 / 种子 / 尺寸等参数'),
              onClick: () => { void runInspect(item) },
            }, t('读取参数'))
          : null,
      ),
      // ── 1.4.0 D5：归入项目 ──
      projects.length > 0
        ? createElement('select', {
            className: 'agnes-lib-select',
            style: { width: '100%', maxWidth: '100%', fontSize: '10px', padding: '2px 4px' },
            value: typeof item.projectId === 'string' ? item.projectId : '',
            title: t('归入项目'),
            'aria-label': t('归入项目'),
            onChange: (e: Event) => { void assignProject(item, (e.target as HTMLSelectElement).value) },
          },
            createElement('option', { value: '' }, t('未归入项目')),
            ...projects.map((p: ProjectView) => createElement('option', { key: p.id, value: p.id }, p.name)),
          )
        : null,
      // ── 1.4.0 D7：内联资产编辑 ──
      editingRel === item.rel
        ? createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '4px 0' } },
            createElement('input', {
              className: 'agnes-lib-search',
              style: { fontSize: '10.5px', padding: '3px 6px' },
              value: editTags,
              placeholder: t('标签（逗号分隔）'),
              'aria-label': t('标签'),
              onChange: (e: Event) => setEditTags((e.target as HTMLInputElement).value),
            }),
            createElement('input', {
              className: 'agnes-lib-search',
              style: { fontSize: '10.5px', padding: '3px 6px' },
              value: editNote,
              placeholder: t('备注'),
              'aria-label': t('备注'),
              onChange: (e: Event) => setEditNote((e.target as HTMLInputElement).value),
            }),
            createElement('input', {
              className: 'agnes-lib-search',
              style: { fontSize: '10.5px', padding: '3px 6px' },
              value: editSourceUrl,
              placeholder: t('来源 URL（http/https）'),
              'aria-label': t('来源 URL'),
              onChange: (e: Event) => setEditSourceUrl((e.target as HTMLInputElement).value),
            }),
            createElement('div', { style: { display: 'flex', gap: '4px' } },
              createElement('button', {
                className: 'agnes-lib-act',
                disabled: editBusy,
                onClick: () => { void saveMeta(item) },
              }, t('保存')),
              createElement('button', {
                className: 'agnes-lib-act',
                disabled: editBusy,
                onClick: cancelEdit,
              }, t('取消')),
            ),
          )
        : null,
      // ── 1.3.0 美学分 / 参考图（只给图片类条目）──
      isImg
        ? createElement('div', { className: 'agnes-lib-card-actions' },
            createElement('button', {
              className: 'agnes-lib-act',
              disabled: visionBusyRel !== '',
              title: t('调用视觉模型评估美学分（会产生一次模型调用费用）'),
              onClick: () => { void runVisionScore(item) },
            }, visionBusyRel === item.rel ? t('评分中…') : (v !== undefined ? t('重评美学') : t('美学分'))),
            createElement('button', {
              className: 'agnes-lib-act',
              title: isRefImage ? t('取消参考图') : t('设为参考图：之后点「美学分」时一起判断人脸一致性'),
              onClick: () => { toggleReference(item) },
            }, isRefImage ? t('取消参考') : t('设为参考')),
          )
        : null,
    )
  }

  /** 主体三态：加载中 / 读取失败 / 有无产物。 */
  const body = (): unknown => {
    if (status === 'loading') {
      return createElement('div', { className: 'agnes-lib-state' },
        createElement('span', { className: 'agnes-lib-spin' }, ''),
        t('正在读取产物索引…'))
    }
    if (status === 'error') {
      // 失败必须给出可执行的下一步：一句「读取产物失败」之外还要有重试
      return createElement('div', { className: 'agnes-lib-state agnes-lib-state-error' },
        createElement('div', { className: 'agnes-lib-state-title' }, t('读取产物失败')),
        createElement('div', { className: 'agnes-lib-state-detail' }, failDetail),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          onClick: reload,
        }, t('重试')))
    }
    if (items.length === 0) {
      // 空 ≠ 失败：宿主扫描失败按契约返回空数组，这里给一句人话 + 刷新出口
      return createElement('div', { className: 'agnes-lib-state' },
        createElement('div', { className: 'agnes-lib-state-title' }, t('暂无产物')),
        createElement('div', { className: 'agnes-lib-state-detail' },
          appliedQuery || source !== 'all' || projectFilter !== ALL_PROJECTS || tag !== 'all'
            ? t('当前筛选下没有匹配的文件，换个来源或关键词试试')
            : t('生成过的图片 / 视频会落在宿主产物目录里，这里还没有扫到')),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          onClick: reload,
        }, t('重新扫描')))
    }
    if (visibleItems.length === 0) {
      return createElement('div', { className: 'agnes-lib-state' },
        createElement('div', { className: 'agnes-lib-state-title' }, t('缩略图全部加载失败')),
        createElement('div', { className: 'agnes-lib-state-detail' },
          t('文件可能已被清理，或宿主返回的地址失效')),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          onClick: reload,
        }, t('重试')))
    }
    return createElement('div', { className: 'agnes-lib-grid' }, ...visibleItems.map(card))
  }

  const hiddenCount = items.length - visibleItems.length
  const selectedCount = visibleItems.filter((it: MediaLibraryItem) => selected[it.rel] === true).length
  /** 1.6.0：可合成 GIF 的勾选图片（非 GIF 的图片类条目）。 */
  const gifTargets = visibleItems.filter((it: MediaLibraryItem) =>
    selected[it.rel] === true && isImageKind(it.kind) && !/\.gif$/i.test(it.rel))
  const refLabel = referenceUrl !== ''
    ? (items.find((it: MediaLibraryItem) => it.url === referenceUrl)?.rel ?? baseName(referenceUrl))
    : ''
  const inspectFields: InspectFields = inspect !== null && inspect.meta !== undefined ? extractInspectFields(inspect.meta) : {}
  /** 1.4.0 D1：回填到生图页（事件 + 切页；仅回填，不自动生成）。 */
  const fillImageFromInspect = (): void => {
    if (inspect === null) return
    if (inspectFields.prompt === undefined) { flash(t('没有可回填的提示词')); return }
    const detail: Record<string, unknown> = { prompt: inspectFields.prompt }
    if (inspectFields.model !== undefined) detail.model = inspectFields.model
    if (inspectFields.size !== undefined) detail.size = inspectFields.size
    if (inspectFields.ratio !== undefined) detail.ratio = inspectFields.ratio
    try {
      window.dispatchEvent(new CustomEvent('agnes-fill-prompt', { detail }))
    } catch (error) {
      console.warn('[dsh-agnes-studio] agnes-fill-prompt dispatch failed:', error)
    }
    setInspect(null)
    openPanelPage('image')
    flash(t('已回填到生图页（未自动生成）'))
  }

  return createElement('div', {
    className: 'agnes-lib',
    // 面板是浮层、空间有限：本页自己吃掉滚动条（外层 data-ag-page 不再滚），
    // 否则「工具条 + 网格」会一起被推出视窗，大图遮罩也会跟着滚走
    style: { flex: '1', minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' },
  },
    // ── 标题行 ──
    createElement('div', { className: 'agnes-lib-head', style: { flexWrap: 'wrap' } },
      createElement('span', { className: 'agnes-lib-title' }, t('生成产物')),
      createElement('span', { className: 'agnes-lib-count' },
        status === 'ready' ? t('{0} 项', [items.length]) : ''),
      // 1.4.0 D7：存储占用看板（总量 + 按来源明细放 title）
      stats !== null
        ? createElement('span', {
            className: 'agnes-lib-count',
            title: (stats.bySource ?? []).map((s: { source: string; bytes: number; files: number }) => `${s.source}: ${fmtSizeOrZero(s.bytes)} / ${s.files}`).join('\n') || t('存储占用'),
          }, t('存储 {0} · {1} 个文件', [fmtSizeOrZero(stats.total.bytes), stats.total.files]))
        : null,
      hiddenCount > 0 ? createElement('span', { className: 'agnes-lib-hidden' },
        t('{0} 张加载失败已隐藏', [hiddenCount])) : null,
      notice ? createElement('span', { className: 'agnes-lib-notice' }, notice) : null,
      createElement('div', { className: 'agnes-lib-head-spacer' }),
      // 1.7.0：GIF 输出参数（最长边 / 帧率），图片合成与视频截取共用
      createElement('select', {
        className: 'agnes-lib-select agnes-lib-gif-opt',
        value: String(gifSide),
        title: t('GIF 最长边'),
        'aria-label': t('GIF 最长边'),
        onChange: (e: Event) => { setGifSide(Number((e.target as HTMLSelectElement).value) || 480) },
      }, ...[240, 360, 480, 640, 960].map(sz => createElement('option', { key: sz, value: String(sz) }, `${sz}px`))),
      createElement('select', {
        className: 'agnes-lib-select agnes-lib-gif-opt',
        value: String(gifFps),
        title: t('GIF 帧率'),
        'aria-label': t('GIF 帧率'),
        onChange: (e: Event) => { setGifFps(Number((e.target as HTMLSelectElement).value) || 2) },
      }, ...[1, 2, 4, 8, 12].map(fps => createElement('option', { key: fps, value: String(fps) }, `${fps} fps`))),
      // 1.6.0：勾选图片合成循环 GIF（1.7.0：按上面选的最长边 / 帧率）
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        disabled: gifBusy || gifTargets.length < 2,
        title: gifTargets.length < 2
          ? t('先在卡片上勾选至少 2 张图片（按列表顺序合成 GIF）')
          : t('把勾选的 {0} 张图片合成循环 GIF（按列表顺序，最长边 {1}px，{2} 帧/秒）', [gifTargets.length, gifSide, gifFps]),
        onClick: () => { void gifSelected() },
      }, gifBusy ? t('合成中…') : t('合成 GIF（{0}）', [gifTargets.length])),
      // 1.4.0 D7：清理所选（移到回收站，二次确认）
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        disabled: cleanupBusy || selectedCount === 0,
        title: selectedCount === 0
          ? t('先在卡片上勾选要清理的产物')
          : t('把选中的 {0} 个产物移到回收站（会二次确认）', [selectedCount]),
        onClick: () => { void cleanupSelected() },
      }, cleanupBusy ? t('清理中…') : t('清理所选（{0}）', [selectedCount])),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
        disabled: qualityBusy || scoreTargets.length === 0,
        title: scoreTargets.length === 0
          ? t('当前没有可评分的图片（只对可见图片评分，最多 16 张）')
          : t('对当前可见图片评分（{0} 张，最多 16 张）并自动标出最佳', [scoreTargets.length]),
        onClick: () => { void runQualityScore() },
      }, qualityBusy ? t('评分中…') : t('质量评分 / 挑最佳')),
      onGoImage ? createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        title: t('切到生图页（参考图已在里面）'),
        onClick: onGoImage,
      }, t('去生图页')) : null,
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
        title: t('重新扫描产物目录'),
        onClick: reload,
      }, t('刷新')),
    ),

    // ── 1.4.0 D5：项目栏（全部 / 未归档 / 各项目 + 新建 + 删除）──
    createElement(ProjectBar, {
      projects,
      value: projectFilter,
      onValueChange: (value: string) => {
        setProjectFilter(value)
        setSelected({})
      },
      onProjectsChange: (list: ProjectView[]) => { setProjects(list) },
      flash,
    }),

    // ── 筛选行：来源下拉 + 关键词（服务端 q）──
    createElement('div', { className: 'agnes-lib-bar', style: { flexWrap: 'wrap' } },
      createElement('select', {
        className: 'agnes-lib-select',
        value: source,
        title: t('按来源目录筛选'),
        onChange: (e: Event) => { setSource((e.target as HTMLSelectElement).value || 'all') },
      },
        createElement('option', { value: 'all' }, t('全部来源')),
        ...sources.map((s: string) => createElement('option', { key: s, value: s }, s)),
      ),
      // 1.4.0 D7：按标签筛选（服务端 ?tag=）
      createElement('select', {
        className: 'agnes-lib-select',
        style: { maxWidth: '24%' },
        value: tag,
        title: t('按标签筛选'),
        'aria-label': t('按标签筛选'),
        onChange: (e: Event) => { setTag((e.target as HTMLSelectElement).value || 'all') },
      },
        createElement('option', { value: 'all' }, t('全部标签')),
        ...tags.map((tg: string) => createElement('option', { key: tg, value: tg }, '#' + tg)),
      ),
      createElement('input', {
        className: 'agnes-lib-search',
        type: 'search',
        placeholder: t('搜索文件名 / 路径（回车立即搜）'),
        value: query,
        onChange: (e: Event) => { setQuery((e.target as HTMLInputElement).value) },
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') { e.preventDefault(); applyNow() }
        },
      }),
      query.trim() !== appliedQuery
        ? createElement('button', {
            className: 'agnes-lib-act',
            title: t('立即搜索（不等防抖）'),
            onClick: applyNow,
          }, t('搜索'))
        : null,
      referenceUrl !== ''
        ? createElement('span', {
            className: 'agnes-lib-ref',
            style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', minWidth: 0 },
          },
          createElement('span', { title: t('参考图：{0}', [refLabel]), style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '180px' } },
            t('参考图：{0}', [baseName(refLabel)])),
          createElement('button', {
            className: 'agnes-lib-act',
            title: t('取消参考图'),
            onClick: () => { setReferenceUrl(''); flash(t('已取消参考图')) },
          }, t('取消')),
        )
        : null,
      qualityError !== ''
        ? createElement('span', {
            className: 'agnes-lib-state-detail',
            style: { color: '#ff6b6b', fontSize: '11px' },
          }, qualityError)
        : null,
    ),

    // ── 网格 / 状态 ──
    createElement('div', { className: 'agnes-lib-body' }, body()),

    // ── 1.5.0：图片类条目走全屏查看器（缩放 / 平移 / 左右切换同筛选结果里的图片）──
    zoom !== null && isImageKind(zoom.kind) && zoomImageIndex >= 0
      ? createElement(ImageLightbox, {
          items: zoomImageItems.map((it: MediaLibraryItem) => ({ src: it.url, alt: it.rel })),
          index: zoomImageIndex,
          onIndexChange: (i: number) => {
            const next = zoomImageItems[i]
            if (next !== undefined) { setZoom(next); setZoomBroken(false) }
          },
          onClose: () => { setZoom(null) },
          renderActions: (item: { src: string; alt?: string }, i: number) => {
            const target = zoomImageItems[i]
            if (target === undefined) return null
            return createElement('div', { className: 'agnes-lib-zoom-bar' },
              createElement('span', { className: 'agnes-lib-zoom-rel', title: target.rel }, target.rel),
              createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                onClick: () => { insertRef(target) },
              }, refImages.includes(target.url) ? t('已在参考图') : t('插入参考图')),
              createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                onClick: () => { copyRel(target) },
              }, t('复制 rel')),
              createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                onClick: () => { setZoom(null) },
              }, t('关闭')),
            )
          },
        })
      : null,

    // ── 视频 / 其它类型弹窗（点空白关闭）；图片见上面的全屏查看器 ──
    zoom !== null && !isImageKind(zoom.kind) ? createElement('div', {
      className: 'agnes-lib-zoom',
      onClick: () => { setZoom(null) },
    },
      createElement('div', {
        className: 'agnes-lib-zoom-box',
        onClick: (e: Event) => { e.stopPropagation() },
      },
        zoomBroken
          ? createElement('div', { className: 'agnes-lib-zoom-broken' },
              t('这张图加载失败'), createElement('div', { className: 'agnes-lib-state-detail' }, zoom.rel))
          : zoom.kind === 'video'
            ? createElement('div', { className: 'agnes-lib-video-wrap' },
                createElement('video', { src: zoom.url, controls: true, className: 'agnes-lib-zoom-media' }),
                // 1.7.0：视频截取一段 → 循环 GIF
                createElement('div', { className: 'agnes-lib-gif-row' },
                  createElement('span', { className: 'agnes-lib-gif-label' }, t('截 GIF')),
                  createElement('input', {
                    className: 'agnes-lib-gif-num',
                    type: 'number', min: 0, step: 0.5,
                    value: videoGifStart,
                    title: t('起始秒'),
                    'aria-label': t('起始秒'),
                    onChange: (e: Event) => { setVideoGifStart((e.target as HTMLInputElement).value) },
                  }),
                  createElement('span', null, t('秒起')),
                  createElement('input', {
                    className: 'agnes-lib-gif-num',
                    type: 'number', min: 0.5, max: 30, step: 0.5,
                    value: videoGifDuration,
                    title: t('时长（秒）'),
                    'aria-label': t('时长（秒）'),
                    onChange: (e: Event) => { setVideoGifDuration((e.target as HTMLInputElement).value) },
                  }),
                  createElement('span', null, t('秒')),
                  createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                    disabled: videoGifBusy,
                    title: t('用当前帧率/最长边把这一段截成循环 GIF'),
                    onClick: () => { void gifFromVideo(zoom) },
                  }, videoGifBusy ? t('截取中…') : t('截取 GIF')),
                ),
              )
            : createElement('div', { className: 'agnes-lib-zoom-broken' },
                t('这个文件类型无法直接预览'), createElement('div', { className: 'agnes-lib-state-detail' }, zoom.rel)),
        createElement('div', { className: 'agnes-lib-zoom-bar' },
          createElement('span', { className: 'agnes-lib-zoom-rel', title: zoom.rel }, zoom.rel),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
            onClick: () => { insertRef(zoom) },
          }, refImages.includes(zoom.url) ? t('已在参考图') : t('插入参考图')),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => { copyRel(zoom) },
          }, t('复制 rel')),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => { setZoom(null) },
          }, t('关闭')),
        ),
      ),
    ) : null,

    // ── 1.4.0 D1：参数读取遮罩（来源 + prompt / seed / size …）──
    inspect !== null ? createElement('div', {
      className: 'agnes-lib-zoom',
      style: { zIndex: 35 },
      onClick: () => { setInspect(null) },
    },
      createElement('div', {
        className: 'agnes-lib-zoom-box',
        style: { width: 'min(560px, 100%)', maxHeight: '82%', overflow: 'auto' },
        onClick: (e: Event) => { e.stopPropagation() },
      },
        createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          createElement('span', { style: { fontSize: '13px', fontWeight: 600 } }, t('读取参数')),
          createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto', minWidth: 0 }, title: inspect.rel }, inspect.name),
          createElement('span', {
            style: { fontSize: '10.5px', padding: '1px 7px', borderRadius: '999px', border: '1px solid var(--ag-line, rgba(255,255,255,0.16))', color: 'var(--ag-text-2, #c3cbe0)' },
          }, t('来源：{0}', [t(ASSET_SOURCE_LABEL[inspect.source] || inspect.source)])),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => { setInspect(null) },
          }, '×'),
        ),
        inspect.busy
          ? createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '18px 6px', color: 'var(--ag-text-3, #6e80a3)', fontSize: '12px' } },
              createElement('span', { className: 'agnes-lib-spin' }, ''),
              t('正在读取文件参数…'))
          : inspect.ok === false
            ? createElement('div', { style: { padding: '10px 6px', fontSize: '12px', color: '#ff8b8b' } }, inspect.error || t('读取参数失败'))
            : createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', padding: '6px 2px', fontSize: '12px' } },
                inspectFields.prompt === undefined && inspectFields.negativePrompt === undefined && inspectFields.model === undefined && inspectFields.size === undefined && inspectFields.seed === undefined
                  ? createElement('div', { style: { fontSize: '11.5px', color: 'var(--ag-text-3, #6e80a3)' } },
                      t('没有读到可识别的生成参数（可能不是带元数据的图片，或来源未知）。'))
                  : null,
                inspectFields.prompt !== undefined
                  ? createElement('div', { style: { display: 'flex', gap: '6px', fontSize: '12px' } },
                      createElement('span', { style: { flex: '0 0 64px', color: 'var(--ag-text-3, #6e80a3)' } }, 'PROMPT'),
                      createElement('span', { style: { flex: '1 1 auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text' } }, inspectFields.prompt))
                  : null,
                inspectFields.negativePrompt !== undefined
                  ? createElement('div', { style: { display: 'flex', gap: '6px', fontSize: '12px' } },
                      createElement('span', { style: { flex: '0 0 64px', color: 'var(--ag-text-3, #6e80a3)' } }, 'NEGATIVE'),
                      createElement('span', { style: { flex: '1 1 auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, inspectFields.negativePrompt))
                  : null,
                ...[
                  ['MODEL', inspectFields.model],
                  ['SIZE', inspectFields.size],
                  ['RATIO', inspectFields.ratio],
                  ['MODE', inspectFields.mode],
                  ['SECONDS', inspectFields.seconds],
                  ['SEED', inspectFields.seed !== undefined ? String(inspectFields.seed) : undefined],
                ].filter((pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1] !== '')
                  .map(([label, value]) => createElement('div', { key: label, style: { display: 'flex', gap: '6px', fontSize: '12px' } },
                    createElement('span', { style: { flex: '0 0 64px', color: 'var(--ag-text-3, #6e80a3)' } }, label),
                    createElement('span', { style: { flex: '1 1 auto', wordBreak: 'break-all' } }, value))),
                inspectFields.settings !== undefined
                  ? createElement('div', { style: { display: 'flex', gap: '6px', fontSize: '12px' } },
                      createElement('span', { style: { flex: '0 0 64px', color: 'var(--ag-text-3, #6e80a3)' } }, 'SETTINGS'),
                      createElement('span', { style: { flex: '1 1 auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--ag-text-3, #6e80a3)', fontSize: '11px' } }, inspectFields.settings))
                  : null,
                inspect.meta !== undefined
                  ? createElement('details', { style: { marginTop: '4px' } },
                      createElement('summary', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', cursor: 'pointer' } }, t('原始元数据（JSON）')),
                      createElement('pre', {
                        style: { margin: '4px 0 0', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.25)', fontSize: '10.5px', maxHeight: '180px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
                      }, JSON.stringify(inspect.meta, null, 2).slice(0, 6000)))
                  : null,
              ),
        createElement('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' } },
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
            disabled: inspectFields.prompt === undefined,
            title: inspectFields.prompt === undefined ? t('没有可复制的提示词') : t('复制提示词到剪贴板'),
            onClick: () => {
              if (inspectFields.prompt === undefined) return
              void copyTextToClipboard(inspectFields.prompt).then((ok) => {
                flash(ok ? t('已复制提示词') : t('复制失败（当前环境不支持剪贴板或浏览器限制）'))
              })
            },
          }, t('复制提示词')),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
            disabled: inspectFields.prompt === undefined,
            title: inspectFields.prompt === undefined ? t('没有可回填的提示词') : t('把提示词 / 模型 / 尺寸 / 比例回填到生图页并切过去'),
            onClick: fillImageFromInspect,
          }, t('回填到生图')),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => { setInspect(null) },
          }, t('关闭')),
        ),
      ),
    ) : null,
  )
}
