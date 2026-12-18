/**
 * 成片质检 3.0（1.4.0 E4）—— 抽帧视觉自检 + 配音回听校验。
 *
 * 三条硬约束：
 *  1. **只作建议**：不改 task.json、不改预检结论、不改任务状态；报告单独写
 *     `dramas/<id>/recon.json`。
 *  2. **不因外部能力缺失而失败**：视觉/STT 没有 Key 或宿主没提供服务时，写进
 *     skipped（带可读原因），报告照常产出。
 *  3. **解析失败不抛**：模型返回不是约定 JSON 时，记一条「无法解析模型返回」。
 *
 * 视觉：每镜抽首/中/尾 3 帧（ffmpeg）→ 按 OpenAI 多模态 messages 形状喂
 * host.callVision，要求返回固定 JSON `{issues:[{shot, issue, severity, confidence, t?}]}`。
 * 配音：读该镜配音 wav（非 wav 用 ffmpeg 转 16k 单声道）→ host.callSpeech 转写 →
 * 与台词做字符覆盖率、多读、数字比对。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { containedPath, isSafeId } from './http-guard.js'
import { dataRoot, ffmpeg, ffmpegStatus, probeMedia } from './ffmpeg.js'
import { normalizeTask, type DramaShot, type DramaTask, type VideoResult } from './drama-engine.js'
import type { V14Host } from './v14-host.js'

export type ReconSeverity = 'info' | 'warn' | 'blocker'

export interface ReconIssue {
  shot: number
  issue: string
  severity: ReconSeverity
  confidence: number
  t?: number
  /** 问题来源：视觉抽帧 / 配音回听（便于前端分组展示）。 */
  source?: 'vision' | 'speech'
  /** 细分：视觉问题为 vision；配音问题为 missed / extra / number。 */
  kind?: 'vision' | 'missed' | 'extra' | 'number'
}

export interface ReconSkipped {
  shot: number
  reason: string
}

export interface ReconReport {
  drama_id: string
  generatedAt: string
  issues: ReconIssue[]
  /** 至少完成过一项检查（视觉返回或语音转写）的镜头数。 */
  checkedShots: number
  skipped: ReconSkipped[]
  summary: { blockers: number; warns: number; infos: number }
}

export interface ReconSuccess { ok: true; report: ReconReport }
export interface ReconFailure { ok: false; status: number; error: string; report?: ReconReport }
export type ReconOutcome = ReconSuccess | ReconFailure

const VISION_TIMEOUT_MS = 120_000
const SPEECH_TIMEOUT_MS = 120_000

