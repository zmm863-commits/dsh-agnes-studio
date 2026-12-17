/**
 * 视频反推流水线（真实实现）—— 替换掉原先"睡 2 秒返回 5 条假场景"的桩。
 *
 * 设计直接采用墨影 AI 工场 VideoCopy analyzer 的三方职责分离：
 *   ① **ffmpeg scene 滤镜**检测真实镜头切点（不是固定 3 秒等分）；
 *   ② **ASR** 取每段台词（不让视觉模型猜台词 —— 实测会张冠李戴）；
 *   ③ **视觉模型两阶段**：先给全片首帧做整体理解（人物/场景/节奏），
 *      再逐镜给「前 1/3 + 后 1/3」两帧做景别/运镜/情绪/画面提示词；
 *      切点密（平均镜头短）时把多镜的帧拼成宫格 + 带时间码清单一次调用，
 *      压缩图片数与调用数；切点稀疏或镜头很少时保留逐镜两帧的高画质路径；
 *   ④ 最后由程序组装 —— 画面来自①③，台词来自②，两者不会互相污染。
 *
 * 任何一环不可用（例如宿主没有 ASR 服务）都**降级并如实标注**，
 * 绝不编造内容：宁可 `noSpeech: true`，也不返回"场景 1 描述"。
 */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ffmpeg, resolveFfprobe } from './ffmpeg.js'

/** 一帧（时间点 + data URL）。 */
export interface FrameRef {
  /** 相对视频开头的秒数。 */
  t: number
  /** `data:image/jpeg;base64,...` */
  url: string
}

/** 单个镜头的分析结果。 */
export interface SceneAnalysis {
  index: number
  /** 起始秒。 */
  start: number
  /** 结束秒。 */
  end: number
  /** 画面描述（中文）。 */
  description: string
  /** 可直接用于生成的画面提示词。 */
  prompt: string
  /** 景别，如「近景」。 */
  shotSize: string
  /** 运镜，如「固定」「缓推」。 */
  camera: string
  /** 情绪基调。 */
  mood: string
  /** 该镜的台词（ASR 原文）；没有说话人为空串。 */
  dialogue: string
  /** 说话人（阶段二判定）；无法判定为空串。 */
  speaker: string
  /** 该镜的首/尾帧时间点。 */
  frames: number[]
}

/** 整段视频的宏观理解（阶段一）。 */
export interface VideoDigest {
  /** 一句话概括。 */
  summary: string
  /** 人物清单。 */
  characters: string[]
  /** 场景/环境清单。 */
  settings: string[]
  /** 剪辑节奏描述。 */
  pacing: string
  /** 整体影调与风格。 */
  style: string
}

/** 视频反推的完整结果。 */
export interface VideoAnalysis {
  durationSec: number
  /** 检测方式：scene-cut（真实切点）或 even（等分兜底）。 */
  segmentation: 'scene-cut' | 'even'
  digest: VideoDigest
  scenes: SceneAnalysis[]
  /** 全片 ASR 台词（无 ASR 时为空串）。 */
  transcript: string
  /** 是否拿到了台词数据。 */
  hasSpeech: boolean
  /** 降级说明，前端要如实展示。 */
  warnings: string[]
}

/** 视觉模型调用（由宿主注入，复用 plugin 的 vendor 解析）。 */
export interface VisionCaller {
  (messages: Array<{ role: 'system' | 'user'; content: unknown }>, opts?: { maxTokens?: number }): Promise<string>
}

/** ASR 调用（由宿主注入；不可用时传 undefined）。 */
export interface SpeechCaller {
  /** 输入 16k 单声道 WAV 字节，返回识别文本。 */
  (wav: Uint8Array): Promise<string>
}

/** 场景阈值：低于这个比例的帧间差异不算切点。 */
const SCENE_THRESHOLD = 0.32
/** 单镜最短时长（秒）：短于此的碎片并入上一镜。 */
const MIN_SCENE_SEC = 0.8
/** 最多分析多少个镜头（控制成本）。 */
const MAX_SCENES = 24

// ─── 0. 宫格方案（切点密度自适应） ─────────────────────────────────────────
//
// 为什么要有这一层：旧实现把每镜 2 帧、全片概览逐帧当独立 image_url 发给视觉模型，
// 24 个镜头就要 1+24 次调用、最多 60 张图，绝大多数 token 花在「图片元数据重复」上，
// 而模型对单镜的判断并不需要每帧都有 640px 的独立分辨率。把相邻镜头的帧拼成一张
// contact sheet（宫格），配一段带时间码的格子清单，一次调用就能覆盖多个镜头。
//
// 为什么按「平均镜头时长」而不是只看镜头数：决定单格信息是否够用的不是绝对镜头数，
// 而是每个镜头里画面变化有多快。平均镜头越短（切点越密），前后两帧的差异越小、
// 单格缩到 320×180 仍足以看清主体/景别/运镜；反过来长镜头里细微的表演与光影变化
// 需要高分辨率逐镜看，硬拼宫格反而丢质量，所以稀疏时保留逐镜模式。

