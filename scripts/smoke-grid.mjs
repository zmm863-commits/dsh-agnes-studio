/**
 * 视频理解「切点密度自适应宫格」冒烟测试。
 *
 * 覆盖两层：
 *   A. 纯函数（chooseGridPlan / evenSampleTimes）：档位边界、格子数充足性、
 *      以及相对旧逐帧方案的图片/调用数确实下降；
 *   B. 真实 ffmpeg 集成：生成多切点短视频，用 mock VisionCaller 跑 analyzeVideo，
 *      断言走宫格路径时每张拼图的尺寸/图片数、每次调用的时间码清单、
 *      结果 scenes 结构完整；再跑一个低密度短视频确认逐镜路径保持不变。
 *
 * 风格对齐 scripts/smoke-host.mjs（check(label, ok, detail)）。
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

const finish = () => {
  console.log('')
  if (failures.length > 0) {
    console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    process.exit(1)
  }
  console.log('All checks passed.')
}

console.log('dsh-agnes-studio video grid smoke test\n')

let mod
try {
  mod = await import(pathToFileURL(join(root, 'lib', 'index.js')).href)
} catch (error) {
  console.error('  ❌ host bundle failed to import:', error.message)
  process.exit(1)
}
check('host bundle exports analyzeVideo', typeof mod.analyzeVideo === 'function')
check('host bundle exports chooseGridPlan', typeof mod.chooseGridPlan === 'function')
check('host bundle exports evenSampleTimes', typeof mod.evenSampleTimes === 'function')
if (typeof mod.analyzeVideo !== 'function' || typeof mod.chooseGridPlan !== 'function' || typeof mod.evenSampleTimes !== 'function') {
  finish()
}

const { analyzeVideo, chooseGridPlan, evenSampleTimes } = mod

// ─── A. 纯函数：档位边界 ───────────────────────────────────────────────────
console.log('\n[1] chooseGridPlan 档位与边界')
for (const n of [0, 1, 2, 3, 4]) {
  const p = chooseGridPlan(n, 20)
  check(`镜头 ${n} 走逐镜模式`, p.mode === 'per-scene' && p.scenesPerCall === 1 && p.framesPerScene === 2)
}
{
  // 5 个镜头、平均 ≥8s：长镜头/切点稀疏，保留逐镜
  const p = chooseGridPlan(5, 40)
  check('平均镜头 8s（稀疏）保留逐镜模式', p.mode === 'per-scene' && p.cellsPerSheet === 0)
  // 平均 4–8s：3×2 = 6 格 / 3 镜每调
  const pLight = chooseGridPlan(5, 30)
  check('平均镜头 6s 走轻量宫格 3×2', pLight.mode === 'grid' && pLight.cols === 3 && pLight.rows === 2 && pLight.cellsPerSheet === 6 && pLight.scenesPerCall === 3,
    JSON.stringify(pLight))
  // 正好 4s 属于轻量档
  const pEdge = chooseGridPlan(24, 24 * 4)
  check('平均镜头恰好 4s 是 3×2 档', pEdge.cols === 3 && pEdge.rows === 2 && pEdge.scenesPerCall === 3, JSON.stringify(pEdge))
  // 平均 2–4s：4×2 = 8 格 / 4 镜每调
  const pMed = chooseGridPlan(24, 24 * 2)
  check('平均镜头恰好 2s 是 4×2 档', pMed.cols === 4 && pMed.rows === 2 && pMed.cellsPerSheet === 8 && pMed.scenesPerCall === 4, JSON.stringify(pMed))
  // 平均 <2s：4×3 = 12 格 / 6 镜每调
  const pDense = chooseGridPlan(24, 24 * 2 - 0.1)
  check('平均镜头 <2s 是 4×3 档', pDense.cols === 4 && pDense.rows === 3 && pDense.cellsPerSheet === 12 && pDense.scenesPerCall === 6, JSON.stringify(pDense))
  check('切点密度 cutsPerSec = 镜头数/时长', Math.abs(pDense.cutsPerSec - 24 / (24 * 2 - 0.1)) < 0.001, String(pDense.cutsPerSec))
  // 时长未知兜底（不除零、不崩）
  check('时长 0 按镜头数兜底且不崩', chooseGridPlan(12, 0).mode === 'grid' && chooseGridPlan(0, 0).mode === 'per-scene')
  // 非法输入
  check('负/NaN 输入不崩', chooseGridPlan(-5, -1).mode === 'per-scene' && chooseGridPlan(Number.NaN, Number.NaN).mode === 'per-scene')
}

// 固定时长 30s，镜头越多（切点越密）→ 每张图格数、每调覆盖镜头数单调不降
{
  let prev = { cells: 0, scenesPerCall: 0 }
  let monotonic = true
  let detail = ''
  for (let n = 5; n <= 24; n++) {
    const p = chooseGridPlan(n, 30)
    if (p.cellsPerSheet < prev.cells || p.scenesPerCall < prev.scenesPerCall) {
      monotonic = false
      detail = `n=${n} plan=${JSON.stringify(p)} prev=${JSON.stringify(prev)}`
      break
    }
    prev = { cells: p.cellsPerSheet, scenesPerCall: p.scenesPerCall }
  }
  check('切点越密：每张图格数 / 每调覆盖镜头数单调不降', monotonic, detail)

  // 同一部 24 镜视频，时长越短（切点越密）→ 阶段二调用数不增
  let prevCalls = Infinity
  let callsMonotonic = true
  let callsDetail = ''
  for (const dur of [120, 60, 30, 15, 8]) {
    const p = chooseGridPlan(24, dur)
    const stageCalls = p.mode === 'grid' ? Math.ceil(24 / p.scenesPerCall) : 24
    if (stageCalls > prevCalls) {
      callsMonotonic = false
      callsDetail = `dur=${dur} plan=${JSON.stringify(p)} stageCalls=${stageCalls}`
      break
    }
    prevCalls = stageCalls
  }
  check('切点越密（时长越短）：阶段二调用数不增', callsMonotonic, callsDetail)
}

// 格子充足性：每镜 2 帧都能落进真实格子，无空格、无越界
{
  let ok = true
  let detail = ''
  for (let n = 5; n <= 24; n++) {
    for (const dur of [5, 10, 30, 60, 180]) {
      const p = chooseGridPlan(n, dur)
      if (p.mode !== 'grid') continue
      const need = p.scenesPerCall * p.framesPerScene
      if (p.cellsPerSheet < need || p.cellsPerSheet % p.framesPerScene !== 0 || p.cols * p.rows !== p.cellsPerSheet) {
        ok = false
        detail = `n=${n} dur=${dur} plan=${JSON.stringify(p)} need=${need}`
        break
      }
    }
    if (!ok) break
  }
  check('格子数充足且恰好装满（cells = scenesPerCall × 2 = cols × rows）', ok, detail)
}

// evenSampleTimes：均匀、递增、落在 [0, duration) 内
{
  const ts = evenSampleTimes(10, 6)
  const sorted = ts.every((t, i) => i === 0 || t > ts[i - 1])
  check('evenSampleTimes 返回 count 个递增时间点', ts.length === 6 && sorted, JSON.stringify(ts))
  check('evenSampleTimes 落在视频时长内', ts.every(t => t >= 0 && t < 10), JSON.stringify(ts))
  check('evenSampleTimes 非法输入返回空数组', evenSampleTimes(0, 6).length === 0 && evenSampleTimes(10, 0).length === 0)
}

// 旧方案 vs 新方案（旧：阶段一最多 12 张独立图 + 阶段二每镜 2 张/次调用）
console.log('\n[2] 旧逐帧方案 vs 新宫格方案（图片数 / 调用数）')
{
  let allReduced = true
  let detail = ''
  for (const [n, dur] of [[6, 9], [12, 18], [24, 30], [24, 60]]) {
    const p = chooseGridPlan(n, dur)
    // 旧方案：概览 min(N,12) 张 + 每镜 2 张；调用 1+N
    const oldImages = Math.min(n, 12) + 2 * n
    const oldCalls = 1 + n
    // 新方案：阶段二每张宫格 1 张图（1 次调用），阶段一概览宫格 1 张（1 次调用）
    const stageCalls = p.mode === 'grid' ? Math.ceil(n / p.scenesPerCall) : n
    const newImages = p.mode === 'grid' ? stageCalls + 1 : oldImages
    const newCalls = p.mode === 'grid' ? stageCalls + 1 : oldCalls
    const label = `N=${n} 时长=${dur}s plan=${p.mode}/${p.cellsPerSheet}格`
    console.log(`  · ${label}：旧 ${oldImages} 图 / ${oldCalls} 调 → 新 ${newImages} 图 / ${newCalls} 调`)
    if (p.mode !== 'grid' || newImages > oldImages / 2 || newCalls > oldCalls / 2) {
      allReduced = false
      detail = `${label}: new ${newImages}/${newCalls}, old ${oldImages}/${oldCalls}`
    }
  }
  check('走宫格时图片数与调用数均 ≤ 旧方案一半', allReduced, detail)
}

// ─── B. 真实 ffmpeg 集成 ───────────────────────────────────────────────────
console.log('\n[3] 真实 ffmpeg 集成：多切点视频走宫格路径')

const ffmpegBin = process.env.AGNES_FFMPEG || 'ffmpeg'
const ffVersion = spawnSync(ffmpegBin, ['-version'], { encoding: 'utf8' })
if (ffVersion.status !== 0) {
  check('ffmpeg 可用', false, `无法执行 ${ffmpegBin}: ${ffVersion.error?.message ?? ffVersion.stderr}`)
  finish()
}
check('ffmpeg 可用', true, (ffVersion.stdout || ffVersion.stderr).split('\n')[0])

const tmp = mkdtempSync(join(tmpdir(), 'smoke-grid-'))

/** 生成「多切点」视频：黑场/testsrc/彩条/白场/testsrc2/红场各 1.5s，硬切点可被 scene 滤镜检出。 */
function makeCutsVideo(out) {
  const args = [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x202020:s=320x240:d=1.5',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=1.5',
    '-f', 'lavfi', '-i', 'smptebars=size=320x240:duration=1.5',
    '-f', 'lavfi', '-i', 'color=c=0xffffff:s=320x240:d=1.5',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=1.5',
    '-f', 'lavfi', '-i', 'color=c=0xff0000:s=320x240:d=1.5',
    '-filter_complex',
    '[0:v][1:v][2:v][3:v][4:v][5:v]concat=n=6:v=1:a=0,format=yuv420p',
    '-r', '25', '-pix_fmt', 'yuv420p', out,
  ]
  const r = spawnSync(ffmpegBin, args, { encoding: 'utf8' })
  return r.status === 0 ? '' : (r.stderr || r.error?.message || 'ffmpeg failed')
}

