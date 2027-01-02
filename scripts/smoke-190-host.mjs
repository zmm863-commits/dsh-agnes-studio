#!/usr/bin/env node
/**
 * 1.9.0 · 本地生图「一键准备」宿主集成测试（不触网、不装真 ComfyUI）。
 *
 * 用协议级假 ComfyUI（/system_stats、/prompt、/history、/view、/upload/image）+
 * 假便携版模板 + 假 7z 解压器 + 本地 HTTP 夹具，跑真实 HTTP 请求：
 *   A. 状态 / 预设 / 国内源链接 / 参数校验
 *   B. 一键准备（NVIDIA + FLUX.2 Klein 4B）：下载 → 解压 → 启动 → 下模型 → 写配置
 *   C. FLUX.2 Klein 4B 生成：workflow 节点与官方模板一致；参考图 / 非法尺寸被拒
 *   D. SD1.5 + LCM 模型下载与生成：LoRA / lcm 采样；图生图上传
 *   E. 运行生命周期：停止 / 启动 / 定位已有目录 / 配置校验
 */
import { spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${ok || !detail ? '' : ' — ' + String(detail).slice(0, 420)}`)
  if (!ok) failures.push(label)
}
const clean = (s) => String(s ?? '').slice(0, 320)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==', 'base64')
const DATA_URL = 'data:image/png;base64,' + PNG_1X1.toString('base64')

console.log('dsh-agnes-studio 1.9.0 host smoke（本地生图一键准备：下载 / 解压 / 启动 / 模型国内源）\n')
if (!existsSync(join(root, 'lib', 'index.js'))) { console.log('SKIP: 缺少 lib/index.js，先运行 npm run bundle'); process.exit(0) }

const tmp = mkdtempSync(join(tmpdir(), 'agnes-lg-'))
const dataDir = join(tmp, 'data')
const fixtureDir = join(tmp, 'fixture')
mkdirSync(dataDir, { recursive: true })
mkdirSync(fixtureDir, { recursive: true })

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = createNetServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

// ── 假 ComfyUI 服务（由假便携版的 python 脚本启动）─────────────────────────────
const fakeServer = join(fixtureDir, 'fake-comfy-server.mjs')
writeFileSync(fakeServer, `
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
let port = 8188
for (let i = 0; i < args.length; i++) if (args[i] === '--port') port = Number(args[i + 1])
const log = process.env.FAKE_COMFY_LOG || ''
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==', 'base64')
const record = (o) => { if (log) appendFileSync(log, JSON.stringify(o) + '\\n') }
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const send = (code, obj, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(obj) : obj) }
  try {
    if (req.method === 'POST' && url.pathname === '/prompt') {
      let raw = ''
      for await (const c of req) raw += c
      let body = {}
      try { body = JSON.parse(raw) } catch { /* ignore */ }
      record({ path: '/prompt', body })
      send(200, { prompt_id: 'p-' + Date.now().toString(36), node_errors: {} })
      return
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      let n = 0
      for await (const c of req) n += c.length
      record({ path: '/upload/image', bytes: n })
      send(200, { name: 'uploaded-ref.png', subfolder: '' })
      return
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      record({ path: '/history' })
      const promptId = decodeURIComponent(url.pathname.slice('/history/'.length))
      send(200, { [promptId]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } })
      return
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); return
    }
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      send(200, { system: { comfyui_version: 'mock-1.9' }, devices: [{ name: 'Mock GPU', type: 'xpu', vram_total: 16 * 1024 ** 3, vram_free: 12 * 1024 ** 3 }] })
      return
    }
    if (req.method === 'GET' && url.pathname === '/object_info/CheckpointLoaderSimple') {
      send(200, { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['v1-5-pruned-emaonly-fp16.safetensors']] } } } })
      return
    }
    send(404, { error: 'not found' })
  } catch (e) { send(500, { error: String(e) }) }
})
server.listen(port, '127.0.0.1')
process.on('SIGTERM', () => server.close(() => process.exit(0)))
`)

const launcher = `#!/bin/sh
port=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--port" ]; then port="$a"; fi
  prev="$a"
