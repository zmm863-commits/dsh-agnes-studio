/**
 * 模型配置页 —— 「设置」页签的主体。
 *
 * 对照墨影 AI 工场的配置中心，这里提供同样的四件事：
 *   1. 每个厂商各自的密钥 / Base URL（含站点覆盖）；
 *   2. 自定义模型：任意 OpenAI 兼容端点，自带 baseUrl 与 key；
 *   3. 连通测试：不消耗生成额度，只探一次 /models 或最小 chat；
 *   4. DSH 侧已配置的厂商与模型只读展示 —— 让用户知道"这里还有一份"。
 *
 * 所有密钥都只存在宿主进程里，本页只显示打码形态；输入框是**只写**的：
 * 不填就表示"不改"，填了就覆盖。
 */
import { createElement, useCallback, useEffect, useRef, useState } from './react-shim.ts'
import { t, getLocaleTag } from './i18n.ts'
import { iconSvg } from './icons.ts'
import { clearModelCatalog, loadModelCatalog, type ModelCatalog, type ModelOption } from './models-catalog.ts'
// 「有更新」徽标：模块加载即装标题栏那枚（自愈式 DOM 插入，见 update-badge.tsx），
// 页面里那枚由下方 <UpdateBadgeMount/> 挂载。
import { installTitlebarBadge, UpdateBadgeMount } from './update-badge.tsx'
import { PLUGIN_VERSION } from './studio.ts'
import { RELEASE_HISTORY } from './release-history.ts'
import { MODEL_CAPABILITIES } from '../model-capabilities.ts'

installTitlebarBadge()

/** 厂商视图（与宿主 VendorView 对齐）。 */
interface VendorView {
  id: string
  label: string
  baseUrl: string
  baseUrlOverridden: boolean
  configured: boolean
  source: string
  maskedKey: string
  note: string
}

interface CustomModelView {
  id: string
  name: string
  kind: 'text' | 'image' | 'video'
  baseUrl: string
  vendor: string
  hasKey: boolean
  maskedKey: string
}

interface DshView {
  available: boolean
  providers: Array<{ id: string; name?: string; models: string[]; error?: string }>
}

interface ConfigView {
  configPath: string
  vendors: VendorView[]
  customModels: CustomModelView[]
  dsh: DshView
  /** 服务端返回的用途默认模型（本轮新增）。 */
  capabilityDefaults?: {
    defaults?: Record<string, string>
    effectiveDefaults?: Record<string, string>
    fallback?: Record<string, string>
    labels?: Record<string, string>
  }
  /** 模型清单（下拉用）。 */
  textModels?: Record<string, string>
  imageModels?: Record<string, string>
  videoModels?: Record<string, string>
}

/** 来源标签。`card` = DSH 官方「插件配置」卡片（T3 新增的一处来源）。 */
const SOURCE_LABEL: Record<string, string> = {
  file: '本页配置',
  card: '插件配置卡片',
  credentials: 'DSH 凭据',
  env: '.env 环境变量',
  'built-in': '无需配置',
  none: '未配置',
}

const HINT: Record<string, string> = {
  color: 'var(--ag-text-3, #6e80a3)',
  fontSize: '11px',
  lineHeight: '1.6',
}

/** 读接口；宿主没重启时返回 notReady，界面据此给出重启提示而不是报错。 */
async function fetchConfig(): Promise<{ view: ConfigView | null; notReady: boolean; error: string }> {
  try {
    const response = await requestJson('/agnes-studio/api/model-config', 'GET')
    if (response.status === 404) return { view: null, notReady: true, error: '' }
    if (response.status < 200 || response.status >= 300) {
      return { view: null, notReady: false, error: String((response.data as { error?: string }).error ?? `HTTP ${response.status}`) }
    }
    return { view: response.data as unknown as ConfigView, notReady: false, error: '' }
  } catch (e) {
    return { view: null, notReady: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 用 XHR 发请求（带 10s 超时）。
 *
 * 为什么不用 fetch：这一页在真实浏览器里出现过 fetch 请求被挂住、既不 resolve
 * 也不 reject 的情况（界面停在"读取中…"）。XHR 有确定性的 timeout 语义，
 * 至少能给出可读的失败，而不是无限等待。
 */
function requestJson(url: string, method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, url, true)
    xhr.timeout = 10_000
    xhr.setRequestHeader('Accept', 'application/json')
    if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.onload = () => {
      let data: Record<string, unknown> = {}
      try { data = JSON.parse(xhr.responseText) as Record<string, unknown> } catch { data = { raw: xhr.responseText.slice(0, 200) } }
      resolve({ status: xhr.status, data })
    }
    xhr.onerror = () => reject(new Error(t('网络错误：连不上本机后端')))
    xhr.ontimeout = () => reject(new Error(t('请求超时（10s）：本机后端没有响应')))
    try {
      xhr.send(body === undefined ? undefined : JSON.stringify(body))
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

async function postJson(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const r = await requestJson(path, 'POST', body)
  return { ok: r.status >= 200 && r.status < 300, status: r.status, data: r.data }
}

/** 模型配置页。 */
// ─── 默认模型（按用途）──────────────────────────────────────────────────

interface CapabilityView {
  defaults?: Record<string, string>
  effectiveDefaults?: Record<string, string>
}

/**
 * 五个用途各用哪个模型。
 *
 * 这是这次补上的一个洞：只有生图/生视频能选模型，而分镜、写稿、解析、配音
 * 都在引擎里写死了名字。现在统一到这里 —— 选了之后所有对应功能一起生效。
 */
function DefaultsSection(props: {
  capability: CapabilityView | null
  catalog: ModelCatalog | null
  catalogError: string
  onRefresh: () => void
  refreshing: boolean
  fallback: Record<string, string>
  onSaved: (message: string) => void
  onError: (message: string) => void
}) {
  const { capability, catalog, fallback } = props
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setDraft(capability?.defaults ?? {})
  }, [capability])

  /** 当前用途可选的模型（来自合并后的目录）。 */
  const options = (kind: 'text' | 'vision' | 'image' | 'video' | 'tts'): ModelOption[] => {
    if (catalog === null) return []
    if (kind === 'image') return catalog.image
    if (kind === 'video') return catalog.video
    return catalog.text
  }

  /** 生效值：宿主给的 > 本地兜底。 */
  const effectiveOf = (kind: string): string => capability?.effectiveDefaults?.[kind] ?? fallback[kind] ?? ''

  const save = useCallback(async () => {
    setBusy(true)
    try {
      const resp = await fetch('/agnes-studio/api/model-config/defaults', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      })
      const data = await resp.json() as { ok?: boolean; error?: string }
      if (!resp.ok || data.ok !== true) throw new Error(data.error ?? `HTTP ${resp.status}`)
      props.onSaved(t('默认模型已保存，所有对应功能立即生效'))
    } catch (e) {
      props.onError(e instanceof Error ? e.message : t('保存失败'))
    } finally { setBusy(false) }
  }, [draft, props])

  const rows: Array<{ key: 'text' | 'vision' | 'image' | 'video' | 'tts'; label: string; hint: string }> = [
    { key: 'text', label: '文本', hint: '分镜、文案、去 AI 味、公众号写稿' },
    { key: 'vision', label: '视觉', hint: '视频解析、风格提炼、打标' },
    { key: 'image', label: '图片', hint: '定妆照、封面、素材出图' },
    { key: 'video', label: '视频', hint: '背景视频、短剧、MTV、动作迁移' },
    { key: 'tts', label: '语音', hint: '口播配音、工具箱 TTS' },
  ]

  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, t('默认模型（按用途）')),
    createElement('div', { style: { ...HINT, marginBottom: '10px' } },
      catalog === null
        ? (props.catalogError === '' ? t('正在读取模型清单…') : t('读取模型清单失败：{0}', [props.catalogError]))
        : (() => {
            const all = [...catalog.text, ...catalog.image, ...catalog.video]
            const usable = all.filter(o => o.usable !== false).length
            const blocked = all.length - usable
            return t('可选模型：可用 {0} 个', [usable]) +
              (blocked > 0 ? t('、未配置 Key {0} 个（已置灰）', [blocked]) : '') +
              t('；来源：内置 {0}、自定义 {1}、厂商在线 {2}。', [catalog.counts.builtin, catalog.counts.custom, catalog.counts.live])
          })() +
          (catalog.failures.length > 0
            ? t('（{0} 没能返回列表，已用内置清单兜底）', [catalog.failures.map(f => f.vendor).join(getLocaleTag() === 'en' ? ', ' : '、')])
            : '')),
    createElement('div', { className: 'agnes-mcfg-row' },
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
        disabled: props.refreshing,
        onClick: props.onRefresh,
      }, props.refreshing ? t('刷新中…') : t('刷新模型列表')),
    ),
    ...rows.map(row => {
      const list = options(row.key)
      const effective = effectiveOf(row.key)
      return createElement('div', { key: row.key, className: 'agnes-mcfg-row' },
        createElement('span', { className: 'agnes-mcfg-name', style: { minWidth: '54px' } }, t(row.label)),
        createElement('select', {
          className: 'agnes-input',
          value: draft[row.key] ?? '',
          onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
            const value = e.target.value
            setDraft(prev => {
              const next = { ...prev }
              if (value === '') delete next[row.key]
              else next[row.key] = value
              return next
            })
          },
        },
          createElement('option', { value: '' }, t('跟随默认（{0}）', [effective === '' ? t('未返回') : effective])),
          ...list.map(option => createElement('option', {
            key: option.id,
            value: option.id,
            // 未配置 Key 的模型仍然列出（用户可能正准备去配），但禁用，避免选中后跑不通。
            disabled: option.usable === false,
          }, option.label)),
        ),
        createElement('span', { style: { ...HINT, minWidth: '190px' } }, t(row.hint)),
      )
    }),
    createElement('div', { className: 'agnes-mcfg-row' },
      createElement('button', { className: 'agnes-btn agnes-btn-primary', disabled: busy, onClick: () => { void save() } }, t('保存默认模型')),
    ),
  )
}

