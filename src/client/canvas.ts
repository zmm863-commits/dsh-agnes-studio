// ─── 无限画布 — 客户端模型与持久化 ─────────────────────────────────────────
// 节点编排：文本 / 图片 / 视频；支持缩放、拖拽、连线、逐节点 AI 生成。
// 状态保存在 localStorage，生成能力复用现有的 Host 代理。
// ─────────────────────────────────────────────────────────────────────────────
import { t } from './i18n.ts'

export type NodeKind = 'text' | 'image' | 'video'

export interface CanvasNode {
  id: string
  kind: NodeKind
  x: number
  y: number
  title: string
  /** 文本节点正文 / 图片视频节点的提示词 */
  text: string
  /** 生成结果 URL */
  url?: string
  prompt?: string
  status: 'idle' | 'running' | 'done' | 'error'
  error?: string
  createdAt: number
}

export interface CanvasEdge {
  id: string
  from: string       // 源节点（其产物作为参考输入）
  to: string         // 目标节点
}

/**
 * 画布文档 —— **只装画布自己的状态**（节点、连线、视口）。
 *
 * 1.1.8 加的「选中节点 → 下一步」操作条、放大查看、费用确认，都是纯 UI 瞬时态：
 * 它们**刻意不进这个文档**，否则每次选中节点都会触发自动保存（防抖 400ms），
 * 把 localStorage 里那份画布写得莫名其妙。真正要持久化的仍然只有 doc。
 */
export interface CanvasDoc {
  version: 1
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  viewport: { x: number; y: number; scale: number }
  updatedAt: number
  /** 1.4.0 D5：统一 Project 层 id（可空；保存时跟随当前选择的项目）。 */
  projectId?: string
}

const STORAGE_KEY = 'agnes-canvas-v1'

/** 读当前统一项目（localStorage `agnes-current-project`）；「全部/未归档」或读不到返回 undefined。 */
function currentProjectId(): string | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    const raw = localStorage.getItem('agnes-current-project')
    if (raw === null || raw === '' || raw === 'all' || raw === 'unassigned') return undefined
    return raw
  } catch {
    return undefined
  }
}

// ── 画布文件（导出 / 导入）的信封 ──────────────────────────────────────────
// 画布导出的是一个带类型、版本、来源的信封，而不是裸的 CanvasDoc：
//  1. 别的 JSON 文件（剧本 / 项目配置）被误选进「导入画布」时，能一眼认出
//     「这不是泡泡猫画布的导出文件」，而不是把别人的数据当画布读进来；
//  2. 以后文档结构真要升级，读文件的人能先看 version 给出「版本较新，请升级
//     插件」的可读提示，而不是解析出一个缺字段的破画布；
//  3. source 记录导出时的插件版本与时间，排查「哪一版导出的文件」时不用猜。
// localStorage 里仍然存裸 CanvasDoc（见 loadCanvas/saveCanvas），信封只用于
// 文件交换；旧的裸 CanvasDoc 文件也照样能导入（向后兼容）。

export const CANVAS_FILE_TYPE = 'dsh-agnes-studio/canvas'
export const CANVAS_ENVELOPE_VERSION = 1

export interface CanvasFileSource {
  app: 'dsh-agnes-studio'
  /** 导出时客户端的插件版本（构建期注入；非构建环境回退 '0.0.0'）。 */
  version: string
  /** ISO 时间字符串。 */
  exportedAt: string
}

export interface CanvasEnvelope {
  type: typeof CANVAS_FILE_TYPE
  version: typeof CANVAS_ENVELOPE_VERSION
  source: CanvasFileSource
  doc: CanvasDoc
}

/** 解析失败原因：给调用方（以及 smoke）一个稳定的判别字段，UI 用 error 文案。 */
export type CanvasParseErrorCode = 'invalid-json' | 'wrong-type' | 'future-version' | 'invalid-doc'

export type CanvasParseResult =
  | { ok: true; doc: CanvasDoc; legacy?: boolean }
  | { ok: false; code: CanvasParseErrorCode; error: string }

declare const __AGNES_VERSION__: string

