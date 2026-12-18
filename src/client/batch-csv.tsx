/**
 * 1.4.0 D4 · 批量变量 `{{变量}}` + CSV 一行一任务（客户端）。
 *
 * 【为什么单独成文件】CSV 解析与变量替换是纯函数，宿主/冒烟脚本要能独立验证；
 * 组件只负责把当前表单参数与 CSV 行拼成队列任务（图片走 image 任务，视频走
 * video 任务），不自己发请求 —— 真正的生成仍由 panel.tsx 注入的队列执行器完成。
 *
 * 【保留列】`_model/_size/_ratio/_seed/_seconds/_mode/_file`：
 *  - 前六个直接覆盖对应参数（留空则沿用右侧面板当前值）；
 *  - `_file` 只作为任务标签里的可读备注（队列参数没有文件名字段）；
 *  - 其余列按列名填充提示词里的 `{{列名}}`。
 *
 * 【不改队列契约】`ImageJobParams` / `VideoJobParams` 没有 batchId 字段，本文件
 * 不扩展 queue.ts，只按 CSV 行顺序入队；行号与 `_file` 写进 label，便于在队列里
 * 看出是哪一行。
 */
import { createElement, useState } from './react-shim.ts'
import { t } from './i18n.ts'
import { queue, type ImageJobParams, type JobParams, type VideoJobParams } from './queue.ts'
import { validateVideoParams } from '../model-capabilities.ts'

/** CSV 一次最多接受的行数（不含表头）。 */
export const MAX_CSV_ROWS = 200

/** 保留参数列（不参与 `{{变量}}` 填充）。 */
export const CSV_RESERVED_COLUMNS: readonly string[] = [
  '_model', '_size', '_ratio', '_seed', '_seconds', '_mode', '_file',
]

/** CSV 解析结果。 */
export interface ParsedCsv {
  /** 表头（已去 BOM / 去首尾空白 / 重名列加后缀）。 */
  headers: string[]
  /** 每行是「列名 → 单元格文本」的对象。 */
  rows: Array<Record<string, string>>
  /** 解析/结构上的问题（不阻断，调用方决定怎么展示）。 */
  errors: string[]
}

/**
 * 解析 CSV 文本（RFC 4180 风格：双引号包裹、`""` 转义、字段内换行、CRLF）。
 *
 * 只做语法解析：不判断保留列、不校验参数范围。文件开头的 UTF-8 BOM 会自动去掉；
 * 全空行跳过；表头为空的列忽略（该列有值时报一条结构错误）。
 * @param raw - CSV 原文。
 * @returns 表头、数据行与结构错误列表。
 */