/** 实验性功能徽标（ComfyUI / 本地生图）。 */
function ExperimentalBadge(): unknown {
  return createElement('span', {
    className: 'agnes-badge', 'data-agnes-experimental': '',
    style: {
      marginLeft: '8px', fontSize: '10px', fontWeight: 'normal', verticalAlign: 'middle',
      color: '#f0b35a', borderColor: 'rgba(240, 179, 90, 0.5)', background: 'rgba(240, 179, 90, 0.12)',
    },
  }, t('实验性'))
}

// ─── ComfyUI 本地生图 · 一键准备（1.9.0）────────────────────────────────────

/** 与宿主 getLocalGenState() 对齐的前端视图。 */
interface LocalGenPlatformView {
  id: 'nvidia' | 'intel' | 'cpu'
  label: string
  packageLabel: string
  downloadSizeMB: number
  downloadUrl: string
  requirements: string
  rootHint: string
  launcher: string
  releasePage: string
  kind?: 'windows' | 'linux'
}

interface LocalGenPresetView {
  id: string
  modelId: string
  title: string
  modelLabel: string
  workflow: string
  recommendedFor: string[]
  steps: number
  cfg: number
  baseSize: string
  vramHint: string
  downloadSizeMB: number
  license: string
  licenseUrl: string
  notes: string
  links: Array<{ label: string; url: string }>
  files: Array<{ folder: string; name: string; sizeMB: number }>
  installed: boolean
}

interface LocalGenJobView {
  id: string
  kind: 'bootstrap' | 'model' | 'install'
  status: 'running' | 'done' | 'error' | 'canceled'
  phase: string
  message: string
  platform?: string
  presetId?: string
  file?: string
  fileIndex?: number
  fileTotal?: number
  bytes?: number
  totalBytes?: number
  percent?: number
  speedBps?: number
  etaSeconds?: number
  error?: string
}

interface LocalGenStateView {
  windows: boolean
  linux?: boolean
  supportedOS?: boolean
  detectedPlatform?: 'nvidia' | 'intel' | 'cpu'
  hardwareDetail?: string
  platform: 'nvidia' | 'intel' | 'cpu'
  installDir: string
  defaultInstallDir: string
  port: number
  portable: { root: string; platform: string | null; hasPython: boolean; kind?: 'windows' | 'linux' } | null
  runtime: { pid: number; port: number; running: boolean; reachable: boolean } | null
  comfy: { baseUrl: string; checkpoint: string }
  recommended: Record<string, string>
  platforms: LocalGenPlatformView[]
  presets: LocalGenPresetView[]
  job: LocalGenJobView | null
  logPath: string
}

const LG_LINK_STYLE: Record<string, string> = {
  color: 'var(--ag-accent, #5aa7ff)',
  textDecoration: 'underline',
  fontSize: '12px',
  marginRight: '10px',
}

function formatDownloadBytes(n: unknown): string {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return ''
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2)} GB`
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(v / 1024))} KB`
}