const VISION_SYSTEM_PROMPT = [
  '你是短剧成片质检员，只给建议，不改任务状态。',
  '你会看到同一镜头的首帧、中帧、尾帧截图。',
  '请只输出一个 JSON 对象，不要 Markdown 代码块、不要解释，格式：',
  '{"issues":[{"shot":<镜号>,"issue":"<中文问题描述>","severity":"info|warn|blocker","confidence":0到1,"t":<可选，出现问题的秒数>}]}',
  '没有问题时输出 {"issues":[]}。',
  '重点检查：人物一致性（脸/服装/发型）、空间与道具连续性、构图裁切、画面中的文字、明显畸形（多指/穿帮）、与镜头动作描述不符。',
].join('')

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 这些错误说明能力整体不可用（缺 Key / 缺服务），后面镜头不必再逐个重试。 */
function isUnavailableError(message: string): boolean {
  return /未配置|未找到|没有提供|未提供|不可用|not configured|no .*service|api key|unauthorized|401|ENOTFOUND|ECONNREFUSED|fetch failed/i.test(message)
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒）`))
    }, ms)
    promise.then(
      value => { if (settled) return; settled = true; clearTimeout(timer); resolve(value) },
      error => { if (settled) return; settled = true; clearTimeout(timer); reject(error) },
    )
  })
}

/** 只保留字母/数字/汉字并转小写，用于字符覆盖率比对。 */
function normalizeForCompare(text: string): string {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

/**
 * 配音回听比对（纯函数，便于冒烟单测）。
 *
 * 口径：
 *  - 字符覆盖率 = 台词与转写的字符多重集交集 / 台词字数；< 85% 记「漏读/错读」；
 *  - 多读 = 转写字数 - 交集字数；超过 max(2, 台词字数×20%) 记「多读」（info）；
 *  - 数字错读：台词里的阿拉伯数字在转写中找不到（转写用中文数字时会有误报，文案已注明）。
 */
export function compareSpeech(dialogue: string, transcript: string, shotIndex: number): ReconIssue[] {
  const issues: ReconIssue[] = []
  const src = normalizeForCompare(dialogue)
  const hyp = normalizeForCompare(transcript)
  if (src.length === 0) return issues
  if (hyp.length === 0) {
    issues.push({
      shot: shotIndex,
      issue: '配音回听转写为空：可能未配音、音量过低或识别失败',
      severity: 'warn',
      confidence: 0.7,
      source: 'speech',
      kind: 'missed',
    })
    return issues
  }

  const srcChars = Array.from(src)
  const hypChars = Array.from(hyp)
  const counts = new Map<string, number>()
  for (const c of hypChars) counts.set(c, (counts.get(c) ?? 0) + 1)
  let matched = 0
  for (const c of srcChars) {
    const n = counts.get(c) ?? 0
    if (n > 0) { matched++; counts.set(c, n - 1) }
  }
  const coverage = matched / srcChars.length
  const extraChars = hypChars.length - matched
  const pct = Math.round(coverage * 100)
  if (coverage < 0.85) {
    issues.push({
      shot: shotIndex,
      issue: `配音可能漏读/错读：字符覆盖率 ${pct}%（台词 ${srcChars.length} 字，转写 ${hypChars.length} 字）`,
      severity: 'warn',
      confidence: coverage < 0.5 ? 0.85 : 0.65,
      source: 'speech',
      kind: 'missed',
    })
  }
  if (extraChars > Math.max(2, Math.floor(srcChars.length * 0.2))) {
    issues.push({
      shot: shotIndex,
      issue: `配音可能多读：转写比台词多约 ${extraChars} 字（覆盖率 ${pct}%）`,
      severity: 'info',
      confidence: 0.5,
      source: 'speech',
      kind: 'extra',
    })
  }
  const dialogueNums = String(dialogue).match(/\d+(?:\.\d+)?/g) ?? []
  const transcriptText = String(transcript ?? '')
  const missingNums = dialogueNums.filter(num => !transcriptText.includes(num))
  if (dialogueNums.length > 0 && missingNums.length > 0) {
    const hypNums = transcriptText.match(/\d+(?:\.\d+)?/g) ?? []
    issues.push({
      shot: shotIndex,
      issue: `数字可能错读：台词含 ${missingNums.join('、')}，转写为 ${hypNums.length > 0 ? hypNums.join('、') : '无数字'}（若转写用中文数字可忽略）`,
      severity: 'warn',
      confidence: 0.6,
      source: 'speech',
      kind: 'number',
    })
  }
  return issues
}

/**
 * 解析视觉模型返回（纯函数，便于冒烟单测）。
 * 容忍 ```json 包裹、<think> 段与前后废话；不是约定形状一律返回 ok:false，由调用方记「无法解析模型返回」。
 */
export function parseVisionResponse(raw: string, shotIndex: number): { ok: true; issues: ReconIssue[] } | { ok: false } {
  let text = String(raw ?? '').replace(/<think[\s\S]*?<\/think>/gi, '').trim()
  if (text.startsWith('```')) {
    const lines = text.split('\n')
    let end = lines.length
    for (let i = lines.length - 1; i > 0; i--) {
      if (lines[i].trim().startsWith('```')) { end = i; break }
    }
    text = lines.slice(1, end).join('\n').trim()
  }
  const tryParse = (s: string): unknown => {
    try { return JSON.parse(s) } catch { return null }
  }
  let obj = tryParse(text)
  if (obj === null) {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) obj = tryParse(text.slice(start, end + 1))
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false }
  const list = (obj as Record<string, unknown>).issues
  if (!Array.isArray(list)) return { ok: false }
  const issues: ReconIssue[] = []
  let rejected = 0
  for (const item of list) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) { rejected++; continue }
    const rec = item as Record<string, unknown>
    const issue = typeof rec.issue === 'string' ? rec.issue.trim() : ''
    if (issue === '') { rejected++; continue }
    const rawSev = String(rec.severity ?? '').toLowerCase()
    const severity: ReconSeverity = rawSev === 'blocker' ? 'blocker' : rawSev === 'warn' ? 'warn' : rawSev === 'info' ? 'info' : 'warn'
    const shotRaw = Number(rec.shot)
    const shot = Number.isFinite(shotRaw) && shotRaw > 0 ? Math.trunc(shotRaw) : shotIndex
    const confRaw = Number(rec.confidence)
    const confidence = Number.isFinite(confRaw) ? Math.max(0, Math.min(1, confRaw)) : 0.5
    const out: ReconIssue = {
      shot,
      issue: issue.slice(0, 500),
      severity,
      confidence,
      source: 'vision',
      kind: 'vision',
    }
    const tRaw = Number(rec.t)
    if (Number.isFinite(tRaw) && tRaw >= 0) out.t = tRaw
    issues.push(out)
  }
  // issues 数组里每一项都是畸形时视为解析失败；空数组是合法答案（没有发现问题）
  if (list.length > 0 && issues.length === 0 && rejected === list.length) return { ok: false }
  return { ok: true, issues }
}

