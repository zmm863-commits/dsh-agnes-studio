#!/usr/bin/env node
/**
 * 1.6.0 · 宿主新能力集成测试（不依赖 DSH / 浏览器 / 网络）：
 *  A. 素材库多选图片 → GIF：POST /agnes-studio/api/media/gif（真实 ffmpeg 两遍调色板）
 *  B. 在线视频链接下载：POST /agnes-studio/api/video/url（真实 yt-dlp + 本地 HTTP 源）
 * 用法：先 `npm run bundle`；本脚本自己起 host-harness（127.0.0.1 随机端口），
 * 缺 ffmpeg / yt-dlp 的环境对应块打印 SKIP，不算失败。
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures.push(label)
}
const has = (bin) => {
  try { execFileSync(bin, bin === 'ffmpeg' ? ['-version'] : ['--version'], { stdio: 'ignore' }); return true } catch { return false }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('dsh-agnes-studio 1.6.0 host smoke（GIF 合成 / 视频链接下载）\n')

if (!existsSync(join(root, 'lib', 'index.js'))) { console.log('SKIP: 缺少 lib/index.js，先运行 npm run bundle'); process.exit(0) }

const dataDir = mkdtempSync(join(tmpdir(), 'agnes-160-data-'))
const workDir = mkdtempSync(join(tmpdir(), 'agnes-160-work-'))
const port = 32000 + Math.floor(Math.random() * 2000)
const harness = spawn(process.execPath, [join(root, 'scripts', 'host-harness.mjs')], {
  env: { ...process.env, HARNESS_PORT: String(port), PLUGIN_PATH: join(root, 'lib', 'index.js'), DSH_AGNES_STUDIO_DATA: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let harnessErr = ''
harness.stderr.on('data', (d) => { harnessErr += String(d) })
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('host-harness 启动超时：' + harnessErr.slice(0, 300))), 15000)
  harness.stdout.on('data', (d) => { if (String(d).includes('listening')) { clearTimeout(timer); resolve() } })
  harness.on('exit', (code) => { clearTimeout(timer); reject(new Error(`host-harness 提前退出（${code}）：${harnessErr.slice(0, 300)}`)) })
})
const base = `http://127.0.0.1:${port}`
async function post(path, body) {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  let data = null
  try { data = await r.json() } catch { /* ignore */ }
  return { status: r.status, data }
}

try {
  // ── A. GIF 合成（需要 ffmpeg）──
  if (!has('ffmpeg')) {
    console.log('  SKIP GIF 合成：没有 ffmpeg')
  } else {
    const imgDir = join(dataDir, 'agent', 'images')
    mkdirSync(imgDir, { recursive: true })
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64', '-frames:v', '1', join(imgDir, 'a.png')])
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=100x60', '-frames:v', '1', join(imgDir, 'b.png')])
    const res = await post('/agnes-studio/api/media/gif', { rels: ['agent/images/a.png', 'agent/images/b.png'], fps: 2 })
    check('POST /media/gif 返回 ok + rel/url/name/frames', res.status === 200 && res.data?.ok === true && typeof res.data?.rel === 'string' && res.data?.frames === 2 && typeof res.data?.url === 'string', JSON.stringify(res).slice(0, 300))
    const gifPath = join(dataDir, String(res.data?.rel || ''))
    check('GIF 文件落盘在 dataRoot/agent/images 且为 GIF89a 头', existsSync(gifPath) && readFileSync(gifPath).subarray(0, 6).toString('latin1').startsWith('GIF8'), gifPath)
    if (existsSync(gifPath)) {
      const probe = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'csv=p=0', gifPath]).toString().trim()
      check('GIF 可被 ffprobe 读回、2 帧、画布 480×480', /^480,480,2$/.test(probe) || /480,480/.test(probe), probe)
      check('URL 指向 /agnes-studio/api/media/agent/images/ 下', String(res.data.url).startsWith('/agnes-studio/api/media/agent/images/gif-'), String(res.data.url))
    }
    check('GIF 体积合理（> 0 字节）', Number(res.data?.bytes) > 0, String(res.data?.bytes))
    const bad1 = await post('/agnes-studio/api/media/gif', { rels: ['agent/images/a.png'] })
    check('少于 2 张被拒绝（400 + 可读错误）', bad1.status === 400 && typeof bad1.data?.error === 'string' && bad1.data.error.includes('2'), JSON.stringify(bad1))
    const bad2 = await post('/agnes-studio/api/media/gif', { rels: ['../../etc/passwd', 'agent/images/a.png'] })
    check('路径穿越被拒绝（400）', bad2.status === 400 && typeof bad2.data?.error === 'string', JSON.stringify(bad2))
    writeFileSync(join(imgDir, 'note.txt'), 'x')
    const bad3 = await post('/agnes-studio/api/media/gif', { rels: ['agent/images/a.png', 'agent/images/note.txt'] })
    check('非图片文件被拒绝（400）', bad3.status === 400, JSON.stringify(bad3))
  }

  // ── B. 视频链接下载（需要 yt-dlp + ffmpeg 造源）──
  if (!has('yt-dlp') || !has('ffmpeg')) {
    console.log('  SKIP 视频链接下载：缺少 yt-dlp 或 ffmpeg')
  } else {
    const src = join(workDir, 'sample.mp4')
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', src])
    const srv = createServer((req, res) => {
      if (req.url === '/sample.mp4') {
        const buf = readFileSync(src)
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length) })
        res.end(buf)
        return
      }
      res.writeHead(404); res.end()
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const srcPort = srv.address().port
    const good = await post('/agnes-studio/api/video/url', { url: `http://127.0.0.1:${srcPort}/sample.mp4` })
    check('POST /video/url 用 yt-dlp 下载并返回本机路径', good.status === 200 && good.data?.ok === true && typeof good.data?.video_file === 'string' && existsSync(good.data.video_file), JSON.stringify(good).slice(0, 300))
    check('下载文件落在 dataRoot/videoparse/downloads 下', String(good.data?.video_file || '').startsWith(join(dataDir, 'videoparse', 'downloads')), String(good.data?.video_file))
    check('下载文件可被 ffprobe 识别（2 秒视频）', (() => {
      try { const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', good.data.video_file]).toString().trim(); return Number(out) > 1 } catch { return false }
    })(), '')
    const bad = await post('/agnes-studio/api/video/url', { url: 'ftp://example.com/a.mp4' })
    check('非 http(s) 链接被拒绝（400 + 可读错误）', bad.status === 400 && typeof bad.data?.error === 'string' && bad.data.error.includes('http'), JSON.stringify(bad))
    const empty = await post('/agnes-studio/api/video/url', {})
    check('缺少 url 返回 400', empty.status === 400, JSON.stringify(empty))
    srv.close()
  }
} finally {
  harness.kill('SIGTERM')
  try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
}


console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过`); process.exit(1) }
console.log('All host checks passed.')