/** 宫格单格尺寸：原逐帧是 640×360，缩到一半线性尺寸（1/4 像素）。 */
const GRID_TILE_W = 320
const GRID_TILE_H = 180
/** 平均镜头 ≥ 8s 视为稀疏/长镜头，保留逐镜两帧的较高画质。 */
const SPARSE_AVG_SHOT_SEC = 8
/** 平均镜头 ≥ 4s：轻量宫格 3×2 = 6 格，一次 3 个镜头。 */
const LIGHT_AVG_SHOT_SEC = 4
/** 平均镜头 ≥ 2s：标准宫格 4×2 = 8 格，一次 4 个镜头；更短则用 4×3 = 12 格 / 6 镜。 */
const MEDIUM_AVG_SHOT_SEC = 2
/** 镜头数 ≤ 4 时本来最多只要 8 张图，逐镜保留画质更划算。 */
const GRID_MIN_SCENES = 5

/** 一个格子在清单里的角色：镜内前段 / 镜内后段 / 全片概览。 */
export type GridCellPart = 'head' | 'tail' | 'overview'

/** 宫格清单里的一格（1 起编号，行优先：从左到右、从上到下）。 */
export interface GridCellRef {
  /** 第几格（1 起）。 */
  cell: number
  /** 该格画面的时间码（秒）。 */
  t: number
  /** 对应镜头号（1 起）；概览格填该时刻所处镜头，未知为 0。 */
  sceneIndex: number
  part: GridCellPart
}

/** 宫格排布方案：`chooseGridPlan` 的返回值，纯函数可测。 */
export interface GridPlan {
  mode: 'per-scene' | 'grid'
  /** 宫格列数；per-scene 模式为 0。 */
  cols: number
  /** 宫格行数；per-scene 模式为 0。 */
  rows: number
  /** 每张拼图的总格数 = cols × rows（per-scene 为 0）。 */
  cellsPerSheet: number
  /** 一次视觉调用覆盖的镜头数（per-scene 为 1）。 */
  scenesPerCall: number
  /** 每镜送入视觉模型的帧数（两种模式都保留 2：前段 + 后段）。 */
  framesPerScene: number
  /** 单格渲染尺寸。 */
  tileWidth: number
  tileHeight: number
  /** 切点密度（镜头/秒）；时长未知为 0。 */
  cutsPerSec: number
}

/**
 * 按镜头数与时长选出宫格方案。
 *
 * 档位规则（为什么这么定见函数上方说明）：
 *  - 镜头 ≤ 4：逐镜（`per-scene`），成本本来就低，不牺牲画质；
 *  - 平均镜头 ≥ 8s（切点稀疏）：逐镜，长镜头里前后段差异需要看细节；
 *  - 平均镜头 4–8s：3×2（6 格 / 3 镜每调）；镜头已经较短，拼图收益明显；
 *  - 平均镜头 2–4s：4×2（8 格 / 4 镜每调）；
 *  - 平均镜头 < 2s（切点很密）：4×3（12 格 / 6 镜每调），单镜只保留前后两格。
 *
 * 取整规则：每镜固定 2 帧，所以 `scenesPerCall = cellsPerSheet / cellsPerSheet 所需` 必须整除，
 * 三档格子数（6/8/12）都是偶数且分别整除 2 → 3/4/6 镜，**每一格都对应真实帧**，不留空格。
 * 时长为 0/非法（理论上 analyzeVideo 会先拒绝）时按镜头数兜底分档，避免除零。
 *
 * @param sceneCount - 镜头数（会被向下取整并限制为非负）。
 * @param durationSec - 视频总时长（秒）。
 */
export function chooseGridPlan(sceneCount: number, durationSec: number): GridPlan {
  const count = Number.isFinite(sceneCount) ? Math.max(0, Math.floor(sceneCount)) : 0
  const duration = Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0
  const cutsPerSec = duration > 0 ? Number((count / duration).toFixed(3)) : 0

  const perScene = (): GridPlan => ({
    mode: 'per-scene', cols: 0, rows: 0, cellsPerSheet: 0,
    scenesPerCall: 1, framesPerScene: 2,
    tileWidth: GRID_TILE_W, tileHeight: GRID_TILE_H, cutsPerSec,
  })

  if (count < GRID_MIN_SCENES) return perScene()

  let cols: number
  let rows: number
  if (duration <= 0) {
    // 时长未知只能按镜头数兜底：越多的镜头默认越密，不因此回退到逐镜。
    if (count <= 8) { cols = 3; rows = 2 }
    else if (count <= 16) { cols = 4; rows = 2 }
    else { cols = 4; rows = 3 }
  } else {
    const avgShot = duration / count
    if (avgShot >= SPARSE_AVG_SHOT_SEC) return perScene()
    if (avgShot >= LIGHT_AVG_SHOT_SEC) { cols = 3; rows = 2 }
    else if (avgShot >= MEDIUM_AVG_SHOT_SEC) { cols = 4; rows = 2 }
    else { cols = 4; rows = 3 }
  }

  const cellsPerSheet = cols * rows
  return {
    mode: 'grid',
    cols,
    rows,
    cellsPerSheet,
    // 每镜 2 帧；三档格子数都能被 2 整除，所以一次覆盖的镜头数是整数、没有空格子。
    scenesPerCall: cellsPerSheet / 2,
    framesPerScene: 2,
    tileWidth: GRID_TILE_W,
    tileHeight: GRID_TILE_H,
    cutsPerSec,
  }
}