done
if [ -z "$port" ]; then port=8188; fi
exec node "$FAKE_COMFY_SERVER" --port "$port"
`
function buildTemplate(templateName, rootName) {
  const base = join(fixtureDir, templateName, rootName)
  mkdirSync(join(base, 'ComfyUI', 'models', 'checkpoints'), { recursive: true })
  writeFileSync(join(base, 'ComfyUI', 'main.py'), '# mock main\n')
  writeFileSync(join(base, rootName.includes('intel') ? 'run_intel_gpu.bat' : 'run_nvidia_gpu.bat'), '@echo off\n')
  mkdirSync(join(base, 'python_embeded'), { recursive: true })
  writeFileSync(join(base, 'python_embeded', 'python'), launcher)
  chmodSync(join(base, 'python_embeded', 'python'), 0o755)
}
buildTemplate('template-nvidia', 'ComfyUI_windows_portable')
buildTemplate('template-intel', 'ComfyUI_windows_portable_intel')

const fake7z = join(fixtureDir, 'fake-7z.sh')
writeFileSync(fake7z, `#!/bin/sh
# 假 7z：x -y -bd -o<dest> <archive>
dest=""
archive=""
for a in "$@"; do
  case "$a" in
    -o*) dest="\${a#-o}" ;;
    *.7z) archive="$a" ;;
  esac
done
if [ -z "$dest" ]; then echo "no -o" >&2; exit 2; fi
mkdir -p "$dest"
if echo "$archive" | grep -q intel; then
  src="$FAKE_PORTABLE_SRC_INTEL"
else
  src="$FAKE_PORTABLE_SRC_NVIDIA"
fi
cp -a "$src/." "$dest/"
`)
chmodSync(fake7z, 0o755)

// ── 夹具：模型文件 + 便携包（本地 HTTP 提供）─────────────────────────────────
const fixtureModels = join(fixtureDir, 'models')
const makeFixtureModel = (presetId, folder, name) => {
  const dir = join(fixtureModels, presetId, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), `MOCK-MODEL:${presetId}/${folder}/${name}\n`)
}
makeFixtureModel('flux2-klein-4b', 'diffusion_models', 'flux-2-klein-4b.safetensors')
makeFixtureModel('flux2-klein-4b', 'text_encoders', 'qwen_3_4b.safetensors')
makeFixtureModel('flux2-klein-4b', 'vae', 'flux2-vae.safetensors')
makeFixtureModel('sd15-lcm', 'checkpoints', 'v1-5-pruned-emaonly-fp16.safetensors')
makeFixtureModel('sd15-lcm', 'loras', 'lcm-lora-sdv1-5.safetensors')
const archiveNvidia = Buffer.from('MOCK-7Z-NVIDIA-'.repeat(200))
const archiveIntel = Buffer.from('MOCK-7Z-INTEL-'.repeat(200))

let rangeCalls = 0
let slowHits = 0
let fastHits = 0
const fixtureServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const sendBuf = (buf, type = 'application/octet-stream') => {
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
    if (range) {
      rangeCalls += 1
      const start = Number(range[1])
      const slice = buf.subarray(start)
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': slice.length, 'Content-Range': `bytes ${start}-${buf.length - 1}/${buf.length}`, 'Accept-Ranges': 'bytes' })
      res.end(slice)
      return
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Accept-Ranges': 'bytes' })
    res.end(buf)
  }
  if (url.pathname === '/comfy-nvidia.7z') return sendBuf(archiveNvidia)
  if (url.pathname === '/comfy-intel.7z') return sendBuf(archiveIntel)
  // 1.9.4：多源测速夹具 —— 慢源只发 1KB 后挂住（测速会超时放弃），快源正常返回
  if (url.pathname === '/slow-nvidia.7z') {
    slowHits += 1
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': archiveNvidia.length })
    res.write(archiveNvidia.subarray(0, 1024))
    const timer = setTimeout(() => { try { res.end(archiveNvidia.subarray(1024)) } catch { /* ignore */ } }, 4000)
    res.on('close', () => clearTimeout(timer))
    return
  }
  if (url.pathname === '/fast-nvidia.7z') { fastHits += 1; return sendBuf(archiveNvidia) }
  if (url.pathname.startsWith('/models/')) {
    const rel = decodeURIComponent(url.pathname.slice('/models/'.length))
    const file = join(fixtureModels, rel)
    if (file.startsWith(fixtureModels) && existsSync(file)) return sendBuf(readFileSync(file))
    res.writeHead(404); res.end('not found'); return
  }
  // 404 测试路径
  res.writeHead(404); res.end('not found')
})
await new Promise((r) => fixtureServer.listen(0, '127.0.0.1', r))
const fixtureBase = `http://127.0.0.1:${fixtureServer.address().port}`

