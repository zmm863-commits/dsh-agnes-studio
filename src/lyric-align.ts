/**
 * 歌词时间轴对齐 —— 把一段歌词排成带时间戳的字幕。
 *
 * 没有强制对齐模型，所以用两层信息拼出来：
 *   1. **按字数分配**：每行分到的时间与它的字数成正比（比均分贴近真实语速）；
 *   2. **静音吸附**：用 ffmpeg 的 silencedetect 找出句间停顿，把行边界吸到最近的
 *      停顿中点（阈值内）；找不到停顿就保持比例结果。
 *
 * 这是"够用的对齐"，不是"逐字对齐"。它输出的 SRT 能直接烧进视频，
 * 而且**在结果里明确标注哪些行是吸附的、哪些是纯比例**，不假装精确。
 */
import { readFileSync, existsSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { ffmpeg } from './ffmpeg.js'

/** 一行歌词的时间窗。 */
export interface LyricCue {
  index: number
  text: string
  start: number
  end: number
  /** 边界是否吸附到静音点。 */
  snapped: boolean
  /** 是否经过人工/数据微调（applyCueAdjustments）。 */
  adjusted?: boolean
}

/** 逐行起止微调的数据结构（1-based 行号 / cue.index）。 */
export interface LyricCueAdjustment {
  /** cue.index（1 起）；与 line 等价。 */
  index?: number
  /** 行号（1 起）。 */
  line?: number
  /** 新的起始时间（秒）。 */
  startSec?: number
  /** 新的结束时间（秒）。 */
  endSec?: number
  start?: number
  end?: number
}

/** ASR 尝试记录（成功或失败原因都要留痕，不假装精确）。 */
export interface LyricAsrReport {
  attempted: boolean
  ok: boolean
  model: string
  matchedLines?: number
  error?: string
}

/** 对齐结果。 */
export interface LyricAlignment {
  durationSec: number
  cues: LyricCue[]
  /** 检测到的静音区间（秒）。 */
  silences: Array<{ start: number; end: number }>
  /** 时间轴来源：MiniMax ASR / 字数比例+静音吸附 / 纯比例。 */
  source: 'asr' | 'proportional+silencedetect' | 'proportional'
  /** ASR 尝试情况（没尝试或失败时写明原因）。 */
  asr?: LyricAsrReport
  /** 没有歌词行时的说明。 */
  warning?: string
  /** 提供给用户手工微调的逐行起止（与 cues 同序）。 */
  adjustments?: Array<{ index: number; text: string; startSec: number; endSec: number }>
}

/** 读媒体时长。 */
export async function probeAudioDuration(path: string): Promise<number> {
  const res = await ffmpeg(['-i', path], 30_000)
  const m = /Duration:\s*(\d+):(\d+):(\d+\.?\d*)/.exec(res.stderr)
  return m === null ? 0 : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

/**
 * 用 silencedetect 找停顿。
 *
 * @param audioPath - 音频/视频路径。
 * @param noiseDb - 静音阈值（默认 -35dB，人声素材常用）。
 * @param minSilenceSec - 认定为停顿的最短时长。
 * @returns 静音区间列表（按时间升序）。
 */
export async function detectSilences(
  audioPath: string,
  noiseDb = -35,
  minSilenceSec = 0.35,
): Promise<Array<{ start: number; end: number }>> {
  const res = await ffmpeg([
    '-i', audioPath,
    '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
    '-f', 'null', '-',
  ], 600_000)
  const silences: Array<{ start: number; end: number }> = []
  const startRe = /silence_start:\s*(-?[0-9.]+)/g
  const endRe = /silence_end:\s*([0-9.]+)/g
  const starts: number[] = []
  const ends: number[] = []
  let m: RegExpExecArray | null
  while ((m = startRe.exec(res.stderr)) !== null) starts.push(Number(m[1]))
  while ((m = endRe.exec(res.stderr)) !== null) ends.push(Number(m[1]))
  for (let i = 0; i < starts.length; i++) {
    const start = Math.max(0, starts[i])
    const end = ends[i] ?? Number.NaN
    if (Number.isFinite(end) && end > start) silences.push({ start, end })
  }
  return silences
}

/** 把歌词切成行（去掉空行与纯标记行）。 */
export function splitLyricLines(lyrics: string): string[] {
  return lyrics
    .replace(/\r/g, '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !/^\[[^\]]*\]$/.test(line))
}

// ─── MiniMax ASR（可选前置）──────────────────────────────────────────────

/** ASR 宿主能力（可选）：用来解析 MINIMAX_API_KEY；没有就走环境变量。 */
export interface AsrHostLike {
  resolveCredential?(name: string, envName: string): Promise<string>
  resolveKey?(vendor: string): Promise<string>
  call?(vendor: string, endpoint: string, opts?: {
    method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number
  }): Promise<any>
}

interface AsrTimedItem {
  text: string
  start: number
  end: number
}

const MINIMAX_ASR_BASES = ['https://api.minimaxi.com', 'https://api.minimax.io']

async function resolveAsrKey(host?: AsrHostLike): Promise<string | null> {
  if (host?.resolveCredential) {
    try {
      const k = await host.resolveCredential('minimax', 'MINIMAX_API_KEY')
      if (k) return k
    } catch { /* 继续 */ }
  }
  if (host?.resolveKey) {
    try {
      const k = await host.resolveKey('minimax')
      if (k) return k
    } catch { /* ignore */ }
  }
  const env = process.env.MINIMAX_API_KEY
  return env && env.length > 0 ? env : null
}

function findTime(obj: Record<string, unknown>, keys: string[]): { value: number; ms: boolean } | null {
  for (const key of keys) {
    if (obj[key] === undefined || obj[key] === null) continue
    const v = Number(obj[key])
    if (!Number.isFinite(v)) continue
    return { value: v, ms: /_ms$|Ms$|_msec/i.test(key) }
  }
  return null
}

/**
 * 从各种可能的 ASR 响应里抠出带时间戳的单元（句级优先，其次词级）。
 * 不同接口/版本字段名不一致，所以按「数组里元素有 text 与 start/end」来识别。
 */
export function extractAsrTimedItems(json: unknown, durationSec = 0): {
  kind: 'segment' | 'word'
  items: AsrTimedItem[]
} | null {
  const candidates: Array<{ kind: 'segment' | 'word'; items: AsrTimedItem[] }> = []
  const seen = new Set<unknown>()
  const visit = (node: unknown, depth: number, keyHint = ''): void => {
    if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      const parsed: Array<AsrTimedItem & { ms?: boolean }> = []
      let msAny = false
      for (const item of node) {
        if (!item || typeof item !== 'object') { parsed.length = 0; break }
        const rec = item as Record<string, unknown>
        const textRaw = rec.text ?? rec.word ?? rec.sentence ?? rec.content ?? rec.transcript
        const text = typeof textRaw === 'string' ? textRaw.trim() : ''
        if (!text) { parsed.length = 0; break }
        const st = findTime(rec, ['start_time', 'startTime', 'start_ms', 'startMs', 'start_sec', 'startSec', 'begin_time', 'beginTime', 'begin', 'start', 'st'])
        const en = findTime(rec, ['end_time', 'endTime', 'end_ms', 'endMs', 'end_sec', 'endSec', 'end', 'et'])
        if (!st || !en) { parsed.length = 0; break }
        if (st.ms || en.ms) msAny = true
        parsed.push({ text, start: st.value, end: en.value })
      }
      if (parsed.length > 0) {
        const maxEnd = Math.max(...parsed.map(p => p.end))
        // 时间单位判定：显式 ms 字段，或数值明显超过音频时长 → 毫秒
        const asMs = msAny || (durationSec > 0 && maxEnd > durationSec * 1.5)
        const items = parsed
          .map(p => {
            const s = asMs ? p.start / 1000 : p.start
            const e = asMs ? p.end / 1000 : p.end
            return { text: p.text, start: Math.max(0, s), end: Math.max(0, e) }
          })
          .filter(p => p.end > p.start)
        if (items.length > 0) {
          const hint = keyHint.toLowerCase()
          let kind: 'segment' | 'word'
          if (/word|token|char/.test(hint)) kind = 'word'
          else if (/segment|sentence|utterance|phrase|line/.test(hint)) kind = 'segment'
          else kind = items.some(p => /\s/.test(p.text) || Array.from(p.text).length > 2) || items.length < node.length ? 'segment' : 'word'
          candidates.push({ kind, items })
        }
      }
      for (const child of node) visit(child, depth + 1, keyHint)
      return
    }
    for (const key of Object.keys(node)) {
      const val = (node as Record<string, unknown>)[key]
      if (val && typeof val === 'object') visit(val, depth + 1, key)
    }
  }
  visit(json, 0)
  if (candidates.length === 0) return null
  // 句级优先；同级取时间跨度更长/条数更多者
  const seg = candidates.find(c => c.kind === 'segment')
  return seg ?? candidates.sort((a, b) => b.items.length - a.items.length)[0]!
}

function normLyricText(s: string): string {
  return String(s).toLowerCase().replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？!?,.、；;：:'"“”‘’（）()\[\]【】…—\-~～]/g, '')
}

/**
 * 尝试用 MiniMax ASR（asr-1.0）拿到句级时间戳。
 * 失败只返回可读原因，调用方回退到按字数比例 + silencedetect。
 */
export async function transcribeWithMinimaxAsr(
  audioPath: string,
  host?: AsrHostLike,
  timeoutMs = 120_000,
): Promise<{ ok: boolean; items?: AsrTimedItem[]; kind?: 'segment' | 'word'; error?: string }> {
  const key = await resolveAsrKey(host)
  if (!key) return { ok: false, error: '未配置 MINIMAX_API_KEY（或宿主未提供凭据），跳过 MiniMax ASR' }
  if (!existsSync(audioPath)) return { ok: false, error: `音频文件不存在：${audioPath}` }
  let bytes: Buffer
  try {
    bytes = readFileSync(audioPath)
  } catch (e) {
    return { ok: false, error: `读取音频失败：${e instanceof Error ? e.message : String(e)}` }
  }
  if (bytes.length === 0) return { ok: false, error: '音频为空' }
  if (bytes.length > 100 * 1024 * 1024) return { ok: false, error: '音频超过 100MB，跳过 ASR' }
  const ext = extname(audioPath).toLowerCase() || '.mp3'
  const mime = ext === '.wav' ? 'audio/wav' : ext === '.m4a' ? 'audio/mp4' : ext === '.ogg' ? 'audio/ogg' : 'audio/mpeg'
  let lastError = ''
  for (const base of MINIMAX_ASR_BASES) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const form = new FormData()
      form.append('model', 'asr-1.0')
      form.append('file', new Blob([bytes], { type: mime }), basename(audioPath) || `audio${ext}`)
      const r = await fetch(`${base}/v1/asr`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: ac.signal,
      })
      const text = await r.text()
      let json: any = null
      try { json = JSON.parse(text) } catch { /* ignore */ }
      if (!r.ok) {
        lastError = `${base} HTTP ${r.status}: ${text.slice(0, 180)}`
        if (r.status === 401 || r.status === 403 || r.status === 404) continue
        break
      }
      if (!json) { lastError = `${base} 响应不是 JSON`; continue }
      const code = Number(json?.base_resp?.status_code)
      if (Number.isFinite(code) && code !== 0) {
        lastError = `${base} 返回错误 ${code}: ${json?.base_resp?.status_msg ?? ''}`
        if (code === 1004 || code === 2049) continue
        break
      }
      // 尝试从响应里找时间戳（句级/词级）
      const found = extractAsrTimedItems(json)
      if (!found) { lastError = `${base} ASR 响应里没有可用的时间戳`; continue }
      return { ok: true, items: found.items, kind: found.kind }
    } catch (e) {
      lastError = `${base} 请求失败：${e instanceof Error ? e.message : String(e)}`
    } finally {
      clearTimeout(timer)
    }
  }
  return { ok: false, error: `MiniMax ASR 未成功：${lastError || '未知原因'}` }
}

