/**
 * 1.3.0 W3 冒烟：宿主新路由（质量评分 / 美学分 / 一版多裁 / 插帧 / 超分）
 * + 客户端 bundle 对新按钮与接口路径的断言。
 *
 * 设计取舍：
 *  - 不触网：美学分路由只测参数校验 / 未知 ref 404（视觉模型真调用会出网）；
 *  - 真跑 ffmpeg：用 testsrc2 生成测试图 / 1.5 秒测试视频，验证评分、裁切、
 *    插帧的输出文件与响应 URL 可反向映射到媒体路由；
 *  - 所有测试产物放在 dataRoot 下带 pid 的唯一目录里，结束时清理。
 */
import { readFileSync, rmSync, existsSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = pathToFileURL(join(root, 'lib', 'index.js')).href
const clientPath = join(root, 'lib', 'client.js')
// 1.4.0 A1：数据根默认在 $DSH_PROFILE_DIR/agnes-studio（或 $DSH_HOME），不再是 /tmp。
// 冒烟必须显式隔离：DSH_AGNES_STUDIO_DATA 指向本次测试自己的临时目录。
const dataRoot = mkdtempSync(join(tmpdir(), 'dsh-ui13-'))
process.env.DSH_AGNES_STUDIO_DATA = dataRoot

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

const runFfmpeg = (args) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' })
  return r.status === 0 && !r.error
}

console.log('dsh-agnes-studio 1.3.0 W3 smoke test\n')

let mod
try {
  mod = await import(entry)
} catch (error) {
  console.error('  ❌ host bundle failed to import:', error.message)
  process.exit(1)
}

// ── A. re-exports（供宿主侧/冒烟直接驱动引擎）────────────────────────────
check('re-exports quality engine functions',
  ['scoreImage', 'scoreImages', 'pickBest', 'scoreAesthetics', 'parseAestheticsResponse']
    .every((k) => typeof mod[k] === 'function'))
check('re-exports PLATFORM_PROFILES (8 platforms)',
  Array.isArray(mod.PLATFORM_PROFILES) && mod.PLATFORM_PROFILES.length === 8
    && ['douyin', 'kuaishou', 'wechat-channels', 'xiaohongshu', 'bilibili', 'youtube', 'youtube-shorts', 'square']
      .every((id) => mod.PLATFORM_PROFILES.some((p) => p.id === id)),
  JSON.stringify((mod.PLATFORM_PROFILES ?? []).map((p) => p.id)))
check('re-exports ffmpeg post helpers',
  ['interpolateFps', 'probeSuperResolution', 'superResolve'].every((k) => typeof mod[k] === 'function'))
check('parseAestheticsResponse remains pure and tolerant',
  mod.parseAestheticsResponse('```json\n{"aesthetic":88,"notes":"ok"}\n```')?.ok === true
    && mod.parseAestheticsResponse('not json')?.ok === false)