/** 预计剩余时间 → mm:ss（语言无关，随进度文案显示）。 */
function formatEta(seconds: unknown): string {
  const v = Math.max(0, Math.ceil(Number(seconds)))
  if (!Number.isFinite(v)) return ''
  const m = Math.floor(v / 60)
  const s = v % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * 「本地生图 · 一键准备」：选平台 → 点一键准备（主持人下载 ComfyUI 便携版、
 * 解压、启动、从国内源下载推荐模型并写配置）。也支持单独下载某个模型、
 * 启动/停止已装的 ComfyUI、定位已有目录、解压手动下载的 7z、查看启动日志。
 *
 * 宿主没有 /api/localgen/* 时（旧版本宿主或尚未重启）整块不显示，不影响
 * 下方「手动配置」的原有流程。
 */
function LocalGenSection(props: { onReady: (opts?: { preferredModel?: string; baseUrl?: string }) => void }) {
  const { onReady } = props
  const [lg, setLg] = useState<LocalGenStateView | null>(null)
  const [supported, setSupported] = useState(true)
  const [platform, setPlatform] = useState<'nvidia' | 'intel' | 'cpu'>('nvidia')
  const initRef = useRef(false)
  const handledJobRef = useRef('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [installDir, setInstallDir] = useState('')
  const [archiveFile, setArchiveFile] = useState('')
  const [showLogs, setShowLogs] = useState(false)
  const [logs, setLogs] = useState('')

  const loadState = useCallback(async (): Promise<LocalGenStateView | null> => {
    try {
      const resp = await fetch('/agnes-studio/api/localgen/state')
      if (!resp.ok) { setSupported(false); return null }
      const data = await resp.json() as LocalGenStateView & { ok?: boolean }
      if (data === null || data.ok !== true) { setSupported(false); return null }
      setSupported(true)
      setLg(data)
      if (!initRef.current) {
        initRef.current = true
        // Linux：默认选本机检测到的硬件（无 N 卡 / Intel 核显时选 CPU）；Windows 用已保存的平台
        const detected = data.detectedPlatform
        const initial = detected === 'cpu' || detected === 'intel' || detected === 'nvidia'
          ? detected
          : (data.platform === 'cpu' || data.platform === 'intel' || data.platform === 'nvidia' ? data.platform : 'nvidia')
        setPlatform(initial)
        const job = data.job
        if (job !== null && job !== undefined && job.status !== 'running') handledJobRef.current = job.id
      }
      return data
    } catch {
      setSupported(false)
      return null
    }
  }, [])

  useEffect(() => { void loadState() }, [loadState])

  // 任务运行中：每 0.9 秒刷新一次状态（进度由宿主任务里带回来）
  useEffect(() => {
    const job = lg?.job
    if (job === null || job === undefined || job.status !== 'running') return undefined
    const timer = setInterval(() => { void loadState() }, 900)
    return () => clearInterval(timer)
  }, [lg?.job?.status, loadState])

  // 任务结束：成功则自动刷新模型并把生图页切到刚装好的本地模型；失败展示原因
  useEffect(() => {
    const job = lg?.job
    if (job === null || job === undefined || job.status === 'running') return
    if (handledJobRef.current === job.id) return
    handledJobRef.current = job.id
    if (job.status === 'done') {
      setError('')
      setNote(job.message || t('完成'))
      const preset = lg?.presets.find(p => p.id === job.presetId)
      onReady({ preferredModel: preset?.modelId, baseUrl: lg?.comfy?.baseUrl })
      void loadState()
    } else if (job.status === 'error') {
      setError(job.error || job.message || t('任务失败'))
    } else {
      setNote(job.message || t('任务已取消'))
    }
  }, [lg, loadState, onReady])

  const post = useCallback(async (path: string, body: Record<string, unknown>, label: string): Promise<Record<string, unknown> | null> => {
    setBusy(label)
    setError('')
    setNote('')
    try {
      const resp = await fetch(`/agnes-studio/api/localgen/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const data = await resp.json().catch(() => ({})) as Record<string, unknown>
      if (!resp.ok || data.ok !== true) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${resp.status}`)
      return data
    } catch (e) {
      setError(e instanceof Error ? e.message : t('操作失败'))
      return null
    } finally {
      setBusy('')
    }
  }, [])

  const startJob = useCallback(async (path: string, body: Record<string, unknown>): Promise<void> => {
    setError(''); setNote('')
    const data = await post(path, body, '')
    if (data === null) return
    const job = data.job as LocalGenJobView | undefined
    if (job !== undefined) setLg(prev => (prev === null ? prev : { ...prev, job }))
    else void loadState()
  }, [post, loadState])

  const pickPlatform = useCallback(async (id: 'nvidia' | 'intel' | 'cpu'): Promise<void> => {
    setPlatform(id); setError(''); setNote('')
    await post('config', { platform: id }, '')
  }, [post])

  const startRuntime = useCallback(async (): Promise<void> => {
    const data = await post('start', { platform, waitMs: 120000 }, t('启动中…'))
    if (data === null) return
    if (data.ok !== true) { setError(String(data.detail ?? t('启动失败'))); await loadState(); return }
    const port = Number(data.port)
    setNote(String(data.detail || t('已启动')))
    await loadState()
    onReady({ baseUrl: Number.isFinite(port) ? `http://127.0.0.1:${port}` : undefined })
  }, [post, platform, loadState, onReady])

  const stopRuntime = useCallback(async (): Promise<void> => {
    const data = await post('stop', {}, t('停止中…'))
    if (data === null) return
    setNote(String(data.detail || t('已停止')))
    await loadState()
    onReady({})
  }, [post, loadState, onReady])

  const locateDir = useCallback(async (): Promise<void> => {
    const data = await post('locate', { dir: installDir, platform }, t('查找中…'))
    if (data === null) return
    setNote(t('已找到 ComfyUI 便携版'))
    await loadState()
  }, [post, installDir, platform, loadState])

  const toggleLogs = useCallback(async (): Promise<void> => {
    const next = !showLogs
    setShowLogs(next)
    if (!next) return
    try {
      const resp = await fetch('/agnes-studio/api/localgen/logs')
      const data = await resp.json() as { ok?: boolean; text?: string }
      setLogs(data.text !== undefined && data.text !== '' ? data.text : t('没有日志（可能还没启动过 ComfyUI）'))
    } catch {
      setLogs(t('读取日志失败'))
    }
  }, [showLogs])

  if (!supported || lg === null) return null

  const job = lg.job
  const running = job !== null && job.status === 'running'
  const portable = lg.portable
  const rt = lg.runtime
  const def = lg.platforms.find(p => p.id === platform)
  const recId = lg.recommended[platform] ?? ''
  const isLinux = lg.linux === true
  const canInstall = lg.windows || isLinux
  const labelFor = (id: string): string => {
    const found = lg.platforms.find(p => p.id === id)
    return found !== undefined ? t(found.label) : id
  }
  const presets = [...lg.presets].sort((a, b) => (a.id === recId ? -1 : 0) - (b.id === recId ? -1 : 0))
  const runtimeText = rt !== null && rt.running
    ? (rt.reachable ? t('运行中 · 端口 {0} · 已就绪', [String(rt.port)]) : t('运行中 · 端口 {0} · 启动中', [String(rt.port)]))
    : (portable !== null ? t('未运行') : '')
  const percent = running && job !== null ? Math.max(0, Math.min(100, Number(job.percent ?? 0))) : 0
  const progressText = running && job !== null
    ? (job.totalBytes !== undefined && job.totalBytes > 0 && job.bytes !== undefined
        ? `${formatDownloadBytes(job.bytes)} / ${formatDownloadBytes(job.totalBytes)}`
        : (job.fileIndex !== undefined && job.fileTotal !== undefined ? `${job.fileIndex}/${job.fileTotal}` : ''))
    : ''
  const speedText = running && job !== null && typeof job.speedBps === 'number' && job.speedBps > 0
    ? `${formatDownloadBytes(job.speedBps)}/s` : ''
  const etaText = running && job !== null && typeof job.etaSeconds === 'number' && job.etaSeconds > 0
    ? t('约剩 {0}', [formatEta(job.etaSeconds)]) : ''

  return createElement('div', { 'data-agnes-localgen-section': '', style: { marginBottom: '12px' } },
    createElement('div', { className: 'agnes-section-title' }, t('本地生图 · 一键准备'), createElement(ExperimentalBadge)),
    createElement('div', { style: HINT },
      isLinux
        ? t('不会装 ComfyUI 也能用：选平台 → 点一键准备，插件自动下载独立 Python 3.12、ComfyUI 源码、PyTorch 与依赖（国内源优先），启动后从国内源下载模型并填好地址和模型；完成后生图页直接出现「本地 · 模型名」。装在插件数据目录，容器版 DSH 也能用（随数据卷保留）。')
        : t('不会装 ComfyUI 也能用：选平台 → 点一键准备，插件自动下载官方 ComfyUI 便携版和国内源模型，解压、启动、填好地址和模型；完成后生图页直接出现「本地 · 模型名」。')),
    createElement('div', { className: 'agnes-mcfg-note', 'data-agnes-experimental-note': '', style: { marginTop: '4px' } },
      t('本地生图（ComfyUI）为实验性功能：结果、速度与稳定性取决于本机硬件 / 模型 / 驱动；未来会继续探索更多本地化实验。')),

    !canInstall
      ? createElement('div', { className: 'agnes-mcfg-note', 'data-agnes-not-windows': '' },
          t('一键下载安装支持 Windows 与 Linux（x86_64）版 DSH。当前宿主系统不在支持范围：仍可用下方「手动配置」连接已有 ComfyUI，或点击链接自行下载。'))
      : null,

    createElement('div', { className: 'agnes-mcfg-row' },
      ...lg.platforms.map(p => createElement('button', {
        key: p.id,
        'data-agnes-platform': p.id,
        className: `agnes-btn ${platform === p.id ? 'agnes-btn-primary' : 'agnes-btn-secondary'}`,
        disabled: busy !== '' || running,
        onClick: () => { void pickPlatform(p.id) },
      }, t(p.label))),
    ),

    isLinux && lg.detectedPlatform !== undefined
      ? createElement('div', { style: { fontSize: '11px', color: '#8fa1c0', marginTop: '2px' }, 'data-agnes-detected': lg.detectedPlatform },
          t('本机检测：{0}', [labelFor(lg.detectedPlatform)]))
      : null,

    def !== undefined
      ? createElement('div', { className: 'agnes-mcfg-note' },
          createElement('div', {}, t('{0}：{1}', [t(def.label), def.requirements])),
          isLinux
            ? createElement('div', { style: { marginTop: '4px' } },
                createElement('a', {
                  href: def.downloadUrl, target: '_blank', rel: 'noreferrer',
                  style: LG_LINK_STYLE, 'data-agnes-comfy-download': def.id,
                }, t('ComfyUI 项目（GitHub）')),
                createElement('a', { href: def.releasePage, target: '_blank', rel: 'noreferrer', style: LG_LINK_STYLE },
                  t('国内镜像（Gitee）')),
              )
            : createElement('div', { style: { marginTop: '4px' } },
                createElement('a', {
                  href: def.downloadUrl, target: '_blank', rel: 'noreferrer',
                  style: LG_LINK_STYLE, 'data-agnes-comfy-download': def.id,
                }, t('点击下载 {0}（GitHub 官方直链，约 {1}GB）', [def.packageLabel, (def.downloadSizeMB / 1024).toFixed(1)])),
                createElement('a', { href: def.releasePage, target: '_blank', rel: 'noreferrer', style: LG_LINK_STYLE },
                  t('其他版本（AMD / CUDA 12.6 等）')),
              ),
          isLinux
            ? createElement('div', { style: { fontSize: '11px', color: '#8fa1c0', marginTop: '3px' } },
                t('一键准备会自动下载独立 Python 3.12、ComfyUI 源码、PyTorch 与依赖（约 {0}GB，优先国内镜像），不污染系统 Python；容器里也能用（装在插件数据目录，随数据卷保留）。', [(def.downloadSizeMB / 1024).toFixed(1)]))
            : null,
          createElement('div', { style: { marginTop: '4px' } },
            portable !== null
              ? createElement('span', { 'data-agnes-portable-root': portable.root, title: portable.root },
                  t('ComfyUI 已安装：{0}', [portable.root]))
              : createElement('span', {}, t('还没有安装 ComfyUI 便携版')),
            runtimeText !== ''
              ? createElement('span', { 'data-agnes-runtime': rt !== null && rt.running ? (rt.reachable ? 'ready' : 'starting') : 'stopped' }, ` · ${runtimeText}`)
              : null,
          ),
        )
      : null,

    createElement('div', { className: 'agnes-mcfg-row' },
      canInstall
        ? createElement('button', {
            className: 'agnes-btn agnes-btn-primary', 'data-agnes-prepare': '',
            disabled: busy !== '' || running,
            title: t('下载并启动 ComfyUI，再下载推荐模型（{0}）', [presets.find(p => p.id === recId)?.title ?? '']),
            onClick: () => { void startJob('prepare', { platform, presetId: recId }) },
          }, isLinux ? t('一键准备（Python + ComfyUI + 推荐模型）') : t('一键准备（ComfyUI + 推荐模型）'))
        : null,
      portable !== null && !(rt !== null && rt.running)
        ? createElement('button', {
            className: 'agnes-btn agnes-btn-secondary', 'data-agnes-start': '',
            disabled: busy !== '' || !canInstall,
            onClick: () => { void startRuntime() },
          }, t('启动 ComfyUI'))
        : null,
      rt !== null && rt.running
        ? createElement('button', {
            className: 'agnes-btn agnes-btn-secondary', 'data-agnes-stop': '',
            disabled: busy !== '' || running,
            onClick: () => { void stopRuntime() },
          }, t('停止 ComfyUI'))
        : null,
      portable !== null
        ? createElement('button', {
            className: 'agnes-btn agnes-btn-ghost', 'data-agnes-logs-toggle': '',
            onClick: () => { void toggleLogs() },
          }, showLogs ? t('收起日志') : t('查看启动日志'))
        : null,
    ),

    running && job !== null
      ? createElement('div', { className: 'agnes-mcfg-note', 'data-agnes-job-phase': job.phase },
          createElement('div', {}, job.message || t('处理中…')),
          createElement('div', { className: 'agnes-progress-bar', 'data-agnes-job-bar': '', style: { marginTop: '6px' } },
            createElement('div', { className: 'agnes-progress-fill', style: { width: `${Math.max(percent, 2)}%` } }),
          ),
          createElement('div', { style: { fontSize: '11px', marginTop: '4px', color: '#8fa1c0' } },
            `${percent}%${progressText !== '' ? ` · ${progressText}` : ''}${speedText !== '' ? ` · ${speedText}` : ''}${etaText !== '' ? ` · ${etaText}` : ''}`),
          createElement('button', {
            className: 'agnes-btn agnes-btn-ghost', 'data-agnes-cancel': '',
            onClick: () => { void (async () => { await post('job/cancel', {}, '') })() },
          }, t('取消任务')),
        )
      : null,

    note !== '' ? createElement('div', { className: 'agnes-mcfg-note', 'data-agnes-localgen-note': '' }, note) : null,
    error !== '' ? createElement('div', { className: 'agnes-mcfg-note', 'data-agnes-localgen-error': '' }, `⚠ ${error}`) : null,
    showLogs
      ? createElement('pre', {
          'data-agnes-logs': '',
          style: {
            maxHeight: '180px', overflow: 'auto', fontSize: '11px', lineHeight: '1.5',
            background: 'rgba(0,0,0,0.25)', padding: '8px', borderRadius: '8px', whiteSpace: 'pre-wrap', margin: '6px 0 0',
          },
        }, logs)
      : null,

    createElement('div', { className: 'agnes-section-title', style: { marginTop: '10px', fontSize: '13px' } }, t('模型（国内源下载）')),
    ...presets.map((preset) => {
      const isRec = preset.id === recId
      const recLabels = preset.recommendedFor.map(p => (p === 'nvidia' ? t('N 卡推荐') : p === 'intel' ? t('核显推荐') : t('CPU 可用'))).join(' / ')
      return createElement('div', {
        key: preset.id, className: 'agnes-mcfg-note', 'data-agnes-model-preset': preset.id, style: { marginTop: '6px' },
      },
        createElement('div', {},
          createElement('strong', {}, preset.title),
          isRec ? createElement('span', { className: 'agnes-model-tag agnes-model-tag-free', style: { marginLeft: '6px' } }, t('推荐')) : null,
          !isRec && recLabels !== '' ? createElement('span', { style: { marginLeft: '6px', fontSize: '11px', color: '#8fa1c0' } }, recLabels) : null,
          preset.installed
            ? createElement('span', { 'data-agnes-installed': preset.id, style: { marginLeft: '6px', fontSize: '11px', color: '#6ee7b7' } }, t('已安装'))
            : null,
        ),
        createElement('div', { style: { fontSize: '12px', marginTop: '2px' } },
          t('{0} 步 · 约 {1}GB · {2}', [String(preset.steps), (preset.downloadSizeMB / 1024).toFixed(1), preset.license])),
        createElement('div', { style: { fontSize: '11px', marginTop: '2px', color: '#8fa1c0' } }, preset.vramHint),
        createElement('div', { style: { fontSize: '11px', marginTop: '2px', color: '#8fa1c0' } }, preset.notes),
        createElement('div', { style: { marginTop: '4px' } },
          ...preset.links.map(link => createElement('a', {
            key: link.url, href: link.url, target: '_blank', rel: 'noreferrer',
            style: LG_LINK_STYLE, 'data-agnes-model-link': preset.id,
          }, link.label)),
        ),
        createElement('div', { className: 'agnes-mcfg-row', style: { marginTop: '4px' } },
          !preset.installed
            ? createElement('button', {
                className: 'agnes-btn agnes-btn-secondary', 'data-agnes-download-model': preset.id,
                disabled: busy !== '' || running || portable === null || !canInstall,
                title: portable === null
                  ? (isLinux ? t('先安装 ComfyUI（点上面的「一键准备」）') : t('先安装 ComfyUI 便携版（点上面的「一键准备」）'))
                  : (!canInstall ? t('一键下载仅支持 Windows / Linux 宿主；可点上面的国内源链接手动下载') : ''),
                onClick: () => { void startJob('model', { presetId: preset.id }) },
              }, t('下载模型（国内源）'))
            : null,
        ),
      )
    }),

    createElement('details', { style: { marginTop: '8px' } },
      createElement('summary', { style: { cursor: 'pointer', fontSize: '12px' } }, t('已有 ComfyUI / 手动选择')),
      createElement('div', { style: { fontSize: '11px', color: '#8fa1c0', margin: '6px 0' } },
        isLinux
          ? t('已经用本插件装过、或放在别的磁盘？填 ComfyUI 安装目录（含 ComfyUI/main.py、python_embeded/python 与本插件的 localgen-linux.json）。')
          : t('已经自己下载/解压了 ComfyUI 便携版？填目录或 7z 路径，不用重新下载。也可以点上面的链接在浏览器里手动下载。')),
      createElement('div', { className: 'agnes-mcfg-row' },
        createElement('input', {
          className: 'agnes-input', 'data-agnes-install-dir': '',
          placeholder: isLinux
            ? t('ComfyUI 安装目录（本插件安装的目录，含 ComfyUI/main.py 与 python_embeded/python）')
            : t('ComfyUI 便携版目录（含 python_embeded 与 ComfyUI/main.py）'),
          value: installDir,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setInstallDir(e.target.value),
        }),
        createElement('button', {
          className: 'agnes-btn agnes-btn-secondary', 'data-agnes-locate': '',
          disabled: busy !== '' || running,
          onClick: () => { void locateDir() },
        }, t('使用此目录')),
      ),
      !isLinux
        ? createElement('div', { className: 'agnes-mcfg-row' },
            createElement('input', {
              className: 'agnes-input', 'data-agnes-archive-file': '',
              placeholder: t('已下载的 7z 安装包路径（ComfyUI_windows_portable_*.7z）'),
              value: archiveFile,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => setArchiveFile(e.target.value),
            }),
            createElement('button', {
              className: 'agnes-btn agnes-btn-secondary', 'data-agnes-install-archive': '',
              disabled: busy !== '' || running || !lg.windows,
              onClick: () => { void startJob('install-archive', { file: archiveFile, platform }) },
            }, t('解压并安装')),
          )
        : null,
    ),
  )
}

// ─── ComfyUI（本地生图）────────────────────────────────────────────────────

interface ComfyDeviceView { name?: string; vram_total?: number; vram_free?: number }

function ComfySection() {
  const [baseUrl, setBaseUrl] = useState('')
  const [token, setToken] = useState('')
  const [checkpoint, setCheckpoint] = useState('')
  const [checkpoints, setCheckpoints] = useState<string[]>([])
  const [devices, setDevices] = useState<ComfyDeviceView[]>([])
  const [status, setStatus] = useState('')
  const [reachable, setReachable] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  /** 通知生图页重新拉模型列表（本地 · <checkpoint> 会立即出现）。 */
  const refreshModels = (): void => {
    try { window.dispatchEvent(new CustomEvent('agnes-refresh-models')) } catch { /* ignore */ }
  }

  /** 一键准备 / 下载模型完成后：刷新模型并自动切到刚装好的本地模型。 */
  const refreshModelsTo = (preferredModel: string): void => {
    try {
      window.dispatchEvent(new CustomEvent('agnes-refresh-models', {
        detail: { autoLocal: true, preferredModel },
      }))
    } catch { /* ignore */ }
  }

  /** 探活 + 读显卡 + 读 checkpoint 列表（读的是已保存的配置）。 */
  const probeSaved = useCallback(async (): Promise<void> => {
    try {
      const resp = await fetch('/agnes-studio/api/comfy/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      const data = await resp.json() as { ok?: boolean; detail?: string; devices?: unknown }
      setReachable(data.ok === true)
      setStatus(data.detail ?? '')
      const devs = Array.isArray(data.devices)
        ? (data.devices as unknown[]).filter((d): d is ComfyDeviceView => d !== null && typeof d === 'object')
        : []
      setDevices(devs)
      if (data.ok !== true) return
      const cResp = await fetch('/agnes-studio/api/comfy/checkpoints', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      const cData = await cResp.json() as { ok?: boolean; checkpoints?: string[]; error?: string }
      if (cData.ok === true && Array.isArray(cData.checkpoints)) {
        setCheckpoints(cData.checkpoints)
        if (cData.checkpoints.length === 0) {
          setStatus(t('连接正常，但没有读到模型：请先在 ComfyUI 的 models/checkpoints 放一个 checkpoint'))
        }
      } else if (typeof cData.error === 'string' && cData.error !== '') {
        setError(cData.error)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('连接失败'))
    }
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const resp = await fetch('/agnes-studio/api/comfy/config')
        const data = await resp.json() as { baseUrl?: string; checkpoint?: string; hasToken?: boolean }
        setBaseUrl(data.baseUrl ?? '')
        setCheckpoint(data.checkpoint ?? '')
        setToken('')
        if ((data.baseUrl ?? '') !== '') {
          // 已配置：进设置页自动探一次，不用再点测试
          await probeSaved()
        } else {
          setStatus(t('还没配置：点「用本机 8188」再点「测试并读取模型」'))
        }
      } catch { /* 读不到就当未配置 */ }
    })()
  }, [probeSaved])

  const persist = useCallback(async (): Promise<void> => {
    const resp = await fetch('/agnes-studio/api/comfy/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: baseUrl.trim(), token, checkpoint }),
    })
    const data = await resp.json() as { ok?: boolean; error?: string }
    if (!resp.ok || data.ok !== true) throw new Error(data.error ?? `HTTP ${resp.status}`)
    setToken('')
  }, [baseUrl, token, checkpoint])

  const save = useCallback(async () => {
    setBusy(true); setError('')
    try {
      await persist()
      setStatus(t('已保存'))
      refreshModels()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('保存失败'))
    } finally { setBusy(false) }
  }, [persist])

  const probeAndFetch = useCallback(async () => {
    setBusy(true); setError('')
    try {
      // 测试前先保存当前地址 / 令牌：状态接口读的是宿主已保存的配置
      await persist()
      await probeSaved()
      refreshModels()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('连接失败'))
    } finally { setBusy(false) }
  }, [persist, probeSaved])

  const useLocal = (): void => { setBaseUrl('http://127.0.0.1:8188') }
  const options = checkpoint === '' || checkpoints.includes(checkpoint) ? checkpoints : [checkpoint, ...checkpoints]

  /** 本地生图一键准备就绪后：刷新手动区的状态/地址，并更新生图页模型下拉。 */
  const onLocalGenReady = useCallback((opts: { preferredModel?: string; baseUrl?: string } = {}): void => {
    if (typeof opts.baseUrl === 'string' && opts.baseUrl !== '') setBaseUrl(opts.baseUrl)
    void probeSaved()
    if (typeof opts.preferredModel === 'string' && opts.preferredModel !== '') refreshModelsTo(opts.preferredModel)
    else refreshModels()
  }, [probeSaved])

  return createElement('div', { className: 'agnes-section', 'data-agnes-comfy-section': '' },
    createElement('div', { className: 'agnes-section-title' }, t('ComfyUI（本地生图）'), createElement(ExperimentalBadge)),
    createElement(LocalGenSection, { onReady: onLocalGenReady }),
    createElement('div', { style: HINT },
      t('本机或远程的 ComfyUI 实例（实验性功能，未来会继续探索更多本地化实验）。填好地址并测试连接后，它的模型会出现在「生图」页的模型下拉里（本地 · 模型名），出图只在本机 / 你的实例上跑。令牌只存本机，不发给浏览器。')),
    error !== '' && createElement('div', { className: 'agnes-mcfg-note' }, error),
    status !== ''
      ? createElement('div', {
          className: 'agnes-mcfg-note',
          'data-agnes-comfy-status': reachable === true ? 'ok' : reachable === false ? 'fail' : '',
        }, (reachable === false ? '⚠ ' : '') + status)
      : null,
    devices.length > 0
      ? createElement('div', { className: 'agnes-mcfg-note' }, t('显卡：{0}', [devices.map((d) => {
          const name = typeof d.name === 'string' && d.name !== '' ? d.name : 'GPU'
          const bytes = Number(d.vram_total)
          return Number.isFinite(bytes) && bytes > 0 ? `${name} · ${(bytes / 1024 / 1024 / 1024).toFixed(1)}GB` : name
        }).join('；')]))
      : null,
    reachable === false
      ? createElement('div', { className: 'agnes-mcfg-note' },
          t('没连上 ComfyUI：本机装好后运行 python main.py --listen 127.0.0.1（默认端口 8188），或填远程 / 仙宫云地址 + 令牌。'))
      : null,
    createElement('div', { className: 'agnes-mcfg-row' },
      createElement('input', {
        className: 'agnes-input', 'data-agnes-comfy-baseurl': '', placeholder: 'http://127.0.0.1:8188',
        value: baseUrl, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setBaseUrl(e.target.value),
      }),
      createElement('button', { className: 'agnes-btn agnes-btn-ghost', disabled: busy, onClick: useLocal }, t('用本机 8188')),
      createElement('input', {
        className: 'agnes-input', placeholder: t('访问令牌（可空）'), type: 'password',
        value: token, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setToken(e.target.value),
      }),
    ),
    createElement('div', { className: 'agnes-mcfg-row' },
      createElement('select', {
        className: 'agnes-input agnes-comfy-checkpoint',
        'aria-label': t('默认 checkpoint（可选）'),
        value: checkpoint,
        onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setCheckpoint(e.target.value),
      },
        createElement('option', { value: '' }, t('默认 checkpoint（可选，由生图页下拉决定）')),
        ...options.map(ck => createElement('option', { key: ck, value: ck }, ck)),
      ),
      createElement('button', { className: 'agnes-btn agnes-btn-primary', disabled: busy, onClick: () => { void save() } }, t('保存')),
      createElement('button', { className: 'agnes-btn agnes-btn-secondary', disabled: busy, onClick: () => { void probeAndFetch() } }, busy ? t('连接中…') : t('测试并读取模型')),
    ),
    checkpoints.length > 0
      ? createElement('div', { className: 'agnes-mcfg-note', 'data-agnes-comfy-models': String(checkpoints.length) },
          t('读到 {0} 个模型，已同步到生图页的模型下拉（本地 · 模型名）。', [checkpoints.length]))
      : null,
  )
}

