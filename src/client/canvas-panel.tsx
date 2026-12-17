/**
 * 无限画布 —— 节点化创作编排。
 *
 * 能力：缩放（滚轮/按钮）、平移（拖空白/空格拖）、节点拖拽、连线、
 * 逐节点真实 AI 生成（文本续写 / 文生图 / 文生视频·图生视频），
 * 状态存 localStorage。
 */

import { useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'
import { t } from './i18n.ts'

import { injectStyles } from './styles.ts'
import { generateImage, generateVideo, pollVideoStatus } from './studio.ts'
import {
  createNode, createStarterDoc, loadCanvas, saveCanvas, clearCanvas, inputsOf, wouldCreateCycle,
  serializeCanvas, parseCanvasEnvelope,
  KIND_META, NODE_SIZE,
  type CanvasDoc, type CanvasNode, type NodeKind,
} from './canvas.ts'
import { downloadViaFileActions } from './file-actions'

const API_BASE = '/agnes-studio/api'

/** 文本模型续写（走宿主代理的 OpenAI 兼容端点）。 */
async function continueText(prompt: string, model: string): Promise<string> {
  const resp = await fetch(`${API_BASE}/proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: '/v1/chat/completions',
      params: {
        model,
        messages: [
          { role: 'system', content: '你是影视分镜与剧本助手。用简洁中文续写或扩写，只输出正文，不要解释。' },
          { role: 'user', content: prompt },
        ],
        max_tokens: 800,
      },
    }),
  })
  const data = await resp.json().catch(() => ({}))
  if (data?.error) throw new Error(data.error)
  const out = data?.choices?.[0]?.message?.content
  if (!out) throw new Error(t('文本模型未返回内容'))
  return String(out)
}

interface Props {
  textModels: Record<string, string>
  imageModels: Record<string, string>
  videoModels: Record<string, string>

  // ── 跨节点动作（T4）─────────────────────────────────────────────────────
  // 画布自己不持有「切到哪一页 / 提示词写什么 / 队列排不排」—— 这些都在
  // panel.tsx 手里，所以下面全是回调；画布只负责问「要不要做这一步」。
  /** 写到提示词页：切页签 + 填 prompt（不产生费用）。 */
  onWritePrompt?: (text: string, target: 'image' | 'video') => void
  /** 图片 → 图生视频：入队一个首帧任务（会产生费用，调用方已先确认）。 */
  onImageToVideo?: (url: string, text: string) => void
  /** 图片 → 作为参考图新建生图：只导航与预填（不产生费用）。 */
  onImageToEdit?: (url: string, text: string) => void
  /** 文本 → 生成配图：入队一个图片任务（会产生费用，调用方已先确认）。 */
  onTextToImage?: (text: string) => void
  /** 视频 → 抽帧再编辑：切到生视频页并把该视频地址设为首帧。 */
  onVideoContinue?: (url: string, text: string) => void
  /**
   * 本页是否被隐藏（1.2.0 · T3）。
   *
   * 撤销/重做的快捷键挂在 document 上，而画布页是「挂过就不再卸载」的懒挂载页：
   * 不带这个标记的话，用户停在生图页按 Ctrl+Z 也会把看不见的画布撤一步。
   */
  inactive?: boolean
}

/**
 * 「本会话不再问」的记忆。
 *
 * 用模块级变量而不是 localStorage：会话 = 本次页面打开，刷新即重置；
 * 存进 localStorage 会变成「永久不再问」，那就把确认的意义抹掉了。
 */
let costConfirmedThisSession = false

// ── 撤销 / 重做（1.2.0 · T3）───────────────────────────────────────────────

/**
 * 撤销栈与重做栈的容量上限（步数）。
 *
 * 为什么限 30：快照是整份 `JSON.stringify(doc)`，画布文档几十 KB，30 步 ≈ 1MB
 * 量级的内存；再往上「撤销」会退回到用户早就忘掉的状态，收益递减。
 */
const UNDO_LIMIT = 30
/**
 * 同一来源的连续写操作合并成一步的窗口（毫秒）。
 *
 * 打字（每个字符一次 patchNode）、拖节点（每次 mousemove 一次写）如果逐步压栈，
 * 30 步会在一次拖拽里烧光，「撤销」也变成逐字符回退 —— 所以同 key 在窗口内只压一次，
 * 窗口从「上一次压栈」重新计时（连续输入期间一直合并，停手 700ms 才断开）。
 */
const UNDO_COALESCE_MS = 700

/**
 * 撤销栈：**只在内存里**，模块级（面板切页卸载再回来仍然可撤销）。
 *
 * 刻意不进 localStorage：① 每步一份整文档快照，写盘会把自动保存那份数据
 * 撑爆；② 撤销是「这次打开面板期间的操作」语义，刷新后还留着反而更困惑。
 * 存 JSON 字符串而不是对象：JSON.parse 出来的是全新对象，天然没有引用共享
 * （存对象的话，后续原地改动会把栈里的快照一起改掉）。
 */
const undoPast: string[] = []
const undoFuture: string[] = []
/** 合并窗口的记账：上一次压栈的 key 与时间。 */
let undoLastKey = ''
let undoLastAt = 0

/**
 * 写操作前压一步快照。
 * @param cur - 写操作**之前**的文档。
 * @param key - 操作来源标识（如 `patch:n1` / `drag:n1` / `edge`）；同 key 才参与合并。
 */
function pushUndo(cur: CanvasDoc, key: string): void {
  const now = Date.now()
  if (key === undoLastKey && now - undoLastAt < UNDO_COALESCE_MS) {
    undoLastAt = now
    return
  }
  undoLastKey = key
  undoLastAt = now
  undoPast.push(JSON.stringify(cur))
  if (undoPast.length > UNDO_LIMIT) undoPast.shift()
  // 新操作清空重做栈：撤销后又做了新改动，旧的「未来」分支已经不成立
  undoFuture.length = 0
}

export function CanvasPanel(props: Props) {
  injectStyles()

  const { textModels, imageModels, videoModels, inactive } = props

  const [doc, setDoc] = useState<CanvasDoc>(() => loadCanvas() ?? createStarterDoc())
  /**
   * `doc` 的实时引用。
   *
   * 撤销要在**写操作之前**拿到当前文档，而闭包里的 `doc` 只到上一次渲染为止 ——
   * 拖拽、连打这种一帧内多次写的场景会读到旧值，压进去的快照就少最后一笔。
   * 所以每次写都同步更新它（undo/redo 也走它），渲染期直接赋值即可：
   * 赋的是同一个值，重复渲染无副作用。
   *
   * 写成 `useRef(doc) as {...}` 而不是 `useRef<CanvasDoc>(doc)`：react-shim 的
   * useRef 是 any，带类型参数会新增一条 TS2347（基线已 120 条，别再添），
   * 断言拿到的是同一个类型。
   */
  const docRef = useRef(doc) as { current: CanvasDoc }
  docRef.current = doc
  const [selected, setSelected] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [linkFrom, setLinkFrom] = useState<string>('')
  const [spaceDown, setSpaceDown] = useState(false)
  /** 放大查看的图片地址（空串 = 不展示）。 */
  const [zoomUrl, setZoomUrl] = useState<string>('')
  /** 跨节点「会产生费用」的轻确认（空 = 没有待确认的动作）。 */
  const [pendingCost, setPendingCost] = useState<{ label: string; run: () => void } | null>(null)
  /** 勾选「本会话不再问」（只活到刷新为止）。 */
  const [noAskAgain, setNoAskAgain] = useState(false)
  /**
   * 工具条右侧的一次性提示（连线被拦 / 已撤销 / 已重做）。
   *
   * 为什么不复用 `error`：那条是红色错误条，会长期挂着直到下一次生成，
   * 而这些是「刚刚发生了什么」的反馈，2.6s 后自己消失才不打扰。
   */
  const [flashMsg, setFlashMsg] = useState('')
  // 不带类型参数：shim 的 useRef 是 any，`useRef<any>` 会多吃一条 TS2347
  const flashTimer = useRef(null)
  /** 隐藏的导入文件选择框（点「导入」时触发 click）。 */
  const importInputRef = useRef(null)

  const wrapRef = useRef<any>(null)
  const dragRef = useRef<any>(null)

  const textModel = Object.keys(textModels)[0] || 'agnes-3.0-flash'
  const imageModel = Object.keys(imageModels)[0] || 'agnes-image-2.5-flash'
  const videoModel = Object.keys(videoModels)[0] || 'agnes-video-2.5-flash'

  // 自动保存（防抖 400ms）
  useEffect(() => {
    const t = setTimeout(() => saveCanvas(doc), 400)
    return () => clearTimeout(t)
  }, [doc])

  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceDown(true) }
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceDown(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  /**
   * 唯一的文档写入口：先压撤销快照，再更新 ref 与 state。
   *
   * 所有写操作都收敛到这里 —— 散在各处直接调 setDoc 的话，只要漏压一步栈，
   * 撤销就会「跳过」某个操作，用户按撤销却回到更早的状态，比没有撤销更难解释。
   * @param next - 由当前文档算出新文档；返回同一个引用表示「没变化」，直接跳过。
   * @param undoKey - 撤销来源标识；不传 = 这次写不进撤销栈（见 patchNode）。
   */
  const commit = useCallback((next: (d: CanvasDoc) => CanvasDoc, undoKey?: string): void => {
    const cur = docRef.current
    const resolved = next(cur)
    if (resolved === cur) return
    if (undoKey !== undefined) pushUndo(cur, undoKey)
    docRef.current = resolved
    setDoc(resolved)
  }, [])

  /** 弹一条 2.6s 后自动消失的提示（不进错误条）。 */
  const flash = useCallback((msg: string): void => {
    setFlashMsg(msg)
    if (flashTimer.current !== null) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => { setFlashMsg('') }, 2600)
  }, [])

  // 卸载时别让定时器再碰已卸载的组件
  useEffect(() => () => {
    if (flashTimer.current !== null) clearTimeout(flashTimer.current)
  }, [])

  /** 撤销：弹栈 → 把压栈前的文档还回去，同时把当前文档压进重做栈。 */
  const undo = useCallback((): void => {
    if (undoPast.length === 0) return
    const snap = undoPast.pop() as string
    try {
      undoFuture.push(JSON.stringify(docRef.current))
      if (undoFuture.length > UNDO_LIMIT) undoFuture.shift()
      const restored = JSON.parse(snap) as CanvasDoc
      docRef.current = restored
      setDoc(restored)
      flash(t('已撤销'))
    } catch { /* 快照损坏：当作没撤销，绝不把画布写成 undefined */ }
  }, [flash])

  /** 重做：撤销的逆操作。 */
  const redo = useCallback((): void => {
    if (undoFuture.length === 0) return
    const snap = undoFuture.pop() as string
    try {
      undoPast.push(JSON.stringify(docRef.current))
      if (undoPast.length > UNDO_LIMIT) undoPast.shift()
      const restored = JSON.parse(snap) as CanvasDoc
      docRef.current = restored
      setDoc(restored)
      flash(t('已重做'))
    } catch { /* 同上 */ }
  }, [flash])

  /**
   * 撤销 / 重做快捷键（1.2.0 · T3）：Ctrl/Cmd+Z 撤销，Ctrl/Cmd+Shift+Z（或 Ctrl+Y）重做。
   *
   * 三条必须守住的边界：
   *  1. **capture 阶段**注册 —— 与面板的 Ctrl+Enter 同款理由：不接住的话，
   *     焦点若在外层输入框，按键先被别人吃掉；
   *  2. **输入框里不接管** —— textarea/input 的 Ctrl+Z 是浏览器自己的文本撤销，
   *     抢过来会让人在节点正文里改不了错字；
   *  3. **本页隐藏时不接管** —— 画布页挂过就不卸载，停在生图页按 Ctrl+Z
   *     却把看不见的画布撤了一步，是最难排查的一类「没反应/乱动」。
   *
   * 位置也有讲究：本 effect 必须排在 undo/redo 声明**之后** —— 依赖数组会在
   * 渲染期立刻读它们，放前面是 TDZ（TS2448，运行时同款 ReferenceError）。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const raw = e.key.toLowerCase()
      if (raw !== 'z' && raw !== 'y') return
      const node = e.target as HTMLElement | null
      const tag = String(node?.tagName ?? '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || node?.isContentEditable === true) return
      if (inactive === true) return
      const redoing = e.shiftKey || raw === 'y'
      if (redoing) {
        if (undoFuture.length === 0) return
        e.preventDefault()
        e.stopPropagation()
        redo()
      } else {
        if (undoPast.length === 0) return
        e.preventDefault()
        e.stopPropagation()
        undo()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [inactive, undo, redo])

  const patchNode = useCallback((id: string, patch: Partial<CanvasNode>) => {
    // 生成结果不算可撤销操作：撤销一张已经生成的图既不退钱，也不该把产物从画布上
    // 抹掉（状态会变成「重新生成一次」，反而误导）。只有用户的文本/标题编辑可撤销。
    const undoable = !('status' in patch) && !('url' in patch) && !('error' in patch)
    commit(
      (d: CanvasDoc) => ({ ...d, nodes: d.nodes.map(n => n.id === id ? { ...n, ...patch } : n) }),
      undoable ? `patch:${id}` : undefined,
    )
  }, [commit])

  // ── 平移 ────────────────────────────────────────────────────────────────
  const onBackgroundDown = useCallback((e: any) => {
    // 只响应空白处 / 空格拖拽，避免和节点拖拽打架
    if (e.target !== e.currentTarget && !spaceDown) return
    if (e.button !== 0) return
    dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: doc.viewport.x, oy: doc.viewport.y }
    const move = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d) return
      // 平移也进撤销栈（key 相同 → 连续移动合并成一步，见 pushUndo）
      commit((cur: CanvasDoc) => ({
        ...cur,
        viewport: { ...cur.viewport, x: d.ox + (ev.clientX - d.sx), y: d.oy + (ev.clientY - d.sy) },
      }), 'viewport')
    }
    const up = () => { dragRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }, [doc.viewport, spaceDown, commit])

  // ── 缩放 ────────────────────────────────────────────────────────────────
  const onWheel = useCallback((e: any) => {
    const rect = wrapRef.current?.getBoundingClientRect?.()
    if (!rect) return
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
    commit((cur: CanvasDoc) => {
      const scale = Math.min(2.5, Math.max(0.3, cur.viewport.scale * factor))
      const k = scale / cur.viewport.scale
      // 以光标为锚点缩放，缩放时画面不跑偏
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      return {
        ...cur,
        viewport: {
          scale,
          x: cx - k * (cx - cur.viewport.x),
          y: cy - k * (cy - cur.viewport.y),
        },
      }
    }, 'viewport')
  }, [commit])

  const zoomBy = useCallback((factor: number) => {
    commit((cur: CanvasDoc) => ({ ...cur, viewport: { ...cur.viewport, scale: Math.min(2.5, Math.max(0.3, cur.viewport.scale * factor)) } }), 'viewport')
  }, [commit])

  const resetView = useCallback(() => {
    commit((cur: CanvasDoc) => ({ ...cur, viewport: { x: 0, y: 0, scale: 1 } }), 'viewport')
  }, [commit])

  // ── 节点拖拽 ────────────────────────────────────────────────────────────
  const onNodeDown = useCallback((e: any, node: CanvasNode) => {
    if (e.button !== 0) return
    const tag = String(e.target?.tagName ?? '').toLowerCase()
    if (tag === 'textarea' || tag === 'input' || tag === 'button' || tag === 'select' || tag === 'a') return
    if (e.target?.dataset?.port !== undefined) return   // 端口自己处理
    e.stopPropagation()
    setSelected(node.id)
    const scale = doc.viewport.scale
    dragRef.current = { kind: 'node', id: node.id, sx: e.clientX, sy: e.clientY, ox: node.x, oy: node.y, scale }
    const move = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d || d.kind !== 'node') return
      const nx = d.ox + (ev.clientX - d.sx) / d.scale
      const ny = d.oy + (ev.clientY - d.sy) / d.scale
      // 同一节点的连续拖动共用一个 key → 整段拖拽只占一步撤销
      commit((cur: CanvasDoc) => ({ ...cur, nodes: cur.nodes.map(n => n.id === d.id ? { ...n, x: Math.round(nx), y: Math.round(ny) } : n) }), `drag:${node.id}`)
    }
    const up = () => { dragRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }, [doc.viewport.scale, commit])

  // ── 连线 ────────────────────────────────────────────────────────────────
  const startLink = useCallback((e: any, node: CanvasNode) => {
    e.stopPropagation()
    setLinkFrom(node.id)
  }, [])

  const finishLink = useCallback((e: any, target: CanvasNode) => {
    e.stopPropagation()
    const from = linkFrom
    // 无论成不成，这一轮连线都结束：留在「连线中」会让下一次点端口接错源
    setLinkFrom('')
    if (!from || from === target.id) return
    const edges = docRef.current.edges
    if (edges.some(x => x.from === from && x.to === target.id)) {
      flash(t('这两个节点已经连过了'))
      return
    }
    // 1.2.0 · T3：环路校验。只挡自连与重复边是不够的 —— A→B 之后再连 B→A
    // 同样成环，而这条边看起来毫无问题（wouldCreateCycle 里有判定说明）。
    if (wouldCreateCycle(edges, from, target.id)) {
      flash(t('已阻止成环：目标已经能绕回起点（A→B→A）'))
      return
    }
    commit((cur: CanvasDoc) => ({
      ...cur,
      edges: [...cur.edges, {
        id: 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        from, to: target.id,
      }],
    }), 'edge')
  }, [linkFrom, commit, flash])

  const removeEdge = useCallback((id: string) => {
    commit((cur: CanvasDoc) => ({ ...cur, edges: cur.edges.filter(e => e.id !== id) }), 'edge')
  }, [commit])

  // ── 节点操作 ────────────────────────────────────────────────────────────
  const addNode = useCallback((kind: NodeKind) => {
    commit((cur: CanvasDoc) => {
      const n = createNode(kind, 80 + cur.nodes.length * 26, 120 + cur.nodes.length * 22)
      return { ...cur, nodes: [...cur.nodes, n] }
    }, 'node-add')
  }, [commit])

  const removeNode = useCallback((id: string) => {
    commit((cur: CanvasDoc) => ({
      ...cur,
      nodes: cur.nodes.filter(n => n.id !== id),
      edges: cur.edges.filter(e => e.from !== id && e.to !== id),
    }), 'node-del')
    setSelected('')
  }, [commit])

  // ── 真实生成 ────────────────────────────────────────────────────────────
  const generate = useCallback(async (node: CanvasNode) => {
    if (busy) return
    const prompt = (node.text || '').trim()
    if (!prompt) { setError(t('请先填写提示词')); return }
    setBusy(true); setError('')
    patchNode(node.id, { status: 'running', error: undefined })

    try {
      if (node.kind === 'text') {
        const out = await continueText(prompt, textModel)
        patchNode(node.id, { status: 'done', url: undefined, prompt, text: prompt + '\n\n' + out })
      } else if (node.kind === 'image') {
        // 把上游图片节点当作参考图（图生图）
        const refs = inputsOf(doc, node.id).filter(n => n.kind === 'image' && n.url).map(n => n.url!)
        const r = await generateImage({ prompt, model: imageModel, images: refs.length ? refs : undefined })
        patchNode(node.id, { status: 'done', url: r.url, prompt })
      } else {
        const refs = inputsOf(doc, node.id).filter(n => n.kind === 'image' && n.url).map(n => n.url!)
        const req: any = {
          prompt,
          model: videoModel,
          mode: refs.length ? 'reference' : 'text',
          seconds: '5',
          size: '720P',
        }
        if (refs.length) req.images = refs
        const { videoId, taskId } = await generateVideo(req)
        const key = videoId || taskId
        if (!key) throw new Error(t('视频接口未返回任务 ID'))
        // 轮询到完成（最长 15 分钟）
        const deadline = Date.now() + 15 * 60_000
        let url = ''
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 8000))
          const st = await pollVideoStatus(key)
          if (st.status === 'completed' && st.url) { url = st.url; break }
          if (st.status === 'failed') throw new Error(st.error || t('视频生成失败'))
        }
        if (!url) throw new Error(t('视频生成超时'))
        patchNode(node.id, { status: 'done', url, prompt })
      }
    } catch (e: any) {
      patchNode(node.id, { status: 'error', error: e?.message || t('生成失败') })
      setError(e?.message || t('生成失败'))
    } finally {
      setBusy(false)
    }
  }, [busy, doc, textModel, imageModel, videoModel, patchNode])

  const resetDoc = useCallback(() => {
    clearCanvas()
    // 进撤销栈：清空画布是最容易误点的一下，必须能一键回到原样
    commit(() => createStarterDoc(), 'reset')
    setSelected('')
  }, [commit])

  // ── 导出 / 导入整份画布文件 ──────────────────────────────────────────────
  // 文件格式是带 type / version / source 的信封（见 canvas.ts 的 serializeCanvas /
  // parseCanvasEnvelope）；导出不改变画布状态，导入则走 commit 压撤销快照。

  /** 导出：当前文档 → 信封 JSON → Blob 临时 URL 交给官方下载（无服务时 anchor 兜底）。 */
  const handleExport = useCallback((): void => {
    try {
      const envelope = serializeCanvas(docRef.current)
      const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      // 不在点击回调里 await：下载是否成功由官方服务/浏览器负责，失败也只
      // 会回退，不该拖住 UI。临时 URL 留 60s 再回收，保证异步下载已完成读取。
      void downloadViaFileActions(url, `泡泡猫画布-${stamp}.json`, 'application/json')
      setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 60_000)
      flash(t('已导出画布文件'))
    } catch (e: any) {
      flash(t('导出失败：{0}', [e?.message || t('未知错误')]))
    }
  }, [flash])

  /** 点「导入」= 触发隐藏 input 的 click（不用 <label for>，避免和按钮样式打架）。 */
  const triggerImport = useCallback((): void => {
    importInputRef.current?.click?.()
  }, [])

  /**
   * 读文件 → 解析信封 → 成功则整份替换并压撤销快照，失败 flash 可读原因。
   *
   * 几条边界：
   *  - 成功导入是一条真正的可撤销操作：导入前的画布压进 undoPast，Ctrl+Z 能回来；
   *    撤销栈里的旧快照与导入的文档各自独立（doc 是新解析对象，无引用共享）；
   *  - 导入后清掉选中节点 / 连线中状态 / 错误条：旧选中 id 在新文档里未必存在，
   *    留着会让操作条指向不存在的节点；
   *  - 同一份文件改完再选一次也要能触发 change → 读完立即把 input.value 清空；
   *  - 导入成功立刻 saveCanvas，不等 400ms 自动保存防抖。
   */
  const handleImportFile = useCallback(async (e: any): Promise<void> => {
    const input = e?.target
    const file = input?.files?.[0]
    if (input) input.value = ''
    if (!file) return
    try {
      const text: string = typeof file.text === 'function'
        ? await file.text()
        : await new Response(file).text()
      const parsed = parseCanvasEnvelope(text)
      if (!parsed.ok) {
        flash(parsed.error)
        return
      }
      // key 带时间戳：连续两次导入不能被 700ms 合并窗口并成一步，否则撤销会
      // 跳过中间那份画布（见 pushUndo 的合并规则）。
      commit(() => parsed.doc, `import:${Date.now()}`)
      saveCanvas(parsed.doc)
      setSelected('')
      setLinkFrom('')
      setError('')
      flash(parsed.legacy === true ? t('已导入旧版画布文件（格式已自动兼容）') : t('已导入画布'))
    } catch (err: any) {
      flash(t('读取画布文件失败：{0}', [err?.message || t('无法读取文件')]))
    }
  }, [commit, flash])

  // ── 选中节点 → 下一步（T4）──────────────────────────────────────────────

  /**
   * 会花钱的跨节点动作先过一道轻确认。
   *
   * 「首次触发 + 本会话不再问」是常见折中：第一次要说清楚这是付费动作，
   * 之后重复点同一批动作不该每次都拦一道（见 costConfirmedThisSession）。
   * @param label - 动作名，写进确认文案。
   * @param run - 用户确认后真正执行的动作。
   */
  const askCost = useCallback((label: string, run: () => void) => {
    if (costConfirmedThisSession) { run(); return }
    setPendingCost({ label, run })
  }, [])

  /** 确认执行：顺手把「本会话不再问」记下来。 */
  const confirmCost = useCallback(() => {
    const pending = pendingCost
    if (pending === null) return
    if (noAskAgain) costConfirmedThisSession = true
    setPendingCost(null)
    pending.run()
  }, [pendingCost, noAskAgain])

  /** 一个操作条按钮（统一尺寸，避免操作条忽宽忽窄）。 */
  const actionBtn = (label: string, title: string, onClick: () => void, primary = false): unknown =>
    createElement('button', {
      className: `agnes-btn agnes-btn-sm ${primary ? 'agnes-btn-primary' : 'agnes-btn-secondary'}`,
      title,
      onClick,
    }, label)

  /**
   * 按节点类型给出「下一步」。
   *
   * 没有产物的节点（还没生成过）不给跨节点动作 —— 没有 URL 就没有下一步，
   * 摆一排点不动的按钮只会让人以为功能坏了。
   * @param node - 选中的节点。
   * @returns 按钮列表。
   */
  const actionButtons = (node: CanvasNode): unknown[] => {
    const text = node.text || ''
    if (node.kind === 'text') {
      if (!text.trim()) return []
      return [
        actionBtn(t('生成配图'), t('用这段文字生成一张图（会产生一次图片费用）'),
          () => askCost(t('生成配图'), () => { props.onTextToImage?.(text) }), true),
        actionBtn(t('写到提示词页'), t('把这段文字写进生图页的提示词框（不产生费用）'),
          () => { props.onWritePrompt?.(text, 'image') }),
      ]
    }
    if (!node.url) return []
    if (node.kind === 'image') {
      return [
        actionBtn(t('图生视频'), t('用这张图生成一段视频（会产生一次视频费用）'),
          () => askCost(t('图生视频'), () => { props.onImageToVideo?.(node.url as string, text) }), true),
        actionBtn(t('放大'), t('在画布里放大查看这张图（不产生费用）'),
          () => { setZoomUrl(node.url as string) }),
        actionBtn(t('作为参考图新建生图'), t('切到生图页并把这张图放进参考图（不产生费用）'),
          () => { props.onImageToEdit?.(node.url as string, text) }),
        actionBtn(t('写到提示词页'), t('把节点正文写进生图页的提示词框（不产生费用）'),
          () => { props.onWritePrompt?.(text, 'image') }),
      ]
    }
    return [
      actionBtn(t('抽帧再编辑'), t('把这一段设为首帧，切到生视频页继续编辑（真·抽帧需宿主 ffmpeg 配合）'),
        () => { props.onVideoContinue?.(node.url as string, text) }, true),
      actionBtn(t('写到提示词页'), t('把节点正文写进生视频页的提示词框（不产生费用）'),
        () => { props.onWritePrompt?.(text, 'video') }),
    ]
  }

  // ── 渲染 ────────────────────────────────────────────────────────────────
  const { nodes, edges, viewport } = doc
  // 显式标注：doc 来自 useState（react-shim 里是 any），不标注的话 sel 也是 any，
  // 下面 KIND_META[sel.kind] 会连报两条「用 any 索引」的类型错
  const sel: CanvasNode | undefined = nodes.find((n: CanvasNode) => n.id === selected)

  const renderNode = (node: CanvasNode) => {
    const size = NODE_SIZE[node.kind]
    const meta = KIND_META[node.kind]
    const active = selected === node.id
    return createElement('div', {
      key: node.id,
      className: `agc-node agc-node-${node.kind}${active ? ' active' : ''}`,
      style: {
        left: node.x, top: node.y, width: size.w, minHeight: size.h,
        ...(linkFrom && linkFrom !== node.id ? { boxShadow: '0 0 0 2px var(--ag-accent-2)' } : {}),
      },
      onMouseDown: (e: any) => onNodeDown(e, node),
      onClick: () => setSelected(node.id),
    },
      // 头部：图标 + 标题 + 操作
      createElement('div', { className: 'agc-node-head' },
        createElement('span', { className: 'agc-node-icon' }, meta.icon),
        createElement('input', {
          className: 'agc-node-title',
          value: node.title,
          onChange: (e: any) => patchNode(node.id, { title: e.target.value }),
          placeholder: t(meta.name),
        }),
        createElement('button', {
          className: 'agc-node-x', title: t('删除节点'),
          onClick: (e: any) => { e.stopPropagation(); removeNode(node.id) },
        }, '✕'),
      ),

      // 主体
      createElement('div', { className: 'agc-node-body' },
        node.kind === 'text'
          ? createElement('textarea', {
              className: 'agc-node-text',
              value: node.text,
              placeholder: t(meta.hint),
              onChange: (e: any) => patchNode(node.id, { text: e.target.value }),
              onMouseDown: (e: any) => e.stopPropagation(),
            })
          : createElement('div', { className: 'agc-node-media' },
              node.url
                ? (node.kind === 'image'
                    ? createElement('img', { src: node.url, alt: node.title, className: 'agc-media' })
                    : createElement('video', { src: node.url, controls: true, className: 'agc-media' }))
                : createElement('div', { className: 'agc-node-empty' },
                    node.status === 'running'
                      ? createElement('span', null, t('生成中…'))
                      : createElement('span', null, t(meta.hint))),
              node.kind !== 'text'
                ? createElement('textarea', {
                    className: 'agc-node-prompt',
                    value: node.text,
                    placeholder: t('提示词…'),
                    onChange: (e: any) => patchNode(node.id, { text: e.target.value }),
                    onMouseDown: (e: any) => e.stopPropagation(),
                  })
                : null,
            ),
        node.status === 'error' && node.error
          ? createElement('div', { className: 'agc-node-err' }, node.error.slice(0, 120))
          : null,
      ),

      // 底部：生成按钮
      createElement('div', { className: 'agc-node-foot' },
        createElement('button', {
          className: 'agnes-btn agnes-btn-primary agnes-btn-sm',
          disabled: busy || node.status === 'running',
          onClick: (e: any) => { e.stopPropagation(); generate(node) },
        }, node.status === 'running' ? t('生成中…') : (node.kind === 'text' ? t('AI 续写') : (node.kind === 'image' ? t('生成图') : t('生成视频')))),
      ),

      // 输入端口（左）
      createElement('div', {
        className: 'agc-port agc-port-in', title: t('输入：连线过来的图片会作为参考'),
        'data-port': 'in',
        onMouseUp: (e: any) => finishLink(e, node),
      }),
      // 输出端口（右）
      createElement('div', {
        className: 'agc-port agc-port-out', title: t('输出：拖到别的节点输入口连线'),
        'data-port': 'out',
        onMouseDown: (e: any) => startLink(e, node),
      }),
    )
  }

  // 连线（SVG，跟随视口变换）
  const renderEdges = () => {
    const w = NODE_SIZE
    const paths = edges.map(edge => {
      const a = nodes.find(n => n.id === edge.from)
      const b = nodes.find(n => n.id === edge.to)
      if (!a || !b) return null
      const x1 = a.x + w[a.kind].w
      const y1 = a.y + 42
      const x2 = b.x
      const y2 = b.y + 42
      const dx = Math.max(40, Math.abs(x2 - x1) * 0.5)
      const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
      return createElement('path', {
        key: edge.id, d, className: 'agc-edge',
        onClick: () => removeEdge(edge.id),
      })
    })
    return createElement('svg', { className: 'agc-edges' }, ...paths.filter(Boolean))
  }

  return createElement('div', { className: 'agnes-canvas' },
    // 工具栏
    createElement('div', { className: 'agc-toolbar' },
      createElement('div', { className: 'agc-tools-left' },
        createElement('button', { className: 'agnes-btn agnes-btn-secondary agnes-btn-sm', onClick: () => addNode('text') }, t('＋ 文本')),
        createElement('button', { className: 'agnes-btn agnes-btn-secondary agnes-btn-sm', onClick: () => addNode('image') }, t('＋ 图片')),
        createElement('button', { className: 'agnes-btn agnes-btn-secondary agnes-btn-sm', onClick: () => addNode('video') }, t('＋ 视频')),
        createElement('span', { className: 'agc-sep' }),
        createElement('button', { className: 'agnes-btn agnes-btn-ghost agnes-btn-sm', onClick: () => zoomBy(1 / 1.15) }, '－'),
        createElement('span', { className: 'agc-zoom' }, `${Math.round(viewport.scale * 100)}%`),
        createElement('button', { className: 'agnes-btn agnes-btn-ghost agnes-btn-sm', onClick: () => zoomBy(1.15) }, '＋'),
        createElement('button', { className: 'agnes-btn agnes-btn-ghost agnes-btn-sm', onClick: resetView }, t('重置视图')),
        createElement('span', { className: 'agc-sep' }),
        // 撤销/重做常驻在工具栏：快捷键藏在提示里没人发现得了
        createElement('button', {
          className: 'agnes-btn agnes-btn-secondary agnes-btn-sm',
          title: t('撤销上一步（Ctrl/Cmd+Z）'),
          onClick: undo,
        }, t('↶ 撤销')),
        createElement('button', {
          className: 'agnes-btn agnes-btn-secondary agnes-btn-sm',
          title: t('重做（Ctrl/Cmd+Shift+Z 或 Ctrl+Y）'),
          onClick: redo,
        }, t('↷ 重做')),
        createElement('span', { className: 'agc-sep' }),
        // 导出 / 导入整份画布（带类型与版本信封的 .json）
        createElement('button', {
          className: 'agnes-btn agnes-btn-secondary agnes-btn-sm',
          title: t('导出当前画布为 .json 文件（带类型与版本，可换机 / 备份）'),
          'data-agc-action': 'export',
          onClick: handleExport,
        }, t('导出')),
        createElement('button', {
          className: 'agnes-btn agnes-btn-secondary agnes-btn-sm',
          title: t('从 .json 文件导入画布（导入前的画布可用 Ctrl+Z 找回）'),
          'data-agc-action': 'import',
          onClick: triggerImport,
        }, t('导入')),
        createElement('span', { className: 'agc-sep' }),
        createElement('button', { className: 'agnes-btn agnes-btn-ghost agnes-btn-sm', onClick: resetDoc }, t('清空画布')),
      ),
      createElement('div', { className: 'agc-tips' },
        // flashMsg（连线被拦 / 已撤销）优先于常驻说明：它是「刚刚发生了什么」
        flashMsg
          ? flashMsg
          : linkFrom
            ? t('连线中：点目标节点的左侧圆点完成连接')
            : t('拖空白平移 · 滚轮缩放 · 右圆点拖到左圆点连线 · Ctrl+Z 撤销 · 点连线删除')),
    ),

    error ? createElement('div', { className: 'agnes-error', style: { margin: '0 14px' } }, error) : null,

    // 画布
    createElement('div', {
      className: `agc-viewport${spaceDown ? ' grabbing' : ''}`,
      ref: wrapRef,
      onMouseDown: onBackgroundDown,
      onWheel,
      onClick: (e: any) => { if (e.target === e.currentTarget) setSelected('') },
    },
      createElement('div', {
        className: 'agc-world',
        style: {
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
          transformOrigin: '0 0',
        },
      },
        renderEdges(),
        ...nodes.map(renderNode),
      ),
    ),

    // 状态栏
    createElement('div', { className: 'agc-status' },
      t('{0} 个节点 · {1} 条连线', [nodes.length, edges.length]),
      sel ? t(' · 选中：{0} {1}', [KIND_META[sel.kind].icon, sel.title || t(KIND_META[sel.kind].name)]) : '',
      t(' · 已自动保存'),
    ),

    // ── 选中节点的操作条（T4）：底部浮出，按类型给「下一步」 ──
    sel ? createElement('div', { className: 'agc-actions' },
      createElement('span', { className: 'agc-actions-title' },
        `${KIND_META[sel.kind].icon} ${sel.title || t(KIND_META[sel.kind].name)}`),
      ...actionButtons(sel),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        onClick: () => { setSelected('') },
      }, t('完成')),
    ) : null,

    // ── 费用轻确认（首次触发才弹，可勾「本会话不再问」）──
    pendingCost ? createElement('div', {
      className: 'agc-confirm-mask',
      onClick: () => { setPendingCost(null) },
    },
      createElement('div', { className: 'agc-confirm', onClick: (e: any) => { e.stopPropagation() } },
        createElement('div', { className: 'agc-confirm-title' }, t('这一步会产生一次生成费用')),
        createElement('div', { className: 'agc-confirm-msg' },
          t('「{0}」会立刻提交一个生成任务并开始计费；提交后可以在 dock 的 ⚡ 队列里取消。', [pendingCost.label])),
        createElement('label', { className: 'agc-confirm-check' },
          createElement('input', {
            type: 'checkbox',
            checked: noAskAgain,
            onChange: (e: any) => { setNoAskAgain(e.target.checked) },
          }),
          ' ' + t('本会话不再问'),
        ),
        createElement('div', { className: 'agc-confirm-actions' },
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => { setPendingCost(null) },
          }, t('取消')),
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
            onClick: confirmCost,
          }, t('继续执行')),
        ),
      ),
    ) : null,

    // ── 放大查看（纯本地，不产生费用）──
    zoomUrl ? createElement('div', {
      className: 'agc-zoom-mask',
      onClick: () => { setZoomUrl('') },
    },
      createElement('img', { src: zoomUrl, alt: t('放大查看') }),
      createElement('div', { className: 'agc-zoom-hint' }, t('点击任意处关闭')),
    ) : null,

    // ── 隐藏的导入文件选择框（由工具栏「导入」按钮触发）──
    createElement('input', {
      type: 'file',
      accept: '.json,application/json',
      ref: importInputRef,
      style: { display: 'none' },
      'data-agc-import-input': '',
      onChange: handleImportFile,
    }),
  )
}