/**
 * 读构建期注入的客户端版本号。
 *
 * 模块求值期绝不能因为拿不到版本号而抛错：`__AGNES_VERSION__` 是 tsdown 的
 * `define` 在构建时替换的全局，源码直跑 / 测试环境里它不存在 —— 一旦在模块
 * 顶层直接引用，整个客户端 bundle 加载期就会 ReferenceError，表现为插件
 * 「装好了但侧边栏没有入口」。所以用 typeof 保护 + try/catch，并在非构建
 * 环境回退 '0.0.0'。
 */
function clientVersion(): string {
  try {
    if (typeof __AGNES_VERSION__ === 'string' && __AGNES_VERSION__.trim() !== '') {
      return __AGNES_VERSION__
    }
  } catch { /* 非构建环境没有这个全局 */ }
  return '0.0.0'
}

/**
 * 把当前画布文档包进带类型 / 版本 / 来源的信封，供导出为 .json 文件。
 * 不修改传入的 doc（返回新对象）。
 * @param doc - 当前画布文档。
 * @returns 可直接 JSON.stringify 的信封。
 */
export function serializeCanvas(doc: CanvasDoc): CanvasEnvelope {
  return {
    type: CANVAS_FILE_TYPE,
    version: CANVAS_ENVELOPE_VERSION,
    source: {
      app: 'dsh-agnes-studio',
      version: clientVersion(),
      exportedAt: new Date().toISOString(),
    },
    doc,
  }
}

/**
 * 校验并规范化一份画布文档（只保留画布认识的字段，坏节点直接判废）。
 *
 * 为什么导入时做规范化而不是原样 cast：导入文件来自插件外（用户手改、旧版本、
 * 别的工具），`doc.nodes` 里混进一个缺 `kind` 的对象，渲染期就会在
 * `NODE_SIZE[node.kind]` 处抛错把整个画布页打崩 —— 宁可整份拒绝并给出可读
 * 提示，也不要把坏数据塞进状态。
 * 兼容策略：edges 缺失按空数组、viewport 缺失 / 不合法按默认视图、节点的可选
 * 展示字段缺失按默认值补齐；但 id / kind / x / y 这类结构字段缺了就判废。
 * @param value - 解析后的裸值（不应来自用户可执行代码，只是 JSON 结构）。
 * @returns 合法文档；不合法返回 null。
 */
function normalizeCanvasDoc(value: unknown): CanvasDoc | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.nodes)) return null
  if (raw.edges !== undefined && !Array.isArray(raw.edges)) return null

  const nodes: CanvasNode[] = []
  for (const item of raw.nodes) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
    const n = item as Record<string, unknown>
    if (typeof n.id !== 'string' || n.id === '') return null
    if (n.kind !== 'text' && n.kind !== 'image' && n.kind !== 'video') return null
    if (typeof n.x !== 'number' || !Number.isFinite(n.x)) return null
    if (typeof n.y !== 'number' || !Number.isFinite(n.y)) return null
    const kind = n.kind as NodeKind
    const status = n.status === 'running' || n.status === 'done' || n.status === 'error' ? n.status : 'idle'
    const node: CanvasNode = {
      id: n.id,
      kind,
      x: n.x,
      y: n.y,
      title: typeof n.title === 'string' ? n.title : KIND_META[kind].name,
      text: typeof n.text === 'string' ? n.text : '',
      status,
      createdAt: typeof n.createdAt === 'number' && Number.isFinite(n.createdAt) ? n.createdAt : Date.now(),
    }
    if (typeof n.url === 'string') node.url = n.url
    if (typeof n.prompt === 'string') node.prompt = n.prompt
    if (typeof n.error === 'string') node.error = n.error
    nodes.push(node)
  }

  const edges: CanvasEdge[] = []
  const rawEdges = raw.edges as unknown[] | undefined
  if (rawEdges !== undefined) {
    for (const item of rawEdges) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
      const e = item as Record<string, unknown>
      if (typeof e.id !== 'string' || typeof e.from !== 'string' || typeof e.to !== 'string') return null
      edges.push({ id: e.id, from: e.from, to: e.to })
    }
  }

  let viewport = { x: 0, y: 0, scale: 1 }
  const rawViewport = raw.viewport as Record<string, unknown> | undefined
  if (rawViewport !== undefined && rawViewport !== null && typeof rawViewport === 'object'
    && typeof rawViewport.x === 'number' && Number.isFinite(rawViewport.x)
    && typeof rawViewport.y === 'number' && Number.isFinite(rawViewport.y)
    && typeof rawViewport.scale === 'number' && Number.isFinite(rawViewport.scale) && rawViewport.scale > 0) {
    viewport = { x: rawViewport.x, y: rawViewport.y, scale: rawViewport.scale }
  }

  return {
    version: 1,
    nodes,
    edges,
    viewport,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    ...(typeof raw.projectId === 'string' && raw.projectId !== '' ? { projectId: raw.projectId } : {}),
  }
}

