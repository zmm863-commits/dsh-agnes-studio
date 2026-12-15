// ─── 无限画布 — 客户端模型与持久化 ─────────────────────────────────────────
// 节点编排：文本 / 图片 / 视频；支持缩放、拖拽、连线、逐节点 AI 生成。
// 状态保存在 localStorage，生成能力复用现有的 Host 代理。
// ─────────────────────────────────────────────────────────────────────────────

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
}

const STORAGE_KEY = 'agnes-canvas-v1'

export const NODE_SIZE: Record<NodeKind, { w: number; h: number }> = {
  text: { w: 260, h: 190 },
  image: { w: 260, h: 250 },
  video: { w: 280, h: 265 },
}

export const KIND_META: Record<NodeKind, { icon: string; name: string; hint: string }> = {
  text: { icon: '📝', name: '文本', hint: '剧本 / 分镜 / 灵感，可让 AI 续写' },
  image: { icon: '🖼', name: '图片', hint: '文生图，可接图片作参考' },
  video: { icon: '🎬', name: '视频', hint: '文生视频 / 图生视频' },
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
    localStorage?.setItem(STORAGE_KEY, JSON.stringify({ ...doc, updatedAt: Date.now() }))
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