/** 生成「低密度/长镜头」视频：2 段各 3s，镜头数 ≤ 4 → 应保留逐镜模式。 */
function makeSparseVideo(out) {
  const args = [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x101010:s=320x240:d=3',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p',
    '-r', '25', '-pix_fmt', 'yuv420p', out,
  ]
  const r = spawnSync(ffmpegBin, args, { encoding: 'utf8' })
  return r.status === 0 ? '' : (r.stderr || r.error?.message || 'ffmpeg failed')
}

/** 从 JPEG data URL 读宽高（SOF 标记），用于证明拿到的真是一张宫格拼图。 */
function jpegSize(dataUrl) {
  try {
    const b64 = String(dataUrl).split(',')[1] ?? ''
    const buf = Buffer.from(b64, 'base64')
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break
      const marker = buf[i + 1]
      const len = buf.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
      }
      i += 2 + len
    }
  } catch { /* fallthrough */ }
  return null
}

function countImages(messages) {
  let n = 0
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    for (const part of msg.content) if (part?.type === 'image_url') n++
  }
  return n
}

function collectText(messages) {
  const out = []
  for (const msg of messages) {
    if (typeof msg.content === 'string') out.push(msg.content)
    else if (Array.isArray(msg.content)) {
      for (const part of msg.content) if (part?.type === 'text') out.push(String(part.text ?? ''))
    }
  }
  return out.join('\n')
}