/** 把 ASR 时间戳映射到歌词行；匹配不上的行按字数在相邻已知边界间分配。 */
function applyAsrToLines(
  lines: string[],
  items: AsrTimedItem[],
  kind: 'segment' | 'word',
  durationSec: number,
  minLineSec: number,
): { cues: LyricCue[]; matched: number } | null {
  const normLines = lines.map(normLyricText)
  const normItems = items.map(it => ({ ...it, norm: normLyricText(it.text) }))
  const times: Array<{ start: number; end: number } | null> = lines.map(() => null)
  let matched = 0

  if (kind === 'word') {
    let wi = 0
    for (let li = 0; li < lines.length; li++) {
      const target = normLines[li]
      if (!target) continue
      let acc = ''
      const startWi = wi
      let first: AsrTimedItem | null = null
      let last: AsrTimedItem | null = null
      while (wi < normItems.length) {
        acc += normItems[wi]!.norm
        if (acc.length === 0) { wi++; continue }
        if (first === null) first = normItems[wi]!
        last = normItems[wi]!
        wi++
        if (acc === target || acc.length >= target.length) break
      }
      if (first && last && acc.length > 0 && (target.includes(acc) || acc.includes(target))) {
        times[li] = { start: first.start, end: last.end }
        matched++
      } else {
        wi = startWi
      }
    }
  } else {
    // 句级：先按顺序匹配；条数完全相同则直接一一对应
    if (normItems.length === lines.length) {
      for (let i = 0; i < lines.length; i++) {
        if (normItems[i]) { times[i] = { start: normItems[i]!.start, end: normItems[i]!.end }; matched++ }
      }
    } else {
      let si = 0
      for (let li = 0; li < lines.length; li++) {
        const target = normLines[li]
        if (!target) continue
        for (let k = si; k < Math.min(normItems.length, si + 4); k++) {
          const n = normItems[k]!.norm
          if (n === '' ) continue
          if (n === target || (n.length >= 4 && (target.includes(n) || n.includes(target)))) {
            times[li] = { start: normItems[k]!.start, end: normItems[k]!.end }
            matched++
            si = k + 1
            break
          }
        }
      }
    }
  }

  const need = Math.max(1, Math.ceil(lines.length * 0.5))
  if (matched === 0 || matched < need) return { cues: [], matched }

  // 规整并给未匹配行填空：在相邻已知边界之间按字数比例分配
  const cues: LyricCue[] = []
  for (let i = 0; i < lines.length; i++) {
    const t = times[i]
    cues.push({
      index: i + 1,
      text: lines[i]!,
      start: t ? clampTime(t.start, durationSec) : 0,
      end: t ? clampTime(t.end, durationSec) : 0,
      snapped: false,
    })
  }
  // 已知时间点按顺序修正（ASR 偶尔回退）
  let lastEnd = 0
  for (const cue of cues) {
    if (cue.end > cue.start) {
      cue.start = Math.max(cue.start, lastEnd)
      if (cue.end <= cue.start) cue.end = Math.min(durationSec, cue.start + minLineSec)
      lastEnd = cue.end
    }
  }
  // 未匹配段：在每个 block 的起点/终点之间按字数分配
  let i = 0
  while (i < cues.length) {
    if (cues[i]!.end > cues[i]!.start) { i++; continue }
    let j = i
    while (j < cues.length && !(cues[j]!.end > cues[j]!.start)) j++
    const from = i === 0 ? 0 : (cues[i - 1]!.end || 0)
    const to = j < cues.length ? cues[j]!.start : durationSec
    const span = Math.max(minLineSec * (j - i), to - from)
    const weights = cues.slice(i, j).map(c => Math.max(1, c.text.replace(/\s/g, '').length))
    const total = weights.reduce((a, b) => a + b, 0)
    let cursor = from
    for (let k = i; k < j; k++) {
      const dur = (weights[k - i]! / total) * span
      const st = cursor
      const en = Math.min(durationSec, cursor + Math.max(minLineSec, dur))
      cues[k]!.start = Number(st.toFixed(2))
      cues[k]!.end = Number(en.toFixed(2))
      cursor = en
    }
    i = j
  }
  // 最终单调与最小长度
  for (let k = 0; k < cues.length; k++) {
    if (k > 0 && cues[k]!.start < cues[k - 1]!.end) cues[k]!.start = cues[k - 1]!.end
    if (cues[k]!.end <= cues[k]!.start) cues[k]!.end = Math.min(durationSec, cues[k]!.start + minLineSec)
  }
  return { cues, matched }
}

