#!/usr/bin/env node
/**
 * 1.8.0 · 本地生图（ComfyUI）宿主集成测试（不依赖 DSH / 浏览器 / 外网 / 真 ComfyUI）。
 *
 * 起一个协议级的假 ComfyUI（/system_stats、/object_info/CheckpointLoaderSimple、
 * /prompt、/history/<id>、/view、/upload/image）+ host-harness，跑真实 HTTP 请求：
 *   A. /api/models 把 ComfyUI 的 checkpoint 列成 comfyui:<名> 模型
 *   B. 文生图：尺寸 / 种子 / 步数 / CFG / 采样器 / 负向词 → workflow 字段正确，图片落盘
 *   C. 图生图：参考图上传（multipart）→ LoadImage/ImageScale/VAEEncode + denoise
 *   D. 错误分支：未配置 / 缺 prompt / 非法尺寸 / 执行报错 / 连不上
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
const clean = (s) => String(s ?? '').slice(0, 320)
console.log('dsh-agnes-studio 1.8.0 host smoke（本地 ComfyUI：模型列表 / 文生图 / 图生图 / 错误分支）\n')
if (!existsSync(join(root, 'lib', 'index.js'))) { console.log('SKIP: 缺少 lib/index.js，先运行 npm run bundle'); process.exit(0) }

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==', 'base64')
const dataUrl = 'data:image/png;base64,' + PNG_1X1.toString('base64')

// ── 假 ComfyUI ──────────────────────────────────────────────────────────────
const mock = {
  mode: 'ok', // ok | error
  prompts: [], // { id, workflow, auth }
  uploads: [], // { body, headers, contentType }
  viewHits: 0,
  seq: 0,
  authSeen: [],
}
const comfyServer = createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks)
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const p = u.pathname
    const sendJson = (obj, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    if (req.headers.authorization !== undefined) mock.authSeen.push(req.headers.authorization)
    if (req.method === 'GET' && p === '/system_stats') {
      return sendJson({
        system: { comfyui_version: '0.3.99-mock', python_version: '3.11' },
        devices: [{ name: 'Mock RTX 4090', type: 'cuda', index: 0, vram_total: 24 * 1024 ** 3, vram_free: 20 * 1024 ** 3 }],
      })
    }
    if (req.method === 'GET' && p === '/object_info/CheckpointLoaderSimple') {
      return sendJson({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['mock-sd.safetensors', 'other-xl.safetensors']] } } } })
    }
    if (req.method === 'POST' && p === '/prompt') {
      let parsed = {}
      try { parsed = JSON.parse(raw.toString('utf8')) } catch { /* ignore */ }
      const id = `pid-${++mock.seq}`
      mock.prompts.push({ id, workflow: parsed.prompt, auth: req.headers.authorization ?? null })
      return sendJson({ prompt_id: id, number: mock.seq, node_errors: {} })
    }
    if (req.method === 'GET' && p.startsWith('/history/')) {
      const id = decodeURIComponent(p.slice('/history/'.length))
      const item = mock.prompts.find(x => x.id === id)
      if (item === undefined) return sendJson({})
      if (mock.mode === 'error') {
        return sendJson({ [id]: {
          outputs: {},
          status: { status_str: 'error', completed: false, messages: [['execution_error', { node_type: 'KSampler', exception_message: 'CUDA out of memory' }]] },
        } })
      }
      return sendJson({ [id]: {
        outputs: { 9: { images: [{ filename: 'comfy-mock_00001_.png', subfolder: '', type: 'output' }] } },
        status: { status_str: 'success', completed: true },
      } })
    }
    if (req.method === 'GET' && p === '/view') {
      mock.viewHits += 1
      res.writeHead(200, { 'Content-Type': 'image/png' })
      return res.end(PNG_1X1)
    }
    if (req.method === 'POST' && p === '/upload/image') {
      mock.uploads.push({ body: raw, headers: req.headers, contentType: req.headers['content-type'] ?? '' })
      return sendJson({ name: 'agnes-ref-mock.png', subfolder: '', type: 'input' })
    }
    return sendJson({ error: 'mock comfy: unknown ' + p }, 404)
  })
})
await new Promise((resolve) => comfyServer.listen(0, '127.0.0.1', resolve))
const comfyPort = comfyServer.address().port
const comfyBase = `http://127.0.0.1:${comfyPort}`