interface FrameShot {
  label: string
  b64: string
}

async function extractThreeFrames(
  videoAbs: string,
  shotIndex: number,
  workDir: string,
): Promise<{ ok: true; frames: FrameShot[] } | { ok: false; error: string }> {
  const probe = await probeMedia(videoAbs)
  const dur = probe.ok && probe.duration > 0 ? probe.duration : 1
  const times: Array<{ label: string; t: number }> = [
    { label: '首帧：', t: 0 },
    { label: '中帧：', t: Math.max(0, dur / 2) },
    { label: '尾帧：', t: Math.max(0, dur - 0.2) },
  ]
  const frames: FrameShot[] = []
  let lastErr = ''
  for (let i = 0; i < times.length; i++) {
    const out = join(workDir, `frame-${shotIndex}-${i}.jpg`)
    const r = await ffmpeg(['-ss', times[i].t.toFixed(3), '-i', videoAbs, '-frames:v', '1', '-q:v', '2', out], 60_000)
    if (!r.ok || !existsSync(out) || statSync(out).size === 0) {
      lastErr = r.error || '抽帧输出为空'
      continue
    }
    try {
      frames.push({ label: times[i].label, b64: readFileSync(out).toString('base64') })
    } catch (e) {
      lastErr = reason(e)
    }
  }
  if (frames.length === 0) return { ok: false, error: lastErr || '未能抽出任何帧' }
  return { ok: true, frames }
}

async function loadVoiceWav(
  audioAbs: string,
  shotIndex: number,
  workDir: string,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  // TTS 落盘的配音本来就是 wav：直接读字节，不再多跑一次转码
  if (extname(audioAbs).toLowerCase() === '.wav') {
    try {
      const buf = readFileSync(audioAbs)
      if (buf.length === 0) return { ok: false, error: '配音文件为空' }
      return { ok: true, bytes: new Uint8Array(buf) }
    } catch (e) {
      return { ok: false, error: reason(e) }
    }
  }
  if (workDir === '') return { ok: false, error: '无法创建临时目录，不能转换非 wav 配音' }
  const out = join(workDir, `voice-${shotIndex}.wav`)
  const r = await ffmpeg(['-i', audioAbs, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], 120_000)
  if (!r.ok || !existsSync(out) || statSync(out).size === 0) return { ok: false, error: r.error || '音频转 wav 失败' }
  try {
    return { ok: true, bytes: new Uint8Array(readFileSync(out)) }
  } catch (e) {
    return { ok: false, error: reason(e) }
  }
}