// ─── KEY 池 ────────────────────────────────────────────────────────────────

interface PoolView {
  vendor: string
  size: number
  keys: Array<{ masked: string; available: boolean; cooldownSec: number; okCount: number; failCount: number }>
}

function KeyPoolSection() {
  const [pools, setPools] = useState<PoolView[]>([])

  useEffect(() => {
    void (async () => {
      try {
        const resp = await fetch('/agnes-studio/api/keypool')
        const data = await resp.json() as { pools?: PoolView[] }
        setPools((data.pools ?? []).filter(pool => pool.size > 0))
      } catch { /* 读不到就不显示 */ }
    })()
  }, [])

  if (pools.length === 0) return null

  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, t('KEY 池')),
    createElement('div', { style: HINT }, t('限流按账号算；多把不同账号的 KEY ≈ 多倍并发。加 <厂商>_API_KEY_2 / _3 即可进池。')),
    ...pools.map(pool => createElement('div', { key: pool.vendor, className: 'agnes-mcfg-dsh' },
      createElement('span', { className: 'agnes-mcfg-name' }, t('{0}（{1} 把）', [pool.vendor, pool.size])),
      createElement('span', { style: HINT }, pool.keys.map(key =>
        `${key.masked}${key.available ? '' : t('（冷却 {0}s）', [key.cooldownSec])}`).join(' · ')),
    )),
  )
}