export function parseCsv(raw: string): ParsedCsv {
  const errors: string[] = []
  let text = typeof raw === 'string' ? raw : ''
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)

  const records: string[][] = []
  let row: string[] = []
  let field = ''
  let fieldStarted = false
  let inQuotes = false
  let i = 0

  const pushField = (): void => {
    row.push(field)
    field = ''
    fieldStarted = false
  }
  const pushRow = (): void => {
    pushField()
    records.push(row)
    row = []
  }

  while (i < text.length) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }
    if (ch === '"' && !fieldStarted) {
      // 只有字段开头才是包裹引号；字段中间的引号（如 5" 屏）按字面量处理
      inQuotes = true
      fieldStarted = true
      i += 1
      continue
    }
    if (ch === ',') {
      pushField()
      i += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      const skip = ch === '\r' && text[i + 1] === '\n' ? 2 : 1
      pushRow()
      i += skip
      continue
    }
    // 闭合引号后的残余字符（不合规范的输入）按字面量拼接，不丢数据
    field += ch
    fieldStarted = true
    i += 1
  }
  if (inQuotes) errors.push(t('CSV 引号未闭合，已按到文件末尾解析'))
  if (fieldStarted || row.length > 0 || field !== '') pushRow()

  const isBlankRow = (cells: string[]): boolean => cells.every(c => c.trim() === '')
  const nonEmpty = records.filter(r => !isBlankRow(r))
  if (nonEmpty.length === 0) return { headers: [], rows: [], errors }

  const headerCells = nonEmpty[0]!
  const headers: string[] = []
  const headerIndexes: number[] = []
  const usedHeaders = new Map<string, number>()
  for (let c = 0; c < headerCells.length; c += 1) {
    const name = headerCells[c]!.trim()
    if (name === '') continue
    const seen = usedHeaders.get(name)
    let unique = name
    if (seen !== undefined) {
      let n = seen + 1
      while (headers.includes(`${name}_${n}`)) n += 1
      usedHeaders.set(name, n)
      unique = `${name}_${n}`
      errors.push(t('表头「{0}」重复，第 {1} 列已改名为「{2}」', [name, c + 1, unique]))
    } else {
      usedHeaders.set(name, 1)
    }
    headers.push(unique)
    headerIndexes.push(c)
  }
  if (headers.length === 0) {
    errors.push(t('CSV 首行没有可用的表头'))
    return { headers: [], rows: [], errors }
  }

  const rows: Array<Record<string, string>> = []
  for (let r = 1; r < nonEmpty.length; r += 1) {
    const cells = nonEmpty[r]!
    const obj: Record<string, string> = {}
    for (let c = 0; c < headers.length; c += 1) {
      const idx = headerIndexes[c]!
      obj[headers[c]!] = cells[idx] ?? ''
    }
    // 超出表头列数的非空单元格：忽略但报结构错误，避免用户以为数据进去了
    let extra = 0
    for (let c = headerCells.length; c < cells.length; c += 1) {
      if (cells[c]!.trim() !== '') extra += 1
    }
    if (extra > 0) errors.push(t('第 {0} 行多出 {1} 个无法对应的单元格，已忽略', [r, extra]))
    // 空表头列里有值时提示
    for (let c = 0; c < headerCells.length; c += 1) {
      if (headerCells[c]!.trim() === '' && (cells[c] ?? '').trim() !== '') {
        errors.push(t('第 {0} 行在第 {1} 列有值但该列没有表头，已忽略', [r, c + 1]))
      }
    }
    rows.push(obj)
  }
  return { headers, rows, errors }
}

const VARIABLE_RE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g

/**
 * 从提示词模板里提取 `{{变量}}` 名称（去重、保序）。
 * @param template - 提示词模板。
 * @returns 变量名列表（不含花括号）。
 */