/** 选该镜用于质检的视频版本：已通过优先用 approved_version_id，否则用最后一个成功版本。 */
function pickVideo(vr: VideoResult | undefined, dir: string): { file: string } | { reason: string } {
  if (!vr) return { reason: '还没有视频结果' }
  const approved = vr.approved_version_id ? vr.versions.find(v => v.id === vr.approved_version_id) : undefined
  const target = vr.review_status === 'approved' && approved && approved.status === 'completed' && approved.file
    ? approved
    : [...vr.versions].reverse().find(v => v.status === 'completed' && v.file)
  if (!target || !target.file) return { reason: '没有可用的视频版本' }
  const abs = containedPath(dir, ...String(target.file).replace(/\\/g, '/').split('/').filter(s => s !== ''))
  if (abs === null) return { reason: `视频文件名不合法（${target.file}）` }
  try {
    if (!existsSync(abs) || !statSync(abs).isFile() || statSync(abs).size === 0) {
      return { reason: `视频文件不存在（${target.file}）` }
    }
  } catch {
    return { reason: `视频文件无法读取（${target.file}）` }
  }
  return { file: abs }
}

/**
 * 成片质检（只给建议）。
 *
 * @param dramaId - 短剧任务 id（isSafeId 校验）。
 * @param host - V14 宿主能力（视觉 / 语音识别）。
 * @returns 成功 `{ok:true, report}` 且已写 `dramas/<id>/recon.json`；
 *          任务不存在返回 `{ok:false, status:404, error}`。
 */
