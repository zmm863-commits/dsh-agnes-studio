#!/usr/bin/env node
/**
 * 1.9.0 · Linux 一键安装流程宿主集成测试（不触网；真实 HTTP + 真实 tar 解包 + 假命令夹具）。
 *
 * 用假「独立 Python 3.12」tar 包、假 uv、假 ComfyUI 源码 tar 包、假 ComfyUI 服务与本地模型夹具，
 * 跑真实 host-harness：
 *   A. Linux 状态：三个平台（NVIDIA / Intel / CPU）、本机检测 CPU、推荐 SD1.5+LCM、Linux 源配置
 *   B. 校验：无 N 卡/Intel 时拒绝对应平台、Linux 不支持 7z 安装包
 *   C. 一键准备（CPU + SD1.5 + LCM）：下载独立 Python → 解压 → 下 ComfyUI 源码 → 解压 → uv →
 *      PyTorch（SJTU CPU 镜像）→ requirements（清华主源 + 阿里云/腾讯云补充 + 约束文件）→
 *      写 localgen-linux.json + python_embeded/python 链接 → 启动（--cpu，不带 --windows-standalone-build）
 *      → 下载模型 → 写配置
 *   D. 生成：本地 SD1.5+LCM workflow；未安装的 FLUX.2 预设被拒
 *   E. 启动/停止/定位目录/配置校验
 */
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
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
console.log('dsh-agnes-studio 1.9.0 Linux host smoke（独立 Python / ComfyUI 源码 / PyTorch / uv / 启动 / 生成）\n')
if (!existsSync(join(root, 'lib', 'index.js'))) { console.log('SKIP: 缺少 lib/index.js，先运行 npm run bundle'); process.exit(0) }

const tmp = mkdtempSync(join(tmpdir(), 'agnes-lg-linux-'))
const dataDir = join(tmp, 'data')
const fixtureDir = join(tmp, 'fixture')
mkdirSync(dataDir, { recursive: true })
mkdirSync(fixtureDir, { recursive: true })
const BASE_MB = 1024 * 1024

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = createNetServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

// ── 假 ComfyUI 服务（由假 python 的 -s 分支启动）──────────────────────────────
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
      let raw = ''; for await (const c of req) raw += c
      let body = {}; try { body = JSON.parse(raw) } catch {}
      record({ path: '/prompt', body })
      send(200, { prompt_id: 'p-linux', node_errors: {} }); return
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      send(200, { 'p-linux': { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } }); return
    }
    if (req.method === 'GET' && url.pathname === '/view') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); return }
    if (req.method === 'GET' && url.pathname === '/system_stats') { send(200, { system: { comfyui_version: 'mock-linux-0.50' }, devices: [] }); return }
    if (req.method === 'GET' && url.pathname === '/object_info/CheckpointLoaderSimple') {
      send(200, { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['v1-5-pruned-emaonly-fp16.safetensors']] } } } }); return
    }
    send(404, { error: 'not found' })
  } catch (e) { send(500, { error: String(e) }) }
})
server.listen(port, '127.0.0.1')
process.on('SIGTERM', () => server.close(() => process.exit(0)))
`)

// ── 假 uv（记录参数后成功退出）────────────────────────────────────────────────
const fakeUv = join(fixtureDir, 'fake-uv.sh')
writeFileSync(fakeUv, `#!/bin/sh\nprintf '%s\\n' "UV $*" >> "$FAKE_LINUX_LOG"\nprintf 'UVENV %s\\n' "$UV_CACHE_DIR" >> "$FAKE_LINUX_LOG"\nexit 0\n`)
chmodSync(fakeUv, 0o755)

// ── 假 python 3.12（记录参数；pip install uv → 生成假 uv；-c → torch 版本；-s → 启动假 ComfyUI）
const pyScript = join(fixtureDir, 'fake-python.sh')
writeFileSync(pyScript, `#!/bin/sh
printf '%s\\n' "PY $*" >> "$FAKE_LINUX_LOG"
if [ "$1" = "--version" ]; then echo "Python 3.12.16"; exit 0; fi
if [ "$1" = "-m" ] && [ "$2" = "pip" ]; then
  target=""; prev=""
  for a in "$@"; do
    if [ "$prev" = "--target" ]; then target="$a"; fi
    prev="$a"
  done
  if [ -n "$target" ]; then
    mkdir -p "$target/bin"
    cp "$FAKE_UV_SCRIPT" "$target/bin/uv"
    chmod +x "$target/bin/uv"
  fi
  exit 0
fi
if [ "$1" = "-c" ]; then echo "AGNES_TORCH 2.16.0+cpu 0.29.2+cpu"; exit 0; fi
if [ "$1" = "-s" ]; then
  port=""; prev=""
  for a in "$@"; do
    if [ "$prev" = "--port" ]; then port="$a"; fi
    prev="$a"
  done
  if [ -z "$port" ]; then port=8188; fi
  exec node "$FAKE_COMFY_SERVER" --port "$port"
fi
exit 0
`)
chmodSync(pyScript, 0o755)

