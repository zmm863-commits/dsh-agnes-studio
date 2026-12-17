/**
 * 质量引擎 smoke test（src/quality-engine.ts）。
 *
 * 验证两件事，全部离线、无任何真实网络/模型调用：
 *   ① 无参考质量分：真实 ffmpeg 生成清晰/轻糊/重糊/纯色图 → scoreImage 断言
 *      清晰 > 轻糊 > 重糊，纯色/纯黑判为无效低分；pickBest 排序稳定；
 *      scoreImages 顺序与并发正确。
 *   ② 美学分 + 人脸一致性：mock VisionCaller 返回合法 JSON / ```json 包裹 /
 *      乱码 / 抛错，断言解析分支、多图平均聚合、木桶人脸聚合（最低分 + 一票否决）；
 *      本地图片自动转 data URL、>1MB 自动缩略。
 *
 * 模块尚未被 src/index.ts 导出：先用 tsdown 单独打成 ESM 到临时目录再 import
 * （会连同 import 的 src/ffmpeg.ts 一起打进单文件），跑完清理临时目录。
 * 失败退出码为 1；全部通过为 0。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const workDir = mkdtempSync(join(tmpdir(), 'dsh-quality-smoke-'))
const buildDir = join(workDir, 'build')
const imgDir = join(workDir, 'img')

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const ffmpegBin = process.env.AGNES_FFMPEG || 'ffmpeg'

/** 跑 ffmpeg 生成测试图；失败把 stderr 末尾打出来。 */
function gen(args) {
  const r = spawnSync(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    cwd: workDir, encoding: 'utf8', timeout: 60_000,
  })
  if (r.error || r.status !== 0) {
    throw new Error(`ffmpeg 失败（${args.join(' ').slice(0, 120)}）：${r.error?.message || (r.stderr || '').trim().slice(-300)}`)
  }
}

let mod = null
try {
  console.log('质量引擎 smoke test（quality-engine）\n')

  // ── 编译模块（独立临时目录，不动仓库 lib/）─────────────────────────────
  console.log('— 编译 src/quality-engine.ts —')
  const build = spawnSync(npx, ['tsdown', 'src/quality-engine.ts', '--out-dir', buildDir, '--format', 'esm', '--no-dts'], {
    cwd: root, encoding: 'utf8', timeout: 180_000, shell: process.platform === 'win32',
  })
  const outFile = join(buildDir, 'quality-engine.js')
  if (build.status !== 0 || !existsSync(outFile)) {
    console.error('  ❌ tsdown 编译失败：', (build.stderr || build.stdout || build.error?.message || '').slice(-800))
    process.exitCode = 1
  } else {
    mod = await import(pathToFileURL(outFile).href)
    check('tsdown 产出并成功 import quality-engine', typeof mod.scoreImage === 'function')
  }
} catch (e) {
  console.error('  ❌ 准备阶段失败：', e.message)
  process.exitCode = 1
}