// ── 注册路由（假 webServer，与 smoke-host 同法）───────────────────────────
const routes = []
const ctx = {
  webServer: {
    register(route) {
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
    getOrigin: () => 'http://127.0.0.1:3099',
  },
  systemPrompt: { section() { return () => {} } },
  credentials: {
    requested: [],
    async resolve(ref) {
      this.requested.push(ref)
      return { value: 'test-key', source: 'file' }
    },
  },
  llm: {
    listProviders() { return [] },
    async listModels() { return [] },
  },
  effect(fn) {
    const dispose = fn()
    return () => { if (typeof dispose === 'function') dispose() }
  },
}
mod.apply(ctx)
const route = routes.find((r) => r.path === '/agnes-studio/api')
check('host route /agnes-studio/api registered', route !== undefined && typeof route.handler === 'function')

const call = async (method, url, payload) => {
  const res = {
    status: null,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(code, extra) { this.status = code; Object.assign(this.headers, extra ?? {}) },
    end(body) { this.body = body },
  }
  const raw = payload === undefined ? undefined : (typeof payload === 'string' ? payload : JSON.stringify(payload))
  const req = {
    method,
    url,
    headers: {},
    on(event, cb) {
      if (event === 'data' && raw !== undefined) cb(Buffer.from(raw, 'utf8'))
      if (event === 'end') cb()
      return this
    },
  }
  try {
    await route.handler(req, res)
  } catch (e) {
    return { status: -1, raw: String(e), json: null }
  }
  let json = null
  try { json = JSON.parse(res.body ?? 'null') } catch { /* 非 JSON 响应 */ }
  return { status: res.status, raw: res.body, json }
}

// ── 测试素材（唯一目录，结束清理）─────────────────────────────────────────
const uniq = `smokeui13${process.pid}${Date.now().toString(36)}`
const agentDir = join(dataRoot, 'agent', uniq)
const dramaId = `smokeui13_${process.pid}`
const dramaDir = join(dataRoot, 'dramas', dramaId)
const imageFile = join(agentDir, 'images', 'sharp.png')
const blackFile = join(agentDir, 'images', 'black.png')
const badFile = join(agentDir, 'images', 'bad.png')
const videoFile = join(agentDir, 'videos', 'clip.mp4')
const dramaVideo = join(dramaDir, 'final.mp4')
const imageUrl = `/agnes-studio/api/media/agent/${uniq}/images/sharp.png`
const relImage = `agent/${uniq}/images/sharp.png`
const videoUrl = `/agnes-studio/api/media/agent/${uniq}/videos/clip.mp4`
const dramaVideoUrl = `/agnes-studio/api/media/${dramaId}/final.mp4`

let setupOk = true
try {
  mkdirSync(dirname(imageFile), { recursive: true })
  mkdirSync(dirname(videoFile), { recursive: true })
  mkdirSync(dramaDir, { recursive: true })
  const imgOk = runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=1', '-frames:v', '1', imageFile])
  const blackOk = runFfmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=320x240', '-frames:v', '1', blackFile])
  const vidOk = runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-t', '1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', videoFile,
  ])
  setupOk = imgOk && blackOk && vidOk
  if (!setupOk) console.log('    · ffmpeg 生成测试素材失败')
  if (setupOk) {
    writeFileSync(join(dramaDir, 'final.mp4'), readFileSync(videoFile))
    writeFileSync(badFile, Buffer.from('this is not a png file'))
  }
} catch (e) {
  setupOk = false
  console.log('    · 测试素材准备异常：', e.message)
}
check('ffmpeg generated test image + video fixtures', setupOk)