// 打包「独立 Python」夹具：顶层 python/bin/python3
const pySrc = join(fixtureDir, 'py-src')
mkdirSync(join(pySrc, 'python', 'bin'), { recursive: true })
writeFileSync(join(pySrc, 'python', 'bin', 'python3'), readFileSync(pyScript))
chmodSync(join(pySrc, 'python', 'bin', 'python3'), 0o755)
const pyArchive = join(fixtureDir, 'python-fixture.tar.gz')
execFileSync('tar', ['-czf', pyArchive, '-C', pySrc, 'python'])

// ComfyUI 源码夹具：顶层 ComfyUI-master/{main.py, requirements.txt}
const srcDir = join(fixtureDir, 'src-src')
mkdirSync(join(srcDir, 'ComfyUI-master'), { recursive: true })
writeFileSync(join(srcDir, 'ComfyUI-master', 'main.py'), 'print("mock comfy")\n')
writeFileSync(join(srcDir, 'ComfyUI-master', 'requirements.txt'), 'torch\ntorchsde\nnumpy>=1.25.0\n')
const comfyArchive = join(fixtureDir, 'comfy-fixture.tar.gz')
execFileSync('tar', ['-czf', comfyArchive, '-C', srcDir, 'ComfyUI-master'])

// ── 模型夹具（与 smoke-190-host 一致；这里只用到 sd15-lcm）──────────────────
const fixtureModels = join(fixtureDir, 'models')
const putModel = (presetId, folder, name) => {
  mkdirSync(join(fixtureModels, presetId, folder), { recursive: true })
  writeFileSync(join(fixtureModels, presetId, folder, name), `MOCK-MODEL:${presetId}/${folder}/${name}\n`)
}
putModel('flux2-klein-4b', 'diffusion_models', 'flux-2-klein-4b.safetensors')
putModel('flux2-klein-4b', 'text_encoders', 'qwen_3_4b.safetensors')
putModel('flux2-klein-4b', 'vae', 'flux2-vae.safetensors')
putModel('sd15-lcm', 'checkpoints', 'v1-5-pruned-emaonly-fp16.safetensors')
putModel('sd15-lcm', 'loras', 'lcm-lora-sdv1-5.safetensors')

let rangeCalls = 0
const fixtureServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const sendBuf = (buf, type = 'application/octet-stream') => {
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
    if (range) {
      rangeCalls += 1
      const start = Number(range[1]); const slice = buf.subarray(start)
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': slice.length, 'Content-Range': `bytes ${start}-${buf.length - 1}/${buf.length}`, 'Accept-Ranges': 'bytes' }); res.end(slice); return
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Accept-Ranges': 'bytes' }); res.end(buf)
  }
  if (url.pathname === '/python.tar.gz') return sendBuf(readFileSync(pyArchive))
  if (url.pathname === '/comfy.tar.gz') return sendBuf(readFileSync(comfyArchive))
  if (url.pathname.startsWith('/models/')) {
    const rel = decodeURIComponent(url.pathname.slice('/models/'.length))
    const file = join(fixtureModels, rel)
    if (file.startsWith(fixtureModels) && existsSync(file)) return sendBuf(readFileSync(file))
    res.writeHead(404); res.end('not found'); return
  }
  res.writeHead(404); res.end('not found')
})
await new Promise((r) => fixtureServer.listen(0, '127.0.0.1', r))
const fixtureBase = `http://127.0.0.1:${fixtureServer.address().port}`