/**
 * 在整段时长上等间距取 count 个时间点（每段中点，避免正好落在切点边界上）。
 * 全片概览宫格用：不看切点，均匀覆盖整段视频。
 */
export function evenSampleTimes(durationSec: number, count: number): number[] {
  const duration = Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  if (duration <= 0 || n === 0) return []
  return Array.from({ length: n }, (_, i) => {
    const raw = ((i + 0.5) / n) * duration
    return Number(Math.min(Math.max(0, raw), Math.max(0, duration - 0.05)).toFixed(3))
  })
}

// ─── 1. 时长与切点 ─────────────────────────────────────────────────────────

/** 取视频时长；ffprobe 不可用时退回解析 ffmpeg 的 stderr。 */
export async function probeDurationSec(videoPath: string): Promise<number> {
  const ffprobe = await resolveFfprobe()
  if (ffprobe !== null) {
    const value = await new Promise<number>((resolve) => {
      execFile(
        ffprobe,
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
        { timeout: 30_000 },
        (err: Error | null, stdout: string) => {
          if (err !== null) { resolve(0); return }
          const n = Number(String(stdout).trim())
          resolve(Number.isFinite(n) && n > 0 ? n : 0)
        },
      )
    })
    if (value > 0) return value
  }
  const res = await ffmpeg(['-i', videoPath], 30_000)
  const m = /Duration:\s*(\d+):(\d+):(\d+\.?\d*)/.exec(res.stderr)
  return m === null ? 0 : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

/**
 * 用 ffmpeg 的 scene 滤镜找真实镜头切点。
 *
 * `select='gt(scene,THRESHOLD)'` 会把"画面变化超过阈值"的帧选出来，
 * `showinfo` 把它打印到 stderr —— 这就是真实切点，不是等分。
 *
 * @param videoPath - 本地视频路径。
 * @param threshold - 变化阈值，默认 0.32。
 * @returns 切点秒数（升序，不含 0）。
 */
export async function detectSceneCuts(videoPath: string, threshold = SCENE_THRESHOLD): Promise<number[]> {
  const res = await ffmpeg([
    '-i', videoPath,
    '-filter:v', `select='gt(scene,${threshold})',showinfo`,
    '-an', '-f', 'null', '-',
  ], 180_000)
  const cuts: number[] = []
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(res.stderr)) !== null) {
    const t = Number(m[1])
    if (Number.isFinite(t) && t > 0) cuts.push(t)
  }
  return dedupeSorted(cuts)
}

/** 排序去重（相邻小于 0.3s 视为同一切点）。 */
function dedupeSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > 0.3) out.push(v)
  }
  return out
}

/**
 * 把切点整理成 `[start, end)` 镜头区间。
 *
 * 过短碎片并入前一镜；没有切点时按均分兜底（并如实标注 segmentation='even'）。
 */
export function buildScenes(cuts: number[], durationSec: number): { scenes: Array<{ start: number; end: number }>; mode: 'scene-cut' | 'even' } {
  if (durationSec <= 0) return { scenes: [], mode: 'even' }
  const bounds = [0, ...cuts.filter(t => t < durationSec - 0.2), durationSec]
  const segments: Array<{ start: number; end: number }> = []
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i]
    const end = bounds[i + 1]
    if (end - start < MIN_SCENE_SEC && segments.length > 0) {
      segments[segments.length - 1].end = end
    } else {
      segments.push({ start, end })
    }
  }
  if (segments.length <= 1) {
    // 没有可用的切点：均分成便于理解的若干段
    const count = Math.max(1, Math.min(MAX_SCENES, Math.ceil(durationSec / 4)))
    const step = durationSec / count
    return {
      scenes: Array.from({ length: count }, (_, i) => ({ start: i * step, end: Math.min(durationSec, (i + 1) * step) })),
      mode: 'even',
    }
  }
  return { scenes: segments.slice(0, MAX_SCENES), mode: 'scene-cut' }
}

// ─── 2. 抽帧与音频 ─────────────────────────────────────────────────────────