// ─── 视频模型能力（1.4.0 E1）──────────────────────────────────────────────

/**
 * 只读能力表：列出 MODEL_CAPABILITIES 里每个视频模型的时长 / 分辨率 /
 * 比例 / 模式 / 原生音频 / 参考图上限 / 备注。生成页据此做提交前校验。
 */
function VideoCapabilitiesSection() {
  const entries = Object.entries(MODEL_CAPABILITIES)
  const modeLabel = (mode: string): string => mode === 'text' ? t('文生') : mode === 'keyframe' ? t('首尾帧') : mode === 'reference' ? t('参考图') : mode
  const secondsLabel = (cap: { minSeconds?: number; maxSeconds: number }): string => `${cap.minSeconds ?? 1}–${cap.maxSeconds} 秒`
  return createElement('div', { className: 'agnes-section', 'data-ag-video-caps': '' },
    createElement('div', { className: 'agnes-section-title' }, t('视频模型能力')),
    createElement('div', { style: { ...HINT, marginBottom: '8px' } },
      t('只读能力表：生成页会按此校验时长 / 分辨率 / 模式 / 参考图数量；只有声明支持原生音频的模型才显示音频开关（当前宿主 generateVideo 尚未透传 audio 字段，需宿主补齐后生效）。以厂商实际返回为准。')),
    ...entries.map(([id, cap]) => createElement('div', {
      key: id,
      className: 'agnes-mcfg-dsh',
      style: { flexDirection: 'column', alignItems: 'stretch', gap: '2px' },
    },
      createElement('span', { className: 'agnes-mcfg-name' }, id),
      createElement('span', { style: { ...HINT, color: 'var(--ag-text-2, #c3cbe0)' } },
        t('时长 {0} · 分辨率 {1} · 比例 {2} · 模式 {3} · 音频 {4}', [
          secondsLabel(cap),
          Array.isArray(cap.sizes) && cap.sizes.length > 0 ? cap.sizes.join(' / ') : t('未声明'),
          Array.isArray(cap.ratios) && cap.ratios.length > 0 ? cap.ratios.join(' / ') : t('未声明'),
          Array.isArray(cap.modes) && cap.modes.length > 0 ? cap.modes.map(modeLabel).join(' / ') : t('未声明'),
          cap.nativeAudio === true ? t('支持原生音频') : t('无原生音频'),
        ]),
      ),
      typeof cap.maxRefs === 'number'
        ? createElement('span', { style: HINT }, t('参考图最多 {0} 张', [cap.maxRefs]))
        : null,
      cap.note !== undefined && cap.note !== ''
        ? createElement('span', { style: { ...HINT, fontSize: '10.5px' } }, cap.note)
        : null,
    )),
  )
}

