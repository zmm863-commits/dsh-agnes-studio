#!/usr/bin/env node
/**
 * 1.7.0 · 宿主新能力集成测试（不依赖 DSH / 浏览器 / 外网）：
 *  A. 创作台项目 → EPUB（真实写盘 + ZIP/OPF/XHTML 结构校验 + 错误分支）
 *  B. 素材库 GIF 增强：视频截取一段 → GIF（真实 ffmpeg + ffprobe）
 *  C. 角色卡：GET / POST / DELETE / 校验 / 落盘 characters.json
 *
 * 用法：先 `npm run bundle`；本脚本自己起 host-harness（127.0.0.1 随机端口），
 * 缺 ffmpeg 的环境对应块打印 SKIP，不算失败。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures.push(label)
}
const clean = (s) => String(s ?? '').slice(0, 300)

console.log('dsh-agnes-studio 1.7.0 host smoke（EPUB / 视频 GIF / 角色卡）\n')
if (!existsSync(join(root, 'lib', 'index.js'))) { console.log('SKIP: 缺少 lib/index.js，先运行 npm run bundle'); process.exit(0) }

const dataDir = mkdtempSync(join(tmpdir(), 'agnes-170-data-'))
const wsRoot = mkdtempSync(join(homedir(), '.agnes-170-ws-'))
const port = 3420 + Math.floor(Math.random() * 200)
const base = `http://127.0.0.1:${port}`
const harness = spawn(process.execPath, [join(root, 'scripts', 'host-harness.mjs')], {
  env: { ...process.env, HARNESS_PORT: String(port), PLUGIN_PATH: join(root, 'lib', 'index.js'), DSH_AGNES_STUDIO_DATA: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let harnessLog = ''
harness.stdout.on('data', (d) => { harnessLog += String(d) })
harness.stderr.on('data', (d) => { harnessLog += String(d) })
const waitForHarness = async () => {
  for (let i = 0; i < 80; i++) {
    if (harnessLog.includes('listening on')) return true
    await new Promise(r => setTimeout(r, 100))
  }
  return false
}
const ready = await waitForHarness()
check('host-harness 已启动', ready, harnessLog.slice(-300))
if (!ready) { formalityCleanup(); process.exit(1) }

function formalityCleanup() {
  try { harness.kill('SIGTERM') } catch { /* ignore */ }
  try { rmSync(wsRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
}
function writeFileSafe(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}
const writeBytes = (file, buf) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, buf) }

// ── 准备测试项目 ────────────────────────────────────────────────────────────
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==', 'base64')
const dataUrl = 'data:image/png;base64,' + PNG_1X1.toString('base64')

const longProj = join(wsRoot, '长篇测试')
writeFileSafe(join(longProj, '正文', '第001章.md'), '# 第一篇 起风\n\n正文第一段 **加粗** 与 *斜体*。\n\n> 引用一句\n\n- 条目一\n- 条目二\n')
writeFileSafe(join(longProj, '正文', '第002章.md'), '# 第二篇 落雨\n\n第二章正文。\n\n```\ncode block\n```\n')
writeFileSafe(join(longProj, '大纲', '总纲.md'), '# 总纲\n\n作者：泡泡猫\n\n一句话简介：测试。\n')
writeBytes(join(longProj, '封面.png'), PNG_1X1)

const shortProj = join(wsRoot, '短篇测试')
writeFileSafe(join(shortProj, '正文.md'), '# 短篇测试\n\n## 第一节 相遇\n\n第一节正文。\n\n## 第二节 告别\n\n第二节正文。\n')
writeFileSafe(join(shortProj, '小节大纲.md'), '# 短篇测试 · 小节大纲\n\n- 相遇\n- 告别\n')
writeFileSafe(join(shortProj, '设定.md'), '# 设定\n\n作者：阿泡\n')