try {
  if (setupOk) {
    // ── B1. quality/score：真实 ffmpeg 评分 + 两种 ref 形式 + best ─────────
    const score = await call('POST', '/agnes-studio/api/quality/score', {
      refs: [imageUrl, relImage, `/agnes-studio/api/media/${dramaId}/../${dramaId}/x.png`, blackFile],
    })
    check('quality/score rejects unknown/traversal ref with 4xx', score.status >= 400 && score.status < 500, `${score.status} ${score.raw}`)

    // 把同一张图复制到 drama 目录，验证 drama 的 URL 与 rel 两种 ref
    const dramaImageFile = join(dramaDir, 'still.png')
    writeFileSync(dramaImageFile, readFileSync(imageFile))
    const scoreOk = await call('POST', '/agnes-studio/api/quality/score', {
      refs: [
        imageUrl,
        relImage,
        `/agnes-studio/api/media/${dramaId}/still.png`,
        `dramas/${dramaId}/still.png`,
        `/agnes-studio/api/media/agent/${uniq}/images/black.png`,
        `/agnes-studio/api/media/agent/${uniq}/images/bad.png`,
      ],
    })
    check('quality/score answers 200 ok', scoreOk.status === 200 && scoreOk.json?.ok === true, String(scoreOk.status))
    const results = scoreOk.json?.results ?? []
    check('quality/score returns one result per ref', results.length === 6, String(results.length))
    check('quality/score accepts URL and dataRoot-relative refs',
      results[0]?.ok === true && results[0]?.score > 0
        && results[1]?.url === results[0]?.url
        && results[2]?.ok === true && results[2]?.url === `/agnes-studio/api/media/${dramaId}/still.png`
        && results[3]?.url === results[2]?.url,
      JSON.stringify(results.slice(0, 4).map((r) => ({ ok: r.ok, score: r.score, url: r.url }))))
    check('quality/score marks pure color as invalid (not crash)',
      results[4]?.ok === true && results[4]?.valid === false && results[4]?.score === 0,
      JSON.stringify(results[4]))
    check('quality/score isolates a single bad image as ok:false',
      results[5]?.ok === false && typeof results[5]?.error === 'string' && results[5].error.length > 0,
      JSON.stringify(results[5]))
    const top = scoreOk.json?.top ?? []
    check('quality/score top marks the best entry with index',
      top.length > 0 && top[0]?.best === true && typeof top[0]?.index === 'number'
        && top[0].score === Math.max(...results.filter((r) => r.ok && r.valid).map((r) => r.score)),
      JSON.stringify(top.slice(0, 2)))
    check('quality/score results carry best flag on top index',
      results.filter((r) => r.best === true).length === 1 && results[top[0]?.index]?.best === true)

    const scoreEmpty = await call('POST', '/agnes-studio/api/quality/score', { refs: [] })
    check('quality/score rejects empty refs with 400', scoreEmpty.status === 400, String(scoreEmpty.status))
    const scoreTooMany = await call('POST', '/agnes-studio/api/quality/score', {
      refs: Array.from({ length: 17 }, () => imageUrl),
    })
    check('quality/score rejects >16 refs with 400', scoreTooMany.status === 400 && /16/.test(scoreTooMany.json?.error ?? ''), String(scoreTooMany.status))
    const scoreMissing = await call('POST', '/agnes-studio/api/quality/score', { refs: [`agent/${uniq}/images/nope.png`] })
    check('quality/score unknown ref is 404', scoreMissing.status === 404 && typeof scoreMissing.json?.error === 'string', String(scoreMissing.status))
    const scoreAbs = await call('POST', '/agnes-studio/api/quality/score', { refs: ['/etc/passwd'] })
    check('quality/score rejects absolute paths outside dataRoot', scoreAbs.status === 400, String(scoreAbs.status))
    const scoreGet = await call('GET', '/agnes-studio/api/quality/score')
    check('quality/score GET is 405', scoreGet.status === 405, String(scoreGet.status))
    const scoreUrls = await call('POST', '/agnes-studio/api/quality/score', { urls: [imageUrl] })
    check('quality/score accepts urls alias', scoreUrls.status === 200 && (scoreUrls.json?.results ?? []).length === 1, String(scoreUrls.status))

    // ── B2. quality/vision：只测参数校验 / 未知 ref（不触网）────────────────
    const visionEmpty = await call('POST', '/agnes-studio/api/quality/vision', { refs: [] })
    check('quality/vision rejects empty refs with 400', visionEmpty.status === 400, String(visionEmpty.status))
    const visionNoRefs = await call('POST', '/agnes-studio/api/quality/vision', {})
    check('quality/vision rejects missing refs with 400', visionNoRefs.status === 400, String(visionNoRefs.status))
    const visionTooMany = await call('POST', '/agnes-studio/api/quality/vision', {
      refs: Array.from({ length: 17 }, () => imageUrl),
    })
    check('quality/vision rejects >16 refs with 400', visionTooMany.status === 400, String(visionTooMany.status))
    const visionUnknown = await call('POST', '/agnes-studio/api/quality/vision', { refs: [`agent/${uniq}/images/nope.png`] })
    check('quality/vision unknown ref is 404 (no network)', visionUnknown.status === 404 && typeof visionUnknown.json?.error === 'string', String(visionUnknown.status))
    const visionBadRef = await call('POST', '/agnes-studio/api/quality/vision', {
      refs: [imageUrl], reference: `agent/${uniq}/images/no-ref.png`,
    })
    check('quality/vision unknown reference is 404 (no network)', visionBadRef.status === 404 && /参考图/.test(visionBadRef.json?.error ?? ''), `${visionBadRef.status} ${visionBadRef.raw}`)
    const visionGet = await call('GET', '/agnes-studio/api/quality/vision')
    check('quality/vision GET is 405', visionGet.status === 405, String(visionGet.status))

    // ── B3. crop：真实 1.5s 视频裁一个平台，验证文件与 URL 映射 ──────────
    const crop = await call('POST', '/agnes-studio/api/crop', { ref: videoUrl, profiles: ['square'] })
    const cropOut = crop.json?.outputs?.[0]
    check('crop answers 200 ok with square output',
      crop.status === 200 && crop.json?.ok === true && cropOut?.ok === true && cropOut?.file === 'crop-square.mp4',
      `${crop.status} ${String(crop.raw).slice(0, 240)}`)
    check('crop output file exists in source dir crops/',
      existsSync(join(agentDir, 'videos', 'crops', 'crop-square.mp4')))
    check('crop output url maps back to media route',
      cropOut?.url === `/agnes-studio/api/media/agent/${uniq}/videos/crops/crop-square.mp4`, String(cropOut?.url))
    check('crop report shows 1080×1080 square dimensions',
      cropOut?.width === 1080 && cropOut?.height === 1080, `${cropOut?.width}x${cropOut?.height}`)
    const cropImage = await call('POST', '/agnes-studio/api/crop', { ref: imageUrl, profiles: ['square'] })
    check('crop rejects image input with readable 400', cropImage.status === 400 && /视频/.test(cropImage.json?.error ?? ''), String(cropImage.status))
    const cropMissing = await call('POST', '/agnes-studio/api/crop', { ref: `agent/${uniq}/videos/nope.mp4` })
    check('crop unknown ref is 404', cropMissing.status === 404, String(cropMissing.status))
    const cropGet = await call('GET', '/agnes-studio/api/crop')
    check('crop GET is 405', cropGet.status === 405, String(cropGet.status))

    // ── B4. interpolate：drama 成片真跑，验证 final-60fps.mp4 与 URL ───────
    const interp = await call('POST', '/agnes-studio/api/post/interpolate', { ref: dramaVideoUrl })
    check('interpolate answers 200 ok',
      interp.status === 200 && interp.json?.ok === true && interp.json?.file === 'final-60fps.mp4',
      `${interp.status} ${String(interp.raw).slice(0, 240)}`)
    check('interpolate url maps to drama media route',
      interp.json?.url === `/agnes-studio/api/media/${dramaId}/final-60fps.mp4`, String(interp.json?.url))
    check('interpolate output file exists with ~60fps',
      existsSync(join(dramaDir, 'final-60fps.mp4'))
        && typeof interp.json?.outputFps === 'number' && interp.json.outputFps >= 55 && interp.json.outputFps <= 65,
      String(interp.json?.outputFps))
    const interpBadFps = await call('POST', '/agnes-studio/api/post/interpolate', { ref: dramaVideoUrl, fps: 5 })
    check('interpolate invalid fps returns readable ok:false',
      interpBadFps.status === 200 && interpBadFps.json?.ok === false && /帧率/.test(interpBadFps.json?.error ?? ''),
      String(interpBadFps.raw).slice(0, 200))
    const interpImage = await call('POST', '/agnes-studio/api/post/interpolate', { ref: imageUrl })
    check('interpolate rejects non-video with readable 400', interpImage.status === 400 && /视频/.test(interpImage.json?.error ?? ''), String(interpImage.status))
    const interpMissing = await call('POST', '/agnes-studio/api/post/interpolate', { ref: `agent/${uniq}/videos/nope.mp4` })
    check('interpolate unknown ref is 404', interpMissing.status === 404, String(interpMissing.status))

    // ── B5. superres-probe / superresolve ─────────────────────────────────
    const probe = await call('GET', '/agnes-studio/api/post/superres-probe')
    check('superres-probe answers 200 { ok:true, available, gpu }',
      probe.status === 200 && probe.json?.ok === true
        && typeof probe.json?.available === 'boolean' && typeof probe.json?.gpu === 'boolean',
      `${probe.status} ${String(probe.raw).slice(0, 200)}`)
    check('superres-probe on this host reports unavailable with a reason',
      probe.json?.available === false && typeof probe.json?.reason === 'string' && probe.json.reason.length > 0,
      String(probe.raw).slice(0, 240))
    const probePost = await call('POST', '/agnes-studio/api/post/superres-probe', {})
    check('superres-probe POST is 405', probePost.status === 405, String(probePost.status))

    const srMissing = await call('POST', '/agnes-studio/api/post/superresolve', { ref: `agent/${uniq}/images/nope.png` })
    check('superresolve unknown ref is 404 with readable error',
      srMissing.status === 404 && srMissing.json?.ok === false && typeof srMissing.json?.error === 'string',
      `${srMissing.status} ${String(srMissing.raw).slice(0, 200)}`)
    const srVideo = await call('POST', '/agnes-studio/api/post/superresolve', { ref: dramaVideoUrl, scale: 2 })
    check('superresolve video input returns readable ok:false',
      srVideo.status === 200 && srVideo.json?.ok === false && /图片/.test(srVideo.json?.error ?? ''),
      `${srVideo.status} ${String(srVideo.raw).slice(0, 240)}`)
    const srScale = await call('POST', '/agnes-studio/api/post/superresolve', { ref: imageUrl, scale: 3 })
    check('superresolve invalid scale returns readable ok:false',
      srScale.status === 200 && srScale.json?.ok === false && /2 或 4/.test(srScale.json?.error ?? ''),
      String(srScale.raw).slice(0, 200))
    if (probe.json?.available === false) {
      const srUnavailable = await call('POST', '/agnes-studio/api/post/superresolve', { ref: imageUrl, scale: 2 })
      check('superresolve image when component missing returns unavailable + error',
        srUnavailable.status === 200 && srUnavailable.json?.ok === false
          && srUnavailable.json?.unavailable === true && typeof srUnavailable.json?.error === 'string',
        String(srUnavailable.raw).slice(0, 240))
    }
  }
} finally {
  // 清理测试产生的文件（agent 唯一目录 + drama 唯一目录 + 可能的 crops）
  try { rmSync(agentDir, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(dramaDir, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(dataRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

// ── C. 客户端 bundle 断言：新按钮与接口路径都已进产物 ────────────────────
let clientSource = ''
try { clientSource = readFileSync(clientPath, 'utf8') } catch { /* missing bundle */ }
check('client bundle readable', clientSource.length > 0)
const has = (s) => clientSource.includes(s)
check('client ships quality/score endpoint', has('/agnes-studio/api/quality/score'))
check('client ships quality/vision endpoint', has('/agnes-studio/api/quality/vision'))
check('client ships crop endpoint', has('/agnes-studio/api/crop'))
check('client ships interpolate endpoint', has('/agnes-studio/api/post/interpolate'))
check('client ships superres probe endpoint', has('/agnes-studio/api/post/superres-probe'))
check('client ships superresolve endpoint', has('/agnes-studio/api/post/superresolve'))
check('client ships publish-copy.json download', has('publish-copy.json'))
check('client ships quality score button text', has('质量评分 / 挑最佳'))
check('client ships best/grade badges', has('· 最佳') && has('未分级'))
check('client ships aesthetics button + reference toggle',
  has('美学分') && has('设为参考') && has('取消参考') && has('人脸一致性'))
check('client ships single-platform crop / interpolate / superres buttons',
  has('一版多裁（8 平台）') && has('插帧 60fps') && has('超分 ×2（可选）'))
check('client ships platform multi-select for delivery', has('投稿平台（已选 ') && has('分平台文案（'))
check('client ships publish platform names',
  has('抖音') && has('快手') && has('视频号') && has('小红书') && has('西瓜视频') && has('YouTube Shorts'))
check('client ships honest superres unavailable reason display', has('超分不可用（可选组件）'))

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
process.exit(0)