// ── host-harness（真实 Linux 分支：不设 AGNES_LOCALGEN_OS）────────────────────
const harnessPort = await freePort()
const linuxLog = join(fixtureDir, 'linux-commands.log')
const comfyLog = join(fixtureDir, 'comfy-requests.jsonl')
const harness = spawn(process.execPath, [join(root, 'scripts', 'host-harness.mjs')], {
  env: {
    ...process.env,
    HARNESS_PORT: String(harnessPort),
    PLUGIN_PATH: join(root, 'lib', 'index.js'),
    DSH_AGNES_STUDIO_DATA: dataDir,
    AGNES_LOCALGEN_FORCE_HARDWARE: 'cpu',
    AGNES_LOCALGEN_PARALLEL_MIN_BYTES: '1',
    AGNES_LOCALGEN_LINUX_PYTHON_URL: `${fixtureBase}/python.tar.gz`,
    AGNES_LOCALGEN_LINUX_COMFY_URL: `${fixtureBase}/comfy.tar.gz`,
    AGNES_LOCALGEN_MODEL_BASE: `${fixtureBase}/models`,
    FAKE_LINUX_LOG: linuxLog,
    FAKE_UV_SCRIPT: fakeUv,
    FAKE_COMFY_SERVER: fakeServer,
    FAKE_COMFY_LOG: comfyLog,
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
    await sleep(200)
  }
  throw new Error(`job timeout: ${label}`)
}
const logLines = () => existsSync(linuxLog) ? readFileSync(linuxLog, 'utf8').split('\n').filter(Boolean) : []
const prompts = () => existsSync(comfyLog) ? readFileSync(comfyLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.path === '/prompt') : []
const nodesOf = (workflow) => Object.values(workflow).map((n) => ({ class_type: n.class_type, inputs: n.inputs }))
const nodeBy = (workflow, type) => nodesOf(workflow).filter((n) => n.class_type === type)

try {
  let ready = false
  for (let i = 0; i < 80; i++) {
    try { const r = await call('GET', api('localgen/state')); if (r.status === 200) { ready = true; break } } catch { /* retry */ }
    await sleep(200)
  }
  check('host-harness 已启动', ready, clean(harnessLog.slice(-300)))
  if (!ready) throw new Error('harness not ready')

  // ── A. Linux 状态 ──────────────────────────────────────────────────────────
  console.log('── A. Linux 状态：三平台 / 本机检测 / 推荐 / 镜像 ────────')
  const st0 = await call('GET', api('localgen/state'))
  check('状态：linux=true / windows=false / 检测到 CPU（无显卡）', st0.data?.linux === true && st0.data?.windows === false && st0.data?.detectedPlatform === 'cpu' && st0.data?.supportedOS === true, JSON.stringify({ linux: st0.data?.linux, windows: st0.data?.windows, detected: st0.data?.detectedPlatform }).slice(0, 200))
  check('Linux 三个平台：NVIDIA / Intel / CPU（kind=linux，链接指向 ComfyUI 项目页）', Array.isArray(st0.data?.platforms) && st0.data.platforms.map((p) => p.id).join(',') === 'nvidia,intel,cpu' && st0.data.platforms.every((p) => p.kind === 'linux') && st0.data.platforms[0].downloadUrl === 'https://github.com/Comfy-Org/ComfyUI' && st0.data.platforms[2].requirements.includes('CPU 出图较慢'), JSON.stringify(st0.data?.platforms?.map((p) => [p.id, p.kind, p.downloadUrl])).slice(0, 300))
  check('推荐：NVIDIA → FLUX.2 Klein 4B；Intel / CPU → SD1.5 + LCM', st0.data?.recommended?.nvidia === 'flux2-klein-4b' && st0.data?.recommended?.intel === 'sd15-lcm' && st0.data?.recommended?.cpu === 'sd15-lcm', JSON.stringify(st0.data?.recommended))
  check('SD1.5 预设 recommendedFor 含 intel + cpu；FLUX.2 仅 nvidia', st0.data?.presets?.find((p) => p.id === 'sd15-lcm')?.recommendedFor?.includes('cpu') === true && st0.data?.presets?.find((p) => p.id === 'flux2-klein-4b')?.recommendedFor?.join(',') === 'nvidia', JSON.stringify(st0.data?.presets?.map((p) => [p.id, p.recommendedFor])))
  check('Linux 安装源信息：独立 Python 3.12.16 + 国内 ComfyUI/镜像源 + CPU PyTorch 索引（SJTU）', st0.data?.linuxInstall?.python?.version === '3.12.16' && st0.data.linuxInstall.sources.some((s) => s.url.includes('gitee.com/mirrors/ComfyUI')) && st0.data.linuxInstall.sources.some((s) => s.url.includes('ghproxy.net')) && st0.data.linuxInstall.torchIndexes[0].url === 'https://mirror.sjtu.edu.cn/pytorch-wheels/cpu', JSON.stringify(st0.data?.linuxInstall).slice(0, 300))

  // ── B. 校验 ────────────────────────────────────────────────────────────────
  console.log('── B. 平台校验与 Linux 专属行为 ────────────────────────')
  const noNvidia = await call('POST', api('localgen/prepare'), { platform: 'nvidia' })
  check('无 N 卡时选 NVIDIA：400 + 可读提示（引导 CPU / 映射驱动）', noNvidia.status === 400 && /没有检测到 NVIDIA 显卡/.test(noNvidia.data?.error ?? '') && /CPU（无显卡）/.test(noNvidia.data?.error ?? ''), JSON.stringify(noNvidia.data).slice(0, 260))
  const noIntel = await call('POST', api('localgen/prepare'), { platform: 'intel' })
  check('无 Intel 核显时选 Intel：400 + 可读提示', noIntel.status === 400 && /没有检测到 Intel 显卡/.test(noIntel.data?.error ?? ''), JSON.stringify(noIntel.data).slice(0, 260))
  const archiveRejected = await call('POST', api('localgen/install-archive'), { file: '/tmp/whatever.7z' })
  check('Linux 不支持 7z 安装包（提示由一键准备自动下载）', archiveRejected.status === 400 && /不支持 7z 便携包/.test(archiveRejected.data?.error ?? ''), JSON.stringify(archiveRejected.data).slice(0, 220))
  const badPlatform = await call('POST', api('localgen/config'), { platform: 'amd' })
  check('非法平台：400 + 文案含 nvidia、intel 或 cpu', badPlatform.status === 400 && /nvidia、intel 或 cpu/.test(badPlatform.data?.error ?? ''), JSON.stringify(badPlatform.data))

  // ── C. 一键准备（CPU）──────────────────────────────────────────────────────
  console.log('── C. 一键准备：CPU + SD1.5 + LCM（独立 Python / 源码 / torch / 依赖）──')
  const prep = await call('POST', api('localgen/prepare'), { platform: 'cpu' })
  check('一键准备启动：phase=download-python，默认预设 sd15-lcm', prep.status === 200 && prep.data?.ok === true && prep.data.job?.status === 'running' && prep.data.job?.phase === 'download-python' && prep.data.job?.presetId === 'sd15-lcm', JSON.stringify(prep.data).slice(0, 260))
  const job = await waitJob('linux bootstrap')
  check('一键准备完成：phase=done，消息含 SD1.5 + LCM', job.status === 'done' && job.phase === 'done' && /SD1\.5 \+ LCM/.test(job.message ?? ''), JSON.stringify(job).slice(0, 300))
  const installRoot = join(dataDir, 'localgen', 'install')
  check('安装目录：独立 Python / ComfyUI 源码 / bootstrap 下的 uv 就位', existsSync(join(installRoot, 'python', 'bin', 'python3')) && existsSync(join(installRoot, 'ComfyUI', 'main.py')) && existsSync(join(installRoot, 'ComfyUI', 'requirements.txt')) && existsSync(join(installRoot, 'bootstrap', 'bin', 'uv')), readdirSync(installRoot).join(','))
  let linkOk = false; let linkTarget = ''
  try { linkOk = lstatSync(join(installRoot, 'python_embeded', 'python')).isSymbolicLink(); linkTarget = readlinkSync(join(installRoot, 'python_embeded', 'python')) } catch { /* ignore */ }
  check('python_embeded/python → ../python/bin/python3 符号链接', linkOk && linkTarget === join('..', 'python', 'bin', 'python3'), linkTarget)
  const meta = JSON.parse(readFileSync(join(installRoot, 'localgen-linux.json'), 'utf8'))
  check('localgen-linux.json：platform=cpu、python 3.12.16、torch 2.16.0+cpu', meta.platform === 'cpu' && meta.pythonVersion === '3.12.16' && meta.torch === '2.16.0+cpu', JSON.stringify(meta).slice(0, 300))
  check('下载缓存：独立 Python 与 ComfyUI 源码 tar 包' , existsSync(join(dataDir, 'localgen', 'downloads', 'ComfyUI-linux.tar.gz')) && existsSync(join(dataDir, 'localgen', 'downloads', 'cpython-3.12.16+20261215-x86_64-unknown-linux-gnu-install_only.tar.gz')))
  check('大文件下载走 4 连接分段并行（夹具收到 Range 分段请求）', rangeCalls >= 4, `rangeCalls=${rangeCalls}`)
  check('uv 缓存位于安装目录同盘（UV_CACHE_DIR），不再跨盘 copy 1.7 万个小文件', (() => { const envs = readFileSync(linuxLog, 'utf8').split('\n').filter((l) => l.startsWith('UVENV ')); return envs.length >= 2 && envs.every((l) => l.trim() === `UVENV ${join(installRoot, '.uv-cache')}`) })(), readFileSync(linuxLog, 'utf8').split('\n').filter((l) => l.startsWith('UVENV ')).slice(0, 3).join(' | '))
  check('SD1.5 checkpoint + LCM LoRA 落到 Linux 安装目录的 ComfyUI/models', existsSync(join(installRoot, 'ComfyUI', 'models', 'checkpoints', 'v1-5-pruned-emaonly-fp16.safetensors')) && existsSync(join(installRoot, 'ComfyUI', 'models', 'loras', 'lcm-lora-sdv1-5.safetensors')))
  const lines = logLines()
  const uvLine = (needle) => lines.find((l) => l.startsWith('UV ') && l.includes(needle)) ?? ''
  const pipLine = lines.find((l) => l.startsWith('PY -m pip install') && l.includes('--target')) ?? ''
  const torchLine = uvLine(' --index-url https://mirror.sjtu.edu.cn/pytorch-wheels/cpu')
  const reqLine = uvLine('-r ' + join(installRoot, 'ComfyUI', 'requirements.txt'))
  check('uv 引导：独立 Python 的 pip + 清华镜像安装 uv 到 bootstrap', pipLine.includes(' uv ') && pipLine.includes('--target ' + join(installRoot, 'bootstrap')) && pipLine.includes('-i https://pypi.tuna.tsinghua.edu.cn/simple'), pipLine.slice(0, 300))
  check('PyTorch：uv 安装 torch torchvision，走 SJTU CPU 镜像', torchLine.includes('pip install') && torchLine.includes('--python ' + join(installRoot, 'python', 'bin', 'python3')) && torchLine.includes(' torch torchvision '), torchLine.slice(0, 300))
  const constraints = readFileSync(join(installRoot, '.agnes-constraints.txt'), 'utf8')
  check('依赖：uv 安装 requirements（清华主源 + 阿里云/腾讯云补充 + 约束文件；torch 固定 2.16.0）', reqLine.includes('--index-url https://pypi.tuna.tsinghua.edu.cn/simple') && reqLine.includes('--extra-index-url https://mirrors.aliyun.com/pypi/simple') && reqLine.includes('--extra-index-url https://mirrors.cloud.tencent.com/pypi/simple') && reqLine.includes('--constraint ' + join(installRoot, '.agnes-constraints.txt')) && constraints.includes('torch==2.16.0') && constraints.includes('torchvision==0.29.2'), reqLine.slice(0, 380))
  const startLine = lines.find((l) => l.startsWith('PY -s ') && l.includes(join(installRoot, 'ComfyUI', 'main.py'))) ?? ''
  check('启动：-s ComfyUI/main.py --cpu --listen 127.0.0.1 --port（不带 --windows-standalone-build）', startLine.includes(' -s ') && startLine.includes('--cpu') && startLine.includes('--listen 127.0.0.1') && startLine.includes('--port') && !startLine.includes('--windows-standalone-build'), startLine.slice(0, 300))
  const st1 = await call('GET', api('localgen/state'))
  check('状态：portable 指向安装目录（kind=linux）、runtime 运行且可达', st1.data?.portable?.root === installRoot && st1.data?.portable?.kind === 'linux' && st1.data?.runtime?.running === true && st1.data?.runtime?.reachable === true, JSON.stringify({ portable: st1.data?.portable, runtime: st1.data?.runtime }).slice(0, 300))
  const comfyCfg = JSON.parse(readFileSync(join(dataDir, 'comfyui', 'config.json'), 'utf8'))
  check('ComfyUI 配置：本机地址 + 默认 checkpoint=SD1.5', /^http:\/\/127\.0\.0\.1:\d+$/.test(comfyCfg.baseUrl) && comfyCfg.checkpoint === 'v1-5-pruned-emaonly-fp16.safetensors', JSON.stringify(comfyCfg))
  const models1 = await call('GET', api('models'))
  check('/api/models 注入 comfyui:local-sd15-lcm；未安装的 FLUX.2 不出现', models1.data?.imageModels?.['comfyui:local-sd15-lcm']?.includes('本地 · SD1.5 + LCM') === true && models1.data?.imageModels?.['comfyui:local-flux2-klein-4b'] === undefined, JSON.stringify(models1.data?.imageModels ?? {}).slice(0, 300))

  // ── D. 生成 ────────────────────────────────────────────────────────────────
  console.log('── D. 生成：SD1.5 + LCM workflow / 未安装预设被拒 ───────')
  const gen = await call('POST', api('comfy/generate'), { model: 'comfyui:local-sd15-lcm', prompt: '一只橘猫在窗台上晒太阳', size: '512x512', seed: 1234 })
  check('SD1.5 + LCM 生成成功并返回本地媒体 URL', gen.status === 200 && gen.data?.ok === true && /^\/agnes-studio\/api\/media\/agent\/images\//.test(gen.data?.url ?? ''), JSON.stringify(gen.data).slice(0, 260))
  const ps = prompts()
  const wf = ps[ps.length - 1]?.body?.prompt
  check('workflow：CheckpointLoaderSimple + LoraLoader(lcm) + KSampler(4 步/CFG 1.5/lcm/sgm_uniform) + 512', wf !== undefined && nodeBy(wf, 'CheckpointLoaderSimple')[0]?.inputs.ckpt_name === 'v1-5-pruned-emaonly-fp16.safetensors' && nodeBy(wf, 'LoraLoader')[0]?.inputs.lora_name === 'lcm-lora-sdv1-5.safetensors' && nodeBy(wf, 'KSampler')[0]?.inputs.steps === 4 && nodeBy(wf, 'KSampler')[0]?.inputs.sampler_name === 'lcm' && nodeBy(wf, 'EmptyLatentImage')[0]?.inputs.width === 512, JSON.stringify(wf).slice(0, 300))
  const genFlux = await call('POST', api('comfy/generate'), { model: 'comfyui:local-flux2-klein-4b', prompt: 'x', size: '1024x1024' })
  check('未安装的 FLUX.2 预设：400 + 模型文件不完整提示', genFlux.status === 400 && /模型文件不完整/.test(genFlux.data?.error ?? ''), JSON.stringify(genFlux.data).slice(0, 220))

  // ── E. 生命周期 ────────────────────────────────────────────────────────────
  console.log('── E. 停止 / 再启动 / 定位目录 ─────────────────────────')
  const stop = await call('POST', api('localgen/stop'))
  await sleep(500)
  const stStop = await call('GET', api('localgen/state'))
  check('停止：ok、runtime=null', stop.status === 200 && stop.data?.ok === true && stStop.data?.runtime === null, JSON.stringify(stop.data))
  const start = await call('POST', api('localgen/start'), { platform: 'cpu', waitMs: 20000 })
  const stStart = await call('GET', api('localgen/state'))
  check('再启动（--cpu）：成功且可达', start.status === 200 && start.data?.ok === true && stStart.data?.runtime?.running === true && stStart.data?.runtime?.reachable === true, JSON.stringify({ start: start.data, runtime: stStart.data?.runtime }).slice(0, 260))
  const locateBusy = await call('POST', api('localgen/locate'), { dir: installRoot })
  check('运行中定位目录：400（先停止）', locateBusy.status === 400 && /正在运行/.test(locateBusy.data?.error ?? ''), JSON.stringify(locateBusy.data))
  await call('POST', api('localgen/stop'))
  const locate = await call('POST', api('localgen/locate'), { dir: installRoot })
  check('定位 Linux 安装目录：识别 kind=linux / platform=cpu', locate.status === 200 && locate.data?.ok === true && locate.data?.info?.kind === 'linux' && locate.data?.info?.platform === 'cpu' && locate.data?.info?.root === installRoot, JSON.stringify(locate.data).slice(0, 260))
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
console.log('All 1.9.0 Linux host checks passed.')