export function extractVariables(template: string): string[] {
  const text = typeof template === 'string' ? template : ''
  const out: string[] = []
  const seen = new Set<string>()
  const re = new RegExp(VARIABLE_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const name = String(m[1] ?? '').trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/**
 * 用变量值替换模板里的 `{{变量}}`。
 *
 * 找不到值的占位符**原样保留**（不静默变空），方便校验把「未填变量」拦下来。
 * @param template - 提示词模板。
 * @param values - 变量名 → 值。
 * @returns 替换后的文本。
 */
export function expandVariables(template: string, values: Record<string, unknown>): string {
  const text = typeof template === 'string' ? template : ''
  const map = values !== null && typeof values === 'object' ? values : {}
  return text.replace(/\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g, (whole: string, rawName: string) => {
    const name = String(rawName).trim()
    if (!Object.prototype.hasOwnProperty.call(map, name)) return whole
    const value = (map as Record<string, unknown>)[name]
    return value === undefined || value === null ? '' : String(value)
  })
}

/** 解析种子文本：空 → null；非法 → 'bad'；合法 → 整数。 */
function parseSeedCell(raw: string | undefined): number | null | 'bad' {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return null
  if (!/^-?\d+$/.test(text)) return 'bad'
  const n = Number(text)
  if (!Number.isSafeInteger(n)) return 'bad'
  return n
}

/** 当前种子模式下的基准值（random → null 表示不传）。 */
export interface CsvSeedDefaults {
  /** 种子模式（random / fixed / increment），与视频生成模式 mode 区分。 */
  seedMode: 'random' | 'fixed' | 'increment'
  seed: number | null
  lastSeed: number | null
}

/** 生图行默认参数（来自右侧面板当前值）。 */
export interface CsvImageDefaults extends CsvSeedDefaults {
  model: string
  size: string
  ratio: string
  batch: number
  images: string[]
  projectRef?: { projectId: string; index: number }
}

/** 生视频行默认参数。 */
export interface CsvVideoDefaults extends CsvSeedDefaults {
  model: string
  size: string
  ratio: string
  seconds: string
  mode: 'text' | 'keyframe' | 'reference'
  firstFrame?: string
  lastFrame?: string
  images: string[]
  projectRef?: { projectId: string; index: number }
}

/** 构建 CSV 批量任务所需的上下文。 */
export interface CsvBuildContext {
  kind: 'image' | 'video'
  /** 当前提示词模板（含 `{{变量}}`）。 */
  template: string
  /** 变量面板里填的值（CSV 同名列优先覆盖）。 */
  variables: Record<string, string>
  image?: CsvImageDefaults
  video?: CsvVideoDefaults
}

/** 一行构建出的任务（或跳过原因）。 */
export interface CsvBuiltRow {
  /** 数据行号（表头不算，从 1 开始）。 */
  rowNumber: number
  ok: boolean
  errors: string[]
  label: string
  prompt: string
  /** `_file` 列（仅用于标签/展示）。 */
  file: string
  /** 原始单元格（预览表格用）。 */
  raw: Record<string, string>
  /** 校验通过时的队列参数（失败时 null）。 */
  params: JobParams | null
  /** 本行会产生的生成次数（图片 = batch，视频 = 1）。 */
  generations: number
}

/** 一次 CSV 批量构建的完整结果。 */
export interface CsvBuildResult {
  headers: string[]
  rows: CsvBuiltRow[]
  valid: CsvBuiltRow[]
  invalid: CsvBuiltRow[]
  parseErrors: string[]
  totalRows: number
  /** 超过 200 行上限：此时禁止入队。 */
  overLimit: boolean
  /** 有效行预计产生的生成次数合计。 */
  generations: number
}

/** 生成任务标签：标明 CSV 行号与 `_file`，方便在队列抽屉里辨认。 */
function csvLabel(rowNumber: number, file: string, prompt: string, kind: 'image' | 'video', batch: number): string {
  const head = prompt.replace(/\s+/g, ' ').trim()
  const short = head.length > 36 ? `${head.slice(0, 36)}…` : head
  const parts = [t('CSV 第 {0} 行', [rowNumber])]
  if (file !== '') parts.push(file)
  let label = `${parts.join(' · ')}：${short}`
  if (kind === 'image' && batch > 1) label += t('（{0} 张）', [batch])
  return label
}

/**
 * 把 CSV 文本按当前面板参数展开成队列任务。
 *
 * 校验口径（任一不满足 → 该行跳过并列原因）：
 *  - 提示词展开后为空、或仍有未填的 `{{变量}}`；
 *  - `_seed` 不是整数、`_seconds` 不是正数、`_mode` 不是合法模式；
 *  - 视频行不满足模型能力表 / 缺首帧 / 缺参考图。
 *
 * 超过 200 行时只构建前 200 行用于展示，`overLimit: true` 阻止入队。
 * @param csvText - CSV 原文。
 * @param ctx - 当前面板参数。
 * @returns 每行任务/错误与合计。
 */
export function buildCsvJobs(csvText: string, ctx: CsvBuildContext): CsvBuildResult {
  const parsed = parseCsv(csvText)
  const overLimit = parsed.rows.length > MAX_CSV_ROWS
  const rowsToCheck = overLimit ? parsed.rows.slice(0, MAX_CSV_ROWS) : parsed.rows
  const reserved = new Set<string>(CSV_RESERVED_COLUMNS)
  const rows: CsvBuiltRow[] = []
  let generations = 0

  for (let i = 0; i < rowsToCheck.length; i += 1) {
    const raw = rowsToCheck[i]!
    const rowNumber = i + 1
    const errors: string[] = []
    const file = (raw._file ?? '').trim()

    // 变量值：面板草稿 + CSV 非保留列（同名列以 CSV 为准）
    const values: Record<string, string> = { ...(ctx.variables ?? {}) }
    for (const [key, val] of Object.entries(raw)) {
      if (reserved.has(key)) continue
      const cell = val ?? ''
      // 空单元格回退到变量面板草稿（同名列有值时才覆盖），避免 CSV 留空把已填变量抹掉
      if (cell !== '' || !Object.prototype.hasOwnProperty.call(values, key)) values[key] = cell
    }
    const prompt = expandVariables(ctx.template, values)
    if (prompt.trim() === '') errors.push(t('提示词为空（模板为空或变量替换后为空）'))
    const missing = extractVariables(prompt)
    if (missing.length > 0) errors.push(t('未填变量：{0}', [missing.map(n => `{{${n}}}`).join('、')]))

    const seedCell = parseSeedCell(raw._seed)
    if (seedCell === 'bad') errors.push(t('_seed 必须是整数（收到「{0}」）', [String(raw._seed ?? '').trim()]))

    let params: JobParams | null = null
    let generationsForRow = 0

    if (ctx.kind === 'image') {
      const img = ctx.image
      if (img === undefined) {
        errors.push(t('缺少生图参数上下文'))
      } else {
        const model = (raw._model ?? '').trim() || img.model
        const size = (raw._size ?? '').trim() || img.size
        const ratio = (raw._ratio ?? '').trim() || img.ratio
        if (model === '') errors.push(t('缺少图片模型'))
        const batch = Math.max(1, Math.trunc(Number(img.batch) || 1))
        const seeds: Array<number | undefined> = []
        for (let k = 0; k < batch; k += 1) {
          if (seedCell !== null && seedCell !== 'bad') {
            seeds.push(img.seedMode === 'increment' ? seedCell + k : seedCell)
            continue
          }
          if (img.seedMode === 'random') { seeds.push(undefined); continue }
          const base = img.seed ?? img.lastSeed
          if (base === null || base === undefined) { seeds.push(undefined); continue }
          seeds.push(img.seedMode === 'increment' ? base + k : base)
        }
        generationsForRow = batch
        if (errors.length === 0) {
          const imageParams: ImageJobParams = {
            kind: 'image',
            prompt: prompt.trim(),
            model,
            size,
            ratio,
            seeds,
            batch,
            images: img.images.length > 0 ? [...img.images] : undefined,
            scene: img.projectRef,
          }
          params = imageParams
        }
      }
    } else {
      const vid = ctx.video
      if (vid === undefined) {
        errors.push(t('缺少生视频参数上下文'))
      } else {
        const model = (raw._model ?? '').trim() || vid.model
        const size = (raw._size ?? '').trim() || vid.size
        const ratio = (raw._ratio ?? '').trim() || vid.ratio
        const seconds = (raw._seconds ?? '').trim() || vid.seconds
        const modeRaw = (raw._mode ?? '').trim() || vid.mode
        if (model === '') errors.push(t('缺少视频模型'))
        if (modeRaw !== 'text' && modeRaw !== 'keyframe' && modeRaw !== 'reference') {
          errors.push(t('_mode 只能是 text / keyframe / reference（收到「{0}」）', [modeRaw]))
        }
        const mode: 'text' | 'keyframe' | 'reference' = modeRaw === 'keyframe' || modeRaw === 'reference' ? modeRaw : 'text'
        const secondsNum = Number(seconds)
        if (!Number.isFinite(secondsNum) || secondsNum <= 0) {
          errors.push(t('_seconds 必须是正数（收到「{0}」）', [seconds]))
        }
        const firstFrame = mode === 'keyframe' ? vid.firstFrame : undefined
        const lastFrame = mode === 'keyframe' ? vid.lastFrame : undefined
        const images = mode === 'reference' ? [...vid.images] : []
        if (mode === 'keyframe' && !firstFrame && !lastFrame) {
          errors.push(t('首尾帧模式需要先在右侧上传首帧或尾帧'))
        }
        if (mode === 'reference' && images.length === 0) {
          errors.push(t('参考图模式需要先在右侧添加至少一张参考图'))
        }
        let seed: number | undefined
        if (seedCell !== null && seedCell !== 'bad') seed = seedCell
        else if (vid.seedMode !== 'random') {
          const base = vid.seed ?? vid.lastSeed
          if (base !== null && base !== undefined) seed = base
        }
        if (model !== '' && (modeRaw === 'text' || modeRaw === 'keyframe' || modeRaw === 'reference')) {
          const capability = validateVideoParams(model, {
            seconds,
            size,
            ratio,
            mode,
            images: mode === 'reference' ? images : undefined,
            firstFrame,
            lastFrame,
          })
          for (const err of capability.errors) if (!errors.includes(err)) errors.push(err)
        }
        generationsForRow = 1
        if (errors.length === 0) {
          const videoParams: VideoJobParams = {
            kind: 'video',
            prompt: prompt.trim(),
            model,
            mode,
            seconds,
            size,
            ratio,
            firstFrame: mode === 'keyframe' ? firstFrame : undefined,
            lastFrame: mode === 'keyframe' ? lastFrame : undefined,
            images: mode === 'reference' && images.length > 0 ? images : undefined,
            seed,
            scene: vid.projectRef,
          }
          params = videoParams
        }
      }
    }

    const ok = errors.length === 0 && params !== null
    if (!ok) generationsForRow = 0
    const label = csvLabel(rowNumber, file, prompt, ctx.kind, ctx.kind === 'image' ? Math.max(1, Math.trunc(Number(ctx.image?.batch) || 1)) : 1)
    rows.push({
      rowNumber,
      ok,
      errors,
      label,
      prompt,
      file,
      raw,
      params: ok ? params : null,
      generations: generationsForRow,
    })
    generations += generationsForRow
  }

  const valid = rows.filter(r => r.ok)
  const invalid = rows.filter(r => !r.ok)
  return {
    headers: parsed.headers,
    rows,
    valid,
    invalid,
    parseErrors: parsed.errors,
    totalRows: parsed.rows.length,
    overLimit,
    generations,
  }
}

/**
 * 按构建结果入队（逐行调用 queue.enqueue）。
 * @param result - buildCsvJobs 的结果。
 * @returns 实际入队的任务条数。
 */
export function enqueueCsvJobs(result: CsvBuildResult): number {
  if (result.overLimit) return 0
  let count = 0
  for (const row of result.valid) {
    if (row.params === null) continue
    const kind = row.params.kind === 'video' ? 'video' : 'image'
    queue.enqueue(kind, row.label, row.params)
    count += 1
  }
  return count
}

/** CSV 批量弹窗的 props。 */
export interface CsvBatchDialogProps {
  /** 文件名（仅展示）。 */
  fileName: string
  /** CSV 原文。 */
  csvText: string
  /** 当前面板参数上下文。 */
  ctx: CsvBuildContext
  /** 关闭弹窗。 */
  onClose: () => void
  /** 入队完成回调（拿到给用户看的一句话）。 */
  onEnqueued?: (message: string) => void
}

const BACKDROP_STYLE: Record<string, unknown> = {
  position: 'fixed',
  inset: 0,
  zIndex: 4200,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '16px',
  background: 'rgba(6, 9, 16, 0.82)',
}
const BOX_STYLE: Record<string, unknown> = {
  width: 'min(600px, 94vw)',
  maxHeight: '82vh',
  overflow: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  padding: '16px',
  borderRadius: '14px',
  border: '1px solid var(--ag-line, rgba(255,255,255,0.14))',
  background: 'var(--ag-surface-1, #0f1420)',
  color: 'var(--ag-text-1, #eef2fb)',
  boxShadow: '0 18px 48px rgba(0,0,0,0.55)',
  fontSize: '12px',
}
const SMALL_STYLE: Record<string, unknown> = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: 1.5 }
const ERROR_STYLE: Record<string, unknown> = { ...SMALL_STYLE, color: '#ff8b8b' }

/**
 * CSV 批量确认弹窗：预览行数 × 张数、列出坏行、确认后逐行入队。
 */
export function CsvBatchDialog(props: CsvBatchDialogProps): unknown {
  const { fileName, csvText, ctx, onClose, onEnqueued } = props
  const [done, setDone] = useState(false)
  const result = buildCsvJobs(csvText, ctx)
  const batch = Math.max(1, Math.trunc(Number(ctx.image?.batch) || 1))
  const canEnqueue = !done && !result.overLimit && result.valid.length > 0
  const confirm = (): void => {
    if (!canEnqueue) return
    const count = enqueueCsvJobs(result)
    setDone(true)
    const message = count > 0
      ? t('CSV 已入队 {0} 行，预计 {1} 次生成', [count, result.generations])
      : t('没有可入队的行')
    onEnqueued?.(message)
    onClose()
  }
  const previewRows = result.rows.slice(0, 3)
  const shownInvalid = result.invalid.slice(0, 12)

  return createElement('div', { style: BACKDROP_STYLE, onClick: onClose },
    createElement('div', {
      style: BOX_STYLE,
      onClick: (e: Event) => { e.stopPropagation() },
    },
      createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        createElement('span', { style: { fontSize: '14px', fontWeight: 600 } }, t('CSV 批量')),
        createElement('span', { style: SMALL_STYLE }, fileName),
        createElement('span', { style: { flex: '1 1 auto' } }),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          onClick: onClose,
          title: t('关闭'),
        }, '×'),
      ),
      createElement('div', { style: SMALL_STYLE },
        t('共 {0} 行数据（有效 {1} 行）。保留列 _model/_size/_ratio/_seed/_seconds/_mode/_file；其它列按列名填充提示词里的 {{变量}}。', [result.totalRows, result.valid.length]),
      ),
      result.overLimit
        ? createElement('div', { style: { ...ERROR_STYLE, color: '#ff8b8b' } },
            t('CSV 共 {0} 行，超过 {1} 行上限，请拆分后再导入。', [result.totalRows, MAX_CSV_ROWS]))
        : createElement('div', { style: { fontSize: '12px', color: '#ffd166' } },
            ctx.kind === 'image'
              ? t('预计会产生 {0} 次生成：{1} 行有效 × 每行 {2} 张。仅创建队列任务，排队执行时才会真正调用厂商生成（会消耗额度）。', [result.generations, result.valid.length, batch])
              : t('预计会产生 {0} 次生成：{1} 行有效，每行 1 个视频任务。仅创建队列任务，排队执行时才会真正调用厂商生成（会消耗额度）。', [result.generations, result.valid.length]),
          ),
      result.parseErrors.length > 0
        ? createElement('div', { style: ERROR_STYLE },
            ...result.parseErrors.map((err, i) => createElement('div', { key: `pe${i}` }, '· ' + err)))
        : null,
      result.headers.length > 0
        ? createElement('div', { style: { overflowX: 'auto', border: '1px solid var(--ag-line, rgba(255,255,255,0.1))', borderRadius: '8px' } },
            createElement('table', { style: { borderCollapse: 'collapse', fontSize: '11px', width: '100%' } },
              createElement('thead', null,
                createElement('tr', null,
                  ...result.headers.map(h => createElement('th', {
                    key: h,
                    style: { textAlign: 'left', padding: '4px 8px', whiteSpace: 'nowrap', color: 'var(--ag-text-2, #c3cbe0)', borderBottom: '1px solid var(--ag-line, rgba(255,255,255,0.1))' },
                  }, h)))),
              createElement('tbody', null,
                ...previewRows.map(row => createElement('tr', { key: `r${row.rowNumber}` },
                  ...result.headers.map(h => createElement('td', {
                    key: h,
                    style: { padding: '3px 8px', whiteSpace: 'nowrap', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--ag-text-3, #6e80a3)' },
                    title: row.raw[h] ?? '',
                  }, (row.raw[h] ?? '') === '' ? '—' : row.raw[h])))))),
          )
        : null,
      shownInvalid.length > 0
        ? createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
            createElement('div', { style: { fontSize: '11px', color: '#ff8b8b' } },
              t('将跳过 {0} 行：', [result.invalid.length])),
            ...shownInvalid.map(row => createElement('div', { key: `bad${row.rowNumber}`, style: ERROR_STYLE },
              t('第 {0} 行：{1}', [row.rowNumber, row.errors.join('；')]))),
            result.invalid.length > shownInvalid.length
              ? createElement('div', { style: SMALL_STYLE }, t('……还有 {0} 行有问题', [result.invalid.length - shownInvalid.length]))
              : null,
          )
        : null,
      createElement('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '4px' } },
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          onClick: onClose,
        }, t('取消')),
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
          disabled: !canEnqueue,
          title: !canEnqueue ? (result.valid.length === 0 ? t('没有可入队的行') : t('当前不可入队')) : t('确认后逐行加入生成队列'),
          onClick: confirm,
        }, t('确认入队（{0} 次生成）', [result.generations])),
      ),
    ),
  )
}