/**
 * 解析一份画布导入文件（信封或旧的裸 CanvasDoc），返回可读结果。
 *
 * 结果区分四类失败，UI 据此给出人话：
 *  - invalid-json：文件不是 JSON；
 *  - wrong-type：JSON 合法但 type 不是本插件的画布类型；
 *  - future-version：是同类型信封，但版本比当前插件支持的新 —— 明确提示
 *    「请升级插件」，而不是含糊地说文件坏了；
 *  - invalid-doc：类型 / 版本没问题，但文档结构不合法（缺 nodes、坏节点等）。
 *
 * 向后兼容：1.2.x 及更早导出的是裸 CanvasDoc（没有 type/version 信封），
 * 只要 `version === 1` 且 `nodes` 是数组就按旧文档读取并规范化。
 * @param raw - 文件全文。
 * @returns 成功为 `{ ok: true, doc }`（旧文档附 `legacy: true`）；失败带可读 error。
 */
export function parseCanvasEnvelope(raw: string): CanvasParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, code: 'invalid-json', error: t('文件不是有效的 JSON，无法作为画布导入') }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'invalid-doc', error: t('画布文件内容不完整或已损坏') }
  }
  const obj = parsed as Record<string, unknown>

  // 信封：只要带 type 就按信封判，不能把 type 不对的文件当成裸文档放行。
  if (Object.prototype.hasOwnProperty.call(obj, 'type')) {
    if (obj.type !== CANVAS_FILE_TYPE) {
      return { ok: false, code: 'wrong-type', error: t('这不是泡泡猫画布的导出文件') }
    }
    const version = obj.version
    if (typeof version === 'number' && version > CANVAS_ENVELOPE_VERSION) {
      return {
        ok: false,
        code: 'future-version',
        error: t('画布文件版本较新（v{0}），当前插件只支持 v{1}，请升级插件', [version, CANVAS_ENVELOPE_VERSION]),
      }
    }
    if (version !== CANVAS_ENVELOPE_VERSION) {
      return { ok: false, code: 'invalid-doc', error: t('画布文件内容不完整或已损坏') }
    }
    const doc = normalizeCanvasDoc(obj.doc)
    if (doc === null) {
      return { ok: false, code: 'invalid-doc', error: t('画布文件内容不完整或已损坏') }
    }
    return { ok: true, doc }
  }

  // 旧版裸 CanvasDoc（没有信封）：version 固定为 1，nodes 必须是数组。
  if (obj.version === 1 && Array.isArray(obj.nodes)) {
    const doc = normalizeCanvasDoc(obj)
    if (doc !== null) return { ok: true, doc, legacy: true }
  }
  return { ok: false, code: 'invalid-doc', error: t('画布文件内容不完整或已损坏') }
}

export const NODE_SIZE: Record<NodeKind, { w: number; h: number }> = {
  text: { w: 260, h: 190 },
  image: { w: 260, h: 250 },
  video: { w: 280, h: 265 },
}

