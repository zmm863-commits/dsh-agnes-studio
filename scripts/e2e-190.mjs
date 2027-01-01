#!/usr/bin/env node
/**
 * 1.9.0 · 本地生图「一键准备」真实浏览器 E2E（注入本地 lib/client.js，不修改 profile、不重启 DSH）。
 * 覆盖：
 *   A. 设置页：平台切换（NVIDIA / Intel）、官方 GitHub 下载链接、国内源模型链接（可点击）
 *   B. 一键准备 NVIDIA + FLUX.2 Klein 4B：任务进度（阶段/进度条）→ 完成 → 状态显示已安装/已就绪
 *      → 生图页自动选中 comfyui:local-flux2-klein-4b（本地标签、1024×1024）
 *   C. 切到 Intel：推荐变为 SD1.5 + LCM；单独下载模型 → 完成后自动选中 comfyui:local-sd15-lcm、默认 512×512
 *   D. 启动 / 停止 ComfyUI、查看启动日志
 *   E. 失败路径：任务报错显示可读原因；全程无 pageerror
 * 所有宿主接口均 mock，不触网、不产生费用、不需要真 ComfyUI。
 */
import { createHmac, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(root, 'screenshots') + '/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function loadPuppeteer() {
  try { const mod = await import('puppeteer-core'); return mod.default ?? mod } catch { /* fallbacks */ }
  for (const pkg of ['/root/办公/影视工具-测试/package.json', '/root/重要会话区/原始DSH备份/dsh-home/package.json']) {
    try { return createRequire(pkg)('puppeteer-core') } catch { /* next */ }
  }
  return null
}
function findChrome() {
  const fixed = [
    '/root/.cache/puppeteer/chrome-headless-shell/linux-153.0.8010.36/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ]
  for (const p of fixed) if (existsSync(p)) return p
  try {
    const base = '/root/.cache/puppeteer/chrome-headless-shell'
    for (const dir of readdirSync(base)) for (const sub of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome']) {
      const p = join(base, dir, sub)
      if (existsSync(p)) return p
    }
  } catch { /* ignore */ }
  return null
}
function mintCookie(authority, credentialsPath) {
  let cred
  try { cred = readFileSync(credentialsPath, 'utf8') } catch { return null }
  const secretB64 = /secret:\s*([A-Za-z0-9_\-]+)/.exec(cred)?.[1]
  if (!secretB64) return null
  const secret = Buffer.from(secretB64.replaceAll('-', '+').replaceAll('_', '/'), 'base64')
  if (secret.byteLength !== 32) return null
  const b64url = (buf) => Buffer.from(buf).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
  const now = Date.now()
  const payload = { version: 1, authority, issuedAt: now, expiresAt: now + 6 * 3600_000 }
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = b64url(createHmac('sha256', secret).update(body).digest())
  return { name, value: `v1.${body}.${sig}` }
}
function replaceAgnesChunk(combo, localBundle) {
  let start = combo.indexOf('// ── dsh-agnes-studio client half')
  if (start < 0) {
    const match = /window\.__ModuleLoader__\.load\(\{\s*id:\s*[`"']dsh-agnes-studio[`"']/.exec(combo)
    if (match === null) return null
    start = match.index
  }
  const ownLoad = combo.indexOf('window.__ModuleLoader__.load(', start)
  if (ownLoad < 0) return null
  const next = combo.indexOf('window.__ModuleLoader__.load(', ownLoad + 20)
  const end = next < 0 ? combo.length : next
  return combo.slice(0, start) + localBundle.trimEnd() + '\n;\n' + combo.slice(end)
}
const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${ok || !detail ? '' : ' — ' + String(detail).slice(0, 420)}`)
  if (!ok) failures.push(label)
}
const clone = (v) => JSON.parse(JSON.stringify(v))

const puppeteer = await loadPuppeteer()
const chromePath = findChrome()
if (!puppeteer || !chromePath) { console.log('SKIP: 缺少 puppeteer 或 Chromium'); process.exit(0) }
const credentialsPath = process.env.DSH_CREDENTIALS || '/dsh/.credentials.yaml'
const base = process.env.DSH_URL || 'http://192.168.3.6:3080'
const u = new URL(base)
const cookie = mintCookie(u.host, credentialsPath)
if (!cookie) { console.log('SKIP: 无法生成登录 cookie'); process.exit(0) }
const localBundle = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
mkdirSync(OUT, { recursive: true })

// ── mock 状态 ────────────────────────────────────────────────────────────────
const mock = { platform: 'nvidia', portable: null, runtime: null, comfy: { baseUrl: '', checkpoint: '' }, job: null, flux2Installed: false, sd15Installed: false, failNextPrepare: false }
const calls = { prepare: [], model: [], start: 0, stop: 0, config: [], logs: 0, modelList: 0, comfyStatus: 0 }
const MB = 1024 * 1024
function presets() {
  return [
    {
      id: 'flux2-klein-4b', modelId: 'comfyui:local-flux2-klein-4b', title: 'FLUX.2 Klein 4B', modelLabel: 'FLUX.2 Klein 4B（4 步）',
      workflow: 'flux2-klein-4b', recommendedFor: ['nvidia'], steps: 4, cfg: 1, baseSize: '1024x1024',
      vramHint: '约 13GB 显存（官方建议 RTX 3090 / 4070 及以上）；核显不推荐', downloadSizeMB: 15385,
      license: 'Apache-2.0（可商用）', licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
      notes: 'Black Forest Labs 2026-10 发布，官方称是 FLUX 系列最快：4 步、1024×1024、支持文生图与多参考编辑（本插件当前接文生图）。下载约 15.4GB，解压后占磁盘约 16GB；生成时约 13GB 显存。',
      links: [
        { label: 'ModelScope 页面', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B' },
        { label: 'hf-mirror 页面', url: 'https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B' },
        { label: 'ModelScope 直链', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/diffusion_models/flux-2-klein-4b.safetensors' },
      ],
      files: [{ folder: 'diffusion_models', name: 'flux-2-klein-4b.safetensors', sizeMB: 7392 }, { folder: 'text_encoders', name: 'qwen_3_4b.safetensors', sizeMB: 7672.3 }, { folder: 'vae', name: 'flux2-vae.safetensors', sizeMB: 320.6 }],
      installed: mock.flux2Installed,
    },
    {
      id: 'sd15-lcm', modelId: 'comfyui:local-sd15-lcm', title: 'SD1.5 + LCM LoRA', modelLabel: 'SD1.5 + LCM（4 步）',
      workflow: 'sd15-lcm', recommendedFor: ['intel'], steps: 4, cfg: 1.5, baseSize: '512x512',
      vramHint: '约 2.2GB；核显共享内存 / 8GB 内存起即可，速度比新模型慢但稳定能出图', downloadSizeMB: 2163,
      license: 'CreativeML OpenRAIL-M（SD1.5）+ MIT（LCM LoRA）', licenseUrl: 'https://huggingface.co/spaces/CompVis/stable-diffusion-license',
      notes: '核显 / 低显存保底方案：SD1.5 fp16 + LCM LoRA，4 步、512×512；下载约 2.2GB，解压后磁盘约 2.3GB。不是最新模型（2022 基座 + 2023 加速 LoRA），但它是目前核显上最稳、最能出图的组合。',
      links: [
        { label: 'ModelScope 页面', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5' },
        { label: 'hf-mirror 页面', url: 'https://hf-mirror.com/Comfy-Org/stable-diffusion-1.5' },
        { label: 'ModelScope 直链', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5/resolve/master/v1-5-pruned-emaonly-fp16.safetensors' },
      ],
      files: [{ folder: 'checkpoints', name: 'v1-5-pruned-emaonly-fp16.safetensors', sizeMB: 2033.9 }, { folder: 'loras', name: 'lcm-lora-sdv1-5.safetensors', sizeMB: 128.4 }],
      installed: mock.sd15Installed,
    },
  ]
}
function platforms() {
  return [
    { id: 'nvidia', label: 'NVIDIA 显卡', packageLabel: 'NVIDIA 便携版', downloadSizeMB: 1879, downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z', requirements: 'Windows 10/11 x64 + NVIDIA 显卡（CUDA 13 版，建议 RTX 20 系及以上；GTX 10 系请用官方 CUDA 12.6 版）', rootHint: 'ComfyUI_windows_portable', launcher: 'run_nvidia_gpu.bat', releasePage: 'https://github.com/Comfy-Org/ComfyUI/releases/latest' },
    { id: 'intel', label: 'Intel 核显', packageLabel: 'Intel 便携版', downloadSizeMB: 1338, downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_intel.7z', requirements: 'Windows 10/11 x64 + Intel Arc 系显卡 / Core Ultra 的 Arc 核显（需较新驱动）；老款 Iris Xe 不在官方 XPU 支持范围，可能只能回退 CPU', rootHint: 'ComfyUI_windows_portable_intel', launcher: 'run_intel_gpu.bat', releasePage: 'https://github.com/Comfy-Org/ComfyUI/releases/latest' },
  ]
}
const PORTABLE_ROOT = 'C:\\Users\\demo\\AppData\\Local\\dsh\\localgen\\install\\ComfyUI_windows_portable'
function stateResponse() {
  return {
    ok: true, windows: true, platform: mock.platform, installDir: 'C:\\Users\\demo\\AppData\\Local\\dsh\\localgen\\install',
    defaultInstallDir: 'C:\\Users\\demo\\AppData\\Local\\dsh\\localgen\\install', port: 8188,
    portable: mock.portable, runtime: mock.runtime, comfy: mock.comfy,
    recommended: { nvidia: 'flux2-klein-4b', intel: 'sd15-lcm' },
    platforms: platforms(), presets: presets(), job: mock.job ? clone(mock.job) : null, logPath: 'C:\\Users\\demo\\AppData\\Local\\dsh\\localgen\\comfyui.log',
  }
}
function startPrepareJob() {
  const id = 'job-' + Date.now().toString(36)
  const platform = mock.platform
  const presetId = platform === 'intel' ? 'sd15-lcm' : 'flux2-klein-4b'
  mock.job = { id, kind: 'bootstrap', status: 'running', phase: 'download-comfy', message: '正在下载 ComfyUI 便携版（NVIDIA 便携版，约 1.8GB）…', platform, presetId, file: 'ComfyUI_windows_portable_nvidia.7z', bytes: 320 * MB, totalBytes: 1879 * MB, percent: 17 }
  const fail = mock.failNextPrepare
  mock.failNextPrepare = false
  setTimeout(() => {
    if (mock.job?.id !== id) return
    mock.job = { ...mock.job, phase: 'download-model', message: '正在下载模型：FLUX.2 Klein 4B（1/3）→ diffusion_models/flux-2-klein-4b.safetensors', file: 'diffusion_models/flux-2-klein-4b.safetensors', fileIndex: 1, fileTotal: 3, bytes: 2100 * MB, totalBytes: 7392 * MB, percent: 28 }
  }, 450)
  setTimeout(() => {
    if (mock.job?.id !== id) return
    if (fail) {
      mock.job = { ...mock.job, status: 'error', phase: 'error', message: '下载失败：ModelScope：HTTP 503；hf-mirror：HTTP 503', error: '下载失败：ModelScope：HTTP 503；hf-mirror：HTTP 503', percent: undefined, bytes: undefined, totalBytes: undefined }
      return
    }
    mock.portable = { root: PORTABLE_ROOT, platform: 'nvidia', hasPython: true }
    mock.runtime = { pid: 4321, port: 8188, running: true, reachable: true }
    mock.comfy = { baseUrl: 'http://127.0.0.1:8188', checkpoint: '' }
    mock.flux2Installed = true
    mock.job = { ...mock.job, status: 'done', phase: 'done', message: '准备完成：FLUX.2 Klein 4B 已就绪，可以到生图页选「本地 · FLUX.2 Klein 4B（4 步）」出图', percent: 100, bytes: undefined, totalBytes: undefined, fileIndex: undefined, fileTotal: undefined }
  }, 1500)
  return clone(mock.job)
}
function startModelJob(presetId) {
  const id = 'model-' + Date.now().toString(36)
  const preset = presets().find((p) => p.id === presetId)
  mock.job = { id, kind: 'model', status: 'running', phase: 'download-model', message: `正在下载模型：${preset?.title ?? presetId}（约 ${((preset?.downloadSizeMB ?? 0) / 1024).toFixed(1)}GB，国内源）…`, platform: mock.platform, presetId, fileIndex: 1, fileTotal: preset?.files?.length ?? 1, bytes: 100 * MB, totalBytes: 2034 * MB, percent: 5 }
  setTimeout(() => {
    if (mock.job?.id !== id) return
    if (presetId === 'sd15-lcm') { mock.sd15Installed = true; mock.comfy.checkpoint = 'v1-5-pruned-emaonly-fp16.safetensors' }
    if (presetId === 'flux2-klein-4b') mock.flux2Installed = true
    mock.job = { ...mock.job, status: 'done', phase: 'done', message: `模型已就绪：${preset?.title ?? presetId}`, percent: 100, bytes: undefined, totalBytes: undefined, fileIndex: undefined, fileTotal: undefined }
  }, 700)
  return clone(mock.job)
}

// ── 浏览器与请求拦截 ──────────────────────────────────────────────────────────
const browser = await puppeteer.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'], protocolTimeout: 300000 })
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 735, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

await page.setRequestInterception(true)
page.on('request', (request) => {
  void (async () => {
    const url = request.url()
    const method = request.method()
    const send = async (status, body, type = 'application/json') => {
      try { await request.respond({ status, contentType: type, body: typeof body === 'string' ? body : JSON.stringify(body) }) } catch { /* ignore */ }
    }
    try {
      if (!request.isNavigationRequest() && url.includes('/plugins/') && url.includes('??') && url.includes('dsh-agnes-studio/client.js')) {
        const original = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((r) => r.text())
        const replaced = replaceAgnesChunk(original, localBundle)
        if (replaced !== null) return send(200, replaced, 'application/javascript; charset=utf-8')
      }
      if (url.includes('/agnes-studio/api/localgen/state') && method === 'GET') {
        return send(200, stateResponse())
      }
      if (url.includes('/agnes-studio/api/localgen/prepare') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.prepare.push(body)
        if (body.platform) mock.platform = body.platform
        return send(200, { ok: true, job: startPrepareJob() })
      }
      if (url.includes('/agnes-studio/api/localgen/model') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.model.push(body)
        return send(200, { ok: true, job: startModelJob(body.presetId) })
      }
      if (url.includes('/agnes-studio/api/localgen/config') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.config.push(body)
        if (body.platform === 'intel' || body.platform === 'nvidia') mock.platform = body.platform
        return send(200, { ok: true, config: { platform: mock.platform, installDir: stateResponse().installDir, port: 8188 } })
      }
      if (url.includes('/agnes-studio/api/localgen/stop') && method === 'POST') {
        calls.stop += 1
        mock.runtime = null
        return send(200, { ok: true, detail: '已停止本地 ComfyUI' })
      }
      if (url.includes('/agnes-studio/api/localgen/start') && method === 'POST') {
        calls.start += 1
        mock.runtime = { pid: 4322, port: 8188, running: true, reachable: true }
        mock.comfy = { ...mock.comfy, baseUrl: 'http://127.0.0.1:8188' }
        return send(200, { ok: true, detail: 'ComfyUI 已启动（端口 8188）', port: 8188, ready: true })
      }
      if (url.includes('/agnes-studio/api/localgen/logs') && method === 'GET') {
        calls.logs += 1
        return send(200, { ok: true, text: '[mock] ComfyUI startup log\npython_embeded ready\nServer listening on 127.0.0.1:8188' })
      }
      if (url.includes('/agnes-studio/api/models') && method === 'GET') {
        calls.modelList += 1
        const imageModels = { 'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash (推荐)', 'agnes-image-2.1-flash': 'Agnes Image 2.1 Flash' }
        if (mock.flux2Installed) imageModels['comfyui:local-flux2-klein-4b'] = '本地 · FLUX.2 Klein 4B（4 步）'
        if (mock.sd15Installed) imageModels['comfyui:local-sd15-lcm'] = '本地 · SD1.5 + LCM（4 步）'
        const configured = mock.comfy.baseUrl !== ''
        return send(200, {
          textModels: { 'deepseek-chat': 'DeepSeek Chat' }, imageModels, videoModels: {}, configuredVendors: [],
          unavailableModels: [], imageSizes: ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
          comfyui: { configured, reachable: mock.runtime?.reachable === true, checkpoints: mock.sd15Installed ? ['v1-5-pruned-emaonly-fp16.safetensors'] : [] },
        })
      }
      if (url.includes('/agnes-studio/api/comfy/config')) {
        if (method === 'GET') return send(200, { ok: true, baseUrl: mock.comfy.baseUrl, checkpoint: mock.comfy.checkpoint, hasToken: false })
        if (method === 'POST') {
          const body = JSON.parse(request.postData() || '{}')
          if (typeof body.baseUrl === 'string' && body.baseUrl !== '') mock.comfy.baseUrl = body.baseUrl
          if (typeof body.checkpoint === 'string') mock.comfy.checkpoint = body.checkpoint
          return send(200, { ok: true, baseUrl: mock.comfy.baseUrl, checkpoint: mock.comfy.checkpoint, hasToken: false })
        }
      }
      if (url.includes('/agnes-studio/api/comfy/status') && method === 'POST') {
        calls.comfyStatus += 1
        if (mock.runtime?.reachable === true && mock.comfy.baseUrl !== '') {
          return send(200, { ok: true, detail: '连接正常（ComfyUI 0.50.0-mock）', version: '0.50.0-mock', devices: [{ name: 'Mock RTX 4070', type: 'cuda', index: 0, vram_total: 12 * 1024 ** 3, vram_free: 10 * 1024 ** 3 }] })
        }
        return send(200, { ok: false, detail: '连接失败：还没有配置 ComfyUI 地址' })
      }
      if (url.includes('/agnes-studio/api/comfy/checkpoints') && method === 'POST') {
        if (mock.runtime?.reachable === true) return send(200, { ok: true, checkpoints: mock.sd15Installed ? ['v1-5-pruned-emaonly-fp16.safetensors'] : [] })
        return send(502, { ok: false, error: '连接失败' })
      }
      if (url.includes('/agnes-studio/api/characters') && method === 'GET') return send(200, { ok: true, characters: [] })
      if (url.includes('/agnes-studio/api/storage/')) return send(200, { ok: true, total: { bytes: 1200, files: 1 }, bySource: [] })
      if (url.includes('/agnes-studio/api/agent/save') && method === 'POST') return send(200, { ok: false })
    } catch { /* fallthrough */ }
    try { await request.continue() } catch { /* ignore */ }
  })()
})
await browser.setCookie({ name: cookie.name, value: cookie.value, domain: u.hostname, path: '/', httpOnly: true })
await page.evaluateOnNewDocument(() => {
  try {
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' })
    localStorage.setItem('agnes-studio-history', '[]')
    localStorage.removeItem('agnes-studio-jobs')
    localStorage.setItem('agnes-onboarding-dismissed', '1')
  } catch { /* ignore */ }
})

async function openTab(p, tabId) {
  await p.evaluate((id) => {
    const items = [...document.querySelectorAll(`[data-tab="${id}"]`)]
    const visible = items.find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    if (visible) { visible.click(); return }
    const more = document.querySelector('[data-ag-more]')
    if (more) more.click()
  }, tabId)
  await sleep(400)
  await p.evaluate((id) => {
    const el = document.querySelector(`.agnes-dock-more-item[data-tab="${id}"]`) || document.querySelector(`.agnes-dock-more-wrap [data-tab="${id}"]`)
    if (el) el.click()
  }, tabId)
  await sleep(1000)
}
async function openSettingsLocal(p) {
  await openTab(p, 'settings')
  await p.waitForSelector('[data-agnes-settings-tab="local"]', { timeout: 15000 })
  await p.evaluate(() => { document.querySelector('[data-agnes-settings-tab="local"]')?.click() })
  await sleep(350)
}
async function waitFor(p, fn, timeoutMs, label) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await p.evaluate(fn)) return true
    await sleep(200)
  }
  console.log('  timeout waiting:', label)
  return false
}
async function click(p, selector) {
  return await p.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (el === null) return false
    el.click()
    return true
  }, selector)
}
async function scrollToLocalGen(p) {
  await p.evaluate(() => { document.querySelector('[data-agnes-localgen-section]')?.scrollIntoView({ block: 'start' }) })
  await sleep(400)
}

console.log('dsh-agnes-studio 1.9.0 E2E（本地生图 · 一键准备）\n')
await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 180000 })
await page.waitForSelector('[data-agnes-quick-open]', { timeout: 240000 })
await page.evaluate(() => { document.querySelector('[data-agnes-quick-open]')?.click() })
await waitFor(page, () => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
}, 8000, 'panel opened')
await sleep(800)

// ═══ A. 设置页：平台 / 链接 / 一键准备 ═══
await openSettingsLocal(page)
await page.waitForSelector('[data-agnes-localgen-section]', { timeout: 15000 })
const expUi190 = await page.evaluate(() => {
  const seg = document.querySelector('[data-agnes-localgen-section]')
  const comfy = document.querySelector('[data-agnes-comfy-section]')
  return {
    titleBadge: (seg?.querySelector('.agnes-section-title [data-agnes-experimental]')?.textContent || '').trim(),
    comfyBadge: (comfy?.querySelector('.agnes-section-title [data-agnes-experimental]')?.textContent || '').trim(),
    note: seg?.querySelector('[data-agnes-experimental-note]')?.textContent || '',
  }
})
check('ComfyUI 标注实验性：两处标题徽标 + 实验性说明（未来会继续探索更多本地化实验）', expUi190.titleBadge.includes('实验性') && expUi190.comfyBadge.includes('实验性') && expUi190.note.includes('实验性功能') && expUi190.note.includes('本地化实验'), JSON.stringify(expUi190))
const sec0 = await page.evaluate(() => {
  const el = document.querySelector('[data-agnes-localgen-section]')
  const link = el?.querySelector('[data-agnes-comfy-download="nvidia"]')
  const modelScopeLinks = el ? [...el.querySelectorAll('[data-agnes-model-preset="flux2-klein-4b"] a[data-agnes-model-link]')].map((a) => a.getAttribute('href') || '') : []
  return {
    text: el?.textContent || '',
    platforms: [...(el?.querySelectorAll('[data-agnes-platform]') || [])].map((b) => b.textContent),
    href: link?.getAttribute('href') || '', target: link?.getAttribute('target') || '',
    modelScopeLinks,
    prepare: el?.querySelector('[data-agnes-prepare]')?.textContent || '',
  }
})
check('设置页出现「本地生图 · 一键准备」与两个平台按钮', sec0.text.includes('本地生图 · 一键准备') && sec0.platforms.length === 2 && sec0.platforms.some((t) => t.includes('NVIDIA')) && sec0.platforms.some((t) => t.includes('Intel')), JSON.stringify(sec0.platforms))
check('ComfyUI 官方 GitHub 下载链接可点击（NVIDIA 直链、新标签页）', sec0.href === 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z' && sec0.target === '_blank', JSON.stringify({ href: sec0.href, target: sec0.target }))
check('模型卡片提供国内源可点击链接（ModelScope / hf-mirror）', sec0.modelScopeLinks.some((h) => h.includes('modelscope.cn')) && sec0.modelScopeLinks.some((h) => h.includes('hf-mirror.com')), JSON.stringify(sec0.modelScopeLinks))
check('一键准备按钮存在且文案含 ComfyUI + 推荐模型', sec0.prepare.includes('一键准备') && sec0.prepare.includes('推荐模型'), sec0.prepare)

// ═══ B. 一键准备 NVIDIA + FLUX.2 Klein 4B ═══
await click(page, '[data-agnes-prepare]')
const sawRunning = await waitFor(page, () => document.querySelector('[data-agnes-job-phase]')?.getAttribute('data-agnes-job-phase') === 'download-comfy' && document.querySelector('[data-agnes-job-bar]') !== null, 4000, 'preparing job visible')
check('点击一键准备：显示任务阶段（download-comfy）与进度条', sawRunning)
const runningText = await page.evaluate(() => document.querySelector('[data-agnes-job-phase]')?.textContent || '')
check('进行中显示下载说明（ComfyUI 便携版）', runningText.includes('正在下载 ComfyUI'), runningText.slice(0, 160))
check('一键准备请求带平台 nvidia 与推荐预设 flux2-klein-4b', calls.prepare.length === 1 && calls.prepare[0].platform === 'nvidia' && calls.prepare[0].presetId === 'flux2-klein-4b', JSON.stringify(calls.prepare))
const done1 = await waitFor(page, () => {
  const el = document.querySelector('[data-agnes-localgen-section]')
  return el?.querySelector('[data-agnes-installed="flux2-klein-4b"]') !== null && el?.querySelector('[data-agnes-runtime="ready"]') !== null
}, 12000, 'flux2 installed & runtime ready')
check('一键准备完成：FLUX.2 Klein 4B 已安装、ComfyUI 已就绪', done1)
// 完成后 ComfySection 会异步探活（/comfy/status + /comfy/checkpoints），等状态刷新再读（同 e2e-191 的修复）
await waitFor(page, () => (document.querySelector('[data-agnes-comfy-status]')?.textContent || '').includes('连接正常'), 4000, 'comfy status refreshed (nvidia)')
const note1 = await page.evaluate(() => document.querySelector('[data-agnes-localgen-note]')?.textContent || '')
check('完成提示包含模型名与本地模型入口', note1.includes('FLUX.2 Klein 4B') && note1.includes('已就绪'), note1.slice(0, 160))
const after1 = await page.evaluate(() => {
  const el = document.querySelector('[data-agnes-localgen-section]')
  return {
    portable: el?.querySelector('[data-agnes-portable-root]')?.getAttribute('data-agnes-portable-root') || '',
    comfyBase: document.querySelector('[data-agnes-comfy-baseurl]')?.value || '',
    status: document.querySelector('[data-agnes-comfy-status]')?.textContent || '',
    gpu: document.querySelector('[data-agnes-comfy-section]')?.textContent?.includes('Mock RTX 4070') === true,
    stopBtn: el?.querySelector('[data-agnes-stop]') !== null,
  }
})
check('完成后显示已安装目录、运行状态、地址与显卡信息', after1.portable === PORTABLE_ROOT && after1.comfyBase === 'http://127.0.0.1:8188' && after1.status.includes('连接正常') && after1.gpu && after1.stopBtn, JSON.stringify(after1))

// 生图页自动选中本地模型
await openTab(page, 'image')
await page.waitForSelector('.agnes-model-select', { timeout: 10000 })
const imgUi1 = await page.evaluate(() => ({
  options: [...document.querySelectorAll('.agnes-model-select option')].map((o) => ({ v: o.value, t: (o.textContent || '').trim() })),
  value: document.querySelector('.agnes-model-select')?.value || '',
  info: document.querySelector('.agnes-model-info')?.textContent || '',
  hint: document.querySelector('[data-agnes-local-experimental-hint]')?.textContent || '',
  activeSize: document.querySelector('.agnes-size-btn.active')?.textContent || '',
}))
check('生图页模型下拉出现本地 FLUX.2 模型并自动选中', imgUi1.value === 'comfyui:local-flux2-klein-4b' && imgUi1.options.some((o) => o.v === 'comfyui:local-flux2-klein-4b' && o.t.includes('本地 · FLUX.2 Klein 4B')), JSON.stringify({ value: imgUi1.value, options: imgUi1.options }))
check('选中本地模型显示「本地 · 实验性」标签（不是付费/免费）', imgUi1.info.includes('本地') && imgUi1.info.includes('实验性') && !imgUi1.info.includes('付费') && !imgUi1.info.includes('免费'), imgUi1.info)
check('生图页本地模型提示实验性 + 未来探索本地化实验', imgUi1.hint.includes('实验性功能') && imgUi1.hint.includes('本地化实验'), imgUi1.hint.slice(0, 200))
check('FLUX.2 默认尺寸为 1024×1024', imgUi1.activeSize.replace('×', 'x') === '1024x1024', imgUi1.activeSize)

// 截图 35（设置页：NVIDIA 一键准备完成）
await openSettingsLocal(page)
await page.waitForSelector('[data-agnes-localgen-section]', { timeout: 10000 })
await scrollToLocalGen(page)
await page.screenshot({ path: OUT + '35-localgen-nvidia.png' })
console.log('  shot 35-localgen-nvidia.png')

// ═══ C. 切到 Intel，推荐切到 SD1.5 + LCM，单独下载模型 ═══
await click(page, '[data-agnes-platform="intel"]')
await waitFor(page, () => document.querySelector('[data-agnes-comfy-download="intel"]')?.getAttribute('href')?.includes('ComfyUI_windows_portable_intel.7z') === true, 4000, 'intel platform link')
const intelUi = await page.evaluate(() => {
  const seg = document.querySelector('[data-agnes-localgen-section]')
  const sd = seg?.querySelector('[data-agnes-model-preset="sd15-lcm"]')
  return {
    platformHref: seg?.querySelector('[data-agnes-comfy-download="intel"]')?.getAttribute('href') || '',
    sdText: sd?.textContent || '',
    sdFirst: seg?.querySelector('[data-agnes-model-preset]')?.getAttribute('data-agnes-model-preset') || '',
    configCalls: 0,
  }
})
check('切到 Intel：下载链接变为 Intel 便携包，推荐模型变为 SD1.5 + LCM（排在首位、带推荐）', intelUi.platformHref.includes('ComfyUI_windows_portable_intel.7z') && intelUi.sdFirst === 'sd15-lcm' && intelUi.sdText.includes('推荐') && intelUi.sdText.includes('SD1.5 + LCM'), JSON.stringify(intelUi))
check('平台切换保存到宿主（POST /localgen/config platform=intel）', calls.config.some((c) => c.platform === 'intel'), JSON.stringify(calls.config))
await click(page, '[data-agnes-download-model="sd15-lcm"]')
const dlStarted = await waitFor(page, () => document.querySelector('[data-agnes-job-phase]')?.textContent?.includes('正在下载模型') === true, 4000, 'model download job')
check('单独下载模型显示进度与说明（SD1.5 + LCM）', dlStarted && (await page.evaluate(() => document.querySelector('[data-agnes-job-phase]')?.textContent || '')).includes('SD1.5'))
check('下载模型请求带 presetId=sd15-lcm', calls.model.length === 1 && calls.model[0].presetId === 'sd15-lcm', JSON.stringify(calls.model))
const done2 = await waitFor(page, () => document.querySelector('[data-agnes-installed="sd15-lcm"]') !== null, 10000, 'sd15 installed')
check('SD1.5 + LCM 下载完成并标记已安装', done2)
await openTab(page, 'image')
await page.waitForSelector('.agnes-model-select', { timeout: 10000 })
const imgUi2 = await page.evaluate(() => ({
  value: document.querySelector('.agnes-model-select')?.value || '',
  options: [...document.querySelectorAll('.agnes-model-select option')].map((o) => ({ v: o.value, t: (o.textContent || '').trim() })),
  info: document.querySelector('.agnes-model-info')?.textContent || '',
  activeSize: document.querySelector('.agnes-size-btn.active')?.textContent || '',
  sizes: [...document.querySelectorAll('.agnes-size-btn')].map((b) => b.textContent),
}))
check('下载完成后生图页自动选中 SD1.5 + LCM 本地模型', imgUi2.value === 'comfyui:local-sd15-lcm' && imgUi2.options.some((o) => o.v === 'comfyui:local-sd15-lcm' && o.t.includes('本地 · SD1.5 + LCM')), JSON.stringify({ value: imgUi2.value, options: imgUi2.options }))
check('SD1.5 + LCM 默认尺寸 512×512（核显优先）', imgUi2.activeSize.replace('×', 'x') === '512x512' && imgUi2.sizes.some((s) => s.replace('×', 'x') === '512x512'), JSON.stringify({ active: imgUi2.activeSize, sizes: imgUi2.sizes }))

// 截图 36（设置页：Intel 一键准备 + SD1.5 已安装）
await openSettingsLocal(page)
await page.waitForSelector('[data-agnes-localgen-section]', { timeout: 10000 })
await scrollToLocalGen(page)
await page.screenshot({ path: OUT + '36-localgen-intel.png' })
console.log('  shot 36-localgen-intel.png')

// ═══ D. 停止 / 启动 / 查看日志 ═══
await click(page, '[data-agnes-stop]')
const stopped = await waitFor(page, () => document.querySelector('[data-agnes-runtime="stopped"]') !== null && document.querySelector('[data-agnes-start]') !== null, 6000, 'stopped')
const stopNote = await page.evaluate(() => document.querySelector('[data-agnes-localgen-note]')?.textContent || '')
check('停止 ComfyUI：状态变为未运行、出现启动按钮', stopped && calls.stop === 1 && stopNote.includes('已停止'), JSON.stringify({ calls: calls.stop, note: stopNote }))
await click(page, '[data-agnes-start]')
const started = await waitFor(page, () => document.querySelector('[data-agnes-runtime="ready"]') !== null, 8000, 'restarted')
const afterStart = await page.evaluate(() => ({ base: document.querySelector('[data-agnes-comfy-baseurl]')?.value || '', status: document.querySelector('[data-agnes-comfy-status]')?.textContent || '', stop: document.querySelector('[data-agnes-stop]') !== null }))
check('启动 ComfyUI：恢复运行状态并刷新手动区地址/连接', started && calls.start === 1 && afterStart.base === 'http://127.0.0.1:8188' && afterStart.status.includes('连接正常') && afterStart.stop, JSON.stringify({ afterStart, calls: calls.start }))
await click(page, '[data-agnes-logs-toggle]')
const logsShown = await waitFor(page, () => document.querySelector('[data-agnes-logs]')?.textContent?.includes('Server listening') === true, 4000, 'logs')
check('查看启动日志：显示宿主日志尾部', logsShown && calls.logs === 1)

// ═══ E. 失败路径 ═══
mock.failNextPrepare = true
await click(page, '[data-agnes-prepare]')
const errShown = await waitFor(page, () => document.querySelector('[data-agnes-localgen-error]')?.textContent?.includes('HTTP 503') === true, 8000, 'prepare error')
const errText = await page.evaluate(() => document.querySelector('[data-agnes-localgen-error]')?.textContent || '')
check('任务失败：界面显示可读错误原因（下载 503）', errShown && errText.includes('ModelScope') && errText.includes('HTTP 503'), errText.slice(0, 160))

check('全程无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log('')
await browser.close()
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`)
  process.exit(1)
}
console.log('✅ 1.9.0 E2E 全部通过')