const emptyProj = join(wsRoot, '空项目')
writeFileSafe(join(emptyProj, '大纲', '总纲.md'), '# 空\n\n还没有正文。\n')

const epubUrl = (rootDir, dir) => `${base}/agnes-studio/api/ohstory/export-epub?root=${encodeURIComponent(rootDir)}&dir=${encodeURIComponent(dir)}`

// ── A. EPUB ────────────────────────────────────────────────────────────────
console.log('── A. 创作台 → EPUB ───────────────────────────────')
try {
  const resp = await fetch(epubUrl(wsRoot, '长篇测试'))
  const bytes = Buffer.from(await resp.arrayBuffer())
  check('长篇：export-epub 返回 200 + application/epub+zip', resp.status === 200 && (resp.headers.get('content-type') || '').includes('application/epub+zip'), `status=${resp.status} ct=${resp.headers.get('content-type')}`)
  check('长篇：响应头章数=2、有下载文件名', resp.headers.get('x-agnes-epub-chapters') === '2' && /filename\*=UTF-8''/.test(resp.headers.get('content-disposition') || ''), JSON.stringify([resp.headers.get('x-agnes-epub-chapters'), resp.headers.get('content-disposition')]))
  check('长篇：ZIP 魔数 PK', bytes.length > 100 && bytes[0] === 0x50 && bytes[1] === 0x4b)
  const outFile = join(longProj, '导出', '长篇测试.epub')
  check('长篇：落盘到 项目/导出/长篇测试.epub', existsSync(outFile) && statSync(outFile).size === bytes.length, outFile)
  const relHeader = resp.headers.get('x-agnes-epub-rel') || ''
  check('长篇：X-Agnes-Epub-Rel 指向导出文件', decodeURIComponent(relHeader) === '长篇测试/导出/长篇测试.epub', decodeURIComponent(relHeader))

  // 用 python3 的 zipfile + ElementTree 真正解包校验结构
  const py = String.raw`
import sys, zipfile, json, xml.etree.ElementTree as ET
p = sys.argv[1]
z = zipfile.ZipFile(p)
names = z.namelist()
info = z.getinfo(names[0])
ns = {'o': 'http://www.idpf.org/2007/opf', 'd': 'http://purl.org/dc/elements/1.1/', 'h': 'http://www.w3.org/1999/xhtml', 'n': 'http://www.daisy.org/z3986/2005/ncx/'}
opf = ET.fromstring(z.read('OEBPS/content.opf'))
title = opf.find('.//d:title', ns).text
creator = opf.find('.//d:creator', ns).text
refs = [e.attrib['idref'] for e in opf.findall('.//o:itemref', ns)]
manifest = {e.attrib['id']: e.attrib['href'] for e in opf.findall('.//o:item', ns)}
chap = z.read('OEBPS/chap-001.xhtml').decode()
nav = z.read('OEBPS/nav.xhtml').decode()
ncx = ET.fromstring(z.read('OEBPS/toc.ncx'))
points = len(ncx.findall('.//n:navPoint', ns))
for n in names:
    if n.endswith(('.xhtml', '.opf', '.ncx', '.xml')):
        ET.fromstring(z.read(n))
bad = z.testzip()
print(json.dumps({
  'first': names[0], 'firstMethod': info.compress_type, 'mimetype': z.read('mimetype').decode(),
  'title': title, 'creator': creator, 'refs': refs, 'manifest': manifest,
  'chapHasStrong': '<strong>' in chap, 'chapHasBlockquote': '<blockquote>' in chap, 'chapHasList': '<li>' in chap,
  'navLinks': nav.count('<a href="chap-'), 'navPoints': points, 'hasCover': 'cover-image' in manifest and 'cover.xhtml' in manifest.values(),
  'hasNcx': 'ncx' in manifest, 'bad': bad, 'entries': len(names),
}, ensure_ascii=False))
`
  const pyOut = spawnSync('python3', ['-c', py, outFile], { encoding: 'utf8' })
  let meta = null
  try { meta = JSON.parse(pyOut.stdout.trim()) } catch { /* ignore */ }
  check('EPUB：python zipfile/XML 解包校验通过', pyOut.status === 0 && meta !== null, clean(pyOut.stderr || pyOut.stdout))
  if (meta !== null) {
    check('EPUB：mimetype 是第一个条目且不压缩', meta.first === 'mimetype' && meta.firstMethod === 0 && meta.mimetype === 'application/epub+zip', JSON.stringify(meta))
    check('EPUB：书名/作者来自项目名与总纲「作者：」', meta.title === '长篇测试' && meta.creator === '泡泡猫', JSON.stringify([meta.title, meta.creator]))
    check('EPUB：spine 含封面 + 书名页 + 2 章', meta.refs.join(',') === 'cover,titlepage,chap-1,chap-2', JSON.stringify(meta.refs))
    check('EPUB：Markdown 转换（加粗/引用/列表）进入 XHTML', meta.chapHasStrong && meta.chapHasBlockquote && meta.chapHasList, JSON.stringify(meta))
    check('EPUB：nav.xhtml 与 toc.ncx 各 2 个目录项', meta.navLinks === 2 && meta.navPoints === 2, JSON.stringify([meta.navLinks, meta.navPoints]))
    check('EPUB：封面图片与 cover.xhtml 已进 manifest/spine', meta.hasCover === true)
    check('EPUB：全部 XHTML/OPF/NCX/XML 都是良构 XML', meta.bad === null)
  }

  // 短篇：按 ## 切章
  const respShort = await fetch(epubUrl(wsRoot, '短篇测试'))
  const shortBytes = Buffer.from(await respShort.arrayBuffer())
  check('短篇：按 ## 小节切成 2 章', respShort.status === 200 && respShort.headers.get('x-agnes-epub-chapters') === '2', `status=${respShort.status} chapters=${respShort.headers.get('x-agnes-epub-chapters')}`)
  check('短篇：写出 短篇测试/导出/短篇测试.epub', existsSync(join(shortProj, '导出', '短篇测试.epub')) && shortBytes.length > 100)

  // 错误分支
  const respEmpty = await fetch(epubUrl(wsRoot, '空项目'))
  const emptyBody = await respEmpty.json().catch(() => ({}))
  check('没有正文的项目：400 + 可读错误', respEmpty.status === 400 && /正文/.test(String(emptyBody.error || '')), `${respEmpty.status} ${JSON.stringify(emptyBody)}`)
  const respMissing = await fetch(epubUrl(wsRoot, '不存在的项目'))
  const missBody = await respMissing.json().catch(() => ({}))
  check('项目不存在：400 + 可读错误', respMissing.status === 400 && /不存在/.test(String(missBody.error || '')), `${respMissing.status} ${JSON.stringify(missBody)}`)
  const respTraversal = await fetch(epubUrl(wsRoot, '../../etc'))
  const travBody = await respTraversal.json().catch(() => ({}))
  check('项目目录穿越（../..）：400 被拒绝', respTraversal.status === 400, `${respTraversal.status} ${JSON.stringify(travBody)}`)
  const respBadRoot = await fetch(epubUrl('/etc', 'passwd'))
  check('root 不在白名单（/etc）：403', respBadRoot.status === 403, String(respBadRoot.status))
  const respNoDir = await fetch(`${base}/agnes-studio/api/ohstory/export-epub?root=${encodeURIComponent(wsRoot)}`)
  check('缺少 dir：400', respNoDir.status === 400, String(respNoDir.status))
} catch (e) {
  check('EPUB 块无未捕获异常', false, e instanceof Error ? e.message : String(e))
}