export const KIND_META: Record<NodeKind, { icon: string; name: string; hint: string }> = {
  text: { icon: '📝', name: '文本', get hint() { return t('剧本 / 分镜 / 灵感，可让 AI 续写') } },
  image: { icon: '🖼', name: '图片', get hint() { return t('文生图，可接图片作参考') } },
  video: { icon: '🎬', name: '视频', get hint() { return t('文生视频 / 图生视频') } },
}

export function createNode(kind: NodeKind, x: number, y: number): CanvasNode {
  return {
    id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    kind,
    x: Math.round(x),
    y: Math.round(y),
    title: KIND_META[kind].name,
    text: '',
    status: 'idle',
    createdAt: Date.now(),
  }
}

/** A small starter graph so the canvas is not an empty void on first open. */
export function createStarterDoc(): CanvasDoc {
  const n1 = createNode('text', 60, 80)
  n1.title = '剧本'
  n1.text = '雨夜，林越站在医院天台，手里攥着那枚古玉。楼下传来救护车的鸣笛。'
  const n2 = createNode('image', 380, 60)
  n2.title = '分镜 1'
  n2.text = '雨夜医院天台，男子手持青色古玉，电影感，冷色调，远景'
  const n3 = createNode('video', 700, 80)
  n3.title = '镜头 1'
  n3.text = '男子缓缓展开手掌，古玉微微发光，雨点打在肩头，镜头缓慢推近'
  return {
    version: 1,
    nodes: [n1, n2, n3],
    edges: [{ id: 'e1', from: n2.id, to: n3.id }],
    viewport: { x: 0, y: 0, scale: 1 },
    updatedAt: Date.now(),
  }
}

export function loadCanvas(): CanvasDoc | null {
  try {
    const raw = localStorage?.getItem(STORAGE_KEY)
    if (!raw) return null
    const doc = JSON.parse(raw) as CanvasDoc
    if (doc?.version !== 1 || !Array.isArray(doc.nodes)) return null
    return doc
  } catch { return null }
}

export function saveCanvas(doc: CanvasDoc): void {
  try {
    const projectId = currentProjectId()
    localStorage?.setItem(STORAGE_KEY, JSON.stringify({ ...doc, updatedAt: Date.now(), ...(projectId !== undefined ? { projectId } : {}) }))
  } catch { /* 配额满或不可用：忽略，画布不阻塞 */ }
}

export function clearCanvas(): void {
  try { localStorage?.removeItem(STORAGE_KEY) } catch { /* ignore */ }
}

/** Upstream nodes feeding `id` (their media can be used as reference). */
export function inputsOf(doc: CanvasDoc, id: string): CanvasNode[] {
  return doc.edges.filter(e => e.to === id)
    .map(e => doc.nodes.find(n => n.id === e.from))
    .filter((n): n is CanvasNode => n !== undefined)
}

/**
 * 新增 `from → to` 这条边会不会让画布成环（1.2.0 · T3）。
 *
 * 为什么必须挡：本画布的边语义是「上游产物作为下游的参考输入」，而生成时会
 * 沿边**回溯收集**参考图（见 inputsOf）。一旦允许 A→B→A，回溯就是死循环 ——
 * 即便实现里用 visited 兜住，环也让「谁是源头」失去意义：两个节点互为上游，
 * 提示词该以谁为准说不清。所以宁可挡在连线上，也不做「允许成环但运行时兜底」。
 *
 * 判定用可达性而不是数入度：`from → to` 成环 ⟺ 既有图里 `to` 已经能走到 `from`，
 * 一次 DFS 即可（画布最多几十个节点，没必要上 Tarjan）。
 * @param edges - 当前全部连线。
 * @param from - 新边的源节点 id。
 * @param to - 新边的目标节点 id。
 * @returns true 表示会成环，调用方应拒绝这条边。
 */
export function wouldCreateCycle(edges: CanvasEdge[], from: string, to: string): boolean {
  if (from === to) return true // 自连是最短的环，顺手挡掉
  const seen = new Set<string>()
  const stack: string[] = [to]
  while (stack.length > 0) {
    const cur = stack.pop() as string
    if (cur === from) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const e of edges) if (e.from === cur) stack.push(e.to)
  }
  return false
}