function collectImageUrls(messages) {
  const out = []
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    for (const part of msg.content) if (part?.type === 'image_url') out.push(String(part.image_url?.url ?? ''))
  }
  return out
}

/** mock 视觉模型：按 prompt 形态返回固定 JSON，同时记录每次调用的图片/文本。 */
function makeMockVision(calls) {
  return async (messages, opts) => {
    const system = typeof messages[0]?.content === 'string' ? messages[0].content : ''
    const text = collectText(messages)
    const urls = collectImageUrls(messages)
    calls.push({ system, text, images: countImages(messages), urls, opts })
    if (system.includes('影视剪辑分析师')) {
      return JSON.stringify({
        summary: '测试视频的整体概括', characters: ['人物甲'], settings: ['室内'],
        pacing: '快节奏', style: '高对比',
      })
    }
    if (system.includes('多镜头宫格拼图')) {
      const indices = [...new Set([...text.matchAll(/对应镜头 (\d+) 前段/g)].map(m => Number(m[1])))]
      const items = (indices.length > 0 ? indices : [1]).map(index => ({
        index,
        description: `镜头 ${index} 的画面描述`,
        prompt: `镜头 ${index} 的生成提示词`,
        shotSize: '中景',
        camera: '固定',
        mood: '平静',
        speaker: '',
      }))
      return JSON.stringify({ scenes: items })
    }
    // 旧逐镜 prompt：用户文本以「第 N 镜」开头
    const m = /第 (\d+) 镜（/.exec(text)
    const index = Number(m?.[1] ?? 1)
    return JSON.stringify({
      index,
      description: `镜头 ${index} 的画面描述`,
      prompt: `镜头 ${index} 的生成提示词`,
      shotSize: '近景',
      camera: '缓推',
      mood: '紧张',
      speaker: '',
    })
  }
}