/** 抽单帧（缩放到 640 宽，质量 4），返回 data URL；失败返回空串。 */
async function grabFrame(videoPath: string, atSec: number, dir: string, tag: string): Promise<string> {
  const out = join(dir, `${tag}.jpg`)
  const res = await ffmpeg([
    '-y', '-ss', atSec.toFixed(3), '-i', videoPath,
    '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out,
  ], 60_000)
  if (!res.ok) return ''
  try {
    const buf = await readFile(out)
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch {
    return ''
  }
}

/**
 * 把多个时间点的帧用 ffmpeg 拼成一张宫格图（contact sheet）。
 *
 * 一次 ffmpeg 调用完成：每个时间点作为一路 `-ss` 输入 → `trim` 取该路首帧 →
 * 用 `scale`+`pad` 等比缩放进固定 320×180 格（黑边不拉伸，竖屏视频也不会变形）→
 * `concat` 成连续帧序列 → `tile=cols×rows` 拼成一张图。**不依赖 drawtext/字体**，
 * 格子与时间码的对应关系由文本清单给出。
 *
 * 任意一路失败/输入数量与期望不符都会返回空串，由调用方降级回逐帧路径。
 *
 * @param times - 按「从左到右、从上到下」排列的时间点（长度应等于 cols*rows）。
 * @returns `data:image/jpeg;base64,...`，失败返回空串。
 */
async function grabSheet(
  videoPath: string,
  times: number[],
  dir: string,
  tag: string,
  cols: number,
  rows: number,
): Promise<string> {
  if (times.length === 0 || cols <= 0 || rows <= 0 || times.length !== cols * rows) return ''
  const out = join(dir, `${tag}.jpg`)
  const args: string[] = ['-y']
  for (const t of times) {
    args.push('-ss', Math.max(0, t).toFixed(3), '-i', videoPath)
  }
  const tileFilter = (index: number): string =>
    `[${index}:v]trim=end_frame=1,setpts=PTS-STARTPTS,` +
    `scale=${GRID_TILE_W}:${GRID_TILE_H}:force_original_aspect_ratio=decrease,` +
    `pad=${GRID_TILE_W}:${GRID_TILE_H}:(ow-iw)/2:(oh-ih)/2:color=black[v${index}]`
  const filters = times.map((_, i) => tileFilter(i)).join(';')
  const labels = times.map((_, i) => `[v${i}]`).join('')
  const filter = `${filters};${labels}concat=n=${times.length}:v=1:a=0,tile=${cols}x${rows}[out]`
  args.push('-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '3', out)
  const res = await ffmpeg(args, 120_000)
  if (!res.ok) return ''
  try {
    const buf = await readFile(out)
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch {
    return ''
  }
}

/** 抽一段音频并转成 16k 单声道 WAV（ASR 的输入格式）。 */
async function grabAudioWav(videoPath: string, dir: string): Promise<Uint8Array | null> {
  const out = join(dir, 'audio.wav')
  const res = await ffmpeg([
    '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', out,
  ], 180_000)
  if (!res.ok) return null
  try {
    return await readFile(out)
  } catch {
    return null
  }
}

// ─── 3. 视觉分析 ───────────────────────────────────────────────────────────

/** 从模型回复里抠 JSON（容忍 ```json 包裹与前后废话）。 */
export function extractJson<T>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidate = fenced !== null ? fenced[1] : text
  const start = candidate.search(/[[{]/)
  if (start < 0) return null
  const slice = candidate.slice(start)
  for (let end = slice.length; end > 0; end--) {
    const chunk = slice.slice(0, end)
    try {
      return JSON.parse(chunk) as T
    } catch { /* 继续缩短 */ }
  }
  return null
}

/** 阶段一：全片首帧 + 台词 → 宏观理解。 */
export async function analyzeDigest(
  frames: FrameRef[],
  transcript: string,
  callVision: VisionCaller,
): Promise<VideoDigest> {
  const system =
    '你是资深影视剪辑分析师。用户给你一段视频的关键帧（按时间顺序）和它的台词转写。\n' +
    '请输出**严格 JSON**（不要 markdown 代码块、不要解释），字段：\n' +
    '{"summary":"一句话概括整段视频","characters":["人物/角色外观要点"],"settings":["场景与环境"],"pacing":"剪辑节奏（快/慢、平均镜头长度感受）","style":"影调与整体风格"}\n' +
    '要求：只写你能从画面/台词里确认的内容；不确定就留空数组或空串，不要编造。'

  const user = [
    { type: 'text', text: `共 ${frames.length} 帧，台词转写如下：\n${transcript === '' ? '（无台词数据）' : transcript}` },
    ...frames.slice(0, 12).map(f => ({ type: 'image_url', image_url: { url: f.url } })),
  ]

  const raw = await callVision([
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], { maxTokens: 800 })

  const parsed = extractJson<Partial<VideoDigest>>(raw)
  return {
    summary: String(parsed?.summary ?? '').trim(),
    characters: Array.isArray(parsed?.characters) ? parsed.characters.map(String).slice(0, 8) : [],
    settings: Array.isArray(parsed?.settings) ? parsed.settings.map(String).slice(0, 8) : [],
    pacing: String(parsed?.pacing ?? '').trim(),
    style: String(parsed?.style ?? '').trim(),
  }
}

/** 阶段二：逐镜两帧 + 该镜台词 → 单镜结构化结果。 */
export async function analyzeScene(
  index: number,
  start: number,
  end: number,
  headFrame: string,
  tailFrame: string,
  dialogue: string,
  callVision: VisionCaller,
): Promise<Omit<SceneAnalysis, 'index' | 'start' | 'end' | 'frames'>> {
  const system =
    '你是资深分镜师。用户给你同一个镜头的**前段与后段两张画面**，以及该镜的台词转写。\n' +
    '输出**严格 JSON**（不要 markdown、不要解释），字段：\n' +
    '{"description":"这一镜发生了什么（主体+动作+环境）","prompt":"可直接用于视频生成的完整画面提示词（主体+动作+场景+运镜+光线+色彩+风格）","shotSize":"景别（特写/近景/中景/全景/远景）","camera":"运镜（固定/摇/移/推/拉/跟随/手持）","mood":"情绪基调","speaker":"说话人（能从台词判断时填，否则空串）"}\n' +
    '要求：以画面为准；台词只用来判断说话人与语气，不要拿台词去编画面。'

  const user = [
    { type: 'text', text: `第 ${index} 镜（${start.toFixed(1)}s–${end.toFixed(1)}s）。台词：${dialogue === '' ? '（无）' : dialogue}` },
    { type: 'text', text: '前段画面：' },
    { type: 'image_url', image_url: { url: headFrame } },
    ...(tailFrame === '' ? [] : [{ type: 'text', text: '后段画面：' }, { type: 'image_url', image_url: { url: tailFrame } }]),
  ]

  const raw = await callVision([
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], { maxTokens: 700 })

  const parsed = extractJson<Record<string, unknown>>(raw)
  return {
    description: String(parsed?.description ?? '').trim(),
    prompt: String(parsed?.prompt ?? '').trim(),
    shotSize: String(parsed?.shotSize ?? '').trim(),
    camera: String(parsed?.camera ?? '').trim(),
    mood: String(parsed?.mood ?? '').trim(),
    dialogue,
    speaker: String(parsed?.speaker ?? '').trim(),
  }
}

/** 单镜结构化字段（不含由程序填写的 index/start/end/frames）。 */
export type SceneShotFields = Omit<SceneAnalysis, 'index' | 'start' | 'end' | 'frames'>

/** 把模型返回的一条镜头对象归一成 SceneShotFields；缺字段/非对象都不抛错。 */
function shotFromJson(raw: unknown, dialogue: string): SceneShotFields {
  const item = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    description: String(item.description ?? '').trim(),
    prompt: String(item.prompt ?? '').trim(),
    shotSize: String(item.shotSize ?? '').trim(),
    camera: String(item.camera ?? '').trim(),
    mood: String(item.mood ?? '').trim(),
    dialogue,
    speaker: String(item.speaker ?? '').trim(),
  }
}

/** 格子的中文标签（前段/后段/概览）。 */
function gridCellLabel(part: GridCellPart): string {
  return part === 'head' ? '前段' : part === 'tail' ? '后段' : '全片概览'
}

/**
 * 阶段一（宫格版）：一张全片概览宫格 + 格子时间码清单 + 台词 → 宏观理解。
 *
 * 与 `analyzeDigest` 输出同构、prompt 字段口径相同，只是把最多 12 张独立图片压成 1 张，
 * 让模型按清单里的 `t=xx.xxs` 把格子映射回画面时间。
 */
export async function analyzeDigestSheet(
  sheetUrl: string,
  cells: GridCellRef[],
  transcript: string,
  callVision: VisionCaller,
  cols: number,
  rows: number,
): Promise<VideoDigest> {
  const system =
    '你是资深影视剪辑分析师。用户给你一张**宫格拼图（contact sheet）**和它的格子时间码清单（按从左到右、从上到下编号），' +
    '以及整段视频的台词转写。宫格是整段视频按时间均匀采样的若干帧。\n' +
    '请输出**严格 JSON**（不要 markdown 代码块、不要解释），字段：\n' +
    '{"summary":"一句话概括整段视频","characters":["人物/角色外观要点"],"settings":["场景与环境"],"pacing":"剪辑节奏（快/慢、平均镜头长度感受）","style":"影调与整体风格"}\n' +
    '要求：只写你能从画面/台词里确认的内容；不确定就留空数组或空串，不要编造。'

  const manifest = cells
    .map(c => `第 ${c.cell} 格 t=${c.t.toFixed(2)}s，对应镜头 ${c.sceneIndex === 0 ? '—' : c.sceneIndex}（${gridCellLabel(c.part)}）`)
    .join('\n')
  const user = [
    {
      type: 'text',
      text:
        `拼图 ${cols} 列 × ${rows} 行，共 ${cells.length} 格（行优先：从左到右、从上到下）。\n` +
        `格子清单：\n${manifest}\n` +
        `台词转写如下：\n${transcript === '' ? '（无台词数据）' : transcript}`,
    },
    { type: 'image_url', image_url: { url: sheetUrl } },
  ]

  const raw = await callVision([
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], { maxTokens: 800 })

  const parsed = extractJson<Partial<VideoDigest>>(raw)
  return {
    summary: String(parsed?.summary ?? '').trim(),
    characters: Array.isArray(parsed?.characters) ? parsed.characters.map(String).slice(0, 8) : [],
    settings: Array.isArray(parsed?.settings) ? parsed.settings.map(String).slice(0, 8) : [],
    pacing: String(parsed?.pacing ?? '').trim(),
    style: String(parsed?.style ?? '').trim(),
  }
}

/** 一次宫格调用覆盖的镜头（带时间点，供清单与结果组装共用）。 */
export interface GridSceneInput {
  index: number
  start: number
  end: number
  headT: number
  tailT: number
}

/**
 * 阶段二（宫格版）：一次调用覆盖多个镜头，每镜在拼图上连续占 2 格（前段/后段）。
 *
 * 文本里逐格列出 `第 N 格 t=xx.xxs，对应镜头 i 前段/后段`，保证模型能把格子映射回镜头；
 * 要求模型按镜头输出 JSON 数组，解析时优先按 `index` 对齐，缺项再按位置兜底，
 * 缺字段的镜头填空串——宁可信息少，也不把别的镜头画面挪过来或瞎编。
 *
 * @returns 与 `scenes` 等长、顺序一致的镜头字段数组。
 */
export async function analyzeSceneBatch(
  scenes: GridSceneInput[],
  sheetUrl: string,
  dialogue: string,
  callVision: VisionCaller,
  cols: number,
  rows: number,
): Promise<SceneShotFields[]> {
  if (scenes.length === 0) return []
  const system =
    '你是资深分镜师。用户给你一张**多镜头宫格拼图（contact sheet）**和带时间码的格子清单。\n' +
    '拼图按从左到右、从上到下排列，格子编号从 1 开始；每个镜头连续占 2 格：先「前段」（镜内 1/3 处），再「后段」（镜内 2/3 处）。\n' +
    '请按镜头逐条输出**严格 JSON 数组**（不要 markdown、不要解释），每个镜头一个对象，字段：\n' +
    '[{"index":1,"description":"这一镜发生了什么（主体+动作+环境）","prompt":"可直接用于视频生成的完整画面提示词（主体+动作+场景+运镜+光线+色彩+风格）","shotSize":"景别（特写/近景/中景/全景/远景）","camera":"运镜（固定/摇/移/推/拉/跟随/手持）","mood":"情绪基调","speaker":"说话人（能从台词判断时填，否则空串）"}]\n' +
    '要求：每镜只根据清单里属于它的格子判断，不要把不同镜头的画面混在一起；台词只用来判断说话人与语气，不要拿台词去编画面；' +
    '输出条数与清单里的镜头数一致，index 用清单里的镜头号。'

  const cells: GridCellRef[] = []
  const lines: string[] = []
  let cellNo = 1
  for (const scene of scenes) {
    for (const [part, t] of [['head', scene.headT], ['tail', scene.tailT]] as Array<['head' | 'tail', number]>) {
      cells.push({ cell: cellNo, t, sceneIndex: scene.index, part })
      lines.push(
        `第 ${cellNo} 格 t=${t.toFixed(2)}s，对应镜头 ${scene.index} ${gridCellLabel(part)}` +
        `（镜头 ${scene.index}：${scene.start.toFixed(1)}s–${scene.end.toFixed(1)}s）`,
      )
      cellNo++
    }
  }
  const user = [
    {
      type: 'text',
      text:
        `本次共 ${scenes.length} 个镜头、${cells.length} 格；拼图 ${cols} 列 × ${rows} 行，按从左到右、从上到下编号。\n` +
        `格子清单：\n${lines.join('\n')}\n` +
        `台词转写（仅用于判断说话人与语气）：${dialogue === '' ? '（无）' : dialogue}`,
    },
    { type: 'image_url', image_url: { url: sheetUrl } },
  ]

  const raw = await callVision([
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], { maxTokens: Math.max(700, Math.min(2400, 420 * scenes.length)) })

  const parsed = extractJson<unknown>(raw)
  let items: unknown[] = []
  if (Array.isArray(parsed)) {
    items = parsed
  } else if (parsed !== null && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    const list = obj.scenes ?? obj.results ?? obj.items
    if (Array.isArray(list)) items = list
  }
  return scenes.map((scene, i) => {
    const matched = items.find(item =>
      item !== null && typeof item === 'object' && Number((item as Record<string, unknown>).index) === scene.index)
    return shotFromJson(matched ?? items[i], dialogue)
  })
}

// ─── 4. 编排 ───────────────────────────────────────────────────────────────

export interface AnalyzeOptions {
  videoPath: string
  callVision: VisionCaller
  /** ASR；不可用时传 undefined，结果会标 hasSpeech=false。 */
  callSpeech?: SpeechCaller
  /** 进度回调（阶段 + 百分比）。 */
  onProgress?: (message: string, percent: number) => void
}

/**
 * 完整反推：切点 → 抽帧 → ASR → 两阶段视觉 → 组装。
 *
 * @param options - 输入视频、视觉/语音调用器与进度回调。
 * @returns 结构化结果；降级情况写在 `warnings` 里，绝不静默编造。
 */
export async function analyzeVideo(options: AnalyzeOptions): Promise<VideoAnalysis> {
  const { videoPath, callVision, callSpeech, onProgress } = options
  const warnings: string[] = []
  const dir = await mkdtemp(join(tmpdir(), 'vp-analyze-'))

  try {
    onProgress?.('读取时长…', 5)
    const durationSec = await probeDurationSec(videoPath)
    if (durationSec <= 0) throw new Error('无法读取视频时长，文件可能不是有效视频')

    onProgress?.('检测镜头切点…', 15)
    const cuts = await detectSceneCuts(videoPath)
    const { scenes: bounds, mode } = buildScenes(cuts, durationSec)
    if (mode === 'even') warnings.push('未检测到明显切点，按等分处理（画面可能跨镜）')

    // 每镜取 1/3 与 2/3 两处的时间点；逐镜与宫格两种模式共用这份映射，
    // 所以结果里的 scenes[].frames 字段不会因走宫格而变化。
    const timings = bounds.map(({ start, end }, i) => ({
      index: i + 1,
      start,
      end,
      headT: start + (end - start) / 3,
      tailT: start + ((end - start) * 2) / 3,
    }))
    const plan = chooseGridPlan(timings.length, durationSec)

    // 逐镜模式是刻意保留的高画质路径（镜头少或切点稀疏），也如实告知本次未用宫格。
    if (plan.mode === 'per-scene') {
      warnings.push(
        timings.length < GRID_MIN_SCENES
          ? `镜头数较少（${timings.length} 个），采用逐镜两帧模式（未使用宫格）`
          : '平均镜头较长（切点稀疏），采用逐镜两帧模式（未使用宫格）',
      )
    }

    // 宫格模式：先把一批镜头（每镜 2 帧）拼成一张图；任一张失败就整体降级回逐帧，
    // 不在「一半宫格一半逐帧」的混合状态下产生难解释的 warnings。
    interface SheetBatch {
      scenes: GridSceneInput[]
      cells: GridCellRef[]
      url: string
    }
    let useGrid = plan.mode === 'grid'
    let sheetBatches: SheetBatch[] = []
    let digestSheetUrl = ''
    let digestTimes: number[] = []
    if (useGrid) {
      onProgress?.('抽取关键帧并拼宫格…', 30)
      const expectedBatches = Math.ceil(timings.length / plan.scenesPerCall)
      const built: SheetBatch[] = []
      for (let offset = 0; offset < timings.length; offset += plan.scenesPerCall) {
        const chunk = timings.slice(offset, offset + plan.scenesPerCall)
        const times: number[] = []
        const cells: GridCellRef[] = []
        let cellNo = 1
        for (const scene of chunk) {
          times.push(scene.headT, scene.tailT)
          cells.push({ cell: cellNo++, t: scene.headT, sceneIndex: scene.index, part: 'head' })
          cells.push({ cell: cellNo++, t: scene.tailT, sceneIndex: scene.index, part: 'tail' })
        }
        const url = await grabSheet(videoPath, times, dir, `sheet-${built.length}`, plan.cols, plan.rows)
        if (url === '') break
        built.push({ scenes: chunk, cells, url })
      }
      if (built.length !== expectedBatches) {
        useGrid = false
        warnings.push('宫格拼接失败（ffmpeg tile），已退回逐镜抽帧两帧模式')
      } else {
        sheetBatches = built
        digestTimes = evenSampleTimes(durationSec, plan.cellsPerSheet)
        digestSheetUrl = await grabSheet(videoPath, digestTimes, dir, 'digest-sheet', plan.cols, plan.rows)
        if (digestSheetUrl === '') warnings.push('全片概览宫格拼接失败，概览退回逐帧输入')
      }
    }

    // 逐帧路径（也是宫格失败时的降级路径）：每镜 2 张独立图。
    let frameSets: Array<{ head: string; tail: string; headT: number; tailT: number }> = []
    let firstFrames: FrameRef[] = []
    if (!useGrid) {
      onProgress?.('抽取关键帧…', 30)
      for (let i = 0; i < timings.length; i++) {
        const { headT, tailT } = timings[i]
        const head = await grabFrame(videoPath, headT, dir, `s${i}-head`)
        const tail = await grabFrame(videoPath, tailT, dir, `s${i}-tail`)
        frameSets.push({ head, tail, headT, tailT })
      }
      firstFrames = frameSets
        .map((f, i) => ({ t: bounds[i].start, url: f.head }))
        .filter(f => f.url !== '')
      if (firstFrames.length === 0) throw new Error('抽帧失败：无法从该视频读出任何画面')
      const missingFrames = frameSets.reduce((sum, f) => sum + (f.head === '' ? 1 : 0) + (f.tail === '' ? 1 : 0), 0)
      if (missingFrames > 0) warnings.push(`逐帧抽取有 ${missingFrames} 帧失败，缺失画面已跳过`)
    }

    // ASR（可选）
    let transcript = ''
    let hasSpeech = false
    if (callSpeech !== undefined) {
      onProgress?.('转写台词…', 45)
      const wav = await grabAudioWav(videoPath, dir)
      if (wav === null) {
        warnings.push('音轨提取失败（可能无音轨），未做台词转写')
      } else {
        try {
          transcript = (await callSpeech(wav)).trim()
          hasSpeech = transcript !== ''
          if (!hasSpeech) warnings.push('ASR 未识别到有效台词')
        } catch (error) {
          warnings.push(`ASR 失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } else {
      warnings.push('宿主未提供语音识别服务，本次没有台词数据')
    }

    // 阶段一
    onProgress?.('整体理解…', 55)
    let digest: VideoDigest
    if (useGrid && digestSheetUrl !== '') {
      const cells: GridCellRef[] = digestTimes.map((t, i) => ({
        cell: i + 1,
        t,
        sceneIndex: sceneIndexAt(t, bounds),
        part: 'overview',
      }))
      digest = await analyzeDigestSheet(digestSheetUrl, cells, transcript, callVision, plan.cols, plan.rows)
    } else {
      // 宫格路径下概览拼图失败：先尝试逐帧抽首帧（最多 12 张，与旧版 slice(0,12) 一致）。
      if (useGrid && firstFrames.length === 0) {
        for (let i = 0; i < Math.min(timings.length, 12); i++) {
          const url = await grabFrame(videoPath, timings[i].headT, dir, `d${i}`)
          if (url !== '') firstFrames.push({ t: timings[i].start, url })
        }
      }
      if (firstFrames.length === 0) {
        // 连首帧都抽不出：退而用第一张镜头宫格做整体概览（画面已在手里，不再依赖抽帧）。
        const fallback = sheetBatches[0]
        digest = await analyzeDigestSheet(
          fallback.url, fallback.cells, transcript, callVision, plan.cols, plan.rows,
        )
      } else {
        digest = await analyzeDigest(firstFrames, transcript, callVision)
      }
    }

    // 阶段二
    const scenes: SceneAnalysis[] = []
    const sceneDialogue = hasSpeech ? transcript : ''
    if (useGrid) {
      for (let b = 0; b < sheetBatches.length; b++) {
        const batch = sheetBatches[b]
        const first = batch.scenes[0].index
        const last = batch.scenes[batch.scenes.length - 1].index
        onProgress?.(
          `分析第 ${first}–${last}/${timings.length} 镜（宫格 ${b + 1}/${sheetBatches.length}）…`,
          55 + Math.round((b / sheetBatches.length) * 40),
        )
        const shots = await analyzeSceneBatch(
          batch.scenes, batch.url, sceneDialogue, callVision, plan.cols, plan.rows,
        )
        for (let k = 0; k < batch.scenes.length; k++) {
          const s = batch.scenes[k]
          scenes.push({
            index: s.index,
            start: Number(s.start.toFixed(2)),
            end: Number(s.end.toFixed(2)),
            frames: [Number(s.headT.toFixed(2)), Number(s.tailT.toFixed(2))],
            ...shots[k],
          })
        }
      }
    } else {
      for (let i = 0; i < bounds.length; i++) {
        const { start, end } = bounds[i]
        const frames = frameSets[i]
        onProgress?.(`分析第 ${i + 1}/${bounds.length} 镜…`, 55 + Math.round((i / bounds.length) * 40))
        const shot = await analyzeScene(
          i + 1, start, end, frames.head, frames.tail,
          sceneDialogue,
          callVision,
        )
        scenes.push({
          index: i + 1,
          start: Number(start.toFixed(2)),
          end: Number(end.toFixed(2)),
          frames: [Number(frames.headT.toFixed(2)), Number(frames.tailT.toFixed(2))],
          ...shot,
        })
      }
    }

    onProgress?.('整理结果…', 98)
    return { durationSec, segmentation: mode, digest, scenes, transcript, hasSpeech, warnings }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** 时刻 t 落在哪个镜头（1 起）；不在任何区间时归到最后一个镜头。 */
function sceneIndexAt(t: number, bounds: Array<{ start: number; end: number }>): number {
  for (let i = 0; i < bounds.length; i++) {
    if (t >= bounds[i].start && t < bounds[i].end) return i + 1
  }
  return bounds.length
}

/** 把分析结果导出成可打印 HTML（墨影 report 模块的等价物）。 */
export function analysisToHtml(analysis: VideoAnalysis, title: string): string {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const rows = analysis.scenes.map(scene => `
      <tr>
        <td>${scene.index}</td>
        <td>${scene.start.toFixed(1)}–${scene.end.toFixed(1)}s</td>
        <td>${esc(scene.shotSize)}</td>
        <td>${esc(scene.camera)}</td>
        <td>${esc(scene.description)}</td>
        <td>${esc(scene.dialogue)}${scene.speaker === '' ? '' : `（${esc(scene.speaker)}）`}</td>
        <td>${esc(scene.prompt)}</td>
      </tr>`).join('')

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
 body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;margin:32px;color:#111}
 h1{font-size:20px;margin:0 0 6px} .meta{color:#666;font-size:12px;margin-bottom:20px}
 table{border-collapse:collapse;width:100%;font-size:13px}
 th,td{border:1px solid #ddd;padding:8px;vertical-align:top;text-align:left}
 th{background:#f6f6f8;font-weight:600} tr:nth-child(even) td{background:#fafafa}
 .digest{margin:16px 0 24px;padding:12px 14px;border:1px solid #e5e5ea;border-radius:8px;background:#fbfbfd;font-size:13px;line-height:1.7}
 @media print{body{margin:12mm}}
</style></head><body>
<h1>${esc(title)}</h1>
<div class="meta">时长 ${analysis.durationSec.toFixed(1)}s · ${analysis.scenes.length} 个镜头 · 切点方式：${analysis.segmentation === 'scene-cut' ? '真实检测' : '等分兜底'}${analysis.warnings.length > 0 ? ' · ' + esc(analysis.warnings.join('；')) : ''}</div>
<div class="digest"><b>整体理解</b><br>${esc(analysis.digest.summary)}<br>
人物：${esc(analysis.digest.characters.join('、') || '—')}<br>
场景：${esc(analysis.digest.settings.join('、') || '—')}<br>
节奏：${esc(analysis.digest.pacing || '—')}　风格：${esc(analysis.digest.style || '—')}</div>
<table><thead><tr><th>#</th><th>时间</th><th>景别</th><th>运镜</th><th>画面</th><th>台词</th><th>生成提示词</th></tr></thead>
<tbody>${rows}</tbody></table>
</body></html>`
}