export async function reconDrama(dramaId: unknown, host: V14Host): Promise<ReconOutcome> {
  if (!isSafeId(dramaId)) return { ok: false, status: 400, error: 'drama_id 不合法（只允许字母、数字、下划线与连字符）' }
  const dramasRoot = join(dataRoot(), 'dramas')
  const dir = containedPath(dramasRoot, dramaId)
  const taskPath = containedPath(dramasRoot, dramaId, 'task.json')
  if (dir === null || taskPath === null) return { ok: false, status: 400, error: 'drama_id 不合法' }
  if (!existsSync(taskPath)) return { ok: false, status: 404, error: `短剧任务不存在：${dramaId}` }

  let task: DramaTask
  try {
    task = normalizeTask(JSON.parse(readFileSync(taskPath, 'utf8')) as DramaTask)
  } catch (e) {
    return { ok: false, status: 500, error: `task.json 读取失败：${reason(e)}` }
  }
  if (!task.drama_id) task.drama_id = dramaId

  const shots = task.shots || task.storyboard?.shots || []
  const shotByIndex = new Map<number, DramaShot>(shots.map(s => [s.shot_index, s]))
  const vrByIndex = new Map((task.video_results || []).map(vr => [vr.shot_index, vr]))
  const indexes = [...new Set([
    ...shots.map(s => s.shot_index),
    ...(task.video_results || []).map(v => v.shot_index),
  ])].filter(n => Number.isFinite(n)).sort((a, b) => a - b)

  const issues: ReconIssue[] = []
  const skipped: ReconSkipped[] = []
  const checked = new Set<number>()
  const addSkipped = (shot: number, why: string): void => { skipped.push({ shot, reason: why }) }

  const ff = await ffmpegStatus()
  let workDir = ''
  try {
    workDir = mkdtempSync(join(tmpdir(), 'agnes-recon-'))
  } catch {
    workDir = ''
  }

  let visionUnavailable: string | null = typeof host?.callVision === 'function' ? null : '宿主未提供视觉检查能力（callVision）'
  let speechUnavailable: string | null = typeof host?.callSpeech === 'function' ? null : '宿主未提供语音识别能力（callSpeech）'

  try {
    for (const shotIndex of indexes) {
      const shot = shotByIndex.get(shotIndex)
      const vr = vrByIndex.get(shotIndex)
      const video = vr !== undefined ? pickVideo(vr, dir) : { reason: '还没有视频结果' }

      // ── 视觉抽帧自检 ──────────────────────────────────────────────────
      if ('file' in video) {
        if (visionUnavailable !== null) {
          addSkipped(shotIndex, `视觉检查跳过：${visionUnavailable}`)
        } else if (!ff.available) {
          addSkipped(shotIndex, '视觉检查跳过：未找到 ffmpeg，无法抽帧')
        } else if (workDir === '') {
          addSkipped(shotIndex, '视觉检查跳过：无法创建临时目录')
        } else {
          const extracted = await extractThreeFrames(video.file, shotIndex, workDir)
          if (!extracted.ok) {
            addSkipped(shotIndex, `视觉检查跳过：抽帧失败（${extracted.error}）`)
          } else {
            const probe = await probeMedia(video.file)
            const dur = probe.ok && probe.duration > 0 ? probe.duration : 0
            const lines = [
              `镜头 ${shotIndex}${shot?.shot_id ? `（${shot.shot_id}）` : ''}${dur > 0 ? `，时长约 ${dur.toFixed(1)} 秒` : ''}。`,
              shot?.scene_desc ? `画面描述：${shot.scene_desc}` : '',
              shot?.action ? `动作：${shot.action}` : '',
              shot?.dialogue ? `台词：${shot.dialogue}` : '',
              '请按首帧、中帧、尾帧检查这一镜，只输出约定的 JSON。',
            ].filter(line => line !== '')
            const content: unknown[] = [{ type: 'text', text: lines.join('\n') }]
            for (const frame of extracted.frames) {
              content.push({ type: 'text', text: frame.label })
              content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frame.b64}` } })
            }
            try {
              const answer = await withTimeout(
                host.callVision(
                  [
                    { role: 'system', content: VISION_SYSTEM_PROMPT },
                    { role: 'user', content },
                  ],
                  { maxTokens: 900 },
                ),
                VISION_TIMEOUT_MS,
                '视觉检查',
              )
              checked.add(shotIndex)
              const parsed = parseVisionResponse(answer, shotIndex)
              if (parsed.ok) {
                issues.push(...parsed.issues)
              } else {
                issues.push({
                  shot: shotIndex,
                  issue: '无法解析模型返回',
                  severity: 'warn',
                  confidence: 0,
                  source: 'vision',
                  kind: 'vision',
                })
              }
            } catch (e) {
              const msg = reason(e)
              addSkipped(shotIndex, `视觉检查不可用：${msg}`)
              if (isUnavailableError(msg)) visionUnavailable = msg
            }
          }
        }
      } else {
        addSkipped(shotIndex, `视觉检查跳过：${video.reason}`)
      }

      // ── 配音回听校验 ──────────────────────────────────────────────────
      const dialogue = String(shot?.dialogue ?? '').trim()
      const audioRel = shot?.audio_file ? String(shot.audio_file) : ''
      if (dialogue !== '') {
        const audioAbs = audioRel !== ''
          ? containedPath(dir, ...audioRel.replace(/\\/g, '/').split('/').filter(s => s !== ''))
          : null
        const hasAudio = audioAbs !== null && existsSync(audioAbs) && statSync(audioAbs).size > 0
        if (!hasAudio) {
          addSkipped(shotIndex, audioRel === '' ? '配音回听跳过：本镜尚未配音' : `配音回听跳过：配音文件不存在（${audioRel}）`)
        } else if (speechUnavailable !== null) {
          addSkipped(shotIndex, `配音回听跳过：${speechUnavailable}`)
        } else {
          const wav = await loadVoiceWav(audioAbs, shotIndex, workDir)
          if (!wav.ok) {
            addSkipped(shotIndex, `配音回听跳过：${wav.error}`)
          } else {
            try {
              const transcript = await withTimeout(host.callSpeech(wav.bytes), SPEECH_TIMEOUT_MS, '语音识别')
              checked.add(shotIndex)
              issues.push(...compareSpeech(dialogue, transcript, shotIndex))
            } catch (e) {
              const msg = reason(e)
              addSkipped(shotIndex, `配音回听不可用：${msg}`)
              if (isUnavailableError(msg)) speechUnavailable = msg
            }
          }
        }
      }
    }
  } finally {
    if (workDir !== '') {
      try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  const report: ReconReport = {
    drama_id: String(dramaId),
    generatedAt: new Date().toISOString(),
    issues,
    checkedShots: checked.size,
    skipped,
    summary: {
      blockers: issues.filter(i => i.severity === 'blocker').length,
      warns: issues.filter(i => i.severity === 'warn').length,
      infos: issues.filter(i => i.severity === 'info').length,
    },
  }

  try {
    const reportPath = containedPath(dramasRoot, String(dramaId), 'recon.json')
    if (reportPath === null) return { ok: false, status: 500, error: 'recon.json 路径越界', report }
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
  } catch (e) {
    return { ok: false, status: 500, error: `recon.json 写入失败：${reason(e)}`, report }
  }

  return { ok: true, report }
}