// ── host-harness ──────────────────────────────────────────────────────────────
const harnessPort = await freePort()
const comfyLog = join(fixtureDir, 'comfy-requests.jsonl')
const harness = spawn(process.execPath, [join(root, 'scripts', 'host-harness.mjs')], {
  env: {
    ...process.env,
    HARNESS_PORT: String(harnessPort),
    PLUGIN_PATH: join(root, 'lib', 'index.js'),
    DSH_AGNES_STUDIO_DATA: dataDir,
    // 1.9.0 Linux 支持后：本测试仍验证 Windows 便携版分支（在 Linux 上用 env 模拟 win32；7z / 便携 python 都是夹具）
    AGNES_LOCALGEN_OS: 'win32',
    AGNES_LOCALGEN_PARALLEL_MIN_BYTES: '1',
    AGNES_LOCALGEN_COMFY_URL_NVIDIA: `${fixtureBase}/comfy-nvidia.7z`,
    AGNES_LOCALGEN_COMFY_URLS_NVIDIA: `${fixtureBase}/slow-nvidia.7z,${fixtureBase}/fast-nvidia.7z`,
    AGNES_LOCALGEN_COMFY_URL_INTEL: `${fixtureBase}/comfy-intel.7z`,
    AGNES_LOCALGEN_MODEL_BASE: `${fixtureBase}/models`,
    AGNES_LOCALGEN_7Z: fake7z,
    FAKE_COMFY_SERVER: fakeServer,
    FAKE_COMFY_LOG: comfyLog,
    FAKE_PORTABLE_SRC_NVIDIA: join(fixtureDir, 'template-nvidia'),
    FAKE_PORTABLE_SRC_INTEL: join(fixtureDir, 'template-intel'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let harnessLog = ''
harness.stdout.on('data', (c) => { harnessLog += String(c) })
harness.stderr.on('data', (c) => { harnessLog += String(c) })
const base = `http://127.0.0.1:${harnessPort}`
const api = (p) => `${base}/agnes-studio/api/${p}`
async function call(method, url, body) {
  const resp = await fetch(url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await resp.text()
  let data = {}
  try { data = JSON.parse(text) } catch { data = { raw: text } }
  return { status: resp.status, data }
}
async function waitJob(label, timeoutMs = 60_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const r = await call('GET', api('localgen/state'))
    const job = r.data?.job
    if (job !== undefined && job !== null && job.status !== 'running') return job
    await sleep(250)
  }
  throw new Error(`job timeout: ${label}`)
}
const readPrompts = () => {
  if (!existsSync(comfyLog)) return []
  return readFileSync(comfyLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.path === '/prompt')
}
const nodesOf = (workflow) => Object.values(workflow).map((n) => ({ class_type: n.class_type, inputs: n.inputs }))
const nodeBy = (workflow, type) => nodesOf(workflow).filter((n) => n.class_type === type)

try {
  let ok = false
  for (let i = 0; i < 80; i++) {
    try { const r = await call('GET', api('models')); if (r.status === 200) { ok = true; break } } catch { /* retry */ }
    await sleep(200)
  }
  check('host-harness 已启动', ok, clean(harnessLog.slice(-300)))
  if (!ok) throw new Error('harness not ready')

  // ── A. 状态 / 预设 / 国内源 ───────────────────────────────────────────────
  console.log('── A. 状态 / 预设 / 国内源 ─────────────────────────────')
  const st0 = await call('GET', api('localgen/state'))
  check('初始状态：2 个平台、2 个模型预设、未安装、未运行', st0.data?.ok === true && Array.isArray(st0.data.platforms) && st0.data.platforms.length === 2 && st0.data.presets?.length === 2 && st0.data.portable === null && st0.data.runtime === null, JSON.stringify(st0.data).slice(0, 300))
  const presetFlux = st0.data.presets?.find((p) => p.id === 'flux2-klein-4b')
  const presetSd = st0.data.presets?.find((p) => p.id === 'sd15-lcm')
  check('预设：FLUX.2 Klein 4B（N 卡推荐，4 步，Apache-2.0，国内源链接）', presetFlux?.steps === 4 && presetFlux?.recommendedFor?.includes('nvidia') && presetFlux?.license?.includes('Apache-2.0') && presetFlux?.links?.some((l) => l.url.includes('modelscope.cn')) && presetFlux?.links?.some((l) => l.url.includes('hf-mirror.com')), JSON.stringify(presetFlux).slice(0, 240))
  check('预设：SD1.5 + LCM（核显推荐，4 步，512×512，国内源链接）', presetSd?.steps === 4 && presetSd?.cfg === 1.5 && presetSd?.baseSize === '512x512' && presetSd?.recommendedFor?.includes('intel') && presetSd?.links?.some((l) => l.url.includes('modelscope.cn')), JSON.stringify(presetSd).slice(0, 240))
  check('平台：NVIDIA / Intel 均为 GitHub 官方 latest 直链与 7z 文件名', st0.data.platforms?.every((p) => /ComfyUI_windows_portable_(nvidia|intel)\.7z$/.test(p.downloadUrl) && p.downloadUrl.startsWith('https://github.com/Comfy-Org/ComfyUI/releases/latest/download/')) && st0.data.platforms?.[0]?.downloadUrl.includes('nvidia') && st0.data.platforms?.[1]?.downloadUrl.includes('intel'), JSON.stringify(st0.data.platforms?.map((p) => p.downloadUrl)))
  check('推荐映射：NVIDIA → flux2-klein-4b，Intel → sd15-lcm', st0.data.recommended?.nvidia === 'flux2-klein-4b' && st0.data.recommended?.intel === 'sd15-lcm', JSON.stringify(st0.data.recommended))
  const badPlatform = await call('POST', api('localgen/prepare'), { platform: 'amd' })
  check('非法平台：400 + 可读错误', badPlatform.status === 400 && /nvidia、intel 或 cpu/.test(badPlatform.data?.error ?? ''), JSON.stringify(badPlatform))
  const badPreset = await call('POST', api('localgen/model'), { presetId: 'nope' })
  check('未知模型预设：400', badPreset.status === 400 && /未知的模型预设/.test(badPreset.data?.error ?? ''), JSON.stringify(badPreset))
  const badModelBefore = await call('POST', api('localgen/model'), { presetId: 'sd15-lcm' })
  check('未安装 ComfyUI 时下载模型：400 + 提示先一键准备', badModelBefore.status === 400 && /一键准备|已有 ComfyUI/.test(badModelBefore.data?.error ?? ''), JSON.stringify(badModelBefore))
  const badArchive = await call('POST', api('localgen/install-archive'), { file: '/tmp/definitely-no-such-file.7z' })
  check('安装包不存在：400', badArchive.status === 400 && /找不到安装包/.test(badArchive.data?.error ?? ''), JSON.stringify(badArchive))
  const badPort = await call('POST', api('localgen/config'), { port: 80 })
  check('端口校验：80 被拒（400）', badPort.status === 400 && /端口/.test(badPort.data?.error ?? ''), JSON.stringify(badPort))

  // ── B. 一键准备（NVIDIA + FLUX.2 Klein 4B）─────────────────────────────────
  console.log('── B. 一键准备：NVIDIA + FLUX.2 Klein 4B ─────────────────')
  const prep = await call('POST', api('localgen/prepare'), { platform: 'nvidia' })
  check('一键准备启动：返回运行中任务（默认预设 flux2-klein-4b）', prep.status === 200 && prep.data?.ok === true && prep.data.job?.status === 'running' && prep.data.job?.presetId === 'flux2-klein-4b' && prep.data.job?.platform === 'nvidia', JSON.stringify(prep.data).slice(0, 300))
  const prepAgain = await call('POST', api('localgen/prepare'), { platform: 'nvidia' })
  check('任务进行中再次启动被拒（400）', prepAgain.status === 400 && /已有本地生图任务/.test(prepAgain.data?.error ?? ''), JSON.stringify(prepAgain))
  const job1 = await waitJob('bootstrap nvidia')
  check('一键准备完成：phase=done，消息含 FLUX.2 Klein 4B', job1.status === 'done' && job1.phase === 'done' && /FLUX\.2 Klein 4B/.test(job1.message ?? ''), JSON.stringify(job1).slice(0, 300))
  const archivePath = join(dataDir, 'localgen', 'downloads', 'ComfyUI_windows_portable_nvidia.7z')
  check('ComfyUI 便携包下载到 dataRoot/localgen/downloads（夹具字节完整）', existsSync(archivePath) && readFileSync(archivePath).equals(archiveNvidia), archivePath)
  check('大文件下载走 4 连接分段并行（夹具收到 Range 分段请求）', rangeCalls >= 4, `rangeCalls=${rangeCalls}`)
  check('多源下载先测速选最快源（慢源仅用于测速）', fastHits >= 1 && slowHits === 1, `slowHits=${slowHits} fastHits=${fastHits}`)
  const portableRoot = join(dataDir, 'localgen', 'install', 'ComfyUI_windows_portable')
  check('解压出便携版结构（python_embeded + ComfyUI/main.py）', existsSync(join(portableRoot, 'python_embeded', 'python')) && existsSync(join(portableRoot, 'ComfyUI', 'main.py')), portableRoot)
  const modelBase = join(portableRoot, 'ComfyUI', 'models')
  check('FLUX.2 Klein 4B 三个文件落到 ComfyUI/models 对应目录', ['diffusion_models/flux-2-klein-4b.safetensors', 'text_encoders/qwen_3_4b.safetensors', 'vae/flux2-vae.safetensors'].every((p) => existsSync(join(modelBase, p)) && readFileSync(join(modelBase, p), 'utf8').startsWith('MOCK-MODEL:flux2-klein-4b/')), readdirSync(modelBase).join(','))
  // 1.9.4：waitJob 轮询 state 可能把「启动中 false」写进 1.5s 的 reachableCache；等缓存过期后再断言
  let st1 = await call('GET', api('localgen/state'))
  for (let i = 0; i < 20 && st1.data?.runtime?.reachable !== true; i++) { await sleep(200); st1 = await call('GET', api('localgen/state')) }
  check('状态：portable 指向解压目录，runtime 运行且可达', st1.data?.portable?.root === portableRoot && st1.data?.runtime?.running === true && st1.data?.runtime?.reachable === true, JSON.stringify({ portable: st1.data?.portable, runtime: st1.data?.runtime }).slice(0, 300))
  const comfyCfg = JSON.parse(readFileSync(join(dataDir, 'comfyui', 'config.json'), 'utf8'))
  check('ComfyUI 配置已写入本机地址（http://127.0.0.1:<port>）', /^http:\/\/127\.0\.0\.1:\d+$/.test(comfyCfg.baseUrl) && comfyCfg.baseUrl === st1.data?.comfy?.baseUrl, JSON.stringify(comfyCfg))
  check('状态：flux2 预设 installed=true，sd15 预设 installed=false', st1.data?.presets?.find((p) => p.id === 'flux2-klein-4b')?.installed === true && st1.data?.presets?.find((p) => p.id === 'sd15-lcm')?.installed === false, JSON.stringify(st1.data?.presets?.map((p) => [p.id, p.installed])))
  const models1 = await call('GET', api('models'))
  check('/api/models 注入 comfyui:local-flux2-klein-4b（本地 · FLUX.2 Klein 4B）', models1.data?.imageModels?.['comfyui:local-flux2-klein-4b']?.includes('本地 · FLUX.2 Klein 4B') === true, JSON.stringify(models1.data?.imageModels ?? {}).slice(0, 400))
  check('/api/models 未安装的 sd15 预设不出现', models1.data?.imageModels?.['comfyui:local-sd15-lcm'] === undefined)

  // ── C. FLUX.2 Klein 4B 生成 ────────────────────────────────────────────────
  console.log('── C. FLUX.2 Klein 4B 生成（workflow / 参考图 / 校验）─────')
  const genFlux = await call('POST', api('comfy/generate'), { model: 'comfyui:local-flux2-klein-4b', prompt: '一只橘猫在雨夜霓虹街道上', size: '1024x1024', seed: 1234 })
  check('FLUX.2 Klein 4B 生成成功并返回本地媒体 URL', genFlux.status === 200 && genFlux.data?.ok === true && /^\/agnes-studio\/api\/media\/agent\/images\//.test(genFlux.data?.url ?? ''), JSON.stringify(genFlux.data).slice(0, 300))
  const prompts1 = readPrompts()
  const wfFlux = prompts1[prompts1.length - 1]?.body?.prompt
  const fluxNodes = wfFlux !== undefined ? nodesOf(wfFlux) : []
  check('workflow：UNETLoader / CLIPLoader(flux2) / VAELoader 用对文件名', wfFlux !== undefined && nodeBy(wfFlux, 'UNETLoader')[0]?.inputs.unet_name === 'flux-2-klein-4b.safetensors' && nodeBy(wfFlux, 'CLIPLoader')[0]?.inputs.clip_name === 'qwen_3_4b.safetensors' && nodeBy(wfFlux, 'CLIPLoader')[0]?.inputs.type === 'flux2' && nodeBy(wfFlux, 'VAELoader')[0]?.inputs.vae_name === 'flux2-vae.safetensors', JSON.stringify(fluxNodes).slice(0, 300))
  check('workflow：Flux2Scheduler 4 步 / 1024×1024；CFGGuider cfg=1；euler', nodeBy(wfFlux, 'Flux2Scheduler')[0]?.inputs.steps === 4 && nodeBy(wfFlux, 'Flux2Scheduler')[0]?.inputs.width === 1024 && nodeBy(wfFlux, 'Flux2Scheduler')[0]?.inputs.height === 1024 && nodeBy(wfFlux, 'CFGGuider')[0]?.inputs.cfg === 1 && nodeBy(wfFlux, 'KSamplerSelect')[0]?.inputs.sampler_name === 'euler', JSON.stringify(fluxNodes.filter((n) => ['Flux2Scheduler', 'CFGGuider', 'KSamplerSelect'].includes(n.class_type))).slice(0, 300))
  check('workflow：EmptyFlux2LatentImage + ConditioningZeroOut + SamplerCustomAdvanced + SaveImage', nodeBy(wfFlux, 'EmptyFlux2LatentImage')[0]?.inputs.width === 1024 && nodeBy(wfFlux, 'EmptyFlux2LatentImage')[0]?.inputs.height === 1024 && nodeBy(wfFlux, 'ConditioningZeroOut').length === 1 && nodeBy(wfFlux, 'SamplerCustomAdvanced').length === 1 && nodeBy(wfFlux, 'SaveImage').length === 1, JSON.stringify(fluxNodes.map((n) => n.class_type)))
  check('workflow：正向提示词与种子写入（seed=1234）', nodeBy(wfFlux, 'CLIPTextEncode')[0]?.inputs.text?.includes('一只橘猫在雨夜霓虹街道上') === true && nodeBy(wfFlux, 'RandomNoise')[0]?.inputs.noise_seed === 1234, JSON.stringify({ texts: nodeBy(wfFlux, 'CLIPTextEncode').map((n) => n.inputs.text), noise: nodeBy(wfFlux, 'RandomNoise')[0]?.inputs }))
  const genFluxRef = await call('POST', api('comfy/generate'), { model: 'comfyui:local-flux2-klein-4b', prompt: '带参考图', size: '1024x1024', images: [DATA_URL] })
  check('FLUX.2 Klein 4B 带参考图：400 + 可读说明（不提交出图）', genFluxRef.status === 400 && /只支持文生图/.test(genFluxRef.data?.error ?? '') && readPrompts().length === prompts1.length, JSON.stringify(genFluxRef.data))
  const genBadSize = await call('POST', api('comfy/generate'), { model: 'comfyui:local-flux2-klein-4b', prompt: 'x', size: 'abc' })
  check('非法尺寸：400 + 可读错误', genBadSize.status === 400 && /尺寸格式不合法/.test(genBadSize.data?.error ?? ''), JSON.stringify(genBadSize.data))

  // ── D. SD1.5 + LCM 模型下载与生成（含图生图）────────────────────────────────
  console.log('── D. SD1.5 + LCM：模型下载 / 生成 / 图生图 ────────────')
  const dlSd = await call('POST', api('localgen/model'), { presetId: 'sd15-lcm' })
  check('单独下载模型任务启动', dlSd.status === 200 && dlSd.data?.ok === true && dlSd.data.job?.presetId === 'sd15-lcm', JSON.stringify(dlSd.data).slice(0, 200))
  const job2 = await waitJob('model sd15')
  check('SD1.5 + LCM 下载完成：phase=done', job2.status === 'done' && job2.phase === 'done' && /SD1\.5/.test(job2.message ?? ''), JSON.stringify(job2).slice(0, 300))
  check('SD1.5 checkpoint 与 LCM LoRA 落盘', existsSync(join(modelBase, 'checkpoints', 'v1-5-pruned-emaonly-fp16.safetensors')) && existsSync(join(modelBase, 'loras', 'lcm-lora-sdv1-5.safetensors')), readdirSync(modelBase).join(','))
  const st2 = await call('GET', api('localgen/state'))
  const models2 = await call('GET', api('models'))
  check('模型列表包含两个本地预设', st2.data?.presets?.every((p) => p.installed === true) && models2.data?.imageModels?.['comfyui:local-sd15-lcm']?.includes('本地 · SD1.5 + LCM') === true && models2.data?.imageModels?.['comfyui:local-flux2-klein-4b'] !== undefined, JSON.stringify(models2.data?.imageModels ?? {}).slice(0, 400))
  const comfyCfg2 = JSON.parse(readFileSync(join(dataDir, 'comfyui', 'config.json'), 'utf8'))
  check('默认 checkpoint 自动设为 SD1.5 文件', comfyCfg2.checkpoint === 'v1-5-pruned-emaonly-fp16.safetensors', JSON.stringify(comfyCfg2))
  const genSd = await call('POST', api('comfy/generate'), { model: 'comfyui:local-sd15-lcm', prompt: 'a red apple on a table', size: '512x512', seed: 7 })
  check('SD1.5 + LCM 生成成功并返回本地媒体 URL', genSd.status === 200 && genSd.data?.ok === true && /^\/agnes-studio\/api\/media\/agent\/images\//.test(genSd.data?.url ?? ''), JSON.stringify(genSd.data).slice(0, 300))
  const prompts2 = readPrompts()
  const wfLcm = prompts2[prompts2.length - 1]?.body?.prompt
  check('workflow：CheckpointLoaderSimple + LoraLoader（lcm-lora-sdv1-5）', wfLcm !== undefined && nodeBy(wfLcm, 'CheckpointLoaderSimple')[0]?.inputs.ckpt_name === 'v1-5-pruned-emaonly-fp16.safetensors' && nodeBy(wfLcm, 'LoraLoader')[0]?.inputs.lora_name === 'lcm-lora-sdv1-5.safetensors' && nodeBy(wfLcm, 'LoraLoader')[0]?.inputs.strength_model === 1 && nodeBy(wfLcm, 'LoraLoader')[0]?.inputs.strength_clip === 1, JSON.stringify(wfLcm).slice(0, 400))
  check('workflow：KSampler 4 步 / CFG 1.5 / sampler lcm / scheduler sgm_uniform；512×512', nodeBy(wfLcm, 'KSampler')[0]?.inputs.steps === 4 && nodeBy(wfLcm, 'KSampler')[0]?.inputs.cfg === 1.5 && nodeBy(wfLcm, 'KSampler')[0]?.inputs.sampler_name === 'lcm' && nodeBy(wfLcm, 'KSampler')[0]?.inputs.scheduler === 'sgm_uniform' && nodeBy(wfLcm, 'EmptyLatentImage')[0]?.inputs.width === 512, JSON.stringify(nodeBy(wfLcm, 'KSampler')[0]?.inputs))
  const genSdRef = await call('POST', api('comfy/generate'), { model: 'comfyui:local-sd15-lcm', prompt: 'img2img ref', size: '512x512', images: [DATA_URL], seed: 8 })
  const prompts3 = readPrompts()
  const wfLcmRef = prompts3[prompts3.length - 1]?.body?.prompt
  const uploads = existsSync(comfyLog) ? readFileSync(comfyLog, 'utf8').split('\n').filter((l) => l.includes('"/upload/image"')) : []
  check('SD1.5 + LCM 图生图：上传参考图 + LoadImage/ImageScale/VAEEncode', genSdRef.status === 200 && genSdRef.data?.ok === true && uploads.length === 1 && wfLcmRef !== undefined && nodeBy(wfLcmRef, 'LoadImage')[0]?.inputs.image === 'uploaded-ref.png' && nodeBy(wfLcmRef, 'ImageScale')[0]?.inputs.width === 512 && nodeBy(wfLcmRef, 'VAEEncode').length === 1 && nodeBy(wfLcmRef, 'KSampler')[0]?.inputs.latent_image?.[0] === '12', JSON.stringify({ status: genSdRef.status, uploads: uploads.length, detail: genSdRef.data?.error }).slice(0, 300))

  // ── E. 生命周期：停止 / 启动 / 定位已有目录 ─────────────────────────────────
  console.log('── E. 生命周期：停止 / 再启动 / 定位已有目录 ─────────────')
  const stop = await call('POST', api('localgen/stop'))
  await sleep(600)
  const stAfterStop = await call('GET', api('localgen/state'))
  check('停止：返回 ok，状态 runtime=null、进程已结束', stop.status === 200 && stop.data?.ok === true && stAfterStop.data?.runtime === null, JSON.stringify({ stop: stop.data, runtime: stAfterStop.data?.runtime }))
  const stPort = await call('POST', api('localgen/config'), { port: 8288 })
  check('修改端口：保存成功', stPort.status === 200 && stPort.data?.ok === true && stPort.data?.config?.port === 8288, JSON.stringify(stPort.data))
  const start2 = await call('POST', api('localgen/start'), { platform: 'nvidia', waitMs: 20000 })
  const stAfterStart = await call('GET', api('localgen/state'))
  check('再次启动：使用新端口（8288）并可达', start2.status === 200 && start2.data?.ok === true && start2.data?.port === 8288 && stAfterStart.data?.runtime?.running === true && stAfterStart.data?.runtime?.reachable === true && stAfterStart.data?.comfy?.baseUrl === 'http://127.0.0.1:8288', JSON.stringify({ start: start2.data, runtime: stAfterStart.data?.runtime, comfy: stAfterStart.data?.comfy }).slice(0, 320))
  const genAfter = await call('POST', api('comfy/generate'), { model: 'comfyui:local-sd15-lcm', prompt: 'after restart', size: '512x512', seed: 9 })
  check('重启后仍可生成图片', genAfter.status === 200 && genAfter.data?.ok === true, JSON.stringify(genAfter.data).slice(0, 200))

  // 定位已有目录（先停掉运行中的）
  await call('POST', api('localgen/stop'))
  const manualDir = join(tmp, 'manual')
  mkdirSync(manualDir, { recursive: true })
  // 用模板（含 ComfyUI_windows_portable）直接作为「用户已有目录」
  const portableCopy = join(manualDir, 'ComfyUI_windows_portable')
  mkdirSync(join(portableCopy, 'ComfyUI', 'models', 'checkpoints'), { recursive: true })
  writeFileSync(join(portableCopy, 'ComfyUI', 'main.py'), '# manual mock\n')
  mkdirSync(join(portableCopy, 'python_embeded'), { recursive: true })
  writeFileSync(join(portableCopy, 'python_embeded', 'python'), launcher)
  chmodSync(join(portableCopy, 'python_embeded', 'python'), 0o755)
  writeFileSync(join(portableCopy, 'run_nvidia_gpu.bat'), '@echo off\n')
  const locate = await call('POST', api('localgen/locate'), { dir: manualDir })
  const stLocated = await call('GET', api('localgen/state'))
  check('定位已有 ComfyUI 目录：识别便携版并保存', locate.status === 200 && locate.data?.ok === true && locate.data?.info?.root === portableCopy && stLocated.data?.installDir === portableCopy && stLocated.data?.portable?.root === portableCopy, JSON.stringify({ locate: locate.data, installDir: stLocated.data?.installDir }).slice(0, 320))
  const locateBad = await call('POST', api('localgen/locate'), { dir: join(tmp, 'nope') })
  check('定位不存在目录：400 + 可读错误', locateBad.status === 400 && /目录不存在/.test(locateBad.data?.error ?? ''), JSON.stringify(locateBad.data))
  const emptyDir = join(tmp, 'empty-dir')
  mkdirSync(emptyDir, { recursive: true })
  const locateNoPortable = await call('POST', api('localgen/locate'), { dir: emptyDir })
  check('定位无便携版目录：400 + 可读错误', locateNoPortable.status === 400 && /没有找到已安装的 ComfyUI/.test(locateNoPortable.data?.error ?? ''), JSON.stringify(locateNoPortable.data))
} catch (e) {
  check('宿主测试块无未捕获异常', false, e instanceof Error ? (e.stack || e.message) : String(e))
} finally {
  try { await fetch(api('localgen/stop'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }) } catch { /* ignore */ }
  try { harness.kill('SIGTERM') } catch { /* ignore */ }
  try { fixtureServer.close() } catch { /* ignore */ }
  await sleep(500)
  try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`); process.exit(1) }
console.log('All 1.9.0 host checks passed.')
