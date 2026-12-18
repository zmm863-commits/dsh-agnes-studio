/**
 * 市场新面孔宿主包冒烟测试（1.4.0 E1–E5）。
 *
 * 全离线：不打包、不发版、不真实调用厂商接口。覆盖：
 *   E1 模型能力表（getModelCapabilities / validateVideoParams / supportsNativeAudio）
 *      + GET /agnes-studio/api/capabilities/models；
 *   E5 POST /agnes-studio/api/remake/create：写 task.json（DramaTask 兼容、等待逐镜生成、
 *      不自动生成），校验非法输入；
 *   E3 剪映草稿（beta）/ 剪辑素材包 zip：真实 ffmpeg 生成 1s 小视频 + 配音 + BGM + srt，
 *      自写 ZIP 解析器校验条目、CRC 与关键 JSON；
 *   E4 成片质检：真实抽帧 + 假 host 注入 callVision/callSpeech 验证解析/比对/落盘/不改任务，
 *      以及解析失败、视觉/STT 不可用时的可读 skipped；
 *   E2 短剧 Agent 工具组：注册、列表、读取、改镜头、审批拒绝/缺审批通道/批准后提交、
 *      审核、合成、跨项目 id 校验。
 *
 * 模块尚未被 src/index.ts 重新导出，所以像 smoke-post.mjs 一样用 tsdown 把几个入口
 * 打进临时目录再 import（临时入口统一 re-export，保证共用同一份 drama-engine 实例）。
 * 运行：node scripts/smoke-market.mjs
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const baseTmp = mkdtempSync(join(tmpdir(), 'dsh-market-smoke-'))
const dataRoot = join(baseTmp, 'agnes-data')
// 隔离 dataRoot（1.4.0 起 ffmpeg.ts 的 dataRoot() 支持 DSH_AGNES_STUDIO_DATA 显式覆盖，
// 同时关闭自动迁移），不往用户真实产物库写测试任务；必须在加载任何引擎模块之前设置。
process.env.DSH_AGNES_STUDIO_DATA = dataRoot
process.env.TMPDIR = baseTmp
process.env.TMP = baseTmp
process.env.TEMP = baseTmp
const dramasRoot = join(dataRoot, 'dramas')

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

const run = (cmd, args, timeout = 180000) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, cwd: root })
  if (r.error) return { status: -1, stdout: r.stdout || '', stderr: String(r.error.message || r.error) }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const ffmpegBin = process.env.AGNES_FFMPEG || 'ffmpeg'
const ff = args => run(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', ...args], 60000)

// ── 最小 ZIP 读取器（只用于验证我们自己写的包；同时校验 CRC 与大小）──
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()
function crc32(buf) {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}
function readZipEntries(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('找不到 ZIP 结束记录')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  const entries = new Map()
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('中央目录损坏')
    const method = buf.readUInt16LE(off + 10)
    const crc = buf.readUInt32LE(off + 16)
    const compSize = buf.readUInt32LE(off + 20)
    const uncompSize = buf.readUInt32LE(off + 24)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8')
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`本地文件头损坏：${name}`)
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    const data = method === 8 ? inflateRawSync(comp) : Buffer.from(comp)
    if (data.length !== uncompSize) throw new Error(`解压大小不符：${name}`)
    if (crc32(data) !== crc) throw new Error(`CRC 不符：${name}`)
    entries.set(name, data)
    off += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function writeTask(id, task) {
  const dir = join(dramasRoot, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'task.json'), JSON.stringify(task, null, 2), 'utf8')
  return dir
}

function makeTaskBase(id, now = Date.now()) {
  return {
    drama_id: id,
    prompt: '冒烟测试短剧',
    status: 'paused_video',
    step: 'step4',
    message: '等待逐镜生成',
    text_model: 'agnes-2.5-flash',
    image_model: 'agnes-image-2.5-flash',
    video_model: 'agnes-video-2.5-flash',
    shot_duration: 1,
    created_at: now,
    updated_at: now,
  }
}

console.log('dsh-agnes-studio market smoke test（1.4.0 E1–E5）\n')

let mod = null
try {
  // ── 0. 编译我们的模块到临时目录（单一聚合入口，共用同一份 drama-engine 实例）──
  console.log('— 编译 src 模块 —')
  const entryFile = join(baseTmp, 'market-test-entry.ts')
  const srcAbs = name => JSON.stringify(join(root, 'src', name).replace(/\\/g, '/'))
  writeFileSync(entryFile, [
    `export * as caps from ${srcAbs('model-capabilities.ts')}`,
    `export * as market from ${srcAbs('routes-market.ts')}`,
    `export * as toolsMod from ${srcAbs('drama-tools.ts')}`,
    `export * as drama from ${srcAbs('drama-engine.ts')}`,
    `export * as recon from ${srcAbs('recon-engine.ts')}`,
    '',
  ].join('\n'), 'utf8')
  const buildDir = join(baseTmp, 'build')
  const build = run(npx, ['tsdown', entryFile, '--out-dir', buildDir, '--format', 'esm', '--no-dts'], 180000)
  const outFile = join(buildDir, 'market-test-entry.js')
  check('market modules compile with tsdown', build.status === 0, (build.stderr || build.stdout).slice(-400))
  check('compiled entry exists', existsSync(outFile) && statSync(outFile).size > 0)
  if (!existsSync(outFile)) throw new Error('tsdown output missing')

  mod = await import(pathToFileURL(outFile).href)
  const { caps, market, toolsMod, drama, recon } = mod
  check('exports handleMarketRoute / registerDramaAgentTools / reconDrama / compareSpeech',
    typeof market.handleMarketRoute === 'function'
    && typeof toolsMod.registerDramaAgentTools === 'function'
    && typeof recon.reconDrama === 'function'
    && typeof recon.compareSpeech === 'function'
    && typeof drama.normalizeTask === 'function')

  const stubHost = {
    resolveKey: async () => 'test-key',
    call: async () => { throw new Error('not used') },
    resolveCredential: async () => 'test-cred',
    callVision: async () => { throw new Error('not used') },
    callSpeech: async () => { throw new Error('not used') },
  }
  const route = (method, path, body, host = stubHost) => market.handleMarketRoute({
    method,
    path,
    url: new URL('http://dsh.invalid' + path),
    readJson: async () => body,
    host,
  })

  // ── E1 模型能力表 ─────────────────────────────────────────────────────
  console.log('\n─ E1 视频模型能力表 ─')
  const requiredModels = [
    'agnes-video-2.5-flash', 'agnes-video-2.5', 'agnes-video-v2.0',
    'MiniMax-H3', 'minimax-video-01', 'doubao-seaweed-t2v', 'doubao-seedance-2.5', 'kling-2.6',
  ]
  check('capability table covers all required models', requiredModels.every(m => caps.MODEL_CAPABILITIES[m] !== undefined),
    requiredModels.filter(m => !caps.MODEL_CAPABILITIES[m]).join(','))
  const agnesCaps = caps.getModelCapabilities('agnes-video-2.5-flash')
  check('agnes-video-2.5-flash: 4–12s, three modes, no native audio',
    agnesCaps?.minSeconds === 4 && agnesCaps?.maxSeconds === 12
    && ['text', 'keyframe', 'reference'].every(m => agnesCaps.modes.includes(m))
    && agnesCaps.nativeAudio === false && caps.supportsNativeAudio('agnes-video-2.5-flash') === false)
  const seedance = caps.getModelCapabilities('doubao-seedance-2.5')
  check('doubao-seedance-2.5: 4–30s, 3 sizes, nativeAudio, maxRefs 50',
    seedance?.minSeconds === 4 && seedance?.maxSeconds === 30
    && ['480P', '720P', '1080P'].every(s => seedance.sizes.includes(s))
    && seedance.nativeAudio === true && seedance.maxRefs === 50
    && caps.supportsNativeAudio('doubao-seedance-2.5') === true)
  check('kling-2.6 declares native audio + 5–10s', caps.supportsNativeAudio('kling-2.6') === true
    && caps.getModelCapabilities('kling-2.6')?.minSeconds === 5 && caps.getModelCapabilities('kling-2.6')?.maxSeconds === 10)
  check('unknown model returns undefined (no prefix match)', caps.getModelCapabilities('mystery-video-9000') === undefined)
  check('prefix matching works for variants', caps.getModelCapabilities('agnes-video-2.5-flash-extra') !== undefined
    && caps.getModelCapabilities('doubao-seedance-2.5-pro') !== undefined)
  check('supportsNativeAudio false for unknown models', caps.supportsNativeAudio('mystery-video-9000') === false)

  const vOk = caps.validateVideoParams('agnes-video-2.5-flash', { seconds: 8, size: '720P', ratio: '9:16', mode: 'text' })
  check('validateVideoParams accepts in-range agnes params', vOk.ok === true && vOk.errors.length === 0, JSON.stringify(vOk))
  const vRange = caps.validateVideoParams('agnes-video-2.5-flash', { seconds: 13 })
  check('validateVideoParams rejects 13s on agnes (max 12)', vRange.ok === false && vRange.errors.some(e => e.includes('4–12')), JSON.stringify(vRange))
  const vSmall = caps.validateVideoParams('agnes-video-2.5-flash', { seconds: 2 })
  check('validateVideoParams rejects 2s on agnes (min 4)', vSmall.ok === false, JSON.stringify(vSmall))
  const vSize = caps.validateVideoParams('agnes-video-2.5-flash', { size: '4K' })
  check('validateVideoParams rejects unsupported size', vSize.ok === false && vSize.errors.some(e => e.includes('分辨率档')), JSON.stringify(vSize))
  const vRatio = caps.validateVideoParams('agnes-video-2.5-flash', { ratio: '4:3' })
  check('validateVideoParams rejects unsupported ratio', vRatio.ok === false && vRatio.errors.some(e => e.includes('画幅比例')), JSON.stringify(vRatio))
  const vKeyNoFrame = caps.validateVideoParams('agnes-video-2.5-flash', { mode: 'keyframe' })
  check('validateVideoParams: keyframe without frames is an error', vKeyNoFrame.ok === false, JSON.stringify(vKeyNoFrame))
  const vKeyOk = caps.validateVideoParams('agnes-video-2.5-flash', { mode: 'keyframe', firstFrame: 'data:image/jpeg;base64,xxx' })
  check('validateVideoParams: keyframe with firstFrame is ok', vKeyOk.ok === true, JSON.stringify(vKeyOk))
  const vRefNoImages = caps.validateVideoParams('agnes-video-2.5-flash', { mode: 'reference' })
  check('validateVideoParams: reference without images is an error', vRefNoImages.ok === false, JSON.stringify(vRefNoImages))
  const vSeedRef = caps.validateVideoParams('doubao-seedance-2.5', {
    seconds: 30, size: '480P', mode: 'reference', images: Array.from({ length: 50 }, (_, i) => `ref-${i}`),
  })
  check('validateVideoParams: seedance 30s 480P + 50 refs ok', vSeedRef.ok === true, JSON.stringify(vSeedRef))
  const vSeedTooMany = caps.validateVideoParams('doubao-seedance-2.5', {
    seconds: 10, mode: 'reference', images: Array.from({ length: 51 }, (_, i) => `ref-${i}`),
  })
  check('validateVideoParams: seedance rejects 51 refs', vSeedTooMany.ok === false && vSeedTooMany.errors.some(e => e.includes('50')), JSON.stringify(vSeedTooMany))
  const vSeedTooLong = caps.validateVideoParams('doubao-seedance-2.5', { seconds: 31 })
  check('validateVideoParams: seedance rejects 31s', vSeedTooLong.ok === false, JSON.stringify(vSeedTooLong))
  const vMiniRef = caps.validateVideoParams('minimax-video-01', { mode: 'reference', images: ['a'] })
  check('validateVideoParams: minimax-video-01 rejects reference mode', vMiniRef.ok === false, JSON.stringify(vMiniRef))
  const vUnknown = caps.validateVideoParams('mystery-video-9000', { seconds: 999, size: '8K', mode: 'reference' })
  check('validateVideoParams: unknown model passes through (no fabricated limits)', vUnknown.ok === true && vUnknown.errors.length === 0, JSON.stringify(vUnknown))

  const capRes = await route('GET', '/agnes-studio/api/capabilities/models')
  check('GET /capabilities/models returns 200 {ok:true, models}',
    capRes?.status === 200 && capRes.data.ok === true && capRes.data.models['doubao-seedance-2.5']?.maxSeconds === 30)
  const capPost = await route('POST', '/agnes-studio/api/capabilities/models', {})
  check('POST /capabilities/models returns 405', capPost?.status === 405)
  check('unknown path returns null (falls through)', (await route('GET', '/agnes-studio/api/unknown')) === null)

  // ── E5 视频解析 → 一键建复刻项目 ──────────────────────────────────────
  console.log('\n─ E5 remake/create ─')
  const remakeRes = await route('POST', '/agnes-studio/api/remake/create', {
    title: '雨夜重逢',
    source_name: 'demo.mp4',
    ratio: '9:16',
    duration_sec: 5,
    shots: [
      { start: 0, end: 3, prompt: '雨夜街道，霓虹倒影，女主回头', action: '回头', thumb: 'data:image/jpeg;base64,AAAA' },
      { start: 3, end: 5, action: '镜头缓慢推近' },
    ],
  })
  check('POST /remake/create returns 200 with drama_id',
    remakeRes?.status === 200 && remakeRes.data.ok === true && typeof remakeRes.data.drama_id === 'string' && remakeRes.data.drama_id.length > 0,
    JSON.stringify(remakeRes?.data))
  const remakeId = remakeRes?.data?.drama_id
  const remakeTaskPath = join(dramasRoot, String(remakeId), 'task.json')
  check('remake task.json written', existsSync(remakeTaskPath))
  let remakeTask = JSON.parse(readFileSync(remakeTaskPath, 'utf8'))
  check('remake task waits for per-shot generation (paused_video/step4, not auto-generated)',
    remakeTask.status === 'paused_video' && remakeTask.step === 'step4' && remakeRes.data.auto_generate === false
    && remakeTask.video_results.length === 2 && remakeTask.video_results.every(v => v.status === 'pending')
    && !existsSync(join(dramasRoot, String(remakeId), 'shot-1__v1.mp4')))
  check('remake task keeps source/source_name and ratio',
    remakeTask.source === 'remake' && remakeTask.source_name === 'demo.mp4' && remakeTask.aspect_ratio === '9:16'
    && remakeTask.remake?.duration_sec === 5)
  const rShot0 = remakeTask.shots[0]
  const rShot1 = remakeTask.shots[1]
  check('remake shots are DramaTask-compatible and keep shot-list fields',
    rShot0.shot_index === 1 && rShot0.index === 1 && rShot0.shot_id === 'SHOT-RMK-001'
    && rShot0.prompt_en === '雨夜街道，霓虹倒影，女主回头' && rShot0.prompt === '雨夜街道，霓虹倒影，女主回头'
    && rShot0.duration_sec === 3 && rShot0.status === 'pending' && Array.isArray(rShot0.characters)
    && typeof rShot0.action === 'string' && rShot0.camera_movement?.type === '' && rShot0.transition?.type === ''
    && rShot1.shot_index === 2 && rShot1.prompt_en === '镜头缓慢推近' && rShot1.duration_sec === 2,
    JSON.stringify({ s0: rShot0, s1: rShot1 }).slice(0, 500))
  check('remake storyboard mirrors shots and video_results carry shot_id',
    remakeTask.storyboard.shots.length === 2 && remakeTask.video_results[0].shot_id === 'SHOT-RMK-001'
    && remakeTask.storyboard.shots.every(s => s.status === 'pending'))
  let normalizedRemake = null
  try { normalizedRemake = drama.normalizeTask(JSON.parse(readFileSync(remakeTaskPath, 'utf8'))) } catch { normalizedRemake = null }
  check('normalizeTask accepts the remake task unchanged',
    normalizedRemake !== null && normalizedRemake.shots.length === 2
    && normalizedRemake.video_results[0].review_status === 'pending'
    && normalizedRemake.video_results[0].versions.length === 0)
  let listedViaEngine = null
  try { listedViaEngine = await drama.handleDramaRoute('GET', `/agnes-studio/api/drama/${remakeId}`, {}, { resolveKey: async () => 'k', call: async () => ({}), resolveCredential: async () => 'c' }) } catch { listedViaEngine = null }
  check('remake task is loaded into the in-memory drama task table (rehydrateDramas)',
    listedViaEngine?.status === 200 && listedViaEngine.data?.drama_id === remakeId && listedViaEngine.data?.status === 'paused_video')

  const badShotsEmpty = await route('POST', '/agnes-studio/api/remake/create', { shots: [] })
  check('remake rejects empty shots (400)', badShotsEmpty?.status === 400 && badShotsEmpty.data.ok === false)
  const badShotsTime = await route('POST', '/agnes-studio/api/remake/create', { shots: [{ start: 3, end: 3 }] })
  check('remake rejects end <= start (400)', badShotsTime?.status === 400)
  const badShotsNegative = await route('POST', '/agnes-studio/api/remake/create', { shots: [{ start: -1, end: 2 }] })
  check('remake rejects negative start (400)', badShotsNegative?.status === 400)
  const badBigPrompt = await route('POST', '/agnes-studio/api/remake/create', { shots: [{ start: 0, end: 1, prompt: '长'.repeat(2001) }] })
  check('remake rejects over-long prompt (400)', badBigPrompt?.status === 400 && badBigPrompt.data.error.includes('prompt'))
  const badRatio = await route('POST', '/agnes-studio/api/remake/create', { ratio: 'wide', shots: [{ start: 0, end: 1 }] })
  check('remake rejects invalid ratio (400)', badRatio?.status === 400)
  const badDuration = await route('POST', '/agnes-studio/api/remake/create', { duration_sec: 2, shots: [{ start: 0, end: 5 }] })
  check('remake rejects shots exceeding duration_sec (400)', badDuration?.status === 400)
  const badNotArray = await route('POST', '/agnes-studio/api/remake/create', { shots: 'nope' })
  check('remake rejects non-array shots (400)', badNotArray?.status === 400)

  // ── 准备 ffmpeg 测试素材与成片任务（E3 / E4 / E2 共用）───────────────
  console.log('\n— 生成测试素材（ffmpeg）—')
  const mediaDir = join(baseTmp, 'media')
  mkdirSync(mediaDir, { recursive: true })
  const shotSrc = join(mediaDir, 'shot.mp4')
  const voiceSrc = join(mediaDir, 'voice.wav')
  const bgmSrc = join(mediaDir, 'bgm.wav')
  const g1 = ff(['-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=1:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', shotSrc])
  const g2 = ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-ar', '16000', '-ac', '1', voiceSrc])
  const g3 = ff(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=1', '-ar', '16000', '-ac', '1', bgmSrc])
  check('test video generated (1s)', g1.status === 0 && existsSync(shotSrc) && statSync(shotSrc).size > 0, g1.stderr.slice(-200))
  check('test voice/bgm wav generated', g2.status === 0 && g3.status === 0 && existsSync(voiceSrc) && existsSync(bgmSrc), (g2.stderr + g3.stderr).slice(-200))

  const jianId = 'smokejian01'
  const jianDir = join(dramasRoot, jianId)
  mkdirSync(jianDir, { recursive: true })
  copyFileSync(shotSrc, join(jianDir, 'shot-1__v1.mp4'))
  copyFileSync(voiceSrc, join(jianDir, 'voice-1.wav'))
  copyFileSync(bgmSrc, join(jianDir, 'bgm.wav'))
  const finalSrt = '1\n00:00:00,100 --> 00:00:00,800\n你好世界\n'
  writeFileSync(join(jianDir, 'final.srt'), finalSrt, 'utf8')
  const jianNow = Date.now()
  const jianShot = {
    shot_index: 1,
    shot_id: 'SHOT-SMOKE-001',
    scene_desc: '红色背景画面',
    characters: ['女主'],
    action: '静立',
    camera: '中景',
    camera_movement: { type: '固定', intent: '稳定' },
    dialogue: '你好世界',
    prompt_en: 'red frame, medium shot',
    transition: { type: '', description: '' },
    duration_sec: 1,
    audio_file: 'voice-1.wav',
  }
  const jianTask = {
    ...makeTaskBase(jianId, jianNow),
    status: 'paused_video',
    aspect_ratio: '9:16',
    shots: [jianShot],
    storyboard: { shots: [jianShot] },
    video_results: [{
      shot_index: 1,
      shot_id: 'SHOT-SMOKE-001',
      status: 'completed',
      review_status: 'approved',
      approved_version_id: 'v1',
      versions: [{
        id: 'v1', file: 'shot-1__v1.mp4', prompt: 'red frame, medium shot', mode: 'text', req_mode: 'text',
        model: 'agnes-video-2.5-flash', started_at: jianNow - 2000, finished_at: jianNow - 1000,
        duration: 1, attempts: 1, status: 'completed',
      }],
      attempts: 1, elapsed_ms: 1000, billed_seconds: 1, est_cost: 0.5,
    }],
    bgm_file: 'bgm.wav',
    bgm_volume: 0.3,
  }
  writeTask(jianId, jianTask)

  // ── E3 剪映草稿 / 剪辑素材包 ─────────────────────────────────────────
  console.log('\n─ E3 成片导出可编辑工程 ─')
  const draftRes = await route('POST', '/agnes-studio/api/jianying/export', { drama_id: jianId })
  check('POST /jianying/export (draft) returns 200',
    draftRes?.status === 200 && draftRes.data.ok === true && draftRes.data.kind === 'draft'
    && draftRes.data.filename === 'jianying-draft.zip'
    && draftRes.data.url === `/agnes-studio/api/media/${jianId}/delivery/jianying-draft.zip`
    && draftRes.data.rel === `dramas/${jianId}/delivery/jianying-draft.zip`,
    JSON.stringify(draftRes?.data))
  check('draft export JSON carries beta marker and 剪映 11.9.1+ note',
    draftRes.data.beta === true && draftRes.data.note.includes('剪映 11.9.1+') && draftRes.data.note.includes('版本敏感'))
  const draftZipPath = join(jianDir, 'delivery', 'jianying-draft.zip')
  check('jianying-draft.zip exists inside the drama directory', existsSync(draftZipPath) && statSync(draftZipPath).size > 0)
  let draftEntries = new Map()
  try { draftEntries = readZipEntries(readFileSync(draftZipPath)) } catch (e) { check('jianying-draft.zip is a valid zip', false, String(e)) }
  check('draft zip contains expected entries (JSON + 素材/)',
    draftEntries.has('draft_content.json') && draftEntries.has('draft_meta_info.json')
    && draftEntries.has('素材/镜头01.mp4') && draftEntries.has('素材/配音/voice-1.wav')
    && draftEntries.has('素材/BGM/bgm.wav') && draftEntries.has('素材/字幕.srt')
    && draftEntries.has('素材/分镜表.csv') && draftEntries.has('素材/分镜表.md'),
    [...draftEntries.keys()].join(', '))
  check('draft zip stores the approved shot video bytes intact',
    draftEntries.has('素材/镜头01.mp4') && Buffer.compare(draftEntries.get('素材/镜头01.mp4'), readFileSync(shotSrc)) === 0)
  check('draft zip 字幕.srt matches final.srt', draftEntries.get('素材/字幕.srt')?.toString('utf8') === finalSrt)
  let draftContent = null
  try { draftContent = JSON.parse(draftEntries.get('draft_content.json').toString('utf8')) } catch { draftContent = null }
  check('draft_content.json has canvas_config + materials + tracks',
    draftContent?.canvas_config?.width === 1080 && draftContent?.canvas_config?.height === 1920
    && draftContent?.canvas_config?.ratio === 'original'
    && draftContent?.materials?.videos?.length === 1
    && draftContent?.materials?.audios?.length === 2
    && draftContent?.materials?.texts?.length === 1
    && draftContent?.tracks?.some(t => t.type === 'video' && t.segments.length === 1)
    && draftContent?.tracks?.some(t => t.type === 'audio' && t.segments.length === 1)
    && draftContent?.tracks?.some(t => t.type === 'text' && t.segments.length === 1)
    && draftContent?.tracks?.[0]?.type === 'video',
    JSON.stringify(draftContent)?.slice(0, 400))
  check('draft_content.json marks beta and absolute material path',
    draftContent?._agnes_beta === true
    && draftContent?.materials?.videos?.[0]?.path === join(jianDir, 'shot-1__v1.mp4')
    && draftContent?.materials?.videos?.[0]?._agnes_relpath === '素材/镜头01.mp4')
  let draftTextMaterial = null
  try { draftTextMaterial = JSON.parse(draftContent?.materials?.texts?.[0]?.content ?? '') } catch { draftTextMaterial = null }
  const draftSpeeds = draftContent?.materials?.speeds ?? []
  check('draft_content.json aligns with real 剪映 draft top-level/track/segment fields',
    draftContent?.version === 360000 && draftContent?.new_version === '110.0.0'
    && draftContent?.fps === 30 && draftContent?.duration === 1000000
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(draftContent?.id ?? ''))
    && typeof draftContent?.name === 'string' && draftContent.name.includes(`短剧 ${jianId}`) && draftContent?.extra_info === null
    && draftContent?.platform?.app_id === 3704 && draftContent?.last_modified_platform?.app_version === '5.9.0'
    && draftContent?.config?.maintrack_adsorb === true && draftContent?.config?.multi_language_mode === 'none'
    && Array.isArray(draftContent?.materials?.canvases) && draftContent?.materials?.canvas === undefined
    && draftContent?.materials?.bgms === undefined
    && draftContent?.tracks?.every(t => typeof t.id === 'string' && typeof t.name === 'string'
      && t.attribute === 0 && t.flag === 0 && t.is_default_name === false && Array.isArray(t.segments)),
    JSON.stringify({ version: draftContent?.version, new_version: draftContent?.new_version, id: draftContent?.id }))
  check('draft_content.json materials/segments use 剪映 field shapes (video/audio/text + speed refs)',
    draftContent?.materials?.videos?.[0]?.type === 'video'
    && draftContent?.materials?.videos?.[0]?.material_name === '镜头01.mp4'
    && draftContent?.materials?.videos?.[0]?.check_flag === 63487
    && typeof draftContent?.materials?.videos?.[0]?.crop === 'object'
    && draftContent?.materials?.audios?.every(a => a.type === 'extract_music' && a.app_id === 0 && typeof a.music_id === 'string')
    && draftContent?.materials?.texts?.[0]?.type === 'text'
    && draftTextMaterial !== null && Array.isArray(draftTextMaterial.styles)
    && draftTextMaterial.text === '你好世界' && draftTextMaterial.styles?.[0]?.range?.[1] === 4
    && draftContent?.tracks?.[0]?.segments?.every(s => s.clip && s.source_timerange && s.target_timerange && s.uniform_scale)
    && draftContent?.tracks?.[1]?.segments?.every(s => s.clip === null && s.hdr_settings === null)
    && draftContent?.tracks?.[0]?.segments?.every(s => s.extra_material_refs?.every(id => draftSpeeds.some(sp => sp.id === id)))
    && draftSpeeds.length === 3
    && draftContent?.tracks?.[0]?.segments?.[0]?.render_index === 0
    && draftContent?.tracks?.at(-1)?.segments?.[0]?.render_index === 3,
    JSON.stringify({ materials: Object.keys(draftContent?.materials ?? {}).length, speeds: draftSpeeds.length }))
  let draftMeta = null
  try { draftMeta = JSON.parse(draftEntries.get('draft_meta_info.json').toString('utf8')) } catch { draftMeta = null }
  check('draft_meta_info.json has draft_id/duration/materials',
    typeof draftMeta?.draft_id === 'string' && draftMeta.draft_id.length > 0
    && draftMeta?.tm_duration === 1000000 && draftMeta?._agnes_beta === true
    && Array.isArray(draftMeta?.draft_materials?.[0]?.value) && draftMeta.draft_materials[0].value.length === 1)
  check('draft_meta_info.json aligns with 剪映 meta template and mirrors content id',
    draftMeta?.draft_id === draftContent?.id
    && Array.isArray(draftMeta?.draft_materials) && draftMeta.draft_materials.map(b => b.type).join(',') === '0,1,2,3,6,7,8'
    && draftMeta?.draft_materials?.[0]?.value?.[0]?.metetype === 'video'
    && draftMeta?.draft_materials?.find(b => b.type === 8)?.value?.length === 2
    && draftMeta?.draft_materials_copied_info?.length === 0
    && draftMeta?.draft_name === draftContent?.name
    && typeof draftMeta?.tm_draft_create === 'number',
    JSON.stringify({ id: draftMeta?.draft_id, buckets: draftMeta?.draft_materials?.map(b => b.type) }))
  check('draft zip 分镜表.csv mentions shot + dialogue',
    draftEntries.get('素材/分镜表.csv')?.toString('utf8').includes('SHOT-SMOKE-001')
    && draftEntries.get('素材/分镜表.csv')?.toString('utf8').includes('你好世界'))

  const packRes = await route('POST', '/agnes-studio/api/jianying/export', { drama_id: jianId, kind: 'clip-pack' })
  check('POST /jianying/export (clip-pack) returns 200',
    packRes?.status === 200 && packRes.data.ok === true && packRes.data.kind === 'clip-pack'
    && packRes.data.filename === 'clip-pack.zip' && packRes.data.beta === false
    && packRes.data.url === `/agnes-studio/api/media/${jianId}/delivery/clip-pack.zip`)
  const packZipPath = join(jianDir, 'delivery', 'clip-pack.zip')
  let packEntries = new Map()
  try { packEntries = readZipEntries(readFileSync(packZipPath)) } catch (e) { check('clip-pack.zip is a valid zip', false, String(e)) }
  check('clip-pack contains 素材/srt/分镜表/EDL/CSV and no jianying draft',
    packEntries.has('素材/镜头01.mp4') && packEntries.has('字幕.srt')
    && packEntries.has('分镜表.csv') && packEntries.has('分镜表.md')
    && packEntries.has('时间线.edl') && packEntries.has('时间线.csv')
    && !packEntries.has('draft_content.json'),
    [...packEntries.keys()].join(', '))
  check('时间线.edl is CMX3600 with clip name',
    packEntries.get('时间线.edl')?.toString('utf8').includes('FCM: NON-DROP FRAME')
    && packEntries.get('时间线.edl')?.toString('utf8').includes('FROM CLIP NAME: 镜头01.mp4'))
  check('时间线.csv has start/end/duration columns',
    packEntries.get('时间线.csv')?.toString('utf8').includes('起始秒') && packEntries.get('时间线.csv')?.toString('utf8').includes('你好世界'))

  const jianUnknownKind = await route('POST', '/agnes-studio/api/jianying/export', { drama_id: jianId, kind: 'after-effects' })
  check('jianying export rejects unknown kind (400)', jianUnknownKind?.status === 400)
  const jianMissing = await route('POST', '/agnes-studio/api/jianying/export', { drama_id: 'nosuchtask1' })
  check('jianying export missing task returns 404', jianMissing?.status === 404 && jianMissing.data.ok === false)
  const jianBadId = await route('POST', '/agnes-studio/api/jianying/export', { drama_id: '../escape' })
  check('jianying export invalid id returns 400', jianBadId?.status === 400)
  const jianNoApproved = await route('POST', '/agnes-studio/api/jianying/export', { drama_id: remakeId })
  check('jianying export without approved shots returns 400 with readable error',
    jianNoApproved?.status === 400 && jianNoApproved.data.ok === false && jianNoApproved.data.error.includes('已通过'))

  // ── E4 成片质检 3.0 ──────────────────────────────────────────────────
  console.log('\n─ E4 成片质检 3.0 ─')
  const reconId = 'smokerecon01'
  const reconDir = join(dramasRoot, reconId)
  mkdirSync(reconDir, { recursive: true })
  copyFileSync(shotSrc, join(reconDir, 'shot-1__v1.mp4'))
  copyFileSync(voiceSrc, join(reconDir, 'voice-1.wav'))
  const reconNow = 1700000000000
  const reconShot = { ...jianShot, dialogue: '你好世界 第3集' }
  const reconTask = {
    ...makeTaskBase(reconId, reconNow),
    status: 'paused_video',
    shots: [reconShot],
    storyboard: { shots: [reconShot] },
    video_results: [{
      shot_index: 1, shot_id: 'SHOT-SMOKE-001', status: 'completed', review_status: 'pending',
      versions: [{ id: 'v1', file: 'shot-1__v1.mp4', prompt: 'x', mode: 'text', model: 'agnes-video-2.5-flash', started_at: reconNow, finished_at: reconNow, duration: 1, attempts: 1, status: 'completed' }],
      attempts: 1, elapsed_ms: 0, billed_seconds: 1, est_cost: 0,
    }],
  }
  writeTask(reconId, reconTask)
  const reconTaskBefore = readFileSync(join(reconDir, 'task.json'), 'utf8')

  // 纯函数：解析与比对
  const p1 = recon.parseVisionResponse('```json\n{"issues":[{"shot":1,"issue":"穿帮","severity":"blocker","confidence":0.9},{"shot":1,"issue":"构图","severity":"warn","confidence":0.5,"t":0.4}]}\n```', 1)
  check('parseVisionResponse parses fenced JSON + maps fields',
    p1.ok === true && p1.issues.length === 2 && p1.issues[0].severity === 'blocker'
    && p1.issues[1].t === 0.4 && p1.issues[0].confidence === 0.9 && p1.issues[0].source === 'vision')
  const p2 = recon.parseVisionResponse('<think>先想想</think>结果如下：{"issues":[]}', 2)
  check('parseVisionResponse accepts empty issues array', p2.ok === true && p2.issues.length === 0)
  check('parseVisionResponse rejects garbage', recon.parseVisionResponse('看起来还行', 1).ok === false)
  check('parseVisionResponse rejects wrong shape', recon.parseVisionResponse('{"issues":"none"}', 1).ok === false)
  const p3 = recon.parseVisionResponse('{"issues":[{"shot":2,"issue":"服装变了","severity":"weird","confidence":5}]}', 9)
  check('parseVisionResponse normalizes unknown severity/confidence and default shot',
    p3.ok === true && p3.issues[0].shot === 2 && p3.issues[0].severity === 'warn' && p3.issues[0].confidence === 1)

  const spMiss = recon.compareSpeech('你好世界', '你好', 1)
  check('compareSpeech flags low coverage as missed', spMiss.some(i => i.kind === 'missed' && i.severity === 'warn' && i.issue.includes('覆盖率')), JSON.stringify(spMiss))
  const spExtra = recon.compareSpeech('你好', '你好你好啊', 1)
  check('compareSpeech flags extra words as info', spExtra.some(i => i.kind === 'extra' && i.severity === 'info'), JSON.stringify(spExtra))
  const spNum = recon.compareSpeech('第3集见', '第三集见', 1)
  check('compareSpeech flags numeric mismatch', spNum.some(i => i.kind === 'number' && i.issue.includes('数字可能错读')), JSON.stringify(spNum))
  const spNumOk = recon.compareSpeech('第3集见', '第3集见', 1)
  check('compareSpeech exact match has no issues', spNumOk.length === 0, JSON.stringify(spNumOk))
  check('compareSpeech ignores empty dialogue', recon.compareSpeech('', '随便', 1).length === 0)

  const visionCalls = []
  const speechCalls = []
  const reconHost = {
    resolveKey: async () => 'k',
    call: async () => { throw new Error('not used') },
    resolveCredential: async () => 'k',
    callVision: async (messages, opts) => {
      visionCalls.push({ messages, opts })
      return JSON.stringify({
        issues: [
          { shot: 1, issue: '人物服装与前后镜不一致', severity: 'warn', confidence: 0.75, t: 0.5 },
          { shot: 1, issue: '画面右侧裁切到人物', severity: 'blocker', confidence: 0.9 },
          { shot: 1, issue: '色彩略偏暗', severity: 'info', confidence: 0.4 },
        ],
      })
    },
    callSpeech: async wav => {
      speechCalls.push(wav.length)
      return '你好世界 第3集'
    },
  }
  const reconRes = await route('POST', '/agnes-studio/api/recon/check', { drama_id: reconId }, reconHost)
  check('POST /recon/check returns 200 {ok:true, report}',
    reconRes?.status === 200 && reconRes.data.ok === true
    && reconRes.data.report.drama_id === reconId
    && typeof reconRes.data.report.generatedAt === 'string'
    && reconRes.data.report.issues.length === 3
    && reconRes.data.report.summary.blockers === 1 && reconRes.data.report.summary.warns === 1 && reconRes.data.report.summary.infos === 1
    && reconRes.data.report.checkedShots === 1 && reconRes.data.report.skipped.length === 0,
    JSON.stringify(reconRes?.data)?.slice(0, 500))
  const vm = visionCalls[0]?.messages
  check('vision call uses OpenAI-style messages with 3 data-URL frames',
    Array.isArray(vm) && vm.length === 2 && vm[0].role === 'system' && vm[1].role === 'user'
    && Array.isArray(vm[1].content)
    && vm[1].content.filter(part => part.type === 'image_url').length === 3
    && vm[1].content.filter(part => part.type === 'image_url').every(part => part.image_url.url.startsWith('data:image/jpeg;base64,'))
    && visionCalls[0]?.opts?.maxTokens === 900)
  check('speech call receives wav bytes', speechCalls.length === 1 && speechCalls[0] > 44)
  const reconJsonPath = join(reconDir, 'recon.json')
  let reconJson = null
  try { reconJson = JSON.parse(readFileSync(reconJsonPath, 'utf8')) } catch { reconJson = null }
  check('recon.json written next to task.json with same report',
    reconJson !== null && reconJson.drama_id === reconId && reconJson.issues.length === 3
    && JSON.stringify(reconJson.summary) === JSON.stringify(reconRes.data.report.summary))
  check('recon does not change task state or task.json',
    readFileSync(join(reconDir, 'task.json'), 'utf8') === reconTaskBefore
    && JSON.parse(readFileSync(join(reconDir, 'task.json'), 'utf8')).status === 'paused_video')

  const parseFailRes = await route('POST', '/agnes-studio/api/recon/check', { drama_id: reconId }, {
    ...reconHost,
    callVision: async () => '这个镜头我觉得还行，但没有按 JSON 返回',
    callSpeech: async () => '你好世界 第3集',
  })
  check('unparseable vision response becomes a readable issue (not a throw)',
    parseFailRes?.status === 200 && parseFailRes.data.ok === true
    && parseFailRes.data.report.issues.some(i => i.issue === '无法解析模型返回' && i.severity === 'warn')
    && parseFailRes.data.report.issues.some(i => i.kind === 'vision'))

  const unavailableRes = await route('POST', '/agnes-studio/api/recon/check', { drama_id: reconId }, {
    resolveKey: async () => { throw new Error('未配置 AGNES_API_KEY') },
    call: async () => { throw new Error('not used') },
    resolveCredential: async () => { throw new Error('未配置') },
    callVision: async () => { throw new Error('未配置 AGNES_API_KEY：请在 DSH 设置里填入') },
    callSpeech: async () => { throw new Error('宿主没有提供语音识别服务') },
  })
  check('recon with unavailable vision/STT returns readable skipped list (no hang/fail)',
    unavailableRes?.status === 200 && unavailableRes.data.ok === true
    && unavailableRes.data.report.issues.length === 0 && unavailableRes.data.report.checkedShots === 0
    && unavailableRes.data.report.skipped.some(s => s.reason.includes('视觉检查不可用') && s.reason.includes('未配置'))
    && unavailableRes.data.report.skipped.some(s => s.reason.includes('配音回听不可用') && s.reason.includes('没有提供')),
    JSON.stringify(unavailableRes?.data?.report?.skipped))

  const reconMissing = await route('POST', '/agnes-studio/api/recon/check', { drama_id: 'nosuchtask2' }, reconHost)
  check('recon missing task returns 404', reconMissing?.status === 404 && reconMissing.data.ok === false)
  const reconBadId = await route('POST', '/agnes-studio/api/recon/check', { drama_id: '../x' }, reconHost)
  check('recon invalid id returns 400', reconBadId?.status === 400)

  // ── E2 短剧 Agent 工具组 ──────────────────────────────────────────────
  console.log('\n─ E2 短剧 Agent 工具组 ─')
  const registered = []
  const approvalReasons = []
  let approvalOutcome = 'allowed-once'
  const approvalService = {
    request: async req => {
      approvalReasons.push(req)
      return approvalOutcome
    },
  }
  const makeCtx = (withApproval = true) => {
    const effects = []
    const ctx = {
      effect(fn, label) {
        const dispose = fn()
        if (typeof dispose === 'function') effects.push(dispose)
        return () => {}
      },
      get(name) {
        if (name === 'approval' && withApproval) return approvalService
        return undefined
      },
      ...(withApproval ? { approval: approvalService } : {}),
    }
    return { ctx, effects }
  }
  const makeTools = () => {
    const defs = []
    return {
      defs,
      registry: { register(def) { defs.push(def); return () => {} } },
    }
  }
  const hostCalls = []
  const toolHost = {
    resolveKey: async () => 'test-key',
    call: async (vendor, endpoint, opts) => {
      hostCalls.push({ vendor, endpoint, opts })
      throw new Error('测试桩：不真实提交视频生成')
    },
    resolveCredential: async () => 'test-cred',
    callVision: async () => { throw new Error('not used') },
    callSpeech: async () => { throw new Error('not used') },
  }
  const { ctx: fakeCtx } = makeCtx(true)
  const { defs, registry } = makeTools()
  const reg = toolsMod.registerDramaAgentTools(fakeCtx, registry, toolHost)
  const expectedTools = [
    'agnes_drama_list', 'agnes_drama_get', 'agnes_drama_update_shot',
    'agnes_drama_generate', 'agnes_drama_review', 'agnes_drama_compose',
  ]
  check('registerDramaAgentTools registers exactly the 6 drama tools',
    Array.isArray(reg.names) && reg.names.length === 6 && expectedTools.every(n => reg.names.includes(n)),
    reg.names.join(','))
  check('tool definitions carry schema/render/execute',
    defs.length === 6 && defs.every(d => d.name && d.description && d.parameters?.type === 'object'
      && d.output?.schema?.type === 'object' && typeof d.output.render === 'function' && typeof d.execute === 'function'))

  const missingService = toolsMod.registerDramaAgentTools(fakeCtx, undefined, toolHost)
  check('missing tools service returns empty names without throwing', Array.isArray(missingService.names) && missingService.names.length === 0)
  const partialDefs = []
  const partialReg = toolsMod.registerDramaAgentTools(fakeCtx, {
    register(def) {
      if (def.name === 'agnes_drama_list') throw new Error('模拟重名')
      partialDefs.push(def)
      return () => {}
    },
  }, toolHost)
  check('one failing tool registration does not block the other five', partialReg.names.length === 5 && partialDefs.length === 5)

  const controller = new AbortController()
  const exec = { signal: controller.signal, agent: { sessionId: 'smoke' }, callId: 'call_smoke_1' }
  const execTool = async (name, args, execCtx = exec) => {
    const def = defs.find(d => d.name === name)
    if (!def) return { ok: false, error: `tool not found: ${name}` }
    try {
      const value = await def.execute(args, execCtx)
      const rendered = def.output.render(args, value)
      return { ok: true, value, rendered }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  const listRes = await execTool('agnes_drama_list', {})
  check('agnes_drama_list returns compact task list including our tasks',
    listRes.ok && listRes.value.ok === true && Array.isArray(listRes.value.tasks)
    && [remakeId, jianId, reconId].every(id => listRes.value.tasks.some(t => t.dramaId === id))
    && listRes.value.tasks.find(t => t.dramaId === jianId)?.approved === 1
    && typeof listRes.rendered[0].text === 'string',
    JSON.stringify(listRes).slice(0, 400))

  const getRes = await execTool('agnes_drama_get', { drama_id: remakeId })
  check('agnes_drama_get reads shots/dialogue/status/versions compactly',
    getRes.ok && getRes.value.ok === true && getRes.value.dramaId === remakeId
    && getRes.value.shots.length === 2
    && getRes.value.shots[0].videoStatus === 'pending' && getRes.value.shots[0].reviewStatus === 'pending'
    && getRes.value.shots[0].durationSec === 3 && getRes.value.shots[0].versionCount === 0
    && getRes.value.review.total === 2 && typeof getRes.value.ledger.estCost === 'number',
    JSON.stringify(getRes.value).slice(0, 400))
  const getOneRes = await execTool('agnes_drama_get', { drama_id: jianId, shot_index: 1 })
  check('agnes_drama_get supports single shot + shows approved version',
    getOneRes.ok && getOneRes.value.shots.length === 1 && getOneRes.value.shots[0].dialogue === '你好世界'
    && getOneRes.value.shots[0].reviewStatus === 'approved' && getOneRes.value.shots[0].approvedVersionId === 'v1'
    && getOneRes.value.shots[0].versionCount === 1)
  const getMissing = await execTool('agnes_drama_get', { drama_id: 'nosuchtask3' })
  check('agnes_drama_get cross-project missing id returns readable error',
    getMissing.ok === false && getMissing.error.includes('不存在'), getMissing.error)
  const getBadId = await execTool('agnes_drama_get', { drama_id: '../etc' })
  check('agnes_drama_get rejects unsafe drama_id', getBadId.ok === false && getBadId.error.includes('不合法'), getBadId.error)

  const updRes = await execTool('agnes_drama_update_shot', {
    drama_id: remakeId, shot_index: 1, prompt: '雨夜霓虹，女主撑伞回头', dialogue: '你终于来了', duration_sec: 4.5,
  })
  check('agnes_drama_update_shot updates prompt/dialogue/duration',
    updRes.ok && updRes.value.ok === true
    && ['prompt', 'dialogue', 'duration_sec'].every(f => updRes.value.updated.includes(f)), JSON.stringify(updRes))
  const remakeAfterUpdate = JSON.parse(readFileSync(remakeTaskPath, 'utf8'))
  check('agnes_drama_update_shot persists to task.json (and note about regeneration)',
    remakeAfterUpdate.shots[0].prompt_en === '雨夜霓虹，女主撑伞回头'
    && remakeAfterUpdate.shots[0].prompt === '雨夜霓虹，女主撑伞回头'
    && remakeAfterUpdate.shots[0].dialogue === '你终于来了'
    && remakeAfterUpdate.shots[0].duration_sec === 4.5
    && typeof updRes.value.note === 'string' && updRes.value.note.includes('重新生成'),
    JSON.stringify(remakeAfterUpdate.shots[0]))
  const updNone = await execTool('agnes_drama_update_shot', { drama_id: remakeId, shot_index: 1 })
  check('agnes_drama_update_shot rejects no-op update', updNone.ok === false && updNone.error.includes('至少提供'), updNone.error)
  const updBadDuration = await execTool('agnes_drama_update_shot', { drama_id: remakeId, shot_index: 1, duration_sec: 0 })
  check('agnes_drama_update_shot rejects out-of-range duration', updBadDuration.ok === false && updBadDuration.error.includes('1–60'), updBadDuration.error)
  const updBadPrompt = await execTool('agnes_drama_update_shot', { drama_id: remakeId, shot_index: 1, prompt: '   ' })
  check('agnes_drama_update_shot rejects empty prompt', updBadPrompt.ok === false, updBadPrompt.error)
  const updBadShot = await execTool('agnes_drama_update_shot', { drama_id: remakeId, shot_index: 99, dialogue: 'x' })
  check('agnes_drama_update_shot rejects nonexistent shot', updBadShot.ok === false && updBadShot.error.includes('不存在'), updBadShot.error)

  // 审批：拒绝 → 不提交、不扣费
  approvalOutcome = 'rejected'
  const hostCallsBefore = hostCalls.length
  const genRejected = await execTool('agnes_drama_generate', { drama_id: remakeId, scope: 'missing' })
  check('agnes_drama_generate rejected by approval: readable error, no submit',
    genRejected.ok === false && genRejected.error.includes('拒绝') && genRejected.error.includes('未产生费用')
    && hostCalls.length === hostCallsBefore
    && approvalReasons.length === 1 && approvalReasons[0].toolName === 'agnes_drama_generate'
    && approvalReasons[0].reason.includes('将批量生成 2 个短剧镜头') && approvalReasons[0].reason.includes('费用'),
    `${genRejected.error} / reasons=${JSON.stringify(approvalReasons)}`)

  // 审批：缺少审批服务 → fail closed
  const { ctx: noApprovalCtx } = makeCtx(false)
  const { defs: defs2, registry: registry2 } = makeTools()
  toolsMod.registerDramaAgentTools(noApprovalCtx, registry2, toolHost)
  const runOn = async (targetDefs, name, args) => {
    const def = targetDefs.find(d => d.name === name)
    try { return { ok: true, value: await def.execute(args, exec) } } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) } }
  }
  const genNoApproval = await runOn(defs2, 'agnes_drama_generate', { drama_id: remakeId, scope: 'missing' })
  check('agnes_drama_generate without approval service fails closed (no submit)',
    genNoApproval.ok === false && genNoApproval.error.includes('没有可用的审批通道')
    && genNoApproval.error.includes('未产生费用') && hostCalls.length === hostCallsBefore, genNoApproval.error)

  // 审批：允许 → 调 handleDramaRoute videos（假 host 拒绝真实提交）
  approvalOutcome = 'allowed-once'
  const genAllowed = await execTool('agnes_drama_generate', { drama_id: remakeId, scope: 'missing', cost_per_second: 2 })
  check('agnes_drama_generate approved: queues shots with short cost summary',
    genAllowed.ok && genAllowed.value.ok === true && genAllowed.value.queued === 2
    && Array.isArray(genAllowed.value.shots) && genAllowed.value.shots.length === 2
    && genAllowed.value.shots.includes(1) && genAllowed.value.shots.includes(2)
    && genAllowed.value.costPerSecond === 2 && genAllowed.value.priced === true
    && genAllowed.value.estCost === 12 && approvalReasons.length === 2
    && approvalReasons[1].reason.includes('≈ ¥12'),
    JSON.stringify(genAllowed.value))
  await new Promise(resolve => setTimeout(resolve, 400))
  check('approved generate actually invoked the drama video route with the host',
    hostCalls.some(c => c.vendor === 'agnes' && c.endpoint === '/v1/videos'),
    JSON.stringify(hostCalls.map(c => `${c.vendor}:${c.endpoint}`)).slice(0, 200))
  const remakeAfterGen = JSON.parse(readFileSync(remakeTaskPath, 'utf8'))
  check('background generation failure is isolated (fake host threw, no real charge)',
    remakeAfterGen.video_results.every(v => v.status === 'failed' || v.status === 'pending')
    && remakeAfterGen.video_results.every(v => (v.versions || []).every(ver => ver.status !== 'completed')),
    JSON.stringify(remakeAfterGen.video_results.map(v => v.status)))

  // 没有需要生成的镜头时不请求审批
  const approvalCountBeforeZero = approvalReasons.length
  const genZero = await execTool('agnes_drama_generate', { drama_id: jianId, scope: 'missing' })
  check('agnes_drama_generate with nothing to generate: queued 0, no approval prompt',
    genZero.ok && genZero.value.ok === true && genZero.value.queued === 0
    && approvalReasons.length === approvalCountBeforeZero, JSON.stringify(genZero.value))
  const genBadScope = await execTool('agnes_drama_generate', { drama_id: remakeId, scope: 'all-in' })
  check('agnes_drama_generate rejects unknown scope', genBadScope.ok === false && genBadScope.error.includes('scope'), genBadScope.error)

  // 审核
  const reviewApprove = await execTool('agnes_drama_review', { drama_id: jianId, shot_index: 1, action: 'approve', version_id: 'v1' })
  check('agnes_drama_review approve returns compact review status',
    reviewApprove.ok && reviewApprove.value.ok === true && reviewApprove.value.action === 'approve'
    && reviewApprove.value.reviewStatus === 'approved' && typeof reviewApprove.value.preflightReady === 'boolean'
    && !('report' in reviewApprove.value), JSON.stringify(reviewApprove.value))
  const reviewRework = await execTool('agnes_drama_review', { drama_id: remakeId, shot_index: 1, action: 'rework', reason: '人脸漂移' })
  check('agnes_drama_review rework works', reviewRework.ok && reviewRework.value.ok === true
    && reviewRework.value.reviewStatus === 'rework', JSON.stringify(reviewRework))
  const reviewBadAction = await execTool('agnes_drama_review', { drama_id: jianId, shot_index: 1, action: 'delete' })
  check('agnes_drama_review rejects unknown action', reviewBadAction.ok === false && reviewBadAction.error.includes('审核动作'), reviewBadAction.error)
  const reviewBadReason = await execTool('agnes_drama_review', { drama_id: jianId, shot_index: 1, action: 'rework', reason: '随便写' })
  check('agnes_drama_review rejects unknown rework reason', reviewBadReason.ok === false && reviewBadReason.error.includes('reason 不合法'), reviewBadReason.error)
  const reviewBadShot = await execTool('agnes_drama_review', { drama_id: jianId, shot_index: 99, action: 'approve' })
  check('agnes_drama_review nonexistent shot returns readable error', reviewBadShot.ok === false && reviewBadShot.error.includes('镜头 99 不存在'), reviewBadShot.error)
  const reviewMissing = await execTool('agnes_drama_review', { drama_id: 'nosuchtask4', shot_index: 1, action: 'approve' })
  check('agnes_drama_review cross-project missing id returns readable error', reviewMissing.ok === false && reviewMissing.error.includes('不存在'), reviewMissing.error)

  // 合成
  const composeRes = await execTool('agnes_drama_compose', { drama_id: jianId, subtitles: false })
  const composeFile = composeRes.value?.file
  check('agnes_drama_compose merges approved shots into a final cut',
    composeRes.ok && composeRes.value.ok === true
    && (composeFile === 'final.mp4' || composeFile === 'final-voiced.mp4')
    && composeRes.value.url === `/agnes-studio/api/media/${jianId}/${composeFile}`
    && composeRes.value.shots === 1 && composeRes.value.duration > 0.5 && composeRes.value.voiced === 1
    && existsSync(join(jianDir, composeFile)),
    JSON.stringify(composeRes).slice(0, 400))
  const composeFail = await execTool('agnes_drama_compose', { drama_id: remakeId })
  check('agnes_drama_compose reports preflight failure readably (no approved shots)',
    composeFail.ok === false && composeFail.error.length > 0 && composeFail.error.includes('合成'), composeFail.error)
  const composeMissing = await execTool('agnes_drama_compose', { drama_id: 'nosuchtask5' })
  check('agnes_drama_compose cross-project missing id returns readable error', composeMissing.ok === false && composeMissing.error.includes('不存在'), composeMissing.error)

  check('no test drama directories leak into the real dataRoot', dataRoot.startsWith(baseTmp))
} catch (error) {
  console.error('\n  ❌ smoke 执行中断：', error)
  failures.push('unexpected exception')
} finally {
  try { rmSync(baseTmp, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('全部通过 ✅')