// ── B. 视频截 GIF ───────────────────────────────────────────────────────────
console.log('\n── B. 素材库视频 → GIF ────────────────────────────')
let hasFfmpeg = false
try { hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 } catch { hasFfmpeg = false }
if (!hasFfmpeg) {
  console.log('  SKIP: 没有 ffmpeg')
} else {
  try {
    const videoRel = 'videoparse/downloads/test.mp4'
    const videoAbs = join(dataDir, videoRel)
    mkdirSync(dirname(videoAbs), { recursive: true })
    const mk = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=15', '-pix_fmt', 'yuv420p', videoAbs], { encoding: 'utf8' })
    check('准备测试视频（testsrc 2s）', mk.status === 0 && existsSync(videoAbs), clean(mk.stderr))
    const callGif = async (body) => {
      const r = await fetch(`${base}/agnes-studio/api/media/gif`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      return { status: r.status, data: await r.json().catch(() => ({})) }
    }
    const good = await callGif({ video: videoRel, start: 0.2, duration: 1, fps: 8, maxSide: 240 })
    check('POST /media/gif（video）返回 ok + 名称/帧率/起止', good.status === 200 && good.data.ok === true && typeof good.data.name === 'string' && good.data.fps === 8 && Math.abs(good.data.startSec - 0.2) < 1e-9 && Math.abs(good.data.durationSec - 1) < 1e-9, JSON.stringify(good).slice(0, 240))
    const gifAbs = join(dataDir, 'agent', 'images', String(good.data.name || ''))
    const head = existsSync(gifAbs) ? readFileSync(gifAbs).subarray(0, 6).toString('ascii') : ''
    check('视频 GIF 落盘在 agent/images 且为 GIF89a', existsSync(gifAbs) && head === 'GIF89a', `${gifAbs} ${head}`)
    const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'csv=p=0', gifAbs], { encoding: 'utf8' })
    const probeLine = (probe.stdout || '').trim()
    const [w, h, frames] = probeLine.split(',').map(Number)
    check('视频 GIF 可被 ffprobe 读回：240×240 且多帧', probe.status === 0 && w === 240 && h === 240 && frames > 1, `${probeLine} err=${clean(probe.stderr)}`)
    check('视频 GIF URL 指向 /agnes-studio/api/media/agent/images/', String(good.data.url || '').startsWith('/agnes-studio/api/media/agent/images/gif-'), String(good.data.url))

    const notVid = 'agent/images/not-video.png'
    writeBytes(join(dataDir, notVid), PNG_1X1)
    const badExt = await callGif({ video: notVid })
    check('非视频文件：400 + 可读错误', badExt.status === 400 && /视频/.test(String(badExt.data.error || '')), JSON.stringify(badExt))
    const badTrav = await callGif({ video: '../etc/passwd' })
    check('视频 rel 路径穿越：400', badTrav.status === 400, JSON.stringify(badTrav))
    const badMissing = await callGif({ video: 'videoparse/downloads/nope.mp4' })
    check('视频不存在：400 + 可读错误', badMissing.status === 400 && /不存在/.test(String(badMissing.data.error || '')), JSON.stringify(badMissing))
  } catch (e) {
    check('视频 GIF 块无未捕获异常', false, e instanceof Error ? e.message : String(e))
  }
}