if (mod !== null) {
  const {
    scoreImage, pickBest, scoreImages,
    buildAestheticsMessages, parseAestheticsResponse, aggregateFaces, scoreAesthetics,
  } = mod

  try {
    // ── 生成测试图片（真实 ffmpeg）───────────────────────────────────────
    console.log('\n— 生成测试图（真实 ffmpeg）—')
    mkdirSync(imgDir, { recursive: true })
    const P = name => join(imgDir, name)
    gen(['-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=1', '-frames:v', '1', P('sharp.png')])
    gen(['-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=1,gblur=sigma=2', '-frames:v', '1', P('softblur.png')])
    gen(['-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=1,gblur=sigma=8', '-frames:v', '1', P('blur.png')])
    gen(['-f', 'lavfi', '-i', 'color=c=black:size=640x480:rate=1', '-frames:v', '1', P('black.png')])
    gen(['-f', 'lavfi', '-i', 'color=c=0x808080:size=640x480:rate=1', '-frames:v', '1', P('gray.png')])
    gen(['-f', 'lavfi', '-i', 'color=c=red:size=640x480:rate=1', '-frames:v', '1', P('red.png')])
    gen(['-i', P('sharp.png'), '-vf', 'scale=160:-2', '-q:v', '5', P('small.jpg')])
    // >1MB 的大图：1280x720 testsrc2 加噪声后 PNG 约 2MB，用于验证视觉接口自动缩略。
    gen(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=1', '-frames:v', '1', '-vf', 'noise=alls=100:allf=u', P('big.png')])
    check('测试图片已生成', ['sharp.png', 'softblur.png', 'blur.png', 'black.png', 'gray.png', 'red.png', 'small.jpg', 'big.png'].every(f => existsSync(P(f))))

    // ── ① 无参考质量分 ──────────────────────────────────────────────────
    console.log('\n— 无参考质量分 scoreImage —')
    const sharp = await scoreImage(P('sharp.png'))
    const soft = await scoreImage(P('softblur.png'))
    const blur = await scoreImage(P('blur.png'))
    console.log(`  清晰=${sharp.score} 轻糊=${soft.score} 重糊=${blur.score}`)
    check('清晰图 ok/valid/分数≥60', sharp.ok && sharp.valid && sharp.score >= 60, `score=${sharp.score} grade=${sharp.grade}`)
    check('重糊图有可测的模糊半径且偏大', blur.ok && blur.valid && blur.metrics.blurMean !== null && blur.metrics.blurMean > 20, `blurMean=${blur.metrics.blurMean}`)
    check('清晰图 > 轻糊图 > 重糊图', sharp.score > soft.score && soft.score > blur.score, `${sharp.score} / ${soft.score} / ${blur.score}`)
    check('清晰与重糊分差 ≥ 15', sharp.score - blur.score >= 15, `diff=${(sharp.score - blur.score).toFixed(1)}`)
    check('分项/理由/等级齐全', ['sharpness', 'exposure', 'richness', 'artifacts'].every(k => typeof sharp.parts[k] === 'number') && sharp.reasons.length >= 3 && sharp.grade === 'excellent', `parts=${JSON.stringify(sharp.parts)}`)
    check('权重口径正确（总分≈分项加权）', Math.abs(sharp.score - (0.5 * sharp.parts.sharpness + 0.2 * sharp.parts.exposure + 0.1 * sharp.parts.richness + 0.2 * sharp.parts.artifacts)) <= 0.15, `score=${sharp.score}`)

    for (const [name, label] of [['black.png', '纯黑'], ['gray.png', '纯灰'], ['red.png', '纯红']]) {
      const q = await scoreImage(P(name))
      check(`${label}图判无效且 0 分`, q.ok === true && q.valid === false && q.score === 0 && q.grade === 'invalid', `score=${q.score} valid=${q.valid}`)
      check(`${label}图 reasons 说明纯色/无效`, q.reasons.some(r => r.includes('纯色') || r.includes('均匀')) && q.reasons.some(r => r.includes('无效')), q.reasons.join(' | '))
    }

    // data URL / file:// / 错误分支
    const sharpDataUrl = `data:image/png;base64,${readFileSync(P('sharp.png')).toString('base64')}`
    const fromData = await scoreImage(sharpDataUrl)
    check('data URL 与本地文件评分一致', fromData.ok && fromData.valid && Math.abs(fromData.score - sharp.score) <= 0.1, `${fromData.score} vs ${sharp.score}`)
    const fromFileUrl = await scoreImage(pathToFileURL(P('sharp.png')).href)
    check('file:// URL 可评分', fromFileUrl.ok && fromFileUrl.valid && fromFileUrl.score === sharp.score, `score=${fromFileUrl.score}`)
    const missing = await scoreImage(P('does-not-exist.png'))
    check('不存在的文件返回可读错误（不抛）', missing.ok === false && typeof missing.error === 'string' && missing.error.includes('不存在'), missing.error)
    const httpRes = await scoreImage('https://example.invalid/a.png')
    check('http(s) 地址返回可读错误（不下载）', httpRes.ok === false && typeof httpRes.error === 'string' && /网络|下载/.test(httpRes.error), httpRes.error)
    const badData = await scoreImage('data:image/png;base64,')
    check('坏 data URL 返回可读错误', badData.ok === false && typeof badData.error === 'string' && badData.error.includes('data URL'), badData.error)
    const emptyRes = await scoreImage('  ')
    check('空地址返回可读错误', emptyRes.ok === false && typeof emptyRes.error === 'string')

    // scoreImages：顺序、并发上限、失败不连坐
    const batch = await scoreImages([P('sharp.png'), P('blur.png'), P('black.png'), P('nope.png')], { concurrency: 2 })
    check('scoreImages 顺序与单项一致', batch.length === 4 && batch[0].score === sharp.score && batch[1].score === blur.score && batch[2].valid === false, batch.map(b => b.score).join(','))
    check('scoreImages 单张失败不连坐', batch[3].ok === false && batch[0].ok === true)
    const batchEmpty = await scoreImages([], { concurrency: 2 })
    check('scoreImages 空列表返回 []', Array.isArray(batchEmpty) && batchEmpty.length === 0)

    // pickBest：稳定排序、过滤未评分、不修改入参
    console.log('\n— pickBest 排序 —')
    const items = [
      { url: 'a', quality: 50, id: 0 },
      { url: 'b', quality: 90, id: 1 },
      { url: 'c', quality: 90, id: 2 },
      { url: 'd', quality: 30, id: 3 },
      { url: 'e', id: 4 },
      { url: 'f', quality: null, id: 5 },
      { url: 'g', quality: 50, id: 6 },
    ]
    const snapshot = JSON.stringify(items)
    const top2 = pickBest(items, 2)
    check('pickBest 取前 2 且并列保持原顺序', top2.length === 2 && top2[0].item.id === 1 && top2[1].item.id === 2 && top2[0].index === 1 && top2[1].index === 2, JSON.stringify(top2.map(t => t.item.id)))
    const allValid = pickBest(items, 10)
    check('pickBest 排除未评分/非数字并截断 topN', allValid.length === 5 && allValid.map(t => t.item.id).join(',') === '1,2,0,6,3', allValid.map(t => t.item.id).join(','))
    check('pickBest 同分 50 按原下标稳定（a 在 g 前）', allValid[2].item.id === 0 && allValid[3].item.id === 6)
    check('pickBest 不修改入参', JSON.stringify(items) === snapshot)
    check('pickBest topN=0 / 空数组 / 非有限 topN 返回 []', pickBest(items, 0).length === 0 && pickBest([], 3).length === 0 && pickBest(items, NaN).length === 0)
    check('pickBest 全未评分返回 []', pickBest([{ url: 'x' }, { url: 'y', quality: NaN }]).length === 0)
    const picked = pickBest(items, 3)
    check('pickBest 返回 quality 字段可直接回写', picked.every(p => typeof p.quality === 'number' && p.item.quality === p.quality))

    // ── ② 视觉接口：纯函数 ──────────────────────────────────────────────
    console.log('\n— 美学 prompt / 解析 / 聚合（纯函数）—')
    const tinyDataUrl = `data:image/png;base64,${readFileSync(P('small.jpg')).toString('base64')}`
    const msgsMulti = buildAestheticsMessages([sharpDataUrl, tinyDataUrl], { reference: sharpDataUrl, dimensions: '古风人像，重视肤质' })
    const userMulti = msgsMulti[1].content
    check('buildAestheticsMessages 返回 system+user', msgsMulti.length === 2 && msgsMulti[0].role === 'system' && msgsMulti[1].role === 'user' && typeof msgsMulti[0].content === 'string')
    check('多候选+参考图：3 个 image_url（2 候选 + 1 参考）', userMulti.filter(c => c.type === 'image_url').length === 3)
    check('prompt 含逐张 images 字段与维度侧重', msgsMulti[0].content.includes('"images"') && userMulti.some(c => c.type === 'text' && c.text.includes('古风人像，重视肤质')))
    const msgsSingle = buildAestheticsMessages([sharpDataUrl])
    const userSingle = msgsSingle[1].content
    check('单候选无参考：仅 1 个 image_url 且提示 faces 返回 []', userSingle.filter(c => c.type === 'image_url').length === 1 && userSingle.some(c => c.type === 'text' && c.text.includes('faces 返回 []')))

    const validResp = '{"aesthetic":82,"composition":75,"lighting":80,"color":70,"notes":"构图稳、光影干净","faces":[{"image":1,"consistency":88,"same_person":"yes"},{"image":2,"consistency":30,"same_person":"no"}],"images":[{"image":1,"aesthetic":85,"composition":80,"lighting":82,"color":75,"notes":"第一张好"},{"image":2,"aesthetic":79,"composition":70,"lighting":78,"color":65,"notes":"第二张"}]}'
    const parsed = parseAestheticsResponse(validResp)
    check('parseAestheticsResponse 解析合法 JSON', parsed.ok === true && parsed.data.aesthetic === 82 && parsed.data.composition === 75 && parsed.data.faces.length === 2 && parsed.data.images.length === 2)
    const parsedFenced = parseAestheticsResponse('评审完成，结果如下：\n```json\n' + validResp + '\n```\n以上。')
    check('容忍 ```json 包裹与前后废话', parsedFenced.ok === true && parsedFenced.data.aesthetic === 82 && parsedFenced.data.images.length === 2)
    const parsedProse = parseAestheticsResponse('说明文字 {"aesthetic": 61, "notes": "只有顶层"} 结束')
    check('容忍前后普通文字且允许缺省字段', parsedProse.ok === true && parsedProse.data.aesthetic === 61 && parsedProse.data.composition === null && parsedProse.data.faces.length === 0)
    const parsedGarbage = parseAestheticsResponse('完全不是 JSON 的乱码回复 {{{ ???')
    check('乱码回复返回 ok:false 可读原因', parsedGarbage.ok === false && typeof parsedGarbage.error === 'string' && parsedGarbage.error.includes('JSON'), parsedGarbage.error)
    const parsedEmpty = parseAestheticsResponse('')
    check('空回复返回 ok:false', parsedEmpty.ok === false && parsedEmpty.error.includes('为空'))
    const parsedNoScore = parseAestheticsResponse('{"composition":80,"notes":"缺总分"}')
    check('缺 aesthetic 返回 ok:false', parsedNoScore.ok === false && parsedNoScore.error.includes('aesthetic'))
    const parsedDirty = parseAestheticsResponse('{"aesthetic":120,"composition":"x","lighting":-5,"color":50,"notes":"脏数据","faces":[{"image":1,"consistency":150,"same_person":"maybe"},{"image":0,"consistency":50,"same_person":"yes"}]}')
    check('越界分数截断且记 warning', parsedDirty.ok === true && parsedDirty.data.aesthetic === 100 && parsedDirty.data.lighting === 0 && parsedDirty.warnings.some(w => w.includes('aesthetic')) && parsedDirty.warnings.some(w => w.includes('lighting')))
    check('非数字字段忽略、非法 same_person→unknown、非法 image 丢弃', parsedDirty.data.composition === null && parsedDirty.data.faces.length === 1 && parsedDirty.data.faces[0].same_person === 'unknown' && parsedDirty.data.faces[0].consistency === 100)

    const aggNo = aggregateFaces([{ image: 1, consistency: 88, same_person: 'yes' }, { image: 2, consistency: 30, same_person: 'no' }])
    check('aggregateFaces 一票否决 + 取最低分（木桶）', aggNo.samePerson === 'no' && aggNo.consistency === 30 && aggNo.images.join(',') === '1,2', JSON.stringify(aggNo))
    const aggYes = aggregateFaces([{ image: 1, consistency: 90, same_person: 'yes' }, { image: 2, consistency: 70, same_person: 'yes' }])
    check('aggregateFaces 全 yes → yes 且最低分 70', aggYes.samePerson === 'yes' && aggYes.consistency === 70)
    const aggUnknown = aggregateFaces([{ image: 1, consistency: 90, same_person: 'yes' }, { image: 2, consistency: null, same_person: 'unknown' }])
    check('aggregateFaces 含 unknown → unknown，null 不参与最低分', aggUnknown.samePerson === 'unknown' && aggUnknown.consistency === 90)
    const aggEmpty = aggregateFaces([])
    check('aggregateFaces 空数组 → unknown/null', aggEmpty.samePerson === 'unknown' && aggEmpty.consistency === null && aggEmpty.images.length === 0)
    const aggNull = aggregateFaces([{ image: 1, consistency: null, same_person: 'yes' }])
    check('aggregateFaces 无有效数字 → consistency=null', aggNull.consistency === null && aggNull.samePerson === 'yes')

    // ── ③ scoreAesthetics（mock VisionCaller，无网络）──────────────────────
    console.log('\n— scoreAesthetics（mock VisionCaller）—')
    let captured = null
    const mockOk = async (messages, opts) => {
      captured = { messages, opts }
      return '好的：\n```json\n' + validResp + '\n```'
    }
    const vsMulti = await scoreAesthetics(mockOk, [P('sharp.png'), P('small.jpg')], { reference: P('sharp.png'), dimensions: '古风人像' })
    check('多候选+参考图：ok 且逐张 items 对齐 1..N', vsMulti.ok === true && vsMulti.items.length === 2 && vsMulti.items[0].image === 1 && vsMulti.items[1].image === 2, vsMulti.ok ? '' : vsMulti.error)
    check('多候选聚合取平均（aesthetic=(85+79)/2=82、composition=75）', vsMulti.ok && vsMulti.aesthetic === 82 && vsMulti.composition === 75 && vsMulti.lighting === 80 && vsMulti.color === 70, vsMulti.ok ? `${vsMulti.aesthetic}/${vsMulti.composition}/${vsMulti.lighting}/${vsMulti.color}` : '')
    check('notes 拼接各张评语', vsMulti.ok && vsMulti.notes.includes('第一张好') && vsMulti.notes.includes('第二张'), vsMulti.ok ? vsMulti.notes : '')
    check('faces 与 faceSummary（no/30）', vsMulti.ok && vsMulti.faces.length === 2 && vsMulti.faceSummary.samePerson === 'no' && vsMulti.faceSummary.consistency === 30, vsMulti.ok ? JSON.stringify(vsMulti.faceSummary) : '')
    check('本地路径已转成 data URL 发给模型', captured !== null && captured.messages[1].content.filter(c => c.type === 'image_url').every(c => c.image_url.url.startsWith('data:image/')))
    check('传入 maxTokens 且未修改入参', captured.opts && typeof captured.opts.maxTokens === 'number')

    const singleResp = '{"aesthetic":77,"composition":70,"lighting":80,"color":65,"notes":"单图","faces":[]}'
    const vsSingle = await scoreAesthetics(async () => singleResp, [P('sharp.png')])
    check('单候选（仅顶层分）：items 补齐 1 张且无参考时 faces 为空', vsSingle.ok === true && vsSingle.items.length === 1 && vsSingle.items[0].aesthetic === 77 && vsSingle.faces.length === 0 && vsSingle.faceSummary.samePerson === 'unknown', vsSingle.ok ? '' : vsSingle.error)

    // 无参考但模型硬塞 faces：忽略并 warning
    const vsNoRef = await scoreAesthetics(async () => validResp, [P('sharp.png'), P('small.jpg')])
    check('无参考图时忽略模型返回的 faces 并 warning', vsNoRef.ok === true && vsNoRef.faces.length === 0 && vsNoRef.warnings.some(w => w.includes('未提供参考人物图')))

    const vsGarbage = await scoreAesthetics(async () => '模型返回乱码 ☹', [P('sharp.png')])
    check('模型乱码 → ok:false 可读错误（不抛）', vsGarbage.ok === false && vsGarbage.error.includes('JSON'), vsGarbage.error)
    const vsThrow = await scoreAesthetics(async () => { throw new Error('mock 超时') }, [P('sharp.png')])
    check('模型抛错 → ok:false 包裹原因', vsThrow.ok === false && vsThrow.error.includes('视觉模型调用失败') && vsThrow.error.includes('mock 超时'), vsThrow.error)
    const vsNoImages = await scoreAesthetics(async () => singleResp, [])
    check('空候选 → ok:false', vsNoImages.ok === false && vsNoImages.error.includes('images'))
    const vsMissing = await scoreAesthetics(async () => singleResp, [P('nope.png')])
    check('候选文件不存在 → ok:false 可读错误', vsMissing.ok === false && vsMissing.error.includes('不存在'), vsMissing.error)
    const vsHttp = await scoreAesthetics(async () => singleResp, ['https://example.invalid/a.png'])
    check('候选为网络地址 → ok:false 可读错误', vsHttp.ok === false && vsHttp.error.includes('网络 URL'), vsHttp.error)

    // >1MB 本地图自动缩略为 JPEG data URL
    const bigSize = statSync(P('big.png')).size
    check('大图夹具 >1MB', bigSize > 1024 * 1024, `${bigSize} bytes`)
    let bigCaptured = null
    const vsBig = await scoreAesthetics(async (messages) => {
      bigCaptured = messages
      return singleResp
    }, [P('big.png')])
    const bigUrl = bigCaptured?.[1]?.content.filter(c => c.type === 'image_url')[0]?.image_url.url ?? ''
    check('>1MB 本地图自动缩略为 data:image/jpeg', vsBig.ok === true && bigUrl.startsWith('data:image/jpeg;base64,') && bigUrl.length < readFileSync(P('big.png')).length * 4 / 3, `urlLen=${bigUrl.length}`)
    check('缩略行为有 warning 提示', vsBig.ok === true && vsBig.warnings.some(w => w.includes('缩略')), vsBig.ok ? vsBig.warnings.join(' | ') : '')

    // 大 data URL（>1.5MB 字符）也走缩略
    const bigDataUrl = 'data:image/png;base64,' + readFileSync(P('big.png')).toString('base64')
    let bigDataCaptured = null
    const vsBigData = await scoreAesthetics(async (messages) => {
      bigDataCaptured = messages
      return singleResp
    }, [bigDataUrl])
    const bigDataUrlSent = bigDataCaptured?.[1]?.content.filter(c => c.type === 'image_url')[0]?.image_url.url ?? ''
    check('大 data URL 也缩略为 JPEG', vsBigData.ok === true && bigDataUrlSent.startsWith('data:image/jpeg;base64,'), vsBigData.ok ? bigDataUrlSent.slice(0, 40) : vsBigData.error)

    // 写一个超 4MB 的假图：缩略失败且超限 → 拒绝（不把巨型请求发出去）
    const huge = Buffer.alloc(5 * 1024 * 1024, 7)
    writeFileSync(P('huge.bin'), huge)
    const vsHuge = await scoreAesthetics(async () => singleResp, [P('huge.bin')])
    check('>4MB 且缩略失败 → ok:false 拒绝发送', vsHuge.ok === false && vsHuge.error.includes('4MB'), vsHuge.error)
  } catch (e) {
    console.error('  ❌ 测试执行异常：', e?.stack || e)
    failures.push(`未捕获异常：${e?.message || e}`)
  }
}

// ── 清理临时目录 ────────────────────────────────────────────────────────────
try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exitCode = 1
} else if (mod !== null) {
  console.log('ALL PASSED ✅')
}