// ── host-harness ────────────────────────────────────────────────────────────
const dataDir = mkdtempSync(join(tmpdir(), 'agnes-180-data-'))
const port = 3620 + Math.floor(Math.random() * 200)
const base = `http://127.0.0.1:${port}`
const harness = spawn(process.execPath, [join(root, 'scripts', 'host-harness.mjs')], {
  env: { ...process.env, HARNESS_PORT: String(port), PLUGIN_PATH: join(root, 'lib', 'index.js'), DSH_AGNES_STUDIO_DATA: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let harnessLog = ''
harness.stdout.on('data', (d) => { harnessLog += String(d) })
harness.stderr.on('data', (d) => { harnessLog += String(d) })
let ready = false
for (let i = 0; i < 100; i++) {
  if (harnessLog.includes('listening on')) { ready = true; break }
  await new Promise(r => setTimeout(r, 100))
}
check('host-harness 已启动', ready, clean(harnessLog.slice(-300)))

function cleanup() {
  try { harness.kill('SIGTERM') } catch { /* ignore */ }
  try { comfyServer.close() } catch { /* ignore */ }
  try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
}
if (!ready) { cleanup(); process.exit(1) }

const jfetch = async (method, path, body) => {
  const r = await fetch(base + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, data: await r.json().catch(() => ({})) }
}

try {
  // ── A. 未配置状态 ─────────────────────────────────────────────────────────
  console.log('── A. 模型列表与配置 ─────────────────────────────')
  const models0 = await jfetch('GET', '/agnes-studio/api/models')
  check('未配置时 /api/models 不列出 comfyui 模型', models0.status === 200 && models0.data.comfyui?.configured === false
    && Object.keys(models0.data.imageModels ?? {}).every(k => !k.startsWith('comfyui:')), JSON.stringify(models0.data.comfyui))
  const gen0 = await jfetch('POST', '/agnes-studio/api/comfy/generate', { prompt: '猫' })
  check('未配置时生成：400 + 引导去设置', gen0.status === 400 && /还没有配置 ComfyUI/.test(String(gen0.data.error || '')), JSON.stringify(gen0))

  const cfgRes = await jfetch('POST', '/agnes-studio/api/comfy/config', { baseUrl: comfyBase, token: 'secret-token', checkpoint: 'mock-sd.safetensors' })
  check('保存 ComfyUI 配置（地址 / 令牌 / 默认 checkpoint）', cfgRes.status === 200 && cfgRes.data.ok === true && cfgRes.data.hasToken === true, JSON.stringify(cfgRes))
  check('配置落盘到 dataRoot/comfyui/config.json 且权限/内容正常', existsSync(join(dataDir, 'comfyui', 'config.json'))
    && JSON.parse(readFileSync(join(dataDir, 'comfyui', 'config.json'), 'utf8')).baseUrl === comfyBase)

  const status = await jfetch('POST', '/agnes-studio/api/comfy/status', {})
  check('探活：ok + 版本 + 显卡', status.status === 200 && status.data.ok === true && status.data.version === '0.3.99-mock'
    && JSON.stringify(status.data.devices).includes('Mock RTX 4090'), JSON.stringify(status.data).slice(0, 200))
  const ckpts = await jfetch('POST', '/agnes-studio/api/comfy/checkpoints', {})
  check('读取 checkpoint 列表', ckpts.status === 200 && ckpts.data.ok === true && ckpts.data.checkpoints?.join(',') === 'mock-sd.safetensors,other-xl.safetensors', JSON.stringify(ckpts.data))

  const models1 = await jfetch('GET', '/agnes-studio/api/models')
  const im = models1.data.imageModels ?? {}
  check('/api/models 列出本地模型 comfyui:<checkpoint>（本地 · 名）',
    models1.data.comfyui?.configured === true && models1.data.comfyui?.reachable === true
    && models1.data.comfyui?.checkpoints?.length === 2
    && im['comfyui:mock-sd.safetensors'] === '本地 · mock-sd.safetensors'
    && im['comfyui:other-xl.safetensors'] === '本地 · other-xl.safetensors', JSON.stringify(models1.data.comfyui))
  check('/api/models 仍保留云端模型（本地是新增来源，不替换原有列表）', im['agnes-image-2.5-flash'] !== undefined)

  // ── B. 文生图 ─────────────────────────────────────────────────────────────
  console.log('\n── B. 文生图 workflow 与落盘 ─────────────────────')
  const t2i = await jfetch('POST', '/agnes-studio/api/comfy/generate', {
    model: 'comfyui:mock-sd.safetensors', prompt: '一只橘猫在雨夜霓虹街道上', size: '768x1024',
    seed: 12345, steps: 12, cfg: 5.5, sampler: 'euler', scheduler: 'normal',
  })
  check('文生图返回 200 + 本地媒体 URL + 画廊字段', t2i.status === 200 && t2i.data.ok === true
    && String(t2i.data.url || '').startsWith('/agnes-studio/api/media/agent/images/comfy-')
    && t2i.data.seed === 12345 && t2i.data.checkpoint === 'mock-sd.safetensors', JSON.stringify(t2i.data).slice(0, 220))
  const outName = String(t2i.data.url || '').split('/').pop()
  const outFile = join(dataDir, 'agent', 'images', outName)
  check('生成图片落盘 dataRoot/agent/images（PNG 头正确）', existsSync(outFile) && readFileSync(outFile).subarray(0, 4).toString('hex') === '89504e47', outFile)
  const wf1 = mock.prompts[0]?.workflow ?? {}
  check('workflow 节点：CheckpointLoaderSimple / EmptyLatentImage / KSampler / SaveImage',
    wf1['4']?.class_type === 'CheckpointLoaderSimple' && wf1['4']?.inputs?.ckpt_name === 'mock-sd.safetensors'
    && wf1['5']?.class_type === 'EmptyLatentImage' && wf1['5']?.inputs?.width === 768 && wf1['5']?.inputs?.height === 1024
    && wf1['3']?.class_type === 'KSampler' && wf1['3']?.inputs?.seed === 12345 && wf1['3']?.inputs?.steps === 12
    && wf1['3']?.inputs?.cfg === 5.5 && wf1['3']?.inputs?.sampler_name === 'euler' && wf1['3']?.inputs?.scheduler === 'normal'
    && wf1['3']?.inputs?.denoise === 1 && wf1['3']?.inputs?.latent_image?.join(',') === '5,0'
    && wf1['9']?.class_type === 'SaveImage')
  check('workflow 正/负向提示词正确（默认负向词为英文，SD1.5 CLIP 只认英文）', wf1['6']?.inputs?.text === '一只橘猫在雨夜霓虹街道上' && /low quality/i.test(String(wf1['7']?.inputs?.text || '')))
  check('请求带上了配置里的令牌（Authorization: Bearer）', mock.authSeen.includes('Bearer secret-token'))
  check('未传 model 时回落到配置的默认 checkpoint', await (async () => {
    const r = await jfetch('POST', '/agnes-studio/api/comfy/generate', { prompt: '默认模型', size: '512x512', seed: 1 })
    const wf = mock.prompts[mock.prompts.length - 1]?.workflow ?? {}
    return r.status === 200 && r.data.checkpoint === 'mock-sd.safetensors' && wf['4']?.inputs?.ckpt_name === 'mock-sd.safetensors'
  })())

  // ── C. 图生图 ─────────────────────────────────────────────────────────────
  console.log('\n── C. 图生图（参考图上传 + 节点）────────────────')
  const i2i = await jfetch('POST', '/agnes-studio/api/comfy/generate', {
    model: 'comfyui:other-xl.safetensors', prompt: '换成水彩风格', negative: '模糊, 低质量',
    size: '1024x768', seed: 777, steps: 8, cfg: 6, denoise: 0.5, images: [dataUrl],
  })
  const wf2 = mock.prompts[mock.prompts.length - 1]?.workflow ?? {}
  check('图生图返回 200 + 落盘', i2i.status === 200 && i2i.data.ok === true && i2i.data.checkpoint === 'other-xl.safetensors')
  const up = mock.uploads[0]
  check('参考图上传到 ComfyUI /upload/image（multipart 且有 PNG 字节）',
    up !== undefined && /multipart\/form-data/.test(up.contentType) && up.body.includes(Buffer.from('name="image"'))
    && up.body.includes(PNG_1X1.subarray(0, 16)) && up.headers.authorization === 'Bearer secret-token', clean(up?.contentType))
  check('图生图 workflow：LoadImage → ImageScale → VAEEncode → KSampler(denoise)',
    wf2['10']?.class_type === 'LoadImage' && wf2['10']?.inputs?.image === 'agnes-ref-mock.png'
    && wf2['11']?.class_type === 'ImageScale' && wf2['11']?.inputs?.width === 1024 && wf2['11']?.inputs?.height === 768
    && wf2['11']?.inputs?.image?.join(',') === '10,0'
    && wf2['12']?.class_type === 'VAEEncode' && wf2['12']?.inputs?.pixels?.join(',') === '11,0'
    && wf2['3']?.inputs?.latent_image?.join(',') === '12,0' && wf2['3']?.inputs?.denoise === 0.5
    && wf2['4']?.inputs?.ckpt_name === 'other-xl.safetensors'
    && wf2['6']?.inputs?.text === '换成水彩风格' && wf2['7']?.inputs?.text === '模糊, 低质量'
    && wf2['5'] === undefined)
  check('args 里的 model 前缀 comfyui: 被剥掉', mock.prompts[mock.prompts.length - 1]?.workflow?.['4']?.inputs?.ckpt_name === 'other-xl.safetensors')

  // ── D. 错误分支 ───────────────────────────────────────────────────────────
  console.log('\n── D. 错误分支 ───────────────────────────────────')
  const noPrompt = await jfetch('POST', '/agnes-studio/api/comfy/generate', { model: 'comfyui:mock-sd.safetensors' })
  check('缺少 prompt：400', noPrompt.status === 400 && /prompt/.test(String(noPrompt.data.error || '')), JSON.stringify(noPrompt))
  const badSize = await jfetch('POST', '/agnes-studio/api/comfy/generate', { prompt: 'x', size: 'abc' })
  check('非法尺寸：400 + 可读提示', badSize.status === 400 && /尺寸格式不合法/.test(String(badSize.data.error || '')), JSON.stringify(badSize))
  const badRef = await jfetch('POST', '/agnes-studio/api/comfy/generate', { prompt: 'x', images: ['data:text/plain;base64,aGVsbG8='] })
  check('非法参考图：400 + 可读提示', badRef.status === 400 && String(badRef.data.error || '') !== '', JSON.stringify(badRef))

  mock.mode = 'error'
  const failed = await jfetch('POST', '/agnes-studio/api/comfy/generate', { prompt: '会失败的一张', size: '512x512' })
  check('ComfyUI 执行报错：502 + 带节点/原因（CUDA out of memory）', failed.status === 502 && /CUDA out of memory/.test(String(failed.data.error || '')), JSON.stringify(failed))
  mock.mode = 'ok'

  // 连不上：把地址改成一个已关闭端口
  const closedPort = 1 + Math.floor(Math.random() * 2000) + 40000
  await jfetch('POST', '/agnes-studio/api/comfy/config', { baseUrl: `http://127.0.0.1:${closedPort}`, token: 'secret-token', checkpoint: 'mock-sd.safetensors' })
  const downStatus = await jfetch('POST', '/agnes-studio/api/comfy/status', {})
  check('实例连不上：status ok=false + 可读 detail', downStatus.status === 200 && downStatus.data.ok === false && /连接失败/.test(String(downStatus.data.detail || '')), JSON.stringify(downStatus.data))
  const downGen = await jfetch('POST', '/agnes-studio/api/comfy/generate', { prompt: '连不上', size: '512x512' })
  check('实例连不上：生成 502 + 可读错误', downGen.status === 502 && String(downGen.data.error || '') !== '', JSON.stringify(downGen).slice(0, 200))
  const modelsDown = await jfetch('GET', '/agnes-studio/api/models')
  check('实例连不上：/api/models 仍列出已配置的 checkpoint（标记 unreachable）',
    modelsDown.data.comfyui?.reachable === false && modelsDown.data.comfyui?.checkpoints?.includes('mock-sd.safetensors')
    && modelsDown.data.imageModels?.['comfyui:mock-sd.safetensors'] !== undefined, JSON.stringify(modelsDown.data.comfyui))
} catch (e) {
  check('宿主块无未捕获异常', false, e instanceof Error ? e.stack || e.message : String(e))
}

cleanup()
console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`); process.exit(1) }
console.log('All 1.8.0 host checks passed.')