// ── C. 角色卡 ───────────────────────────────────────────────────────────────
console.log('\n── C. 角色卡 API ──────────────────────────────────')
try {
  const api = `${base}/agnes-studio/api/characters`
  const jfetch = async (url, init) => {
    const r = await fetch(url, init)
    return { status: r.status, data: await r.json().catch(() => ({})) }
  }
  const list0 = await jfetch(api)
  check('GET /characters 初始为空数组', list0.status === 200 && list0.data.ok === true && Array.isArray(list0.data.characters) && list0.data.characters.length === 0)

  const created = await jfetch(api, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: ' 银发少女 ', prompt: '银发，黑色风衣，冷静的眼神', refImages: [dataUrl], tags: ['主角', ' 银发 ', '主角'] }),
  })
  const card = created.data.character
  check('POST 新建角色：返回 id/规范化名字/标签去重/参考图', created.status === 200 && created.data.ok === true && typeof card?.id === 'string' && card.name === '银发少女' && Array.isArray(card.tags) && card.tags.join(',') === '主角,银发' && card.refImages.length === 1, JSON.stringify(created).slice(0, 260))

  check('角色落盘到 dataDir/characters.json', existsSync(join(dataDir, 'characters.json')) && readFileSync(join(dataDir, 'characters.json'), 'utf8').includes('银发少女'))

  const updated = await jfetch(api, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: card.id, name: '银发少女·改', prompt: '新的提示词', refImages: [], tags: [] }),
  })
  check('POST 带 id 更新：同一 id、名字/提示词更新、参考图可清空', updated.status === 200 && updated.data.character?.id === card.id && updated.data.character?.name === '银发少女·改' && updated.data.character?.prompt === '新的提示词' && updated.data.character?.refImages.length === 0, JSON.stringify(updated).slice(0, 220))

  const list1 = await jfetch(api)
  check('GET 返回 1 张角色（不重复）', list1.data.characters?.length === 1, String(list1.data.characters?.length))

  const emptyName = await jfetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '  ', prompt: 'x' }) })
  check('空角色名：400 + 「角色名不能为空」', emptyName.status === 400 && /角色名不能为空/.test(String(emptyName.data.error || '')), JSON.stringify(emptyName))
  const nothing = await jfetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '空卡', prompt: '', refImages: [] }) })
  check('提示词和参考图都没有：400', nothing.status === 400 && /至少填写/.test(String(nothing.data.error || '')), JSON.stringify(nothing))
  const tooMany = await jfetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '多图', prompt: 'x', refImages: Array.from({ length: 7 }, () => dataUrl) }) })
  check('参考图超过 6 张：400', tooMany.status === 400 && /最多/.test(String(tooMany.data.error || '')), JSON.stringify(tooMany))
  const badRef = await jfetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '外链', prompt: 'x', refImages: ['https://example.com/a.png'] }) })
  check('外链参考图被拒绝（只收上传图或素材库图）', badRef.status === 400 && /参考图只支持/.test(String(badRef.data.error || '')), JSON.stringify(badRef))
  const longPrompt = await jfetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '太长', prompt: 'x'.repeat(4001) }) })
  check('提示词超过 4000 字：400', longPrompt.status === 400 && /4000/.test(String(longPrompt.data.error || '')), JSON.stringify(longPrompt))
  const ghost = await jfetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'nope', name: '幽灵', prompt: 'x' }) })
  check('更新不存在的角色：400 + 「角色不存在」', ghost.status === 400 && /角色不存在/.test(String(ghost.data.error || '')), JSON.stringify(ghost))

  const delBad = await jfetch(`${api}/..%2Fetc`, { method: 'DELETE' })
  check('DELETE 非法 id：400', delBad.status === 400, JSON.stringify(delBad))
  const del = await jfetch(`${api}/${encodeURIComponent(card.id)}`, { method: 'DELETE' })
  check('DELETE 已有角色：200 deleted', del.status === 200 && del.data.deleted === card.id, JSON.stringify(del))
  const list2 = await jfetch(api)
  check('删除后 GET 为空', list2.data.characters?.length === 0)
  const delAgain = await jfetch(`${api}/${encodeURIComponent(card.id)}`, { method: 'DELETE' })
  check('DELETE 不存在的角色：404', delAgain.status === 404, String(delAgain.status))
  const badMethod = await jfetch(api, { method: 'PUT' })
  check('PUT /characters：405', badMethod.status === 405, String(badMethod.status))
} catch (e) {
  check('角色卡块无未捕获异常', false, e instanceof Error ? e.message : String(e))
}

formalityCleanup()
console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`); process.exit(1) }
console.log('All 1.7.0 host checks passed.')