function clampTime(t: number, durationSec: number): number {
  if (!Number.isFinite(t)) return 0
  return Number(Math.min(durationSec, Math.max(0, t)).toFixed(2))
}

/**
 * 对齐歌词。
 *
 * 优先尝试 MiniMax ASR（asr-1.0）拿句级时间戳；拿不到（没 Key、接口失败、
 * 识别文本与歌词对不上）就回退到原有算法：按字数比例 + silencedetect 静音吸附，
 * 并在 `source` / `asr` 字段里明确标注来源，不假装精确。
 *
 * @param lyrics - 原始歌词（按行）。
 * @param audioPath - 音频路径（用于读时长与静音）。
 * @param options - 吸附窗口、最小行时长、可选宿主能力与是否尝试 ASR。
 */
export async function alignLyrics(
  lyrics: string,
  audioPath: string,
  options: {
    snapWindowSec?: number
    minLineSec?: number
    host?: AsrHostLike
    tryAsr?: boolean
  } = {},
): Promise<LyricAlignment> {
  const durationSec = await probeAudioDuration(audioPath)
  if (durationSec <= 0) {
    throw new Error(`读不出音频时长：${audioPath}`)
  }
  const lines = splitLyricLines(lyrics)
  if (lines.length === 0) {
    return { durationSec, cues: [], silences: [], source: 'proportional', warning: '歌词是空的', adjustments: [] }
  }

  const snapWindow = options.snapWindowSec ?? 1.6
  const minLineSec = options.minLineSec ?? 0.6

  // ── 1) 先试 MiniMax ASR ──
  let asrReport: LyricAsrReport | undefined
  const shouldTryAsr = options.tryAsr !== false && (options.host !== undefined || Boolean(process.env.MINIMAX_API_KEY))
  if (shouldTryAsr) {
    const r = await transcribeWithMinimaxAsr(audioPath, options.host).catch(e => ({
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
    }))
    if (r.ok && r.items && r.kind) {
      const mapped = applyAsrToLines(lines, r.items, r.kind, durationSec, minLineSec)
      if (mapped && mapped.cues.length === lines.length) {
        asrReport = { attempted: true, ok: true, model: 'asr-1.0', matchedLines: mapped.matched }
        const cues = mapped.cues
        return {
          durationSec,
          cues,
          silences: [],
          source: 'asr',
          asr: asrReport,
          warning: mapped.matched < lines.length
            ? `ASR 只匹配到 ${mapped.matched}/${lines.length} 行，其余行按字数比例补时`
            : undefined,
          adjustments: cues.map(c => ({ index: c.index, text: c.text, startSec: c.start, endSec: c.end })),
        }
      }
      asrReport = {
        attempted: true, ok: false, model: 'asr-1.0',
        error: mapped ? `ASR 只匹配到 ${mapped.matched}/${lines.length} 行歌词，已回退字数比例` : 'ASR 结果与歌词行对不上，已回退字数比例',
      }
    } else {
      asrReport = { attempted: true, ok: false, model: 'asr-1.0', error: r.error || 'ASR 未返回可用时间戳' }
    }
  }

  // ── 2) 按字数比例分配（回退）──
  const weights = lines.map(line => Math.max(1, line.replace(/\s/g, '').length))
  const totalWeight = weights.reduce((sum, w) => sum + w, 0)
  const cues: LyricCue[] = []
  let cursor = 0
  for (let i = 0; i < lines.length; i++) {
    const span = (weights[i]! / totalWeight) * durationSec
    const start = cursor
    const end = i === lines.length - 1 ? durationSec : Math.min(durationSec, cursor + Math.max(minLineSec, span))
    cues.push({ index: i + 1, text: lines[i]!, start, end, snapped: false })
    cursor = end
  }

  // ── 3) 静音吸附：把内部边界往最近的停顿中点挪 ──
  const silences = await detectSilences(audioPath).catch(() => [] as Array<{ start: number; end: number }>)
  const midpoints = silences.map(s => (s.start + s.end) / 2)

  for (let i = 0; i < cues.length - 1; i++) {
    const boundary = cues[i]!.end
    let best: number | undefined
    let bestDistance = Number.POSITIVE_INFINITY
    for (const mid of midpoints) {
      const distance = Math.abs(mid - boundary)
      if (distance < bestDistance) {
        bestDistance = distance
        best = mid
      }
    }
    if (best !== undefined && bestDistance <= snapWindow) {
      const lowerBound = cues[i]!.start + minLineSec
      const upperBound = cues[i + 1]!.end - minLineSec
      const target = Math.min(upperBound, Math.max(lowerBound, best))
      if (target > cues[i]!.start + 0.05 && target < cues[i + 1]!.end - 0.05) {
        cues[i]!.end = Number(target.toFixed(2))
        cues[i + 1]!.start = Number(target.toFixed(2))
        cues[i]!.snapped = true
        cues[i + 1]!.snapped = true
      }
    }
  }

  // ── 4) 规整：保证单调且不越界 ──
  for (let i = 0; i < cues.length; i++) {
    if (i > 0 && cues[i]!.start < cues[i - 1]!.end) cues[i]!.start = cues[i - 1]!.end
    if (cues[i]!.end <= cues[i]!.start) cues[i]!.end = Math.min(durationSec, cues[i]!.start + minLineSec)
  }

  return {
    durationSec,
    cues,
    silences,
    source: silences.length > 0 ? 'proportional+silencedetect' : 'proportional',
    ...(asrReport ? { asr: asrReport } : {}),
    warning: silences.length === 0
      ? (asrReport?.error ? `${asrReport.error}；没有检测到明显停顿，时间轴按字数比例分配` : '没有检测到明显停顿，时间轴按字数比例分配')
      : undefined,
    adjustments: cues.map(c => ({ index: c.index, text: c.text, startSec: c.start, endSec: c.end })),
  }
}

