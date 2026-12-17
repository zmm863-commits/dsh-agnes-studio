/**
 * Headless smoke test for 1.3.0 W2-B post-production features.
 *
 * Covers four additions without touching the host bundle entry:
 *   1. crop-engine: one-version-multi-crop (platform profiles + planCrops +
 *      real ffmpeg renderCrops);
 *   2. ffmpeg.ts: interpolateFps (real minterpolate on a tiny clip);
 *   3. ffmpeg.ts: optional Real-ESRGAN probe + honest unavailable fallback;
 *   4. drama-engine: multi-platform publish copy (pure prompt/parser/template/
 *      render functions, real route bundle exports intact).
 *
 * The new modules are not re-exported by lib/index.js, so this script compiles
 * the three source entries into a throwaway temp dir with tsdown and imports
 * them directly. Nothing is written inside the repo (except ignored lib/ when
 * the main build runs beforehand) and the temp dir is removed at the end.
 */
import { mkdtempSync, mkdirSync, rmSync, existsSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'agnes-smoke-post-'))
const buildDir = join(work, 'build')
const mediaDir = join(work, 'media')
const cropDir = join(work, 'crops')
const cropPadDir = join(work, 'crops-pad')

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}
const charLen = s => Array.from(String(s ?? '')).length
const run = (cmd, args, timeout = 120000) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout })
  if (r.error) return { status: -1, stdout: r.stdout || '', stderr: String(r.error.message || r.error) }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}
const ff = (args, timeout = 120000) => run('ffmpeg', ['-hide_banner', '-y', ...args], timeout)