try {
  const cutsVideo = join(tmp, 'cuts.mp4')
  const genErr = makeCutsVideo(cutsVideo)
  check('生成多切点测试视频', genErr === '', genErr)
  if (genErr !== '') { finish() }

  // 先用纯函数预期：6 个 1.5s 镜头（总 9.1s）平均 <2s → 4×3 宫格 / 6 镜每调
  const calls = []
  const result = await analyzeVideo({ videoPath: cutsVideo, callVision: makeMockVision(calls) })
  const N = result.scenes.length
  const plan = chooseGridPlan(N, result.durationSec)
  console.log(`  · 检测到 ${N} 个镜头，时长 ${result.durationSec.toFixed(2)}s，plan=${JSON.stringify(plan)}`)
  console.log(`  · 视觉调用 ${calls.length} 次，图片 ${calls.reduce((a, c) => a + c.images, 0)} 张`)

  check('切点检测得到多镜头（≥5）', N >= 5, `got ${N}`)
  check('高密度视频选中宫格模式', plan.mode === 'grid', JSON.stringify(plan))
  check('没有出现宫格降级 warning', !result.warnings.some(w => w.includes('宫格')), JSON.stringify(result.warnings))

  // 图片数：宫格路径每次调用 1 张图（概览 1 + 阶段二 ceil(N/scenesPerCall)）
  const totalImages = calls.reduce((a, c) => a + c.images, 0)
  const expectedStageCalls = Math.ceil(N / plan.scenesPerCall)
  check('所有视觉调用都只发 1 张图', calls.every(c => c.images === 1), calls.map(c => c.images).join(','))
  check('调用次数 = 1（概览）+ ceil(镜头数/每调镜头数)',
    calls.length === 1 + expectedStageCalls, `got ${calls.length}, want ${1 + expectedStageCalls}`)
  const oldImages = Math.min(N, 12) + 2 * N
  const oldCalls = 1 + N
  console.log(`  · 旧方案 ${oldImages} 图 / ${oldCalls} 调 → 新方案 ${totalImages} 图 / ${calls.length} 调`)
  check('宫格图片数 ≤ 旧逐帧方案一半', totalImages <= oldImages / 2, `${totalImages} vs ${oldImages}`)
  check('宫格调用数 ≤ 旧逐帧方案一半', calls.length <= oldCalls / 2, `${calls.length} vs ${oldCalls}`)

  // 每次调用文本都带时间码清单，且是宫格拼图（尺寸 = cols*320 × rows*180）
  let allManifest = true
  let detail = ''
  const dims = []
  for (const c of calls) {
    if (!/第 \d+ 格 t=\d+\.\d{2}s/.test(c.text)) {
      allManifest = false
      detail = c.text.slice(0, 160)
      break
    }
    const url = c.urls[0] ?? ''
    if (!url.startsWith('data:image/jpeg;base64,')) {
      allManifest = false
      detail = 'image is not jpeg data url'
      break
    }
    const size = jpegSize(url)
    dims.push(size)
    if (size === null || size.width !== plan.cols * 320 || size.height !== plan.rows * 180) {
      allManifest = false
      detail = `size=${JSON.stringify(size)}, want ${plan.cols * 320}x${plan.rows * 180}`
      break
    }
  }
  check('每次调用文本含时间码清单「第 N 格 t=xx.xxs」', allManifest, detail)
  check('每次调用收到的是完整宫格拼图（cols×320 × rows×180）', allManifest, detail)

  // 阶段二调用文本：格子清单映射到镜头（每镜前段/后段），且一次覆盖多镜头
  const stageCall = calls.find(c => c.text.includes('本次共'))
  check('阶段二宫格调用存在', stageCall !== undefined)
  if (stageCall !== undefined) {
    const cellsInText = [...stageCall.text.matchAll(/第 (\d+) 格 t=\d+\.\d{2}s，对应镜头 (\d+) (前段|后段)/g)]
    check('阶段二文本每格都有时间码 + 镜头号 + 前/后段',
      cellsInText.length === plan.scenesPerCall * 2 || cellsInText.length === Math.min(N, plan.scenesPerCall) * 2,
      `got ${cellsInText.length} cells`)
    check('阶段二单次调用覆盖多个镜头', cellsInText.length >= 2 * Math.min(N, plan.scenesPerCall) && (N <= plan.scenesPerCall ? N > 1 : true),
      `N=${N}, cells=${cellsInText.length}`)
  }
  const digestCall = calls.find(c => c.system.includes('影视剪辑分析师'))
  check('概览调用文本也含时间码清单', digestCall !== undefined && /第 1 格 t=\d+\.\d{2}s/.test(digestCall.text))

  // 结果结构完整
  check('结果 scenes 数量与检测镜头数一致', result.scenes.length === N, `${result.scenes.length} vs ${N}`)
  check('结果 scenes 序号连续、时间区间有效',
    result.scenes.every((s, i) => s.index === i + 1 && s.start < s.end && s.frames.length === 2),
    JSON.stringify(result.scenes.map(s => ({ i: s.index, start: s.start, end: s.end, frames: s.frames }))))
  check('结果 scenes 字段齐全（描述/提示词/景别/运镜/情绪等）',
    result.scenes.every(s => s.description !== '' && s.prompt !== '' && s.shotSize !== '' && s.camera !== '' && s.mood !== ''
      && typeof s.speaker === 'string' && typeof s.dialogue === 'string'))
  check('结果 digest 字段来自 mock 回复', result.digest.summary === '测试视频的整体概括' && result.digest.characters.includes('人物甲'))
  check('结果向后兼容字段齐全',
    typeof result.durationSec === 'number' && (result.segmentation === 'scene-cut' || result.segmentation === 'even')
    && typeof result.transcript === 'string' && result.hasSpeech === false && Array.isArray(result.warnings))
  check('无台词时如实标注', result.warnings.some(w => w.includes('语音识别')) && result.hasSpeech === false)

  // ─── 低密度视频：保留逐镜模式（向后兼容） ─────────────────────────────
  console.log('\n[4] 真实 ffmpeg 集成：低密度视频保留逐镜路径')
  const sparseVideo = join(tmp, 'sparse.mp4')
  const sparseErr = makeSparseVideo(sparseVideo)
  check('生成低密度测试视频', sparseErr === '', sparseErr)
  if (sparseErr === '') {
    const sparseCalls = []
    const sparseResult = await analyzeVideo({ videoPath: sparseVideo, callVision: makeMockVision(sparseCalls) })
    const sparsePlan = chooseGridPlan(sparseResult.scenes.length, sparseResult.durationSec)
    console.log(`  · 检测到 ${sparseResult.scenes.length} 个镜头，时长 ${sparseResult.durationSec.toFixed(2)}s，plan.mode=${sparsePlan.mode}`)
    check('低密度视频走逐镜模式', sparsePlan.mode === 'per-scene', JSON.stringify(sparsePlan))
    check('逐镜路径没有出现宫格调用', sparseCalls.every(c => !c.text.includes('本次共')))
    const sceneCalls = sparseCalls.filter(c => !c.system.includes('影视剪辑分析师'))
    check('逐镜路径每镜一次调用、每次 2 张图',
      sceneCalls.length === sparseResult.scenes.length && sceneCalls.every(c => c.images === 2),
      `calls=${sceneCalls.length}, images=${sceneCalls.map(c => c.images).join(',')}`)
    check('逐镜模式在 warnings 里如实说明未使用宫格',
      sparseResult.warnings.some(w => w.includes('逐镜') && w.includes('未使用宫格')), JSON.stringify(sparseResult.warnings))
    check('逐镜结果结构完整', sparseResult.scenes.every((s, i) => s.index === i + 1 && s.start < s.end && s.frames.length === 2 && s.description !== ''))
  }
} catch (error) {
  check('真实 ffmpeg 集成运行无异常', false, error instanceof Error ? error.stack ?? error.message : String(error))
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch {}
}

finish()