/**
 * 应用逐行起止微调（1-based index/line）。微调后仍保证单调、不重叠。
 */
export function applyCueAdjustments(
  cues: LyricCue[],
  adjustments: LyricCueAdjustment[],
  options: { durationSec?: number } = {},
): LyricCue[] {
  const out = cues.map(c => ({ ...c }))
  for (const adj of adjustments ?? []) {
    if (!adj || typeof adj !== 'object') continue
    const lineNo = adj.index ?? adj.line
    if (!Number.isFinite(Number(lineNo))) continue
    const target = out.find(c => c.index === Number(lineNo))
    if (!target) continue
    const ns = adj.startSec ?? adj.start
    const ne = adj.endSec ?? adj.end
    if (ns !== undefined && Number.isFinite(Number(ns))) target.start = Math.max(0, Number(ns))
    if (ne !== undefined && Number.isFinite(Number(ne))) target.end = Math.max(0, Number(ne))
    target.adjusted = true
    target.snapped = false
  }
  const maxDur = options.durationSec
  for (let i = 0; i < out.length; i++) {
    const c = out[i]!
    if (maxDur !== undefined) {
      c.start = Math.min(maxDur, c.start)
      c.end = Math.min(maxDur, c.end)
    }
    if (i > 0 && c.start < out[i - 1]!.end) c.start = out[i - 1]!.end
    if (c.end <= c.start) c.end = c.start + 0.1
  }
  return out
}

/** 对齐结果 → SRT 文本。 */
export function cuesToSrt(cues: LyricCue[]): string {
  const stamp = (sec: number): string => {
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = Math.floor(sec % 60)
    const ms = Math.round((sec - Math.floor(sec)) * 1000)
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
  }
  return cues.map(cue => `${cue.index}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`).join('\n')
}

/** 对齐结果 → LRC 文本（给播放器用）。 */
export function cuesToLrc(cues: LyricCue[]): string {
  const stamp = (sec: number): string => {
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return `[${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}]`
  }
  return cues.map(cue => `${stamp(cue.start)}${cue.text}`).join('\n')
}