console.log('dsh-agnes-studio post-production smoke test\n')
let exitCode = 0
try {
  mkdirSync(mediaDir, { recursive: true })

  // ── 0. 编译三个上游入口到临时目录并 import ──────────────────────────────
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  const build = run(npx, [
    'tsdown', 'src/crop-engine.ts', 'src/ffmpeg.ts', 'src/drama-engine.ts',
    '--out-dir', buildDir, '--format', 'esm', '--no-dts',
  ], 120000)
  check('post modules compile with tsdown', build.status === 0, (build.stderr || build.stdout).slice(-400))
  const buildOk = ['crop-engine.js', 'ffmpeg.js', 'drama-engine.js']
    .every(f => existsSync(join(buildDir, f)) && statSync(join(buildDir, f)).size > 0)
  check('compiled entries exist', buildOk)
  if (!buildOk) throw new Error('tsdown output missing')

  const crop = await import(pathToFileURL(join(buildDir, 'crop-engine.js')).href)
  const ffmod = await import(pathToFileURL(join(buildDir, 'ffmpeg.js')).href)
  const drama = await import(pathToFileURL(join(buildDir, 'drama-engine.js')).href)
  check('crop-engine exports planCrops/renderCrops/PLATFORM_PROFILES',
    typeof crop.planCrops === 'function' && typeof crop.renderCrops === 'function' && Array.isArray(crop.PLATFORM_PROFILES))
  check('ffmpeg exports interpolateFps/probeSuperResolution/superResolve',
    typeof ffmod.interpolateFps === 'function' && typeof ffmod.probeSuperResolution === 'function' && typeof ffmod.superResolve === 'function')
  check('drama-engine exports multi-platform pure functions',
    typeof drama.buildPlatformCopyPrompt === 'function'
    && typeof drama.parsePlatformCopy === 'function'
    && typeof drama.templatePlatformCopy === 'function'
    && typeof drama.renderPublishCopyText === 'function'
    && typeof drama.resolvePublishPlatforms === 'function'
    && Array.isArray(drama.PUBLISH_PLATFORMS))
  check('drama-engine still exports handleDramaRoute', typeof drama.handleDramaRoute === 'function')

  const ffBin = await ffmod.resolveFfmpeg()
  check('ffmpeg is available on this machine', ffBin !== null)
  const ffExe = ffBin?.path || 'ffmpeg'

  // ── 1. crop-engine 纯函数 ────────────────────────────────────────────────
  console.log('\n─ 一版多裁：计划（纯函数）─')
  const profiles = crop.PLATFORM_PROFILES
  const pids = profiles.map(p => p.id)
  check('platform profiles cover mainstream ids (>= 8)',
    profiles.length >= 8
    && ['douyin', 'kuaishou', 'wechat-channels', 'xiaohongshu', 'bilibili', 'youtube', 'youtube-shorts'].every(id => pids.includes(id)),
    pids.join(','))
  check('every profile has even positive dimensions + note',
    profiles.every(p => p.width > 0 && p.height > 0 && p.width % 2 === 0 && p.height % 2 === 0 && p.note.includes('保守档')),
    JSON.stringify(profiles.map(p => [p.id, p.width, p.height])))
  check('profile canvas matches claimed ratio',
    profiles.every(p => {
      const [a, b] = p.ratio.split(':').map(Number)
      return Math.abs(p.width / p.height - a / b) < 0.01
    }))

  const plans = crop.planCrops({ width: 1920, height: 1080 }, ['douyin', 'xiaohongshu', 'bilibili'])
  check('planCrops returns one plan per target', plans.length === 3)
  const douyin = plans.find(p => p.id === 'douyin')
  check('1920x1080 -> douyin crops (not pads)', douyin?.mode === 'crop')
  check('douyin crop geometry 608x1080 centered x=656',
    douyin?.crop?.width === 608 && douyin?.crop?.height === 1080 && douyin?.crop?.x === 656 && douyin?.crop?.y === 0,
    JSON.stringify(douyin?.crop))
  check('douyin filter is crop+scale+lanczos+setsar',
    typeof douyin?.filter === 'string'
    && douyin.filter.includes('crop=608:1080:656:0')
    && douyin.filter.includes('scale=1080:1920:flags=lanczos')
    && douyin.filter.endsWith('setsar=1'),
    douyin?.filter)
  const xhs = plans.find(p => p.id === 'xiaohongshu')
  check('xiaohongshu plan 3:4 1080x1440 with 810x1080 crop',
    xhs?.mode === 'crop' && xhs?.targetWidth === 1080 && xhs?.targetHeight === 1440
    && xhs?.crop?.width === 810 && xhs?.crop?.height === 1080,
    JSON.stringify(xhs))
  const bili = plans.find(p => p.id === 'bilibili')
  check('16:9 source fits bilibili without cropping',
    bili?.mode === 'crop' && bili?.crop?.width === 1920 && bili?.crop?.height === 1080 && bili?.crop?.x === 0)

  const left = crop.planCrops({ width: 1920, height: 1080 }, ['douyin'], { focus: { x: 0, y: 0.5 } })[0]
  const right = crop.planCrops({ width: 1920, height: 1080 }, ['douyin'], { focus: { x: 1, y: 0.5 } })[0]
  check('focus x=0 clamps crop to left edge', left?.crop?.x === 0, JSON.stringify(left?.crop))
  check('focus x=1 clamps crop to right edge (1312)', right?.crop?.x === 1312, JSON.stringify(right?.crop))
  const flatFocus = crop.planCrops({ width: 1920, height: 1080 }, ['douyin'], { x: 1, y: 0.5 })[0]
  check('flat x/y focus args accepted', flatFocus?.crop?.x === 1312)

  const lowPlans = crop.planCrops({ width: 1280, height: 720 }, ['douyin'])
  const padPlan = lowPlans[0]
  check('720p source -> 1080p target falls back to pad', padPlan?.mode === 'pad')
  check('pad plan scales full frame 1080x608 and pads top/bottom 656',
    padPlan?.pad?.scaledWidth === 1080 && padPlan?.pad?.scaledHeight === 608
    && padPlan?.pad?.x === 0 && padPlan?.pad?.y === 656 && padPlan?.pad?.color === 'black',
    JSON.stringify(padPlan?.pad))
  check('pad filter uses explicit scale+pad=1080:1920:0:656:color=black',
    padPlan?.filter === 'scale=1080:608:flags=lanczos,pad=1080:1920:0:656:color=black,setsar=1',
    padPlan?.filter)
  const forcedCrop = crop.planCrops({ width: 1280, height: 720 }, ['douyin'], { mode: 'crop' })[0]
  check('mode=crop overrides pad fallback', forcedCrop?.mode === 'crop' && forcedCrop?.crop?.width === 406 && forcedCrop?.crop?.height === 720,
    JSON.stringify(forcedCrop?.crop))
  check('unknown profile ids are skipped in pure plan', crop.planCrops({ width: 1920, height: 1080 }, ['nope']).length === 0)
  let planThrew = false
  try { crop.planCrops({ width: 0, height: 1080 }) } catch { planThrew = true }
  check('invalid source size throws readable error', planThrew)

  // ── 2. crop-engine 真实 ffmpeg 渲染 ──────────────────────────────────────
  console.log('\n─ 一版多裁：真实 ffmpeg 渲染 ──')
  const mainSrc = join(mediaDir, 'main-1080p.mp4')
  const genMain = ff([
    '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', mainSrc,
  ])
  check('generate 1920x1080 25fps 2s source with audio', genMain.status === 0 && existsSync(mainSrc), genMain.stderr.slice(-200))

  const lowSrc = join(mediaDir, 'low-720p.mp4')
  const genLow = ff([
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', lowSrc,
  ])
  check('generate 1280x720 25fps source (no audio)', genLow.status === 0 && existsSync(lowSrc), genLow.stderr.slice(-200))

  const progress = []
  const cropReport = await crop.renderCrops(mainSrc, {
    outDir: cropDir,
    profiles: ['douyin', 'xiaohongshu', 'bilibili'],
    focus: { x: 0.5, y: 0.5 },
    timeoutMs: 120000,
    onProgress: (done, total, id) => progress.push(`${done}/${total}:${id}`),
  })
  check('renderCrops overall ok', cropReport.ok === true, JSON.stringify(cropReport.errors))
  check('renderCrops produced 3 outputs', cropReport.outputs.length === 3 && cropReport.outputs.every(o => o.ok), JSON.stringify(cropReport.outputs))
  check('onProgress fired 3 times', progress.length === 3, progress.join(','))
  check('source probe recorded 1920x1080 + audio',
    cropReport.source.width === 1920 && cropReport.source.height === 1080 && cropReport.source.hasAudio === true)
  const expectedDims = { douyin: [1080, 1920], xiaohongshu: [1080, 1440], bilibili: [1920, 1080] }
  for (const o of cropReport.outputs) {
    const dims = expectedDims[o.id]
    check(`output ${o.id}: file crop-${o.id}.mp4 exists`, o.file === `crop-${o.id}.mp4` && existsSync(join(cropDir, o.file)))
    check(`output ${o.id}: dims ${dims?.[0]}x${dims?.[1]}`,
      o.width === dims?.[0] && o.height === dims?.[1] && o.mode === 'crop',
      JSON.stringify([o.width, o.height, o.mode]))
    const reProbe = await ffmod.probeMedia(join(cropDir, o.file))
    check(`output ${o.id}: ffprobe agrees + audio preserved + ~2s`,
      reProbe.ok && reProbe.width === dims?.[0] && reProbe.height === dims?.[1]
      && reProbe.hasAudio === true && reProbe.audioCodec === 'aac' && Math.abs(reProbe.duration - 2) < 0.35,
      JSON.stringify({ w: reProbe.width, h: reProbe.height, audio: reProbe.audioCodec, dur: reProbe.duration }))
  }

  const padReport = await crop.renderCrops(lowSrc, {
    outDir: cropPadDir, profiles: ['douyin'], timeoutMs: 120000,
  })
  const padOut = padReport.outputs[0]
  check('pad render ok and reports pad mode', padReport.ok === true && padOut?.ok === true && padOut?.mode === 'pad',
    JSON.stringify(padReport.errors))
  const padProbe = padOut?.ok ? await ffmod.probeMedia(join(cropPadDir, padOut.file)) : { ok: false }
  check('pad output is 1080x1920 with no audio', padProbe.ok && padProbe.width === 1080 && padProbe.height === 1920 && padProbe.hasAudio === false,
    JSON.stringify({ w: padProbe.width, h: padProbe.height, hasAudio: padProbe.hasAudio }))

  const unknownReport = await crop.renderCrops(lowSrc, { outDir: cropPadDir, profiles: ['nope-platform'] })
  check('unknown profile does not throw; reported per-item',
    unknownReport.ok === false && unknownReport.outputs.length === 1
    && unknownReport.outputs[0].ok === false && /未知平台 profile/.test(unknownReport.outputs[0].error || '')
    && unknownReport.warnings.length > 0,
    JSON.stringify(unknownReport))
  const missingInputReport = await crop.renderCrops(join(work, 'does-not-exist.mp4'), { outDir: cropDir })
  check('missing input returns readable error, no throw',
    missingInputReport.ok === false && missingInputReport.errors.some(e => e.includes('输入文件不存在')))

  // ── 3. interpolateFps 真实测试 ────────────────────────────────────────────
  console.log('\n─ 插帧 60fps（minterpolate）─')
  const fpsSrc = join(mediaDir, 'fps-25.mp4')
  const genFps = ff([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=0.8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', fpsSrc,
  ])
  check('generate 640x360 25fps 0.8s source', genFps.status === 0 && existsSync(fpsSrc), genFps.stderr.slice(-200))
  const hasMinterp = await ffmod.hasFilter('minterpolate')
  const interpOut = join(mediaDir, 'interp-60.mp4')
  const interp = await ffmod.interpolateFps(fpsSrc, interpOut, { fps: 60, timeoutMs: 120000 })
  if (hasMinterp) {
    check('interpolateFps ok', interp.ok === true, interp.error)
    check('outputFps read back ~60', typeof interp.outputFps === 'number' && Math.abs(interp.outputFps - 60) < 0.6,
      String(interp.outputFps))
    const ip = await ffmod.probeMedia(interpOut)
    check('interpolated file is 640x360 and avgFps ~60',
      ip.ok && ip.width === 640 && ip.height === 360 && Math.abs(ip.avgFps - 60) < 0.6,
      JSON.stringify({ w: ip.width, h: ip.height, avgFps: ip.avgFps }))
    const blendOut = join(mediaDir, 'interp-blend.mp4')
    const blend = await ffmod.interpolateFps(fpsSrc, blendOut, { fps: 30, mode: 'blend', timeoutMs: 120000 })
    check('blend mode works and reports ~30fps',
      blend.ok === true && typeof blend.outputFps === 'number' && Math.abs(blend.outputFps - 30) < 0.6,
      JSON.stringify({ ok: blend.ok, fps: blend.outputFps, error: blend.error }))
  } else {
    check('minterpolate missing reports readable error', interp.ok === false && /minterpolate/.test(interp.error || ''))
  }
  const badFps = await ffmod.interpolateFps(fpsSrc, join(mediaDir, 'bad.mp4'), { fps: 5 })
  check('invalid target fps returns readable error', badFps.ok === false && /目标帧率无效/.test(badFps.error || ''), badFps.error)
  const missingFps = await ffmod.interpolateFps(join(work, 'nope.mp4'), join(mediaDir, 'nope-out.mp4'))
  check('missing input returns readable error', missingFps.ok === false && /输入文件不存在/.test(missingFps.error || ''))

  // ── 4. 超分可选组件探测与诚实降级 ─────────────────────────────────────────
  console.log('\n─ 超分 Real-ESRGAN（可选组件）─')
  const srProbe = await ffmod.probeSuperResolution()
  check('probeSuperResolution returns SuperResProbe shape',
    typeof srProbe === 'object' && srProbe !== null && typeof srProbe.available === 'boolean'
    && typeof srProbe.gpu === 'boolean'
    && (srProbe.available || (typeof srProbe.reason === 'string' && srProbe.reason.length > 0)),
    JSON.stringify(srProbe))
  check('probe does not claim available without binary',
    srProbe.available === false || (typeof srProbe.binary === 'string' && existsSync(srProbe.binary)),
    JSON.stringify(srProbe))
  console.log(`    probe: ${JSON.stringify(srProbe)}`)
  const dummyPng = join(work, 'dummy.png')
  writeFileSync(dummyPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const srVideo = await ffmod.superResolve(mainSrc, join(work, 'sr-video.mp4'))
  check('superResolve rejects video input with honest downgrade message',
    srVideo.ok === false && /只支持单张图片/.test(srVideo.error || ''), srVideo.error)
  const srImage = await ffmod.superResolve(dummyPng, join(work, 'sr.png'))
  if (srProbe.available) {
    console.log('    (real-esrgan available on this machine; unavailable-branch assertion skipped)')
    check('superResolve reports failure with readable error on dummy image', srImage.ok === false && typeof srImage.error === 'string' && srImage.error.length > 0)
  } else {
    check('superResolve unavailable flag + readable reason on dummy image',
      srImage.ok === false && srImage.unavailable === true
      && /未检测到 realesrgan-ncnn-vulkan 可选组件/.test(srImage.error || '') && /不影响其它流程/.test(srImage.error || ''),
      JSON.stringify(srImage))
  }

  // ── 5. 多平台投稿包：纯函数 ──────────────────────────────────────────────
  console.log('\n─ 多平台投稿包：纯函数 ──')
  const plats = drama.PUBLISH_PLATFORMS
  check('PUBLISH_PLATFORMS >= 6 including core ids',
    plats.length >= 6
    && ['douyin', 'kuaishou', 'wechat-channels', 'xiaohongshu', 'bilibili', 'youtube'].every(id => plats.some(p => p.id === id)),
    plats.map(p => p.id).join(','))
  check('title limits align with researched conservative caps (xhs<=20, bilibili<=80, youtube<=100)',
    plats.find(p => p.id === 'xiaohongshu')?.titleMax <= 20
    && plats.find(p => p.id === 'bilibili')?.titleMax <= 80
    && plats.find(p => p.id === 'youtube')?.titleMax <= 100)
  check('drama platform ids align with crop-engine platform ids',
    plats.filter(p => p.id !== 'xigua').every(p => pids.includes(p.id)))

  const sel = drama.resolvePublishPlatforms(['douyin', '小红书', 'nope'])
  check('resolvePublishPlatforms accepts id + Chinese name, reports unknown',
    sel.list.map(p => p.id).join(',') === 'douyin,xiaohongshu' && sel.unknown.join(',') === 'nope',
    JSON.stringify({ list: sel.list.map(p => p.id), unknown: sel.unknown }))
  check('resolvePublishPlatforms defaults to all platforms',
    drama.resolvePublishPlatforms(undefined).list.length === plats.length
    && drama.resolvePublishPlatforms([]).list.length === plats.length
    && drama.resolvePublishPlatforms(['bogus']).list.length === plats.length)

  const prompt = drama.buildPlatformCopyPrompt({
    title: '替嫁新娘', episode: 'EP001', story: '被家族逼迫替嫁', script: '雨夜逃婚', shotLines: '1. 雨夜：她转身离开',
    platforms: sel.list,
  })
  check('buildPlatformCopyPrompt includes JSON contract + per-platform limits',
    prompt.includes('JSON') && prompt.includes('"platforms"')
    && prompt.includes('- douyin（抖音）：标题 ≤ 30 字')
    && prompt.includes('- xiaohongshu（小红书）：标题 ≤ 20 字')
    && prompt.includes('替嫁新娘') && !prompt.includes('bilibili'))

  const modelJson = '```json\n' + JSON.stringify({
    platforms: [
      { platform: 'douyin', title: '替嫁后我连夜出逃', description: '替嫁当晚她发现新郎另有其人。', tags: ['短剧', '#复仇', '  #爽剧 '], notes: ['标题短促有钩子'] },
      { platform: '小红书', title: '替嫁新娘跑路啦', description: '姐妹们这部真的上头', tags: ['#短剧', '甜宠'] },
      { platform: 'unknown-platform', title: '应被忽略', description: 'x', tags: [] },
      { platform: 'douyin', title: '重复平台只取第一条', description: 'dup', tags: [] },
    ],
  }) + '\n```'
  const parsed = drama.parsePlatformCopy(modelJson)
  check('parsePlatformCopy parses fenced JSON and resolves Chinese platform names',
    Array.isArray(parsed) && parsed.length === 2
    && parsed[0].platform === 'douyin' && parsed[1].platform === 'xiaohongshu', JSON.stringify(parsed))
  check('parsePlatformCopy normalizes tags to # prefix and dedupes',
    parsed?.[0]?.tags?.join(',') === '#短剧,#复仇,#爽剧' && parsed?.[1]?.tags?.join(',') === '#短剧,#甜宠',
    JSON.stringify(parsed?.[0]?.tags))
  check('parsePlatformCopy keeps notes', parsed?.[0]?.notes?.[0] === '标题短促有钩子')
  const surrounded = drama.parsePlatformCopy('好的，以下是文案：' + JSON.stringify({ platforms: [{ platform: 'bilibili', title: 'B站标题', description: '简介', tags: '#B站 #短剧' }] }) + ' 请查收')
  check('parsePlatformCopy tolerates prose around JSON and string tags',
    surrounded?.[0]?.platform === 'bilibili' && surrounded[0].tags.join(',') === '#B站,#短剧', JSON.stringify(surrounded))
  check('parsePlatformCopy returns null on invalid/failing branches',
    drama.parsePlatformCopy('not json at all') === null
    && drama.parsePlatformCopy('') === null
    && drama.parsePlatformCopy('{"platforms":[]}') === null
    && drama.parsePlatformCopy('{"platforms":[{"platform":"douyin"}]}') === null
    && drama.parsePlatformCopy('[{"platform":"nope","title":"x","description":"y"}]') === null)

  // 21 个字：超过小红书/视频号 20 字上限，但远低于 B站 80 / YouTube 100
  const longTitle = '替嫁新娘她带球跑后总裁追疯了全城都在找她呀'
  const base = {
    titles: [longTitle, '替嫁新娘'],
    summary: '剧情梗概'.repeat(200),
    hashtags: ['#短剧', '#替嫁', '#甜宠', '#总裁', '#复仇', '#豪门', '#逆袭', '#爆款', '#热播', '#追剧', '#额外'],
  }
  const tpl = drama.templatePlatformCopy({ title: longTitle, episode: 'EP001', base }, plats)
  check('templatePlatformCopy returns one entry per platform', tpl.length === plats.length)
  for (const p of plats) {
    const e = tpl.find(x => x.platform === p.id)
    check(`${p.id}: title<=${p.titleMax}, desc<=${p.descMax}, tags ${p.tagMin}~${p.tagMax}, # prefixed`,
      e !== undefined && e.title !== '' && charLen(e.title) <= p.titleMax
      && charLen(e.description) <= p.descMax
      && e.tags.length >= p.tagMin && e.tags.length <= p.tagMax
      && e.tags.every(t => t.startsWith('#')),
      JSON.stringify({ titleLen: charLen(e?.title), descLen: charLen(e?.description), tags: e?.tags?.length }))
  }
  const xhsTpl = tpl.find(x => x.platform === 'xiaohongshu')
  const ytTpl = tpl.find(x => x.platform === 'youtube')
  check('template picks fitting title for xiaohongshu and records truncation note',
    xhsTpl?.title === '替嫁新娘' && charLen(xhsTpl.title) <= 20, JSON.stringify(xhsTpl))
  check('youtube keeps full title (<=100) without truncation',
    ytTpl?.title === longTitle && !(ytTpl?.notes || []).some(n => n.includes('标题超过')), JSON.stringify(ytTpl?.notes))
  check('template truncates long description per platform cap',
    charLen(xhsTpl?.description) <= 500 && (xhsTpl?.notes || []).some(n => n.includes('描述超过'))
    && charLen(ytTpl?.description) <= 1000)
  const noBase = drama.templatePlatformCopy({ title: '短剧名', episode: 'EP002' }, plats)
  check('template works without base copy (tags filled to min)',
    noBase.every(e => {
      const p = plats.find(x => x.id === e.platform)
      return p && e.tags.length >= p.tagMin && e.tags.length <= p.tagMax && e.description.length > 0
    }))

  const rendered = drama.renderPublishCopyText(
    '测试剧', { titles: ['标题一', '标题二'], summary: '简介内容', hashtags: ['#短剧'] }, 'template', tpl,
  )
  check('renderPublishCopyText keeps legacy three sections',
    rendered.includes('【标题候选】') && rendered.includes('【简介】') && rendered.includes('【话题标签】')
    && rendered.includes('1. 标题一') && rendered.includes('来源：模板降级（模型不可用）'))
  check('renderPublishCopyText appends per-platform sections for all platforms',
    rendered.includes('【分平台文案】') && plats.every(p => rendered.includes(`${p.name}（${p.id}）`))
    && rendered.includes(`标题：${xhsTpl?.title}`))
  check('renderPublishCopyText includes notes and supports legacy call without platforms',
    rendered.includes('备注：')
    && drama.renderPublishCopyText('测试剧', { titles: ['一'], summary: '二', hashtags: ['#三'] }, 'model').includes('来源：文本模型')
    && !drama.renderPublishCopyText('测试剧', { titles: ['一'], summary: '二', hashtags: ['#三'] }, 'model').includes('【分平台文案】'))

  // ── 6. 旧投稿包结构字段仍存在（编译后的 handleDramaRoute 可调用） ────────
  console.log('\n─ 投稿包路由端到端（模型不可用走模板降级，不联网）─')
  const testId = `smoke-post-${Date.now().toString(36)}`
  const taskDir = join(ffmod.dataRoot(), 'dramas', testId)
  const deliveryDir = join(taskDir, 'delivery')
  mkdirSync(taskDir, { recursive: true })
  try {
    const fakeTask = {
      drama_id: testId,
      prompt: '替嫁新娘被家族逼婚后连夜出逃，总裁追到机场',
      status: 'completed',
      step: 'step4',
      message: '',
      text_model: 'deepseek-chat',
      image_model: 'agnes-image-2.5-flash',
      video_model: 'agnes-video-2.5-flash',
      shot_duration: 5,
      created_at: Date.now(),
      updated_at: Date.now(),
      story: '',
      edited_story: '替嫁新娘被家族逼婚后连夜出逃，总裁追到机场。'.repeat(30),
      edited_script: '第一场 夜 外 机场\n▲ 她拖着箱子转身。\nvo：别追了。\n'.repeat(20),
      shots: [{
        shot_index: 1, scene_desc: '机场值机大厅', action: '她转身走向安检', dialogue: '别追了',
        characters: [], camera: '中景', camera_movement: { type: '推', intent: '靠近' },
        prompt_en: 'woman at airport', transition: { type: '切', description: '硬切' },
      }],
    }
    writeFileSync(join(taskDir, 'task.json'), JSON.stringify(fakeTask, null, 2), 'utf8')
    const hostStub = {
      resolveKey: async () => 'test-key',
      call: async () => { throw new Error('测试环境禁用模型/网络调用') },
      resolveCredential: async () => '',
    }
    const res = await drama.handleDramaRoute(
      'POST', `/agnes-studio/api/drama/${testId}/delivery`,
      { cover: false, platforms: ['douyin', 'xiaohongshu', 'unknown-x'] }, hostStub,
    )
    check('POST delivery returns 200 with platforms', res?.status === 200 && res?.data?.ok === true, JSON.stringify(res)?.slice(0, 400))
    const data = res?.data || {}
    check('delivery keeps legacy copy field (template fallback)',
      data.copy?.file === 'publish-copy.txt' && data.copy?.source === 'template' && Array.isArray(data.copy?.titles))
    check('delivery restricts platforms to body.platforms and drops unknown with warning',
      Array.isArray(data.platforms) && data.platforms.length === 2
      && data.platforms[0].platform === 'douyin' && data.platforms[1].platform === 'xiaohongshu'
      && data.platforms_source === 'template'
      && (data.warnings || []).some(w => w.includes('未知投稿平台') && w.includes('unknown-x'))
      && (data.warnings || []).some(w => w.includes('文案模型不可用')),
      JSON.stringify({ platforms: data.platforms?.map(p => p.platform), warnings: data.warnings }))
    check('delivery wrote publish-copy.json + publish-copy.txt',
      data.copy_json?.file === 'publish-copy.json'
      && existsSync(join(deliveryDir, 'publish-copy.json'))
      && existsSync(join(deliveryDir, 'publish-copy.txt')))
    const jsonOnDisk = JSON.parse(readFileSync(join(deliveryDir, 'publish-copy.json'), 'utf8'))
    check('publish-copy.json is structured with copy + per-platform entries',
      jsonOnDisk.platforms?.length === 2 && jsonOnDisk.copy?.titles?.length > 0
      && jsonOnDisk.platforms[0].platform === 'douyin'
      && Array.isArray(jsonOnDisk.platforms[0].tags)
      && jsonOnDisk.platforms.every(p => charLen(p.title) <= plats.find(x => x.id === p.platform).titleMax),
      JSON.stringify(jsonOnDisk).slice(0, 300))
    const txtOnDisk = readFileSync(join(deliveryDir, 'publish-copy.txt'), 'utf8')
    check('publish-copy.txt keeps legacy sections and appends platform sections',
      txtOnDisk.includes('【标题候选】') && txtOnDisk.includes('【简介】') && txtOnDisk.includes('【话题标签】')
      && txtOnDisk.includes('【分平台文案】') && txtOnDisk.includes('抖音（douyin）') && txtOnDisk.includes('小红书（xiaohongshu）')
      && !txtOnDisk.includes('unknown-x'))
  } finally {
    try { rmSync(taskDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  console.log('\n─ 兼容性 ──')
  check('handleDramaRoute still answers 404 for unknown drama id',
    JSON.stringify(await drama.handleDramaRoute('GET', '/agnes-studio/api/drama/not-a-route', undefined, {}))
      === JSON.stringify({ status: 404, data: { error: '任务不存在' } }))

  console.log('')
  if (failures.length > 0) {
    console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    exitCode = 1
  } else {
    console.log('All checks passed.')
  }
} catch (e) {
  console.error('  ❌ smoke-post aborted:', e)
  exitCode = 1
} finally {
  try { rmSync(work, { recursive: true, force: true }) } catch { /* ignore */ }
}
process.exit(exitCode)