// 1.9.1：设置页分类（模型与密钥 / 本地生图 / 高级 / 关于）。分栏用 display:none 保留已挂载状态，
// 切回来不会重跑 ComfyUI 探活、也不会丢一键准备进度；标题栏右侧的更新徽标仍常驻。
const SETTINGS_TABS: Array<{ id: 'models' | 'local' | 'advanced' | 'about'; label: string }> = [
  { id: 'models', label: '模型与密钥' },
  { id: 'local', label: '本地生图' },
  { id: 'advanced', label: '高级' },
  { id: 'about', label: '关于' },
]
const settingsPanelStyle = (active: boolean): Record<string, string> =>
  active ? { display: 'flex', flexDirection: 'column', gap: '4px' } : { display: 'none' }

export function ModelConfigPanel(props: { advancedTop?: unknown } = {}): unknown {
  const [view, setView] = useState<ConfigView | null>(null)
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [catalogError, setCatalogError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [notReady, setNotReady] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  // 正在编辑的厂商（baseUrl / key 输入框）
  const [draft, setDraft] = useState<Record<string, { baseUrl: string; apiKey: string }>>({})
  const [testing, setTesting] = useState<string>('')
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; detail: string }>>({})

  // 自定义模型表单
  const [newModel, setNewModel] = useState({ id: '', name: '', kind: 'text' as 'text' | 'image' | 'video', baseUrl: '', apiKey: '' })

  // 1.9.1：设置分类；默认「模型与密钥」（原页面顶部内容）。
  const [settingsTab, setSettingsTab] = useState<'models' | 'local' | 'advanced' | 'about'>('models')
  // 版本历史折叠态：默认只显示最近 3 个版本，点按钮展开全部（本地 UI 状态，不持久化）。
  const [historyAll, setHistoryAll] = useState(false)
  const shownHistory = historyAll ? RELEASE_HISTORY : RELEASE_HISTORY.slice(0, 3)

  const refreshCatalog = useCallback(async (force = false) => {
    setRefreshing(true)
    try {
      if (force) clearModelCatalog()
      setCatalog(await loadModelCatalog(force))
      setCatalogError('')
    } catch (e) {
      // 目录拉取失败要把原因显示出来，否则界面只会永远停在"读取中"
      setCatalogError(e instanceof Error ? e.message : String(e))
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => { void refreshCatalog() }, [refreshCatalog])

  const reload = useCallback(async () => {
    const result = await fetchConfig()
    // 顺带取模型清单：默认模型下拉要用它（一次请求，失败也不影响主流程）
    if (result.view !== null) {
      try {
        const resp = await fetch('/agnes-studio/api/models')
        const models = await resp.json() as {
          textModels?: Record<string, string>
          imageModels?: Record<string, string>
          videoModels?: Record<string, string>
          capabilityDefaults?: ConfigView['capabilityDefaults']
        }
        result.view.textModels = models.textModels ?? {}
        result.view.imageModels = models.imageModels ?? {}
        result.view.videoModels = models.videoModels ?? {}
        if (models.capabilityDefaults !== undefined) {
          result.view.capabilityDefaults = models.capabilityDefaults
        }
      } catch { /* 拿不到模型清单就只显示"跟随默认" */ }
    }
    setView(result.view)
    setNotReady(result.notReady)
    setError(result.error)
    if (result.view !== null) {
      const next: Record<string, { baseUrl: string; apiKey: string }> = {}
      for (const vendor of result.view.vendors) next[vendor.id] = { baseUrl: vendor.baseUrl, apiKey: '' }
      setDraft(next)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const flash = (text: string): void => {
    setNotice(text)
    window.setTimeout(() => setNotice(''), 2400)
  }

  const saveVendor = async (vendor: VendorView): Promise<void> => {
    const d = draft[vendor.id] ?? { baseUrl: '', apiKey: '' }
    setBusy(true)
    try {
      const r = await postJson('/agnes-studio/api/model-config/vendor', {
        vendor: vendor.id,
        baseUrl: d.baseUrl,
        apiKey: d.apiKey === '' ? undefined : d.apiKey,
      })
      if (!r.ok) throw new Error(String(r.data.error ?? `HTTP ${r.status}`))
      await reload()
      flash(t('{0} 已保存', [t(vendor.label)]))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const clearVendorKey = async (vendor: VendorView): Promise<void> => {
    setBusy(true)
    try {
      const r = await postJson('/agnes-studio/api/model-config/vendor', { vendor: vendor.id, clearKey: true })
      if (!r.ok) throw new Error(String(r.data.error ?? `HTTP ${r.status}`))
      await reload()
      flash(t('{0} 的密钥已清除（会回退到 DSH 凭据 / .env）', [t(vendor.label)]))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const testVendor = async (vendor: VendorView): Promise<void> => {
    const d = draft[vendor.id] ?? { baseUrl: '', apiKey: '' }
    setTesting(vendor.id)
    try {
      const r = await postJson('/agnes-studio/api/model-config/test', {
        vendor: vendor.id,
        baseUrl: d.baseUrl === '' ? undefined : d.baseUrl,
        apiKey: d.apiKey === '' ? undefined : d.apiKey,
      })
      const result = { ok: r.data.ok === true, detail: String(r.data.detail ?? r.data.error ?? `HTTP ${r.status}`) }
      setTestResult(prev => ({ ...prev, [vendor.id]: result }))
    } catch (e) {
      setTestResult(prev => ({ ...prev, [vendor.id]: { ok: false, detail: e instanceof Error ? e.message : String(e) } }))
    } finally {
      setTesting('')
    }
  }

  const addCustom = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await postJson('/agnes-studio/api/model-config/custom', {
        id: newModel.id.trim(),
        name: newModel.name.trim() === '' ? newModel.id.trim() : newModel.name.trim(),
        kind: newModel.kind,
        baseUrl: newModel.baseUrl.trim(),
        apiKey: newModel.apiKey.trim() === '' ? undefined : newModel.apiKey.trim(),
      })
      if (!r.ok) throw new Error(String(r.data.error ?? `HTTP ${r.status}`))
      setNewModel({ id: '', name: '', kind: 'text', baseUrl: '', apiKey: '' })
      await reload()
      flash(t('自定义模型已加入模型清单'))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const removeCustom = async (id: string): Promise<void> => {
    setBusy(true)
    try {
      const r = await postJson('/agnes-studio/api/model-config/remove', { id })
      if (!r.ok) throw new Error(String(r.data.error ?? `HTTP ${r.status}`))
      await reload()
      flash(t('已删除'))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  // ── 渲染 ──────────────────────────────────────────────────────────
  if (notReady) {
    return createElement('div', { className: 'agnes-mcfg' },
      createElement('div', { className: 'agnes-section' },
        createElement('div', { className: 'agnes-section-title' }, t('模型配置')),
        createElement('div', { style: HINT },
          t('密钥只存本机、只在宿主进程里使用；网页里永远只看到打码后的形态。')),
      ),
    )
  }

  if (view === null) {
    return createElement('div', { className: 'agnes-mcfg' },
      createElement('div', { className: 'agnes-section' },
        createElement('div', { className: 'agnes-section-title' }, t('模型配置')),
        createElement('div', { style: { ...HINT, color: '#ff9a9a' } }, error === '' ? t('读取中…') : t('读取失败：{0}', [error])),
      ),
    )
  }

  const inputStyle = {
    height: '30px',
    padding: '0 10px',
    borderRadius: '10px',
    border: '1px solid rgba(255,255,255,0.12)',
    background: 'rgba(255,255,255,0.06)',
    color: '#eef0f7',
    fontSize: '12px',
    fontFamily: 'inherit',
    outline: 'none',
    minWidth: '0',
  }

  const vendorRow = (vendor: VendorView): unknown => {
    const d = draft[vendor.id] ?? { baseUrl: '', apiKey: '' }
    const result = testResult[vendor.id]
    return createElement('div', { key: vendor.id, className: 'agnes-mcfg-vendor' },
      createElement('div', { className: 'agnes-mcfg-head' },
        createElement('span', { className: 'agnes-mcfg-name' }, t(vendor.label)),
        createElement('span', {
          className: `agnes-badge${vendor.configured ? ' agnes-mcfg-ok' : ''}`,
        }, `${t(SOURCE_LABEL[vendor.source] ?? vendor.source)}${vendor.maskedKey === '' ? '' : ' · ' + vendor.maskedKey}`),
      ),
      createElement('div', { className: 'agnes-mcfg-row' },
        createElement('input', {
          style: { ...inputStyle, flex: '1 1 auto' },
          value: d.baseUrl,
          placeholder: t('Base URL（含 /v1）'),
          onChange: (e: Event) => {
            const value = (e.target as HTMLInputElement).value
            setDraft(prev => ({ ...prev, [vendor.id]: { ...prev[vendor.id] ?? { baseUrl: '', apiKey: '' }, baseUrl: value } }))
          },
        }),
        createElement('input', {
          style: { ...inputStyle, flex: '0 0 200px' },
          type: 'password',
          value: d.apiKey,
          placeholder: vendor.configured ? t('留空 = 不修改') : t('建议用官方卡片填写（此处仍可用）'),
          onChange: (e: Event) => {
            const value = (e.target as HTMLInputElement).value
            setDraft(prev => ({ ...prev, [vendor.id]: { ...prev[vendor.id] ?? { baseUrl: '', apiKey: '' }, apiKey: value } }))
          },
        }),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy,
          onClick: () => { void saveVendor(vendor) },
        }, t('保存')),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy || testing === vendor.id,
          onClick: () => { void testVendor(vendor) },
        }, testing === vendor.id ? t('测试中…') : t('测试')),
        vendor.configured && vendor.source === 'file'
          ? createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: busy,
              onClick: () => { void clearVendorKey(vendor) },
            }, t('清除密钥'))
          : null,
      ),
      result !== undefined
        ? createElement('div', { style: { ...HINT, color: result.ok ? '#7ee0a8' : '#ff9a9a', marginTop: '6px' } },
            `${result.ok ? '✓' : '✕'} ${result.detail}`)
        : null,
    )
  }

  return createElement('div', { className: 'agnes-mcfg' },
    // 有更新时这里会出现一枚「x.y.z 可用」（标题栏与插件详情页各还有一枚）
    createElement('div', { className: 'agnes-mcfg-update' }, createElement(UpdateBadgeMount)),
    error !== '' ? createElement('div', { style: { ...HINT, color: '#ff9a9a', marginBottom: '10px' } }, t('操作失败：{0}', [error])) : null,
    notice !== '' ? createElement('div', { style: { ...HINT, color: '#7ee0a8', marginBottom: '10px' } }, notice) : null,

    // ── 设置分类栏 ──
    createElement('div', {
      className: 'agnes-tabs agnes-mcfg-tabs', 'data-agnes-settings-tabs': '', role: 'tablist',
      style: { marginBottom: '6px', paddingBottom: '0', gap: '8px', flexWrap: 'wrap', overflowX: 'visible' },
    },
      ...SETTINGS_TABS.map(tab => createElement('button', {
        key: tab.id, type: 'button', role: 'tab', 'aria-selected': settingsTab === tab.id,
        className: `agnes-history-filter${settingsTab === tab.id ? ' active' : ''}`,
        'data-agnes-settings-tab': tab.id,
        style: { height: '32px', padding: '0 14px', fontSize: '12.5px', fontWeight: 600, borderRadius: '999px', cursor: 'pointer' },
        onClick: () => setSettingsTab(tab.id),
      }, t(tab.label)))),
    createElement('div', { 'data-agnes-settings-panel': 'models', style: settingsPanelStyle(settingsTab === 'models') },
      // ── 默认模型（按用途）──
    createElement(DefaultsSection, {
      capability: view.capabilityDefaults ?? null,
      catalog,
      catalogError,
      refreshing,
      fallback: {
        text: 'agnes-2.5-flash',
        vision: 'agnes-2.5-flash',
        image: 'agnes-image-2.5-flash',
        video: 'agnes-video-2.5-flash',
        tts: 'mimo-v2.5-tts',
      },
      onRefresh: () => { void refreshCatalog(true) },
      onSaved: (message: string) => setNotice(message),
      onError: (message: string) => setError(message),
    }),

    // ── 厂商 ──
    createElement('div', { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('厂商密钥与端点')),
      // T3：填写入口指向 DSH 官方「插件配置」卡片。
      // 措辞上只说「两种方式都有效、建议用官方卡片」——**不出现「迁移」字样**，
      // 也绝不暗示旧配置会被清掉（双写策略见 src/index.ts 的 Config 段注释）。
      createElement('div', {
        className: 'agnes-mcfg-note',
        style: { marginBottom: '8px' },
      },
        t('填写建议用官方入口：插件 → 插件配置 → dsh-agnes-studio。') +
        t('本页输入框仍然有效（两种方式都有效，保存时会同步到同一处），老配置不会丢。')),
      createElement('div', { style: { ...HINT, marginBottom: '10px' } },
        t('旧存储位置：'), view.configPath, t('。密钥只存本机、只由宿主进程调用时使用，网页里只会看到打码后的形态。优先级：本页配置 → DSH 凭据 → .env。')),
      ...view.vendors.map(vendorRow),
    ),

    // ── 自定义模型 ──
    createElement('div', { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('自定义模型')),
      createElement('div', { style: { ...HINT, marginBottom: '10px' } },
        t('任何 OpenAI 兼容端点都可以接进来（中转站、本地 vLLM、自建网关）。加进来后会出现在模型下拉框里，带「（自定义）」后缀。')),
      view.customModels.length === 0
        ? createElement('div', { style: HINT }, t('还没有自定义模型。'))
        : createElement('div', null, ...view.customModels.map(model =>
            createElement('div', { key: model.id, className: 'agnes-mcfg-custom' },
              createElement('span', { className: 'agnes-mcfg-name' }, model.name),
              createElement('span', { style: HINT }, `${model.id} · ${model.kind} · ${model.baseUrl}`),
              createElement('span', { className: 'agnes-badge' }, model.hasKey ? model.maskedKey : t('无密钥')),
              createElement('button', {
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                disabled: busy,
                onClick: () => { void removeCustom(model.id) },
              }, t('删除')),
            ),
          )),
      createElement('div', { className: 'agnes-mcfg-row', style: { marginTop: '10px' } },
        createElement('input', {
          style: { ...inputStyle, flex: '0 0 160px' },
          placeholder: t('模型 id（如 my-gpt）'),
          value: newModel.id,
          onChange: (e: Event) => setNewModel(prev => ({ ...prev, id: (e.target as HTMLInputElement).value })),
        }),
        createElement('input', {
          style: { ...inputStyle, flex: '0 0 160px' },
          placeholder: t('显示名（可选）'),
          value: newModel.name,
          onChange: (e: Event) => setNewModel(prev => ({ ...prev, name: (e.target as HTMLInputElement).value })),
        }),
        createElement('select', {
          style: { ...inputStyle, flex: '0 0 96px' },
          value: newModel.kind,
          onChange: (e: Event) => setNewModel(prev => ({ ...prev, kind: (e.target as HTMLSelectElement).value as 'text' })),
        },
          createElement('option', { value: 'text' }, t('文本')),
          createElement('option', { value: 'image' }, t('图像')),
          createElement('option', { value: 'video' }, t('视频')),
        ),
        createElement('input', {
          style: { ...inputStyle, flex: '1 1 auto' },
          placeholder: t('Base URL（含 /v1）'),
          value: newModel.baseUrl,
          onChange: (e: Event) => setNewModel(prev => ({ ...prev, baseUrl: (e.target as HTMLInputElement).value })),
        }),
        createElement('input', {
          style: { ...inputStyle, flex: '0 0 160px' },
          type: 'password',
          placeholder: t('API Key（可空）'),
          value: newModel.apiKey,
          onChange: (e: Event) => setNewModel(prev => ({ ...prev, apiKey: (e.target as HTMLInputElement).value })),
        }),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy || newModel.id.trim() === '' || newModel.baseUrl.trim() === '',
          onClick: () => { void addCustom() },
        }, t('添加')),
      ),
    ),

    // ── DSH 侧 ──
    // DSH 会把同一家厂商再挂一份「+ 自动识图」的视觉路由，列表里全是重复项，
    // 这里按「去掉后缀」归并，只展示真正可用的厂商。
    (() => {
      const merged = new Map<string, { models: string[]; error?: string }>()
      for (const provider of view.dsh.providers) {
        const label = (provider.name ?? provider.id).replace(/\s*\+\s*自动识图$/, '')
        const entry = merged.get(label) ?? { models: [] }
        for (const model of provider.models) if (!entry.models.includes(model)) entry.models.push(model)
        if (entry.error === undefined && provider.error !== undefined) entry.error = provider.error
        merged.set(label, entry)
      }
      const rows = [...merged.entries()]
      return createElement('div', { className: 'agnes-section' },
        createElement('div', { className: 'agnes-section-title' }, t('DSH 已配置的模型')),
        view.dsh.available
          ? createElement('div', null,
              createElement('div', { style: { ...HINT, marginBottom: '8px' } },
                t('DSH 里有 {0} 个厂商路由（已按「+ 自动识图」归并）。它们由 DSH 自己管密钥，本页只做展示；想在这里用，就把同一把 Key 填到上面。', [rows.length])),
              ...rows.map(([name, entry]) =>
                createElement('div', { key: name, className: 'agnes-mcfg-dsh' },
                  createElement('span', { className: 'agnes-mcfg-name' }, name),
                  createElement('span', { style: entry.error !== undefined ? { ...HINT, color: 'var(--ag-warn, #f0b46a)' } : HINT },
                    entry.models.length > 0
                      ? t('{0} 个模型：{1}{2}', [entry.models.length, entry.models.slice(0, 6).join(getLocaleTag() === 'en' ? ', ' : '、'), entry.models.length > 6 ? '…' : ''])
                      : entry.error !== undefined
                        ? t('读取失败：{0}', [entry.error])
                        : t('适配器没有列出模型（部分厂商不暴露 /models）')),
                ),
              ),
            )
          : createElement('div', { style: HINT }, t('宿主没有暴露 llm 服务（或没有配置任何厂商），这里为空。')),
      )
    })(),
    ),

    // ── 本地生图（ComfyUI 一键准备 / 手动连接）──
    createElement('div', { 'data-agnes-settings-panel': 'local', style: settingsPanelStyle(settingsTab === 'local') },
      createElement(ComfySection),
    ),

    // ── 高级（KEY 池 / 视频模型能力）──
    createElement('div', { 'data-agnes-settings-panel': 'advanced', style: settingsPanelStyle(settingsTab === 'advanced') },
      // 1.9.1：任务提醒 / 面板打开耗时也归入「高级」，不再常驻设置页顶部。
      props.advancedTop ?? null,
      createElement(KeyPoolSection),
      createElement(VideoCapabilitiesSection),
    ),

    // ── 关于（版本历史）──
    createElement('div', { 'data-agnes-settings-panel': 'about', style: settingsPanelStyle(settingsTab === 'about') },
      // ── 版本历史 ──
    // 数据内置在 release-history.ts（离线可用、CHANGELOG 不在 npm 包里也能看）；
    // 默认只展开最近 3 个版本，否则设置页会被 17 个版本拉得过长。
    createElement('div', { className: 'agnes-section', 'data-ag-release-history': '' },
      createElement('div', { className: 'agnes-section-title' }, t('版本历史')),
      createElement('div', { style: { ...HINT, marginBottom: '10px' } },
        t('当前版本 v{0}。按发布时间倒序，默认显示最近 3 个版本。', [PLUGIN_VERSION])),
      ...shownHistory.map((rel, idx) => createElement('div', {
        key: rel.version,
        style: { padding: '8px 0', borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.06)' },
      },
        createElement('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' } },
          createElement('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--ag-text-2, #2a3c5e)' } },
            'v' + rel.version + (rel.version === PLUGIN_VERSION ? t('（当前）') : '')),
          createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', whiteSpace: 'nowrap' } }, rel.date)),
        ...rel.highlights.map((line, i) => createElement('div', {
          key: i,
          style: { fontSize: '11.5px', lineHeight: '1.55', color: 'var(--ag-text-3, #6e80a3)', marginTop: '2px' },
        }, '· ' + line)),
      )),
      RELEASE_HISTORY.length > 3
        ? createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost agnes-btn-full',
            style: { marginTop: '8px' },
            onClick: () => setHistoryAll(!historyAll),
          }, historyAll ? t('收起版本历史') : t('展开全部 {0} 个版本', [RELEASE_HISTORY.length]))
        : null,
      ),
    ),
  )
}
